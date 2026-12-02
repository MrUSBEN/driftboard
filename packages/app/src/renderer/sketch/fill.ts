/* Sketch tab: fill bucket and text drawing. */
import { activeLayer, addLayer, commitPixels, drawLayers, drawPaper, drawThroughSel, emit, g2, layerCtx, mkCanvas, pushAct, requestDraw, snapOf, type Act, type SLayer, type STab, type TextData } from './model.ts';
import { clipSel } from './selection.ts';

/** Fill the area around (x, y) with `color`. The area is found on what is visible (all layers and paper); the colour goes on the active layer. */
export function bucketFill(t: STab, x: number, y: number, tol: number, color: string, alpha: number): boolean {
  x = Math.floor(x); y = Math.floor(y); const W = t.w, H = t.h; if (x < 0 || y < 0 || x >= W || y >= H) return false;
  const flat = mkCanvas(W, H); const fc = g2(flat); drawPaper(fc, t); drawLayers(fc, t);
  const d = fc.getImageData(0, 0, W, H).data; const i0 = (y * W + x) * 4; const r0 = d[i0]!, g0 = d[i0 + 1]!, b0 = d[i0 + 2]!, a0 = d[i0 + 3]!;
  const near = (i: number) => Math.max(Math.abs(d[i]! - r0), Math.abs(d[i + 1]! - g0), Math.abs(d[i + 2]! - b0), Math.abs(d[i + 3]! - a0)) <= tol;
  const mask = new Uint8Array(W * H); const stack: number[] = [x, y]; let x0 = x, x1 = x, y0 = y, y1 = y;
  while (stack.length) {
    const cy = stack.pop()!; let cx = stack.pop()!;
    while (cx >= 0 && !mask[cy * W + cx] && near((cy * W + cx) * 4)) cx--;
    cx++; let up = false, down = false;
    while (cx < W && !mask[cy * W + cx] && near((cy * W + cx) * 4)) {
      mask[cy * W + cx] = 1; if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      if (cy > 0) { const m = !mask[(cy - 1) * W + cx] && near(((cy - 1) * W + cx) * 4); if (m && !up) { stack.push(cx, cy - 1); up = true; } else if (!m) up = false; }
      if (cy < H - 1) { const m = !mask[(cy + 1) * W + cx] && near(((cy + 1) * W + cx) * 4); if (m && !down) { stack.push(cx, cy + 1); down = true; } else if (!m) down = false; }
      cx++;
    }
  }
  // grow by one pixel so anti-aliased edges do not leave a halo
  const grown = new Uint8Array(mask); for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) if (mask[yy * W + xx]) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = xx + dx, ny = yy + dy; if (nx >= 0 && ny >= 0 && nx < W && ny < H) grown[ny * W + nx] = 1; }
  x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(W - 1, x1 + 1); y1 = Math.min(H - 1, y1 + 1);
  const w = x1 - x0 + 1, h = y1 - y0 + 1; const out = mkCanvas(w, h); const oc = g2(out); const img = oc.createImageData(w, h);
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(color) ?? ['', '0', '0', '0']; const cr = parseInt(m[1]!, 16), cg = parseInt(m[2]!, 16), cb = parseInt(m[3]!, 16);
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if (grown[(yy + y0) * W + xx + x0]) { const k = (yy * w + xx) * 4; img.data[k] = cr; img.data[k + 1] = cg; img.data[k + 2] = cb; img.data[k + 3] = 255; }
  oc.putImageData(img, 0, 0);
  const l = activeLayer(t); const before = snapOf(l); const c = layerCtx(l, { x0, y0, x1: x1 + 1, y1: y1 + 1 });
  drawThroughSel(c, t.sel, { x0, y0, x1: x1 + 1, y1: y1 + 1 }, (g) => g.drawImage(out, x0, y0), { alpha });
  commitPixels(t, l.id, 'Fill', before); return true;
}

export const FONTS: { id: string; css: string }[] = [
  { id: 'Inter', css: '"Inter Variable", Inter, sans-serif' }, { id: 'Space Grotesk', css: '"Space Grotesk Variable", "Space Grotesk", sans-serif' },
  { id: 'Serif', css: 'Georgia, "Times New Roman", serif' }, { id: 'Mono', css: '"JetBrains Mono Variable", Consolas, monospace' }, { id: 'Handwriting', css: '"Segoe Print", "Comic Sans MS", cursive' },
];
export const fontCss = (s: { font: string; size: number; bold: boolean; italic: boolean }) => `${s.italic ? 'italic ' : ''}${s.bold ? '700 ' : '400 '}${s.size}px ${FONTS.find((f) => f.id === s.font)?.css ?? 'sans-serif'}`;

