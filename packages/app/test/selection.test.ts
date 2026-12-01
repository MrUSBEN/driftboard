import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inSel, selBounds, simplify, traceMask } from '../src/renderer/sketch/selection.ts';

const W = 40, H = 30;
const mask = (f: (x: number, y: number) => boolean) => { const m = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m[y * W + x] = f(x, y) ? 1 : 0; return m; };
const same = (m: Uint8Array, s: ReturnType<typeof traceMask>) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inSel({ x: x + 0.5, y: y + 0.5 }, s) !== (m[y * W + x] === 1)) return false; return true; };
test('a mask becomes outlines that say the same for every pixel: parts, holes, touching corners, edges', () => {
  for (const f of [(x: number, y: number) => x > 3 && x < 12 && y > 4 && y < 20, (x: number, y: number) => Math.hypot(x - 20, y - 15) < 11 && Math.hypot(x - 20, y - 15) > 5, (x: number, y: number) => (x < 10 && y < 10) || (x >= 10 && x < 20 && y >= 10 && y < 20), (x: number, y: number) => (x + y) % 2 === 0, () => true, (x: number, y: number) => x === 39 || y === 0]) { const m = mask(f); assert.ok(same(m, traceMask(m, W, H)), String(f)); }
  assert.equal(traceMask(mask(() => false), W, H).length, 0);
  const ring = traceMask(mask((x, y) => Math.hypot(x - 20, y - 15) < 12), W, H)[0]!, r = simplify(ring, 0.75); assert.ok(r.length < ring.length * 0.7); const b = selBounds([r]); assert.ok(b.x1 - b.x0 > 21);
});
