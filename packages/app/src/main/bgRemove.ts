/* Masks from the user's ComfyUI, with stock nodes and small fixed graphs outside the profiles (tools, not models to generate with):
   - background removal: LoadBackgroundRemovalModel + RemoveBackground (BiRefNet);
   - object from points: SAM3_Detect with positive/negative points (the SAM3 checkpoint, e.g. sam3.1_multiplex_fp16.safetensors).
   Both return a mask PNG (white = keep) at the picture's size; the caller turns it into transparency or a selection. */
import { randomUUID } from 'node:crypto';
import type { ComfyClient } from '@driftboard/adapter-comfy';

const BG_NODES = ['LoadBackgroundRemovalModel', 'RemoveBackground', 'MaskToImage'];
const SAM_NODES = ['SAM3_Detect', 'CheckpointLoaderSimple', 'PrimitiveString', 'PrimitiveBoundingBox', 'MaskToImage'];
export const SAM_FILE = 'sam3.1_multiplex_fp16.safetensors';

const optionsOf = (spec: any): string[] => Array.isArray(spec?.[0]) ? spec[0] : Array.isArray(spec?.[1]?.options) ? spec[1].options : [];
async function info(client: ComfyClient, nodes: string[]): Promise<{ info: Record<string, any>; error?: string }> {
  let i: Record<string, any>;
  try { i = await client.objectInfo(nodes); } catch (e) { return { info: {}, error: `Cannot reach ComfyUI (${(e as Error).message})` }; }
  const missing = nodes.filter((n) => !i[n]);
  return missing.length ? { info: i, error: `Your ComfyUI does not have ${missing.join(', ')}. Update ComfyUI.` } : { info: i };
}

/** The background-removal model files ComfyUI offers (BiRefNet first), or why there are none. */
export async function bgModels(client: ComfyClient): Promise<{ models: string[]; error?: string }> {
  const r = await info(client, BG_NODES); if (r.error) return { models: [], error: r.error };
  const list = optionsOf(r.info.LoadBackgroundRemovalModel?.input?.required?.bg_removal_name);
  if (!list.length) return { models: [], error: 'ComfyUI has no background removal model. Put birefnet.safetensors in ComfyUI\'s models/background_removal folder.' };
  return { models: [...list].sort((a, b) => Number(/birefnet/i.test(b)) - Number(/birefnet/i.test(a))) };
}
/** The SAM3 checkpoints ComfyUI offers, or why there are none. */
export async function samModels(client: ComfyClient): Promise<{ models: string[]; error?: string }> {
  const r = await info(client, SAM_NODES); if (r.error) return { models: [], error: r.error };
  const list = optionsOf(r.info.CheckpointLoaderSimple?.input?.required?.ckpt_name).filter((f) => /sam3/i.test(f));
  if (!list.length) return { models: [], error: `Snap to object needs the SAM3.1 model: ${SAM_FILE} in ComfyUI's models/checkpoints folder.` };
  return { models: list.sort((a, b) => Number(b === SAM_FILE) - Number(a === SAM_FILE)) };
}

/** Queue a graph whose node "out" saves the mask, wait for it, return its PNG bytes. */
async function runMask(client: ComfyClient, graph: Record<string, unknown>, timeoutMs = 10 * 60_000): Promise<Uint8Array> {
  const id = randomUUID(); await client.submit(graph as never, id);
  const until = Date.now() + timeoutMs;   // it may wait behind a long video job in ComfyUI's queue
  while (Date.now() < until) {
    const h = await client.history(id);
    if (h && h.error) throw new Error(h.error);
    const f = h?.files.find((x) => x.nodeId === 'out' && x.kind === 'images');
    if (f) return client.view(f);
    if (h && h.status !== 'unknown' && h.status !== 'running') throw new Error('ComfyUI finished without a mask');
    await new Promise((r) => setTimeout(r, 300));
  }
  try { await client.dequeue(id); await client.interrupt(id); } catch { /* gone already */ }
  throw new Error('ComfyUI took too long');
}
const saveMask = (from: string) => ({ toimg: { class_type: 'MaskToImage', inputs: { mask: [from, 0] } }, out: { class_type: 'SaveImage', inputs: { images: ['toimg', 0], filename_prefix: 'driftboard_mask' } } });

/** The mask of a picture's subject (PNG bytes, white = keep, same size as the picture). */
export async function bgMask(client: ComfyClient, png: Uint8Array, opts: { model?: string } = {}): Promise<Uint8Array> {
  const m = await bgModels(client); if (m.error) throw new Error(m.error);
  const model = opts.model && m.models.includes(opts.model) ? opts.model : m.models[0]!;
  const name = await client.upload(png, `driftboard-bg-${Date.now()}.png`);
  return runMask(client, {
    img: { class_type: 'LoadImage', inputs: { image: name } },
    bgm: { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: model } },
    rm: { class_type: 'RemoveBackground', inputs: { bg_removal_model: ['bgm', 0], image: ['img', 0] } },
    ...saveMask('rm'),
  });
}

/** The object under the given points (pixel coordinates of the picture): positive points are on it, negative ones are not. */
export async function samMask(client: ComfyClient, png: Uint8Array, pos: { x: number; y: number }[], neg: { x: number; y: number }[] = [], opts: { model?: string; threshold?: number; box?: { x: number; y: number; w: number; h: number } } = {}): Promise<Uint8Array> {
  const m = await samModels(client); if (m.error) throw new Error(m.error);
  if (!pos.length && !opts.box) throw new Error('Select or paint over the object first.');
  const model = opts.model && m.models.includes(opts.model) ? opts.model : m.models[0]!;
  const name = await client.upload(png, `driftboard-sam-${Date.now()}.png`);
  const pts = (l: { x: number; y: number }[]) => JSON.stringify(l.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
  return runMask(client, {
    img: { class_type: 'LoadImage', inputs: { image: name } },
    ck: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: model } },
    pp: { class_type: 'PrimitiveString', inputs: { value: pts(pos) } },
    np: { class_type: 'PrimitiveString', inputs: { value: pts(neg) } },
    ...(opts.box ? { bb: { class_type: 'PrimitiveBoundingBox', inputs: { x: Math.max(0, Math.round(opts.box.x)), y: Math.max(0, Math.round(opts.box.y)), width: Math.max(1, Math.round(opts.box.w)), height: Math.max(1, Math.round(opts.box.h)) } } } : {}),
    sam: { class_type: 'SAM3_Detect', inputs: { model: ['ck', 0], image: ['img', 0], threshold: opts.threshold ?? 0.5, refine_iterations: 2, individual_masks: false, positive_coords: ['pp', 0], negative_coords: ['np', 0], ...(opts.box ? { bboxes: ['bb', 0] } : {}) } },
    ...saveMask('sam'),
  });
}
