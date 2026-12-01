import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { ffmpegPath, clipLook, lookMap, lookFilter, lookApply, previewFrame, clipSeries, analyzeChain, type Look } from '../src/index.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'driftboard-look-'));
const ff = (...a: string[]) => execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
const a = path.join(dir, 'a.mp4'), b = path.join(dir, 'b.mp4');
ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-pix_fmt', 'yuv420p', a);
ff('-i', a, '-vf', 'eq=brightness=-0.12:contrast=0.85:saturation=0.75', '-c:a', 'copy', '-pix_fmt', 'yuv420p', b);

test('the same look maps to itself; strength 0 changes nothing', () => {
  const l: Look = { y: [20, 60, 110, 160, 220], u: 120, v: 130, spread: 60 }, o: Look = { y: [40, 90, 130, 170, 230], u: 130, v: 120, spread: 80 };
  for (const m of [lookMap(l, l), lookMap(l, o, 0)]) { assert.ok(m.curve.every(([x, y]) => Math.abs(x - y) < 1e-6)); assert.deepEqual([m.du, m.dv, m.gain], [0, 0, 1]); }
});
test('a darker, flatter, greyer copy is brought back to the original look', async () => {
  const want = await clipLook(a, 0, 24), have = await clipLook(b, 0, 24);
  const out = path.join(dir, 'o.mp4'); await lookApply(b, out, lookFilter(lookMap(have, want)));
  const got = await clipLook(out, 0, 24);
  const off = (x: Look) => x.y.reduce((s, y, k) => s + Math.abs(y - want.y[k]!), 0) / 5;
  assert.ok(off(got) < off(have) * 0.35, `${off(have)} -> ${off(got)}`);
  assert.ok(Math.abs(got.spread - want.spread) < Math.abs(have.spread - want.spread));
  assert.equal((await clipSeries(out)).length, (await clipSeries(b)).length);
});
test('fade: the start is corrected, the end is left alone', async () => {
  const want = await clipLook(a, 0, 24), have = await clipLook(b, 0, 24), out = path.join(dir, 'f.mp4');
  await lookApply(b, out, lookFilter(lookMap(have, want), { atSec: 0, overSec: 1, side: 'start' }));
  const s = await clipSeries(out), o = await clipSeries(b);
  assert.ok(s[0]!.y - o[0]!.y > 8); assert.ok(Math.abs(s.at(-1)!.y - o.at(-1)!.y) < 2);
});
test('preview gives a picture with and without the filter', async () => {
  const m = lookMap(await clipLook(b, 0, 24), await clipLook(a, 0, 24));
  const p = await previewFrame(b, 5), q = await previewFrame(b, 5, lookFilter(m)); writeFileSync(path.join(dir, 'p.jpg'), q);
  assert.ok(p.length > 500 && statSync(path.join(dir, 'p.jpg')).size > 500 && !p.equals(q));
});
test('the check looks at the cut, not the file', async () => {
  const c = path.join(dir, 'c.mp4');   // dark first second, then like a
  ff('-f', 'lavfi', '-i', 'color=c=0x101010:s=320x180:r=24:d=1', '-i', a, '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-pix_fmt', 'yuv420p', c);
  const whole = await analyzeChain([{ file: a, to: 1 }, c], dir), cut = await analyzeChain([{ file: a, to: 1 }, { file: c, from: 24 }], dir);
  assert.ok(Math.abs(whole.clips[1]!.seamBrightness!) > 20); assert.ok(Math.abs(cut.clips[1]!.seamBrightness!) < 6, String(cut.clips[1]!.seamBrightness));
});
test('rows for clips that are not measured yet, and the whole clip against one of your choice', async () => {
  const { chainReport } = await import('../src/index.ts'); const f = { y: 120, u: 128, v: 128, sat: 30, spread: 200, edge: 20 };
  const c = (y: number, spread = 40) => ({ first: f, last: f, whole: { y, u: 128, v: 128, spread, contrast: 150 } });
  assert.deepEqual(chainReport([c(100), null, c(120)]).map((r) => r?.ref ?? null), [null, null, null]);
  assert.equal(chainReport([c(100), c(100), c(120)], 'prev')[2]!.brightnessPct, 20); assert.equal(chainReport([c(80), c(100), c(120)], 'first')[2]!.brightnessPct, 50);
  assert.equal(chainReport([c(100), c(100, 60), c(100)], 2)[1]!.saturationPct, 50); assert.equal(chainReport([c(100), c(100)], 0)[0]!.ref, undefined);
});
test('light and colour apart, and by hand', () => {
  const l: Look = { y: [20, 60, 110, 160, 230], u: 128, v: 128, spread: 40 }, o: Look = { y: [30, 80, 130, 180, 240], u: 120, v: 140, spread: 60 };
  const light = lookMap(l, o, { light: 1, color: 0 }), color = lookMap(l, o, { light: 0, color: 1 });
  assert.deepEqual([light.du, light.dv, light.gain], [0, 0, 1]); assert.ok(light.curve[2]![1] > 125); assert.deepEqual([color.du, color.dv, color.gain], [-8, 12, 1.5]); assert.ok(color.curve.every(([x, y]) => x === y));
  const by = lookMap(l, l, 1, { brightness: 10, warmth: 50, saturation: 20 }); assert.equal(by.curve[2]![1], 116); assert.ok(by.du < 0 && by.dv > 0); assert.equal(by.gain, 1.2);
});
