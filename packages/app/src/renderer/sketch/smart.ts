/* Edit workspace: the smart selection brush. "Edges" mode works here, at once and without a model.
   - It reads a softened copy of the picture, so texture (hair, fabric, skin) does not count as an edge; only real borders do.
   - The colours you paint over are remembered for the whole stroke (several, not one average), so a big brush over a
     mixed area still knows what it is selecting.
   - Colours on a ring around the brush that look different count as the surroundings.
   - The middle of the brush is always taken; from there it spreads along the cheapest paths: every step costs a little, more
     across texture or colours unlike what you painted, much more across a real edge (measured against this picture's own edge
     levels) or into colours of the surroundings. It stops when its budget (five brush radii) is spent.
   - When you let go, small holes inside the stroke are filled and loose specks are dropped, so the outline stays clean.
   "AI object" mode sends the stroke as points to SAM3 on ComfyUI instead. */
import type { Mask } from './selection.ts';

const MAX_FG = 64, MAX_BG = 96;

export class SmartGrow {
  private w: number; private h: number;
  /** softened colour per pixel in an opponent space (light, red-green, yellow-blue) and how strong an edge is there */
  private col: Float32Array; private edge: Float32Array; private edgeRef: number;
  private fg: number[][] = []; private bg: number[][] = []; private ver = 1;
  private stepC: Float32Array; private stepV: Int32Array;
  /** what this stroke took (1) */
  private got: Uint8Array; private cost: Float32Array; private costV: Int32Array; private stamp = 0;
  private md: ImageData; private orig: Uint8Array; private bb: { x0: number; y0: number; x1: number; y1: number } | null = null; private dirty = false;
  private r = 1;
  constructor(img: ImageData, private m: Mask, private off: boolean, private tol: number) {
    const w = (this.w = img.width), h = (this.h = img.height), n = w * h;
    const soft = soften(img.data, w, h); this.col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const R = soft[i * 3]!, G = soft[i * 3 + 1]!, B = soft[i * 3 + 2]!; this.col[i * 3] = (0.3 * R + 0.59 * G + 0.11 * B) * 0.6; this.col[i * 3 + 1] = R - G; this.col[i * 3 + 2] = (R + G) / 2 - B; }
    this.edge = edges(this.col, w, h);
    // what counts as an edge in this picture: its strongest eighth of edge values (sampled)
    const smp: number[] = []; for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 20000))) smp.push(this.edge[i]!); smp.sort((a, b) => a - b); this.edgeRef = Math.max(3, smp[Math.floor(smp.length * 0.88)] ?? 10);
    this.stepC = new Float32Array(n); this.stepV = new Int32Array(n);
    this.got = new Uint8Array(n); this.cost = new Float32Array(n); this.costV = new Int32Array(n);
    this.md = m.c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h);
    this.orig = new Uint8Array(n); for (let i = 0; i < n; i++) this.orig[i] = this.md.data[i * 4 + 3]!;
  }
  private near(i: number, list: number[][]) {
    const c = this.col; let best = Infinity;
    for (const s of list) { const a = c[i * 3]! - s[0]!, b = c[i * 3 + 1]! - s[1]!, d = c[i * 3 + 2]! - s[2]!; const v = a * a + b * b + d * d; if (v < best) best = v; }
    return Math.sqrt(best);
  }
  /** What one step into pixel i costs: more across edges, more for colours unlike the painted ones, a lot for colours of the surroundings. */
  private step(i: number) {
    if (this.stepV[i] === this.ver) return this.stepC[i]!;
    const e = this.edge[i]! / this.edgeRef, cf = this.near(i, this.fg) / this.tol;
    let v = 1 + 8 * e * e + 1.5 * cf * cf;
    if (this.bg.length) { const cb = this.near(i, this.bg) / this.tol, q = cf / (cf + cb + 1e-3), k = Math.max(0, q * 2 - 0.8); v += 30 * k * k; }
    v = Math.min(v, 1e4); this.stepC[i] = v; this.stepV[i] = this.ver; return v;
  }
  private add(list: number[][], i: number, max: number) {
    const s = [this.col[i * 3]!, this.col[i * 3 + 1]!, this.col[i * 3 + 2]!];
    if (list.some((x) => (x[0]! - s[0]!) ** 2 + (x[1]! - s[1]!) ** 2 + (x[2]! - s[2]!) ** 2 < (this.tol * 0.4) ** 2)) return false;
    list.push(s); if (list.length > max) list.splice(1, 1); return true;
  }
  /** One dab at (x, y) in mask pixels with radius r (mask pixels). */
  dab(x: number, y: number, r: number) {
    const { w, h } = this; this.r = Math.max(this.r, r);
    const cx = Math.round(x), cy = Math.round(y), ri = Math.max(1, Math.round(r)), core = Math.max(1, ri * 0.45);
    const under: number[] = [], coreIds: number[] = [];
    for (let yy = Math.max(0, cy - ri); yy <= Math.min(h - 1, cy + ri); yy++) for (let xx = Math.max(0, cx - ri); xx <= Math.min(w - 1, cx + ri); xx++) {
      const d = (xx - cx) ** 2 + (yy - cy) ** 2; if (d > ri * ri) continue; const i = yy * w + xx; under.push(i); if (d <= core * core) coreIds.push(i);
    }
    if (!under.length) return;
    // learn: the shades under the brush (not the edges it crosses), and the surroundings on a ring around it that look different
    let changed = false; const flat = under.filter((i) => this.edge[i]! < this.edgeRef), src = flat.length ? flat : under;
    for (let k = 0; k < src.length; k += Math.max(1, Math.floor(src.length / 80))) changed = this.add(this.fg, src[k]!, MAX_FG) || changed;
    if (changed) this.ver++;
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2, xx = Math.round(cx + 2.5 * ri * Math.cos(a)), yy = Math.round(cy + 2.5 * ri * Math.sin(a));
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const i = yy * w + xx;
      if (this.near(i, this.fg) > this.tol * 0.7 && this.add(this.bg, i, MAX_BG)) changed = true;
    }
    if (changed) this.ver++;
    // grow: cheapest paths from the brush, until the budget is spent (a bucket queue on half-step costs)
    const st = ++this.stamp, budget = 5 * ri, Q = 2, nb = Math.ceil(budget * Q) + 1, buckets: number[][] = Array.from({ length: nb }, () => []);
    const seed = (i: number) => { if (this.costV[i] === st && this.cost[i] === 0) return; this.costV[i] = st; this.cost[i] = 0; buckets[0]!.push(i); };
    for (const i of coreIds) seed(i);
    for (const i of under) if (this.edge[i]! < this.edgeRef && this.near(i, this.fg) < this.tol) seed(i);
    let x0 = cx, y0 = cy, x1 = cx, y1 = cy;
    for (let b = 0; b < nb; b++) {
      const list = buckets[b]!;
      for (let k = 0; k < list.length; k++) {
        const i = list[k]!; const c = this.cost[i]!; if (Math.floor(c * Q) !== b) continue;   // a cheaper way was found later
        this.got[i] = 1; const ix = i % w, iy = (i / w) | 0;
        if (ix < x0) x0 = ix; if (ix > x1) x1 = ix; if (iy < y0) y0 = iy; if (iy > y1) y1 = iy;
        for (let n = 0; n < 4; n++) {
          const nx = n === 0 ? ix - 1 : n === 1 ? ix + 1 : ix, ny = n === 2 ? iy - 1 : n === 3 ? iy + 1 : iy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const j = ny * w + nx;
          const nc = c + this.step(j); if (nc > budget) continue;
          if (this.costV[j] === st && this.cost[j]! <= nc) continue;
          this.costV[j] = st; this.cost[j] = nc; buckets[Math.floor(nc * Q)]!.push(j);
        }
      }
    }
    const bx = this.bb; this.bb = bx ? { x0: Math.min(bx.x0, x0), y0: Math.min(bx.y0, y0), x1: Math.max(bx.x1, x1), y1: Math.max(bx.y1, y1) } : { x0, y0, x1, y1 };
    this.dirty = true;
  }
  /** Show the stroke so far in the mask (while painting). */
  flush() { if (this.dirty) { this.dirty = false; this.paint(); } }
  /** End of the stroke: fill small holes, drop specks, then write the final result. */
  finish() { if (!this.bb) return; clean(this.got, this.w, this.h, this.bb, this.r); this.paint(); }
  private paint() {
    const b = this.bb; if (!b) return; const a = this.md.data, v = this.off ? 0 : 255, w = this.w;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) { const i = y * w + x, p = i * 4; a[p] = a[p + 1] = a[p + 2] = 255; a[p + 3] = this.got[i] ? v : this.orig[i]!; }
    this.m.c.getContext('2d')!.putImageData(this.md, 0, 0, b.x0, b.y0, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1);
  }
}

