/* Edit workspace: the AI edit. The model edits the whole visible picture (or a zoomed part of it); blend.ts lines its result up, fits the colours and gives
   back only what was selected, as a layer with a soft edge. The layer remembers everything, so it can be changed again. Jobs go on whatever is open. */
import { api, imageSlots, valuesOfDraft, type Manifest } from '../shared.tsx';
import { resolveSize, sizeInfo, withSize } from '../size.tsx';
import { resolveMentions } from '../MentionBox.tsx';
import { align, blendPatch, colourField, lumaAt, placeOf, rgbAt, signedDistance, spill } from '../editArea/blend.ts';
import { addLayer, canvasB64, emit, flattenBelow, g2, layerById, loadImage, mkCanvas, pushAct, requestDraw, store, type Act, type SLayer, type STab } from './model.ts';
import { maskBits, maskOf, selBounds, selOfMask, type Sel } from './selection.ts';
import { cloneAi, type AiData, type AiResult, type Rect } from './aiData.ts';

export const KEEP = 'Change only what is asked. Keep everything else in <Picture 1> exactly the same: composition, framing, people, clothes, colours and light.';
export const defFeather = (side: number) => Math.round(Math.max(8, side * 0.018));
export const aiModels = (profiles: Manifest[]) => profiles.filter((p) => p.kind === 'image' && imageSlots(p).length > 0 && p.slots.some((s) => s.role === 'prompt'));
export const newAi = (t: STab, profileId: string): AiData => ({ prompt: '', keep: true, refs: [], profileId, zoom: false, out: {}, values: {}, settings: { grow: 0, feather: defFeather(Math.min(t.w, t.h)), opacity: 1, match: 1, dx: 0, dy: 0 }, mask: null, results: [], cur: null, px: 0, py: 0 });

/* ---------- pictures ---------- */
const pics = new Map<string, Promise<HTMLCanvasElement>>();
export function picture(id: string): Promise<HTMLCanvasElement> {
  let p = pics.get(id);
  if (!p) { p = (async () => { const d = await api.assetData(id); if (!d) throw new Error('A picture of this edit is gone.'); const i = await loadImage(`data:${d.mime};base64,${d.b64}`); const c = mkCanvas(i.width, i.height); g2(c).drawImage(i, 0, 0); return c; })(); p.catch(() => pics.delete(id)); }
  pics.delete(id); pics.set(id, p); while (pics.size > 6) pics.delete(pics.keys().next().value!);
  return p;
}
/** A small print of the picture below a layer, to notice when it changed since. */
export function printOf(t: STab, layerId?: string): number[] { const f = flattenBelow(t, layerId), s = mkCanvas(24, 24), g = g2(s); g.imageSmoothingQuality = 'high'; g.drawImage(f, 0, 0, 24, 24); const d = g.getImageData(0, 0, 24, 24).data, o: number[] = []; for (let i = 0; i < d.length; i += 4) o.push(d[i]!, d[i + 1]!, d[i + 2]!); return o; }
export const printDiffers = (a: number[] | undefined, b: number[]) => { if (!a || a.length !== b.length) return false; let max = 0; for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!)); return max > 12; };

/** What the model sees with Zoom in: the selection with room around it (null: the whole picture). */
export function zoomRect(t: STab, sel: Sel | null, zoom: boolean): Rect | null {
  if (!zoom || !sel) return null; const q = selBounds(sel), W = t.w, H = t.h, bw = q.x1 - q.x0, bh = q.y1 - q.y0;
  const pad = Math.max(bw, bh) * 0.45 + 32; let w = Math.max(bw + pad * 2, W * 0.2), h = Math.max(bh + pad * 2, H * 0.2);
  const ar = Math.min(2, Math.max(0.5, w / h)); if (w / h < ar) w = h * ar; else h = w / ar;
  w = Math.min(W, w); h = Math.min(H, h); const x = Math.min(W - w, Math.max(0, (q.x0 + q.x1) / 2 - w / 2)), y = Math.min(H - h, Math.max(0, (q.y0 + q.y1) / 2 - h / 2));
  const r = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }; return r.w * r.h > W * H * 0.8 ? null : r;
}
/** The size the model works at (edit models need about 0.5 MP or more: a small picture is worked on at 1 MP). */
export function planSize(t: STab, a: Pick<AiData, 'out'>, rect: Rect | null, model: Manifest) {
  const own = { width: rect?.w ?? t.w, height: rect?.h ?? t.h };
  try { return resolveSize(a.out.custom ? { purpose: 'custom', ...a.out.custom } : a.out.mp ? { purpose: 'match', mp: a.out.mp } : rect ? { purpose: 'match', mp: Math.max(1, Math.min(2, (t.w * t.h) / 1e6)) } : own.width * own.height < 0.8e6 ? { purpose: 'match', mp: 1 } : { purpose: 'same' }, { aspect: '16:9', mp: 1, seconds: 5 }, own, sizeInfo(model).step); } catch { return null; }
}

