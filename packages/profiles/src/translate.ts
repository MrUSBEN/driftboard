/* What a workflow's own wiring says about its pictures. Pure, no node list needed: the importer and the loading of saved profiles share it.
   Values are set on the workflow's own nodes; nothing is rewired. */
import type { Graph, Manifest } from './manifest.ts';

const isLink = (v: unknown): v is [string, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number';
const readers = (g: Graph, id: string) => Object.keys(g).filter((x) => Object.values(g[x]!.inputs).some((v) => isLink(v) && v[0] === id));

/** The nodes of one picture's way in, from its loader to what feeds `target`: loader first. */
function chainTo(g: Graph, from: string): string[] {
  const chain: string[] = [];
  for (let id: string | undefined = from, i = 0; id && g[id] && i < 8; i++) {
    chain.unshift(id);
    if (typeof g[id]!.inputs.image === 'string') return chain;
    id = Object.values(g[id]!.inputs).find(isLink)?.[0];
  }
  return [];
}

/**
 * A growing list of pictures whose first one is read by other nodes too (its size, a pixel-restore step):
 * that first picture is "the one being worked on". It goes into the workflow's own loader, so every reader follows it.
 */
export function mainPicture(g: Graph, target: string, prefix: string, also: string[] = []): { node: string; input: string } | undefined {
  const first = Object.entries(g[target]?.inputs ?? {}).filter(([k, v]) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length)) && isLink(v)).sort((a, b) => Number(a[0].slice(prefix.length)) - Number(b[0].slice(prefix.length)))[0];
  if (!first) return undefined;
  const chain = chainTo(g, (first[1] as [string, number])[0]); if (!chain.length) return undefined;
  const shared = chain.some((id, i) => readers(g, id).some((r) => (chain[i + 1] ? r !== chain[i + 1] : r !== target && !also.includes(r))));
  return shared ? { node: chain[0]!, input: 'image' } : undefined;
}

/**
 * The output takes its size from that picture (some node reads width and height from it): a size can then be chosen
 * by scaling the picture before it is sent. Not offered when the workflow resizes the picture itself in another way.
 */
export function pictureSize(g: Graph, loader: string): { multiple: number } | undefined {
  const down = new Set<string>(), walk = (id: string) => { if (down.has(id)) return; down.add(id); readers(g, id).forEach(walk); };
  walk(loader);
  let multiple = 16;
  // only the way in: what lies between the loader and whatever reads its width and height
  const sizers = [...down].filter((id) => Object.entries(g[id]!.inputs).some(([k, v]) => /^(width|height)$/i.test(k) && isLink(v) && down.has(v[0]) && /size/i.test(g[v[0]]!.class_type)));
  if (!sizers.length) return undefined;
  for (const id of down) {
    const n = g[id]!; if (id === loader || !/resize|scale|crop/i.test(n.class_type) || /Scheduler|GetImageSize/i.test(n.class_type)) continue;
    if (n.inputs.resize_type === 'stretch to multiple') { multiple = Math.max(multiple, Number(n.inputs['resize_type.multiple']) || 16); continue; }
    return undefined;
  }
  return { multiple };
}

/** A saved profile made before pictures had roles: give it the main picture and the size, from the same wiring. Changes nothing else. */
export function upgradeManifest(m: Manifest, g: Graph): Manifest {
  const slots = m.slots.map((s) => {
    if (s.type !== 'image_list' || s.autogrow.main) return s;
    const main = mainPicture(g, s.autogrow.node, s.autogrow.inputPrefix, s.autogrow.also?.map((a) => a.node));
    return main ? { ...s, min: Math.max(1, s.min), note: s.note ?? MAIN_NOTE, autogrow: { ...s.autogrow, main } } : s;
  });
  const list = slots.find((s) => s.type === 'image_list' && s.autogrow.main);
  if (list && list.type === 'image_list' && !slots.some((s) => s.type === 'enum' && s.customSize)) {
    const size = pictureSize(g, list.autogrow.main!.node);
    if (size) slots.push({ id: slots.some((s) => s.id === 'out_aspect') ? 'out_size' : 'out_aspect', label: 'Size', role: 'aspect', type: 'enum', bind: [], customSize: { picture: list.id, multiple: size.multiple } });
  }
  return { ...m, slots };
}
export const MAIN_NOTE = 'Picture 1 is the one being worked on; the others are references.';

/** Put another file where one is missing. '' leaves a LoRA out: its loader is cut from the chain, or a stack's entry set to "None". */
export function swapFile(g: Graph, at: { node: string; input: string; options: string[] }, value: string): Graph {
  const out = JSON.parse(JSON.stringify(g)) as Graph, n = out[at.node]; if (!n) return out;
  if (value) { n.inputs[at.input] = value; return out; }
  if (at.options.includes('None')) { n.inputs[at.input] = 'None'; return out; }
  if (!/^LoraLoader/.test(n.class_type)) return out;
  for (const x of Object.values(out)) for (const [k, v] of Object.entries(x.inputs)) if (isLink(v) && v[0] === at.node) x.inputs[k] = n.inputs[v[1] === 0 ? 'model' : 'clip'];
  delete out[at.node];
  return out;
}

/** ComfyUI's own save node on an output nothing keeps, for a workflow that has no result. */
export function addSave(g: Graph, at: { from: [string, number]; class_type: string; input: string; fixed: Record<string, unknown> }): { graph: Graph; node: string } {
  const out = JSON.parse(JSON.stringify(g)) as Graph;
  let node = 'm_save'; for (let n = 2; out[node]; n++) node = `m_save_${n}`;
  out[node] = { class_type: at.class_type, inputs: { ...at.fixed, [at.input]: at.from }, _meta: { title: 'Result' } };
  return { graph: out, node };
}

/** ComfyUI's own plain text box in place of a node that has an LLM server write the prompt: it keeps the id, so whatever read the text still does. */
export const PLAIN_PROMPT = 'PrimitiveStringMultiline';
export function plainPrompt(g: Graph, id: string): Graph {
  const out = JSON.parse(JSON.stringify(g)) as Graph, old = out[id]; if (!old) return out;
  const typed = old.inputs.prompt;
  out[id] = { class_type: PLAIN_PROMPT, inputs: { value: typeof typed === 'string' || isLink(typed) ? typed : '' }, _meta: { title: 'Prompt' } };
  // it had more outputs than the text: whatever read those does without
  for (const n of Object.values(out)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === id && v[1] !== 0) delete n.inputs[k];
  return out;
}
