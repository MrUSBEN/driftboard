/* Edit workspace: selections. A selection is a set of closed outlines in document pixels (even-odd: an outline inside another is a hole), so everything that
   cuts, fills or transforms can clip with it. Painting and add / remove work on a mask and are traced back into outlines. Pure, no React. */
import type { Pt } from './model.ts';
export type Sel = Pt[][];

/** Outlines along the edges of the white parts of a mask (w x h, 0/1), in mask pixels. */
export function traceMask(m: Uint8Array, w: number, h: number): Sel {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1, W = w + 1;
  // directed edges with the inside on the right; a corner can start at most two
  const next = new Map<number, number[]>(); const add = (a: number, b: number) => { const l = next.get(a); if (l) l.push(b); else next.set(a, [b]); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x] === 1) {
    const p = y * W + x;
    if (!at(x, y - 1)) add(p, p + 1); if (!at(x + 1, y)) add(p + 1, p + 1 + W); if (!at(x, y + 1)) add(p + W + 1, p + W); if (!at(x - 1, y)) add(p + W, p);
  }
  const out: Sel = [];
  for (const [start] of next) while (next.get(start)?.length) {
    const ring: number[] = []; let a = start, prev = -1;
    do {
      const l = next.get(a); if (!l?.length) break;
      // where two outlines touch at a corner, turn right so they stay apart
      let k = 0; if (l.length > 1 && prev >= 0) { const d = a - prev, right = d === 1 ? W : d === W ? -1 : d === -1 ? -W : 1; const i = l.indexOf(a + right); if (i >= 0) k = i; }
      const b = l.splice(k, 1)[0]!; ring.push(a); prev = a; a = b;
    } while (a !== start);
    if (ring.length < 4) continue;
    const pts: Pt[] = []; ring.forEach((c, i) => { const p = ring[(i + ring.length - 1) % ring.length]!, n = ring[(i + 1) % ring.length]!; if (c - p !== n - c) pts.push({ x: c % W, y: Math.floor(c / W) }); });
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}
/** Fewer points: no point moves more than `eps`. */
export function simplify(ring: Pt[], eps: number): Pt[] {
  if (ring.length < 8) return ring;
  // split at the two points farthest apart, then Douglas-Peucker on both halves
  let far = 0, fd = -1; ring.forEach((p, i) => { const d = (p.x - ring[0]!.x) ** 2 + (p.y - ring[0]!.y) ** 2; if (d > fd) { fd = d; far = i; } });
  const dp = (l: Pt[]): Pt[] => {
    const keep = new Uint8Array(l.length); keep[0] = keep[l.length - 1] = 1; const st: [number, number][] = [[0, l.length - 1]];
    while (st.length) { const [a, b] = st.pop()!; let bi = -1, bd = eps; const p = l[a]!, q = l[b]!, L = Math.hypot(q.x - p.x, q.y - p.y) || 1; for (let i = a + 1; i < b; i++) { const d = Math.abs((q.x - p.x) * (p.y - l[i]!.y) - (p.x - l[i]!.x) * (q.y - p.y)) / L; if (d > bd) { bd = d; bi = i; } } if (bi > 0) { keep[bi] = 1; st.push([a, bi], [bi, b]); } }
    return l.filter((_, i) => keep[i]);
  };
  const a = dp(ring.slice(0, far + 1)), b = dp([...ring.slice(far), ring[0]!]);
  const r = [...a.slice(0, -1), ...b.slice(0, -1)]; return r.length >= 3 ? r : ring;
}
export const selPath = (c: CanvasRenderingContext2D, s: Sel) => { c.beginPath(); for (const r of s) { r.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); c.closePath(); } };
export const clipSel = (c: CanvasRenderingContext2D, s: Sel) => { selPath(c, s); c.clip('evenodd'); };
export function selBounds(s: Sel) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const r of s) for (const q of r) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); } return { x0, y0, x1, y1 }; }
export function inSel(pt: Pt, s: Sel) { let inside = false; for (const p of s) for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const a = p[i]!, b = p[j]!; if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside; } return inside; }
/** How soft a selection's edge is (feather radius in document pixels). Kept with the selection itself, so undo brings it back. */
const feathers = new WeakMap<Sel, number>();
export const featherOf = (s: Sel | null | undefined): number => (s && feathers.get(s)) || 0;
export const withFeather = (s: Sel, f: number): Sel => { feathers.set(s, Math.max(0, f)); return s; };
export const hasFeather = (s: Sel) => feathers.has(s);
/** How far past its outline a selection reaches (its soft edge). */
export const selPad = (s: Sel | null | undefined) => { const f = featherOf(s); return f ? Math.ceil(f * 1.5) + 1 : 0; };
export const mapSel = (s: Sel, f: (p: Pt) => Pt): Sel => withFeather(s.map((r) => r.map(f)), featherOf(s));

