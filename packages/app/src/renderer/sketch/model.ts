/* Sketch tab: documents, layers, history. Pure canvas code, no React (the store notifies subscribers).
   A document is a set of layers; every layer is its own canvas with an offset, so moving a layer or cropping the canvas never loses pixels.
   History entries are small closures; pixel changes swap canvas references instead of copying twice. */
import { useSyncExternalStore } from 'react';
import { undoChanged } from '../undoRouter.ts';
import { clipSel, featherOf, hasFeather, mapSel, selBounds, selPad, selPath, withFeather, type Sel } from './selection.ts';
import { aiFiles, aiFromFiles, cloneAi, type AiData, type AiFile } from './aiData.ts';

export type Pt = { x: number; y: number };
/** An editable text layer keeps its words and style; its canvas is just the rendering of them. Painting on it turns it into a plain picture layer. */
export interface TextData { text: string; font: string; size: number; bold: boolean; italic: boolean; color: string; w: number; /** turned, in radians */ rot?: number }
export interface SLayer { id: string; name: string; visible: boolean; opacity: number; x: number; y: number; canvas: HTMLCanvasElement; text?: TextData; /** an AI edit: how it was made, so it can be changed again (painting on it makes it a plain layer) */ ai?: AiData }
export interface SView { zoom: number; px: number; py: number; fitted: boolean }
export interface Act { label: string; undo(): void; redo(): void; key?: string; at?: number; data?: unknown }
export interface STab {
  key: string; savedId: string | null; name: string; w: number; h: number; paper: string | null;
  layers: SLayer[]; active: string; sel: Sel | null; /** the project picture it was started from */ origin?: string; /** a place that waits for the picture (an input somewhere) */ use?: { done: (assetId: string) => void; from: string | null }; view: SView; undo: Act[]; redo: Act[]; dirty: boolean;
}
export const MAX_SIDE = 8192;

let seq = 0;
export const uid = () => Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 5);
export function mkCanvas(w: number, h: number): HTMLCanvasElement { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
export const g2 = (c: HTMLCanvasElement) => c.getContext('2d')!;
export function cloneCanvas(c: HTMLCanvasElement): HTMLCanvasElement { const n = mkCanvas(c.width, c.height); g2(n).drawImage(c, 0, 0); return n; }

/* ------------------------------------------------------------ store */
interface Store { tabs: STab[]; active: string | null; rev: number }
const S: Store = { tabs: [], active: null, rev: 0 };
const subs = new Set<() => void>();
const drawSubs = new Set<() => void>();
export const emit = () => { S.rev++; subs.forEach((f) => f()); drawSubs.forEach((f) => f()); };
/** Pixels changed but nothing the panels show: the viewport redraws, React does not. */
export const requestDraw = () => drawSubs.forEach((f) => f());
export const onDraw = (f: () => void) => { drawSubs.add(f); return () => { drawSubs.delete(f); }; };
export const onChange = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function useSketches(): Store { useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => S.rev); return S; }
export const store = () => S;
(globalThis as unknown as { __sketch?: unknown }).__sketch = S;   // test hook, like window.__perf
export const activeTab = (): STab | null => S.tabs.find((t) => t.key === S.active) ?? null;
export const activeLayer = (t: STab): SLayer => t.layers.find((l) => l.id === t.active) ?? t.layers[t.layers.length - 1]!;
export const layerById = (t: STab, id: string) => t.layers.find((l) => l.id === id);
export function selectTab(key: string) { S.active = key; emit(); undoChanged(); }

