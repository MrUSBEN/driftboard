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
export const mapSel = (s: Sel, f: (p: Pt) => Pt): Sel => s.map((r) => r.map(f));

/* ---------- masks ---------- */
export interface Mask { c: HTMLCanvasElement; /** mask pixels per document pixel */ k: number }
const MAX = 1800;
export function maskOf(w: number, h: number, s: Sel | null, max = MAX): Mask {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  if (s?.length) { const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.scale(c.width / w, c.height / h); selPath(g, s); g.fill('evenodd'); }
  return { c, k };
}
export function maskBits(c: HTMLCanvasElement): Uint8Array { const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data, o = new Uint8Array(c.width * c.height); for (let i = 0; i < o.length; i++) o[i] = d[i * 4 + 3]! > 127 ? 1 : 0; return o; }
/** A mask back into outlines in document pixels; null when nothing is selected. */
export function selOfMask(m: Mask, w: number, h: number): Sel | null {
  const sx = w / m.c.width, sy = h / m.c.height;
  const rings = traceMask(maskBits(m.c), m.c.width, m.c.height).map((r) => simplify(r, 0.75)).map((r) => r.map((p) => ({ x: p.x * sx, y: p.y * sy }))).filter((r) => { const b = selBounds([r]); return b.x1 - b.x0 >= 2 && b.y1 - b.y0 >= 2; });
  return rings.length ? rings : null;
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