/* ---------- one change of an AI layer is one undo step ---------- */
interface State { ai: AiData | undefined; canvas: HTMLCanvasElement; x: number; y: number }
const stateOf = (l: SLayer): State => ({ ai: l.ai ? cloneAi(l.ai) : undefined, canvas: l.canvas, x: l.x, y: l.y });
const putState = (l: SLayer, s: State) => { l.ai = s.ai; l.canvas = s.canvas; l.x = s.x; l.y = s.y; token.set(l, (token.get(l) ?? 0) + 1); };
const token = new WeakMap<SLayer, number>();
export function changeAi(t: STab, l: SLayer, patch: Partial<AiData>, label = 'Change the AI edit') {
  if (!l.ai) return; const key = `ai:${l.id}:${label}`, last = t.undo.at(-1);
  if (last?.key === key && Date.now() - (last.at ?? 0) < 1500) { last.at = Date.now(); Object.assign(l.ai, patch); t.dirty = true; return; }
  let other = stateOf(l); Object.assign(l.ai, patch);
  const swap = () => { const now = stateOf(l); putState(l, other); if (l.ai && now.ai) l.ai.results = now.ai.results; other = now; };   // results that came in are never undone
  const act: Act = { label, key, at: Date.now(), undo: swap, redo: swap }; pushAct(t, act);
}
/** A plain layer with the same pixels. */
export function plainLayer(t: STab, l: SLayer) { if (!l.ai) return; const ai = l.ai; delete l.ai; pushAct(t, { label: 'Make it a plain layer', undo: () => { l.ai = ai; }, redo: () => { delete l.ai; } }); }

/* ---------- blending ---------- */
interface Lined { key: string; c: HTMLCanvasElement; field: Float32Array; fw: number; fh: number; o3: Float32Array; e3: Float32Array; fsd: Float32Array; fk: number }
const lined = new WeakMap<SLayer, Lined>();
const dist = new WeakMap<HTMLCanvasElement, { sd: Float32Array; mw: number; mh: number; W: number }>();
let whole = 0; const wholeMasks = new Map<string, HTMLCanvasElement>();
function fullMask(w: number, h: number) { const k = `${w}x${h}`; let c = wholeMasks.get(k); if (!c) { const s = Math.min(1, 64 / Math.max(w, h)); c = mkCanvas(w * s, h * s); const g = g2(c); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); wholeMasks.set(k, c); whole++; } return c; }
function distOf(m: HTMLCanvasElement, W: number) { const d = dist.get(m); if (d && d.W === W) return d; const a = maskBits(m); const k = W / m.width, out = { sd: a.every((v) => v === 1) ? new Float32Array(a.length).fill(-1e4) : signedDistance(a, m.width, m.height).map((v) => v * k), mw: m.width, mh: m.height, W }; dist.set(m, out); return out; }