/* ---------- masks ---------- */
export interface Mask { c: HTMLCanvasElement; /** mask pixels per document pixel */ k: number }
const MAX = 1800;
export function maskOf(w: number, h: number, s: Sel | null, max = MAX): Mask {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  if (s?.length) { const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.scale(c.width / w, c.height / h); selPath(g, s); g.fill('evenodd'); }
  return { c, k };
}
export function maskBits(c: HTMLCanvasElement): Uint8Array { const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data, o = new Uint8Array(c.width * c.height); for (let i = 0; i < o.length; i++) o[i] = d[i * 4 + 3]! > 127 ? 1 : 0; return o; }
/** A mask back into outlines in document pixels; null when nothing is selected. The outline runs along the mask's half-way
 *  line between pixels (smooth curves, not pixel steps): a mask with hard steps is softened by one pixel first. */
export function selOfMask(m: Mask, w: number, h: number): Sel | null {
  const mw = m.c.width, mh = m.c.height, d = m.c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, mw, mh).data;
  const f = new Float32Array(mw * mh); for (let i = 0; i < f.length; i++) f[i] = d[i * 4 + 3]! / 255;
  return selOfField(blur3(f, mw, mh), mw, mh, w, h);
}
/** Outlines of a field (0..1 per mask pixel) at its half-way line, in document pixels. */
export function selOfField(f: Float32Array, mw: number, mh: number, w: number, h: number): Sel | null {
  const sx = w / mw, sy = h / mh;
  const rings = traceField(f, mw, mh, 0.5).map((r) => simplify(r, 0.3)).map((r) => r.map((p) => ({ x: p.x * sx, y: p.y * sy }))).filter((r) => { const b = selBounds([r]); return b.x1 - b.x0 >= 1.5 && b.y1 - b.y0 >= 1.5; });
  return rings.length ? rings : null;
}
/** One pass of a 3×3 box blur: pixel steps become a smooth ramp, so the traced line is smooth. */
export function blur3(f: Float32Array, w: number, h: number): Float32Array {
  const o = new Float32Array(f.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; s += f[yy * w + xx]!; n++; } }
    o[y * w + x] = s / n;
  }
  return o;
}
/** Closed lines where a field crosses `iso` (marching squares, with the crossing point found between the two pixels).
 *  Outside the field counts as 0, so every line closes. Pixel centres sit at x + 0.5. */
