/* Edit workspace: background removal and AI object selection (both on ComfyUI through main: BiRefNet and SAM3).
   - a layer can lose its background (one undo step);
   - inside a selection: narrow it to the subject, or take the subject out to a new layer with its soft edge;
   - the smart brush's AI mode: the object under a stroke joins the selection (or leaves it). */
import { api } from '../shared.tsx';
import { activeLayer, addLayer, canvasB64, commitPixels, flatten, g2, hardMask, layerById, loadImage, mkCanvas, requestDraw, setSelection, snapOf, type Pt, type STab } from './model.ts';
import { maskOf, selBounds, selOfMask } from './selection.ts';

/** A mask PNG (white = keep) as a canvas whose alpha is the mask, at w×h. */
async function alphaOf(b64: string, w: number, h: number): Promise<HTMLCanvasElement> {
  const img = await loadImage(`data:image/png;base64,${b64}`);
  const c = mkCanvas(w, h), g = g2(c); g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h), a = d.data;
  for (let i = 0; i < a.length; i += 4) { a[i + 3] = a[i]!; a[i] = a[i + 1] = a[i + 2] = 255; }
  g.putImageData(d, 0, 0); return c;
}
async function subjectOf(src: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const r = await api.bgMask(await canvasB64(src)); if (!r.ok) throw new Error(r.error);
  return alphaOf(r.b64, src.width, src.height);
}
/** Change the selection by a mask in document pixels (alpha = in): new, add or take off. */
export function selectByMask(t: STab, m: HTMLCanvasElement, mode: 'new' | 'add' | 'sub') {
  const base = maskOf(t.w, t.h, mode === 'new' ? null : t.sel), g = g2(base.c);
  g.globalCompositeOperation = mode === 'sub' ? 'destination-out' : 'source-over'; g.drawImage(m, 0, 0, base.c.width, base.c.height);
  setSelection(t, selOfMask(base, t.w, t.h)); requestDraw();
}

/** Make everything but the subject of a layer transparent. */
export async function removeLayerBg(t: STab, layerId: string) {
  const l = layerById(t, layerId); if (!l) throw new Error('That layer is gone.');
  const m = await subjectOf(l.canvas);
  const l2 = layerById(t, layerId); if (!l2 || l2.canvas.width !== m.width || l2.canvas.height !== m.height) throw new Error('The layer changed while its background was being removed. Try again.');
  const before = snapOf(l2); const g = g2(l2.canvas); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-in'; g.drawImage(m, 0, 0); g.restore();
  commitPixels(t, layerId, 'Remove background', before); requestDraw();
}

/** Select the subject of what is visible (all layers on the paper). */
export async function selectSubject(t: STab) {
  const m = await subjectOf(flatten(t)); selectByMask(t, m, 'new');
  if (!t.sel) throw new Error('No subject was found.');
}

/** The selected part of the active layer and the subject's mask inside it (soft edge), in document pixels. */
async function subjectInSelection(t: STab) {
  if (!t.sel) throw new Error('Select the area first.');
  const l = activeLayer(t), b = selBounds(t.sel);
  const x0 = Math.max(0, Math.floor(b.x0)), y0 = Math.max(0, Math.floor(b.y0)), x1 = Math.min(t.w, Math.ceil(b.x1)), y1 = Math.min(t.h, Math.ceil(b.y1));
  if (x1 - x0 < 4 || y1 - y0 < 4) throw new Error('The selection is too small.');
  let crop = mkCanvas(x1 - x0, y1 - y0); const cg = g2(crop); cg.drawImage(l.canvas, l.x - x0, l.y - y0);
  const d = cg.getImageData(0, 0, crop.width, crop.height).data; let any = false; for (let i = 3; i < d.length; i += 4) if (d[i]! > 8) { any = true; break; }
  if (!any) { crop = mkCanvas(x1 - x0, y1 - y0); g2(crop).drawImage(flatten(t, false), -x0, -y0); }   // nothing on the active layer there: take what is visible
  const m = await subjectOf(crop);
  const mg = g2(m); mg.globalCompositeOperation = 'destination-in'; mg.drawImage(hardMask(t.sel, x0, y0, x1 - x0, y1 - y0), 0, 0);   // never outside the selection
  return { l, crop, m, x0, y0 };
}
/** The selection shrinks to the subject inside it. */
export async function narrowToSubject(t: STab) {
  const { m, x0, y0 } = await subjectInSelection(t);
  const full = mkCanvas(t.w, t.h); g2(full).drawImage(m, x0, y0); selectByMask(t, full, 'new');
  if (!t.sel) throw new Error('No subject was found inside the selection.');
}
/** The subject inside the selection, with its soft edge, as a new layer above (the original layer stays as it was). */
export async function subjectToLayer(t: STab) {
  const { l, crop, m, x0, y0 } = await subjectInSelection(t);
  const g = g2(crop); g.globalCompositeOperation = 'destination-in'; g.drawImage(m, 0, 0);
  t.active = l.id; addLayer(t, { name: 'Subject (no background)', canvas: crop, x: x0, y: y0, label: 'Remove background to a new layer' });
  setSelection(t, null); requestDraw();
}

/** The smart brush's AI mode: the object under the stroke (points in document pixels). */
export async function aiObject(t: STab, pos: Pt[], neg: Pt[], mode: 'new' | 'add' | 'sub') {
  const r = await api.samMask(await canvasB64(flatten(t)), pos, neg); if (!r.ok) throw new Error(r.error);
  selectByMask(t, await alphaOf(r.b64, t.w, t.h), mode);
}
