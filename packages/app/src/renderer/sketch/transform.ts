/* Sketch tab: scale and rotate a layer, or the selected part of it. Every drag is one undo step. As long as the pixels are not painted on in between,
   the next drag starts from the original pixels again, so resizing down and up, or turning a few times, does not blur anything. Text stays text. */
import { activeLayer, commitPixels, extractSelection, g2, maskSel, layerById, mkCanvas, pixelAct, polyBounds, pushAct, requestDraw, snapOf, type Act, type Pt, type Snap, type SLayer, type STab, type TextData } from './model.ts';
import { renderText } from './fill.ts';
import { clipSel, mapSel, selBounds, selPad, type Sel } from './selection.ts';

/** Where the source pixels (w0 x h0) are: centre, scale along their own axes, turn in radians. */
export interface Xf { cx: number; cy: number; w0: number; h0: number; sx: number; sy: number; rot: number }
export interface Target { kind: 'layer' | 'selection' | 'text'; layerId: string; src: HTMLCanvasElement; xf: Xf; poly?: Sel; /** selection: where its centre was when it was lifted */ o?: Pt; base?: Snap }
export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot' | 'move';

const R = (x: number, y: number, a: number): Pt => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
/** A point of the source's own box (-0.5..0.5 of its size) in the document. */
export const at = (x: Xf, u: number, v: number): Pt => { const p = R(u * x.w0 * x.sx, v * x.h0 * x.sy, x.rot); return { x: x.cx + p.x, y: x.cy + p.y }; };
export const corners = (x: Xf): Pt[] => [at(x, -0.5, -0.5), at(x, 0.5, -0.5), at(x, 0.5, 0.5), at(x, -0.5, 0.5)];
export const sizeOf = (x: Xf) => ({ w: Math.abs(x.w0 * x.sx), h: Math.abs(x.h0 * x.sy) });
const UV: Record<Exclude<HandleId, 'rot' | 'move'>, [number, number]> = { nw: [-0.5, -0.5], n: [0, -0.5], ne: [0.5, -0.5], e: [0.5, 0], se: [0.5, 0.5], s: [0, 0.5], sw: [-0.5, 0.5], w: [-0.5, 0] };
export const HANDLE_IDS = Object.keys(UV) as (keyof typeof UV)[];
export const handleAt = (x: Xf, h: keyof typeof UV): Pt => at(x, UV[h][0], UV[h][1]);
/** The turning handle: above the middle of the top edge, `d` document pixels away. */
export const rotHandle = (x: Xf, d: number): Pt => { const n = handleAt(x, 'n'); const up = R(0, -d * Math.sign(x.sy || 1), x.rot); return { x: n.x + up.x, y: n.y + up.y }; };

export function drawXf(c: CanvasRenderingContext2D, src: HTMLCanvasElement, x: Xf) {
  c.save(); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.translate(x.cx, x.cy); c.rotate(x.rot); c.scale(x.sx, x.sy); c.drawImage(src, -x.w0 / 2, -x.h0 / 2); c.restore();
}
function rendered(src: HTMLCanvasElement, x: Xf): Snap {
  const b = polyBounds(corners(x)); const x0 = Math.floor(b.x0 + 1e-6), y0 = Math.floor(b.y0 + 1e-6), x1 = Math.ceil(b.x1 - 1e-6), y1 = Math.ceil(b.y1 - 1e-6);
  const c = mkCanvas(Math.max(1, x1 - x0), Math.max(1, y1 - y0)); const g = g2(c); g.translate(-x0, -y0); drawXf(g, src, x);
  return { canvas: c, x: x0, y: y0 };
}
/** The drawn part of a layer (transparent edges left out), so the frame hugs the thing and not the sheet. */
function content(l: SLayer): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  const w = l.canvas.width, h = l.canvas.height, d = g2(l.canvas).getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]! > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const c = mkCanvas(x1 - x0 + 1, y1 - y0 + 1); g2(c).drawImage(l.canvas, -x0, -y0);
  return { canvas: c, x: l.x + x0, y: l.y + y0 };
}

interface Cache { canvas: HTMLCanvasElement; x: number; y: number; sel: Sel | null; /** the newest history step: anything done since makes the kept pixels out of date */ top: Act | undefined; target: Target }
const topOf = (t: STab) => t.undo[t.undo.length - 1];
const cache = new WeakMap<SLayer, Cache>();

