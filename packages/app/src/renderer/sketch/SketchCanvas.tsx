/* Sketch tab: the drawing surface. Two stacked canvases: the picture (layers, redrawn when pixels change) and an overlay
   (selection, crop frame, brush ring: redrawn on every pointer move). All tool input is handled here. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { activeLayer, addLayer, emit, commitPixels, drawLayers, drawPaper, drawThroughSel, flatten, g2, inPoly, layerCtx, peekOf, liftFloat, dropFloat, moveLayerBy, onDraw, polyBounds, rectPoly, requestDraw, setCanvasGeometry, setSelection, snapOf, mkCanvas, type Pt, type STab, type Stage } from './model.ts';
import { Stroke, drawShape, shapeBounds, shapeBox, snapAngle, lengthAngle, type ShapeKind } from './draw.ts';
import { isSel, isShape, type Opts, type Tool } from './opts.ts';
import { clipSel, combine, ellipseRing, inSel, insidePoints, maskOf, selOfMask, selPath, type Mask, type Sel } from './selection.ts';
import type { SnapAsk } from './bg.ts';
import { HANDLE_IDS, barXf, beginXf, cancelXf, corners, dragXf, finishXf, handleAt, rotHandle, sizeOf, targetOf, type HandleId, type Session, type Xf } from './transform.ts';
import { SmartGrow, pictureAt, spread } from './smart.ts';
import { applyTextLayer, bucketFill, createTextLayer, fontCss } from './fill.ts';

export interface Crop { x0: number; y0: number; x1: number; y1: number }

/* ---- small stores so the bottom bar can show the pointer and zoom without re-rendering the workspace ---- */
const pos = { x: 0, y: 0, in: false, extra: '' }; const posSubs = new Set<() => void>();
const setPos = (x: number, y: number, inside: boolean, extra = '') => { pos.x = Math.round(x); pos.y = Math.round(y); pos.in = inside; pos.extra = extra; posSubs.forEach((f) => f()); };
export function usePointer() { useSyncExternalStore((f) => { posSubs.add(f); return () => { posSubs.delete(f); }; }, () => `${pos.x},${pos.y},${pos.in},${pos.extra}`); return pos; }
let viewRev = 0; const viewSubs = new Set<() => void>(); const viewChanged = () => { viewRev++; viewSubs.forEach((f) => f()); };
export function useViewRev() { return useSyncExternalStore((f) => { viewSubs.add(f); return () => { viewSubs.delete(f); }; }, () => viewRev); }
const vp = { w: 800, h: 600 };
export function fitView(t: STab) {
  const pad = 36; const z = Math.max(0.02, Math.min(4, (vp.w - pad) / t.w, (vp.h - pad) / t.h));
  t.view = { zoom: z, px: (vp.w - t.w * z) / 2, py: (vp.h - t.h * z) / 2, fitted: true }; requestDraw(); viewChanged();
}
export function zoomTo(t: STab, zoom: number, cx = vp.w / 2, cy = vp.h / 2) {
  const z = Math.max(0.02, Math.min(32, zoom)); const v = t.view; const dx = (cx - v.px) / v.zoom, dy = (cy - v.py) / v.zoom;
  t.view = { zoom: z, px: cx - dx * z, py: cy - dy * z, fitted: false }; requestDraw(); viewChanged();
}

let checkerPat: CanvasPattern | null = null;
function checker(c: CanvasRenderingContext2D) {
  if (checkerPat) return checkerPat;
  const k = mkCanvas(16, 16); const x = g2(k); x.fillStyle = '#e3e3e3'; x.fillRect(0, 0, 16, 16); x.fillStyle = '#f6f6f6'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
  checkerPat = c.createPattern(k, 'repeat'); return checkerPat!;
}

type Ix =
  | { mode: 'pan'; sx: number; sy: number; px: number; py: number }
  | { mode: 'stroke'; stroke: Stroke; start: Pt; erase: boolean; pen: boolean }
  | { mode: 'shape'; kind: ShapeKind; start: Pt; cur: Pt; shift: boolean; alt: boolean }
  | { mode: 'marquee'; start: Pt; cur: Pt; shift: boolean; alt: boolean; round: boolean }
  | { mode: 'mbrush'; m: Mask; at: Pt; off: boolean; veil: HTMLCanvasElement; grow?: SmartGrow; last?: Pt; prev: Sel | null; pts: Pt[] }
  | { mode: 'lasso'; pts: Pt[] }
  | { mode: 'float'; f: NonNullable<ReturnType<typeof liftFloat>>; start: Pt; dx: number; dy: number }
  | { mode: 'layer'; layerId: string; start: Pt; ox: number; oy: number; dx: number; dy: number }
  | { mode: 'pick' }
  | { mode: 'resize'; sx: number; start: number; erase: boolean; sel?: boolean; smart?: boolean; at: Pt }
  | { mode: 'xf'; s: Session; h: HandleId; from: Pt }
  | { mode: 'crop'; kind: string; start: Pt; orig: Crop };

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
const handlePos = (c: Crop, h: string): Pt => ({ x: h.includes('w') ? c.x0 : h.includes('e') ? c.x1 : (c.x0 + c.x1) / 2, y: h.includes('n') ? c.y0 : h.includes('s') ? c.y1 : (c.y0 + c.y1) / 2 });

