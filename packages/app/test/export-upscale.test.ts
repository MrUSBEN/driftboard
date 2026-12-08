import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadProfileSet } from '@driftboard/profiles';
import { countFrames, ffmpegPath, probe } from '@driftboard/media';
import { upscaleRunner } from '../src/main/exportUpscale.ts';
import { pieceFrames, planPieces, upscaleTo, upscaleValues } from '../src/renderer/upscaleCalc.ts';

test('pieces cover every frame once, prefer clip cuts and leave no tiny end', () => {
  assert.deepEqual(planPieces(100, 200), [[0, 100]]);
  assert.deepEqual(planPieces(250, 100, [72, 144, 216]), [[0, 72], [72, 144], [144, 216], [216, 250]]);
  const p = planPieces(203, 100);
  assert.deepEqual(p, [[0, 100], [100, 195], [195, 203]]);
  assert.ok(planPieces(1000, 60, [3]).every(([a, b]) => b - a <= 60 && b > a));
});

test('sizes and values follow the Upscale dialog', () => {
  const src = { width: 672, height: 384 };
  const to = upscaleTo({ mp: 2 }, src);
  assert.ok(Math.abs(to.w / to.h - 672 / 384) < 0.01 && Math.abs(to.mp - 2) < 0.05);
  assert.equal(upscaleValues('upscale-rtx', 'a', { w: 1344, h: 768 }, src).scale, 2);
  assert.equal(upscaleValues('upscale-seedvr2', 'a', { w: 1344, h: 768 }, src).resolution, 768);
  assert.ok(pieceFrames('upscale-esrgan', src, to, 8e9) < pieceFrames('upscale-rtx', src, to, 8e9));
});

/** A ComfyUI that "upscales" with ffmpeg: it scales the uploaded file to the size the graph asks for. */
function fakeComfy(dir: string, fail = false) {
  const files = new Map<string, string>(), made = new Map<string, string>();
  let runs = 0;
  const client = {
    preflight: async () => ({ ok: true, missingNodes: [], missingModels: [] }),
    uploadFile: async (file: string, name: string) => { const d = path.join(dir, name); await fs.copyFile(file, d); files.set(name, d); return name; },
    submit: async (graph: Record<string, { inputs: Record<string, unknown> }>, id: string) => {
      runs++;
      const src = files.get(String(graph['10']!.inputs.file))!, out = path.join(dir, `${id}.mp4`);
      execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale=${graph['80']!.inputs['resize_type.width']}:${graph['80']!.inputs['resize_type.height']}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
      made.set(id, out);
    },
    waitFor: async () => (fail ? { type: 'error', message: 'out of memory', nodeType: 'RTX' } : { type: 'success' }),
    history: async (id: string) => ({ status: 'success', files: [{ nodeId: '91', filename: `${id}.mp4` }] }),
    view: async (f: { filename: string }) => fs.readFile(made.get(f.filename.replace(/\.mp4$/, ''))!),
    queueState: async () => 'unknown', interrupt: async () => {}, dequeue: async () => {},
  };
  return { client: client as never, runs: () => runs };
}

test('a video is upscaled in pieces and joined with its sound; the source is untouched', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'db-up-'));
  try {
    const src = path.join(dir, "it's a film.mp4");
    execFileSync(ffmpegPath(), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=128x72:r=24:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
    const before = await fs.readFile(src);
    const { profiles } = await loadProfileSet([{ dir: path.resolve('../../profiles'), source: 'bundled' }]);
    const profile = profiles.find((p) => p.manifest.id === 'upscale-rtx')!;
    const run = async (pieces: boolean, fail = false) => {
      const fake = fakeComfy(dir, fail);
      const up = upscaleRunner({ client: fake.client, profile, defaults: {}, choice: { method: 'upscale-rtx', pieces }, budget: 0, signal: new AbortController().signal });
      await up.check();
      const out = path.join(dir, `out-${pieces}.mp4`), seen: number[] = [];
      await up.upscale(src, out, { w: 256, h: 144 }, path.join(dir, 'tmp'), { cuts: [20, 40, 60], onProgress: (f) => seen.push(f) });
      return { out, runs: fake.runs(), seen };
    };
    const a = await run(true);   // budget 0: the smallest pieces (24 frames)
    assert.ok(a.runs >= 3);
    const info = await probe(a.out);
    assert.equal(info.width, 256); assert.equal(info.hasAudio, true);
    assert.equal(await countFrames(a.out), await countFrames(src));
    assert.equal(a.seen.at(-1), 1);
    const b = await run(false);
    assert.equal(b.runs, 1);
    assert.equal(await countFrames(b.out), 72);
    await assert.rejects(run(true, true), /RTX: out of memory/);
    assert.deepEqual(await fs.readFile(src), before);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