/** What would be transformed now: the selected part of the active layer when there is one, else the layer's drawing (or its text). */
export function targetOf(t: STab): Target | null {
  if (barXf && barXf.t === t) return { ...barXf.s.target, xf: barXf.s.now };   // the Scale slider is being dragged
  const l = activeLayer(t); if (!l) return null;
  const c = cache.get(l);
  if (c && c.canvas === l.canvas && c.sel === t.sel && c.top === topOf(t)) { const dx = l.x - c.x, dy = l.y - c.y; return c.target.kind === 'selection' ? c.target : { ...c.target, xf: { ...c.target.xf, cx: c.target.xf.cx + dx, cy: c.target.xf.cy + dy } }; }
  let target: Target | null = null;
  if (t.sel) {
    if (!extractSelection(t, l)) return null;
    // the whole selected shape, its empty parts too, so the frame is what was selected
    const q = selBounds(t.sel), pd = selPad(t.sel), bx = Math.floor(q.x0 - pd), by = Math.floor(q.y0 - pd), pc = mkCanvas(Math.max(1, Math.ceil(q.x1 + pd) - bx), Math.max(1, Math.ceil(q.y1 + pd) - by)); const pg = g2(pc);
    pg.translate(-bx, -by); pg.drawImage(l.canvas, l.x, l.y); maskSel(pg, t.sel, { x0: bx, y0: by, x1: bx + pc.width, y1: by + pc.height }, 'destination-in');
    const part = { canvas: pc, x: bx, y: by };
    target = { kind: 'selection', layerId: l.id, src: part.canvas, poly: t.sel, o: { x: part.x + part.canvas.width / 2, y: part.y + part.canvas.height / 2 }, xf: { cx: part.x + part.canvas.width / 2, cy: part.y + part.canvas.height / 2, w0: part.canvas.width, h0: part.canvas.height, sx: 1, sy: 1, rot: 0 } };
  } else if (l.text) {
    const plain = textCanvas({ ...l.text, rot: 0 }); const cx = l.x + l.canvas.width / 2, cy = l.y + l.canvas.height / 2;
    target = { kind: 'text', layerId: l.id, src: plain, xf: { cx, cy, w0: plain.width, h0: plain.height, sx: 1, sy: 1, rot: l.text.rot ?? 0 } };
  } else {
    const k = content(l); if (!k) return null;
    target = { kind: 'layer', layerId: l.id, src: k.canvas, xf: { cx: k.x + k.canvas.width / 2, cy: k.y + k.canvas.height / 2, w0: k.canvas.width, h0: k.canvas.height, sx: 1, sy: 1, rot: 0 } };
  }
  cache.set(l, { canvas: l.canvas, x: l.x, y: l.y, sel: t.sel, top: topOf(t), target });
  return target;
}
const textCanvas = (td: TextData) => { const tmp = { text: td, canvas: mkCanvas(1, 1) } as unknown as SLayer; renderText(tmp); return tmp.canvas; };

