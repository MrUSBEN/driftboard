import { randomInt } from 'node:crypto';
import type { Graph, LoraUse, Manifest, Profile, Slot } from './manifest.ts';

export interface SlotValues { [slotId: string]: unknown }
/** Name ComfyUI knows an uploaded asset by (what goes in a LoadImage "image" input). */
export type ImageName = string;

export interface Applied { graph: Graph; values: SlotValues; outputs: Manifest['outputs'] }

export class SlotError extends Error {}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o));
const isLink = (v: unknown): v is [string, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string';

/**
 * Turn user values into a ready-to-submit API graph. Pure: no network.
 * Image slots take ComfyUI file names (the caller uploads first).
 * Missing seed gets a random one (returned in `values` so it can be recorded).
 */
/** %date:yyyy-MM-dd% in a file name: ComfyUI's editor fills it in before it sends a workflow, its server does not. */
function fillDates(g: Profile['workflow'], now = new Date()) {
  const two = (n: number) => String(n).padStart(2, '0');
  const part: Record<string, string> = { yyyy: String(now.getFullYear()), yy: two(now.getFullYear() % 100), MM: two(now.getMonth() + 1), M: String(now.getMonth() + 1), dd: two(now.getDate()), d: String(now.getDate()), hh: two(now.getHours()), h: String(now.getHours()), mm: two(now.getMinutes()), m: String(now.getMinutes()), ss: two(now.getSeconds()), s: String(now.getSeconds()) };
  for (const n of Object.values(g)) for (const [k, v] of Object.entries(n.inputs)) if (typeof v === 'string' && v.includes('%date:') && /prefix|file|path|folder|name/i.test(k)) n.inputs[k] = v.replace(/%date:([^%]+)%/g, (_, f: string) => f.replace(/yyyy|yy|MM?|dd?|hh?|mm?|ss?/g, (x) => part[x] ?? x));
}
export function applySlots(profile: Profile, input: SlotValues): Applied {
  const g = clone(profile.workflow);
  const values: SlotValues = {};
  const unknown = Object.keys(input).filter((k) => k !== 'custom_width' && k !== 'custom_height' && k !== 'custom_multiple' && !k.startsWith('__') && !profile.manifest.slots.some((s) => s.id === k));   // __ keys are notes kept with the job (how the prompt was made), never sent
  if (unknown.length) throw new SlotError(`Unknown slot(s): ${unknown.join(', ')}`);
  const removed = applyCustomSize(g, profile, input, values);

  for (const s of profile.manifest.slots) {
    if (removed && 'bind' in s && s.bind && s.bind.length && s.bind.every((b) => b.node === removed)) continue;   // aspect/megapixels of the size node we replaced
    const v = input[s.id];
    switch (s.type) {
      case 'text': {
        const val = v ?? s.default;
        if (val === undefined || val === null) { if (s.required) throw new SlotError(`${s.id} is required`); break; }
        if (typeof val !== 'string') throw new SlotError(`${s.id} must be text`);
        if (s.required && !val.trim()) throw new SlotError(`${s.id} is required`);
        values[s.id] = val; bind(g, s.bind, val); break;
      }
      case 'number': {
        let val = v ?? s.default;
        if (val === undefined || val === null) {
          if (s.role !== 'seed') break;   // leave the workflow's own value
          val = randomInt(0, Math.min(2 ** 47, (s.max ?? 2 ** 47) + 1));
        }
        if (typeof val !== 'number' || !Number.isFinite(val)) throw new SlotError(`${s.id} must be a number`);
        if ((s.integer || s.role === 'seed') && !Number.isInteger(val)) throw new SlotError(`${s.id} must be a whole number`);
        if (s.min !== undefined && val < s.min) throw new SlotError(`${s.id} must be at least ${s.min}`);
        if (s.max !== undefined && val > s.max) throw new SlotError(`${s.id} must be at most ${s.max}`);
        values[s.id] = val;
        if (s.frames) { const { fps, step, offset } = s.frames; bind(g, s.bind, Math.max(offset || step, Math.round((val * fps - offset) / step) * step + offset)); break; }
        bind(g, s.bind, val); bind(g, s.bindNegative ?? [], -val); break;
      }
      case 'enum': {
        const val = v ?? s.default;
        if (val === undefined || val === null) break;
        if (typeof val !== 'string') throw new SlotError(`${s.id} must be one of the listed options`);
        if (s.options && !s.options.includes(val)) throw new SlotError(`${s.id}: "${val}" is not one of ${s.options.join(', ')}`);
        values[s.id] = val;
        if (s.numbers) {   // an option that stands for a number: either fixed, or taken from the size this runs at
          const n = s.numbers[val]; if (n === undefined) throw new SlotError(`${s.id}: no number for "${val}"`);
          const side = n === 'long_side' ? Math.max(Number(values.custom_width) || 0, Number(values.custom_height) || 0) : n;
          if (side > 0) setNumber(g, s.bind, side);
          break;
        }
        bind(g, s.bind, val); break;
      }
      case 'boolean': {
        const val = (v ?? s.default) as unknown;
        if (typeof val !== 'boolean') throw new SlotError(`${s.id} must be true or false`);
        values[s.id] = val; bind(g, s.bind ?? [], val);
        for (const b of (val ? s.on : s.off)?.bypass ?? []) bypass(g, b.node, b.input);
        for (const id of (val ? s.on : s.off)?.remove ?? []) removeNode(g, id);
        for (const u of (val ? s.on : s.off)?.unset ?? []) if (g[u.node]) delete g[u.node]!.inputs[u.input];
        break;
      }
      case 'image': {
        if (v === undefined || v === null) {
          if (s.required) throw new SlotError(`${s.id} is required`);
          for (const b of s.whenAbsent?.bypass ?? []) bypass(g, b.node, b.input);
          for (const u of s.whenAbsent?.unlink ?? []) if (g[u.node]) delete g[u.node]!.inputs[u.input];
          for (const id of s.whenAbsent?.remove ?? []) removeNode(g, id);
          break;
        }
        if (typeof v !== 'string') throw new SlotError(`${s.id} must be an uploaded image name`);
        values[s.id] = v;
        if (s.bind) bind(g, s.bind, v);
        else if (s.addNode) {
          const id = freeId(g, `m_${s.id}`);
          g[id] = { class_type: s.addNode.class_type, inputs: { ...(s.addNode.fixed ?? {}), [s.addNode.input]: v }, _meta: { title: `Driftboard ${s.id}` } };
          g[s.addNode.linkTo.node]!.inputs[s.addNode.linkTo.input] = [id, 0];
        }
        break;
      }
      case 'image_list': {
        const list = v === undefined || v === null ? [] : v;
        if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) throw new SlotError(`${s.id} must be a list of uploaded image names`);
        if (list.length < s.min) throw new SlotError(`${s.id} needs at least ${s.min} image(s)`);
        if (list.length > s.max) throw new SlotError(`${s.id} accepts at most ${s.max} image(s)`);
        values[s.id] = list; autogrow(g, s, list as string[]); break;
      }
      case 'lora_list': {
        const list = v === undefined || v === null ? [] : v;
        if (!Array.isArray(list) || list.some((x) => !x || typeof (x as LoraUse).name !== 'string' || typeof (x as LoraUse).strength !== 'number' || !Number.isFinite((x as LoraUse).strength))) throw new SlotError(`${s.id} must be a list of LoRAs (file and strength)`);
        if (list.length > s.max) throw new SlotError(`${s.id} accepts at most ${s.max} LoRAs`);
        if (list.length) values[s.id] = list;
        loras(g, s, (list as LoraUse[]).filter((x) => x.on !== false && x.strength !== 0 && x.name)); break;
      }
      case 'video': {
        if (v === undefined || v === null || v === '') {
          if (s.required) throw new SlotError(`${s.id} is required`);
          for (const b of s.whenAbsent?.bypass ?? []) bypass(g, b.node, b.input);
          for (const u of s.whenAbsent?.unlink ?? []) if (g[u.node]) delete g[u.node]!.inputs[u.input];
          for (const id of s.whenAbsent?.remove ?? []) removeNode(g, id);
          break;
        }
        if (typeof v !== 'string') throw new SlotError(`${s.id} must be an uploaded clip name`);
        values[s.id] = v; bind(g, s.bind, v); break;
      }
      case 'video_list':
      case 'audio_list': {
        const list = v === undefined || v === null ? [] : v;
        if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) throw new SlotError(`${s.id} must be a list of uploaded file names`);
        if (list.length < s.min) throw new SlotError(`${s.id} needs at least ${s.min} file(s)`);
        if (list.length > s.max) throw new SlotError(`${s.id} accepts at most ${s.max} file(s)`);
        values[s.id] = list; autogrow(g, s as Extract<Slot, { type: 'image_list' | 'video_list' | 'audio_list' }>, list as string[]); break;
      }
    }
  }

  const outputs = profile.manifest.outputs.filter((o) => g[o.node]);
  if (!outputs.length) throw new SlotError('No output node left in the workflow');
  dropDangling(g);
  fillDates(g);
  return { graph: g, values, outputs };
}

