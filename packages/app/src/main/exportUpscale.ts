/* Upscaling inside an export. It runs the same upscale profiles as the Upscale dialog, but straight on files:
   nothing is added to the project (no job, asset or canvas item). ComfyUI's own queue keeps it in line with other work.
   The upscalers hold every frame in memory, so a long video can be done in pieces and joined again. */
import { randomInt, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ComfyClient } from '@driftboard/adapter-comfy';
import { countFrames, cutPiece, joinWithSound, probe } from '@driftboard/media';
import { applySlots, type Profile, type SlotValues } from '@driftboard/profiles';
import { pieceFrames, planPieces, upscaleValues } from '../renderer/upscaleCalc.ts';

export interface UpscaleChoice {
  method: string;
  /** ESRGAN: the model file */
  model?: string;
  /** cut long videos into pieces that fit in memory; otherwise the whole video goes in at once */
  pieces: boolean;
}

export interface UpscaleEnv {
  client: ComfyClient;
  profile: Profile;
  /** the user's saved settings for this profile (Settings → ComfyUI) */
  defaults: Record<string, unknown>;
  choice: UpscaleChoice;
  /** memory one piece may use for its frames, bytes */
  budget: number;
  signal: AbortSignal;
  /** called before each run (unload the LLM) */
  before?: () => Promise<unknown>;
}

/** One seed for the whole export, so pieces of one film look alike. */
export function upscaleRunner(env: UpscaleEnv) {
  const { client, profile, choice, signal } = env;
  const slots = profile.manifest.slots;
  const seeds: SlotValues = {};
  for (const s of slots) if (s.type === 'number' && s.role === 'seed') seeds[s.id] = randomInt(0, Math.min(2 ** 47, (s.max ?? 2 ** 47) + 1));
  const known = new Set(slots.filter((s) => s.type === 'number' || s.type === 'enum' || s.type === 'boolean').map((s) => s.id));
  const saved = Object.fromEntries(Object.entries(env.defaults).filter(([k, v]) => known.has(k) && v !== undefined && v !== null && v !== ''));
  const valuesFor = (clip: string, to: { w: number; h: number }, src: { width: number; height: number }) =>
    ({ ...saved, ...seeds, ...upscaleValues(choice.method, clip, to, src, choice.model) }) as SlotValues;
  const stopped = () => { if (signal.aborted) throw new Error('Export cancelled'); };

  /** Fails early, with a plain message, when ComfyUI is not there or lacks a node or model. */
  const check = async () => {
    const graph = applySlots(profile, valuesFor('check.mp4', { w: 64, h: 64 }, { width: 32, height: 32 })).graph;
    const r = await client.preflight(profile.manifest, graph);
    if (!r.ok) throw new Error([
      r.missingNodes.length ? `ComfyUI is missing node(s): ${r.missingNodes.join(', ')}` : '',
      r.missingModels.length ? `missing model(s): ${r.missingModels.map((m) => `${m.name} (${m.kind})`).join(', ')}` : '',
    ].filter(Boolean).join('; '));
  };

  /** One run on ComfyUI: `file` upscaled, written to `dest`. */
  const runOne = async (file: string, dest: string, to: { w: number; h: number }, src: { width: number; height: number }, onProgress: (f: number) => void) => {
    stopped();
    try { await env.before?.(); } catch { /* freeing memory is best effort */ }
    const id = randomUUID();
    const name = await client.uploadFile(file, `driftboard_export_${id.slice(0, 12)}${path.extname(file)}`);
    const applied = applySlots(profile, valuesFor(name, to, src));
    stopped();
    await client.submit(applied.graph, id);
    const cancel = async () => {
      if ((await client.queueState(id).catch(() => 'unknown')) === 'pending') await client.dequeue(id).catch(() => {});
      else await client.interrupt(id).catch(() => {});
    };
    const onAbort = () => void cancel();
    signal.addEventListener('abort', onAbort);
    try {
      if (signal.aborted) await cancel();
      let top = 0;
      const end = await client.waitFor(id, (e) => { if (e.type === 'progress' && e.max > 0) { top = Math.max(top, e.value / e.max); onProgress(top); } }, { signal });
      stopped();
      if (end.type === 'error') throw new Error(end.nodeType ? `${end.nodeType}: ${end.message}` : end.message);
      if (end.type === 'interrupted') throw new Error('The upscale was stopped in ComfyUI.');
      if (end.type !== 'success') throw new Error('Lost contact with ComfyUI');
      const h = await client.history(id);
      const out = applied.outputs.find((o) => o.type === 'video');
      const f = h?.files.find((x) => x.nodeId === out?.node && /\.(mp4|webm|mov|mkv)$/i.test(x.filename));
      if (!f) throw new Error('ComfyUI finished without a video');
      await fs.writeFile(dest, await client.view(f));
    } finally { signal.removeEventListener('abort', onAbort); }
  };

  /**
   * `file` upscaled to `to`, written to `out` with its own sound. `cuts` = frames where a clip starts, preferred places to cut.
   * `tmp` = a folder for the working files (the caller removes it).
   */
  const upscale = async (file: string, out: string, to: { w: number; h: number }, tmp: string, opts: { cuts?: number[]; onProgress?: (fraction: number, piece: number, pieces: number) => void } = {}) => {
    const info = await probe(file);
    if (!info.width || !info.height) throw new Error(`${path.basename(file)} has no picture`);
    const src = { width: info.width, height: info.height };
    await fs.mkdir(tmp, { recursive: true });
    let spans: [number, number][] = [[0, 0]];
    if (choice.pieces) {
      const total = await countFrames(file, signal);
      spans = planPieces(total, pieceFrames(choice.method, src, to, env.budget), opts.cuts);
    }
    const done: string[] = [];
    for (const [i, [from, until]] of spans.entries()) {
      const tag = randomUUID().slice(0, 8);
      let part = file;
      if (spans.length > 1) { part = path.join(tmp, `${tag}-in.mp4`); await cutPiece(file, part, from, until, info.fps ?? 24, signal); }
      const made = path.join(tmp, `${tag}-out.mp4`);
      opts.onProgress?.(i / spans.length, i + 1, spans.length);
      await runOne(part, made, to, src, (f) => opts.onProgress?.((i + f) / spans.length, i + 1, spans.length));
      if (part !== file) await fs.rm(part, { force: true });
      done.push(made);
    }
    // pictures from the upscaler, sound from the source as it was (not encoded a second time)
    await joinWithSound(done, file, out, signal);
    for (const f of done) await fs.rm(f, { force: true });
    opts.onProgress?.(1, spans.length, spans.length);
  };

  return { check, upscale };
}