export function traceField(f: Float32Array, w: number, h: number, iso: number): Sel {
  const v = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : f[y * w + x]!);
  const W = w + 2;   // edge ids over a grid padded by one on each side
  const hid = (x: number, y: number) => ((y + 1) * W + (x + 1)) * 2, vid = (x: number, y: number) => ((y + 1) * W + (x + 1)) * 2 + 1;
  const pos = new Map<number, Pt>(), link = new Map<number, number[]>();
  const put = (id: number, x: number, y: number) => { if (!pos.has(id)) pos.set(id, { x: x + 0.5, y: y + 0.5 }); };
  const seg = (a: number, b: number) => { const la = link.get(a); if (la) la.push(b); else link.set(a, [b]); const lb = link.get(b); if (lb) lb.push(a); else link.set(b, [a]); };
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const a = v(x, y), b = v(x + 1, y), c = v(x + 1, y + 1), d = v(x, y + 1);
    const k = (a >= iso ? 8 : 0) | (b >= iso ? 4 : 0) | (c >= iso ? 2 : 0) | (d >= iso ? 1 : 0);
    if (k === 0 || k === 15) continue;
    const t = (p: number, q: number) => (p === q ? 0.5 : (iso - p) / (q - p));
    const T = hid(x, y), R = vid(x + 1, y), B = hid(x, y + 1), L = vid(x, y);
    const pt = (e: number) => { if (e === T) put(T, x + t(a, b), y); else if (e === R) put(R, x + 1, y + t(b, c)); else if (e === B) put(B, x + t(d, c), y + 1); else put(L, x, y + t(a, d)); return e; };
    const s2 = (e1: number, e2: number) => seg(pt(e1), pt(e2));
    switch (k) {
      case 1: case 14: s2(L, B); break;
      case 2: case 13: s2(B, R); break;
      case 3: case 12: s2(L, R); break;
      case 4: case 11: s2(T, R); break;
      case 6: case 9: s2(T, B); break;
      case 7: case 8: s2(L, T); break;
      case 5: case 10: { const mid = (a + b + c + d) / 4 >= iso; if ((k === 5) === mid) { s2(L, T); s2(B, R); } else { s2(L, B); s2(T, R); } break; }
    }
  }
  const out: Sel = [], used = new Set<number>();
  for (const start of link.keys()) {
    if (used.has(start)) continue;
    const ring: Pt[] = []; let prev = -1, cur = start;
    for (let guard = 0; guard < 1e7; guard++) {
      used.add(cur); ring.push(pos.get(cur)!);
      const nb = link.get(cur)!; const next = nb[0] !== prev ? nb[0]! : nb[1] ?? nb[0]!;
      if (next === start || used.has(next)) break;
      prev = cur; cur = next;
    }
    if (ring.length >= 3) out.push(ring);
  }
  return out;
}

