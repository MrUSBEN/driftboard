import { docOf, docOfRecord, imageOf, openEdit, restoreOpen, saveAndClose, takePending, worthSaving, type EditReq } from './docs.ts';
import { AiPanel } from './AiPanel.tsx';
import { aiRunning, catchUp, layerOf, plainLayer } from './ai.ts';
import { featherOf, invertSel, maskOf, reshapeSel, selBounds, withFeather, type Reshape } from './selection.ts';
import { narrowToSubject, removeLayerBg, selectSubject, snapSelection, snapToObject, subjectToLayer, type SnapAsk } from './bg.ts';
import { ModelNeedDialog, TOOL_MODELS, useToolModels, type ToolModel } from '../ModelNeed.tsx';
import { quickSelect, pictureAt } from './smart.ts';
import { barXf, scaleCommit, scaleLive, setXf, sizeOf, targetOf } from './transform.ts';
import './sketch.css';
/* Sketch tab: the workspace. Header with sketch tabs (New, Add), tools and library button on the left, canvas in the middle,
   layers on the right, a thin context bar at the bottom. Open sketches live in memory (model.ts) until saved to the sketch library. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, assetUrl, C } from '../shared.tsx';
import { useContext } from 'react';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { Button, IconButton, Seg, Spinner, Toggle } from '../ui/ui.tsx';
import { AddSource, usePick } from '../AddSource.tsx';
import { ContextMenu, type MenuItem } from '../CanvasMenu.tsx';
import { askText, askUser } from '../Ask.tsx';
import { registerUndo, undoChanged } from '../undoRouter.ts';
import { SketchCanvas, applyCrop, fitView, usePointer, useViewRev, zoomTo, type Crop } from './SketchCanvas.tsx';
import { SketchLayers } from './SketchLayers.tsx';
import { SketchLibrary } from './SketchLibrary.tsx';
import { CanvasSizeDialog, ColorPopover, NewSketchDialog, pickScreenColor } from './SketchDialogs.tsx';
import { DEFAULT_OPTS, PALETTE, TOOL_INFO, isSel, isShape, loadOpts, saveOpts, type Opts, type Tool } from './opts.ts';
import { activeLayer, activeTab, addLayer, addPictureLayer, closeTab, emit, store, deleteSelectionPixels, duplicateLayer, flatten, g2, layerToCutout, loadImage, mergeDown, mkCanvas, moveLayer, moveLayerBy, canvasB64, newTab, setFeather, setSelAA, setDefaultFeather, polyBounds, rectPoly, redoTab, removeLayer, renameTab, requestDraw, resetAll, selectTab, selectionToCutout, selectionToLayer, setLayerProp, setSelection, undoTab, uniqueName, useSketches, fitToDoc, type SLayer, type STab, type TextData } from './model.ts';
import { FONTS, applyTextLayer } from './fill.ts';
import { cutoutCanvas, loadLib, openSketch, renameEntry, saveCutout, patchEntries, saveTab, sketchFlat, lib, uniqueEntryName, type LibEntry } from './library.ts';

(globalThis as unknown as { __sketchFx?: unknown }).__sketchFx = { addLayer, undoTab, docOf, selectionToLayer, setSelection, flatten, removeLayerBg, selectSubject, subjectToLayer, narrowToSubject, snapSelection, snapToObject, reshapeSel, setFeather, featherOf, quickSelect, pictureAt, maskOf, scaleLive, scaleCommit, targetOf, activeTab };   // test hook, like __sketch

const TOOLS: { group: string; items: Tool[] }[] = [
  { group: 'Select', items: ['select', 'ellsel', 'lasso', 'selbrush', 'smart', 'move', 'transform'] },
  { group: 'Draw', items: ['brush', 'eraser', 'fill', 'picker'] },
  { group: 'Shapes', items: ['line', 'rect', 'ellipse', 'triangle', 'text'] },
  { group: 'Canvas', items: ['crop'] },
];
const TOOL_ICON: Record<Tool, IconName> = { select: 'marquee', ellsel: 'ellsel', lasso: 'lasso', selbrush: 'selbrush', smart: 'quicksel', move: 'move', transform: 'resize', brush: 'brush', eraser: 'eraser', picker: 'picker', fill: 'fill', text: 'text', crop: 'crop', line: 'line', rect: 'rect', ellipse: 'ellipse', triangle: 'triangle' };

export function SketchWorkspace({ projectDir, selectedAssets, notify, onLeave, full, setFull }: { projectDir: string; selectedAssets: string[]; notify: (m: string) => void; onLeave: () => void; full: boolean; setFull: (on: boolean) => void }) {
  const S = useSketches(); const { assets, story } = useContext(C);
  const tab = activeTab();
  const [side, setSideS] = useState<'layers' | 'ai'>(() => { try { return localStorage.getItem('driftboard.edit.side') === 'ai' ? 'ai' : 'layers'; } catch { return 'layers'; } });
  const setSide = (v: 'layers' | 'ai') => { setSideS(v); try { localStorage.setItem('driftboard.edit.side', v); } catch { /* ignore */ } };
  const [fresh, setFresh] = useState<string | null>(null);   // "New edit" was pressed while this AI layer is the active one
  const aiLayer = tab && fresh !== tab.active ? layerOf(tab) : null;
  useEffect(() => { if (tab) void catchUp(tab); }, [tab]);
  const [opts, setOptsS] = useState<Opts>(loadOpts);
  const toolRef = useRef<Tool>(opts.tool); toolRef.current = opts.tool;
  /* with the Text tool, changing font / size / colour / opacity restyles the selected text layer (it stays editable) */
  const retext = (p: Partial<Opts> & { color?: string }) => {
    const t = activeTab(); if (!t || toolRef.current !== 'text' || p.tool) return; const l = activeLayer(t); if (!l.text) return;
    const patch: Partial<TextData> = {}; if (p.font !== undefined) patch.font = p.font; if (p.fontSize !== undefined) patch.size = p.fontSize; if (p.bold !== undefined) patch.bold = p.bold; if (p.italic !== undefined) patch.italic = p.italic; if (p.color !== undefined) patch.color = p.color;
    const alpha = p.opacity !== undefined ? p.opacity / 100 : undefined; if (!Object.keys(patch).length && alpha === undefined) return;
    applyTextLayer(t, l, patch, alpha, 'Text style'); requestDraw();
  };
  const setOpts = useCallback((p: Partial<Opts>) => { setOptsS((o) => { const n = { ...o, ...p }; saveOpts(n); return n; }); retext(p); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const setColor = useCallback((hex: string) => { setOptsS((o) => { const n = { ...o, color: hex, recent: [hex, ...o.recent.filter((c) => c !== hex)].slice(0, 10) }; saveOpts(n); return n; }); retext({ color: hex }); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [crop, setCrop] = useState<Crop | null>(null);
  const [libOpen, setLibOpen] = useState(false);
  const [newDlg, setNewDlg] = useState(false); const [sizeDlg, setSizeDlg] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [pop, setPop] = useState<{ x: number; y: number } | null>(null);
  const [colorAnchor, setColorAnchor] = useState<HTMLElement | null>(null);
  const picking = usePick();
  const root = useRef<HTMLElement>(null);

  /* undo / redo for this area (Ctrl+Z under the pointer, and the top-bar button) */
  useEffect(() => registerUndo('sketch', {
    undo: () => { const t = activeTab(); if (t) { undoTab(t); if (t.view.fitted) fitView(t); } requestDraw(); }, redo: () => { const t = activeTab(); if (t) { redoTab(t); if (t.view.fitted) fitView(t); } requestDraw(); },
    info: () => { const t = activeTab(); return { canUndo: !!t?.undo.length, canRedo: !!t?.redo.length, undo: t?.undo[t.undo.length - 1]?.label, redo: t?.redo[t.redo.length - 1]?.label }; },
  }), []);
  useEffect(() => { undoChanged(); }, [S.rev]);

  /* the crop frame follows the tool */
  useEffect(() => { if (opts.tool === 'crop' && tab) setCrop({ x0: 0, y0: 0, x1: tab.w, y1: tab.h }); else setCrop(null); }, [opts.tool, tab?.key, tab?.w, tab?.h]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- pictures in ---------- */
  const nameOfAsset = (id: string) => { const a = assets.get(id); return story.meta[id]?.name || a?.original_name?.replace(/[.][^.]+$/, '') || 'Picture'; };
  /** Pictures as layers of the open document; with none open they make one. */
  const addPictures = useCallback(async (ids: string[]) => {
    try { for (const id of ids) { const t = activeTab(); if (!t) await docOf(id, uniqueName(nameOfAsset(id))); else addPictureLayer(t, await imageOf(id), nameOfAsset(id)); } requestDraw(); } catch (e) { notify((e as Error).message); }
  }, [assets, story.meta]);   // eslint-disable-line react-hooks/exhaustive-deps
  /** A picture to edit: its open or earlier document, or a new one. */
  const openPicture = async (r: EditReq) => {
    const id = r.ids[0]!, L = lib().items.filter((e) => e.kind === 'sketch' && !e.trashed);
    const give = (t: STab | null | undefined) => { if (t && r.use) { t.use = r.use; emit(); } return t; };
    if (r.ids.length > 1) { const t = await docOf(id, uniqueName(nameOfAsset(id))); for (const x of r.ids.slice(1)) addPictureLayer(t, await imageOf(x), nameOfAsset(x)); requestDraw(); return; }
    const show = async (e: LibEntry) => { const have = store().tabs.find((t) => t.savedId === e.id); if (have) { selectTab(have.key); return have; } return openSketch(e); };
    const sent = L.find((e) => e.sent === id); if (sent) return void give(await show(sent));
    const old = store().tabs.find((t) => t.origin === id && !t.savedId); if (old) { selectTab(old.key); return void give(old); }
    const was = L.filter((e) => e.origin === id).sort((a, b) => b.updated - a.updated)[0];
    if (was) { const a = await askUser({ title: 'Continue the edit?', message: `There is an edit of this picture already (“${was.name}”).`, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'new', label: 'Start a new one' }, { id: 'go', label: 'Continue it', kind: 'primary' }] }); if (a === 'go') return void give(await show(was)); if (a !== 'new') return; }
    else { const t = await docOfRecord(id, uniqueName(nameOfAsset(id))); if (t) { setSide('ai'); return void give(t); } }
    give(await docOf(id, uniqueName(nameOfAsset(id))));
  };
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let live = true;
    const go = async () => { setOpening(true); try { await restoreOpen(); for (const r of takePending()) { try { await openPicture(r); } catch (e) { notify((e as Error).message); } } } finally { if (live) setOpening(false); emit(); } };
    void go(); const f = () => void go(); window.addEventListener('driftboard-edit-open', f); return () => { live = false; window.removeEventListener('driftboard-edit-open', f); };
  }, [projectDir, assets, story.meta]);   // eslint-disable-line react-hooks/exhaustive-deps
  /** Files and Library pictures dropped here: layers of the open document, or a new one. */
  const drop = async (e: React.DragEvent) => {
    const id = e.dataTransfer.getData('application/x-driftboard-asset'), files = [...e.dataTransfer.files];
    if (!id && !files.length) return; e.preventDefault();
    if (id) { if (assets.get(id)?.kind === 'image') await addPictures([id]); return; }
    try { const ids = await api.importPaths(files.map((f) => api.pathFor(f))); if (ids.length) await addPictures(ids); else notify('No picture among these files.'); } catch (x) { notify((x as Error).message); }
  };

  /* ---------- tabs ---------- */
  const save = async (t: STab) => { try { const e = await saveTab(t); notify(`Saved “${e.name}” in the edit library`); } catch (err) { notify(`Could not save: ${(err as Error).message}`); } };
  const close = async (t: STab) => { if (worthSaving(t)) { try { await saveAndClose(t); } catch (e) { const r = await askUser({ title: `Close “${t.name}”?`, message: `It could not be saved: ${(e as Error).message}`, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'go', label: 'Close anyway', kind: 'danger' }] }); if (r === 'go') closeTab(t.key); } } else closeTab(t.key); };
  const rename = async (t: STab) => { const n = await askText('Rename sketch', 'Name', { value: t.name, ok: 'Rename' }); if (n?.trim()) { renameTab(t, n); if (t.savedId) void renameEntry(t.savedId, n); } };
  const duplicate = (t: STab) => { const c = flatten(t, false); newTab({ name: uniqueName(`${t.name} copy`), w: t.w, h: t.h, paper: t.paper, canvas: undefined }); const n = activeTab()!; n.origin = t.origin; n.layers[0]!.canvas = c; n.layers[0]!.name = 'Copy'; requestDraw(); };
  const sendToCanvas = async (t: STab) => {
    try {
      const e = await saveTab(t);   // kept in the sketch library too, so it can be changed later
      let replace: string | undefined;
      if (e.sent && assets.get(e.sent) && !story.meta[e.sent]?.trashed) {
        const r = await askUser({ title: 'Send again?', message: `“${t.name}” was sent to the canvas before. Replace that picture, or send a new one beside it? A replaced picture goes to the Trash.`, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'new', label: 'Send a new copy' }, { id: 'replace', label: 'Replace it', kind: 'primary' }] });
        if (r !== 'new' && r !== 'replace') return; if (r === 'replace') replace = e.sent;
      }
      const r = await api.sketchToCanvas(await canvasB64(flatten(t)), t.name, replace, t.origin); if (!r.ok) return notify(r.error);
      await patchEntries([e.id], { sent: r.assetId });
      notify(replace ? `“${t.name}” was replaced on the canvas` : `“${t.name}” is on the canvas and in the Library`);
    } catch (e) { notify((e as Error).message); }
  };
  /** For the place the picture was opened from (an input): the flattened picture takes its place there. */
  const useInPlace = async (t: STab) => {
    if (!t.use) return;
    try { if (worthSaving(t)) await saveTab(t); const r = await api.editAsset(await canvasB64(flatten(t)), t.name, t.origin); if (!r.ok) return notify(r.error); const u = t.use; delete t.use; u.done(r.assetId); notify('The picture is in its place'); if (u.from && u.from !== 'sketch') window.dispatchEvent(new CustomEvent('driftboard-open-panel', { detail: u.from })); else emit(); } catch (e) { notify((e as Error).message); }
  };
  const tabMenu = (t: STab, x: number, y: number) => setMenu({ x, y, items: [
    { label: 'Save now', icon: 'export', hint: 'Ctrl+S', sub: 'It also saves by itself', onClick: () => void save(t) },
    { label: 'Rename…', icon: 'pencil', onClick: () => void rename(t) },
    { label: 'Duplicate', icon: 'copy', onClick: () => duplicate(t) },
    { label: 'Send to the canvas', icon: 'views', sub: 'Also lands in the project Library', onClick: () => void sendToCanvas(t) },
    { sep: true }, { label: 'Close', icon: 'x', onClick: () => void close(t) },
  ] });

  /* ---------- selection, layers, cut-outs ---------- */
  const cutToLayer = (cut: boolean) => { const t = activeTab(); if (!t?.sel) return; if (!selectionToLayer(t, cut)) notify('Nothing to take: the selection is empty on this layer.'); else { requestDraw(); notify(cut ? 'Cut to a new layer' : 'Copied to a new layer'); } };
  const saveCutoutOf = async (c: HTMLCanvasElement | null, base: string) => {
    if (!c) { notify('Nothing to save: that part is empty.'); return; }
    const n = await askText('Save as cutout', 'Name', { value: uniqueEntryName('cutout', base), ok: 'Save' }); if (!n?.trim()) return;
    await saveCutout(c, n.trim()); notify(`Saved the cutout “${n.trim()}” to the sketch library`);
  };
  const selectionMenu = (x: number, y: number) => { const t = activeTab(); if (!t) return; setMenu({ x, y, items: [
    { header: 'Selection' },
    { label: 'Cut to a new layer', icon: 'cutout', hint: 'Ctrl+X', recommended: true, sub: 'What you see there, from every visible layer up to the active one', onClick: () => cutToLayer(true) },
    { label: 'Copy to a new layer', icon: 'copy', hint: 'Ctrl+J', sub: 'The same, and the layers stay as they are', onClick: () => cutToLayer(false) },
    { label: 'Save as cutout…', icon: 'export', sub: 'Into the sketch library, reusable in any sketch', onClick: () => void saveCutoutOf(selectionToCutout(t), 'Cutout') },
    { label: 'Remove background to a new layer', icon: 'cutout', badge: 'BiRefNet', sub: 'The subject inside the selection (from everything you see there), soft edges kept; the layers stay', onClick: bgCut },
    { label: 'Snap to object', icon: 'objsnap', badge: 'SAM3', sub: 'The rough selection becomes the exact object inside it', onClick: snapNow },
    { label: 'Narrow to the subject', icon: 'quicksel', badge: 'BiRefNet', sub: 'The selection shrinks to the main thing inside it', onClick: narrow },
    ...modifyItems(),
    { label: 'AI edit…', icon: 'wand', sub: 'Say what should change; only the selected part does, as its own layer', onClick: () => aiEdit() },
    { label: 'Delete the pixels', icon: 'trash', hint: 'Del', onClick: () => { deleteSelectionPixels(t); requestDraw(); } },
    { sep: true }, { label: 'Deselect', icon: 'x', hint: 'Ctrl+D', onClick: () => setSelection(t, null) },
  ] }); };
  const [bgBusy, setBgBusy] = useState('');
  const bgRun = async (label: string, f: () => Promise<void>, done: string) => {
    if (bgBusy) return; setBgBusy(label);
    try { await f(); notify(done); } catch (e) { notify(`Background removal failed: ${(e as Error).message}`); } finally { setBgBusy(''); }
  };
  const models = useToolModels(); const [need, setNeed] = useState<ToolModel | null>(null);
  /** Run an AI tool only when its model is there; otherwise say where to get it. */
  const withModel = (k: ToolModel, f: () => void) => { if (models[k].ok === false) setNeed(k); else f(); };
  useEffect(() => {   // Auto-snap: a selection tool finished; when SAM3 is there, the rough selection becomes the object it points at
    const f = (e: Event) => { const t = activeTab(); if (!t || models.sam3.ok !== true) return; const d = (e as CustomEvent<SnapAsk>).detail;
      void bgRun('SAM3 · snapping to the object…', () => snapToObject(t, d), 'Snapped to the object (SAM3)'); };
    window.addEventListener('driftboard-snap', f); return () => window.removeEventListener('driftboard-snap', f);
  });
  useEffect(() => { setSelAA(opts.selAA); setDefaultFeather(opts.selFeather); requestDraw(); }, [opts.selAA, opts.selFeather]);
  const snapNow = () => { const t = activeTab(); if (t) withModel('sam3', () => void bgRun('SAM3 · snapping to the object…', () => snapSelection(t), 'Snapped to the object (SAM3)')); };
  const bgCut = () => { const t = activeTab(); if (t) withModel('birefnet', () => void bgRun('BiRefNet · removing the background…', () => subjectToLayer(t), 'Background removed: the subject is on a new layer')); };
  const narrow = () => { const t = activeTab(); if (t) withModel('birefnet', () => void bgRun('BiRefNet · finding the subject…', () => narrowToSubject(t), 'Selection narrowed to the subject')); };
  const subject = () => { const t = activeTab(); if (t) withModel('birefnet', () => void bgRun('BiRefNet · finding the subject…', () => selectSubject(t), 'Subject selected')); };
  /** Grow, shrink, border, smooth, feather: Krita-style changes to any selection, each one undo step. */
  const reshape = async (op: Reshape | 'feather') => {
    const t = activeTab(); if (!t?.sel) return;
    const words: Record<Reshape | 'feather', [string, string, number]> = { grow: ['Grow selection', 'Grow by (px)', 4], shrink: ['Shrink selection', 'Shrink by (px)', 4], border: ['Border selection', 'Border width (px)', 6], smooth: ['Smooth selection', 'Smooth away bumps up to (px)', 6], feather: ['Feather selection', 'Soft edge (px, 0 = none)', featherOf(t.sel) || 8] };
    const [title, label, def] = words[op]; const v = await askText(title, label, { value: String(def), ok: 'Apply' }); if (v === null || v === undefined) return; const n = Number(v); if (!Number.isFinite(n) || n < 0) return;
    if (op === 'feather') { setFeather(t, Math.min(500, n)); requestDraw(); return; }
    if (!n) return; const f = featherOf(t.sel), r = reshapeSel(t.sel, t.w, t.h, op, Math.min(2000, n));
    setSelection(t, r ? withFeather(r, f) : null, `${title.replace(' selection', '')} ${n} px`); requestDraw(); if (!r) notify('Nothing is left of the selection.');
  };
  const modifyItems = (): MenuItem[] => [
    { header: 'Modify the selection' },
    { label: 'Grow…', icon: 'plus', onClick: () => void reshape('grow') }, { label: 'Shrink…', icon: 'minus', onClick: () => void reshape('shrink') },
    { label: 'Border…', icon: 'ellsel', sub: 'A band around the edge', onClick: () => void reshape('border') }, { label: 'Smooth…', icon: 'quicksel', sub: 'Rounds corners and small bumps', onClick: () => void reshape('smooth') },
    { label: 'Feather…', icon: 'feather', sub: 'A soft edge for cuts, painting and fills', onClick: () => void reshape('feather') },
    { sep: true }, { label: 'Invert', icon: 'swap', onClick: () => { const t = activeTab(); if (t) { setSelection(t, invertSel(t.w, t.h, t.sel), 'Invert selection'); requestDraw(); } } },
  ];
  const modifyMenu = (x: number, y: number) => setMenu({ x, y, items: modifyItems() });
  const moreMenu = (x: number, y: number) => { const t = activeTab(); if (!t) return; setMenu({ x, y, items: [
    { label: 'Narrow to the subject', icon: 'quicksel', badge: 'BiRefNet', sub: 'The selection shrinks to the main thing inside it', onClick: narrow },
    { label: 'AI edit…', icon: 'wand', sub: 'Say what should change; only the selected part does, as its own layer', onClick: () => aiEdit() },
    { label: 'Save as cutout…', icon: 'export', sub: 'Into the edit library, reusable in any picture', onClick: () => void saveCutoutOf(selectionToCutout(t), 'Cutout') },
    { sep: true }, { label: 'Deselect', icon: 'x', hint: 'Ctrl+D', onClick: () => setSelection(t, null) },
  ] }); };
  const aiEdit = () => { const t = activeTab(); if (!t) return; setFresh(t.active); setSide('ai'); };
  const canvasMenu = (x: number, y: number) => { if (activeTab()) { setMenu(null); setPop({ x, y }); } };
  const layerMenu = (l: SLayer, x: number, y: number) => { const t = activeTab(); if (!t) return; const i = t.layers.indexOf(l); setMenu({ x, y, items: [
    { label: 'Rename', icon: 'pencil', hint: 'F2', onClick: () => void askText('Rename layer', 'Name', { value: l.name, ok: 'Rename' }).then((n) => { if (n?.trim()) setLayerProp(t, l.id, { name: n.trim() }, 'Rename layer'); }) },
    { label: l.visible ? 'Hide' : 'Show', icon: l.visible ? 'eyeoff' : 'eye', onClick: () => setLayerProp(t, l.id, { visible: !l.visible }, l.visible ? 'Hide layer' : 'Show layer') },
    ...(l.ai ? [{ label: 'Change the AI edit…', icon: 'wand' as const, onClick: () => { t.active = l.id; setFresh(null); setSide('ai'); emit(); } }, { label: 'Make it a plain layer', icon: 'image' as const, sub: 'It can be painted on and erased, but not changed as an AI edit any more', onClick: () => plainLayer(t, l) }] : []),
    { label: 'Duplicate', icon: 'copy', onClick: () => duplicateLayer(t, l.id) },
    { label: 'Merge down', icon: 'merge', disabled: i <= 0, onClick: () => mergeDown(t, l.id) },
    { header: 'Background' },
    { label: 'Remove background', icon: 'cutout', badge: 'BiRefNet', sub: 'Keeps the subject, the rest of this layer turns transparent', onClick: () => withModel('birefnet', () => void bgRun('BiRefNet · removing the background…', () => removeLayerBg(t, l.id), 'Background removed')) },
    { label: 'Select the subject', icon: 'marquee', badge: 'BiRefNet', sub: 'Of the whole visible picture', onClick: subject },
    { header: 'Library' }, { label: 'Save layer as cutout…', icon: 'export', sub: 'Trimmed to what is drawn, kept in the sketch library', onClick: () => void saveCutoutOf(layerToCutout(l), l.name) },
    { header: 'Order' }, { label: 'Move up', icon: 'up', disabled: i >= t.layers.length - 1, onClick: () => moveLayer(t, l.id, i + 1) }, { label: 'Move down', icon: 'chev', disabled: i <= 0, onClick: () => moveLayer(t, l.id, i - 1) },
    { sep: true }, { label: t.layers.length === 1 ? 'Clear layer' : 'Delete layer', icon: 'trash', danger: true, onClick: () => removeLayer(t, l.id) },
  ] }); };

  /* ---------- library ---------- */
  const openFromLib = async (e: LibEntry) => {
    const have = S.tabs.find((t) => t.savedId === e.id); if (have) { selectTab(have.key); setLibOpen(false); return; }
    const t = await openSketch(e); if (!t) notify('That sketch could not be opened.'); else setLibOpen(false);
  };
  const insertFromLib = async (e: LibEntry) => {
    const t = activeTab(); if (!t) { if (e.kind === 'sketch') return void openFromLib(e); notify('Open or create a sketch first.'); return; }
    const c = e.kind === 'cutout' ? await cutoutCanvas(e) : await sketchFlat(e); if (!c) { notify('That item could not be read.'); return; }
    const v = t.view; const r = root.current?.querySelector('.skView')?.getBoundingClientRect();
    const at = r ? { x: (r.width / 2 - v.px) / v.zoom, y: (r.height / 2 - v.py) / v.zoom } : undefined;
    addPictureLayer(t, c, e.name, at && at.x > 0 && at.y > 0 && at.x < t.w && at.y < t.h ? at : undefined); requestDraw(); notify(`“${e.name}” is on a new layer`);
  };

  /* ---------- keys ---------- */
  const keyRef = useRef({ opts, tab, crop }); keyRef.current = { opts, tab, crop };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null; if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      if (document.querySelector('.dscrim, .dmenu, .dpop')) return;
      const { opts: o, tab: t, crop: cr } = keyRef.current; const ctrl = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
      if (ctrl) {
        if (k === 's' && t) { e.preventDefault(); void save(t); }
        else if (k === 't' && t) { e.preventDefault(); setOpts({ tool: 'transform' }); }
        else if (k === 'j' && t?.sel) { e.preventDefault(); cutToLayer(false); }
        else if (k === 'x' && t?.sel) { e.preventDefault(); cutToLayer(true); }
        else if (k === 'd' && t) { e.preventDefault(); if (t.sel) setSelection(t, null); }
        else if (k === 'i' && t) { e.preventDefault(); setSelection(t, invertSel(t.w, t.h, t.sel)); }
        else if (k === 'a' && t) { e.preventDefault(); setSelection(t, rectPoly(0, 0, t.w, t.h)); }
        else if (k === '0' && t) { e.preventDefault(); fitView(t); }
        else if (k === '1' && t) { e.preventDefault(); zoomTo(t, 1); }
        return;
      }
      if (e.altKey) return;
      const tool = (Object.keys(TOOL_INFO) as Tool[]).find((x) => TOOL_INFO[x].key.toLowerCase() === k); if (tool) { e.preventDefault(); setOpts({ tool }); return; }
      if (!t) return;
      if (k === '[' || k === ']') {
        e.preventDefault(); const dir = k === ']' ? 1 : -1; const f = (v: number) => Math.max(1, Math.min(500, v + dir * (v < 10 ? 1 : v < 50 ? 5 : 10)));
        if (o.tool === 'eraser') setOpts({ eSize: f(o.eSize) }); else if (o.tool === 'selbrush') setOpts({ qSize: Math.max(2, Math.min(1500, Math.round(o.qSize * (dir > 0 ? 1.2 : 1 / 1.2)))) }); else if (o.tool === 'smart') setOpts({ sSize: Math.max(2, Math.min(600, Math.round(o.sSize * (dir > 0 ? 1.2 : 1 / 1.2)))) }); else if (isShape(o.tool)) setOpts({ shapeW: f(o.shapeW) }); else setOpts({ size: f(o.size) }); return;
      }
      if ((k === 'delete' || k === 'backspace') && t.sel) { e.preventDefault(); deleteSelectionPixels(t); requestDraw(); }
      else if (k === 'enter' && o.tool === 'crop' && cr) { e.preventDefault(); if (applyCrop(t, cr)) requestDraw(); }
      else if (k === 'escape') { if (o.tool === 'crop') setCrop({ x0: 0, y0: 0, x1: t.w, y1: t.h }); else if (t.sel) setSelection(t, null); }
      else if (o.tool === 'move' && k.startsWith('arrow')) { e.preventDefault(); const d = e.shiftKey ? 10 : 1; const l = activeLayer(t); const dx = k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, dy = k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0; { moveLayerBy(t, l.id, dx, dy); requestDraw(); } }
      else if (k === 'f2') { const l = activeLayer(t); void askText('Rename layer', 'Name', { value: l.name, ok: 'Rename' }).then((n) => { if (n?.trim()) setLayerProp(t, l.id, { name: n.trim() }, 'Rename layer'); }); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- render ---------- */
  return (
    <section ref={root} className={'skWS' + (full ? '' : ' side') + (picking ? ' hidden' : '')} data-area="sketch" data-undo="sketch" aria-label="Edit" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void drop(e)}>
      <header className="skHead">
        <div className="skTabs" role="tablist" aria-label="Open sketches">
          {S.tabs.map((t) => (
            <div key={t.key} role="tab" aria-selected={t.key === S.active} tabIndex={0} className={'skTab' + (t.key === S.active ? ' on' : '')} title={`${t.name} · ${t.w}×${t.h}. Double-click or right-click to rename and save.`}
              onClick={() => selectTab(t.key)} onDoubleClick={() => void rename(t)} onContextMenu={(e) => { e.preventDefault(); selectTab(t.key); tabMenu(t, e.clientX, e.clientY); }} onAuxClick={(e) => { if (e.button === 1) void close(t); }}
              onKeyDown={(e) => { if (e.key === 'F2') void rename(t); }}>
              {aiRunning(t) > 0 && <Spinner />}<span className="skTn">{t.name}</span>{t.dirty && worthSaving(t) && <i className="skDirty" title="Saving in a moment" />}
              <button type="button" className="skX" aria-label={`Close ${t.name}`} title="Close" onClick={(e) => { e.stopPropagation(); void close(t); }}><Icon name="x" size={11} /></button>
            </div>
          ))}
          <Button size="sm" kind="quiet" icon="plus" title="A new blank page" onClick={() => setNewDlg(true)}>New</Button>
          <AddSource kinds={['image']} selected={selectedAssets} onPick={(ids) => { for (const x of ids) openEdit([x]); }} what="Pick pictures to edit. Each opens in its own tab." label="Open a picture" className="btn quiet sm" title="Edit a picture: from the canvas, the Library or your computer. You can also drop pictures here."><Icon name="image" size="s" />Picture</AddSource>
          <AddSource kinds={['image']} selected={selectedAssets} onPick={(ids) => void addPictures(ids)} what="Add pictures as layers." label="Add" className="btn quiet sm" title="Add pictures as layers: from the canvas, the Library or your computer">
            <Icon name="layers" size="s" />Add layer
          </AddSource>
        </div>
        <span className="sp" />
        {tab && <>
          <Button size="sm" kind="quiet" icon="resize" title="Change the canvas size, any time" onClick={() => setSizeDlg(true)}>{tab.w} × {tab.h}</Button>
          {tab.use && <Button size="sm" kind="primary" icon="check" title="Put this picture where you opened it from" onClick={() => void useInPlace(tab)}>Use in place</Button>}
          <Button size="sm" kind={tab.use ? undefined : 'primary'} icon="views" title="Flatten, add to the project Library and place on the canvas" onClick={() => void sendToCanvas(tab)}>Send to canvas</Button>
        </>}
        <IconButton size="sm" icon="x" label="Leave Edit (everything stays open)" onClick={onLeave} />
        <IconButton size="sm" icon="fullscreen" on={full} label={full ? 'Back to a side panel' : 'Use the whole window'} onClick={() => setFull(!full)} />
      </header>
      <div className="skMain">
        <nav className="skTools" aria-label="Sketch tools">
          {TOOLS.map((g, gi) => <div key={g.group} className="skGroup">{gi > 0 && <span className="skSep" />}{g.items.map((t) => <button key={t} type="button" className={opts.tool === t ? 'on' : ''} aria-pressed={opts.tool === t} aria-label={TOOL_INFO[t].label} title={`${TOOL_INFO[t].label} (${TOOL_INFO[t].key})`} onClick={() => setOpts({ tool: t })} onContextMenu={(e) => { e.preventDefault(); setOpts({ tool: t }); const r = e.currentTarget.getBoundingClientRect(); setMenu(null); setPop({ x: r.right + 6, y: r.top }); }}><Icon name={TOOL_ICON[t]} size={19} />{t === 'smart' && opts.autoSnap && models.sam3.ok && <span className="skSpark" title="Auto-snap is on (SAM3)" />}</button>)}</div>)}
          <span className="sp" />
          <button type="button" className="skColor" aria-label="Colour" title="Colour" onClick={(e) => setColorAnchor(colorAnchor ? null : e.currentTarget)}><span style={{ background: opts.color }} /></button>
          <button type="button" className={libOpen ? 'on' : ''} aria-pressed={libOpen} aria-label="Edit library" title="Edit library: everything you made here, and cut-outs" onClick={() => setLibOpen(!libOpen)}><Icon name="library" size={19} /></button>
        </nav>
        {colorAnchor && <ColorPopover anchor={colorAnchor} color={opts.color} recent={opts.recent} onPick={setColor} onClose={() => setColorAnchor(null)} />}
        {libOpen && <SketchLibrary onClose={() => setLibOpen(false)} onOpen={(e) => void openFromLib(e)} onInsert={(e) => void insertFromLib(e)} hasTab={!!tab} notify={notify} />}
        <div className="skCenter">
          {tab ? <SketchCanvas tab={tab} opts={opts} setColor={setColor} setOpts={setOpts} setSize={(erase, n) => setOpts(erase ? { eSize: n } : { size: n })} crop={crop} setCrop={setCrop} notify={notify} onMenu={(k, x, y) => (k === 'selection' ? selectionMenu(x, y) : canvasMenu(x, y))} />
            : <div className="skEmpty"><Icon name="sketch" size={34} /><b>Edit</b><span className="dim">{opening ? 'Opening…' : 'Draw on a blank page, or open a picture to paint on it, cut things out or change a part of it with AI. Everything saves by itself; only what you send to the canvas lands there.'}</span>
              <div className="row"><Button kind="primary" icon="plus" onClick={() => setNewDlg(true)}>Blank page</Button>
                <AddSource kinds={['image']} selected={selectedAssets} onPick={(ids) => { for (const x of ids) openEdit([x]); }} what="Pick pictures to edit. Each opens in its own tab." className="btn" label="Open a picture"><Icon name="image" size="s" />Open a picture</AddSource>
                <Button icon="library" onClick={() => setLibOpen(true)}>Edit library</Button></div></div>}
        </div>
        {tab && <div className={'skSide' + (side === 'ai' ? ' ai' : '')}>
          <div className="skSideT"><Seg size="sm" label="Panel" value={side} onChange={setSide} options={[{ value: 'layers', label: 'Layers', icon: 'layers' }, { value: 'ai', label: 'AI edit', icon: 'wand' }]} /></div>
          {side === 'layers' ? <SketchLayers tab={tab} onMenu={layerMenu} onAi={(l) => { tab.active = l.id; setFresh(null); setSide('ai'); emit(); }} /> : <AiPanel key={tab.key + (aiLayer?.id ?? 'new')} tab={tab} layer={aiLayer} selected={selectedAssets} notify={notify} onNew={() => setFresh(tab.active)} pictureName={tab.name} />}
        </div>}
      </div>
      {<ContextBar onEditArea={aiEdit} tab={tab} opts={opts} setOpts={setOpts} setColor={setColor} crop={crop} setCrop={setCrop} cutToLayer={cutToLayer} bgBusy={bgBusy} sa={{ snap: snapNow, bgCut, subject, modify: modifyMenu, more: moreMenu, need: setNeed, models }} />}
      {need && <ModelNeedDialog which={need} onClose={() => setNeed(null)} />}
      {pop && <OptionsPopup x={pop.x} y={pop.y} tab={tab} opts={opts} setOpts={setOpts} setColor={setColor} crop={crop} setCrop={setCrop} cutToLayer={cutToLayer} saveSelCutout={() => tab && void saveCutoutOf(selectionToCutout(tab), 'Cutout')} onSize={() => setSizeDlg(true)} onClose={() => setPop(null)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {newDlg && <NewSketchDialog name={uniqueName('Sketch')} onClose={() => setNewDlg(false)} onCreate={(o) => { setNewDlg(false); newTab(o); }} />}
      {sizeDlg && tab && <CanvasSizeDialog tab={tab} onClose={() => { setSizeDlg(false); requestDraw(); }} />}
    </section>
  );
}

/* ---------- right-click: the options of the current tool, where the pointer is ---------- */
function OptionsPopup({ x, y, tab, opts, setOpts, setColor, crop, setCrop, cutToLayer, saveSelCutout, onSize, onClose }: { x: number; y: number; tab: STab | null; opts: Opts; setOpts: (p: Partial<Opts>) => void; setColor: (hex: string) => void; crop: Crop | null; setCrop: (c: Crop | null) => void; cutToLayer: (cut: boolean) => void; saveSelCutout: () => void; onSize: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null); const nat = useRef<HTMLInputElement>(null); const [at, setAt] = useState({ x, y }); const [hex, setHex] = useState(opts.color);
  useLayoutEffect(() => { const r = ref.current?.getBoundingClientRect(); if (r) setAt({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) }); }, [x, y, opts.tool]);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key); };
  }, [onClose]);
  useEffect(() => setHex(opts.color), [opts.color]);
  if (!tab) return null;
  const t = opts.tool; const info = TOOL_INFO[t];
  const hasColor = t === 'brush' || t === 'fill' || t === 'text' || t === 'picker' || isShape(t);
  const setHexV = (v: string) => { setHex(v); if (/^#[\da-f]{6}$/i.test(v)) setColor(v.toLowerCase()); };
  const done = (f: () => void) => () => { f(); onClose(); };
  return (
    <div ref={ref} className="skPop" style={{ left: at.x, top: at.y }} role="dialog" aria-label={`${info.label} options`} onContextMenu={(e) => e.preventDefault()}>
      <div className="skPopH"><Icon name={TOOL_ICON[t]} size={15} /><b>{info.label}</b><span className="sp" /><span className="mono xs faint">{info.key}</span></div>
      {hasColor && <div className="skPopS">
        <div className="skSwatches">{PALETTE.map((c) => <button key={c} type="button" className={'skSw' + (c === opts.color ? ' on' : '')} style={{ background: c }} aria-label={c} title={c} onClick={() => setColor(c)} />)}</div>
        {opts.recent.length > 0 && <div className="skSwatches">{opts.recent.map((c) => <button key={c} type="button" className="skSw" style={{ background: c }} aria-label={c} title={c} onClick={() => setColor(c)} />)}</div>}
        <div className="row"><button type="button" className="skBigSw" style={{ background: opts.color }} aria-label="Open the colour picker" onClick={() => nat.current?.click()} /><input ref={nat} type="color" value={opts.color} onChange={(e) => setHexV(e.target.value)} style={{ position: 'absolute', opacity: 0, pointerEvents: 'none', width: 0, height: 0 }} tabIndex={-1} />
          <input className="inp mono" aria-label="Hex colour" value={hex} maxLength={7} onChange={(e) => setHexV(e.target.value)} /><button type="button" className="btn icon sm" title="Pick a colour from anywhere on screen, even another program" aria-label="Pick from the screen" onClick={() => void pickScreenColor().then((c) => { if (c) setColor(c); })}><Icon name="picker" size="s" /></button></div>
      </div>}
      <div className="skPopS">
        {(t === 'brush' || t === 'eraser') && <>
          <Num label="Size" value={t === 'brush' ? opts.size : opts.eSize} max={300} unit="px" onChange={(n) => setOpts(t === 'brush' ? { size: n } : { eSize: n })} />
          <Num label="Hardness" value={t === 'brush' ? opts.hardness : opts.eHardness} min={0} max={100} unit="%" onChange={(n) => setOpts(t === 'brush' ? { hardness: n } : { eHardness: n })} />
          <Num label="Opacity" value={t === 'brush' ? opts.opacity : opts.eOpacity} min={1} max={100} unit="%" onChange={(n) => setOpts(t === 'brush' ? { opacity: n } : { eOpacity: n })} />
        </>}
        {t === 'selbrush' && <Num label="Size" value={opts.qSize} min={2} max={1500} unit="px" onChange={(n) => setOpts({ qSize: n })} />}
        {t === 'smart' && <><Num label="Size" value={opts.sSize} min={2} max={600} unit="px" onChange={(n) => setOpts({ sSize: n })} /><Num label="Tolerance" value={opts.sTol} min={4} max={120} onChange={(n) => setOpts({ sTol: n })} /></>}
        {isSel(t) && <div className="skPopRow">{selSeg(opts, setOpts)}</div>}
        {isSel(t) && <><Num label="Feather" value={opts.selFeather} min={0} max={200} unit="px" onChange={(n) => setOpts({ selFeather: n })} /><div className="skPopRow"><label className="skOpt"><span>Smooth edges</span><Toggle on={opts.selAA} onChange={(v) => setOpts({ selAA: v })} label="Smooth edges" /></label><label className="skOpt"><span>Auto-snap (SAM3)</span><Toggle on={opts.autoSnap} onChange={(v) => setOpts({ autoSnap: v })} label="Auto-snap" /></label></div></>}
        {isShape(t) && <>
          <Num label="Width" value={opts.shapeW} max={200} unit="px" onChange={(n) => setOpts({ shapeW: n })} />
          {t !== 'line' && <><div className="skPopRow"><label className="skOpt"><span>Fill</span><Toggle on={opts.fill} onChange={(v) => setOpts({ fill: v, stroke: v ? opts.stroke : true })} label="Fill the shape" /></label><label className="skOpt"><span>Outline</span><Toggle on={opts.stroke} onChange={(v) => setOpts({ stroke: v, fill: v ? opts.fill : true })} label="Draw the outline" /></label></div><Num label="Step" value={opts.step} min={1} max={200} unit="px" onChange={(n) => setOpts({ step: n })} /></>}
          <Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} />
        </>}
        {t === 'fill' && <><Num label="Tolerance" value={opts.tol} min={0} max={128} onChange={(n) => setOpts({ tol: n })} /><Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} /></>}
        {t === 'text' && <>
          <label className="skOpt"><span>Font</span><select className="selc" style={{ height: 26, gridColumn: '2 / 5' }} value={opts.font} onChange={(e) => setOpts({ font: e.target.value })}>{FONTS.map((f) => <option key={f.id} value={f.id}>{f.id}</option>)}</select></label>
          <Num label="Size" value={opts.fontSize} min={6} max={400} unit="px" onChange={(n) => setOpts({ fontSize: n })} />
          <div className="skPopRow"><label className="skOpt"><span>Bold</span><Toggle on={opts.bold} onChange={(v) => setOpts({ bold: v })} label="Bold" /></label><label className="skOpt"><span>Italic</span><Toggle on={opts.italic} onChange={(v) => setOpts({ italic: v })} label="Italic" /></label></div>
          <Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} />
        </>}
        {t === 'crop' && crop && <>
          <div className="skPopRow"><Num label="W" slider={false} value={Math.round(crop.x1 - crop.x0)} min={1} max={tab.w} onChange={(v) => setCrop({ ...crop, x1: Math.min(tab.w, crop.x0 + v) })} /><Num label="H" slider={false} value={Math.round(crop.y1 - crop.y0)} min={1} max={tab.h} onChange={(v) => setCrop({ ...crop, y1: Math.min(tab.h, crop.y0 + v) })} /></div>
          <div className="skPopRow"><Button size="sm" kind="primary" icon="check" onClick={done(() => { if (applyCrop(tab, crop)) requestDraw(); })}>Apply crop</Button><Button size="sm" kind="quiet" onClick={() => setCrop({ x0: 0, y0: 0, x1: tab.w, y1: tab.h })}>Reset</Button></div>
        </>}
        {t === 'transform' && <XfBar tab={tab} lock={opts.ratio} setLock={(v) => setOpts({ ratio: v })} />}
        {(isSel(t) || t === 'move' || t === 'picker') && !tab.sel && <span className="xs faint">{info.hint}</span>}
      </div>
      {tab.sel && <div className="skPopS"><span className="xs faint">Selection</span><div className="skPopRow"><Button size="sm" kind="primary" icon="cutout" title="Ctrl+X" onClick={done(() => cutToLayer(true))}>Cut to layer</Button><Button size="sm" icon="copy" title="Ctrl+J" onClick={done(() => cutToLayer(false))}>Copy</Button></div><div className="skPopRow"><Button size="sm" icon="export" onClick={done(saveSelCutout)}>Save as cutout</Button><Button size="sm" kind="quiet" title="Ctrl+D" onClick={done(() => setSelection(tab, null))}>Deselect</Button></div></div>}
      <div className="skPopF">
        <Button size="sm" kind="quiet" icon="plus" onClick={done(() => addLayer(tab))}>Layer</Button>
        <Button size="sm" kind="quiet" icon="marquee" title="Ctrl+A" onClick={done(() => setSelection(tab, rectPoly(0, 0, tab.w, tab.h)))}>Select all</Button>
        <Button size="sm" kind="quiet" icon="fit" title="Ctrl+0" onClick={done(() => fitView(tab))}>Fit</Button>
        <Button size="sm" kind="quiet" icon="resize" onClick={done(onSize)}>Canvas…</Button>
      </div>
    </div>
  );
}

