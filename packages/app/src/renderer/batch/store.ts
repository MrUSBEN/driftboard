/* The Batch tab's state: the saved batches, the selection, and the run queue. Kept outside React so a queue goes on
   while the tab is closed. Prompts are written first, one at a time, then everything is handed to ComfyUI, so the LLM
   and the video model never fight over the graphics card. */
import { useSyncExternalStore } from 'react';
import { api, type Asset, type Draft, type Manifest, type StoryView } from '../shared.tsx';
import { assetName } from '../Canvas.tsx';
import { loadDefaults } from '../defaults.ts';
import type { Film } from '../sizeCalc.ts';
import { checkPrompt, providedOf } from '../promptKind.ts';
import { showToast } from '../ui/ui.tsx';
import { askUser } from '../Ask.tsx';
import { enhanceRequest, formModel, isEnhanced, queueForm, runValues, withEnhanced, type FormEnv } from '../formModel.ts';
import { emptyFile, readFile, newId, type Batch, type BatchFile, type Card } from './model.ts';

/** What the app knows, handed over by it (the queue runs outside React). */
export interface BatchCtx { project: string; assets: Map<string, Asset>; meta: StoryView['meta']; film: Film; profiles: Manifest[] }
export interface State { file: BatchFile; sel: Set<string>; /** what the queue is doing, in a few words */ note: string; loaded: boolean }

let ctx: BatchCtx | null = null;
let state: State = { file: emptyFile(), sel: new Set(), note: '', loaded: false };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
export const useBatch = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
export const getBatch = () => state;

let timer: ReturnType<typeof setTimeout> | null = null;
const save = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; void api.blobSet('batches', JSON.stringify(state.file)); }, 300); };
const setFile = (file: BatchFile) => { set({ file }); save(); };

export function setBatchCtx(next: BatchCtx | null) {
  const other = next?.project !== ctx?.project; ctx = next;
  if (!other) return;
  if (timer) { clearTimeout(timer); timer = null; }
  waiting = []; ready = [];
  set({ file: emptyFile(), sel: new Set(), note: '', loaded: false });
  const project = next?.project;
  if (project) void api.blobGet('batches').then((j) => { if (ctx?.project === project) set({ file: readFile(j), loaded: true }); });
}

/* ---- batches and cards ---- */
export const current = (f: BatchFile = state.file): Batch => f.list.find((b) => b.id === f.current) ?? f.list[0]!;
const patchCurrent = (fn: (cards: Card[]) => Card[]) => setFile({ ...state.file, list: state.file.list.map((b) => (b.id === current().id ? { ...b, cards: fn(b.cards) } : b)) });
export const findCard = (id: string): Card | undefined => { for (const b of state.file.list) { const c = b.cards.find((x) => x.id === id); if (c) return c; } return undefined; };
/** Change a card wherever it is (the queue may work on a batch that is not on screen). */
export function patchCard(id: string, fn: (c: Card) => Card) {
  if (!findCard(id)) return;
  setFile({ ...state.file, list: state.file.list.map((b) => ({ ...b, cards: b.cards.map((c) => (c.id === id ? fn(c) : c)) })) });
}
export const setDraft = (id: string, next: Draft | ((d: Draft) => Draft)) => patchCard(id, (c) => ({ ...c, draft: typeof next === 'function' ? next(c.draft) : next }));