async function blendNow(l: SLayer): Promise<void> {
  const a = l.ai!, r = a.results.find((x) => x.asset && x.asset === a.cur); if (!r) return;
  const tk = token.get(l) ?? 0, src = await picture(r.source), edit = await picture(a.cur!), W = r.w, H = r.h, R = r.rect ?? { x: 0, y: 0, w: W, h: H };
  const m = a.mask ?? fullMask(W, H), d = distOf(m, W), st = a.settings;
  const key = [a.cur, r.source, a.mask ? keyOf(a.mask) : 'all', st.dx, st.dy].join('|'); let ln = lined.get(l);
  const sdAt = (px: number, py: number) => d.sd[Math.min(d.mh - 1, Math.floor((py / H) * d.mh)) * d.mw + Math.min(d.mw - 1, Math.floor((px / W) * d.mw))]!;
  if (ln?.key !== key) {
    await new Promise((q) => setTimeout(q, 0));
    const k = Math.min(1, 420 / Math.max(R.w, R.h)), w = Math.max(16, Math.round(R.w * k)), h = Math.max(16, Math.round(R.h * k));
    const part = mkCanvas(R.w, R.h); g2(part).drawImage(src, -R.x, -R.y);
    const small = (c: HTMLCanvasElement) => { const s = mkCanvas(w, h), g = g2(s); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h); return lumaAt(g.getImageData(0, 0, w, h).data, w, h, w, h); };
    // look only outside the selection, most at what lies near it
    const wt = new Float32Array(w * h), reach = Math.max(R.w, R.h) * 0.25, near = Math.max(4, Math.max(R.w, R.h) * 0.012);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = sdAt(R.x + ((x + 0.5) / w) * R.w, R.y + ((y + 0.5) / h) * R.h); wt[y * w + x] = s < near ? 0 : 0.12 + 0.88 * Math.exp(-((s / reach) ** 2)); }
    const A = small(part), B = small(edit); let shift = align(A, B, wt.map((x) => (x > 0 ? 1 : 0)), w, h); shift = align(A, B, wt, w, h, shift);
    const p = placeOf(shift, R.w, R.h);
    const c = mkCanvas(W, H), g = g2(c); g.drawImage(src, 0, 0); g.save(); g.beginPath(); g.rect(R.x, R.y, R.w, R.h); g.clip(); g.imageSmoothingQuality = 'high'; g.drawImage(edit, R.x + p.x + st.dx, R.y + p.y + st.dy, p.w, p.h); g.restore();
    const fk = Math.min(1, 320 / Math.max(W, H)), fw = Math.max(8, Math.round(W * fk)), fh = Math.max(8, Math.round(H * fk));
    const down = (q: HTMLCanvasElement) => { const s = mkCanvas(W, H), sg = g2(s); sg.drawImage(q, 0, 0); return rgbAt(sg.getImageData(0, 0, W, H).data, W, H, fw, fh); };
    const o3 = down(src), e3 = down(c), fsd = new Float32Array(fw * fh); for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) fsd[y * fw + x] = sdAt(((x + 0.5) / fw) * W, ((y + 0.5) / fh) * H) * fk;
    ln = { key, c, field: colourField(o3, e3, fsd, fw, fh, Math.max(6, Math.round(Math.max(fw, fh) * 0.045))), fw, fh, o3, e3, fsd, fk }; lined.set(l, ln);
  }
  const out = blendPatch({ read: (x, y, w, h) => g2(ln!.c).getImageData(x, y, w, h).data, W, H, sd: d.sd, mw: d.mw, mh: d.mh, grow: st.grow, feather: st.feather, opacity: st.opacity, match: st.match, field: ln.field, fw: ln.fw, fh: ln.fh });
  if ((token.get(l) ?? 0) !== tk || l.ai !== a) return;   // undone, or not an AI edit any more
  a.cut = spill(ln.o3, ln.e3, ln.field, ln.fsd, ln.fw * ln.fh, st.grow * ln.fk, Math.max(2, 0.012 * Math.max(ln.fw, ln.fh)));
  const ox = l.x - a.px, oy = l.y - a.py, c = mkCanvas(out?.w ?? 1, out?.h ?? 1); if (out) { const im = g2(c).createImageData(out.w, out.h); im.data.set(out.data); g2(c).putImageData(im, 0, 0); }
  l.canvas = c; a.px = out?.x ?? 0; a.py = out?.y ?? 0; l.x = a.px + ox; l.y = a.py + oy;
}
let ids = 0; const keys = new WeakMap<HTMLCanvasElement, number>(); const keyOf = (c: HTMLCanvasElement) => { let k = keys.get(c); if (!k) keys.set(c, (k = ++ids)); return k; };
const running = new Map<SLayer, { again: boolean }>();
export const isBlending = (l: SLayer) => running.has(l);
/** Make the layer's pixels from what it remembers; asked again meanwhile, once more with the newest. */
export async function blend(l: SLayer): Promise<void> {
  const r = running.get(l); if (r) { r.again = true; return; }
  const me = { again: false }; running.set(l, me); emit();
  try { do { me.again = false; if (l.ai) await blendNow(l); requestDraw(); } while (me.again); }
  finally { running.delete(l); emit(); requestDraw(); }
}