/** New selection, add to it, take off it. */
const selSeg = (o: Opts, set: (p: Partial<Opts>) => void) => <Seg size="sm" label="Selecting" value={o.selMode} onChange={(v) => set({ selMode: v })} options={[{ value: 'new', label: 'New', icon: 'selNew' }, { value: 'add', label: 'Add', icon: 'selAdd' }, { value: 'sub', label: 'Remove', icon: 'selSub' }]} />;

/** Auto-snap toggle: on, every finished selection is snapped to the object it points at (SAM3). Shows when SAM3 is missing. */
function AutoSnap({ opts, setOpts, sa }: { opts: Opts; setOpts: (p: Partial<Opts>) => void; sa: SelActs }) {
  const st = sa.models.sam3.ok;
  return <label className={'skOpt skSnap' + (opts.autoSnap && st ? ' on' : '')} title={st === false ? 'Auto-snap needs SAM3, which is not installed: click the warning to see where to get it' : 'Each Quick selection stroke is snapped to the object it paints over (SAM3 on your ComfyUI). The other select tools stay as drawn: use Snap to object for them.'}>
    <Icon name="objsnap" size={14} /><span>Auto-snap</span><Toggle on={opts.autoSnap} onChange={(v) => setOpts({ autoSnap: v })} label="Auto-snap to the object" />
    {st === false && <button type="button" className="skWarn" aria-label="SAM3 is not installed" onClick={(e) => { e.preventDefault(); sa.need('sam3'); }}><Icon name="warn" size={14} /></button>}
  </label>;
}
/** A button for an AI tool: names its model, and when the model is missing it is greyed with a warning that says where to get it. */
function AiBtn({ icon, label, model, sa, busy, title, onClick }: { icon: IconName; label: string; model: ToolModel; sa: SelActs; busy: boolean; title: string; onClick: () => void }) {
  const missing = sa.models[model].ok === false, name = TOOL_MODELS[model].name;
  return <Button size="sm" icon={missing ? 'warn' : icon} className={missing ? 'skAiMissing' : undefined} disabled={busy} title={missing ? `${name} is not installed: click to see where to get it` : `${title} (${name})`} onClick={() => (missing ? sa.need(model) : onClick())}>{label}<span className="skModel">{name}</span></Button>;
}

