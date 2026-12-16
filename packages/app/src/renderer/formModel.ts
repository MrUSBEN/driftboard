/* What a Create form means, outside the component: which inputs and settings it has, the size and length it runs with,
   what is sent to ComfyUI and what is asked of the LLM. The Create panel and the Batch tab both use it, so a card
   queued in bulk runs exactly as the same form would by hand. */
import { activeBlocks } from '@driftboard/director/src/blocks.ts';
import { api, assignAssets, heldStartSeconds, imageSlots, mediaSlots, mediaSlotKind, tagsOf, valuesOfDraft, type Asset, type Draft, type Manifest, type PromptBlock, type PromptRecipe, type Slot, type StoryView } from './shared.tsx';
import { plainMentions, resolveMentions, chipify } from './MentionBox.tsx';
import { resolveSize, withSize, type SizeChoice } from './sizeCalc.ts';
import { defaultSize, type Defaults } from './defaults.ts';
import type { Film } from './sizeCalc.ts';

export const IO = ['image', 'image_list', 'video', 'video_list', 'audio_list', 'lora_list'];
export const heldSlot = (s: { role?: string }) => s.role === 'guide_start' || s.role === 'guide_end';

export interface FormEnv {
  assets: Map<string, Asset>; meta: StoryView['meta']; film: Film; defs: Defaults;
  /** the model's defaults from Settings → ComfyUI */
  saved: Record<string, unknown>;
  /** the project's film blocks */
  blocks: PromptBlock[];
  nameOf: (id: string) => string;
}

export function formModel(d: Draft, profile: Manifest, env: FormEnv) {
  const { assets, film, defs, saved, nameOf } = env;
  const openImg = imageSlots(profile).filter((s) => s.role !== 'guide_still');
  const stills = imageSlots(profile).filter((s) => s.role === 'guide_still');
  const held = mediaSlots(profile).filter(heldSlot), openMed = mediaSlots(profile).filter((s) => !heldSlot(s));
  const tags = tagsOf(profile, d.inputs);
  const used = new Set(Object.values(d.inputs).flat());
  /** The first input picture/clip that has a size: what the "match input" sizes follow. */
  const src = (() => { for (const s of openImg) for (const id of d.inputs[s.id] ?? []) { const a = assets.get(id); if (a?.width && a.height) return a; } return undefined; })();
  const frameSlot = profile.kind === 'video' ? openImg.find((s) => s.role === 'first_frame') : undefined;
  const frame = frameSlot ? assets.get((d.inputs[frameSlot.id] ?? [])[0] ?? '') : undefined;
  const sizeUi = profile.slots.some((s) => s.type === 'enum' && !!(s as { customSize?: unknown }).customSize);
  const step = (profile.slots.find((s) => (s as Slot).customMultiple) as Slot | undefined)?.customMultiple ?? film.step ?? 8;
  const isSizeSlot = (s: Slot) => sizeUi && ((s.type === 'enum' && !!s.customSize) || (s.type === 'number' && /megapixel/.test(s.id)));
  /** The size this model starts with: its own default, else pictures / clips, else the project (Settings › Defaults). */
  const dflt = defaultSize(defs, profile, { purpose: 'film' }).choice;
  const dfltMp = (() => { try { return Math.round(resolveSize(dflt, film, null, step).mp * 100) / 100; } catch { return undefined; } })();
  /** The size follows the first picture: by default keep its shape, at about 1 MP. */
  const fromPicture = profile.slots.some((s) => s.type === 'enum' && !!s.customSize?.picture);
  /** What the chooser shows: the draft's own choice, else a custom size it already carries, else follow the first frame, else the default. */
  const choice: SizeChoice = (d.values.__size as SizeChoice | undefined) ?? (d.values.custom_width !== undefined ? { purpose: 'custom', w: Number(d.values.custom_width), h: Number(d.values.custom_height), ...(d.values.custom_multiple ? { step: Number(d.values.custom_multiple) } : {}) } : frame ? { purpose: 'match', mp: dflt.res ? undefined : dflt.mp ?? dfltMp, res: dflt.res, step: dflt.step } : fromPicture ? { purpose: 'match', mp: 1 } : dflt);
  /** The size this generation will run at. */
  const size = sizeUi ? (() => { try { return resolveSize(choice, film, src, step); } catch { return null; } })() : null;
  const durSlot = profile.slots.find((s) => s.type === 'number' && s.role === 'duration') as (Slot & { min?: number; max?: number }) | undefined;
  /** The length this form starts with: the one saved for the model, else the project's shot length. */
  const durDefault = durSlot ? (saved[durSlot.id] as number | undefined) ?? Math.min(durSlot.max ?? 60, Math.max(durSlot.min ?? 1, defs.seconds?.[profile.id] ?? film.seconds)) : undefined;
  const secs = durSlot ? (d.values[durSlot.id] as number | undefined) ?? durDefault : undefined;
  /** The draft as it runs: the length on screen is sent even when it was not touched. */
  const full: Draft = durSlot && d.values[durSlot.id] === undefined && durDefault !== undefined ? { ...d, values: { ...d.values, [durSlot.id]: durDefault } } : d;
  const useBlocks = profile.slots.some((s) => s.role === 'prompt') && profile.kind === 'video';
  const blocks = useBlocks ? activeBlocks(env.blocks, d.blockUse) : [];
  const raw = String(d.values.prompt ?? '');
  const prompt = resolveMentions(raw, (id) => tags.get(id), (id) => (id === 'seam' ? 'the last frame of the clip before' : assets.get(id) ? nameOf(id) : undefined));
  /** What the user wrote as the action (the prompt box holds the finished prompt after Enhance or Assemble). */
  const action = String(d.values.__action ?? raw);
  const promptSlot = profile.slots.find((s) => s.type === 'text' && s.role === 'prompt') as Slot | undefined;
  return { openImg, openMed, held, stills, tags, used, src, frame, sizeUi, step, isSizeSlot, dflt, dfltMp, choice, size, durSlot, durDefault, secs, full, useBlocks, blocks, raw, prompt, action, promptSlot };
}
export type FormModel = ReturnType<typeof formModel>;

