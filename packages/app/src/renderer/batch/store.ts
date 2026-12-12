/* The Batch tab's state: the saved batches, the selection, and the run queue. Kept outside React so a queue goes on
   while the tab is closed. Prompts are written one at a time; the app's one queue orders them with the ComfyUI jobs, so
   the LLM and the video model never fight over the graphics card. */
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
  waiting = []; asked.clear(); void api.llmHold(null);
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
let pumping = false;
let writing: string | null = null;
const asked = new Map<string, number>();          // card id -> when its writing was asked for (its place in the queue)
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

const sending = new Set<string>();             // a second click while a card is on its way does not queue it twice
async function queueCard(id: string) {
  if (sending.has(id)) return;
  const c = findCard(id); if (!c || !ctx) return;
  const profile = ctx.profiles.find((p) => p.id === c.draft.profileId);
  const why = blocker(c, ctx.profiles); if (why || !profile) return fail(id, why ?? 'Its model is off');
  sending.add(id);
  try {
    const env = await envFor(profile.id);
    const r = await queueForm(c.draft, profile, runValues(c.draft, profile, formModel(c.draft, profile, env), env), { takes: c.draft.takes ?? 1, batch: id });
    if (!r.ok) fail(id, r.error); else clearRun(id);
  } catch (e) { fail(id, (e as Error).message); }
  finally { sending.delete(id); }
}

async function writeCard(id: string) {
  const c = findCard(id); if (!c?.run || !ctx) return;
  const profile = ctx.profiles.find((p) => p.id === c.draft.profileId); if (!profile) return fail(id, 'Its model is off');
  const then = c.run.then;
  writing = id;
  // "Waiting" until the LLM really starts on it
  const off = api.onLlmTasks((t) => { if (t.some((x) => x.key === id && x.status === 'running') && findCard(id)?.run?.state === 'waiting') patchCard(id, (x) => ({ ...x, run: { ...x.run!, state: 'writing' } })); });
  try {
    const env = await envFor(profile.id);
    // the prompt on screen being the LLM's own, untouched, means: write again from what the user wrote, not from that
    const base = isEnhanced(c.draft) ? { ...c.draft, values: { ...c.draft.values, prompt: String(c.draft.values.__action ?? c.draft.values.prompt ?? '') } } : c.draft;
    const m = formModel(base, profile, env);
    const hasPicture = m.openImg.some((s) => (base.inputs[s.id] ?? []).length);
    if (!m.prompt.trim() && !hasPicture) return fail(id, 'Write a line first');
    const r = await api.llmEnhance({ ...enhanceRequest(base, profile, m, env, { see: true, idea: m.prompt.trim() || BRING }), key: id, at: asked.get(id) });
    if (!findCard(id)?.run) return;   // cancelled while it was written
    if (!r.ok) return r.error === 'Cancelled' ? clearRun(id) : fail(id, r.error);
    setDraft(id, (d) => withEnhanced(d, r.prompt, m.tags, m.raw));
    // queued at once, so it shows as queued; the hold keeps it behind the prompts still to be written
    if (findCard(id)!.run!.then === 'generate') await queueCard(id); else clearRun(id);
  } catch (e) { fail(id, (e as Error).message); }
  finally { off(); writing = null; }
}

/** Jobs asked for after the oldest card still to be written let the writing go first. */
const hold = () => api.llmHold(waiting.length ? Math.min(...waiting.map((id) => asked.get(id) ?? Date.now())) : null);

async function pump() {
  if (pumping) return; pumping = true;
  try {
    while (waiting.length) {
      const id = waiting[0]!;
      set({ note: `Writing prompts · ${waiting.length} left` });
      await hold();
      await writeCard(id);
      waiting = waiting.filter((x) => x !== id); asked.delete(id);
      await hold();
    }
  } finally { pumping = false; set({ note: '' }); void api.llmHold(null); }
}
/** When the writing of a card was asked for: its place in the queue. */
export const askedAt = (id: string) => asked.get(id);

export function enhance(ids: string[], then?: 'generate') {
  const at = Date.now();
  for (const id of ids) {
    // asked again while it waits: nothing to add, except that it should now be generated too
    if (id === writing || waiting.includes(id)) { if (then) patchCard(id, (c) => (c.run ? { ...c, run: { ...c.run, then } } : c)); continue; }
    patchCard(id, (c) => ({ ...c, run: { state: 'waiting', then } }));
    waiting.push(id); asked.set(id, at);
  }
  void hold();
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
  // straight into the queue, in card order: prompts still being written do not hold these back
  for (const id of go) await queueCard(id);
}

export function cancel(ids: string[]) {
  const drop = new Set(ids);
  waiting = waiting.filter((x) => !drop.has(x));
  if (writing && drop.has(writing)) void api.llmCancel(writing);
  for (const id of ids) asked.delete(id);
  void hold();
  for (const id of ids) if (findCard(id)?.run) clearRun(id);
  void api.jobs().then((jobs) => { for (const j of jobs) if ((j.status === 'queued' || j.status === 'running') && [...drop].some((id) => j.params.includes(`"__batch":"${id}"`))) void api.cancel(j.id); });
}