/* ---------- generate ---------- */
export interface AskOpts { t: STab; /** an AI layer to make more results for (none: a new one on top) */ layer?: SLayer; form: AiData; sel: Sel | null; count: number; model: Manifest }
export async function generate(o: AskOpts): Promise<{ ok: true; layer: SLayer } | { ok: false; error: string }> {
  const { t, form: f, model } = o; if (!f.prompt.trim()) return { ok: false, error: 'Say what should change.' };
  const under = flattenBelow(t, o.layer?.id), made = await api.areaCrop(await canvasB64(under), t.origin); if (!made.ok) return made;
  let sel = o.sel;
  // an existing edit keeps its own selection, where it lies now
  let mask = o.layer?.ai ? o.layer.ai.mask : sel ? maskOf(t.w, t.h, sel, 1280).c : null, results = o.layer?.ai?.results ?? [];
  if (o.layer?.ai) {
    const l = o.layer, a = l.ai!, dx = l.x - a.px, dy = l.y - a.py, last = results.at(-1);
    if (last && (last.w !== t.w || last.h !== t.h || dx || dy)) {   // the picture was cropped, or the layer moved: older results do not fit this place
      if (mask) { const n = maskOf(t.w, t.h, null, 1280), k = last.w / mask.width; g2(n.c).drawImage(mask, dx * n.k, dy * n.k, mask.width * k * n.k, mask.height * k * n.k); mask = n.c; }
      results = []; a.px = l.x; a.py = l.y;
    }
    sel = mask ? selOfMask({ c: mask, k: mask.width / t.w }, t.w, t.h) : null;
  }
  const rect = zoomRect(t, sel, f.zoom); let pic = made.assetId;
  if (rect) { const c = mkCanvas(rect.w, rect.h); g2(c).drawImage(under, -rect.x, -rect.y); const q = await api.areaCrop(await canvasB64(c), made.assetId); if (!q.ok) return q; pic = q.assetId; }
  const tag = (id: string) => (id === 'this' ? '<Picture 1>' : f.refs.includes(id) ? `<Picture ${f.refs.indexOf(id) + 2}>` : undefined);
  const text = resolveMentions(f.prompt, tag, () => undefined) + (f.keep ? String.fromCharCode(10, 10) + KEEP : ''), ps = model.slots.find((s) => s.type === 'text' && s.role === 'prompt')!;
  const all = [pic, ...f.refs]; let values: Record<string, unknown> = { ...valuesOfDraft(model, { profileId: model.id, values: { ...f.values }, inputs: {}, title: '' }), [ps.id]: text };
  for (const s of imageSlots(model)) { const take = all.splice(0, s.type === 'image_list' ? s.max : 1); if (take.length) values[s.id] = s.type === 'image_list' ? take : take[0]; }
  const det = model.slots.find((s) => s.type === 'enum' && s.numbers && Object.values(s.numbers).includes('long_side'));   // let the model see all of the picture
  if (det && det.type === 'enum' && f.values[det.id] === undefined) values[det.id] = Object.keys(det.numbers!).find((k) => det.numbers![k] === 'long_side');
  const size = planSize(t, f, rect, model); if (sizeInfo(model).ok && size) values = withSize(values, size);
  const layerId = o.layer?.id ?? 'new', add: AiResult[] = []; let err = '';
  for (let i = 0; i < o.count; i++) {
    const q = await api.generate(model.id, { ...values, __area: layerId, ...(model.slots.some((s) => s.role === 'seed') ? { seed: typeof f.values.seed === 'number' ? f.values.seed + i : Math.floor(Math.random() * 2 ** 31) } : {}) }, undefined, undefined, { ignoreWarnings: true });
    if (!q.ok) { err = q.error; break; }
    add.push({ job: q.job.id, state: 'queued', rect, source: made.assetId, w: t.w, h: t.h });
  }
  if (!add.length) return { ok: false, error: err || 'Nothing was queued.' };
  let l = o.layer;
  const keep: Partial<AiData> = { prompt: f.prompt, keep: f.keep, refs: [...f.refs], profileId: model.id, zoom: f.zoom, out: f.out, values: structuredClone(f.values), print: printOf(t, o.layer?.id) };
  if (l?.ai) Object.assign(l.ai, keep, { mask, results: [...results, ...add], cur: results.some((r) => r.asset === l!.ai!.cur) ? l.ai.cur : null });
  else {
    t.active = t.layers.at(-1)!.id;   // on top of everything it was made from
    l = addLayer(t, { name: aiName(f.prompt), canvas: mkCanvas(1, 1), x: 0, y: 0, label: 'AI edit' });
    l.ai = { ...cloneAi(f), ...keep, mask, results: add, cur: null, px: 0, py: 0 };
  }
  t.dirty = true; emit(); return err ? { ok: false, error: err } : { ok: true, layer: l! };
}
const aiName = (p: string) => { const s = p.replace(/@\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim(); return s.length > 34 ? s.slice(0, 32).trimEnd() + '…' : s || 'AI edit'; };

/* ---------- results arrive, whatever is open ---------- */
const eachAi = (f: (t: STab, l: SLayer, a: AiData) => void) => { for (const t of store().tabs) for (const l of t.layers) if (l.ai) f(t, l, l.ai); };
function took(t: STab, l: SLayer, a: AiData) { t.dirty = true; if (!a.cur) { const d = a.results.find((r) => r.asset); if (d) { a.cur = d.asset!; void blend(l); } } emit(); }
export function watchJobs(): () => void {
  const a = api.onJob((j) => eachAi((t, l, x) => {
    const r = x.results.find((q) => q.job === j.id); if (!r || r.asset) return;
    if (j.status === 'done' && j.outputs[0]) { r.state = 'done'; r.asset = j.outputs[0].assetId; delete r.pct; took(t, l, x); } else if (j.status === 'failed' || j.status === 'cancelled') { r.state = 'failed'; r.error = j.error ?? 'Cancelled'; t.dirty = true; emit(); } else if (r.state !== (j.status === 'running' ? 'running' : 'queued')) { r.state = j.status === 'running' ? 'running' : 'queued'; emit(); }
  }));
  const b = api.onProgress((id, p) => eachAi((_t, _l, x) => { const r = x.results.find((q) => q.job === id); if (r && !r.asset) { r.pct = p; emit(); } }));
  return () => { a(); b(); };
}
/** What finished while a document was closed (or a layer was undone). */
export async function catchUp(t: STab): Promise<void> {
  if (!t.layers.some((l) => l.ai?.results.some((r) => !r.asset && r.state !== 'failed'))) return;
  const jobs = await api.jobs();
  for (const l of t.layers) if (l.ai) { let hit = false; for (const r of l.ai.results) { if (r.asset || r.state === 'failed') continue; const j = jobs.find((x) => x.id === r.job); if (!j) { r.state = 'failed'; r.error = 'This job is gone.'; } else if (j.status === 'done' && j.outputs[0]) { r.state = 'done'; r.asset = j.outputs[0].assetId; } else if (j.status === 'failed' || j.status === 'cancelled') { r.state = 'failed'; r.error = j.error ?? 'Cancelled'; } else continue; hit = true; } if (hit) took(t, l, l.ai); }
}
export const aiRunning = (t: STab) => t.layers.reduce((n, l) => n + (l.ai?.results.filter((r) => r.state === 'queued' || r.state === 'running').length ?? 0), 0);
/** The selection of an AI edit, where it lies now. */
export function selOfAi(t: STab, l: SLayer): Sel | null { const a = l.ai; if (!a?.mask) return null; const r = a.results.at(-1), W = r?.w ?? t.w, H = r?.h ?? t.h, s = selOfMask({ c: a.mask, k: a.mask.width / W }, W, H); const dx = l.x - a.px, dy = l.y - a.py; return s && (dx || dy) ? s.map((q) => q.map((p) => ({ x: p.x + dx, y: p.y + dy }))) : s; }
/** Another selection for an AI edit (the results stay). */
export function setAiSel(t: STab, l: SLayer, sel: Sel | null) {
  const a = l.ai; if (!a) return; const r = a.results.at(-1), W = r?.w ?? t.w, H = r?.h ?? t.h, dx = l.x - a.px, dy = l.y - a.py;
  changeAi(t, l, { mask: sel ? maskOf(W, H, sel.map((q) => q.map((p) => ({ x: p.x - dx, y: p.y - dy }))), 1280).c : null }, 'Selection of the AI edit'); void blend(l);
}
export const layerOf = (t: STab) => { const l = layerById(t, t.active); return l?.ai ? l : null; };