export const select = (ids: Iterable<string>) => set({ sel: new Set(ids) });
export function addCards(cards: (Card | undefined)[]) {
  const list = cards.filter((c): c is Card => !!c); if (!list.length) return 0;
  patchCurrent((cur) => [...cur, ...list]);
  select(list.map((c) => c.id));
  return list.length;
}
export function removeCards(ids: string[]) {
  const gone = new Set(ids); if (!gone.size) return;
  cancel(ids);
  const batch = current().id, before = current().cards;
  patchCurrent((cur) => cur.filter((c) => !gone.has(c.id)));
  set({ sel: new Set([...state.sel].filter((x) => !gone.has(x))) });
  showToast(`${gone.size} card${gone.size === 1 ? '' : 's'} removed (the files stay)`, { undo: () => setFile({ ...state.file, list: state.file.list.map((b) => (b.id === batch ? { ...b, cards: before.map((c) => { const { run: _run, ...rest } = c; return rest; }) } : b)) }) });
}
export const reorder = (cards: Card[]) => patchCurrent(() => cards);
export function newBatch(name: string) { const id = newId(); setFile({ current: id, list: [...state.file.list, { id, name, cards: [] }] }); select([]); }
export const openBatch = (id: string) => { setFile({ ...state.file, current: id }); select([]); };
export const renameBatch = (name: string) => setFile({ ...state.file, list: state.file.list.map((b) => (b.id === current().id ? { ...b, name } : b)) });
export function deleteBatch() {
  const id = current().id; cancel(current().cards.map((c) => c.id));
  const list = state.file.list.filter((b) => b.id !== id);
  setFile(list.length ? { current: list[list.length - 1]!.id, list } : emptyFile()); select([]);
}

/* ---- the run ---- */
let waiting: string[] = [];                       // cards the LLM still has to write for, in order
let ready: string[] = [];                         // to be queued when the writing is done
let pumping = false;
let writing: string | null = null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function envFor(profileId: string): Promise<FormEnv> {
  const c = ctx!;
  const [prefs, sb] = await Promise.all([api.comfyPrefs().catch(() => null), api.storyBlocks()]);
  return { assets: c.assets, meta: c.meta, film: c.film, defs: loadDefaults(), saved: prefs?.profiles[profileId]?.defaults ?? {}, blocks: sb.blocks, nameOf: (id) => { const a = ctx!.assets.get(id); return a ? assetName(a, ctx!.meta) : 'input'; } };
}
const fail = (id: string, error: string) => patchCard(id, (c) => ({ ...c, run: { state: 'failed', error } }));
const clearRun = (id: string) => patchCard(id, (c) => { const { run: _run, ...rest } = c; return rest; });
const BRING = 'Bring this picture to life with natural, believable motion.';

/** Why a card cannot be generated as it stands (undefined = it can). */
export function blocker(c: Card, profiles: Manifest[]): string | undefined {
  const p = profiles.find((x) => x.id === c.draft.profileId);
  if (!p) return 'Its model is off';
  const missing = p.slots.find((s) => (s.type === 'image' || s.type === 'video') && s.required && !(c.draft.inputs[s.id] ?? []).length);
  if (missing) return `Needs ${missing.label ?? missing.id.replace(/_/g, ' ')}`;
  if (p.slots.some((s) => s.role === 'prompt' && s.type === 'text') && !String(c.draft.values.prompt ?? '').trim()) return 'Needs a prompt';
  return undefined;
}

async function queueCard(id: string) {
  const c = findCard(id); if (!c || !ctx) return;
  const profile = ctx.profiles.find((p) => p.id === c.draft.profileId);
  const why = blocker(c, ctx.profiles); if (why || !profile) return fail(id, why ?? 'Its model is off');
  try {
    const env = await envFor(profile.id);
    const r = await queueForm(c.draft, profile, runValues(c.draft, profile, formModel(c.draft, profile, env), env), { takes: c.draft.takes ?? 1, batch: id });
    if (!r.ok) fail(id, r.error); else clearRun(id);
  } catch (e) { fail(id, (e as Error).message); }
}

