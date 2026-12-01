import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { ffmpegPath, renderTimeline, frameSpans, type RenderPlan, type RenderClip } from '../src/index.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'driftboard-join-'));
const clip = (start: number, duration: number, more: Partial<RenderClip> = {}): RenderClip => ({ kind: 'video', file: 'x', start, duration, trimStart: 0, speed: 1, volume: 1, layer: 0, ...more });

test('clips that touch share a frame; hair-thin gaps close, real gaps stay', () => {
  const a = clip(0, 10.13), b = clip(10.13, 10.63), c = clip(20.8, 1), d = clip(23, 1);
  const s = frameSpans([a, b, c, d], 24);
  assert.deepEqual(s.get(a), { from: 0, to: 243 });
  assert.equal(s.get(b)!.from, 243);
  assert.equal(s.get(b)!.to, s.get(c)!.from);        // 0.04 s gap: held
  assert.ok(s.get(d)!.from - s.get(c)!.to > 20);     // 1.2 s gap: kept black
});

test('no black frame at joins when a file says it is longer than its pictures', async () => {
  // 243 frames of picture (10.125 s at 24 fps scaled down to 51 frames = 2.125 s) with sound that runs longer: the file says 2.13+ s
  const mk = (name: string, color: string) => { const f = path.join(dir, name); execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=2.125`, '-f', 'lavfi', '-i', 'sine=d=2.15', '-pix_fmt', 'yuv420p', f]); return f; };
  const r = mk('r.mp4', 'red'), b = mk('b.mp4', 'white');
  const clips: RenderClip[] = [clip(0, 2.15, { file: r }), clip(2.15, 2.15, { file: b }), clip(4.3, 1.93, { file: r, trimStart: 0.217 }), clip(6.23, 2.15, { file: b })];
  const plan: RenderPlan = { width: 160, height: 90, fps: 24, duration: 8.38, clips };
  const out = path.join(dir, 'o.mp4'); await renderTimeline(plan, out);
  const e = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', out, '-vf', 'blackdetect=d=0.01:pix_th=0.1', '-an', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.ok(!/black_start/.test(e), e.split(String.fromCharCode(10)).filter((l) => /black/.test(l)).join('; '));
});

test('every start lands on its own frame: no clip begins one frame early and ends one frame short', async () => {
  const mk = (name: string, color: string) => { const f = path.join(dir, name); execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24`, '-frames:v', '73', '-pix_fmt', 'yuv420p', f]); return f; };
  const fs = [mk('s1.mp4', 'red'), mk('s2.mp4', 'white'), mk('s3.mp4', 'green'), mk('s4.mp4', 'yellow')];
  const clips = fs.map((f, i) => clip(i * 3.04, 3.04, { file: f })), out = path.join(dir, 's.mp4');
  await renderTimeline({ width: 160, height: 90, fps: 24, duration: 12.16, clips }, out);
  const e = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', out, '-vf', 'blackdetect=d=0.01:pix_th=0.1', '-an', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.ok(!/black_start/.test(e), e.split(String.fromCharCode(10)).filter((l) => /black/.test(l)).join('; '));
});

test('progress reaches 1 so "Exporting" can end', async () => {
  const f = path.join(dir, 'g.mp4'); execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=24:d=1', '-pix_fmt', 'yuv420p', f]);
  let last = 0; await renderTimeline({ width: 160, height: 90, fps: 24, duration: 1, clips: [clip(0, 1, { file: f })] }, path.join(dir, 'p.mp4'), { onProgress: (x) => { last = x; } });
  assert.equal(last, 1);
});