/* ---------- the thin bar at the bottom: what the current tool can do, and where you are ---------- */
function Num({ label, value, min = 1, max = 500, unit, onChange, slider = true }: { label: string; value: number; min?: number; max?: number; unit?: string; onChange: (n: number) => void; slider?: boolean }) {
  return <label className="skOpt"><span>{label}</span>{slider && <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />}<input className="inp mono" type="number" min={min} max={max} value={value} aria-label={`${label} value`} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />{unit && <em>{unit}</em>}</label>;
}
/** Scale in % of the size the layer had when its transform started; previews while dragged, one undo step on release. */
function ScaleNum({ tab, pct }: { tab: STab; pct: number }) {
  const [live, setLive] = useState<number | null>(null); const v = live ?? pct;
  const go = (n: number) => { setLive(n); scaleLive(tab, n); };
  const end = () => { if (barXf) scaleCommit(); setLive(null); };
  return <label className="skOpt" title="Scale the layer or selection, keeping its proportions"><span>Scale</span>
    <input type="range" min={1} max={400} value={v} aria-label="Scale" onChange={(e) => go(Number(e.target.value))} onPointerUp={end} onKeyUp={end} onBlur={end} />
    <input className="inp mono" type="number" min={1} max={1000} value={v} aria-label="Scale value" onChange={(e) => { const n = Math.max(1, Math.min(1000, Number(e.target.value) || 1)); scaleLive(tab, n); scaleCommit(); setLive(null); }} /><em>%</em></label>;
}
/** Numbers for Resize and rotate: exact size, turn, mirror, back to the original. */
function XfBar({ tab, lock, setLock }: { tab: STab; lock: boolean; setLock: (v: boolean) => void }) {
  const tg = targetOf(tab); if (!tg) return <span className="xs faint">Nothing to resize on this layer</span>;
  const z = sizeOf(tg.xf), deg = Math.round((tg.xf.rot * 180) / Math.PI), text = tg.kind === 'text';
  const setW = (w: number) => { setXf(tab, text || lock ? { w, h: (z.h * w) / z.w } : { w }); }, setH = (h: number) => { setXf(tab, text || lock ? { h, w: (z.w * h) / z.h } : { h }); };
  return <>
    <Num label="W" slider={false} value={Math.round(z.w)} min={1} max={8192} onChange={setW} /><Num label="H" slider={false} value={Math.round(z.h)} min={1} max={8192} onChange={setH} />
    <ScaleNum tab={tab} pct={Math.round(Math.abs(tg.xf.sx) * 100)} />
    {!text && <label className="skOpt"><span>Keep ratio</span><Toggle on={lock} onChange={setLock} label="Keep the ratio" /></label>}
    <Num label="Turn" slider={false} value={deg} min={-180} max={180} unit="°" onChange={(d) => setXf(tab, { deg: d })} />
    {!text && <><Button size="sm" kind="quiet" title="Mirror left to right" onClick={() => setXf(tab, { flip: 'h' })}>Flip ↔</Button><Button size="sm" kind="quiet" title="Mirror top to bottom" onClick={() => setXf(tab, { flip: 'v' })}>Flip ↕</Button></>}
    <Button size="sm" kind="quiet" title="Original size, not turned" onClick={() => setXf(tab, { reset: true })}>Reset</Button>
  </>;
}

