/* Edit workspace: Quick selection (no model). While you drag, only the brush trail is drawn; the selection is worked out
   once, when you let go, so a long or big stroke never slows painting down or freezes the app.
   - It reads a softened copy of the picture around the stroke, so texture (hair, fabric, skin) does not count as an edge; only
     real borders do.
   - The colours under the trail are what you are selecting (several, not one average); colours on a ring around it that look
     different count as the surroundings.
   - The middle of the trail is always taken; from there it spreads along the cheapest paths: every step costs a little, more
     across texture or colours unlike what you painted, much more across a real edge (measured against this area's own edge
     levels) or into colours of the surroundings. It stops when its budget (five brush radii) is spent, and in any case after
     a fixed time, so the result can be smaller but the app never hangs.
   - Small holes inside the result are filled and loose specks are dropped, so the outline stays clean. */
import type { Mask } from './selection.ts';
import type { Pt } from './model.ts';

const MAX_FG = 40, MAX_BG = 56, TIME_MS = 900;

/** Grow a selection from a stroke (points in mask pixels, brush radius r in mask pixels) and write it into the mask:
 *  added, or taken off when off is true. Returns false when nothing came of it. */
export function quickSelect(img: ImageData, m: Mask, pts: Pt[], r: number, off: boolean, tol: number): boolean {
  const W = img.width, H = img.height, ri = Math.max(1, r), budget = 5 * ri;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const p of pts) { bx0 = Math.min(bx0, p.x); by0 = Math.min(by0, p.y); bx1 = Math.max(bx1, p.x); by1 = Math.max(by1, p.y); }
  if (!pts.length) return false;
  const pad = Math.ceil(budget + ri + 3);
  const x0 = Math.max(0, Math.floor(bx0 - pad)), y0 = Math.max(0, Math.floor(by0 - pad)), x1 = Math.min(W - 1, Math.ceil(bx1 + pad)), y1 = Math.min(H - 1, Math.ceil(by1 + pad));
  if (x1 < x0 || y1 < y0) return false;
  const w = x1 - x0 + 1, h = y1 - y0 + 1, n = w * h;
  // the trail and its middle, drawn in this area
  const tc = document.createElement('canvas'); tc.width = w; tc.height = h; const tg = tc.getContext('2d', { willReadFrequently: true })!;
  const line = (width: number, color: string) => { tg.strokeStyle = color; tg.fillStyle = color; tg.lineWidth = width; tg.lineCap = tg.lineJoin = 'round'; tg.beginPath(); pts.forEach((p, i) => i ? tg.lineTo(p.x - x0, p.y - y0) : tg.moveTo(p.x - x0, p.y - y0)); if (pts.length === 1) tg.lineTo(pts[0]!.x - x0 + 0.01, pts[0]!.y - y0); tg.stroke(); };
  line(ri * 2, '#f00'); line(Math.max(1, ri * 0.9), '#ff0');   // red = under the brush, yellow (red + green) = the middle
  const td = tg.getImageData(0, 0, w, h).data;
  // colours of the area, softened, in an opponent space (light, red-green, yellow-blue), and edge strength
  const px = new Uint8ClampedArray(n * 4), src = img.data;
  for (let y = 0; y < h; y++) px.set(src.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x1 + 1) * 4), y * w * 4);
  const soft = soften(px, w, h), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const R = soft[i * 3]!, G = soft[i * 3 + 1]!, B = soft[i * 3 + 2]!; col[i * 3] = (0.3 * R + 0.59 * G + 0.11 * B) * 0.6; col[i * 3 + 1] = R - G; col[i * 3 + 2] = (R + G) / 2 - B; }
  const edge = edges(col, w, h);
  const smp: number[] = []; for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 20000))) smp.push(edge[i]!); smp.sort((a, b) => a - b);
  const edgeRef = Math.max(3, smp[Math.floor(smp.length * 0.88)] ?? 10);
  const near = (i: number, list: number[][]) => { let best = Infinity; const a0 = col[i * 3]!, a1 = col[i * 3 + 1]!, a2 = col[i * 3 + 2]!; for (const s of list) { const a = a0 - s[0]!, b = a1 - s[1]!, d = a2 - s[2]!; const v = a * a + b * b + d * d; if (v < best) best = v; } return Math.sqrt(best); };
  const add = (list: number[][], i: number, max: number) => {
    if (list.length >= max) return; const s = [col[i * 3]!, col[i * 3 + 1]!, col[i * 3 + 2]!];
    if (!list.some((q) => (q[0]! - s[0]!) ** 2 + (q[1]! - s[1]!) ** 2 + (q[2]! - s[2]!) ** 2 < (tol * 0.4) ** 2)) list.push(s);
  };
  // what you painted over (flat parts first), then the surroundings on a ring around each trail point
  const under: number[] = [], core: number[] = [];
  for (let i = 0; i < n; i++) { if (td[i * 4]! > 127) { under.push(i); if (td[i * 4 + 1]! > 127) core.push(i); } }
  if (!under.length) return false;
  const fg: number[][] = [], bg: number[][] = [];
  const flat = under.filter((i) => edge[i]! < edgeRef), from = flat.length ? flat : under;
  for (let k = 0, st = Math.max(1, Math.floor(from.length / 600)); k < from.length; k += st) add(fg, from[k]!, MAX_FG);
  const ringStep = Math.max(1, Math.floor(pts.length / 24));
  for (let pi = 0; pi < pts.length; pi += ringStep) for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2, xx = Math.round(pts[pi]!.x - x0 + 2.5 * ri * Math.cos(a)), yy = Math.round(pts[pi]!.y - y0 + 2.5 * ri * Math.sin(a));
    if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const i = yy * w + xx;
    if (td[i * 4]! <= 127 && near(i, fg) > tol * 0.7) add(bg, i, MAX_BG);
  }
  const stepC = new Float32Array(n).fill(-1);
  const step = (i: number) => {
    const c0 = stepC[i]!; if (c0 >= 0) return c0;
    const e = edge[i]! / edgeRef, cf = near(i, fg) / tol; let v = 1 + 8 * e * e + 1.5 * cf * cf;
    if (bg.length) { const cb = near(i, bg) / tol, q = cf / (cf + cb + 1e-3), k = Math.max(0, q * 2 - 0.8); v += 30 * k * k; }
    v = Math.min(v, 1e4); stepC[i] = v; return v;
  };
  // grow from the whole trail at once along the cheapest paths (a bucket queue on half-step costs)
  const Q = 2, nb = Math.ceil(budget * Q) + 1, buckets: number[][] = Array.from({ length: nb }, () => []);
  const cost = new Float32Array(n).fill(Infinity), got = new Uint8Array(n);
  const seed = (i: number) => { if (cost[i] === 0) return; cost[i] = 0; buckets[0]!.push(i); };
  for (const i of core) seed(i);
  for (const i of under) if (edge[i]! < edgeRef && near(i, fg) < tol) seed(i);
  const until = performance.now() + TIME_MS; let pops = 0;
  outer: for (let b = 0; b < nb; b++) {
    const list = buckets[b]!;
    for (let k = 0; k < list.length; k++) {
      if ((++pops & 4095) === 0 && performance.now() > until) break outer;   // out of time: keep what was found
      const i = list[k]!; const c = cost[i]!; if (got[i] || Math.floor(c * Q) !== b) continue;
      got[i] = 1; const ix = i % w, iy = (i / w) | 0;
      for (let d = 0; d < 4; d++) {
        const nx = d === 0 ? ix - 1 : d === 1 ? ix + 1 : ix, ny = d === 2 ? iy - 1 : d === 3 ? iy + 1 : iy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const j = ny * w + nx; if (got[j]) continue;
        const nc = c + step(j); if (nc > budget || cost[j]! <= nc) continue;
        cost[j] = nc; buckets[Math.floor(nc * Q)]!.push(j);
      }
    }
    buckets[b] = [];
  }
  clean(got, w, h, ri);
  // into the mask
  const mg = m.c.getContext('2d', { willReadFrequently: true })!, md = mg.getImageData(x0, y0, w, h), a = md.data; let any = false;
  for (let i = 0; i < n; i++) if (got[i]) { any = true; const p = i * 4; if (off) a[p + 3] = 0; else { a[p] = a[p + 1] = a[p + 2] = 255; a[p + 3] = 255; } }
  if (any) mg.putImageData(md, x0, y0);
  return any;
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
/** Fill holes the stroke left (up to a few brush areas), then drop pieces much smaller than the brush. */
function clean(got: Uint8Array, w: number, h: number, r: number) {
  const x0 = 0, y0 = 0, bw = w, bh = h, lab = new Int32Array(bw * bh), q = new Int32Array(bw * bh);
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