const lineHeight = (size: number) => Math.round(size * 1.25);
/** Words wrapped at the box width. */
function wrapLines(text: string, st: { font: string; size: number; bold: boolean; italic: boolean }, maxW: number): string[] {
  const probe = g2(mkCanvas(1, 1)); probe.font = fontCss(st); const out: string[] = [];
  for (const para of text.replace(/\s+$/, '').split('\n')) {
    let cur = '';
    for (const word of para.split(/(?<=\s)/)) { const tryLine = cur + word; if (cur && probe.measureText(tryLine.trimEnd()).width > maxW) { out.push(cur.trimEnd()); cur = word; } else cur = tryLine; }
    out.push(cur.trimEnd());
  }
  return out;
}
/** Draw a text layer's canvas from its words and style (the layer's x, y stay where they are). */
export function renderText(l: SLayer) {
  const td = l.text; if (!td) return; const lines = wrapLines(td.text, td, Math.max(8, td.w)); const lh = lineHeight(td.size);
  const c = mkCanvas(Math.max(8, Math.ceil(td.w)) + 2, lh * lines.length + 2); const x = g2(c);
  x.font = fontCss(td); x.fillStyle = td.color; x.textBaseline = 'top'; lines.forEach((ln, i) => x.fillText(ln, 0, i * lh + (lh - td.size) / 2));
  if (!td.rot) { l.canvas = c; return; }
  const s = Math.abs(Math.sin(td.rot)), k = Math.abs(Math.cos(td.rot)); const r = mkCanvas(Math.ceil(c.width * k + c.height * s), Math.ceil(c.width * s + c.height * k)); const g = g2(r);
  g.imageSmoothingQuality = 'high'; g.translate(r.width / 2, r.height / 2); g.rotate(td.rot); g.drawImage(c, -c.width / 2, -c.height / 2); l.canvas = r;
}
interface TxState { text: TextData; x: number; y: number; op: number }
const txSnap = (l: SLayer): TxState => ({ text: { ...l.text! }, x: l.x, y: l.y, op: l.opacity });
/** Change an existing text layer (words, style, opacity). Quick successive changes (a slider drag) become one undo step. */
export function applyTextLayer(t: STab, l: SLayer, patch: Partial<TextData>, alpha?: number, label = 'Text') {
  if (!l.text) return; const prev = txSnap(l); const mid = { x: l.x + l.canvas.width / 2, y: l.y + l.canvas.height / 2 }; l.text = { ...l.text, ...patch }; if (alpha !== undefined) l.opacity = alpha; renderText(l);
  if (l.text.rot) { l.x = Math.round(mid.x - l.canvas.width / 2); l.y = Math.round(mid.y - l.canvas.height / 2); }   /* turned text keeps its middle */ const next = txSnap(l);
  const set = (st: TxState) => { l.text = { ...st.text }; l.x = st.x; l.y = st.y; l.opacity = st.op; renderText(l); };
  const mk = (a: TxState, b: TxState): Act => ({ label, key: 'tx:' + l.id, at: Date.now(), data: a, undo: () => set(a), redo: () => set(b) });
  const last = t.undo[t.undo.length - 1];
  if (last?.key === 'tx:' + l.id && Date.now() - (last.at ?? 0) < 1200) { t.undo[t.undo.length - 1] = mk(last.data as TxState, next); t.redo.length = 0; t.dirty = true; emit(); requestDraw(); }
  else { pushAct(t, mk(prev, next)); }
}
/** A new text layer with its top-left corner at (x, y). */
export function createTextLayer(t: STab, x: number, y: number, td: TextData, alpha: number): SLayer {
  const name = td.text.trim().split('\n')[0]!.slice(0, 24) || 'Text';
  const l = addLayer(t, { name, x, y, label: 'Text', quiet: true }); l.text = { ...td }; l.opacity = alpha; renderText(l); const idx = t.layers.indexOf(l);
  pushAct(t, { label: 'Text', undo: () => { const i = t.layers.indexOf(l); if (i >= 0) t.layers.splice(i, 1); if (!t.layers.some((q) => q.id === t.active)) t.active = t.layers[t.layers.length - 1]!.id; }, redo: () => { if (!t.layers.includes(l)) t.layers.splice(Math.min(idx, t.layers.length), 0, l); t.active = l.id; } });
  return l;
}