export interface Session { target: Target; start: Xf; now: Xf; /** what the viewport draws in place of the layer's own pixels while dragging */ preview: (c: CanvasRenderingContext2D) => void; text: TextData | null; hidden: { canvas: HTMLCanvasElement; x: number; y: number } }
/** Start: the pixels leave the layer and are drawn by `preview` until `finish`. */
export function beginXf(t: STab): Session | null {
  const target = targetOf(t); const l = target && layerById(t, target.layerId); if (!target || !l) return null;
  const hidden = { canvas: l.canvas, x: l.x, y: l.y };
  if (target.kind === 'selection') {
    if (!target.base) {   // first time: the layer without the selected part
      const b = snapOf(l); const g = g2(b.canvas); g.setTransform(1, 0, 0, 1, -b.x, -b.y); const q = selBounds(target.poly!), pd = selPad(target.poly) + 1; maskSel(g, target.poly!, { x0: q.x0 - pd, y0: q.y0 - pd, x1: q.x1 + pd, y1: q.y1 + pd }, 'destination-out'); g.setTransform(1, 0, 0, 1, 0, 0);
      target.base = b;
    }
    l.canvas = target.base.canvas; l.x = target.base.x; l.y = target.base.y;
  } else { l.canvas = mkCanvas(1, 1); }
  const s: Session = { target, start: { ...target.xf }, now: { ...target.xf }, preview: (c) => drawXf(c, target.src, s.now), text: l.text ? { ...l.text } : null, hidden };
  return s;
}
/** Put a session's layer back as it was (nothing was changed). */
export function cancelXf(t: STab, s: Session) { const l = layerById(t, s.target.layerId); if (l) { l.canvas = s.hidden.canvas; l.x = s.hidden.x; l.y = s.hidden.y; } requestDraw(); }
/** End of a drag: the result goes into the layer, as one undo step. */
export function finishXf(t: STab, s: Session, label: string) {
  const l = layerById(t, s.target.layerId); if (!l) return;
  const a = s.start, b = s.now; const same = (['cx', 'cy', 'sx', 'sy', 'rot'] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-6);
  if (same) return cancelXf(t, s);
  const { target } = s;
  if (target.kind === 'selection') {
    const before: Snap = { canvas: s.hidden.canvas, x: s.hidden.x, y: s.hidden.y };
    const base = target.base!, piece = rendered(target.src, b);
    const x0 = Math.min(base.x, piece.x), y0 = Math.min(base.y, piece.y), x1 = Math.max(base.x + base.canvas.width, piece.x + piece.canvas.width), y1 = Math.max(base.y + base.canvas.height, piece.y + piece.canvas.height);
    const c = mkCanvas(x1 - x0, y1 - y0); const g = g2(c); g.drawImage(base.canvas, base.x - x0, base.y - y0); g.drawImage(piece.canvas, piece.x - x0, piece.y - y0);
    l.canvas = c; l.x = x0; l.y = y0;
    const o = target.o!;
    const selB = t.sel, selA = mapSel(target.poly!, (u) => { const q = R((u.x - o.x) * b.sx, (u.y - o.y) * b.sy, b.rot); return { x: b.cx + q.x, y: b.cy + q.y }; });
    t.sel = selA;
    const pa = pixelAct(t, l.id, label, before);
    pushAct(t, { label, undo: () => { pa.undo(); t.sel = selB; }, redo: () => { pa.redo(); t.sel = selA; } });
    cache.set(l, { canvas: l.canvas, x: l.x, y: l.y, sel: selA, top: topOf(t), target: { ...target, xf: { ...b } } });
    return;
  }
  if (target.kind === 'text' && s.text) {
    const td: TextData = { ...s.text, rot: b.rot }; const k = Math.abs(b.sy);
    const onlyWidth = Math.abs(Math.abs(b.sy) - Math.abs(a.sy)) < 1e-6 && Math.abs(b.sx - a.sx) > 1e-6;
    if (onlyWidth) td.w = Math.max(20, Math.round(s.text.w * Math.abs(b.sx))); else { td.size = Math.max(4, Math.round(s.text.size * k)); td.w = Math.max(20, Math.round(s.text.w * (td.size / s.text.size))); }
    const beforeState = { canvas: s.hidden.canvas, x: s.hidden.x, y: s.hidden.y, text: s.text };
    l.text = td; renderText(l); l.x = Math.round(b.cx - l.canvas.width / 2); l.y = Math.round(b.cy - l.canvas.height / 2);
    let other: typeof beforeState = beforeState;
    const swap = () => { const cur = { canvas: l.canvas, x: l.x, y: l.y, text: l.text! }; l.canvas = other.canvas; l.x = other.x; l.y = other.y; l.text = other.text; other = cur; };
    pushAct(t, { label, undo: swap, redo: swap }); return;
  }
  const r = rendered(target.src, b);
  const before: Snap = { canvas: s.hidden.canvas, x: s.hidden.x, y: s.hidden.y };
  l.canvas = r.canvas; l.x = r.x; l.y = r.y;
  commitPixels(t, l.id, label, before);
  cache.set(l, { canvas: l.canvas, x: l.x, y: l.y, sel: t.sel, top: topOf(t), target: { ...target, xf: { ...b } } });
}