/**
 * Custom size: the workflow's size node (ResolutionSelector: outputs width, height) only knows a fixed list of ratios.
 * With custom_width and custom_height we cut it out and feed the numbers straight to whatever used its outputs.
 * The numbers snap to the node's own "multiple" (what the model needs), never below one multiple.
 */
function applyCustomSize(g: Graph, profile: Profile, input: SlotValues, values: SlotValues): string | undefined {
  const w = input.custom_width, h = input.custom_height;
  if (w === undefined && h === undefined) return undefined;
  const slot = profile.manifest.slots.find((s) => s.type === 'enum' && s.customSize);
  if (!slot || slot.type !== 'enum' || !slot.customSize) throw new SlotError('This model does not take a custom size.');
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16 || w > 8192 || h > 8192) throw new SlotError('Custom size needs a width and a height between 16 and 8192.');
  if (!slot.customSize.picture && !slot.bind.length && !slot.customSize.width && !slot.customSize.node) throw new SlotError('This model does not take a custom size.');
  const cs = slot.customSize, nodeId = cs.node, node = nodeId ? g[nodeId] : undefined;
  if (nodeId && !node) throw new SlotError(`Size node ${nodeId} is missing from the workflow`);
  // the user's own rounding (8, 16, 32, 64) wins over the node's: some models need 8, some 32
  const own = input.custom_multiple;
  if (own !== undefined && (typeof own !== 'number' || !Number.isInteger(own) || own < 1 || own > 256)) throw new SlotError('Rounding must be a whole number from 1 to 256.');
  const mult = typeof own === 'number' ? own : cs.multiple ?? (typeof node?.inputs.multiple === 'number' && node.inputs.multiple > 0 ? node.inputs.multiple : 8);
  const snap = (n: number) => Math.max(mult, Math.round(n / mult) * mult);
  const W = snap(w), H = snap(h);
  if (nodeId) {
    for (const n of Object.values(g)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === nodeId) n.inputs[k] = v[1] === 0 ? W : v[1] === 1 ? H : v;
    delete g[nodeId];
  } else { bind(g, cs.width ?? [], W); bind(g, cs.height ?? [], H); }
  values.custom_width = W; values.custom_height = H; if (typeof own === 'number') values.custom_multiple = own;
  return nodeId;
}