interface SelActs { snap: () => void; bgCut: () => void; subject: () => void; modify: (x: number, y: number) => void; more: (x: number, y: number) => void; need: (k: ToolModel) => void; models: ReturnType<typeof useToolModels> }
function ContextBar({ tab, opts, setOpts, setColor, crop, setCrop, cutToLayer, bgBusy, sa }: { bgBusy: string; sa: SelActs; onEditArea: () => void; tab: STab | null; opts: Opts; setOpts: (p: Partial<Opts>) => void; setColor: (hex: string) => void; crop: Crop | null; setCrop: (c: Crop | null) => void; cutToLayer: (cut: boolean) => void }) {
  const p = usePointer(); useViewRev(); useSketches();
  const t = opts.tool; const info = TOOL_INFO[t];
  const selB = tab?.sel ? selBounds(tab.sel) : null;
  const num = (k: keyof Crop) => (v: number) => crop && setCrop({ ...crop, [k]: Math.max(0, Math.round(v)) });
  return (
    <footer className="skBar" aria-label="Tool options">
      <span className="skHint" title={info.hint}><b>{info.label}</b><span className="faint"> · {info.hint}</span></span>
      <span className="sp" />
      {tab && <>
        {(t === 'brush' || t === 'eraser') && <>
          <Num label="Size" value={t === 'brush' ? opts.size : opts.eSize} max={300} unit="px" onChange={(n) => setOpts(t === 'brush' ? { size: n } : { eSize: n })} />
          <Num label="Hardness" value={t === 'brush' ? opts.hardness : opts.eHardness} min={0} max={100} unit="%" onChange={(n) => setOpts(t === 'brush' ? { hardness: n } : { eHardness: n })} />
          <Num label="Opacity" value={t === 'brush' ? opts.opacity : opts.eOpacity} min={1} max={100} unit="%" onChange={(n) => setOpts(t === 'brush' ? { opacity: n } : { eOpacity: n })} />
        </>}
        {isShape(t) && <>
          <Num label="Width" value={opts.shapeW} max={200} unit="px" onChange={(n) => setOpts({ shapeW: n })} />
          {t !== 'line' && <><label className="skOpt"><span>Fill</span><Toggle on={opts.fill} onChange={(v) => setOpts({ fill: v, stroke: v ? opts.stroke : true })} label="Fill the shape" /></label><label className="skOpt"><span>Outline</span><Toggle on={opts.stroke} onChange={(v) => setOpts({ stroke: v, fill: v ? opts.fill : true })} label="Draw the outline" /></label><Num label="Step" slider={false} value={opts.step} min={1} max={200} unit="px" onChange={(n) => setOpts({ step: n })} /></>}
          <Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} />
        </>}
        {t === 'crop' && crop && <>
          <Num label="X" slider={false} value={Math.round(crop.x0)} min={0} max={tab.w} onChange={num('x0')} /><Num label="Y" slider={false} value={Math.round(crop.y0)} min={0} max={tab.h} onChange={num('y0')} />
          <Num label="W" slider={false} value={Math.round(crop.x1 - crop.x0)} min={1} max={tab.w} onChange={(v) => setCrop({ ...crop, x1: Math.min(tab.w, crop.x0 + v) })} /><Num label="H" slider={false} value={Math.round(crop.y1 - crop.y0)} min={1} max={tab.h} onChange={(v) => setCrop({ ...crop, y1: Math.min(tab.h, crop.y0 + v) })} />
          <Button size="sm" kind="primary" icon="check" onClick={() => { if (applyCrop(tab, crop)) requestDraw(); }}>Apply</Button><Button size="sm" kind="quiet" onClick={() => setCrop({ x0: 0, y0: 0, x1: tab.w, y1: tab.h })}>Reset</Button>
        </>}
        {t === 'transform' && <XfBar tab={tab} lock={opts.ratio} setLock={(v) => setOpts({ ratio: v })} />}
        {t === 'selbrush' && <Num label="Size" value={opts.qSize} min={2} max={1500} unit="px" onChange={(n) => setOpts({ qSize: n })} />}
        {t === 'smart' && <><Num label="Size" value={opts.sSize} min={2} max={600} unit="px" onChange={(n) => setOpts({ sSize: n })} /><Num label="Tolerance" value={opts.sTol} min={4} max={120} onChange={(n) => setOpts({ sTol: n })} /></>}
        {isSel(t) && selSeg(opts, setOpts)}
        {t === 'smart' && <AutoSnap opts={opts} setOpts={setOpts} sa={sa} />}
        {isSel(t) && (tab.sel && selB
          ? <>
            <AiBtn icon="objsnap" label="Snap to object" model="sam3" sa={sa} busy={!!bgBusy} title="SAM3 turns the rough selection into the exact object inside it" onClick={sa.snap} />
            <Button size="sm" kind="quiet" icon="chev" title="Grow, shrink, border, smooth, feather, invert" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); sa.modify(r.left, r.top - 8); }}>Modify</Button>
            <span className="mono xs">{Math.round(selB.x1 - selB.x0)} × {Math.round(selB.y1 - selB.y0)}{featherOf(tab.sel) ? ` · soft ${featherOf(tab.sel)} px` : ''}</span>
            <Button size="sm" kind="primary" icon="cutout" title="Ctrl+X · what you see there, from every visible layer up to the active one" onClick={() => cutToLayer(true)}>Cut to layer</Button>
            <Button size="sm" icon="copy" title="Ctrl+J" onClick={() => cutToLayer(false)}>Copy to layer</Button>
            <AiBtn icon="cutout" label="Remove background" model="birefnet" sa={sa} busy={!!bgBusy} title="The subject inside the selection goes to a new layer without its background (soft edges kept); the layers stay" onClick={sa.bgCut} />
            <Button size="sm" kind="quiet" icon="more" title="Narrow to the subject, AI edit, Save as cutout, Deselect" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); sa.more(r.left, r.top - 8); }}>More</Button>
          </>
          : <>
            <Num label="Feather" slider={false} value={opts.selFeather} min={0} max={500} unit="px" onChange={(n) => setOpts({ selFeather: n })} />
            <label className="skOpt" title="Smooth (anti-aliased) edges; off = hard pixel edges"><span>Smooth edges</span><Toggle on={opts.selAA} onChange={(v) => setOpts({ selAA: v })} label="Smooth edges" /></label>
            <AiBtn icon="marquee" label="Select subject" model="birefnet" sa={sa} busy={!!bgBusy} title="BiRefNet finds the main subject of the visible picture and selects it" onClick={sa.subject} />
          </>)}
        {bgBusy && <span className="row xs" style={{ gap: 6 }}><Spinner />{bgBusy}</span>}
        {t === 'fill' && <><Num label="Tolerance" value={opts.tol} min={0} max={128} onChange={(n) => setOpts({ tol: n })} /><Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} /></>}
        {t === 'text' && <><label className="skOpt"><span>Font</span><select className="selc" style={{ width: 130, height: 26 }} value={opts.font} onChange={(e) => setOpts({ font: e.target.value })}>{FONTS.map((f) => <option key={f.id} value={f.id}>{f.id}</option>)}</select></label>
          <Num label="Size" value={opts.fontSize} min={6} max={400} unit="px" onChange={(n) => setOpts({ fontSize: n })} />
          <label className="skOpt"><span>Bold</span><Toggle on={opts.bold} onChange={(v) => setOpts({ bold: v })} label="Bold" /></label><label className="skOpt"><span>Italic</span><Toggle on={opts.italic} onChange={(v) => setOpts({ italic: v })} label="Italic" /></label>
          <Num label="Opacity" value={opts.opacity} min={1} max={100} unit="%" onChange={(n) => setOpts({ opacity: n })} /></>}
        {t === 'picker' && <span className="row" style={{ gap: 6 }}><i className="skSwatchDot" style={{ background: opts.color }} /><span className="mono xs">{opts.color}</span><Button size="sm" icon="picker" title="Take a colour from anywhere on screen, even a picture open in another program" onClick={() => void pickScreenColor().then((c) => { if (c) setColor(c); })}>From the screen</Button></span>}
        <span className="skSep v" />
        <span className="mono xs skExtra">{p.extra}</span>
        <span className="mono xs faint skPos">{p.in ? `${p.x}, ${p.y}` : '—'}</span>
        <span className="skSep v" />
        <IconButton size="sm" icon="minus" label="Zoom out" onClick={() => zoomTo(tab, tab.view.zoom / 1.25)} />
        <button type="button" className="skZoom mono" title="Zoom to 100%" onClick={() => zoomTo(tab, 1)}>{Math.round(tab.view.zoom * 100)}%</button>
        <IconButton size="sm" icon="plus" label="Zoom in" onClick={() => zoomTo(tab, tab.view.zoom * 1.25)} />
        <IconButton size="sm" icon="fit" label="Fit in the window (Ctrl+0)" onClick={() => fitView(tab)} />
      </>}
    </footer>
  );
}
void DEFAULT_OPTS; void fitToDoc; void redoTab; void undoTab;
