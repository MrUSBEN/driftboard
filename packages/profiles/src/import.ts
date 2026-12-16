/* Any ComfyUI workflow -> a form. Pure: takes the workflow (API format, or the editor's own format) and ComfyUI's node list (object_info),
   gives the API graph, everything in it that could be a field of the form (with a guess which of it matters), and what it outputs. */
import type { Graph, Manifest, Slot } from './manifest.ts';
import { checkManifest } from './load.ts';
import { MAIN_NOTE, mainPicture, pictureSize, PLAIN_PROMPT } from './translate.ts';

type Spec = [unknown, Record<string, unknown>?];
export interface NodeInfo { input?: { required?: Record<string, Spec>; optional?: Record<string, Spec> }; input_order?: { required?: string[]; optional?: string[] }; output?: string[]; output_node?: boolean; display_name?: string }
export type ObjectInfo = Record<string, NodeInfo>;
export class ImportError extends Error {}

const WIDGET = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO']);
const typeOf = (s: Spec | undefined) => (Array.isArray(s?.[0]) ? 'COMBO' : String(s?.[0] ?? ''));
const opts = (s: Spec | undefined) => (s?.[1] ?? {}) as { default?: unknown; min?: number; max?: number; step?: number; multiline?: boolean; options?: unknown[]; forceInput?: boolean; control_after_generate?: unknown };
const choices = (s: Spec | undefined): string[] | undefined => { const a = Array.isArray(s?.[0]) ? s![0] as unknown[] : opts(s).options; return Array.isArray(a) && a.every((x) => typeof x !== 'object') ? a.map(String) : undefined; };
const isLink = (v: unknown): v is [string, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number';
const order = (n: NodeInfo): [string, Spec, boolean][] => [...(n.input_order?.required ?? Object.keys(n.input?.required ?? {})).map((k) => [k, n.input?.required?.[k] as Spec, true] as [string, Spec, boolean]), ...(n.input_order?.optional ?? Object.keys(n.input?.optional ?? {})).map((k) => [k, n.input?.optional?.[k] as Spec, false] as [string, Spec, boolean])].filter((x) => !!x[1]);
/** The spec of one input of a node, also of the parts of a dynamic choice ("resize_type.width") and of growing lists ("images.image_0"). */
export function specOf(info: ObjectInfo, cls: string, input: string): { spec: Spec; required: boolean } | undefined {
  const n = info[cls]; if (!n) return undefined;
  const direct = n.input?.required?.[input] ?? n.input?.optional?.[input];
  if (direct) return { spec: direct, required: !!n.input?.required?.[input] };
  const [head, ...rest] = input.split('.'); let s = n.input?.required?.[head!] ?? n.input?.optional?.[head!];
  const req = !!n.input?.required?.[head!];
  for (const part of rest) {
    if (!s) return undefined;
    if (typeOf(s) === 'COMFY_DYNAMICCOMBO_V3') { const list = (opts(s).options ?? []) as { inputs?: { required?: Record<string, Spec>; optional?: Record<string, Spec> } }[]; s = list.map((o) => o.inputs?.required?.[part] ?? o.inputs?.optional?.[part]).find(Boolean); }
    else if (typeOf(s) === 'COMFY_AUTOGROW_V3') return { spec: ['*', {}], required: false };
    else return undefined;
  }
  return s ? { spec: s, required: req } : undefined;
}

/* ------------------------------------------------------------------ the editor's format -> API format */
interface UiNode { id: number | string; type: string; mode?: number; title?: string; inputs?: { name: string; type?: string; link?: number | null; widget?: { name: string } }[]; outputs?: { name: string; type?: string; links?: number[] | null }[]; widgets_values?: unknown[] | Record<string, unknown>; properties?: Record<string, unknown> }
interface Wire { from: string; fromSlot: number; to: string; toSlot: number }
interface Sub { id: string; name?: string; nodes: UiNode[]; links: unknown[]; inputs?: { name: string }[]; outputs?: { name: string }[] }
interface Flat { id: string; n: UiNode; over: Map<string, unknown> }
const SKIP = new Set(['Note', 'MarkdownNote']);
/** What the workflow's author wrote in it, also inside subgraphs. Shown as it is; it never decides anything. */
function notesOf(ui: { nodes?: UiNode[]; definitions?: { subgraphs?: Sub[] } }): string[] {
  const all = [...(ui.nodes ?? []), ...(ui.definitions?.subgraphs ?? []).flatMap((s) => s.nodes)];
  return [...new Set(all.filter((n) => SKIP.has(n.type)).map((n) => String((Array.isArray(n.widgets_values) ? n.widgets_values[0] : undefined) ?? '').trim()).filter(Boolean))];
}

const wiresOf = (links: unknown[]): (Wire & { id: number })[] => links.filter(Boolean).map((l) => (Array.isArray(l) ? { id: Number(l[0]), from: String(l[1]), fromSlot: Number(l[2]), to: String(l[3]), toSlot: Number(l[4]) } : (() => { const o = l as { id: number; origin_id: unknown; origin_slot: number; target_id: unknown; target_slot: number }; return { id: o.id, from: String(o.origin_id), fromSlot: o.origin_slot, to: String(o.target_id), toSlot: o.target_slot }; })()));

/** Put every subgraph's nodes into one flat list. */
function flatten(nodes: UiNode[], links: unknown[], subs: Map<string, Sub>, prefix: string, depth: number): { nodes: Flat[]; wires: Wire[] } {
  if (depth > 12) throw new ImportError('Subgraphs are nested too deeply.');
  const id = (x: string) => prefix + x;
  const out: Flat[] = [], wires: Wire[] = [];
  const own = wiresOf(links);
  /** subgraph outputs: "instance id|slot" -> the inner source */
  const outMap = new Map<string, { from: string; fromSlot: number }>(), inner: { inst: UiNode; sub: Sub; flat: { nodes: Flat[]; wires: Wire[] }; pre: string }[] = [];
  for (const n of nodes) {
    const sub = subs.get(n.type);
    if (!sub || n.mode === 2) { if (!sub) out.push({ id: id(String(n.id)), n, over: new Map() }); continue; }
    const pre = `${id(String(n.id))}:`; const flat = flatten(sub.nodes, sub.links, subs, pre, depth + 1);
    // values set on the outside of the subgraph
    const vals = Array.isArray(n.widgets_values) ? n.widgets_values : []; const proxy = (n.properties?.proxyWidgets ?? []) as [string | number, string][];
    const byInput = new Map<string, unknown>();
    proxy.forEach(([nid, w], i) => { if (vals[i] === undefined || vals[i] === null) return; if (String(nid) === '-1') byInput.set(w, vals[i]); else flat.nodes.find((x) => x.id === pre + String(nid))?.over.set(w, vals[i]); });
    if (!proxy.length) { const wi = (n.inputs ?? []).filter((x) => x.widget); wi.forEach((x, i) => { if (vals[i] !== undefined && vals[i] !== null) byInput.set(x.name, vals[i]); }); }
    const inWire = (slot: number) => { const name = sub.inputs?.[slot]?.name; const k = (n.inputs ?? []).findIndex((x) => x.name === name); const l = k >= 0 ? n.inputs![k]!.link : undefined; return l !== null && l !== undefined ? own.find((w) => w.id === l) : undefined; };
    for (const w of flat.wires) {
      if (w.to === pre + '-20') { outMap.set(`${id(String(n.id))}|${w.toSlot}`, { from: w.from, fromSlot: w.fromSlot }); continue; }
      if (w.from === pre + '-10') {
        const src = inWire(w.fromSlot);
        if (src) wires.push({ from: id(src.from), fromSlot: src.fromSlot, to: w.to, toSlot: w.toSlot });
        else { const name = sub.inputs?.[w.fromSlot]?.name; const t = flat.nodes.find((x) => x.id === w.to); const inp = t?.n.inputs?.[w.toSlot]; if (t && inp && name && byInput.has(name)) t.over.set(inp.widget?.name ?? inp.name, byInput.get(name)); }
        continue;
      }
      wires.push(w);
    }
    inner.push({ inst: n, sub, flat, pre }); out.push(...flat.nodes);
  }
  const instIds = new Set(inner.map((x) => id(String(x.inst.id))));
  for (const w of own) { if (instIds.has(id(w.to))) continue; wires.push({ from: id(w.from), fromSlot: w.fromSlot, to: id(w.to), toSlot: w.toSlot }); }
  // a subgraph's outputs, also when they pass straight through an inner subgraph
  const real = (from: string, slot: number): { from: string; fromSlot: number } => { let c = { from, fromSlot: slot }; for (let i = 0; i < 20; i++) { const m = outMap.get(`${c.from}|${c.fromSlot}`); if (!m) return c; c = m; } return c; };
  return { nodes: out, wires: wires.map((w) => ({ ...w, ...real(w.from, w.fromSlot) })) };
}

/** Values of a node's own fields in the order the editor saves them. */
const FILE = /[.](safetensors|ckpt|pt|pth|gguf|sft|bin|png|jpe?g|webp|mp4|webm|mov|wav|mp3|flac)$/i;
/** Could this value be the one of this field? (The node may have changed since the workflow was saved.) */
const fits = (t: string, s: Spec, v: unknown) => (t === 'INT' || t === 'FLOAT' ? typeof v === 'number' : t === 'BOOLEAN' ? typeof v === 'boolean' : t === 'COMBO' ? (() => { const l = choices(s); return !l || l.filter(Boolean).length < 2 || l.includes(String(v)) || (typeof v === 'string' && (FILE.test(v) || l.some((x) => FILE.test(x)))); })() : true);
function widgetValues(n: UiNode, info: NodeInfo, warn?: (m: string) => void): Map<string, unknown> {
  const out = new Map<string, unknown>(), v = n.widgets_values;
  if (v && !Array.isArray(v)) { for (const [k, x] of Object.entries(v)) if (k !== 'videopreview') out.set(k, x); return out; }
  const vals = [...(v ?? [])] as unknown[];
  const take = (name: string, s: Spec, next?: Spec) => {
    const t = typeOf(s), o = opts(s);
    if (t === 'COMFY_DYNAMICCOMBO_V3') {
      const val = vals.shift(); if (val === undefined) return; out.set(name, val);
      const opt = ((o.options ?? []) as { key: string; inputs?: { required?: Record<string, Spec>; optional?: Record<string, Spec> } }[]).find((x) => x.key === val);
      for (const [k, x] of [...Object.entries(opt?.inputs?.required ?? {}), ...Object.entries(opt?.inputs?.optional ?? {})]) take(`${name}.${k}`, x);
      return;
    }
    if (!WIDGET.has(t) || o.forceInput) return;
    if (vals.length && vals[0] !== null && !fits(t, s, vals[0])) {
      warn?.(`“${n.title ?? info.display_name ?? n.type}” was saved by another version of the node: check its ${name}.`);
      if (vals.length > 1 && fits(t, s, vals[1])) vals.shift();   // a field that is gone now
      else { vals.shift(); const d = o.default ?? choices(s)?.[0]; if (d !== undefined) out.set(name, d); return; }
    }
    const val = vals.shift() ?? undefined; if (val !== undefined) out.set(name, val); else if (o.default !== undefined) out.set(name, o.default);
    const seedLike = t === 'INT' && (o.control_after_generate || /^(seed|noise_seed)$/.test(name));
    // the editor's own "after each run" field, unless the node has such a field of its own and this is that
    const ownNext = !!next && !o.control_after_generate && typeOf(next) === 'COMBO' && fits('COMBO', next, vals[0]) && !fits('COMBO', next, vals[1]);
    if (seedLike && !ownNext && typeof vals[0] === 'string' && /^(fixed|increment|decrement|randomize)/.test(vals[0])) vals.shift();
  };
  order(info).forEach(([name, s], i, all) => take(name, s, all[i + 1]?.[1]));
  return out;
}

/** The editor's workflow as the API graph ComfyUI runs. */
export function uiToApi(ui: { nodes: UiNode[]; links: unknown[]; definitions?: { subgraphs?: Sub[] } }, info: ObjectInfo): { graph: Graph; warnings: string[] } {
  const subs = new Map((ui.definitions?.subgraphs ?? []).map((s) => [s.id, s]));
  const { nodes, wires } = flatten(ui.nodes, ui.links, subs, '', 0);
  const byId = new Map(nodes.map((n) => [n.id, n])), warnings: string[] = [];
  const into = new Map<string, Wire>(); for (const w of wires) into.set(`${w.to}|${w.toSlot}`, w);
  const setters = new Map<string, Flat>(); for (const n of nodes) if (n.n.type === 'SetNode') { const k = (n.n.widgets_values as unknown[] | undefined)?.[0]; if (typeof k === 'string') setters.set(k, n); }
  /** What really feeds a place: through reroutes, get/set pairs, bypassed nodes and primitives. */
  const source = (from: string, slot: number, hop = 0): { link: [string, number] } | { value: unknown } | null => {
    if (hop > 60) return null;
    const f = byId.get(from); if (!f) return null;
    const follow = (id: string, s: number) => { const w = into.get(`${id}|${s}`); return w ? source(w.from, w.fromSlot, hop + 1) : null; };
    if (f.n.type === 'Reroute') return follow(from, 0);
    if (f.n.type === 'GetNode') { const s = setters.get(String((f.n.widgets_values as unknown[] | undefined)?.[0] ?? '')); return s ? follow(s.id, 0) : null; }
    if (f.n.type === 'SetNode') return follow(from, 0);
    if (f.n.type === 'PrimitiveNode') return { value: (f.n.widgets_values as unknown[] | undefined)?.[0] };
    if (f.n.mode === 2) return null;
    if (f.n.mode === 4) {   // bypassed: the first input of the same type goes through
      const t = f.n.outputs?.[slot]?.type; const list = f.n.inputs ?? [];
      const same = [slot, ...list.map((_, i) => i)].find((i) => list[i] && list[i]!.type === t && list[i]!.link !== null && list[i]!.link !== undefined);
      return same === undefined ? null : follow(from, same);
    }
    return { link: [from, slot] };
  };
  const graph: Graph = {};
  for (const f of nodes) {
    const n = f.n; if (SKIP.has(n.type) || ['Reroute', 'PrimitiveNode', 'GetNode', 'SetNode'].includes(n.type) || n.mode === 2 || n.mode === 4) continue;
    const ni = info[n.type]; if (!ni) { warnings.push(n.type); }
    const inputs: Record<string, unknown> = {};
    if (ni) { const vals = widgetValues(n, ni, (m) => { if (!warnings.includes(m)) warnings.push(m); }); for (const [k, v] of vals) inputs[k] = v; }
    for (const [k, v] of f.over) inputs[k] = v;
    (n.inputs ?? []).forEach((inp, i) => { const w = into.get(`${f.id}|${i}`); if (!w) return; const s = source(w.from, w.fromSlot); if (!s) return; if ('link' in s) inputs[inp.name] = s.link; else if (s.value !== undefined) inputs[inp.name] = s.value; });
    graph[f.id] = { class_type: n.type, inputs, ...(n.title ? { _meta: { title: n.title } } : {}) };
  }
  return { graph: prune(unfed(graph, info), info), warnings };
}
/** A part that is switched off leaves nodes without what they need (a second pass after a bypassed decode). ComfyUI runs the rest; so do we. */
function unfed(g: Graph, info: ObjectInfo): Graph {
  const out: Graph = JSON.parse(JSON.stringify(g));
  for (let again = true; again;) {
    again = false;
    for (const [id, n] of Object.entries(out)) {
      const lacks = Object.entries(info[n.class_type]?.input?.required ?? {}).some(([k, s]) => { const t = typeOf(s); return !WIDGET.has(t) && !t.startsWith('COMFY_') && t !== '*' && !(k in n.inputs); });
      if (!lacks) continue;
      delete out[id]; again = true;
      for (const x of Object.values(out)) for (const [k, v] of Object.entries(x.inputs)) if (isLink(v) && v[0] === id) delete x.inputs[k];
    }
  }
  // nothing left to show for it: keep the workflow as it was, and let ComfyUI say what is wrong
  return Object.values(out).some((n) => isOutput(n.class_type, info)) ? out : g;
}
/** Only what leads to an output (and inputs that point at nothing are dropped). */
export function prune(g: Graph, info: ObjectInfo): Graph {
  const outs = Object.keys(g).filter((id) => isOutput(g[id]!.class_type, info)); if (!outs.length) return g;
  const keep = new Set<string>(), walk = (id: string) => { if (keep.has(id) || !g[id]) return; keep.add(id); for (const v of Object.values(g[id]!.inputs)) if (isLink(v)) walk(v[0]); };
  outs.forEach(walk);
  const out: Graph = {}; for (const id of Object.keys(g)) if (keep.has(id)) out[id] = { ...g[id]!, inputs: Object.fromEntries(Object.entries(g[id]!.inputs).filter(([, v]) => !isLink(v) || g[v[0]])) };
  return out;
}

/** A workflow file's content: API format, the editor's format, or either inside {"prompt": ...} / {"workflow": ...}. */
export function readWorkflow(raw: unknown, info: ObjectInfo): { graph: Graph; warnings: string[]; notes?: string[] } {
  let o = raw as Record<string, unknown>;
  if (typeof raw === 'string') { try { o = JSON.parse(raw) as Record<string, unknown>; } catch { throw new ImportError('This is not a workflow: the file is not JSON.'); } }
  if (!o || typeof o !== 'object') throw new ImportError('This is not a ComfyUI workflow.');
  for (const k of ['prompt', 'workflow'] as const) if (o[k] && typeof o[k] === 'object' && !('class_type' in (o[k] as object))) { try { return readWorkflow(o[k], info); } catch { /* the other one */ } }
  if (Array.isArray((o as { nodes?: unknown }).nodes)) return { ...uiToApi(o as unknown as Parameters<typeof uiToApi>[0], info), notes: notesOf(o as Parameters<typeof notesOf>[0]) };
  const ids = Object.entries(o).filter(([, v]) => v && typeof v === 'object' && typeof (v as { class_type?: unknown }).class_type === 'string');
  if (!ids.length) throw new ImportError('No nodes were found in this file. Save it in ComfyUI with Export, or Export (API).');
  const graph = Object.fromEntries(ids.map(([id, v]) => [id, { ...(v as object), inputs: { ...((v as { inputs?: object }).inputs ?? {}) } }])) as Graph;
  return { graph: prune(graph, info), warnings: [...new Set(Object.values(graph).map((n) => n.class_type).filter((c) => !info[c]))] };
}

/* ------------------------------------------------------------------ what could be a field of the form */
const OUT: Record<string, 'image' | 'video' | 'audio'> = { SaveImage: 'image', PreviewImage: 'image', SaveVideo: 'video', PreviewVideo: 'video', VHS_VideoCombine: 'video', SaveWEBM: 'video', SaveAudio: 'audio', SaveAudioMP3: 'audio', SaveAudioOpus: 'audio', PreviewAudio: 'audio', SaveAnimatedWEBP: 'image', SaveAnimatedPNG: 'image' };
const isOutput = (cls: string, info: ObjectInfo) => cls in OUT || !!info[cls]?.output_node;
const LOADERS: Record<string, [string, 'unet' | 'clip' | 'vae' | 'lora' | 'checkpoint'][]> = { UNETLoader: [['unet_name', 'unet']], CLIPLoader: [['clip_name', 'clip']], DualCLIPLoader: [['clip_name1', 'clip'], ['clip_name2', 'clip']], VAELoader: [['vae_name', 'vae']], LoraLoader: [['lora_name', 'lora']], LoraLoaderModelOnly: [['lora_name', 'lora']], CheckpointLoaderSimple: [['ckpt_name', 'checkpoint']] };
const PICTURE: Record<string, string> = { LoadImage: 'image', LoadImageOutput: 'image', LoadAndResizeImage: 'image', VHS_LoadImagePath: 'image' };
const CLIP_IN: Record<string, string> = { LoadVideo: 'file', VHS_LoadVideo: 'video', VHS_LoadVideoFFmpeg: 'video' };
const SOUND_IN: Record<string, string> = { LoadAudio: 'audio', VHS_LoadAudioUpload: 'audio' };

export type FieldType = 'text' | 'number' | 'enum' | 'boolean' | 'image' | 'video' | 'audio' | 'image_list' | 'size' | 'loras';
/** One thing the form can show. */
export interface Candidate {
  /** why the app guessed what it is */ why?: string;
  key: string; type: FieldType; node: string; nodeTitle: string; input: string; label: string; value: unknown; role?: string;
  options?: string[]; min?: number; max?: number; integer?: boolean; model?: 'unet' | 'clip' | 'vae' | 'lora' | 'checkpoint'; multiline?: boolean;
  /** a guess that the form should have it, and that it belongs under Advanced */ pick: boolean; advanced?: boolean;
  /** more inputs that take the same value */ also?: { node: string; input: string }[];
  /** size: where width and height go, or the node whose two outputs they are */ size?: { /** key of the picture list whose first picture gives the size */ picture?: string; node?: string; width?: { node: string; input: string }[]; height?: { node: string; input: string }[]; multiple: number; w: number; h: number };
  /** pictures: may it be left out (everything that reads it can do without) */ canSkip?: { node: string; input: string }[]; /** steps that only work on that picture (a resize), removed with it */ skipRemove?: string[];
  /** a growing list of pictures: the node that takes them */ grow?: { /** the node wants at least this many */ min?: number; /** more nodes that take the same pictures */ also?: { node: string; inputPrefix: string }[]; main?: { node: string; input: string }; node: string; inputPrefix: string; max: number; loader: string; loaderInput: string; then?: { class_type: string; input: string; fixed: Record<string, unknown> } };
  /** LoRAs: the model output they go after */ after?: { node: string; output: number };
  /** a length in frames: fps and the grid (frames = step * n + offset) it can be given in seconds with */ frames?: { fps: number; step: number; offset: number };
}
export interface Detected { candidates: Candidate[]; outputs: { node: string; title: string; type: 'image' | 'video' | 'audio' }[]; kind: 'image' | 'video' | 'audio'; missing: string[]; /** model files ComfyUI does not have, with what it has instead */ noFiles: MissingFile[]; /** it repeats itself: a batch tool, not one generation */ loop: boolean; /** nodes that have an LLM write the prompt, where a plain text box could stand instead */ writers: { node: string; title: string }[]; /** no result node: core save nodes that could be added */ saves: SaveOffer[] }
export interface SaveOffer { from: [string, number]; title: string; type: 'image' | 'video' | 'audio'; class_type: string; input: string; fixed: Record<string, unknown> }
const SAVERS = [['VIDEO', 'video', 'SaveVideo'], ['IMAGE', 'image', 'SaveImage'], ['AUDIO', 'audio', 'SaveAudio']] as const;
/** Outputs nothing reads that ComfyUI's own save node could keep: clips first, then the node furthest down. */
function saveOffers(g: Graph, info: ObjectInfo): SaveOffer[] {
  const read = new Set(Object.values(g).flatMap((n) => Object.values(n.inputs).filter(isLink).map((v) => `${v[0]}|${v[1]}`)));
  const depth = (id: string, seen = new Set<string>()): number => { if (seen.has(id) || !g[id]) return 0; seen.add(id); for (const v of Object.values(g[id]!.inputs)) if (isLink(v)) depth(v[0], seen); return seen.size; };
  return SAVERS.flatMap(([t, type, cls]) => {
    const ni = info[cls]; if (!ni) return [];
    const all = order(ni), input = all.find(([, s]) => typeOf(s) === t)?.[0]; if (!input) return [];
    const fixed: Record<string, unknown> = {};
    for (const [k, s, req] of all) if (req && k !== input) { const d = opts(s).default ?? choices(s)?.[0] ?? (k === 'filename_prefix' ? 'driftboard' : undefined); if (d !== undefined) fixed[k] = d; }
    return Object.keys(g).flatMap((id) => (info[g[id]!.class_type]?.output ?? []).flatMap((o, i) => (o === t && !read.has(`${id}|${i}`) && !(PICTURE[g[id]!.class_type]) ? [{ from: [id, i] as [string, number], title: titleOf(g, id, info), type, class_type: cls, input, fixed }] : []))).sort((a, b) => depth(b.from[0]) - depth(a.from[0]));
  });
}
export interface MissingFile { node: string; input: string; value: string; title: string; options: string[]; lora: boolean }

const pretty = (s: string) => { const t = s.replace(/^.*\./, '').replace(/_/g, ' ').trim(); return t ? t[0]!.toUpperCase() + t.slice(1) : s; };
const titleOf = (g: Graph, id: string, info: ObjectInfo) => ((g[id]?._meta as { title?: string } | undefined)?.title ?? info[g[id]!.class_type]?.display_name ?? g[id]!.class_type);

export function detect(g: Graph, info: ObjectInfo): Detected {
  const ids = Object.keys(g);
  const readers = (id: string, slot?: number) => ids.flatMap((x) => Object.entries(g[x]!.inputs).filter(([, v]) => isLink(v) && v[0] === id && (slot === undefined || v[1] === slot)).map(([input]) => ({ node: x, input })));
  const up = (starts: string[]) => { const s = new Set<string>(); const w = (id: string) => { if (s.has(id) || !g[id]) return; s.add(id); for (const v of Object.values(g[id]!.inputs)) if (isLink(v)) w(v[0]); }; starts.forEach(w); return s; };
  const fed = (re: RegExp) => ids.flatMap((id) => Object.entries(g[id]!.inputs).filter(([k, v]) => re.test(k) && isLink(v)).map(([, v]) => (v as [string, number])[0]));
  const pos = up(fed(/^(positive|conditioning|cond)$/)), neg = up(fed(/^negative$/));
  /** Names of the inputs an output of this node ends up in, a few steps down. */
  const goesTo = (id: string, depth = 4): string[] => depth ? readers(id).flatMap((r) => [r.input, ...goesTo(r.node, depth - 1)]) : [];
  const out: Candidate[] = [], outputs: Detected['outputs'] = [];
  const seen = new Set<string>(); const add = (c: Candidate) => { if (!seen.has(c.key)) { seen.add(c.key); out.push(c); } };

  for (const id of ids) { const t = OUT[g[id]!.class_type]; if (t) outputs.push({ node: id, title: titleOf(g, id, info), type: t }); else if (info[g[id]!.class_type]?.output_node) { const o = /video/i.test(g[id]!.class_type) ? 'video' : /audio/i.test(g[id]!.class_type) ? 'audio' : /image|save|preview/i.test(g[id]!.class_type) && Object.values(g[id]!.inputs).some(isLink) && !/any|text|string/i.test(g[id]!.class_type) ? 'image' : null; if (o) outputs.push({ node: id, title: titleOf(g, id, info), type: o }); } }
  const rank = { video: 0, image: 1, audio: 2 } as const;
  // saved beats previewed, and a preview of some part on the way is not the result
  outputs.sort((a, b) => rank[a.type] - rank[b.type] || Number(/preview/i.test(g[a.node]!.class_type)) - Number(/preview/i.test(g[b.node]!.class_type)) || up([b.node]).size - up([a.node]).size);
  const kind = outputs[0]?.type ?? 'image';

  /* size: a node that picks it, or plain width and height numbers */
  const sizeNodes = ids.filter((id) => { const i = g[id]!.inputs, o = info[g[id]!.class_type]?.output ?? []; return g[id]!.class_type === 'ResolutionSelector' || (o[0] === 'INT' && o[1] === 'INT' && 'megapixels' in i); });
  const forWH = (id: string) => readers(id).some((r) => /width|height|longer|size/i.test(r.input));
  // the one the pictures are made at: its numbers are called width and height where they arrive
  const wh = (id: string) => readers(id).filter((r) => /^(width|height)$/i.test(r.input)).reduce((n, r) => n + ((info[g[r.node]!.class_type]?.output ?? []).some((t) => t === 'LATENT' || t === 'CONDITIONING') ? 10 : /resize|scale/i.test(g[r.node]!.class_type) ? 0.1 : 1), 0);
  // sizes go in the steps of the node that makes the picture's latent (16, 32...), when those are larger
  const stepAt = (l: { node: string; input: string }[]) => l.reduce((n, r) => { const c = g[r.node]!.class_type, s = /^(width|height)$/i.test(r.input) && (info[c]?.output ?? []).some((t) => t === 'LATENT' || t === 'CONDITIONING') ? Number(opts(specOf(info, c, r.input)?.spec).step) || 1 : 1; return s <= 64 ? Math.max(n, s) : n; }, 8);
  const main = sizeNodes.filter(forWH).sort((a, b) => wh(b) - wh(a))[0];
  if (main && wh(main) > 0) add({ key: `${main}|size`, type: 'size', node: main, nodeTitle: titleOf(g, main, info), input: Object.keys(g[main]!.inputs).find((k) => !isLink(g[main]!.inputs[k])) ?? 'aspect_ratio', label: 'Size', value: undefined, pick: true, role: 'aspect', size: { node: main, multiple: Math.max(Number(g[main]!.inputs.multiple) || 8, stepAt(readers(main))), w: 0, h: 0 } });
  else {
    // any other node that works the size out of its own settings (not from a picture): its readers get the numbers directly
    const own = ids.filter((id) => { const o = info[g[id]!.class_type]?.output ?? [], i = Object.values(g[id]!.inputs); return id !== main && o[0] === 'INT' && o[1] === 'INT' && i.length > 0 && !i.some(isLink) && wh(id) > 0; }).sort((a, b) => wh(b) - wh(a))[0];
    const num = (id: string, k: string): { node: string; input: string; v: number } | null => { const v = g[id]!.inputs[k]; if (typeof v === 'number') return { node: id, input: k, v }; if (isLink(v)) { const p = g[v[0]]; if (p && /^(Primitive|INT|Int|easy int)/i.test(p.class_type)) { const e = Object.entries(p.inputs).find(([, x]) => typeof x === 'number'); if (e) return { node: v[0], input: e[0], v: e[1] as number }; } } return null; };
    const found = ids.map((id) => ({ id, w: num(id, 'width'), h: num(id, 'height') })).filter((x) => x.w && x.h && x.w.v >= 16 && x.h.v >= 16);
    const lat = found.filter((x) => /latent|empty|conditioning|tovideo|sampler|size|resolution/i.test(g[x.id]!.class_type));
    const pickOne = (lat.length ? lat : found)[0];
    if (own && wh(own) >= 1) {
      const to = (n: number) => ids.flatMap((id) => Object.entries(g[id]!.inputs).filter(([, v]) => isLink(v) && v[0] === own && v[1] === n).map(([input]) => ({ node: id, input })));
      const i = g[own]!.inputs, w = Number(i.width) || 0, h = Number(i.height) || 0;
      add({ key: `${own}|size`, type: 'size', node: own, nodeTitle: titleOf(g, own, info), input: Object.keys(i)[0]!, label: 'Size', value: undefined, pick: true, role: 'aspect', size: { width: to(0), height: to(1), multiple: Math.min(64, Math.max(Number(i.divisible_by ?? i.multiple) || 8, stepAt(readers(own)))), w, h } });
    } else if (pickOne) {
      const same = (lat.length ? lat : [pickOne]).filter((x) => x.w!.v === pickOne.w!.v && x.h!.v === pickOne.h!.v);
      const uniq = (l: { node: string; input: string }[]) => l.filter((x, i) => l.findIndex((y) => y.node === x.node && y.input === x.input) === i).map(({ node, input }) => ({ node, input }));
      const step = Number(opts(specOf(info, g[pickOne.id]!.class_type, 'width')?.spec).step) || 8;
      add({ key: `${pickOne.id}|size`, type: 'size', node: pickOne.w!.node, nodeTitle: titleOf(g, pickOne.id, info), input: pickOne.w!.input, label: 'Size', value: undefined, pick: true, role: 'aspect', size: { width: uniq(same.map((x) => x.w!)), height: uniq(same.map((x) => x.h!)), multiple: Math.min(64, Math.max(8, step)), w: pickOne.w!.v, h: pickOne.h!.v } });
    }
  }
  const sizeUsed = new Set(out.filter((c) => c.type === 'size').flatMap((c) => [...(c.size!.width ?? []), ...(c.size!.height ?? [])].map((b) => `${b.node}|${b.input}`)));

  /* can a picture be left out? Steps that only pass it on go with it; whatever reads the end of that way must do without */
  const skipOf = (start: string) => {
    const unlink: { node: string; input: string }[] = [], remove: string[] = [];
    const walk = (id: string, depth: number): boolean => {
      const rd = readers(id); if (depth > 6 || !rd.length) return false;
      return rd.every((r) => {
        const sp = specOf(info, g[r.node]!.class_type, r.input), passes = (info[g[r.node]!.class_type]?.output ?? [])[0] === 'IMAGE' && Object.entries(g[r.node]!.inputs).every(([k, v]) => k === r.input || !isLink(v) || ['INT', 'FLOAT'].includes((info[g[v[0]]?.class_type ?? '']?.output ?? [])[v[1]] ?? ''));
        if (passes) { remove.push(r.node); return walk(r.node, depth + 1); }
        if (!sp || sp.required) return false;
        unlink.push(r); return true;
      });
    };
    return walk(start, 0) ? { unlink, remove } : undefined;
  };

  /* pictures, clips, sounds */
  const lists = new Map<string, { node: string; prefix: string; loaders: { id: string; via?: string; input: string }[] }>();
  for (const id of ids) for (const [k, v] of Object.entries(g[id]!.inputs)) {
    const m = /^(.*?[^0-9])([0-9]+)$/.exec(k); if (!m || !isLink(v)) continue;
    const head = k.split('.')[0]!; const s = info[g[id]!.class_type]?.input; const grows = typeOf(s?.required?.[head] ?? s?.optional?.[head]) === 'COMFY_AUTOGROW_V3'; if (!grows) continue;
    let l = v[0], via: string | undefined; if (g[l] && !PICTURE[g[l]!.class_type]) { const inp = Object.values(g[l]!.inputs).filter(isLink).map((x) => x[0]).find((x) => g[x] && PICTURE[g[x]!.class_type]); if (inp) { via = l; l = inp; } }
    if (!g[l] || !PICTURE[g[l]!.class_type]) continue;
    const key = `${id}|${m[1]}`; (lists.get(key) ?? lists.set(key, { node: id, prefix: m[1]!, loaders: [] }).get(key)!).loaders.push({ id: l, via, input: k });
  }
  const inList = new Set<string>();
  // nodes fed the very same pictures share one field
  const same = new Map<string, { node: string; inputPrefix: string }[]>();
  for (const [key, l] of lists) {
    const sig = l.loaders.map((x) => x.id).sort().join(), first = [...lists.values()].find((o) => o !== l && o.loaders.map((x) => x.id).sort().join() === sig && same.has(sig));
    if (first) { same.get(sig)!.push({ node: l.node, inputPrefix: l.prefix }); lists.delete(key); } else same.set(sig, []);
  }
  for (const l of lists.values()) {
    const also = same.get(l.loaders.map((x) => x.id).sort().join()) ?? [];
    const f = l.loaders[0]!, loader = g[f.id]!, viaN = f.via ? g[f.via]! : undefined, viaIn = viaN ? Object.entries(viaN.inputs).find(([, v]) => isLink(v) && v[0] === f.id)?.[0] : undefined;
    const head = l.prefix.split('.')[0]!, s = info[g[l.node]!.class_type]?.input, spec = opts(s?.required?.[head] ?? s?.optional?.[head]) as { template?: { max?: number; names?: string[] }; max?: number };
    const max = Number(spec.template?.max ?? spec.max ?? spec.template?.names?.length) || 10;
    l.loaders.forEach((x) => inList.add(x.id));
    const least = Math.max(0, ...[{ node: l.node, inputPrefix: l.prefix }, ...also].map((t) => { const h = t.inputPrefix.split('.')[0]!, i = info[g[t.node]!.class_type]?.input, sp = opts(i?.required?.[h] ?? i?.optional?.[h]) as { template?: { min?: number } }; return i?.required?.[h] ? Number(sp.template?.min) || 0 : 0; }));
    const main = mainPicture(g, l.node, l.prefix, also.map((x) => x.node));
    add({ key: `${l.node}|${l.prefix}`, type: 'image_list', node: l.node, nodeTitle: titleOf(g, l.node, info), input: l.prefix, label: 'Pictures', value: undefined, pick: true, role: 'reference', grow: { ...(least ? { min: least } : {}), ...(main ? { main } : {}), ...(also.length ? { also } : {}), node: l.node, inputPrefix: l.prefix, max: Math.min(30, max), loader: loader.class_type, loaderInput: PICTURE[loader.class_type]!, ...(viaN && viaIn ? { then: { class_type: viaN.class_type, input: viaIn, fixed: Object.fromEntries(Object.entries(viaN.inputs).filter(([k]) => k !== viaIn)) } } : {}) } });
  }
  for (const id of ids) {
    const cls = g[id]!.class_type;
    for (const [map, type] of [[PICTURE, 'image'], [CLIP_IN, 'video'], [SOUND_IN, 'audio']] as const) {
      const inp = map[cls]; if (!inp || inList.has(id) || isLink(g[id]!.inputs[inp]) || !(inp in g[id]!.inputs)) continue;
      const to = goesTo(id); const role = type !== 'image' ? (type === 'video' ? 'reference_video' : 'reference_audio') : kind === 'video' && to.some((x) => /^(start|first|init)[_ ]?(image|frame)|^image_start/i.test(x)) ? 'first_frame' : kind === 'video' && to.some((x) => /^(end|last)[_ ]?(image|frame)|^image_end/i.test(x)) ? 'last_frame' : 'reference';
      const skip = skipOf(id);
      add({ key: `${id}|${inp}`, type, node: id, nodeTitle: titleOf(g, id, info), input: inp, label: role === 'first_frame' ? 'First frame' : role === 'last_frame' ? 'Last frame' : type === 'image' ? 'Picture' : type === 'video' ? 'Clip' : 'Sound', value: undefined, pick: true, role, canSkip: skip?.unlink, ...(skip?.remove.length ? { skipRemove: skip.remove } : {}) });
    }
  }

  // no node to set a size on, but the result follows the first picture: scale that picture instead
  const pics = out.find((c) => c.type === 'image_list' && c.grow!.main), fit = pics && !out.some((c) => c.type === 'size') ? pictureSize(g, pics.grow!.main!.node) : undefined;
  if (pics && fit) add({ key: `${pics.grow!.main!.node}|size`, type: 'size', node: pics.grow!.main!.node, nodeTitle: titleOf(g, pics.grow!.main!.node, info), input: 'image', label: 'Size', value: undefined, pick: true, role: 'aspect', size: { picture: pics.key, multiple: fit.multiple, w: 0, h: 0 } });

  /* everything else that holds a plain value */
  let bestPrompt: { c: Candidate; s: number } | null = null, bestNeg: { c: Candidate; s: number } | null = null;
  for (const id of ids) {
    const cls = g[id]!.class_type, title = titleOf(g, id, info);
    for (const [k, v] of Object.entries(g[id]!.inputs)) {
      if (isLink(v) || v === null || typeof v === 'object' || sizeUsed.has(`${id}|${k}`) || seen.has(`${id}|${k}`)) continue;
      const sp = specOf(info, cls, k), o = opts(sp?.spec), list = choices(sp?.spec), t = sp ? typeOf(sp.spec) : typeof v === 'number' ? 'FLOAT' : typeof v === 'boolean' ? 'BOOLEAN' : 'STRING';
      const load = LOADERS[cls]?.find(([i]) => i === k)?.[1];
      const base = { key: `${id}|${k}`, node: id, nodeTitle: title, input: k, value: v, label: pretty(k) };
      if (load) { add({ ...base, type: 'enum', model: load, label: { unet: 'Model', clip: 'Text encoder', vae: 'VAE', lora: 'LoRA file', checkpoint: 'Checkpoint' }[load], pick: load !== 'lora' || cls.startsWith('Lora'), advanced: true }); continue; }
      if (t === 'COMBO' || list) { const roleS = /^sampler_name$|^sampler$/.test(k) || /^scheduler$/.test(k); add({ ...base, type: 'enum', options: list, pick: roleS, advanced: roleS || undefined }); continue; }
      if (t === 'COMFY_DYNAMICCOMBO_V3') { add({ ...base, type: 'enum', options: ((o.options ?? []) as unknown as { key: string }[]).map((x) => x.key).filter(Boolean), pick: false }); continue; }
      if (t === 'BOOLEAN' || typeof v === 'boolean') { add({ ...base, type: 'boolean', pick: false }); continue; }
      if (t === 'INT' || t === 'FLOAT' || typeof v === 'number') {
        const seed = /^(seed|noise_seed)$/i.test(k);
        const own = (g[id]!._meta as { title?: string } | undefined)?.title ?? '';
        const dur = /^(seconds|duration|length_seconds|video_length_seconds)$/i.test(k) || (kind === 'video' && k === 'value' && /(^|[^a-z])(seconds?|secs?|duration|length)([^a-z]|$)/i.test(own) && !/frames/i.test(own)), frames = kind === 'video' && t === 'INT' && /^(length|num_frames|frames|frame_count|video_length|video_frames|max_frames)$/i.test(k) && Number(v) >= 5;
        const st = Number(o.step) || 1, mn = Number(o.min) || 1;
        const c: Candidate = { ...base, type: 'number', integer: t === 'INT' || undefined, min: typeof o.min === 'number' ? o.min : undefined, max: typeof o.max === 'number' && o.max < 1e9 ? o.max : undefined, label: seed ? 'Seed' : dur ? 'Seconds' : frames ? 'Seconds' : pretty(k), role: seed ? 'seed' : dur || frames ? 'duration' : undefined, pick: seed || dur || frames || /^(steps|cfg|guidance|denoise)$/i.test(k), advanced: /^(steps|cfg|guidance|denoise)$/i.test(k) || undefined, ...(frames ? { frames: { fps: 24, step: st > 1 ? st : 1, offset: st > 1 ? mn % st : 0 } } : {}) };
        if (seed) c.max = undefined;
        add(c); continue;
      }
      if (t === 'STRING' || typeof v === 'string') {
        const file = /filename|prefix|path|format|codec|url|model|expression|delimiter|separator|color|colour|bucket/i.test(k);
        const c: Candidate = { ...base, type: 'text', multiline: !!o.multiline, pick: false };
        add(c);
        if (file) continue;
        const inPos = pos.has(id), inNeg = neg.has(id), name = `${title} ${k}`.toLowerCase();
        // the writer's own instructions, a LoRA's trigger words and the like are never what the user types
        const never = /system|instruction|template|trigger|math|regex|aspect/.test(name);
        const s = (o.multiline ? 2 : 0) + (/prompt|text|positive/.test(name) ? 2 : 0) + (/^(text|prompt|value)$/.test(k) ? 1 : 0) + (k === 'prompt' ? 3 : 0) + (inPos ? 3 : 0) - (/preview|show/.test(name) ? 6 : 0) - (String(v) ? 0 : 1) + Math.min(2, String(v).length / 200);
        if (!never && s > 0 && (inPos || !neg.has(id))) { if (!/negative/.test(name) && (!bestPrompt || s > bestPrompt.s)) bestPrompt = { c, s }; }
        if ((inNeg && !inPos) || /negative/.test(name)) { const z = (o.multiline ? 2 : 0) + (/negative/.test(name) ? 4 : 0) + (inNeg ? 2 : 0); if (!bestNeg || z > bestNeg.s) bestNeg = { c, s: z }; }
      }
    }
  }
  if (bestPrompt) Object.assign(bestPrompt.c, { role: 'prompt', label: 'Prompt', pick: true });
  if (bestNeg && bestNeg.c !== bestPrompt?.c) Object.assign(bestNeg.c, { role: 'negative_prompt', label: 'Negative prompt', pick: true });
  // one seed for the form; other seed inputs follow it
  const sampler = (c: Candidate) => (/sampler|noise/i.test(g[c.node]!.class_type) ? 0 : 1);
  const seeds = out.filter((c) => c.role === 'seed').sort((a, b) => sampler(a) - sampler(b)); if (seeds.length > 1) { const [a, ...rest] = seeds; a!.also = rest.filter((c) => !sampler(c)).map((c) => ({ node: c.node, input: c.input })); rest.forEach((c) => { c.pick = false; c.role = undefined; }); }
  const durs = out.filter((c) => c.role === 'duration'); if (durs.length > 1) durs.filter((c) => c !== (durs.find((d) => !d.frames) ?? durs[0])).forEach((c) => { c.pick = false; c.role = undefined; c.frames = undefined; c.label = pretty(c.input); });
  /* LoRAs go after the model (and after LoRAs the workflow has itself) */
  const loader = ids.filter((id) => (info[g[id]!.class_type]?.output ?? [])[0] === 'MODEL' && !Object.values(g[id]!.inputs).some((v) => isLink(v) && (info[g[v[0]]?.class_type ?? '']?.output ?? [])[v[1]] === 'MODEL'));
  for (const id of loader.slice(0, 2)) {
    let end = id; for (let i = 0; i < 20; i++) { const n = readers(end, 0).map((r) => r.node).find((x) => /lora/i.test(g[x]!.class_type) && (info[g[x]!.class_type]?.output ?? [])[0] === 'MODEL'); if (!n) break; end = n; }
    add({ key: `${end}|loras`, type: 'loras', node: end, nodeTitle: titleOf(g, end, info), input: '', label: loader.length > 1 ? `LoRAs (${titleOf(g, id, info)})` : 'LoRAs', value: undefined, pick: true, after: { node: end, output: 0 } });
  }
  const why = (c: Candidate): string | undefined => {
    if (c.role === 'prompt') return pos.has(c.node) ? 'Its text steers what is made' : 'The text that looks most like a prompt';
    if (c.role === 'negative_prompt') return neg.has(c.node) ? 'Its text steers what to avoid' : 'It is named negative';
    if (c.role === 'seed') return 'It is named seed';
    if (c.role === 'duration') return c.frames ? 'A frame count, shown in seconds' : 'A length in seconds';
    if (c.role === 'first_frame') return 'It goes into the start frame';
    if (c.role === 'last_frame') return 'It goes into the end frame';
    if (c.type === 'size') return c.size!.picture ? 'The result takes its size from picture 1' : c.size!.node ? 'This node works out the size' : 'Width and height go here';
    if (c.type === 'image_list') return c.grow!.main ? 'A list of pictures; the workflow measures the first' : 'A node that takes a list of pictures';
    if (c.type === 'image' || c.type === 'video' || c.type === 'audio') return 'A file loader in the workflow';
    if (c.type === 'loras') return 'Added after the model loader';
    return undefined;
  };
  for (const c of out) if (c.pick) c.why = why(c);
  const rankOf = (c: Candidate) => ({ prompt: 0, negative_prompt: 1, first_frame: 2, last_frame: 3, reference: 4, reference_video: 5, reference_audio: 6, duration: 7, aspect: 8, seed: 10 } as Record<string, number>)[c.role ?? ''] ?? (c.type === 'loras' ? 9 : c.model ? 30 : c.advanced ? 20 : 15);
  out.sort((a, b) => Number(b.pick) - Number(a.pick) || rankOf(a) - rankOf(b));
  const noFiles: MissingFile[] = [];
  for (const id of ids) for (const [k, v] of Object.entries(g[id]!.inputs)) if (typeof v === 'string' && /[.](safetensors|ckpt|pt|pth|gguf|sft)$/i.test(v)) { const l = choices(specOf(info, g[id]!.class_type, k)?.spec); if (l?.length && !l.includes(v)) noFiles.push({ node: id, input: k, value: v, title: titleOf(g, id, info), options: l, lora: /lora/i.test(k) || /lora/i.test(g[id]!.class_type) }); }
  // a writer of its own takes instructions and what to say, and gives text; one that runs on a loaded text encoder needs no server
  const writers = info[PLAIN_PROMPT] ? ids.filter((id) => { const i = g[id]!.inputs; return 'system_prompt' in i && 'prompt' in i && !('clip' in i) && (info[g[id]!.class_type]?.output ?? [])[0] === 'STRING'; }).map((id) => ({ node: id, title: titleOf(g, id, info) })) : [];
  return { candidates: out, outputs, kind, noFiles, writers, saves: outputs.length ? [] : saveOffers(g, info), loop: ids.some((x) => /forloopstart|whileloopstart|videomanager/i.test(g[x]!.class_type)), missing: [...new Set(ids.map((i) => g[i]!.class_type).filter((c) => !info[c]))] };
}

/* ------------------------------------------------------------------ the form -> a profile */
/** One field as the user set it up. */
export interface FormField extends Candidate { id: string; required?: boolean; default?: unknown }
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field';

export function slotOf(f: FormField): Slot {
  const bind = [{ node: f.node, input: f.input }, ...(f.also ?? [])], base = { id: f.id, label: f.label, ...(f.role ? { role: f.role } : {}), ...(f.advanced ? { advanced: true } : {}) };
  switch (f.type) {
    case 'text': return { ...base, type: 'text', bind, required: f.role === 'prompt' ? f.required !== false : f.required || undefined, ...(typeof f.default === 'string' && f.default ? { default: f.default } : {}) } as Slot;
    case 'number': return { ...base, type: 'number', bind, ...(f.integer && !f.frames ? { integer: true } : {}), ...(f.min !== undefined && !f.frames ? { min: f.min } : {}), ...(f.max !== undefined && !f.frames ? { max: f.max } : {}), ...(f.frames ? { frames: f.frames, min: 0.1 } : {}), ...(typeof f.default === 'number' ? { default: f.default } : {}) } as Slot;
    case 'enum': return { ...base, type: 'enum', bind, ...(f.model ? { model: f.model } : {}), ...(typeof f.default === 'string' && f.default ? { default: f.default } : {}) } as Slot;
    case 'boolean': return { ...base, type: 'boolean', default: (f.default ?? f.value) === true, bind } as Slot;
    case 'image': return { ...base, type: 'image', bind, ...(f.required === false && f.canSkip ? { required: false, whenAbsent: { bypass: [], remove: [f.node, ...(f.skipRemove ?? [])], unlink: f.canSkip } } : { required: true }) } as Slot;
    case 'video': case 'audio': return { ...base, type: 'video', bind, ...(f.type === 'audio' ? { media: 'audio' } : {}), ...(f.required === false && f.canSkip ? { required: false, whenAbsent: { bypass: [], remove: [f.node, ...(f.skipRemove ?? [])], unlink: f.canSkip } } : { required: true }) } as Slot;
    case 'image_list': return { ...base, type: 'image_list', min: Math.max(f.required || f.grow!.main ? 1 : 0, f.grow!.min ?? 0), max: f.max ?? f.grow!.max, ...(f.grow!.main ? { note: MAIN_NOTE } : {}), autogrow: { ...(f.grow!.main ? { main: f.grow!.main } : {}), ...(f.grow!.also ? { also: f.grow!.also } : {}), node: f.grow!.node, inputPrefix: f.grow!.inputPrefix, loaderTemplate: { class_type: f.grow!.loader, input: f.grow!.loaderInput, ...(f.grow!.then ? { then: [f.grow!.then], output: 0 } : {}) } } } as Slot;
    case 'size': return { ...base, role: 'aspect', type: 'enum', bind: f.size!.picture ? [] : [{ node: f.node, input: f.input }], customSize: f.size!.picture ? { picture: f.size!.picture, multiple: f.size!.multiple } : f.size!.node ? { node: f.size!.node, multiple: f.size!.multiple } : { width: f.size!.width, height: f.size!.height, multiple: f.size!.multiple } } as Slot;
    case 'loras': return { ...base, type: 'lora_list', max: 8, after: f.after! } as Slot;
  }
}
export function buildManifest(o: { id: string; title: string; kind: 'image' | 'video' | 'audio'; output: string; outputType: 'image' | 'video' | 'audio'; fields: FormField[]; graph: Graph; guide?: string; version?: number }): { manifest: Manifest; problems: string[] } {
  const models: Record<string, string[]> = {};
  for (const n of Object.values(o.graph)) for (const [i, k] of LOADERS[n.class_type] ?? []) { const v = n.inputs[i]; if (typeof v === 'string') (models[k] ??= []).push(v); }
  const pics = o.fields.filter((f) => f.type === 'image_list').reduce((n, f) => n + (f.max ?? f.grow!.max), 0) + o.fields.filter((f) => f.type === 'image' && f.role === 'reference').length;
  const manifest = {
    id: o.id, version: o.version ?? 1, title: o.title, workflow: 'workflow.json', kind: o.kind, ...(o.guide ? { guide: o.guide } : {}), ...(o.kind === 'video' ? { outputHasAudio: true, frameGrid: { fps: 24 } } : {}),
    // a picture's size is named after the list's slot; without that list there is nothing to scale
    slots: o.fields.flatMap((f) => { if (f.type !== 'size' || !f.size!.picture) return [slotOf(f)]; const p = o.fields.find((x) => x.key === f.size!.picture); return p ? [slotOf({ ...f, size: { ...f.size!, picture: p.id } })] : []; }), ...(o.kind === 'video' && pics ? { director: { maxRefs: pics, ...(o.fields.some((f) => f.role === 'first_frame') ? { firstFrame: true } : {}) } } : {}),
    outputs: [{ id: o.outputType, type: o.outputType, node: o.output, kind: o.graph[o.output]?.class_type }],
    requires: { nodeClasses: [...new Set(Object.values(o.graph).map((n) => n.class_type))], models },
  } as unknown as Manifest;
  return { manifest, problems: checkManifest(manifest, o.graph) };
}
/** A saved profile as form fields again (to change it): each slot is matched to the thing it sets. */
export function fieldsOf(m: Manifest, g: Graph, info: ObjectInfo): FormField[] {
  const det = detect(g, info).candidates, out: FormField[] = [];
  for (const s of m.slots) {
    if (s.role?.startsWith('guide_')) continue;   // held frames and anchors belong to Continue, not to the form
    const b = 'bind' in s ? s.bind?.[0] : undefined, off = 'whenAbsent' in s && !!s.whenAbsent;
    const c = s.type === 'lora_list' ? det.find((x) => x.type === 'loras' && x.after?.node === s.after.node) ?? { key: `${s.after.node}|loras`, type: 'loras' as const, node: s.after.node, nodeTitle: '', input: '', label: 'LoRAs', value: undefined, pick: true, after: s.after }
      : s.type === 'enum' && s.customSize ? det.find((x) => x.type === 'size') : s.type === 'image_list' ? det.find((x) => x.type === 'image_list' && x.grow?.node === s.autogrow.node && x.grow.inputPrefix === s.autogrow.inputPrefix) : b ? det.find((x) => x.node === b.node && x.input === b.input && x.type !== 'size') : undefined;
    if (!c) continue;
    out.push({ ...c, id: s.id, label: s.label ?? c.label, role: s.role ?? c.role, advanced: s.advanced, required: 'required' in s && s.required !== undefined ? s.required : off ? false : undefined, default: 'default' in s ? s.default : undefined, also: b && 'bind' in s && s.bind && s.bind.length > 1 ? s.bind.slice(1) : c.also, ...(s.type === 'number' ? { min: s.min, max: s.max, frames: s.frames } : {}), ...(s.type === 'image_list' ? { max: s.max } : {}) });
  }
  return out;
}
