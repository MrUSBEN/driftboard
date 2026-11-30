/* Sketch tab: brush strokes, shapes and the Shift rules. Pure canvas maths. */
import { g2, mkCanvas, type Pt } from './model.ts';

export type ShapeKind = 'line' | 'rect' | 'ellipse' | 'triangle';
export const SHAPES: ShapeKind[] = ['line', 'rect', 'ellipse', 'triangle'];

/* ---------- brush: one stroke is drawn into a buffer at full strength and applied with the brush opacity at the end ---------- */
export interface BrushOpts { size: number; hardness: number; color: string; erase: boolean }
const stampCache = new Map<string, HTMLCanvasElement>();
function stamp(size: number, hardness: number, color: string): HTMLCanvasElement {
  const d = Math.max(2, Math.ceil(size)); const key = `${d}|${hardness}|${color}`;
  let c = stampCache.get(key); if (c) return c;
  c = mkCanvas(d + 2, d + 2); const x = g2(c); const r = d / 2, cx = (d + 2) / 2;
  const g = x.createRadialGradient(cx, cx, 0, cx, cx, r); const h = Math.min(0.99, Math.max(0, hardness / 100));
  g.addColorStop(0, color); g.addColorStop(h, color); g.addColorStop(1, withAlpha(color, 0));
  x.fillStyle = g; x.beginPath(); x.arc(cx, cx, r, 0, Math.PI * 2); x.fill();
  if (stampCache.size > 60) stampCache.clear();
  stampCache.set(key, c); return c;
}
export function withAlpha(hex: string, a: number) { const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex); if (!m) return `rgba(0,0,0,${a})`; return `rgba(${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)},${a})`; }

let sharedBuf: HTMLCanvasElement | null = null;
export class Stroke {
  readonly buf: HTMLCanvasElement; private c: CanvasRenderingContext2D;
  x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
  last: Pt | null = null; lastW = 0; private carry = 0;
  constructor(w: number, h: number, public o: BrushOpts) {
    // one buffer is reused (a big canvas would otherwise allocate tens of MB per stroke)
    if (!sharedBuf || sharedBuf.width !== w || sharedBuf.height !== h) sharedBuf = mkCanvas(w, h);
    this.buf = sharedBuf; this.c = g2(this.buf); this.c.setTransform(1, 0, 0, 1, 0, 0); this.c.clearRect(0, 0, w, h);
  }
  private grow(p: Pt, w: number) { const r = w / 2 + 2; this.x0 = Math.min(this.x0, p.x - r); this.y0 = Math.min(this.y0, p.y - r); this.x1 = Math.max(this.x1, p.x + r); this.y1 = Math.max(this.y1, p.y + r); }
  /** width for this point: pens press, mice and fingers draw at the full size */
  widthFor(pressure: number, pen: boolean) { return Math.max(0.6, this.o.size * (pen ? Math.max(0.12, Math.min(1, pressure * 1.25)) : 1)); }
  dab(p: Pt, w: number) {
    const c = this.c; this.grow(p, w);
    if (this.o.hardness >= 99) { c.fillStyle = this.o.color; c.beginPath(); c.arc(p.x, p.y, w / 2, 0, Math.PI * 2); c.fill(); }
    else { const s = stamp(w, this.o.hardness, this.o.color); c.drawImage(s, p.x - s.width / 2, p.y - s.height / 2); }
    this.last = p; this.lastW = w;
  }
  to(p: Pt, w: number) {
    const a = this.last; if (!a) { this.dab(p, w); return; }
    const dist = Math.hypot(p.x - a.x, p.y - a.y); if (dist < 0.01) return;
    const c = this.c;
    if (this.o.hardness >= 99) {
      // a round-capped line per move: smooth edges, no gaps; width follows the pen pressure
      c.strokeStyle = this.o.color; c.lineCap = 'round'; c.lineJoin = 'round'; c.lineWidth = (w + this.lastW) / 2;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(p.x, p.y); c.stroke(); this.grow(a, w); this.grow(p, w);
    } else {
      const step = Math.max(1, Math.min(w, this.lastW) * 0.12); let d = step - this.carry;
      while (d <= dist) { const t = d / dist; const q = { x: a.x + (p.x - a.x) * t, y: a.y + (p.y - a.y) * t }; const ww = this.lastW + (w - this.lastW) * t; const s = stamp(ww, this.o.hardness, this.o.color); c.drawImage(s, q.x - s.width / 2, q.y - s.height / 2); this.grow(q, ww); d += step; }
      this.carry = (dist - (d - step)) ;
    }
    this.last = p; this.lastW = w;
  }
  /** start over (the straight-line preview redraws the whole stroke every move) */
  reset() { this.c.clearRect(0, 0, this.buf.width, this.buf.height); this.x0 = Infinity; this.y0 = Infinity; this.x1 = -Infinity; this.y1 = -Infinity; this.last = null; this.carry = 0; }
  get empty() { return this.x1 < this.x0; }
}