/** What a Generate of this form sends. */
export function runValues(d: Draft, profile: Manifest, m: FormModel, env: FormEnv): Record<string, unknown> {
  let values = valuesOfDraft(profile, m.full); delete values.__match; delete values.__size; delete values.__action; delete values.__batch;
  if (m.promptSlot) values[m.promptSlot.id] = m.prompt;
  // the job remembers how its prompt was made, so Continue / Bridge from its clip can carry the same blocks on
  if (m.useBlocks) values.__prompt = { action: plainMentions(m.action, (id) => m.tags.get(id) ?? (env.assets.get(id) ? env.nameOf(id) : '')), blocks: m.blocks } satisfies PromptRecipe;
  if (m.sizeUi) values = withSize(values, resolveSize(m.choice, env.film, m.src, m.step));
  return values;
}

/** Queue the form: `takes` results, each with its own seed. `batch` tags the jobs with the Batch card they belong to. */
export async function queueForm(d: Draft, profile: Manifest, values: Record<string, unknown>, o: { takes: number; batch?: string }): Promise<{ ok: true; jobIds: string[] } | { ok: false; error: string; jobIds: string[] }> {
  const n = Math.max(1, Math.min(12, o.takes)); const hasSeed = profile.slots.some((s) => s.role === 'seed');
  const jobIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const v: Record<string, unknown> = { ...values, ...(o.batch ? { __batch: o.batch } : {}) };
    if (n > 1 && hasSeed && (i > 0 || v.seed === undefined)) v.seed = Math.floor(Math.random() * 2 ** 31);
    const r = await api.generate(profile.id, v, d.origin, d.shotId, { ignoreWarnings: true });
    if (!r.ok) return { ok: false, error: r.error, jobIds };
    jobIds.push(r.job.id);
  }
  return { ok: true, jobIds };
}

