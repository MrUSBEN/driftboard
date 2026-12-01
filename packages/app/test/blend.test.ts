import { test } from 'node:test';
import assert from 'node:assert/strict';
import { align, alphaAt, blend, blendPatch, colourField, lumaAt, placeOf, rgbAt, signedDistance, spill } from '../src/renderer/editArea/blend.ts';

const W = 480, H = 320;
/** A picture with shapes and texture, as a function so it can be sampled anywhere. */
const pic = (x: number, y: number): [number, number, number] => { const a = 90 + 60 * Math.sin(x / 23) * Math.cos(y / 17) + 30 * Math.sin((x + 2 * y) / 9), k = (Math.floor(x / 60) + Math.floor(y / 50)) % 2 ? 25 : 0; return [a + k, a * 0.8 + 40, 200 - a * 0.6 + k]; };
const disk = (x: number, y: number) => Math.hypot(x - 300, y - 150) < 45;
const draw = (f: (x: number, y: number) => [number, number, number]) => { const d = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = f(x, y), i = (y * W + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; } return d; };
// the "model": shifts 5.5 px and -3 px, stretches 1.5 %, warms and darkens everything, and paints a bright disk
const K = 1.015, SX = 5.5, SY = -3;
const toPic = (x: number, y: number): [number, number] => [(x - SX - W / 2) / K + W / 2, (y - SY - H / 2) / K + H / 2];
const cast = (c: [number, number, number]): [number, number, number] => [c[0] * 0.9 + 8, c[1] * 0.86, c[2] * 0.8 - 4];
const edited = draw((x, y) => { const [u, v] = toPic(x, y); return cast(disk(u, v) ? [235, 225, 90] : pic(u, v)); });
const orig = draw(pic);
const mw = 240, mh = 160, mask = new Uint8Array(mw * mh); for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) if (Math.hypot(x * 2 - 300, y * 2 - 150) < 62) mask[y * mw + x] = 1;
const sd = signedDistance(mask, mw, mh).map((v) => v * 2);

test('signed distance and the soft edge: nothing outside, full inside, fading inwards', () => {
  assert.ok(Math.abs(sd[75 * mw + 150]! + 62) < 4); assert.ok(sd[0]! > 200);
  assert.equal(alphaAt(0.5, 0, 10), 0); assert.equal(alphaAt(-20, 0, 10), 1); assert.ok(alphaAt(-5, 0, 10) > 0.4 && alphaAt(-5, 0, 10) < 0.6); assert.ok(alphaAt(4, 8, 10) > 0);
});
test('align finds shift and stretch from what is outside the selection, through a colour cast', () => {
  const w = 240, h = 160, wt = new Float32Array(w * h).map((_, i) => (sd[i]! > 8 ? 1 : 0));
  const s = align(lumaAt(orig, W, H, w, h), lumaAt(edited, W, H, w, h), wt, w, h);
  // a picture point x is in the edit at (x - W/2) * K + W/2 + SX
  assert.ok(Math.abs(s.tx * W - SX) < 0.7, `tx ${s.tx * W}`); assert.ok(Math.abs(s.ty * H - SY) < 0.7, `ty ${s.ty * H}`); assert.ok(Math.abs(s.sx - (K - 1)) < 0.004 && Math.abs(s.sy - (K - 1)) < 0.004, `${s.sx} ${s.sy}`);
  const p = placeOf(s, W, H); assert.ok(p.w < W && p.h < H);
});
test('blend: outside identical, the new thing is there, colour fits, no seam', () => {
  const lined = draw((x, y) => cast(disk(x, y) ? [235, 225, 90] : pic(x, y)));   // the edit after lining up
  const fw = 160, fh = 107, o = rgbAt(orig, W, H, fw, fh), e = rgbAt(lined, W, H, fw, fh);
  const fsd = new Float32Array(fw * fh); for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) fsd[y * fw + x] = sd[Math.min(mh - 1, Math.floor((y * mh) / fh)) * mw + Math.min(mw - 1, Math.floor((x * mw) / fw))]! / 3;
  const field = colourField(o, e, fsd, fw, fh, 14);
  const { out, box } = blend({ orig, edit: lined, W, H, sd, mw, mh, grow: 0, feather: 10, opacity: 1, match: 1, field, fw, fh });
  let off = 0, seam = 0, seamN = 0, raw = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, r = Math.hypot(x - 300, y - 150); if (r > 65) off += Math.abs(out[i]! - orig[i]!) + Math.abs(out[i + 2]! - orig[i + 2]!); if (r > 48 && r < 60) { seam += Math.abs(out[i]! - orig[i]!) + Math.abs(out[i + 2]! - orig[i + 2]!); raw += Math.abs(lined[i]! - orig[i]!) + Math.abs(lined[i + 2]! - orig[i + 2]!); seamN += 2; } }
  assert.equal(off, 0, 'not one pixel outside'); assert.ok(box && box.x0 >= 236 && box.x1 <= 364);
  assert.ok(seam / seamN < (raw / seamN) * 0.5, `${raw / seamN} -> ${seam / seamN}`);
  const c = (150 * W + 300) * 4; assert.ok(out[c]! > 215 && out[c + 1]! > 200 && out[c + 2]! < 130, `${out[c]} ${out[c + 1]} ${out[c + 2]}`);
  assert.ok(spill(o, e, field, fsd, fw * fh, 0, 5) < 0.05);
  // a selection that cuts through the disk is noticed
  const small = fsd.map((v) => v + 8); assert.ok(spill(o, e, colourField(o, e, small, fw, fh, 14), small, fw * fh, 0, 5) > 0.3);
});
test('nothing to line up by: a blank surround is not moved by the noise of the model', () => {
  const w = 200, h = 120, a = new Float32Array(w * h).fill(255), b = a.map((_, i) => 254 - ((i * 7919) % 13) / 6), wt = a.map(() => 1);
  assert.deepEqual(align(a, b, wt, w, h), { tx: 0, ty: 0, sx: 0, sy: 0 });
});
test('the patch laid over the original gives the blended picture', () => {
  const lined = draw((x, y) => cast(disk(x, y) ? [235, 225, 90] : pic(x, y))), fw = 160, fh = 107, o = rgbAt(orig, W, H, fw, fh), e = rgbAt(lined, W, H, fw, fh);
  const fsd = new Float32Array(fw * fh); for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) fsd[y * fw + x] = sd[Math.min(mh - 1, Math.floor((y * mh) / fh)) * mw + Math.min(mw - 1, Math.floor((x * mw) / fw))]! / 3;
  const field = colourField(o, e, fsd, fw, fh, 14), q = { W, H, sd, mw, mh, grow: 0, feather: 10, opacity: 1, match: 1, field, fw, fh }, want = blend({ orig, edit: lined, ...q }).out;
  const p = blendPatch({ ...q, read: (x, y, w, h) => { const d = new Uint8ClampedArray(w * h * 4); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let c = 0; c < 4; c++) d[(j * w + i) * 4 + c] = lined[((j + y) * W + i + x) * 4 + c]!; return d; } })!;
  let max = 0; for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = (j * W + i) * 4, inside = i >= p.x && j >= p.y && i < p.x + p.w && j < p.y + p.h, s = ((j - p.y) * p.w + i - p.x) * 4, al = inside ? p.data[s + 3]! / 255 : 0; for (let c = 0; c < 3; c++) max = Math.max(max, Math.abs(orig[k + c]! * (1 - al) + (inside ? p.data[s + c]! : 0) * al - want[k + c]!)); }
  assert.ok(max < 2.5, String(max)); assert.ok(p.w < W / 2);
});