/** Set the bound inputs. A node an optional slot already cut out of the graph is skipped on purpose (checkManifest proved it exists). */
function bind(g: Graph, targets: { node: string; input: string }[], value: unknown) {
  for (const t of targets) if (g[t.node]) g[t.node]!.inputs[t.input] = value;
}

/** Chain one loader per LoRA after the model output (and the text encoder's, when the slot names it). */
function loras(g: Graph, s: Extract<Slot, { type: 'lora_list' }>, list: LoraUse[]) {
  if (!list.length || !g[s.after.node]) return;
  const readers = (node: string, out: number) => Object.values(g).flatMap((n) => Object.entries(n.inputs).filter(([, v]) => isLink(v) && v[0] === node && v[1] === out).map(([k]) => ({ n, k })));
  const useM = readers(s.after.node, s.after.output), useC = s.clip && g[s.clip.node] ? readers(s.clip.node, s.clip.output) : [];
  let model: [string, number] = [s.after.node, s.after.output], clip: [string, number] | undefined = s.clip && g[s.clip.node] ? [s.clip.node, s.clip.output] : undefined;
  list.forEach((l, i) => {
    const id = freeId(g, `m_${s.id}`);
    g[id] = clip ? { class_type: 'LoraLoader', inputs: { lora_name: l.name, strength_model: l.strength, strength_clip: l.strength, model, clip }, _meta: { title: `Driftboard LoRA ${i + 1}` } }
      : { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: l.name, strength_model: l.strength, model }, _meta: { title: `Driftboard LoRA ${i + 1}` } };
    model = [id, 0]; if (clip) clip = [id, 1];
  });
  for (const { n, k } of useM) n.inputs[k] = model;
  if (clip) for (const { n, k } of useC) n.inputs[k] = clip;
}

/** Set bound inputs to a number; a binding with an empty input name replaces everything that reads that node with the number itself. */
function setNumber(g: Graph, targets: { node: string; input: string }[], n: number) {
  for (const t of targets) {
    if (t.input) { if (g[t.node]) g[t.node]!.inputs[t.input] = n; continue; }
    for (const x of Object.values(g)) for (const [k, v] of Object.entries(x.inputs)) if (isLink(v) && v[0] === t.node) x.inputs[k] = n;
    delete g[t.node];
  }
}