/** Box blur (radius 2, twice) of the colours: texture evens out, real borders stay. */
function soften(px: Uint8ClampedArray, w: number, h: number): Float32Array {
  let a = new Float32Array(w * h * 3); for (let i = 0; i < w * h; i++) { a[i * 3] = px[i * 4]!; a[i * 3 + 1] = px[i * 4 + 1]!; a[i * 3 + 2] = px[i * 4 + 2]!; }
  const R = 2;
  for (let pass = 0; pass < 2; pass++) for (const horiz of [true, false]) {
    const out = new Float32Array(a.length), len = horiz ? w : h, lines = horiz ? h : w;
    for (let l = 0; l < lines; l++) for (let c = 0; c < 3; c++) {
      const at = (k: number) => (horiz ? l * w + k : k * w + l) * 3 + c;
      let sum = 0; for (let k = -R; k <= R; k++) sum += a[at(Math.min(len - 1, Math.max(0, k)))]!;
      for (let k = 0; k < len; k++) { out[at(k)] = sum / (2 * R + 1); sum += a[at(Math.min(len - 1, k + R + 1))]! - a[at(Math.max(0, k - R))]!; }
    }
    a = out;
  }
  return a;
}
/** Edge strength per pixel: Sobel on the softened colours (all three channels, equal weight). */
function edges(c: Float32Array, w: number, h: number): Float32Array {
  const e = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let g = 0;
    for (let ch = 0; ch < 3; ch++) {
      const v = (dx: number, dy: number) => c[((y + dy) * w + x + dx) * 3 + ch]!;
      const gx = v(1, -1) + 2 * v(1, 0) + v(1, 1) - v(-1, -1) - 2 * v(-1, 0) - v(-1, 1);
      const gy = v(-1, 1) + 2 * v(0, 1) + v(1, 1) - v(-1, -1) - 2 * v(0, -1) - v(1, -1);
      g += gx * gx + gy * gy;
    }
    e[y * w + x] = Math.sqrt(g) / 4;
  }
  return e;
}
/** Inside a box: fill holes the stroke left (up to a few brush areas), then drop pieces much smaller than the brush. */
function clean(got: Uint8Array, w: number, h: number, b: { x0: number; y0: number; x1: number; y1: number }, r: number) {
  const x0 = Math.max(0, b.x0 - 1), y0 = Math.max(0, b.y0 - 1), x1 = Math.min(w - 1, b.x1 + 1), y1 = Math.min(h - 1, b.y1 + 1);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, lab = new Int32Array(bw * bh), q = new Int32Array(bw * bh);
  const maxHole = Math.PI * r * r * 3, minPiece = Math.max(6, Math.PI * r * r * 0.08);
  const comps = (want: 0 | 1, act: (cells: number[], edge: boolean) => void) => {
    lab.fill(0); let id = 0;
    for (let s = 0; s < bw * bh; s++) {
      if (lab[s] || got[(y0 + ((s / bw) | 0)) * w + x0 + (s % bw)] !== want) continue;
      id++; let qh = 0, qt = 0; q[qt++] = s; lab[s] = id; const cells: number[] = []; let edge = false;
      while (qh < qt) {
        const c = q[qh++]!; const cx = c % bw, cy = (c / bw) | 0; cells.push((y0 + cy) * w + x0 + cx);
        if (cx === 0 || cy === 0 || cx === bw - 1 || cy === bh - 1) edge = true;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue; const n = ny * bw + nx;
          if (lab[n] || got[(y0 + ny) * w + x0 + nx] !== want) continue; lab[n] = id; q[qt++] = n;
        }
      }
      act(cells, edge);
    }
  };
  comps(0, (cells, edge) => { if (!edge && cells.length <= maxHole) for (const i of cells) got[i] = 1; });   // holes
  comps(1, (cells) => { if (cells.length < minPiece) for (const i of cells) got[i] = 0; });                    // specks
}

/** The visible picture scaled to a mask's size. */
export function pictureAt(flat: HTMLCanvasElement, m: Mask): ImageData {
  const c = document.createElement('canvas'); c.width = m.c.width; c.height = m.c.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high'; g.drawImage(flat, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height);
}

/** Up to n points spread evenly along a stroke. */
export function spread<T>(pts: T[], n: number): T[] { if (pts.length <= n) return pts; const out: T[] = []; for (let i = 0; i < n; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (n - 1))]!); return out; }