/* ---------- Shift rules ---------- */
/** Snap the direction from a to b to the nearest `deg` degrees (15 by default); the length stays. */
export function snapAngle(a: Pt, b: Pt, deg = 15): Pt {
  const dx = b.x - a.x, dy = b.y - a.y; const len = Math.hypot(dx, dy); if (!len) return b;
  const step = (deg * Math.PI) / 180; const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}
export interface ShapeDrag { a: Pt; b: Pt; shift: boolean; alt: boolean; step: number }
/** The box a shape fills for a drag: Shift makes lines go in 15 degree steps and boxes/circles square, growing in whole `step` pixels; Alt draws from the centre. */
export function shapeBox(kind: ShapeKind, d: ShapeDrag): { a: Pt; b: Pt } {
  let { a, b } = d;
  if (kind === 'line') return { a, b: d.shift ? snapAngle(a, b, 15) : b };
  let dx = b.x - a.x, dy = b.y - a.y;
  if (d.shift) {
    const q = (v: number) => Math.max(d.step, Math.round(Math.abs(v) / d.step) * d.step);
    const m = q(Math.max(Math.abs(dx), Math.abs(dy)));
    dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m;
  }
  if (d.alt) return { a: { x: a.x - dx, y: a.y - dy }, b: { x: a.x + dx, y: a.y + dy } };
  return { a, b: { x: a.x + dx, y: a.y + dy } };
}
export interface ShapeStyle { color: string; width: number; fill: boolean; stroke: boolean; alpha: number }
export function drawShape(c: CanvasRenderingContext2D, kind: ShapeKind, box: { a: Pt; b: Pt }, st: ShapeStyle) {
  const { a, b } = box; c.save(); c.globalAlpha *= st.alpha; c.strokeStyle = st.color; c.fillStyle = st.color; c.lineWidth = st.width; c.lineJoin = 'round'; c.lineCap = 'round';
  c.beginPath();
  if (kind === 'line') { c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); }
  else {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (kind === 'rect') c.rect(x, y, w, h);
    else if (kind === 'ellipse') c.ellipse(x + w / 2, y + h / 2, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
    else { c.moveTo(x + w / 2, y); c.lineTo(x + w, y + h); c.lineTo(x, y + h); c.closePath(); }
    if (st.fill) c.fill();
    if (st.stroke || !st.fill) c.stroke();
  }
  c.restore();
}
export function shapeBounds(box: { a: Pt; b: Pt }, width: number) { const p = width / 2 + 2; return { x0: Math.min(box.a.x, box.b.x) - p, y0: Math.min(box.a.y, box.b.y) - p, x1: Math.max(box.a.x, box.b.x) + p, y1: Math.max(box.a.y, box.b.y) + p }; }
export const lengthAngle = (a: Pt, b: Pt) => { const dx = b.x - a.x, dy = b.y - a.y; let ang = (Math.atan2(-dy, dx) * 180) / Math.PI; if (ang < 0) ang += 360; return { len: Math.hypot(dx, dy), ang }; };