/** Cut a pass-through node out: whatever read its output 0 now reads the node's own `input`, then the node is deleted. */
function bypass(g: Graph, id: string, input: string) {
  const node = g[id]; if (!node) return;
  const src = node.inputs[input];
  if (!isLink(src)) throw new SlotError(`Node ${id} input "${input}" is not a link, so it cannot be bypassed`);
  for (const n of Object.values(g)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === id && v[1] === 0) n.inputs[k] = src;
  delete g[id];
}

function removeNode(g: Graph, id: string) { delete g[id]; }

function freeId(g: Graph, base: string): string {
  let i = 0; while (g[`${base}_${i}`]) i++; return `${base}_${i}`;
}

/** Replace the numbered inputs of a node with one loader per image; delete loaders that become unused. */
function autogrow(g: Graph, s: Extract<Slot, { type: 'image_list' | 'video_list' | 'audio_list' }>, names: string[]) {
  const target = g[s.autogrow.node]!;
  const { inputPrefix, loaderTemplate: lt } = s.autogrow;
  const main = 'main' in s.autogrow ? s.autogrow.main : undefined;
  // the workflow's own first picture stays wired as it is; only its file changes
  if (main) { if (!names.length) throw new SlotError(`${s.id} needs the picture to work on`); g[main.node]!.inputs[main.input] = names[0]; }
  const old: string[] = [];
  // every node that takes these pictures, each counting from where it did (some start at 0, some at 1)
  const takers = [{ node: s.autogrow.node, inputPrefix }, ...('also' in s.autogrow ? s.autogrow.also ?? [] : [])].filter((x) => g[x.node]).map((x) => {
    const n = g[x.node]!, keys = Object.keys(n.inputs).filter((k) => k.startsWith(x.inputPrefix) && /^\d+$/.test(k.slice(x.inputPrefix.length)));
    const from = keys.length ? Math.min(...keys.map((k) => Number(k.slice(x.inputPrefix.length)))) : 0;
    for (const k of keys) {
      if (main && k === `${x.inputPrefix}${from}`) continue;
      const link = n.inputs[k];
      if (isLink(link)) old.push(link[0]);
      delete n.inputs[k];
    }
    return { n, prefix: x.inputPrefix, from };
  });
  // The workflow's own loader is the best template: it already carries every required input (resize, keep_proportion, ...).
  const base = old.map((id) => g[id]).find((n) => n && n.class_type === lt.class_type);
  const baseInputs = base ? clone(base.inputs) : {};
  names.forEach((name, i) => {
    if (main && i === 0) return;
    const id = freeId(g, `m_${s.id}`);
    g[id] = { class_type: lt.class_type, inputs: { ...baseInputs, ...(lt.fixed ?? {}), [lt.input]: name }, _meta: { title: `Driftboard ${s.id} ${i + 1}` } };
    let last = id;
    for (const [j, t] of (lt.then ?? []).entries()) {
      const tid = `${id}_${j + 1}`;
      g[tid] = { class_type: t.class_type, inputs: { ...(t.fixed ?? {}), [t.input]: [last, 0] }, _meta: { title: `Driftboard ${s.id} ${i + 1} (${t.class_type})` } };
      last = tid;
    }
    for (const t of takers) t.n.inputs[`${t.prefix}${t.from + i}`] = [last, lt.output ?? 0];
    const ap = 'audioPrefix' in s.autogrow ? s.autogrow.audioPrefix : undefined;
    if (ap) target.inputs[`${ap}${takers[0]!.from + i}`] = [last, ('audioOutput' in s.autogrow ? s.autogrow.audioOutput : undefined) ?? 2];
  });
  // The workflow's own example loaders are now unused: delete them and whatever fed only them (a resize step, a split), after the new ones are linked so shared helpers survive.
  const prune = (id: string) => {
    const n = g[id];
    if (!n || referenced(g, id)) return;
    delete g[id];
    for (const v of Object.values(n.inputs)) if (isLink(v)) prune(v[0]);
  };
  for (const id of old) prune(id);
}

const referenced = (g: Graph, id: string) =>
  Object.values(g).some((n) => Object.values(n.inputs).some((v) => isLink(v) && v[0] === id));

/** Nodes that reference a removed node would make ComfyUI reject the graph: fail early with a clear message. */
function dropDangling(g: Graph) {
  for (const [id, n] of Object.entries(g))
    for (const [k, v] of Object.entries(n.inputs))
      if (isLink(v) && !g[v[0]]) throw new SlotError(`Node ${id} input "${k}" points at removed node ${v[0]}; check the profile's off/on lists`);
}
