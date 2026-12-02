/* Edit workspace: the smart selection brush. "Edges" mode works here, at once and without a model: every dab grows from the
   colours under the brush into neighbouring pixels that look alike, and stops where the colour jumps (an edge). It reaches at most
   a few brush sizes away, so it never floods the whole picture. "AI object" mode sends the stroke as points to SAM3 on ComfyUI. */
import type { Mask } from './selection.ts';

export class SmartGrow {
  private w: number; private h: number; private px: Uint8ClampedArray;
  private md: ImageData; private seen: Int32Array; private stamp = 0; private q: Int32Array;
  private dirty: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** `img` = the visible picture at the mask's size; `m` = the selection mask that the strokes change. */
  constructor(img: ImageData, private m: Mask, private off: boolean, private tol: number) {
    this.w = img.width; this.h = img.height; this.px = img.data;
    this.md = m.c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, this.w, this.h);
    this.seen = new Int32Array(this.w * this.h); this.q = new Int32Array(this.w * this.h);
  }
  private dist(i: number, r: number, g: number, b: number) { const p = this.px, dr = p[i * 4]! - r, dg = p[i * 4 + 1]! - g, db = p[i * 4 + 2]! - b; return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db); }
  private pdist(i: number, j: number) { const p = this.px; return this.dist(j, p[i * 4]!, p[i * 4 + 1]!, p[i * 4 + 2]!); }
  /** One dab at (x, y) in mask pixels with radius r (mask pixels). */
  dab(x: number, y: number, r: number) {
    const { w, h, px } = this; const st = ++this.stamp; const tol = this.tol, step = tol * 0.55, reach = r * 2.6, reach2 = reach * reach;
    const cx = Math.round(x), cy = Math.round(y), ri = Math.max(1, Math.round(r));
    // the colour under the brush: the median of each channel, so a little of the edge under the brush does not decide
    const rs: number[] = [], gs: number[] = [], bs: number[] = [];
    for (let yy = Math.max(0, cy - ri); yy <= Math.min(h - 1, cy + ri); yy++) for (let xx = Math.max(0, cx - ri); xx <= Math.min(w - 1, cx + ri); xx++) {
      if ((xx - cx) ** 2 + (yy - cy) ** 2 > ri * ri) continue; const i = (yy * w + xx) * 4; rs.push(px[i]!); gs.push(px[i + 1]!); bs.push(px[i + 2]!);
    }
    if (!rs.length) return; const med = (a: number[]) => a.sort((u, v) => u - v)[a.length >> 1]!; const R = med(rs), G = med(gs), B = med(bs);
    let qh = 0, qt = 0;
    for (let yy = Math.max(0, cy - ri); yy <= Math.min(h - 1, cy + ri); yy++) for (let xx = Math.max(0, cx - ri); xx <= Math.min(w - 1, cx + ri); xx++) {
      if ((xx - cx) ** 2 + (yy - cy) ** 2 > ri * ri) continue; const i = yy * w + xx;
      if (this.dist(i, R, G, B) <= tol * 1.4 || (xx === cx && yy === cy)) { this.seen[i] = st; this.q[qt++] = i; }
    }
    let x0 = cx, y0 = cy, x1 = cx, y1 = cy; const a = this.md.data, v = this.off ? 0 : 255;
    while (qh < qt) {
      const i = this.q[qh++]!; const ix = i % w, iy = (i / w) | 0;
      a[i * 4] = a[i * 4 + 1] = a[i * 4 + 2] = 255; a[i * 4 + 3] = v;
      if (ix < x0) x0 = ix; if (ix > x1) x1 = ix; if (iy < y0) y0 = iy; if (iy > y1) y1 = iy;
      for (let n = 0; n < 4; n++) {
        const nx = n === 0 ? ix - 1 : n === 1 ? ix + 1 : ix, ny = n === 2 ? iy - 1 : n === 3 ? iy + 1 : iy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const j = ny * w + nx; if (this.seen[j] === st) continue;
        if ((nx - cx) ** 2 + (ny - cy) ** 2 > reach2) continue;
        if (this.dist(j, R, G, B) > tol || this.pdist(i, j) > step) continue;   // not alike, or a jump in colour: an edge
        this.seen[j] = st; this.q[qt++] = j;
      }
    }
    const d = this.dirty; this.dirty = d ? { x0: Math.min(d.x0, x0), y0: Math.min(d.y0, y0), x1: Math.max(d.x1, x1), y1: Math.max(d.y1, y1) } : { x0, y0, x1, y1 };
  }
  /** Write what changed into the mask canvas. */
  flush() {
    const d = this.dirty; if (!d) return; this.dirty = null;
    this.m.c.getContext('2d')!.putImageData(this.md, 0, 0, d.x0, d.y0, d.x1 - d.x0 + 1, d.y1 - d.y0 + 1);
  }
}

/** The visible picture scaled to a mask's size. */
export function pictureAt(flat: HTMLCanvasElement, m: Mask): ImageData {
  const c = document.createElement('canvas'); c.width = m.c.width; c.height = m.c.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high'; g.drawImage(flat, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height);
}

/** Up to n points spread evenly along a stroke. */
export function spread<T>(pts: T[], n: number): T[] { if (pts.length <= n) return pts; const out: T[] = []; for (let i = 0; i < n; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (n - 1))]!); return out; }