/** The LLM's request for this form. `see` sends the input pictures along, so the prompt is written from what is in them. */
export function enhanceRequest(d: Draft, profile: Manifest, m: FormModel, env: FormEnv, o: { see?: boolean; idea?: string } = {}) {
  const inputs: { n: number; tag?: 'Picture' | 'Video' | 'Audio'; role: string; name?: string }[] = [];
  let n = 0; const pictures: string[] = [];
  for (const s of m.openImg) for (const id of d.inputs[s.id] ?? []) {
    const role = s.role === 'first_frame' ? 'the literal first frame (opening frame) of the video' : s.role === 'last_frame' ? 'the literal last frame of the video' : s.type === 'image_list' ? 'reference picture' : 'input picture';
    inputs.push({ n: ++n, role, name: env.meta[id]?.name }); pictures.push(id);
  }
  for (const s of m.openMed) {
    const tag = mediaSlotKind(s) === 'audio' ? 'Audio' as const : 'Video' as const;
    (d.inputs[s.id] ?? []).forEach((id, i) => inputs.push({ n: i + 1, tag, role: tag === 'Audio' ? 'reference audio: the voice or sound to keep' : 'reference video: the motion or look to follow', name: env.meta[id]?.name }));
  }
  // held frames are not a picture the prompt can point at: the LLM is told so (a Continue from the last frame alone is)
  const filled = (role: string) => m.held.some((s) => s.role === role && (d.inputs[s.id] ?? []).length > 0);
  const kind = filled('guide_end') ? 'bridge-held' as const : filled('guide_start') ? 'continue-held' as const : d.kind;
  return { profileId: profile.id, idea: o.idea ?? m.prompt, seconds: m.secs, inputs, kind, blocks: m.blocks, previousPrompt: d.previous, ...(o.see && pictures.length ? { see: pictures.slice(0, 6) } : {}) };
}

/** The prompt versions, with the one on screen saved first when it was edited since (so going back never loses typing). */
export function versionsOf(d: Draft) {
  const raw = String(d.values.prompt ?? '');
  const list = [...(d.promptVersions ?? [])]; const at = d.promptAt ?? list.length - 1;
  if (!list.length) return [{ text: raw, label: 'Your text' }] as NonNullable<Draft['promptVersions']>;
  if (list[at]?.text !== raw) list.push({ text: raw, label: 'Edited', action: d.values.__action as string | undefined });
  return list;
}
/** The draft with a new prompt shown and kept as the newest version. */
export function withVersion(d: Draft, text: string, label: string, actionText: string): Draft {
  const list = [...versionsOf(d), { text, label, action: actionText }];
  return { ...d, values: { ...d.values, __action: actionText, prompt: text }, promptVersions: list, promptAt: list.length - 1 };
}
/** The draft with the LLM's answer as its new prompt. `from`: what the user had written. */
export function withEnhanced(d: Draft, answer: string, tags: Map<string, string>, from: string): Draft {
  return withVersion(d, chipify(answer, tags), `Enhanced ${versionsOf(d).filter((v) => v.label.startsWith('Enhanced')).length + 1}`, from);
}
/** Is the prompt on screen still the LLM's own, untouched? */
export function isEnhanced(d: Draft): boolean {
  const v = d.promptVersions?.[d.promptAt ?? (d.promptVersions?.length ?? 0) - 1];
  return !!v && v.label.startsWith('Enhanced') && v.text === String(d.values.prompt ?? '');
}

/** Everything put into the form, including what the chosen model has no place for. */
export const poolIn = (d: Draft, p: Manifest) => [...new Set([...(d.pool ?? []), ...Object.entries(d.inputs).filter(([k]) => { const s = p.slots.find((y) => y.id === k); return !s || (!heldSlot(s) && s.role !== 'guide_still'); }).flatMap(([, v]) => v)])];

/** The form on another model: inputs move into that model's places, and each model keeps what it was left with. */
export function switchModel(d: Draft, from: Manifest, to: Manifest, kindOf: (id: string) => string | undefined): Draft {
  if (from.id === to.id) return d;
  const pool = poolIn(d, from), kept = { ...(d.kept ?? {}), [from.id]: { values: d.values, inputs: d.inputs } };
  const before = kept[to.id];
  let inputs: Record<string, string[]>;
  if (before) {   // back to a model used in this form: its inputs as they were, plus what came in since
    const heldIds = to.slots.filter((s) => heldSlot(s) || s.role === 'guide_still').map((s) => s.id);
    const own = Object.entries(before.inputs).filter(([k]) => !heldIds.includes(k)).flatMap(([, v]) => v).filter((a) => pool.includes(a));
    inputs = { ...assignAssets(to, [...new Set([...own, ...pool])], kindOf), ...Object.fromEntries(Object.entries(before.inputs).filter(([k]) => heldIds.includes(k))) };
  } else inputs = assignAssets(to, pool, kindOf);
  return { ...d, profileId: to.id, values: { ...(before?.values ?? {}), prompt: d.values.prompt, ...(d.values.__action !== undefined ? { __action: d.values.__action } : {}), ...(d.values.__size !== undefined ? { __size: d.values.__size } : {}) }, inputs, pool, kept };
}