/** The transform after dragging a handle from `from` to `to`. Every handle keeps the proportions when `keep` is on and stretches freely when it is off (Shift: the other way), Alt: from the centre; turning with Shift steps 15 degrees. */
export function dragXf(start: Xf, h: HandleId, from: Pt, to: Pt, o: { shift: boolean; alt: boolean; text?: boolean; keep?: boolean }): Xf {
  if (h === 'move') { let dx = to.x - from.x, dy = to.y - from.y; if (o.shift) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; } return { ...start, cx: start.cx + dx, cy: start.cy + dy }; }
  if (h === 'rot') {
    const a0 = Math.atan2(from.y - start.cy, from.x - start.cx), a1 = Math.atan2(to.y - start.cy, to.x - start.cx);
    let rot = start.rot + a1 - a0; if (o.shift) rot = Math.round(rot / (Math.PI / 12)) * (Math.PI / 12);
    return { ...start, rot: Math.atan2(Math.sin(rot), Math.cos(rot)) };
  }
  const [u, v] = UV[h]; const d = R(to.x - from.x, to.y - from.y, -start.rot); const k = o.alt ? 2 : 1;
  const W = start.w0 * start.sx, H = start.h0 * start.sy;
  let nw = u ? W + d.x * Math.sign(u) * k : W, nh = v ? H + d.y * Math.sign(v) * k : H;
  const keep = o.text ? !!(u && v) : (o.keep ?? true) !== o.shift;
  if (keep && !(u && v)) { const f = u ? nw / W : nh / H; nw = W * f; nh = H * f; }
  else if (u && v && keep) { const f = Math.abs(nw / W - 1) > Math.abs(nh / H - 1) ? nw / W : nh / H; nw = W * f; nh = H * f; }
  else if (o.text && v && !u) { const f = nh / H; nw = W * f; }
  const min = 2; if (Math.abs(nw) < min) nw = min * Math.sign(nw || 1); if (Math.abs(nh) < min) nh = min * Math.sign(nh || 1);
  if (o.text) { nw = Math.max(8, nw); nh = Math.max(8, nh); }
  const x: Xf = { ...start, sx: nw / start.w0, sy: nh / start.h0 };
  if (!o.alt) { const p = R((-u) * (nw - W), (-v) * (nh - H), start.rot); x.cx = start.cx - p.x; x.cy = start.cy - p.y; }
  return x;
}

/** The bottom bar's Scale slider: a live session while it is dragged, one undo step when let go. */
export let barXf: { t: STab; s: Session } | null = null;
export function scaleLive(t: STab, pct: number) {
  if (barXf && barXf.t !== t) scaleCommit();
  if (!barXf) { const s = beginXf(t); if (!s) return; barXf = { t, s }; }
  const x = barXf.s.now, k = Math.max(0.01, pct / 100), ar = Math.abs(x.sy) / (Math.abs(x.sx) || 1);
  x.sx = k * Math.sign(x.sx || 1); x.sy = k * ar * Math.sign(x.sy || 1);
  requestDraw();
}
export function scaleCommit() { const b = barXf; barXf = null; if (b) { finishXf(b.t, b.s, 'Scale'); requestDraw(); } }

/** Set exact numbers (the bottom bar): size in pixels, turn in degrees, or mirror. One undo step. */
export function setXf(t: STab, patch: { w?: number; h?: number; deg?: number; flip?: 'h' | 'v'; reset?: boolean }) {
  const s = beginXf(t); if (!s) return false;
  const x = s.now;
  if (patch.reset) { x.sx = 1; x.sy = 1; x.rot = 0; }
  if (patch.w && patch.w > 0) x.sx = (patch.w / x.w0) * Math.sign(x.sx || 1);
  if (patch.h && patch.h > 0) x.sy = (patch.h / x.h0) * Math.sign(x.sy || 1);
  if (patch.deg !== undefined) x.rot = (patch.deg * Math.PI) / 180;
  if (s.target.kind !== 'text') { if (patch.flip === 'h') x.sx = -x.sx; if (patch.flip === 'v') x.sy = -x.sy; }
  finishXf(t, s, patch.flip ? 'Mirror' : patch.reset ? 'Back to the original size' : patch.deg !== undefined ? 'Rotate' : 'Resize'); requestDraw(); return true;
}