export function newTab(o: { name?: string; w: number; h: number; paper: string | null; canvas?: HTMLCanvasElement; layerName?: string; savedId?: string | null; origin?: string }): STab {
  const w = clampSide(o.w), h = clampSide(o.h);
  const first: SLayer = { id: uid(), name: o.layerName ?? (o.canvas ? 'Picture' : 'Layer 1'), visible: true, opacity: 1, x: 0, y: 0, canvas: o.canvas ?? mkCanvas(w, h) };
  const layers = [first];
  if (o.canvas) layers.push({ id: uid(), name: 'Layer 1', visible: true, opacity: 1, x: 0, y: 0, canvas: mkCanvas(w, h) });
  const t: STab = { key: uid(), origin: o.origin, savedId: o.savedId ?? null, name: o.name ?? uniqueName('Sketch'), w, h, paper: o.paper, layers, active: layers[layers.length - 1]!.id, sel: null, view: { zoom: 1, px: 0, py: 0, fitted: true }, undo: [], redo: [], dirty: !o.savedId };
  S.tabs.push(t); S.active = t.key; emit(); undoChanged();
  return t;
}
export const clampSide = (n: number) => Math.max(1, Math.min(MAX_SIDE, Math.round(Number(n) || 1)));
export function uniqueName(base: string) { const names = new Set(S.tabs.map((t) => t.name)); if (!names.has(base)) return base; for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`; }
export function closeTab(key: string) {
  const i = S.tabs.findIndex((t) => t.key === key); if (i < 0) return;
  S.tabs.splice(i, 1);
  if (S.active === key) S.active = S.tabs[Math.min(i, S.tabs.length - 1)]?.key ?? null;
  emit(); undoChanged();
}
export function resetAll() { S.tabs = []; S.active = null; emit(); }
export function renameTab(t: STab, name: string) { const n = name.trim(); if (!n || n === t.name) return; const old = t.name; t.name = n; t.dirty = true; push(t, { label: 'Rename sketch', undo: () => { t.name = old; }, redo: () => { t.name = n; } }, false); }

/* ------------------------------------------------------------ history */
function push(t: STab, a: Act, redraw = true) {
  t.undo.push(a); if (t.undo.length > 60) t.undo.shift();
  t.redo.length = 0; t.dirty = true;
  if (redraw) requestDraw(); emit(); undoChanged();
}
export const pushAct = push;
export function undoTab(t: STab) { const a = t.undo.pop(); if (!a) return; a.undo(); t.redo.push(a); t.dirty = true; fixActive(t); emit(); undoChanged(); }
export function redoTab(t: STab) { const a = t.redo.pop(); if (!a) return; a.redo(); t.undo.push(a); t.dirty = true; fixActive(t); emit(); undoChanged(); }
function fixActive(t: STab) { if (!t.layers.some((l) => l.id === t.active)) t.active = t.layers[t.layers.length - 1]!.id; }
function group(label: string, acts: Act[]): Act { return { label, undo: () => { for (const a of [...acts].reverse()) a.undo(); }, redo: () => { for (const a of acts) a.redo(); } }; }

/* which pixels a file already holds: a canvas counts up when it is drawn on */
const drawn = new WeakMap<HTMLCanvasElement, number>();
export const touch = (c: HTMLCanvasElement) => { drawn.set(c, (drawn.get(c) ?? 0) + 1); };
const nums = new WeakMap<HTMLCanvasElement, number>(); let numN = 0;
const stampOf = (c: HTMLCanvasElement) => { let n = nums.get(c); if (!n) nums.set(c, (n = ++numN)); return `${n}.${drawn.get(c) ?? 0}`; };

/* ------------------------------------------------------------ pixel changes */
export interface Snap { canvas: HTMLCanvasElement; x: number; y: number }
export const snapOf = (l: SLayer): Snap => ({ canvas: cloneCanvas(l.canvas), x: l.x, y: l.y });
/** The history entry for a layer whose pixels changed since `before` (a snapshot taken first). Undo and redo are the same swap. */
export function pixelAct(t: STab, layerId: string, label: string, before: Snap): Act {
  { const l = layerById(t, layerId); if (l) touch(l.canvas); }
  let other: Snap = before, ai: AiData | undefined; const l0 = layerById(t, layerId); if (l0?.ai) { ai = l0.ai; delete l0.ai; }   // changed pixels: not the AI edit's own any more
  const swap = () => { const l = layerById(t, layerId); if (!l) return; const cur: Snap = { canvas: l.canvas, x: l.x, y: l.y }; l.canvas = other.canvas; l.x = other.x; l.y = other.y; other = cur; const a = l.ai; l.ai = ai; ai = a; };
  return { label, undo: swap, redo: swap };
}
export function commitPixels(t: STab, layerId: string, label: string, before: Snap) {
  const l = layerById(t, layerId); const tx = l?.text; const pa = pixelAct(t, layerId, label, before);
  if (l && tx) { delete l.text; push(t, { label, undo: () => { pa.undo(); l.text = tx; }, redo: () => { pa.redo(); delete l.text; } }); }   // painting on a text layer makes it a plain picture
  else push(t, pa);
}

/** Make the layer's canvas cover a rectangle in document coordinates (it grows, it never shrinks). */
export function growLayer(l: SLayer, x0: number, y0: number, x1: number, y1: number) {
  const cx0 = l.x, cy0 = l.y, cx1 = l.x + l.canvas.width, cy1 = l.y + l.canvas.height;
  x0 = Math.floor(x0); y0 = Math.floor(y0); x1 = Math.ceil(x1); y1 = Math.ceil(y1);
  if (x0 >= cx0 && y0 >= cy0 && x1 <= cx1 && y1 <= cy1) return;
  const nx0 = Math.min(cx0, x0), ny0 = Math.min(cy0, y0), nx1 = Math.max(cx1, x1), ny1 = Math.max(cy1, y1);
  const n = mkCanvas(nx1 - nx0, ny1 - ny0); g2(n).drawImage(l.canvas, cx0 - nx0, cy0 - ny0);
  l.canvas = n; l.x = nx0; l.y = ny0;
}
/** A 2D context of the layer in document coordinates (translated), grown to cover `rect` first. */
export function layerCtx(l: SLayer, rect?: { x0: number; y0: number; x1: number; y1: number }) {
  if (rect) growLayer(l, rect.x0, rect.y0, rect.x1, rect.y1);
  touch(l.canvas); const c = g2(l.canvas); c.setTransform(1, 0, 0, 1, -l.x, -l.y); return c;
}

/* ------------------------------------------------------------ layers */
export function addLayer(t: STab, o: { name?: string; canvas?: HTMLCanvasElement; x?: number; y?: number; above?: boolean; label?: string; quiet?: boolean } = {}): SLayer {
  const ref = layerById(t, t.active);
  const idx = o.above === false ? 0 : (ref ? t.layers.indexOf(ref) + 1 : t.layers.length);
  const l: SLayer = { id: uid(), name: o.name ?? nextLayerName(t), visible: true, opacity: 1, x: o.x ?? 0, y: o.y ?? 0, canvas: o.canvas ?? mkCanvas(t.w, t.h) };
  const prev = t.active;
  t.layers.splice(idx, 0, l); t.active = l.id;
  const act: Act = { label: o.label ?? 'New layer', undo: () => { const i = t.layers.indexOf(l); if (i >= 0) t.layers.splice(i, 1); t.active = layerById(t, prev) ? prev : t.layers[t.layers.length - 1]!.id; }, redo: () => { t.layers.splice(Math.min(idx, t.layers.length), 0, l); t.active = l.id; } };
  if (!o.quiet) push(t, act);
  return l;
}
const nextLayerName = (t: STab) => { const names = new Set(t.layers.map((l) => l.name)); for (let i = t.layers.length + 1; ; i++) if (!names.has(`Layer ${i}`)) return `Layer ${i}`; };
export function removeLayer(t: STab, id: string) {
  const l = layerById(t, id); if (!l) return;
  if (t.layers.length === 1) { const b = snapOf(l); g2(l.canvas).clearRect(0, 0, l.canvas.width, l.canvas.height); commitPixels(t, id, 'Clear layer', b); return; }
  const i = t.layers.indexOf(l), prev = t.active;
  t.layers.splice(i, 1); t.active = t.layers[Math.min(i, t.layers.length - 1)]!.id;
  const nowActive = t.active;
  push(t, { label: 'Delete layer', undo: () => { t.layers.splice(i, 0, l); t.active = prev; }, redo: () => { const k = t.layers.indexOf(l); if (k >= 0) t.layers.splice(k, 1); t.active = layerById(t, nowActive) ? nowActive : t.layers[t.layers.length - 1]!.id; } });
}
export function duplicateLayer(t: STab, id: string) {
  const l = layerById(t, id); if (!l) return;
  const d = addLayer(t, { name: `${l.name} copy`, canvas: cloneCanvas(l.canvas), x: l.x, y: l.y, label: 'Duplicate layer' }); d.opacity = l.opacity; d.visible = l.visible; if (l.text) d.text = { ...l.text }; if (l.ai) d.ai = cloneAi(l.ai);
}
/** Move a layer to a position in the stack (0 = bottom). */
export function moveLayer(t: STab, id: string, to: number) {
  const l = layerById(t, id); if (!l) return; const from = t.layers.indexOf(l); to = Math.max(0, Math.min(t.layers.length - 1, to)); if (from === to) return;
  const mv = (a: number, b: number) => { const [x] = t.layers.splice(a, 1); t.layers.splice(b, 0, x!); };
  mv(from, to); push(t, { label: 'Reorder layers', undo: () => mv(to, from), redo: () => mv(from, to) });
}
export function mergeDown(t: STab, id: string) {
  const l = layerById(t, id); const i = l ? t.layers.indexOf(l) : -1; if (!l || i <= 0) return;
  const below = t.layers[i - 1]!; const before = snapOf(below); const prevActive = t.active;
  const x0 = Math.min(below.x, l.x), y0 = Math.min(below.y, l.y), x1 = Math.max(below.x + below.canvas.width, l.x + l.canvas.width), y1 = Math.max(below.y + below.canvas.height, l.y + l.canvas.height);
  const c = layerCtx(below, { x0, y0, x1, y1 });
  if (l.visible) { c.globalAlpha = l.opacity; c.drawImage(l.canvas, l.x, l.y); c.globalAlpha = 1; }
  t.layers.splice(i, 1); t.active = below.id;
  const pa = pixelAct(t, below.id, 'Merge down', before);
  push(t, { label: 'Merge down', undo: () => { pa.undo(); t.layers.splice(i, 0, l); t.active = prevActive; }, redo: () => { pa.redo(); const k = t.layers.indexOf(l); if (k >= 0) t.layers.splice(k, 1); t.active = below.id; } });
}
export function setLayerProp(t: STab, id: string, patch: Partial<Pick<SLayer, 'name' | 'visible'>>, label: string) {
  const l = layerById(t, id); if (!l) return; const old = { name: l.name, visible: l.visible }; Object.assign(l, patch); const nw = { name: l.name, visible: l.visible };
  push(t, { label, undo: () => Object.assign(l, old), redo: () => Object.assign(l, nw) });
}
/** Opacity changes while the slider moves (live) and is recorded once at the end. */
export function commitOpacity(t: STab, id: string, from: number) {
  const l = layerById(t, id); if (!l || l.opacity === from) return; const to = l.opacity;
  push(t, { label: 'Layer opacity', undo: () => { l.opacity = from; }, redo: () => { l.opacity = to; } });
}
export function moveLayerBy(t: STab, id: string, dx: number, dy: number) {
  const l = layerById(t, id); if (!l || (!dx && !dy)) return; l.x += dx; l.y += dy;
  push(t, { label: 'Move layer', undo: () => { l.x -= dx; l.y -= dy; }, redo: () => { l.x += dx; l.y += dy; } });
}

/* ------------------------------------------------------------ canvas size */
/* `canvas` is kept only when the geometry change replaced the pictures (scaling). Crop / canvas size only shift layers, so undo must
   not put an old picture object back (strokes after it were drawn into that very object: it would bring undone strokes back). */
interface Geo { w: number; h: number; layers: { l: SLayer; x: number; y: number; canvas?: HTMLCanvasElement; text?: TextData; ai?: AiData }[] }
const geoOf = (t: STab, withCanvas = false): Geo => ({ w: t.w, h: t.h, layers: t.layers.map((l) => ({ l, x: l.x, y: l.y, canvas: withCanvas ? l.canvas : undefined, text: withCanvas && l.text ? { ...l.text } : undefined, ai: withCanvas ? l.ai : undefined })) });
function geoAct(t: STab, label: string, before: Geo, after: Geo, selBefore: Sel | null): Act {
  const apply = (g: Geo) => { t.w = g.w; t.h = g.h; for (const e of g.layers) { e.l.x = e.x; e.l.y = e.y; if (e.canvas) { e.l.canvas = e.canvas; e.l.text = e.text ? { ...e.text } : undefined; e.l.ai = e.ai; } } };
  return { label, undo: () => { apply(before); t.sel = selBefore; }, redo: () => { apply(after); t.sel = null; } };
}
/** Change the canvas size: the layers shift by (dx, dy), nothing is lost (what falls outside stays in the layer). */
export function setCanvasGeometry(t: STab, w: number, h: number, dx: number, dy: number, label = 'Canvas size') {
  w = clampSide(w); h = clampSide(h); const before = geoOf(t); const selB = t.sel;
  for (const l of t.layers) { l.x += dx; l.y += dy; }
  t.w = w; t.h = h; t.sel = null; t.view.fitted = true;
  push(t, geoAct(t, label, before, geoOf(t), selB));
}
/** Scale the whole picture (every layer) to a new size. */
export function scaleDocument(t: STab, w: number, h: number) {
  w = clampSide(w); h = clampSide(h); const sx = w / t.w, sy = h / t.h; const before = geoOf(t, true); const selB = t.sel;
  for (const l of t.layers) {
    const nw = Math.max(1, Math.round(l.canvas.width * sx)), nh = Math.max(1, Math.round(l.canvas.height * sy));
    const n = mkCanvas(nw, nh); const c = g2(n); c.imageSmoothingQuality = 'high'; c.drawImage(l.canvas, 0, 0, nw, nh);
    l.canvas = n; l.x = Math.round(l.x * sx); l.y = Math.round(l.y * sy); if (l.text) l.text = { ...l.text, size: Math.max(1, Math.round(l.text.size * sy)), w: Math.max(8, Math.round(l.text.w * sx)) };
    delete l.ai;   // scaled: a plain layer
  }
  t.w = w; t.h = h; t.sel = null; t.view.fitted = true;
  push(t, geoAct(t, 'Scale picture', before, geoOf(t, true), selB));
}
export function setPaper(t: STab, paper: string | null) { const old = t.paper; if (old === paper) return; t.paper = paper; push(t, { label: 'Paper colour', undo: () => { t.paper = old; }, redo: () => { t.paper = paper; } }); }

/* ------------------------------------------------------------ selection (a polygon in document coordinates) */
export function polyBounds(p: Pt[]) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of p) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); } return { x0, y0, x1, y1 }; }
export function polyPath(c: CanvasRenderingContext2D, p: Pt[]) { c.beginPath(); p.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); c.closePath(); }
export function inPoly(pt: Pt, p: Pt[]) { let inside = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const a = p[i]!, b = p[j]!; if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside; } return inside; }
export const rectPoly = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
export function setSelection(t: STab, p: Pt[] | Sel | null, label?: string) {
  const s: Sel | null = !p?.length ? null : Array.isArray(p[0]) ? p as Sel : (p as Pt[]).length >= 3 ? [p as Pt[]] : null;
  if (s && !hasFeather(s)) withFeather(s, defaultFeather);   // a new selection gets the feather set in the bar
  const old = t.sel; const was = t.dirty; t.sel = s; const nw = t.sel;
  push(t, { label: label ?? (nw ? 'Select' : 'Deselect'), undo: () => { t.sel = old; }, redo: () => { t.sel = nw; } }, true);
  t.dirty = was;   // selecting alone is not a change to the picture
}
/** Change the current selection's feather (soft edge), one undo step. */
export function setFeather(t: STab, f: number) { if (!t.sel) return; setSelection(t, withFeather(t.sel.map((r) => r), f), f ? `Feather ${f} px` : 'Hard edge'); }

/* selection edges: anti-aliased (smooth) or hard, and an optional feather; set from the bar */
let selAA = true, defaultFeather = 0;
export const setSelAA = (v: boolean) => { selAA = v; maskCache = new WeakMap(); };
export const setDefaultFeather = (n: number) => { defaultFeather = Math.max(0, n); };
let maskCache = new WeakMap<Sel, { key: string; c: HTMLCanvasElement }>();
/** The selection as a mask over the box x0,y0 w×h (document pixels): white = selected, with a smooth or hard edge and its feather. */
export function selMask(s: Sel, x0: number, y0: number, w: number, h: number): HTMLCanvasElement {
  w = Math.max(1, w); h = Math.max(1, h); const f = featherOf(s), key = `${x0},${y0},${w},${h},${f},${selAA}`, hit = maskCache.get(s); if (hit && hit.key === key) return hit.c;
  const p = f ? Math.ceil(f * 1.5) + 1 : 0, a = mkCanvas(w + 2 * p, h + 2 * p), g = g2(a);
  g.translate(p - x0, p - y0); g.fillStyle = '#fff'; selPath(g, s); g.fill('evenodd'); g.setTransform(1, 0, 0, 1, 0, 0);
  if (!selAA) { const d = g.getImageData(0, 0, a.width, a.height); for (let i = 3; i < d.data.length; i += 4) d.data[i] = d.data[i]! >= 128 ? 255 : 0; g.putImageData(d, 0, 0); }
  let m = a; if (f) { m = mkCanvas(w, h); const mg = g2(m); mg.filter = `blur(${f / 2}px)`; mg.drawImage(a, -p, -p); }
  maskCache.set(s, { key, c: m }); return m;
}
/** Keep (destination-in) or remove (destination-out) the selected pixels of whatever `c` holds; `c` draws in document space. */
export function maskSel(c: CanvasRenderingContext2D, s: Sel, b: { x0: number; y0: number; x1: number; y1: number }, mode: 'destination-in' | 'destination-out') {
  const x0 = Math.floor(b.x0), y0 = Math.floor(b.y0), m = selMask(s, x0, y0, Math.ceil(b.x1) - x0, Math.ceil(b.y1) - y0);
  c.save(); c.globalCompositeOperation = mode; c.drawImage(m, x0, y0); c.restore();
}
/** Draw something only inside the selection (soft edge and feather respected): `draw` paints in document space, the result goes onto `c`
 *  with the given strength and blend (an eraser uses destination-out). Without a selection it draws straight onto `c`. */
export function drawThroughSel(c: CanvasRenderingContext2D, s: Sel | null | undefined, box: { x0: number; y0: number; x1: number; y1: number }, draw: (g: CanvasRenderingContext2D) => void, o: { alpha?: number; op?: GlobalCompositeOperation } = {}) {
  c.save(); c.globalAlpha = o.alpha ?? 1; c.globalCompositeOperation = o.op ?? 'source-over';
  if (!s) { draw(c); c.restore(); return; }
  const x0 = Math.floor(box.x0), y0 = Math.floor(box.y0), w = Math.ceil(box.x1) - x0, h = Math.ceil(box.y1) - y0; if (w <= 0 || h <= 0) { c.restore(); return; }
  const sc = mkCanvas(w, h), g = g2(sc); g.translate(-x0, -y0); draw(g); g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'destination-in'; g.drawImage(selMask(s, x0, y0, w, h), 0, 0);
  c.drawImage(sc, x0, y0); c.restore();
}
const selBox = (t: STab, l: SLayer) => {
  const b = selBounds(t.sel!), p = selPad(t.sel); const x0 = Math.max(Math.floor(b.x0 - p), l.x, 0), y0 = Math.max(Math.floor(b.y0 - p), l.y, 0), x1 = Math.min(Math.ceil(b.x1 + p), l.x + l.canvas.width, t.w), y1 = Math.min(Math.ceil(b.y1 + p), l.y + l.canvas.height, t.h);
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
};
/** The selected pixels of a layer as their own canvas (transparent outside the shape) and where it sits. */
export function extractSelection(t: STab, l: SLayer): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  if (!t.sel) return null; const b = selBox(t, l); if (!b) return null;
  const c = mkCanvas(b.x1 - b.x0, b.y1 - b.y0); const x = g2(c);
  x.translate(-b.x0, -b.y0); x.drawImage(l.canvas, l.x, l.y); maskSel(x, t.sel, b, 'destination-in');
  return { canvas: c, x: b.x0, y: b.y0 };
}
function clearSelectionPixels(t: STab, l: SLayer) {
  const b = selBox(t, l); if (!b) return; maskSel(layerCtx(l), t.sel!, b, 'destination-out');
}
/** The layers a cut takes from: the visible ones from the bottom up to the active one (what you see there, like "copy merged"). */
export const mergedLayers = (t: STab): SLayer[] => { const i = t.layers.indexOf(activeLayer(t)); return t.layers.slice(0, i + 1).filter((l) => l.visible); };
/** What those layers show together (their opacity applied, no paper), at the document's size. */
export function mergedPicture(t: STab): HTMLCanvasElement { const c = mkCanvas(t.w, t.h); drawLayers(g2(c), { ...t, layers: mergedLayers(t) }); return c; }
/** The selected part of the merged picture as its own canvas, and where it sits. */
export function extractMerged(t: STab): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  if (!t.sel) return null; const q = selBounds(t.sel), pd = selPad(t.sel);
  const x0 = Math.max(0, Math.floor(q.x0 - pd)), y0 = Math.max(0, Math.floor(q.y0 - pd)), x1 = Math.min(t.w, Math.ceil(q.x1 + pd)), y1 = Math.min(t.h, Math.ceil(q.y1 + pd)); if (x1 <= x0 || y1 <= y0) return null;
  const c = mkCanvas(x1 - x0, y1 - y0), x = g2(c); x.translate(-x0, -y0); x.drawImage(mergedPicture(t), 0, 0); maskSel(x, t.sel, { x0, y0, x1, y1 }, 'destination-in');
  const d = x.getImageData(0, 0, c.width, c.height).data; let any = false; for (let i = 3; i < d.length; i += 4) if (d[i]) { any = true; break; }
  return any ? { canvas: c, x: x0, y: y0 } : null;
}
/** Clear the selected part from every layer a cut takes from; one history entry per layer that changed (a text layer becomes pixels). */
function clearMerged(t: STab): Act[] {
  const acts: Act[] = [];
  for (const l of mergedLayers(t)) {
    if (!selBox(t, l)) continue; const before = snapOf(l), tx = l.text; clearSelectionPixels(t, l); const pa = pixelAct(t, l.id, 'Cut', before);
    if (tx) { delete l.text; acts.push({ label: 'Cut', undo: () => { pa.undo(); l.text = tx; }, redo: () => { pa.redo(); delete l.text; } }); } else acts.push(pa);
  }
  return acts;
}
/** Selection to a new layer above the active one: what you see there, from every visible layer up to the active one
 *  (cut: it leaves those layers; copy: they stay). One history step. */
export function selectionToLayer(t: STab, cut: boolean): SLayer | null {
  const src = activeLayer(t); const part = extractMerged(t); if (!part) return null;
  const acts: Act[] = cut ? clearMerged(t) : [];
  const nl = addLayer(t, { name: cut ? 'Cut' : 'Copy', canvas: part.canvas, x: part.x, y: part.y, quiet: true });
  const act = { label: cut ? 'Cut to new layer' : 'Copy to new layer', undo: () => { const i = t.layers.indexOf(nl); if (i >= 0) t.layers.splice(i, 1); t.active = src.id; }, redo: () => { t.layers.splice(t.layers.indexOf(src) + 1, 0, nl); t.active = nl.id; } };
  acts.push(act);
  push(t, group(act.label, acts));
  return nl;
}
export function deleteSelectionPixels(t: STab) {
  const src = activeLayer(t); if (!t.sel || !selBox(t, src)) return false;
  const before = snapOf(src); clearSelectionPixels(t, src); commitPixels(t, src.id, 'Delete selection', before); return true;
}
/** Lift the selected pixels so they can be dragged: they leave the layer now and are put back where they are dropped. */
export function liftFloat(t: STab) {
  const src = activeLayer(t); const part = extractSelection(t, src); if (!part) return null;
  const before = snapOf(src); clearSelectionPixels(t, src);
  return { layerId: src.id, before, canvas: part.canvas, x: part.x, y: part.y };
}
export function dropFloat(t: STab, f: NonNullable<ReturnType<typeof liftFloat>>, dx: number, dy: number) {
  const l = layerById(t, f.layerId); if (!l) return;
  dx = Math.round(dx); dy = Math.round(dy);
  const c = layerCtx(l, { x0: f.x + dx, y0: f.y + dy, x1: f.x + dx + f.canvas.width, y1: f.y + dy + f.canvas.height }); c.drawImage(f.canvas, f.x + dx, f.y + dy);
  const selB = t.sel; if (t.sel && (dx || dy)) t.sel = mapSel(t.sel, (p) => ({ x: p.x + dx, y: p.y + dy }));
  const pa = pixelAct(t, f.layerId, 'Move selection', f.before); const selA = t.sel;
  push(t, { label: 'Move selection', undo: () => { pa.undo(); t.sel = selB; }, redo: () => { pa.redo(); t.sel = selA; } });
}

/* ------------------------------------------------------------ pictures in and out */
export function drawPaper(c: CanvasRenderingContext2D, t: STab) { if (t.paper) { c.fillStyle = t.paper; c.fillRect(0, 0, t.w, t.h); } }
export interface Stage { layerId?: string; strokeBuf?: HTMLCanvasElement; strokeAlpha?: number; strokeErase?: boolean; clip?: Sel | null; float?: { canvas: HTMLCanvasElement; x: number; y: number }; preview?: (c: CanvasRenderingContext2D) => void }
let scratchC: HTMLCanvasElement | null = null;
const scratch = (w: number, h: number) => { if (!scratchC) scratchC = mkCanvas(w, h); if (scratchC.width !== w || scratchC.height !== h) { scratchC.width = w; scratchC.height = h; } const c = g2(scratchC); c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.clearRect(0, 0, w, h); return scratchC; };
/** Shown over the picture while a button is held (the model's whole result). */
let peek: { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null = null;
export const peekOf = () => peek;
export const setPeek = (p: typeof peek) => { peek = p; requestDraw(); };
/** What an AI edit on top of everything (or a given layer) sees: the picture below. */
export function flattenBelow(t: STab, layerId?: string): HTMLCanvasElement {
  const c = mkCanvas(t.w, t.h), x = g2(c); drawPaper(x, t); const i = layerId ? t.layers.findIndex((l) => l.id === layerId) : -1;
  drawLayers(x, { ...t, layers: i < 0 ? t.layers : t.layers.slice(0, i) }); return c;
}
/** Draw the visible layers (bottom to top) in document coordinates. `stage` adds what is being done right now (a stroke, a floating piece, a shape preview) to the active layer. */
export function drawLayers(c: CanvasRenderingContext2D, t: STab, stage: Stage = {}) {
  for (const l of t.layers) {
    if (!l.visible) continue;
    const special = stage.layerId === l.id && (stage.strokeBuf || stage.float || stage.preview);
    if (!special) { c.globalAlpha = l.opacity; c.drawImage(l.canvas, l.x, l.y); continue; }
    const s = scratch(t.w, t.h); const sc = g2(s);
    sc.drawImage(l.canvas, l.x, l.y);
    if (stage.float) sc.drawImage(stage.float.canvas, stage.float.x, stage.float.y);
    const all = { x0: 0, y0: 0, x1: t.w, y1: t.h };
    if (stage.strokeBuf) { const buf = stage.strokeBuf; drawThroughSel(sc, stage.clip, all, (g) => g.drawImage(buf, 0, 0), { alpha: stage.strokeAlpha ?? 1, op: stage.strokeErase ? 'destination-out' : 'source-over' }); }
    if (stage.preview) { const pv = stage.preview; drawThroughSel(sc, stage.clip, all, (g) => pv(g)); }
    c.globalAlpha = l.opacity; c.drawImage(s, 0, 0);
  }
  c.globalAlpha = 1;
}
/** The visible picture at the document's size. */
export function flatten(t: STab, withPaper = true): HTMLCanvasElement {
  const c = mkCanvas(t.w, t.h); const x = g2(c); if (withPaper) drawPaper(x, t); drawLayers(x, t); return c;
}
export function trimTransparent(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const w = src.width, h = src.height; const d = g2(src).getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]! > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const c = mkCanvas(x1 - x0 + 1, y1 - y0 + 1); g2(c).drawImage(src, -x0, -y0); return c;
}
/** A layer as a cutout: its pixels at full strength (opacity applied), trimmed to what is drawn. */
export function layerToCutout(l: SLayer): HTMLCanvasElement | null {
  const c = mkCanvas(l.canvas.width, l.canvas.height); const x = g2(c); x.globalAlpha = l.opacity; x.drawImage(l.canvas, 0, 0); return trimTransparent(c);
}
/** The selected part of what you see (every visible layer up to the active one) as a cutout. */
export function selectionToCutout(t: STab): HTMLCanvasElement | null { const p = extractMerged(t); return p ? trimTransparent(p.canvas) : null; }
export function fitToDoc(t: STab, img: { width: number; height: number }) { const s = Math.min(1, t.w / img.width, t.h / img.height); return { w: Math.max(1, Math.round(img.width * s)), h: Math.max(1, Math.round(img.height * s)) }; }
/** Put a picture on a new layer, centred on the canvas (or at `at`), scaled down when it is bigger than the canvas. */
export function addPictureLayer(t: STab, img: CanvasImageSource & { width: number; height: number }, name: string, at?: Pt) {
  const { w, h } = fitToDoc(t, img); const c = mkCanvas(w, h); const x = g2(c); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, w, h);
  return addLayer(t, { name, canvas: c, x: Math.round(at ? at.x - w / 2 : (t.w - w) / 2), y: Math.round(at ? at.y - h / 2 : (t.h - h) / 2), label: 'Add picture' });
}
export const loadImage = (src: string): Promise<HTMLImageElement> => new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('Could not load the picture')); i.src = src; });
export const canvasB64 = (c: HTMLCanvasElement): Promise<string> => new Promise((res, rej) => c.toBlob((b) => { if (!b) return rej(new Error('Could not encode the picture')); const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(new Error('read failed')); r.readAsDataURL(b); }, 'image/png'));
export const canvasFromB64 = async (b64: string) => { const i = await loadImage('data:image/png;base64,' + b64); const c = mkCanvas(i.width, i.height); g2(c).drawImage(i, 0, 0); return c; };

/* ------------------------------------------------------------ files (the sketch library keeps one folder per sketch) */
interface DocFile { v: 1; w: number; h: number; paper: string | null; active: string; layers: { id: string; name: string; visible: boolean; opacity: number; x: number; y: number; file: string; text?: TextData; ai?: AiFile }[]; origin?: string }
/** What each saved document's files hold. */
const wrote = new WeakMap<STab, Map<string, string>>();
export const forgetWritten = (t: STab) => { wrote.delete(t); };
/** The files to write (what changed since the last time) and the names of all of them. */
export async function tabToFiles(t: STab): Promise<{ files: Record<string, string>; all: string[]; done: () => void }> {
  const files: Record<string, string> = {}, all: string[] = [], had = wrote.get(t), now = new Map<string, string>();
  const put = async (name: string, c: HTMLCanvasElement) => { all.push(name); const s = stampOf(c); now.set(name, s); if (had?.get(name) !== s) files[name] = await canvasB64(c); };
  const doc: DocFile = { v: 1, w: t.w, h: t.h, paper: t.paper, active: t.active, layers: [], origin: t.origin };
  for (const l of [...t.layers]) { const file = `l-${l.id}.png`; await put(file, l.canvas); doc.layers.push({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, x: l.x, y: l.y, file, text: l.text, ai: l.ai ? await aiFiles(l.ai, l.id, put) : undefined }); }
  files['doc.json'] = btoa(unescape(encodeURIComponent(JSON.stringify(doc)))); all.push('doc.json');
  return { files, all, done: () => wrote.set(t, now) };
}
export async function filesToTab(files: Record<string, string>, name: string, savedId: string): Promise<STab | null> {
  const raw = files['doc.json']; if (!raw) return null;
  const doc = JSON.parse(decodeURIComponent(escape(atob(raw)))) as DocFile;
  const layers: SLayer[] = [];
  for (const d of doc.layers) { const b = files[d.file]; layers.push({ id: d.id, name: d.name, visible: d.visible, opacity: d.opacity, x: d.x, y: d.y, canvas: b ? await canvasFromB64(b) : mkCanvas(doc.w, doc.h), text: d.text, ai: d.ai ? await aiFromFiles(d.ai, files, canvasFromB64) : undefined }); }
  if (!layers.length) layers.push({ id: uid(), name: 'Layer 1', visible: true, opacity: 1, x: 0, y: 0, canvas: mkCanvas(doc.w, doc.h) });
  const t: STab = { key: uid(), savedId, origin: doc.origin, name, w: doc.w, h: doc.h, paper: doc.paper, layers, active: layers.some((l) => l.id === doc.active) ? doc.active : layers[layers.length - 1]!.id, sel: null, view: { zoom: 1, px: 0, py: 0, fitted: true }, undo: [], redo: [], dirty: false };
  const m = new Map<string, string>(); for (const d of doc.layers) { const l = layers.find((x) => x.id === d.id); if (l && files[d.file]) m.set(d.file, stampOf(l.canvas)); if (l?.ai?.mask && d.ai?.maskFile) m.set(d.ai.maskFile, stampOf(l.ai.mask)); } wrote.set(t, m);
  S.tabs.push(t); S.active = t.key; emit(); undoChanged();
  return t;
}
/** A small picture of the sketch for the library grid. */
export function thumbOf(c: HTMLCanvasElement, max = 220): string {
  const s = Math.min(1, max / Math.max(c.width, c.height)); const t = mkCanvas(c.width * s, c.height * s); const x = g2(t); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/png');
}