/* ---------- reshaping: grow, shrink, border, smooth (on a mask, with an exact distance) ---------- */
/** Squared distance to the nearest pixel that is "on", for every pixel (Felzenszwalb & Huttenlocher). */
export function distance2(on: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e20, d = new Float32Array(w * h); for (let i = 0; i < d.length; i++) d[i] = on[i] ? 0 : INF;
  const n = Math.max(w, h), f = new Float32Array(n), z = new Float32Array(n + 1), vv = new Int32Array(n), out = new Float32Array(n);
  const pass = (len: number, get: (i: number) => number, set: (i: number, x: number) => void) => {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0; vv[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = ((f[q]! + q * q) - (f[vv[k]!]! + vv[k]! * vv[k]!)) / (2 * q - 2 * vv[k]!);
      while (s <= z[k]!) { k--; s = ((f[q]! + q * q) - (f[vv[k]!]! + vv[k]! * vv[k]!)) / (2 * q - 2 * vv[k]!); }
      k++; vv[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0; for (let q = 0; q < len; q++) { while (z[k + 1]! < q) k++; out[q] = (q - vv[k]!) ** 2 + f[vv[k]!]!; }
    for (let i = 0; i < len; i++) set(i, out[i]!);
  };
  for (let x = 0; x < w; x++) pass(h, (i) => d[i * w + x]!, (i, v) => { d[i * w + x] = v; });
  for (let y = 0; y < h; y++) pass(w, (i) => d[y * w + i]!, (i, v) => { d[y * w + i] = v; });
  return d;
}
export type Reshape = 'grow' | 'shrink' | 'border' | 'smooth';
/** Grow or shrink by r document pixels, a border r wide around the edge, or smooth away bumps smaller than about r. */
export function reshapeSel(s: Sel, w: number, h: number, op: Reshape, r: number): Sel | null {
  const m = maskOf(w, h, s, 2400), mw = m.c.width, mh = m.c.height, R = Math.max(0.5, r * m.k);
  if (op === 'smooth') {
    const c = document.createElement('canvas'); c.width = mw; c.height = mh; const g = c.getContext('2d', { willReadFrequently: true })!;
    g.filter = `blur(${R / 2}px)`; g.drawImage(m.c, 0, 0); const d = g.getImageData(0, 0, mw, mh).data;
    const f = new Float32Array(mw * mh); for (let i = 0; i < f.length; i++) f[i] = d[i * 4 + 3]! / 255;
    return selOfField(f, mw, mh, w, h);
  }
  const on = maskBits(m.c), off = new Uint8Array(on.length); for (let i = 0; i < on.length; i++) off[i] = on[i] ? 0 : 1;
  const f = new Float32Array(mw * mh);
  if (op === 'grow') { const d = distance2(on, mw, mh); for (let i = 0; i < f.length; i++) f[i] = Math.min(1, Math.max(0, R + 0.5 - Math.sqrt(d[i]!))); }
  else if (op === 'shrink') { const d = distance2(off, mw, mh); for (let i = 0; i < f.length; i++) f[i] = Math.min(1, Math.max(0, Math.sqrt(d[i]!) - R + 0.5)); }
  else { const di = distance2(on, mw, mh), dout = distance2(off, mw, mh); for (let i = 0; i < f.length; i++) { const sd = on[i] ? Math.sqrt(dout[i]!) - 0.5 : Math.sqrt(di[i]!) - 0.5; f[i] = Math.min(1, Math.max(0, R / 2 + 0.5 - Math.abs(sd))); } }
  return selOfField(f, mw, mh, w, h);
}
/** A few points well inside a selection (farthest from its edge first), for telling an AI model "this thing". */
export function insidePoints(s: Sel, w: number, h: number, n = 5): Pt[] {
  const m = maskOf(w, h, s, 256), mw = m.c.width, mh = m.c.height, on = maskBits(m.c), off = new Uint8Array(on.length); for (let i = 0; i < on.length; i++) off[i] = on[i] ? 0 : 1;
  const d = distance2(off, mw, mh), out: Pt[] = []; let first = 0;
  for (let k = 0; k < n; k++) {
    let bi = -1, bv = 0; for (let i = 0; i < d.length; i++) if (on[i] && d[i]! > bv) { bv = d[i]!; bi = i; }
    if (bi < 0 || (k > 0 && Math.sqrt(bv) < first * 0.45)) break; if (k === 0) first = Math.sqrt(bv);
    const px = bi % mw, py = (bi / mw) | 0; out.push({ x: (px + 0.5) / m.k, y: (py + 0.5) / m.k });
    const rr = Math.max(2, first * 0.9); for (let y = Math.max(0, Math.floor(py - rr)); y <= Math.min(mh - 1, Math.ceil(py + rr)); y++) for (let x = Math.max(0, Math.floor(px - rr)); x <= Math.min(mw - 1, Math.ceil(px + rr)); x++) if ((x - px) ** 2 + (y - py) ** 2 <= rr * rr) d[y * mw + x] = 0;
  }
  return out;
}
/** Add a shape to a selection, take it off, or start a new one. */
export function combine(w: number, h: number, s: Sel | null, shape: Sel, mode: 'new' | 'add' | 'sub'): Sel | null {
  if (mode === 'new' || (mode === 'add' && !s)) return shape;
  if (!s) return null;
  const m = maskOf(w, h, s), g = m.c.getContext('2d')!; g.setTransform(m.c.width / w, 0, 0, m.c.height / h, 0, 0); g.globalCompositeOperation = mode === 'add' ? 'source-over' : 'destination-out'; g.fillStyle = '#fff'; selPath(g, shape); g.fill('evenodd');
  return selOfMask(m, w, h);
}
export function invertSel(w: number, h: number, s: Sel | null): Sel | null {
  const all: Sel = [[{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]]; return s ? combine(w, h, all, s, 'sub') : all;
}
export function ellipseRing(x0: number, y0: number, x1: number, y1: number): Pt[] { const n = 72, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2; return Array.from({ length: n }, (_, i) => ({ x: cx + rx * Math.cos((i / n) * 2 * Math.PI), y: cy + ry * Math.sin((i / n) * 2 * Math.PI) })); }