async function writeCard(id: string): Promise<'done' | 'later'> {
  const c = findCard(id); if (!c?.run || !ctx) return 'done';
  const profile = ctx.profiles.find((p) => p.id === c.draft.profileId); if (!profile) { fail(id, 'Its model is off'); return 'done'; }
  const then = c.run.then;
  writing = id; patchCard(id, (x) => ({ ...x, run: { state: 'writing', then } }));
  try {
    const env = await envFor(profile.id);
    // the prompt on screen being the LLM's own, untouched, means: write again from what the user wrote, not from that
    const base = isEnhanced(c.draft) ? { ...c.draft, values: { ...c.draft.values, prompt: String(c.draft.values.__action ?? c.draft.values.prompt ?? '') } } : c.draft;
    const m = formModel(base, profile, env);
    const hasPicture = m.openImg.some((s) => (base.inputs[s.id] ?? []).length);
    if (!m.prompt.trim() && !hasPicture) { fail(id, 'Write a line first'); return 'done'; }
    const r = await api.llmEnhance(enhanceRequest(base, profile, m, env, { see: true, idea: m.prompt.trim() || BRING }));
    if (!findCard(id)?.run) return 'done';   // cancelled while it was written
    if (!r.ok) {
      if (/ComfyUI is generating|already running/.test(r.error)) { patchCard(id, (x) => ({ ...x, run: { state: 'waiting', then } })); return 'later'; }
      if (r.error === 'Cancelled') clearRun(id); else fail(id, r.error);
      return 'done';
    }
    setDraft(id, (d) => withEnhanced(d, r.prompt, m.tags, m.raw));
    clearRun(id); if (then === 'generate') ready.push(id);
  } catch (e) { fail(id, (e as Error).message); }
  finally { writing = null; }
  return 'done';
}

async function pump() {
  if (pumping) return; pumping = true;
  try {
    while (waiting.length || ready.length) {
      if (waiting.length) {
        const settings = await api.llmSettings();
        if (!settings.allowDuringJobs && (await api.jobs()).some((j) => j.status === 'running' || j.status === 'queued')) { set({ note: 'Prompts wait until ComfyUI is free' }); await sleep(2000); continue; }
        const id = waiting[0]; if (!id) continue;
        set({ note: `Writing prompts · ${waiting.length} left` });
        if ((await writeCard(id)) === 'later') { await sleep(2000); continue; }
        waiting = waiting.filter((x) => x !== id);
      } else {
        const id = ready.shift()!;
        set({ note: 'Queueing' });
        await queueCard(id);
      }
    }
  } finally { pumping = false; set({ note: '' }); }
}

export function enhance(ids: string[], then?: 'generate') {
  for (const id of ids) {
    if (id === writing || waiting.includes(id)) continue;
    patchCard(id, (c) => ({ ...c, run: { state: 'waiting', then } }));
    waiting.push(id);
  }
  void pump();
}

/** Queue the cards as they are. Ones that cannot run say why; prompts that do not fit their inputs are asked about once. */
export async function generate(ids: string[]) {
  if (!ctx) return;
  const odd: { id: string; line: string }[] = [], go: string[] = [];
  for (const id of ids) {
    const c = findCard(id); if (!c || c.run?.state === 'waiting' || c.run?.state === 'writing') continue;
    const why = blocker(c, ctx.profiles); if (why) { fail(id, why); continue; }
    const p = ctx.profiles.find((x) => x.id === c.draft.profileId)!;
    const w = checkPrompt(String(c.draft.values.prompt ?? '').replace(/@\[[\w-]+\]/g, '<Picture 1>'), providedOf(p.slots, c.draft.inputs), p.slots);
    if (w.length) odd.push({ id, line: `${c.draft.title}: ${w[0]}` }); else go.push(id);
  }
  if (odd.length) {
    const a = await askUser({ title: `${odd.length} prompt${odd.length === 1 ? ' does' : 's do'} not match the inputs`, lines: odd.slice(0, 6).map((o) => o.line), buttons: [{ id: 'cancel', label: 'Go back' }, ...(go.length ? [{ id: 'skip', label: 'Skip these' }] : []), { id: 'run', label: 'Run them too', kind: 'danger' }] });
    if (!a || a === 'cancel') return;
    if (a === 'run') go.push(...odd.map((o) => o.id));
  }
  ready.push(...go.filter((id) => !ready.includes(id)));
  void pump();
}

export function cancel(ids: string[]) {
  const drop = new Set(ids);
  waiting = waiting.filter((x) => !drop.has(x)); ready = ready.filter((x) => !drop.has(x));
  if (writing && drop.has(writing)) void api.llmCancel();
  for (const id of ids) if (findCard(id)?.run) clearRun(id);
  void api.jobs().then((jobs) => { for (const j of jobs) if ((j.status === 'queued' || j.status === 'running') && [...drop].some((id) => j.params.includes(`"__batch":"${id}"`))) void api.cancel(j.id); });
}