export function SketchCanvas({ tab, opts, setColor, setOpts, setSize, crop, setCrop, onMenu, notify }: { tab: STab; opts: Opts; setColor: (hex: string) => void; setOpts: (p: Partial<Opts>) => void; setSize: (erase: boolean, n: number) => void; crop: Crop | null; setCrop: (c: Crop | null) => void; onMenu: (kind: 'selection' | 'canvas', x: number, y: number) => void; notify: (m: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null), ov = useRef<HTMLCanvasElement>(null);
  const R = useRef({ tab, opts, crop, setCrop, setColor, setOpts, setSize, onMenu, notify }); R.current = { tab, opts, crop, setCrop, setColor, setOpts, setSize, onMenu, notify };
  interface TextBox { x: number; y: number; w: number; h: number; id?: string }
  const [text, setTextS] = useState<TextBox | null>(null); const textPos = useRef<TextBox | null>(null); const taRef = useRef<HTMLTextAreaElement>(null);
  const setText = (p: TextBox | null) => { textPos.current = p; setTextS(p); };
  /** Put the typed words on their own text layer (a new one, or the one being edited) and close the box. Returns whether anything was typed. */
  const commitText = () => {
    const p = textPos.current; if (!p) return false; const { tab: t, opts: o } = R.current; const ta = taRef.current; const val = ta?.value ?? '';
    setText(null); const l = p.id ? t.layers.find((q) => q.id === p.id) : undefined; if (l) l.visible = true;
    if (!val.trim()) { if (l) requestDraw(); return false; }
    const w = ta ? Math.max(20, Math.round(ta.clientWidth / t.view.zoom)) : p.w;
    if (l?.text) { if (val !== l.text.text || w !== l.text.w) applyTextLayer(t, l, { text: val, w }); else requestDraw(); }
    else { createTextLayer(t, p.x, p.y, { text: val, font: o.font, size: o.fontSize, bold: o.bold, italic: o.italic, color: o.color, w }, o.opacity / 100); }
    schedule(); return true;
  };
  const cancelText = () => { const p = textPos.current; setText(null); const l = p?.id ? R.current.tab.layers.find((q) => q.id === p.id) : undefined; if (l) { l.visible = true; requestDraw(); } };
  useEffect(() => { if (opts.tool !== 'text') commitText(); }, [opts.tool]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (text) { const id = setTimeout(() => taRef.current?.focus(), 30); return () => clearTimeout(id); } }, [text]);
  const ix = useRef<Ix | null>(null); const hover = useRef<Pt | null>(null); const space = useRef(false);
  const raf = useRef(0);

  /* ---------- drawing the picture ---------- */
  const stageOf = (): Stage => {
    const { tab: t, opts: o } = R.current; const s = ix.current; const st: Stage = { layerId: t.active, clip: t.sel };
    if (s?.mode === 'stroke') { st.strokeBuf = s.stroke.buf; st.strokeAlpha = (s.erase ? o.eOpacity : o.opacity) / 100; st.strokeErase = s.erase; }
    else if (s?.mode === 'shape') { const box = shapeBox(s.kind, { a: s.start, b: s.cur, shift: s.shift, alt: s.alt, step: o.step }); st.preview = (c) => drawShape(c, s.kind, box, { color: o.color, width: o.shapeW, fill: o.fill, stroke: o.stroke, alpha: o.opacity / 100 }); }
    else if (s?.mode === 'xf') { st.layerId = s.s.target.layerId; st.clip = null; st.preview = s.s.preview; }
    else if (s?.mode === 'float') st.float = { canvas: s.f.canvas, x: s.f.x + s.dx, y: s.f.y + s.dy };
    else if (barXf && barXf.t === t) { const b = barXf.s; st.layerId = b.target.layerId; st.clip = null; st.preview = b.preview; }
    return st;
  };
  const drawDoc = () => {
    raf.current = 0; const c0 = cv.current; if (!c0) return; const { tab: t } = R.current;
    const dpr = window.devicePixelRatio || 1; const c = c0.getContext('2d')!;
    if (Math.abs(c0.width - vp.w * dpr) > 1 || Math.abs(c0.height - vp.h * dpr) > 1) for (const k of [c0, ov.current]) if (k) { k.width = Math.max(1, Math.round(vp.w * dpr)); k.height = Math.max(1, Math.round(vp.h * dpr)); }   // moved to a screen with another scaling
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, c0.width, c0.height); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { zoom, px, py } = t.view; const W = t.w * zoom, H = t.h * zoom; const s0 = ix.current;
    c.save(); c.shadowColor = 'rgba(0,0,0,.25)'; c.shadowBlur = 26; c.shadowOffsetY = 6; c.fillStyle = '#ececec'; c.fillRect(px, py, W, H); c.restore();
    c.save(); c.beginPath(); c.rect(px, py, W, H); c.clip();
    c.translate(px, py); c.fillStyle = checker(c); c.fillRect(0, 0, W, H);
    c.scale(zoom, zoom); c.imageSmoothingEnabled = zoom < 1.6; c.imageSmoothingQuality = 'high';
    drawPaper(c, t); drawLayers(c, t, stageOf());
    const pk = peekOf(); if (pk) c.drawImage(pk.canvas, pk.x, pk.y, pk.w, pk.h);
    if (s0?.mode === 'mbrush') { c.globalAlpha = 0.5; c.drawImage(s0.veil, 0, 0, t.w, t.h); c.globalAlpha = 1; } c.restore();
    drawOverlay();
  };
  const schedule = () => { if (!raf.current) raf.current = requestAnimationFrame(drawDoc); };
  useEffect(() => onDraw(schedule), []);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- overlay: selection, crop frame, brush ring, marquee ---------- */
  const drawOverlay = () => {
    const o = ov.current; if (!o) return; const { tab: t, opts: op, crop: cr } = R.current; const dpr = window.devicePixelRatio || 1;
    const c = o.getContext('2d')!; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, o.width, o.height); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { zoom, px, py } = t.view; const S = (p: Pt): Pt => ({ x: p.x * zoom + px, y: p.y * zoom + py });
    const ants = (s: Sel, dx = 0, dy = 0) => { c.save(); selPath(c, s.map((r) => r.map((p) => S({ x: p.x + dx, y: p.y + dy })))); c.lineWidth = 1.5; c.setLineDash([]); c.strokeStyle = '#fff'; c.stroke(); c.setLineDash([5, 5]); c.strokeStyle = '#111'; c.stroke(); c.restore(); };
    const s = ix.current;
    if (t.sel && s?.mode !== 'mbrush' && !(s?.mode === 'xf' && s.s.target.kind === 'selection')) ants(t.sel, s?.mode === 'float' ? s.dx : 0, s?.mode === 'float' ? s.dy : 0);
    if (s?.mode === 'marquee') { const b = marquee(s, op); ants([s.round ? ellipseRing(b.x0, b.y0, b.x1, b.y1) : rectPoly(b.x0, b.y0, b.x1, b.y1)]); }
    if (s?.mode === 'lasso' && s.pts.length > 1) { c.save(); c.beginPath(); s.pts.forEach((p, i) => { const q = S(p); i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y); }); c.lineWidth = 1.5; c.strokeStyle = '#fff'; c.stroke(); c.setLineDash([5, 5]); c.strokeStyle = '#111'; c.stroke(); c.restore(); }
    if (op.tool === 'transform') {
      const x: Xf | undefined = s?.mode === 'xf' ? s.s.now : barXf && barXf.t === t ? barXf.s.now : targetOf(t)?.xf;
      if (x) {
        const q = corners(x).map(S), r = S(rotHandle(x, 26 / zoom)), n = S(handleAt(x, 'n'));
        c.save(); c.lineWidth = 1.5; c.strokeStyle = '#FF6B4A'; c.beginPath(); q.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); c.stroke();
        c.beginPath(); c.moveTo(n.x, n.y); c.lineTo(r.x, r.y); c.stroke();
        c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 1; c.beginPath(); c.arc(r.x, r.y, 6, 0, Math.PI * 2); c.fill(); c.stroke();
        for (const h of HANDLE_IDS) { const p = S(handleAt(x, h)); c.save(); c.translate(p.x, p.y); c.rotate(x.rot); c.beginPath(); c.rect(-4.5, -4.5, 9, 9); c.fill(); c.stroke(); c.restore(); }
        if (s?.mode === 'xf') { const z = sizeOf(x), txt = `${Math.round(z.w)} × ${Math.round(z.h)}  ${Math.round((x.rot * 180) / Math.PI)}°`; c.font = '600 12px "JetBrains Mono Variable", monospace'; const w = c.measureText(txt).width + 16; c.fillStyle = 'rgba(15,27,45,.88)'; c.beginPath(); c.roundRect(r.x + 14, r.y - 13, w, 26, 8); c.fill(); c.fillStyle = '#fff'; c.textBaseline = 'middle'; c.fillText(txt, r.x + 22, r.y + 1); }
        c.restore();
      }
    }
    if (op.tool === 'crop' && cr) {
      const a = S({ x: cr.x0, y: cr.y0 }), b = S({ x: cr.x1, y: cr.y1 });
      c.save(); c.fillStyle = 'rgba(8,10,14,.55)'; c.beginPath(); c.rect(px, py, t.w * zoom, t.h * zoom); c.rect(a.x, a.y, b.x - a.x, b.y - a.y); c.fill('evenodd');
      c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      c.lineWidth = 1; c.strokeStyle = 'rgba(255,255,255,.4)'; for (let i = 1; i < 3; i++) { c.beginPath(); c.moveTo(a.x + ((b.x - a.x) * i) / 3, a.y); c.lineTo(a.x + ((b.x - a.x) * i) / 3, b.y); c.moveTo(a.x, a.y + ((b.y - a.y) * i) / 3); c.lineTo(b.x, a.y + ((b.y - a.y) * i) / 3); c.stroke(); }
      c.fillStyle = '#fff'; c.strokeStyle = '#111'; for (const h of HANDLES) { const q = S(handlePos(cr, h)); c.beginPath(); c.rect(q.x - 4.5, q.y - 4.5, 9, 9); c.fill(); c.stroke(); }
      c.restore();
    }
    if (s?.mode === 'resize') {
      const v = s.smart ? op.sSize : s.sel ? op.qSize : s.erase ? op.eSize : op.size; const q = S(s.at); const bw = 190, bh = 30, bx = q.x - bw / 2, by = q.y + Math.max(24, (v * zoom) / 2 + 16);
      c.save(); c.fillStyle = 'rgba(15,27,45,.88)'; c.beginPath(); c.roundRect(bx, by, bw, bh, 9); c.fill();
      c.fillStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.roundRect(bx + 10, by + 12, 110, 6, 3); c.fill();
      c.fillStyle = '#FF6B4A'; c.beginPath(); c.roundRect(bx + 10, by + 12, Math.max(6, (110 * Math.min(v, 300)) / 300), 6, 3); c.fill();
      c.fillStyle = '#fff'; c.font = '600 12px "JetBrains Mono Variable", monospace'; c.textBaseline = 'middle'; c.fillText(`${v} px`, bx + 130, by + 16); c.restore();
    }
    const hp = hover.current;
    if (hp && (op.tool === 'brush' || op.tool === 'eraser' || op.tool === 'selbrush' || op.tool === 'smart' || s?.mode === 'resize') && !space.current && ix.current?.mode !== 'pan') {
      const d = (op.tool === 'smart' ? op.sSize : op.tool === 'selbrush' ? op.qSize : (s?.mode === 'resize' ? s.erase : op.tool === 'eraser') ? op.eSize : op.size) * zoom; const q = S(hp);
      c.save(); c.lineWidth = 1; c.beginPath(); c.arc(q.x, q.y, Math.max(1.5, d / 2), 0, Math.PI * 2); c.strokeStyle = 'rgba(255,255,255,.95)'; c.stroke(); c.beginPath(); c.arc(q.x, q.y, Math.max(1.5, d / 2) + 1, 0, Math.PI * 2); c.strokeStyle = 'rgba(0,0,0,.55)'; c.stroke(); c.restore();
    }
  };
  useEffect(() => { drawOverlay(); });   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- size, fit ---------- */
  useEffect(() => {
    const w = wrap.current!; const apply = () => {
      const r = w.getBoundingClientRect(); vp.w = r.width; vp.h = r.height; const dpr = window.devicePixelRatio || 1;
      for (const c of [cv.current, ov.current]) if (c) { c.width = Math.max(1, Math.round(r.width * dpr)); c.height = Math.max(1, Math.round(r.height * dpr)); }
      const t = R.current.tab; if (t.view.fitted) fitView(t); else schedule(); viewChanged();
    };
    const ro = new ResizeObserver(apply); ro.observe(w); apply(); window.addEventListener('resize', apply); return () => { ro.disconnect(); window.removeEventListener('resize', apply); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab.view.fitted) fitView(tab); else schedule(); }, [tab.key, tab.w, tab.h]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { schedule(); }, [tab.layers.length, tab.active]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const dn = (e: KeyboardEvent) => { if (e.code === 'Space' && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName)) { space.current = true; e.preventDefault(); } };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false; };
    window.addEventListener('keydown', dn); window.addEventListener('keyup', up); return () => { window.removeEventListener('keydown', dn); window.removeEventListener('keyup', up); };
  }, []);

  /* ---------- pointer ---------- */
  const toDoc = (e: { clientX: number; clientY: number }): Pt => { const r = ov.current!.getBoundingClientRect(); const v = R.current.tab.view; return { x: (e.clientX - r.left - v.px) / v.zoom, y: (e.clientY - r.top - v.py) / v.zoom }; };
  const clampP = (p: Pt, t: STab): Pt => ({ x: Math.max(0, Math.min(t.w, p.x)), y: Math.max(0, Math.min(t.h, p.y)) });
  const sample = (p: Pt) => {
    const t = R.current.tab; const x = Math.floor(p.x), y = Math.floor(p.y); if (x < 0 || y < 0 || x >= t.w || y >= t.h) return null;
    const k = mkCanvas(1, 1); const c = g2(k); c.translate(-x, -y); drawPaper(c, t); drawLayers(c, t);
    const d = c.getImageData(0, 0, 1, 1).data; if (!d[3]) return null; return '#' + [d[0]!, d[1]!, d[2]!].map((v) => v.toString(16).padStart(2, '0')).join('');
  };
  const hitCrop = (p: Pt, cr: Crop): string => {
    const z = R.current.tab.view.zoom; const r = 9 / z;
    for (const h of HANDLES) { const q = handlePos(cr, h); if (Math.abs(p.x - q.x) <= r && Math.abs(p.y - q.y) <= r) return h; }
    return p.x > cr.x0 && p.x < cr.x1 && p.y > cr.y0 && p.y < cr.y1 ? 'move' : 'new';
  };
  const down = (e: React.PointerEvent) => {
    const { tab: t, opts: o } = R.current; if (e.button === 2) return;
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    if (e.button === 1 || space.current) { ix.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: t.view.px, py: t.view.py }; return; }
    if (e.button !== 0) return;
    const p = toDoc(e); const tool: Tool = e.altKey && o.tool === 'brush' ? 'picker' : o.tool;
    let l = activeLayer(t);
    if (l.ai && tool === 'eraser') { R.current.notify('An AI edit is not erased by hand: change its selection in the AI edit panel, or make it a plain layer (right-click it).'); return; }
    if (l.ai && (tool === 'brush' || tool === 'fill' || isShape(tool))) l = addLayer(t);   // the AI edit stays editable; what is drawn goes on its own layer above
    if ((tool === 'brush' || tool === 'eraser' || isShape(tool)) && !l.visible) { R.current.notify('The active layer is hidden. Show it first (eye in the Layers panel).'); return; }
    if (tool === 'picker') { ix.current = { mode: 'pick' }; const c = sample(p); if (c) R.current.setColor(c); return; }
    if (tool === 'fill') { if (bucketFill(t, p.x, p.y, o.tol, o.color, o.opacity / 100)) schedule(); return; }
    if (tool === 'text') {
      const had = textPos.current ? commitText() : false;   // clicking away places the words
      const hit = [...t.layers].reverse().find((q) => q.text && q.visible && p.x >= q.x && p.y >= q.y && p.x <= q.x + q.canvas.width && p.y <= q.y + q.canvas.height);
      if (hit?.text) {   // click on existing text: edit it, on its own layer
        t.active = hit.id; emit(); const td = hit.text; R.current.setOpts({ font: td.font, fontSize: td.size, bold: td.bold, italic: td.italic }); R.current.setColor(td.color);
        hit.visible = false; setText({ x: hit.x, y: hit.y, w: td.w, h: hit.canvas.height, id: hit.id }); requestDraw();
      } else if (!had) { const fs = o.fontSize; setText({ x: Math.round(p.x), y: Math.round(p.y), w: fs * 6, h: Math.round(fs * 1.25) * 2 }); }
      return;
    }
    if ((tool === 'brush' || tool === 'eraser') && e.shiftKey) { hover.current = p; ix.current = { mode: 'resize', sx: e.clientX, start: tool === 'eraser' ? o.eSize : o.size, erase: tool === 'eraser', at: p }; drawOverlay(); return; }
    if (tool === 'brush' || tool === 'eraser') {
      const erase = tool === 'eraser';
      const stroke = new Stroke(t.w, t.h, { size: erase ? o.eSize : o.size, hardness: erase ? o.eHardness : o.hardness, color: erase ? '#000000' : o.color, erase });
      const pen = e.pointerType === 'pen'; const w = stroke.widthFor(e.pressure, pen);
      const start = p;
      stroke.dab(p, w); ix.current = { mode: 'stroke', stroke, start, erase, pen }; schedule(); return;
    }
    if (isShape(tool)) { ix.current = { mode: 'shape', kind: tool as ShapeKind, start: p, cur: p, shift: e.shiftKey, alt: e.altKey }; return; }
    if (tool === 'smart') {
      if (e.shiftKey) { hover.current = p; ix.current = { mode: 'resize', sx: e.clientX, start: o.sSize, erase: false, sel: true, smart: true, at: p }; drawOverlay(); return; }
      const off = e.altKey || o.selMode === 'sub';
      const m = maskOf(t.w, t.h, t.sel), veil = mkCanvas(m.c.width, m.c.height);
      const s: Extract<Ix, { mode: 'mbrush' }> = { mode: 'mbrush', m, at: p, off, veil, prev: t.sel, pts: [p], grow: new SmartGrow(pictureAt(flatten(t), m), m, off, o.sTol) }; ix.current = s; mdab(s, p, o.sSize); schedule(); return;
    }
    if (tool === 'selbrush') {
      if (e.shiftKey) { hover.current = p; ix.current = { mode: 'resize', sx: e.clientX, start: o.qSize, erase: false, sel: true, at: p }; drawOverlay(); return; }
      const off = e.altKey || o.selMode === 'sub', m = maskOf(t.w, t.h, t.sel), veil = mkCanvas(m.c.width, m.c.height);
      const s: Extract<Ix, { mode: 'mbrush' }> = { mode: 'mbrush', m, at: p, off, veil, prev: t.sel, pts: [p] }; ix.current = s; mdab(s, p, o.qSize); schedule(); return;
    }
    if (tool === 'select' || tool === 'ellsel' || tool === 'lasso') {
      if (o.selMode === 'new' && t.sel && inSel(p, t.sel)) { const f = liftFloat(t); if (f) { ix.current = { mode: 'float', f, start: p, dx: 0, dy: 0 }; schedule(); return; } }
      ix.current = tool !== 'lasso' ? { mode: 'marquee', start: p, cur: p, shift: e.shiftKey, alt: e.altKey, round: tool === 'ellsel' } : { mode: 'lasso', pts: [p] }; drawOverlay(); return;
    }
    if (tool === 'transform') {
      const tg = targetOf(t); const h = tg ? hitXf(p, tg.xf, t.view.zoom) : null;
      if (h && tg) { const ss = beginXf(t); if (ss) { ix.current = { mode: 'xf', s: ss, h, from: p }; schedule(); } return; }
      // a click on something drawn on another layer takes that layer
      const other = [...t.layers].reverse().find((q) => { if (!q.visible || q.id === t.active) return false; const x = Math.floor(p.x - q.x), y = Math.floor(p.y - q.y); return x >= 0 && y >= 0 && x < q.canvas.width && y < q.canvas.height && g2(q.canvas).getImageData(x, y, 1, 1).data[3]! > 8; });
      if (other) { if (t.sel) setSelection(t, null); t.active = other.id; emit(); } else if (!tg) R.current.notify('Nothing is drawn on this layer yet.');
      schedule(); return;
    }
    if (tool === 'move') { ix.current = { mode: 'layer', layerId: l.id, start: p, ox: l.x, oy: l.y, dx: 0, dy: 0 }; return; }
    if (tool === 'crop') {
      const cr = R.current.crop ?? { x0: 0, y0: 0, x1: t.w, y1: t.h }; const kind = hitCrop(p, cr);
      if (kind === 'new') { const q = clampP(p, t); R.current.setCrop({ x0: q.x, y0: q.y, x1: q.x, y1: q.y }); ix.current = { mode: 'crop', kind: 'se', start: q, orig: { x0: q.x, y0: q.y, x1: q.x, y1: q.y } }; }
      else ix.current = { mode: 'crop', kind, start: p, orig: cr };
    }
  };
  const move = (e: React.PointerEvent) => {
    const { tab: t, opts: o } = R.current; const p = toDoc(e); const s = ix.current;
    if (s?.mode !== 'resize') hover.current = p; const inside = p.x >= 0 && p.y >= 0 && p.x < t.w && p.y < t.h;
    setPos(p.x, p.y, inside, s?.mode === 'shape' ? '' : '');
    if (!s) { const cr = R.current.crop; if (o.tool === 'crop' && cr && ov.current) ov.current.style.cursor = cursorFor(hitCrop(p, cr)); if (o.tool === 'transform' && ov.current) { const tg = targetOf(t); const h = tg ? hitXf(p, tg.xf, t.view.zoom) : null; ov.current.style.cursor = h === 'rot' ? 'grab' : h === 'move' ? 'move' : h ? cursorFor(turned(h, tg!.xf)) : 'default'; } drawOverlay(); return; }
    if (s.mode === 'xf') { s.s.now = dragXf(s.s.start, s.h, s.from, p, { shift: e.shiftKey, alt: e.altKey, text: s.s.target.kind === 'text', keep: o.ratio }); const z = sizeOf(s.s.now); setPos(p.x, p.y, inside, `${Math.round(z.w)} × ${Math.round(z.h)}`); schedule(); return; }
    if (s.mode === 'pan') { t.view = { ...t.view, px: s.px + e.clientX - s.sx, py: s.py + e.clientY - s.sy, fitted: false }; schedule(); viewChanged(); return; }
    if (s.mode === 'resize') { if (s.smart) R.current.setOpts({ sSize: Math.max(2, Math.min(600, Math.round(s.start + ((e.clientX - s.sx) * 0.8) / t.view.zoom))) }); else if (s.sel) R.current.setOpts({ qSize: Math.max(2, Math.min(1500, Math.round(s.start + ((e.clientX - s.sx) * 0.8) / t.view.zoom))) }); else R.current.setSize(s.erase, Math.max(1, Math.min(300, Math.round(s.start + (e.clientX - s.sx) * 0.4)))); drawOverlay(); return; }
    if (s.mode === 'mbrush') { const z = o.tool === 'smart' ? o.sSize : o.qSize; for (const ev of (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? []) mdab(s, toDoc(ev), z); mdab(s, p, z); schedule(); drawOverlay(); return; }
    if (s.mode === 'pick') { const c = sample(p); if (c) R.current.setColor(c); return; }
    if (s.mode === 'stroke') {
      const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? []; const list = evs.length ? evs : [e.nativeEvent as PointerEvent];
      for (const ev of list) s.stroke.to(toDoc(ev), s.stroke.widthFor(ev.pressure, s.pen));
      schedule(); drawOverlay(); return;
    }
    if (s.mode === 'shape') { s.cur = p; s.shift = e.shiftKey; s.alt = e.altKey; const b = shapeBox(s.kind, { a: s.start, b: p, shift: s.shift, alt: s.alt, step: o.step }); setPos(p.x, p.y, inside, s.kind === 'line' ? lenAng(b.a, b.b) : `${Math.round(Math.abs(b.b.x - b.a.x))} × ${Math.round(Math.abs(b.b.y - b.a.y))}`); schedule(); return; }
    if (s.mode === 'marquee') { s.cur = p; s.shift = e.shiftKey; s.alt = e.altKey; const b = marquee(s, o); setPos(p.x, p.y, inside, `${Math.round(b.x1 - b.x0)} × ${Math.round(b.y1 - b.y0)}`); drawOverlay(); return; }
    if (s.mode === 'lasso') { const q = s.pts[s.pts.length - 1]!; if (Math.hypot(p.x - q.x, p.y - q.y) * t.view.zoom > 2) s.pts.push(p); drawOverlay(); return; }
    if (s.mode === 'float') { s.dx = Math.round(p.x - s.start.x); s.dy = Math.round(p.y - s.start.y); schedule(); drawOverlay(); return; }
    if (s.mode === 'layer') {
      let dx = Math.round(p.x - s.start.x), dy = Math.round(p.y - s.start.y); if (e.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
      s.dx = dx; s.dy = dy; const l = t.layers.find((x) => x.id === s.layerId); if (l) { l.x = s.ox + dx; l.y = s.oy + dy; } setPos(p.x, p.y, inside, `${dx >= 0 ? '+' : ''}${dx}, ${dy >= 0 ? '+' : ''}${dy}`); schedule(); return;
    }
    if (s.mode === 'crop') {
      const q = clampP(p, t); const dx = q.x - s.start.x, dy = q.y - s.start.y; const c = { ...s.orig };
      if (s.kind === 'move') { const w = c.x1 - c.x0, h = c.y1 - c.y0; c.x0 = Math.max(0, Math.min(t.w - w, c.x0 + dx)); c.y0 = Math.max(0, Math.min(t.h - h, c.y0 + dy)); c.x1 = c.x0 + w; c.y1 = c.y0 + h; }
      else { if (s.kind.includes('w')) c.x0 = q.x; if (s.kind.includes('e')) c.x1 = q.x; if (s.kind.includes('n')) c.y0 = q.y; if (s.kind.includes('s')) c.y1 = q.y; }
      const n = { x0: Math.min(c.x0, c.x1), y0: Math.min(c.y0, c.y1), x1: Math.max(c.x0, c.x1), y1: Math.max(c.y0, c.y1) };
      R.current.setCrop({ x0: Math.round(n.x0), y0: Math.round(n.y0), x1: Math.round(n.x1), y1: Math.round(n.y1) }); return;
    }
  };
  const up = (e: React.PointerEvent) => {
    const { tab: t, opts: o } = R.current; const s = ix.current; ix.current = null; if (!s) return;
    if (s.mode === 'resize') { drawOverlay(); return; }
    if (s.mode === 'mbrush') {
      s.grow?.finish(); setSelection(t, selOfMask(s.m, t.w, t.h), s.grow ? 'Quick selection' : 'Selection brush');
      if (o.autoSnap && s.pts.length) snapAsk({ prev: s.prev, mode: s.off ? 'sub' : 'add', pts: spread(s.pts, 12) });
      schedule(); drawOverlay(); return;
    }
    if (s.mode === 'xf') { if (e.type === 'pointercancel') cancelXf(t, s.s); else finishXf(t, s.s, s.h === 'rot' ? 'Rotate' : s.h === 'move' ? 'Move' : 'Resize'); schedule(); return; }
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (s.mode === 'stroke') {
      const sk = s.stroke; if (!sk.empty) {
        const l = activeLayer(t); const x0 = Math.max(0, Math.floor(sk.x0)), y0 = Math.max(0, Math.floor(sk.y0)), x1 = Math.min(t.w, Math.ceil(sk.x1)), y1 = Math.min(t.h, Math.ceil(sk.y1));
        if (x1 > x0 && y1 > y0) {
          const before = snapOf(l); const c = layerCtx(l, { x0, y0, x1, y1 });
          drawThroughSel(c, t.sel, { x0, y0, x1, y1 }, (g) => g.drawImage(sk.buf, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0), { alpha: (s.erase ? o.eOpacity : o.opacity) / 100, op: s.erase ? 'destination-out' : 'source-over' });
          commitPixels(t, l.id, s.erase ? 'Erase' : 'Brush stroke', before);
        }
      }
      schedule(); return;
    }
    if (s.mode === 'shape') {
      const box = shapeBox(s.kind, { a: s.start, b: s.cur, shift: s.shift, alt: s.alt, step: o.step });
      if (Math.hypot(box.b.x - box.a.x, box.b.y - box.a.y) < 1) { schedule(); return; }
      const l = activeLayer(t); const bb = shapeBounds(box, o.shapeW); const r = { x0: Math.max(0, bb.x0), y0: Math.max(0, bb.y0), x1: Math.min(t.w, bb.x1), y1: Math.min(t.h, bb.y1) };
      if (r.x1 > r.x0 && r.y1 > r.y0) {
        const before = snapOf(l); const c = layerCtx(l, r);
        drawThroughSel(c, t.sel, r, (g) => drawShape(g, s.kind, box, { color: o.color, width: o.shapeW, fill: o.fill, stroke: o.stroke, alpha: o.opacity / 100 }));
        commitPixels(t, l.id, `Draw ${s.kind === 'rect' ? 'rectangle' : s.kind}`, before);
      }
      schedule(); return;
    }
    if (s.mode === 'marquee') {
      const b = marquee(s, o);
      if (b.x1 - b.x0 < 2 || b.y1 - b.y0 < 2) { if (t.sel && o.selMode === 'new') setSelection(t, null); } else {
        const q = { x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(t.w, b.x1), y1: Math.min(t.h, b.y1) }, prev = t.sel;
        const shape = s.round ? ellipseRing(b.x0, b.y0, b.x1, b.y1).map((v) => clampP(v, t)) : q.x1 > q.x0 && q.y1 > q.y0 ? rectPoly(q.x0, q.y0, q.x1, q.y1) : rectPoly(b.x0, b.y0, b.x1, b.y1);
        setSelection(t, combine(t.w, t.h, t.sel, [shape], o.selMode));
        if (o.autoSnap) snapAsk({ prev, mode: o.selMode, box: { x: q.x0, y: q.y0, w: q.x1 - q.x0, h: q.y1 - q.y0 }, pts: s.round ? insidePoints([shape], t.w, t.h, 3) : undefined });
      }
      schedule(); drawOverlay(); return;
    }
    if (s.mode === 'lasso') {
      const pts = s.pts.map((p) => clampP(p, t));
      const bb = polyBounds(pts);
      if (pts.length < 3 || bb.x1 - bb.x0 < 2 || bb.y1 - bb.y0 < 2) { if (t.sel && o.selMode === 'new') setSelection(t, null); } else {
        const prev = t.sel; setSelection(t, combine(t.w, t.h, t.sel, [pts], o.selMode));
        if (o.autoSnap) snapAsk({ prev, mode: o.selMode, box: { x: bb.x0, y: bb.y0, w: bb.x1 - bb.x0, h: bb.y1 - bb.y0 }, pts: insidePoints([pts], t.w, t.h, 3) });
      }
      schedule(); drawOverlay(); return;
    }
    if (s.mode === 'float') { dropFloat(t, s.f, s.dx, s.dy); schedule(); return; }
    if (s.mode === 'layer') { const l = t.layers.find((x) => x.id === s.layerId); if (l) { l.x = s.ox; l.y = s.oy; moveLayerBy(t, s.layerId, s.dx, s.dy); } schedule(); return; }
  };
  const wheel = (e: React.WheelEvent) => {
    const t = R.current.tab; const r = ov.current!.getBoundingClientRect();
    zoomTo(t, t.view.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX - r.left, e.clientY - r.top);
  };
  useEffect(() => { const el = ov.current!; const stop = (e: WheelEvent) => e.preventDefault(); el.addEventListener('wheel', stop, { passive: false }); return () => el.removeEventListener('wheel', stop); }, []);
  const ctxMenu = (e: React.MouseEvent) => {
    e.preventDefault(); const { tab: t, opts: o } = R.current; const p = toDoc(e);
    R.current.onMenu(t.sel && inSel(p, t.sel) && isSel(o.tool) ? 'selection' : 'canvas', e.clientX, e.clientY);
  };
  const cursor = space.current ? 'grab' : o2cursor(opts.tool);
  return (
    <div className="skView" ref={wrap}>
      <canvas ref={cv} className="skDoc" />
      {text && <textarea ref={taRef} className="skText" spellCheck={false} aria-label="Text" placeholder="Type…" defaultValue={text.id ? tab.layers.find((q) => q.id === text.id)?.text?.text ?? '' : ''}
        style={{ left: tab.view.px + text.x * tab.view.zoom - 1, top: tab.view.py + text.y * tab.view.zoom - 1, width: Math.max(60, text.w * tab.view.zoom), height: Math.max(24, text.h * tab.view.zoom), font: fontCss({ ...opts, size: opts.fontSize * tab.view.zoom }), color: opts.color, lineHeight: 1.25 }}
        onChange={(e) => { if (e.target.scrollHeight > e.target.clientHeight) e.target.style.height = e.target.scrollHeight + 'px'; }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') cancelText(); else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitText(); } }}
        onBlur={() => { commitText(); }} />}
      <canvas ref={ov} className="skOv" style={{ cursor }} onMouseDown={(e) => { if (opts.tool === 'text') e.preventDefault(); }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { hover.current = null; setPos(pos.x, pos.y, false); drawOverlay(); }} onWheel={wheel} onContextMenu={ctxMenu} />
    </div>
  );
}
/** A finished selection, for Auto-snap: the workspace asks SAM3 (if it is installed) and replaces the rough selection. */
const snapAsk = (a: SnapAsk) => window.dispatchEvent(new CustomEvent('driftboard-snap', { detail: a }));
/** A dab of the selection brush, in the mask and in the veil that shows it. */
function mdab(s: { m: Mask; at: Pt; off: boolean; veil: HTMLCanvasElement; grow?: SmartGrow; last?: Pt; pts: Pt[] }, p: Pt, size: number) {
  if (Math.hypot(p.x - s.pts[s.pts.length - 1]!.x, p.y - s.pts[s.pts.length - 1]!.y) > 4) s.pts.push(p);
  if (s.grow) {   // smart brush: grow from the colours under the brush, a dab every third of a brush
    const k = s.m.k; if (s.last && Math.hypot(p.x - s.last.x, p.y - s.last.y) < Math.max(2, size / 4)) return;
    const from = s.last ?? p, n = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / Math.max(2, size / 4)));
    for (let i = 1; i <= n; i++) { const q = { x: from.x + ((p.x - from.x) * i) / n, y: from.y + ((p.y - from.y) * i) / n }; s.grow.dab(q.x * k, q.y * k, (size * k) / 2); }
    s.last = p; s.at = p; s.grow.flush();
    const v = g2(s.veil); v.globalCompositeOperation = 'copy'; v.drawImage(s.m.c, 0, 0); v.globalCompositeOperation = 'source-in'; v.fillStyle = '#FF6B4A'; v.fillRect(0, 0, s.veil.width, s.veil.height); return;
  }
  const k = s.m.k, g = g2(s.m.c); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = s.off ? 'destination-out' : 'source-over'; g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, size * k); g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(s.at.x * k, s.at.y * k); g.lineTo(p.x * k + 0.01, p.y * k); g.stroke(); s.at = p;
  const v = g2(s.veil); v.globalCompositeOperation = 'copy'; v.drawImage(s.m.c, 0, 0); v.globalCompositeOperation = 'source-in'; v.fillStyle = '#FF6B4A'; v.fillRect(0, 0, s.veil.width, s.veil.height);
}
/** Which part of the resize frame a point is on. */
function hitXf(p: Pt, x: Xf, zoom: number): HandleId | null {
  const near = (q: Pt, r: number) => Math.hypot(p.x - q.x, p.y - q.y) <= r / zoom;
  if (near(rotHandle(x, 26 / zoom), 11)) return 'rot';
  for (const h of ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'] as const) if (near(handleAt(x, h), 10)) return h;
  return inPoly(p, corners(x)) ? 'move' : null;
}
/** The compass name a handle points to once the frame is turned (for the cursor). */
function turned(h: HandleId, x: Xf): string { const list = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']; const i = list.indexOf(h); return i < 0 ? h : list[(((i + Math.round((x.rot * 180) / Math.PI / 45)) % 8) + 8) % 8]!; }
const o2cursor = (t: Tool) => (t === 'brush' || t === 'eraser' || t === 'selbrush' || t === 'smart' ? 'none' : t === 'text' ? 'text' : t === 'move' ? 'move' : t === 'picker' ? 'copy' : 'crosshair');
const cursorFor = (h: string) => (h === 'move' ? 'move' : h === 'new' ? 'crosshair' : h === 'n' || h === 's' ? 'ns-resize' : h === 'e' || h === 'w' ? 'ew-resize' : h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize');
const lenAng = (a: Pt, b: Pt) => { const { len, ang } = lengthAngle(a, b); return `${Math.round(len)} px at ${Math.round(ang)}°`; };
function marquee(s: { start: Pt; cur: Pt; shift: boolean; alt: boolean }, o: Opts) {
  let dx = s.cur.x - s.start.x, dy = s.cur.y - s.start.y;
  if (s.shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
  const a = s.alt ? { x: s.start.x - dx, y: s.start.y - dy } : s.start; const b = { x: s.start.x + dx, y: s.start.y + dy };
  void o; return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}
export function applyCrop(t: STab, c: Crop) {
  const w = Math.round(c.x1 - c.x0), h = Math.round(c.y1 - c.y0); if (w < 1 || h < 1) return false;
  setCanvasGeometry(t, w, h, -Math.round(c.x0), -Math.round(c.y0), 'Crop canvas'); return true;
}
