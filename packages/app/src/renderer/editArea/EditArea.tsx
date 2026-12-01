/* Edit area: select a part of a picture, say what should change, and only that part changes. The model edits the whole picture (or a zoomed
   part of it); blend.ts lines its result up, fits the colours and blends it in with a soft edge. Everything stays adjustable, also later. */
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { C, api, imageSlots, thumbUrl, valuesOfDraft } from '../shared.tsx';
import { sizeInfo, resolveSize, withSize } from '../size.tsx';
import { PrepInput, SizeRow } from '../PrepInput.tsx';
import { StepSettings } from '../StepSettings.tsx';
import { AddSource } from '../AddSource.tsx';
import { MentionBox, resolveMentions } from '../MentionBox.tsx';
import { assetName } from '../Canvas.tsx';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { Button, IconButton, Notice, Seg, Spinner, Stepper, Tile, Toggle } from '../ui/ui.tsx';
import { align, blend, colourField, lumaAt, placeOf, rgbAt, signedDistance, spill } from './blend.ts';
import { areaChanged, closeArea, freshResults, loadAreas, openEditArea, putDraft, useAreas, type AreaRecord, type AreaResult as Result, type AreaSession, type OutSize, type Rect, type Settings } from './open.ts';
import './editArea.css';

export { openEditArea };
type Tool = 'box' | 'lasso' | 'ellipse' | 'brush' | 'eraser';
type P = { x: number; y: number };

const mk = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const g2 = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;
async function pictureOf(id: string): Promise<HTMLCanvasElement> {
  const d = await api.assetData(id); if (!d) throw new Error('The picture could not be read.');
  const i = new Image(); await new Promise<void>((res, rej) => { i.onload = () => res(); i.onerror = () => rej(new Error('The picture could not be opened.')); i.src = `data:${d.mime};base64,${d.b64}`; });
  const c = mk(i.naturalWidth, i.naturalHeight); g2(c).drawImage(i, 0, 0); return c;
}
const b64Of = (c: HTMLCanvasElement) => new Promise<string>((res, rej) => c.toBlob((b) => { if (!b) return rej(new Error('Could not write the picture.')); const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(new Error('Could not write the picture.')); r.readAsDataURL(b); }, 'image/png'));
const defFeather = (side: number) => Math.round(Math.max(8, side * 0.018));
const TOOLS: { id: Tool; key: string; icon: IconName; label: string; hint: string }[] = [
  { id: 'box', key: 'M', icon: 'marquee', label: 'Box', hint: 'Drag a box. Shift = square, Alt = from the centre.' },
  { id: 'lasso', key: 'L', icon: 'lasso', label: 'Freehand select', hint: 'Draw around what should change.' },
  { id: 'ellipse', key: 'O', icon: 'ellipse', label: 'Ellipse', hint: 'Drag an ellipse. Shift = circle, Alt = from the centre.' },
  { id: 'brush', key: 'B', icon: 'brush', label: 'Brush', hint: 'Paint what should change. Hold Shift and drag sideways to change the size.' },
  { id: 'eraser', key: 'E', icon: 'eraser', label: 'Eraser', hint: 'Paint parts off the selection. Hold Shift and drag sideways to change the size.' },
];
const KEEP = 'Change only what is asked. Keep everything else in <Picture 1> exactly the same: composition, framing, people, clothes, colours and light.';

/** Keeps every open edit alive. Each one is drawn into its own element; the Sketch workspace shows the one whose tab is chosen. */
export function EditAreaHost({ projectDir, selectedAssets, notify }: { projectDir: string; selectedAssets: string[]; notify: (m: string) => void }) {
  const A = useAreas();
  useEffect(() => { void loadAreas(); }, [projectDir]);
  return <>{A.list.map((s) => createPortal(<EditArea key={s.key} sess={s} active={A.active === s.key} selected={selectedAssets} notify={notify} onClose={(done) => closeArea(s.key, done)} />, s.el, s.key))}</>;
}

function EditArea({ sess, active, selected, notify, onClose }: { sess: AreaSession; active: boolean; selected: string[]; notify: (m: string) => void; onClose: (done: boolean) => void }) {
  const { assets, profiles, story } = useContext(C);
  const req = sess.req;
  const models = profiles.filter((p) => p.kind === 'image' && imageSlots(p).length > 0 && p.slots.some((s) => s.role === 'prompt'));
  const [err, setErr] = useState('');
  const [source, setSource] = useState('');            // the picture being edited (for a reopened result: the one it was made from)
  const src = useRef<HTMLCanvasElement | null>(null);
  const srcData = useRef<ImageData | null>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);  // white where selected, on a grid of at most 1280
  const history = useRef<{ list: Uint8Array[]; at: number }>({ list: [], at: -1 });
  const [size, setSize] = useState<{ W: number; H: number } | null>(null);
  const [rev, setRev] = useState(0);                    // the mask changed
  const [tool, setTool] = useState<Tool>('brush');
  const [minus, setMinus] = useState(false);           // what is drawn is taken off the selection
  const erase = minus || tool === 'eraser';
  const [pop, setPop] = useState<P | null>(null);
  const [brush, setBrush] = useState(60);
  const [profileId, setProfileId] = useState(models[0]?.id ?? '');
  const [prompt, setPrompt] = useState('');
  const [keep, setKeep] = useState(true);
  const [refs, setRefs] = useState<string[]>([]);
  const [vals, setVals] = useState<Record<string, Record<string, unknown>>>({});   // the model's own settings, by model
  const [writing, setWriting] = useState(false); const [before, setBefore] = useState<string | null>(null);   // the prompt before Enhance
  const [zoom, setZoom] = useState(false);
  const [outSize, setOutSize] = useState<OutSize>({});
  const [count, setCount] = useState(1);
  const [results, setResults] = useState<Result[]>([]);
  const [cur, setCur] = useState<string | null>(null);  // the shown result's asset
  const [st, setSt] = useState<Settings>({ grow: 0, feather: 24, opacity: 1, match: 1, dx: 0, dy: 0 });
  const [view, setView] = useState<'result' | 'orig' | 'edit'>('result');
  const [hold, setHold] = useState(false);
  const [busy, setBusy] = useState('');
  const [cut, setCut] = useState(0);                    // how much of the selection's border the edit runs over
  const model = models.find((m) => m.id === profileId) ?? models[0];
  const nameOf = (id: string) => { const a = assets.get(id); return a ? assetName(a, story.meta) : 'picture'; };

  const title = !source ? 'Edit area' : req.onPatch ? 'Edit: sketch' : `Edit: ${nameOf(source)}`;
  useEffect(() => { if (sess.title !== title) { sess.title = title; areaChanged(); } }, [title]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the mask ---------- */
  const readMask = () => { const m = mask.current!; const d = g2(m).getImageData(0, 0, m.width, m.height).data, o = new Uint8Array(m.width * m.height); for (let i = 0; i < o.length; i++) o[i] = d[i * 4 + 3]! > 127 ? 1 : 0; return o; };
  const writeMask = (a: Uint8Array) => { const m = mask.current!, g = g2(m), im = g.createImageData(m.width, m.height); for (let i = 0; i < a.length; i++) if (a[i]) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = im.data[i * 4 + 3] = 255; } g.putImageData(im, 0, 0); };
  const remember = () => { const h = history.current; h.list = h.list.slice(0, h.at + 1); h.list.push(readMask()); if (h.list.length > 30) h.list.shift(); h.at = h.list.length - 1; };
  const step = (d: number) => { const h = history.current; const n = h.at + d; if (n < 0 || n >= h.list.length) return; h.at = n; writeMask(h.list[n]!); setRev((r) => r + 1); };
  const setAll = (f: (a: Uint8Array) => Uint8Array) => { if (!mask.current) return; writeMask(f(readMask())); remember(); setRev((r) => r + 1); };

  /* ---------- load ---------- */
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const dr = sess.draft; const rec = req.onPatch || dr ? null : await api.areaRecord(req.assetId);
        const base = dr ? dr.source : rec && assets.get(rec.source) ? rec.source : req.assetId;
        const c = await pictureOf(base); if (!live) return;
        src.current = c; srcData.current = g2(c).getImageData(0, 0, c.width, c.height);
        const k = Math.min(1, 1280 / Math.max(c.width, c.height)); const m = mk(c.width * k, c.height * k); mask.current = m;
        if (dr) {
          const i = new Image(); await new Promise<void>((res) => { i.onload = () => res(); i.onerror = () => res(); i.src = 'data:image/png;base64,' + dr.mask; }); g2(m).drawImage(i, 0, 0, m.width, m.height);
          setPrompt(dr.prompt); setKeep(dr.keep); setRefs(dr.refs); setSt(dr.settings); setZoom(dr.zoom); setOutSize(dr.out ?? {}); setVals(dr.values ?? {}); if (models.some((x) => x.id === dr.profileId)) setProfileId(dr.profileId);
          const rs = await freshResults(dr.results); if (!live) return; setResults(rs); setCur(dr.cur && rs.some((r) => r.asset === dr.cur) ? dr.cur : null);
          if (sess.note) { notify(sess.note); sess.note = undefined; }
        } else if (rec && base === rec.source) {
          const i = new Image(); await new Promise<void>((res) => { i.onload = () => res(); i.onerror = () => res(); i.src = 'data:image/png;base64,' + rec.mask; }); g2(m).drawImage(i, 0, 0, m.width, m.height);
          setPrompt(rec.prompt); setKeep(rec.keep); setRefs(rec.refs.filter((x) => assets.get(x))); setSt(rec.settings); setZoom(rec.zoom); setOutSize(rec.out ?? {}); if (rec.values) setVals({ [rec.profileId]: rec.values }); if (models.some((x) => x.id === rec.profileId)) setProfileId(rec.profileId);
          if (assets.get(rec.edit)) { setResults([{ job: 'kept', asset: rec.edit, state: 'done', rect: rec.rect }]); setCur(rec.edit); }
        } else {
          if (req.poly && req.poly.length > 2) { const g = g2(m); g.fillStyle = '#fff'; g.beginPath(); req.poly.forEach((p, i) => (i ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k))); g.closePath(); g.fill(); }
          setSt((s) => ({ ...s, feather: defFeather(Math.min(c.width, c.height)) }));
        }
        setBrush(Math.round(Math.max(16, Math.min(c.width, c.height) * 0.08)));
        sess.ready = true;
        remember(); setSource(base); setSize({ W: c.width, H: c.height }); setRev((r) => r + 1);
      } catch (e) { if (live) setErr((e as Error).message); }
    })();
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  /** Everything measured from the mask, once per change. */
  const sel = useMemo(() => {
    const m = mask.current, s = size; if (!m || !s) return null;
    const a = readMask(); let n = 0, x0 = m.width, y0 = m.height, x1 = 0, y1 = 0;
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (a[y * m.width + x]) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (!n) return null;
    const k = s.W / m.width;
    return { mw: m.width, mh: m.height, sd: signedDistance(a, m.width, m.height).map((v) => v * k), box: { x: x0 * k, y: y0 * k, w: (x1 - x0 + 1) * k, h: (y1 - y0 + 1) * k } };
  }, [rev, size]);   // eslint-disable-line react-hooks/exhaustive-deps

  /** What the model sees with Zoom in: the selection with room around it. */
  const rectFor = (): Rect | null => {
    if (!zoom || !sel || !size) return null;
    const { W, H } = size, b = sel.box; const pad = Math.max(b.w, b.h) * 0.45 + 32; let w = Math.max(b.w + pad * 2, W * 0.2), h = Math.max(b.h + pad * 2, H * 0.2);
    const ar = Math.min(2, Math.max(0.5, w / h)); if (w / h < ar) w = h * ar; else h = w / ar;
    w = Math.min(W, w); h = Math.min(H, h); const x = Math.min(W - w, Math.max(0, b.x + b.w / 2 - w / 2)), y = Math.min(H - h, Math.max(0, b.y + b.h / 2 - h / 2));
    const r = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    return r.w * r.h > W * H * 0.8 ? null : r;
  };
  const rect = rectFor();
  const inW = rect?.w ?? size?.W ?? 1, inH = rect?.h ?? size?.H ?? 1;
  // edit models need about 0.5 MP or more: a small picture is worked on at 1 MP
  const planned = (() => { if (!model || !size) return null; try { const own = { width: inW, height: inH }; return resolveSize(outSize.custom ? { purpose: 'custom', ...outSize.custom } : outSize.mp ? { purpose: 'match', mp: outSize.mp } : rect ? { purpose: 'match', mp: Math.max(1, Math.min(2, (size.W * size.H) / 1e6)) } : inW * inH < 0.8e6 ? { purpose: 'match', mp: 1 } : { purpose: 'same' }, { aspect: '16:9', mp: 1, seconds: 5 }, own, sizeInfo(model).step); } catch { return null; } })();

  /* ---------- generate ---------- */
  const generate = async () => {
    if (!model || !src.current || !size) return; setErr('');
    if (!sel) return setErr('Select the part to change first: paint it, or draw around it.');
    if (!prompt.trim()) return setErr('Say what should change.');
    let picture = source; const r = rect;
    if (r) {
      setBusy('Cutting out the part…');
      try { const c = mk(r.w, r.h); g2(c).drawImage(src.current, -r.x, -r.y); const made = await api.areaCrop(await b64Of(c), source); if (!made.ok) throw new Error(made.error); picture = made.assetId; } catch (e) { setBusy(''); return setErr((e as Error).message); }
      setBusy('');
    }
    const tag = (id: string) => (id === 'this' ? '<Picture 1>' : refs.includes(id) ? `<Picture ${refs.indexOf(id) + 2}>` : undefined);
    const text = resolveMentions(prompt, tag, () => undefined) + (keep ? String.fromCharCode(10, 10) + KEEP : '');
    const ps = model.slots.find((s) => s.type === 'text' && s.role === 'prompt')!;
    const mine = vals[model.id] ?? {}, pics = [picture, ...refs];
    let values: Record<string, unknown> = { ...valuesOfDraft(model, { profileId: model.id, values: { ...mine }, inputs: {}, title: '' }), [ps.id]: text };
    for (const s of imageSlots(model)) { const take = pics.splice(0, s.type === 'image_list' ? s.max : 1); if (take.length) values[s.id] = s.type === 'image_list' ? take : take[0]; }
    const det = model.slots.find((s) => s.type === 'enum' && s.numbers && Object.values(s.numbers).includes('long_side'));
    if (det && det.type === 'enum' && mine[det.id] === undefined) values[det.id] = Object.keys(det.numbers!).find((k) => det.numbers![k] === 'long_side');
    if (sizeInfo(model).ok && planned) values = withSize(values, planned);
    const add: Result[] = [];
    for (let i = 0; i < count; i++) {
      const q = await api.generate(model.id, { ...values, __area: sess.key, ...(model.slots.some((s) => s.role === 'seed') ? { seed: typeof mine.seed === 'number' ? mine.seed + i : Math.floor(Math.random() * 2 ** 31) } : {}) }, undefined, undefined, { ignoreWarnings: true });
      if (!q.ok) { setErr(q.error); break; }
      add.push({ job: q.job.id, state: 'queued', rect: r });
    }
    if (add.length) setResults((l) => [...l, ...add]);
  };
  /** The LLM writes the prompt for this model from what is asked; the old text can be brought back. */
  const enhance = async () => {
    if (!model || !prompt.trim()) return; setWriting(true); setErr('');
    try {
      const idea = resolveMentions(prompt, (id) => (id === 'this' ? '<Picture 1>' : refs.includes(id) ? `<Picture ${refs.indexOf(id) + 2}>` : undefined), () => undefined);
      const r = await api.llmEnhance({ profileId: model.id, idea, inputs: [{ n: 1, role: 'the picture to edit', name: nameOf(source) }, ...refs.map((x, i) => ({ n: i + 2, role: 'reference picture', name: nameOf(x) }))] });
      if (!r.ok) { if (r.error !== 'Cancelled') setErr(r.error); } else { setBefore(prompt); setPrompt(r.prompt); }
    } catch (e) { setErr((e as Error).message); }
    setWriting(false);
  };
  const running = results.filter((r) => r.state === 'queued' || r.state === 'running').length;
  useEffect(() => { if (sess.running !== running) { sess.running = running; areaChanged(); } }, [running]);   // eslint-disable-line react-hooks/exhaustive-deps
  // remembered as a draft, so a closed tab or the next start of the app brings it back
  useEffect(() => {
    if (!size || !mask.current) return;
    const t = setTimeout(() => { void b64Of(mask.current!).then((m) => { const d = { key: sess.key, assetId: req.assetId, open: true, updated: Date.now(), source, mask: m, settings: st, prompt, keep, refs, profileId, zoom, out: outSize, values: vals, results: results.map(({ pct: _p, ...r }) => r), cur }; sess.draft = d; if (alive.current && (prompt.trim() || results.length || sel)) putDraft(d); }).catch(() => {}); }, 500);
    return () => clearTimeout(t);
  }, [size, rev, st, prompt, keep, refs, profileId, zoom, outSize, vals, results.map((r) => r.job + r.state + (r.asset ?? '')).join(), cur]);   // eslint-disable-line react-hooks/exhaustive-deps
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const a = api.onJob((j) => setResults((l) => l.map((x) => (x.job !== j.id ? x : j.status === 'done' && j.outputs[0] ? { ...x, state: 'done', asset: j.outputs[0].assetId } : j.status === 'failed' || j.status === 'cancelled' ? { ...x, state: 'failed', error: j.error ?? 'Cancelled' } : { ...x, state: j.status === 'running' ? 'running' : 'queued' }))));
    const b = api.onProgress((id, f) => setResults((l) => l.map((x) => (x.job === id ? { ...x, pct: f } : x))));
    return () => { a(); b(); };
  }, []);
  // the first finished result shows by itself
  useEffect(() => { if (cur) return; const d = results.find((r) => r.state === 'done' && r.asset); if (d) { setCur(d.asset!); setView('result'); } }, [results, cur]);

  /* ---------- line up and blend ---------- */
  const editPic = useRef<{ id: string; c: HTMLCanvasElement } | null>(null);
  const lined = useRef<{ key: string; c: HTMLCanvasElement; field: Float32Array; fw: number; fh: number; o3: Float32Array; e3: Float32Array; fsd: Float32Array; fk: number } | null>(null);
  const shown = useRef<HTMLCanvasElement | null>(null);   // the blended preview
  const [tick, setTick] = useState(0);
  const curRes = results.find((r) => r.asset === cur);
  const keyNow = () => [cur, rev, st.dx, st.dy].join('|');
  const prep = async (): Promise<boolean> => {
    if (!cur || !src.current || !size || !sel) return false;
    if (editPic.current?.id !== cur) editPic.current = { id: cur, c: await pictureOf(cur) };
    const { W, H } = size, R = curRes?.rect ?? { x: 0, y: 0, w: W, h: H };
    const key = keyNow(); if (lined.current?.key === key) return true;
    const k = Math.min(1, 420 / Math.max(R.w, R.h)), w = Math.max(16, Math.round(R.w * k)), h = Math.max(16, Math.round(R.h * k));
    const part = mk(R.w, R.h); g2(part).drawImage(src.current, -R.x, -R.y);
    const small = (c: HTMLCanvasElement) => { const s = mk(w, h); const g = g2(s); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h); return lumaAt(g.getImageData(0, 0, w, h).data, w, h, w, h); };
    const sdAt = (px: number, py: number) => sel.sd[Math.min(sel.mh - 1, Math.floor((py / H) * sel.mh)) * sel.mw + Math.min(sel.mw - 1, Math.floor((px / W) * sel.mw))]!;
    // look only outside the selection, most at what lies near it
    const wt = new Float32Array(w * h), reach = Math.max(R.w, R.h) * 0.25, near = Math.max(4, Math.max(R.w, R.h) * 0.012);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = sdAt(R.x + ((x + 0.5) / w) * R.w, R.y + ((y + 0.5) / h) * R.h); wt[y * w + x] = s < near ? 0 : 0.12 + 0.88 * Math.exp(-((s / reach) ** 2)); }
    const a = small(part), b = small(editPic.current.c);
    let shift = align(a, b, wt.map((x) => (x > 0 ? 1 : 0)), w, h); shift = align(a, b, wt, w, h, shift);
    const p = placeOf(shift, R.w, R.h);
    const c = mk(W, H), g = g2(c); g.drawImage(src.current, 0, 0); g.save(); g.beginPath(); g.rect(R.x, R.y, R.w, R.h); g.clip(); g.imageSmoothingQuality = 'high'; g.drawImage(editPic.current.c, R.x + p.x + st.dx, R.y + p.y + st.dy, p.w, p.h); g.restore();
    const fk = Math.min(1, 320 / Math.max(W, H)), fw = Math.max(8, Math.round(W * fk)), fh = Math.max(8, Math.round(H * fk));
    const o3 = rgbAt(srcData.current!.data, W, H, fw, fh), e3 = rgbAt(g.getImageData(0, 0, W, H).data, W, H, fw, fh);
    const fsd = new Float32Array(fw * fh); for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) fsd[y * fw + x] = sdAt(((x + 0.5) / fw) * W, ((y + 0.5) / fh) * H) * fk;
    const field = colourField(o3, e3, fsd, fw, fh, Math.max(6, Math.round(Math.max(fw, fh) * 0.045)));
    lined.current = { key, c, field, fw, fh, o3, e3, fsd, fk };
    return true;
  };
  const blendAt = (scale: number) => {
    const l = lined.current; if (!l || !src.current || !size || !sel) return null;
    const W = Math.round(size.W * scale), H = Math.round(size.H * scale);
    const at = (c: HTMLCanvasElement) => { if (scale === 1) return g2(c).getImageData(0, 0, W, H).data; const s = mk(W, H); const g = g2(s); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, W, H); return g.getImageData(0, 0, W, H).data; };
    const r = blend({ orig: at(src.current), edit: at(l.c), W, H, sd: sel.sd, mw: sel.mw, mh: sel.mh, grow: st.grow, feather: st.feather, opacity: st.opacity, match: st.match, field: l.field, fw: l.fw, fh: l.fh });
    const c = mk(W, H); const im = g2(c).createImageData(W, H); im.data.set(r.out); g2(c).putImageData(im, 0, 0); return { c, box: r.box };
  };
  useEffect(() => {
    if (!cur || !size || !sel) { shown.current = null; setTick((t) => t + 1); return; }
    let live = true;
    const t = setTimeout(() => { void (async () => {
      try {
        if (lined.current?.key !== keyNow()) setBusy('Fitting the edit in…');
        await new Promise((r) => setTimeout(r, 10));
        const ok = await prep(); if (!live) return; setBusy('');
        const l = lined.current; if (l) setCut(spill(l.o3, l.e3, l.field, l.fsd, l.fw * l.fh, st.grow * l.fk, Math.max(2, 0.012 * Math.max(l.fw, l.fh))));
        shown.current = ok ? blendAt(Math.min(1, 1500 / Math.max(size.W, size.H)))?.c ?? null : null; setTick((x) => x + 1);
      } catch (e) { if (live) { setBusy(''); setErr((e as Error).message); } }
    })(); }, 90);
    return () => { live = false; clearTimeout(t); };
  }, [cur, rev, size, st]);   // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!cur || !size) return; setBusy('Making the picture…'); setErr('');
    await new Promise((r) => setTimeout(r, 20));
    try {
      await prep(); const full = blendAt(1); if (!full?.box) throw new Error('Nothing changed yet.');
      if (req.onPatch) {
        const b = full.box, w = b.x1 - b.x0, h = b.y1 - b.y0, c = mk(w, h), g = g2(c);
        const im = g2(full.c).getImageData(b.x0, b.y0, w, h), o = g2(src.current!).getImageData(b.x0, b.y0, w, h).data;
        for (let i = 0; i < w * h; i++) if (im.data[i * 4] === o[i * 4] && im.data[i * 4 + 1] === o[i * 4 + 1] && im.data[i * 4 + 2] === o[i * 4 + 2]) im.data[i * 4 + 3] = 0;   // only what changed
        g.putImageData(im, 0, 0); if (req.onPatch(c, b.x0, b.y0)) { setBusy(''); onClose(true); return; }
      }
      const m = mask.current!; const rec: AreaRecord = { source, edit: cur, mask: await b64Of(m), settings: st, prompt, keep, rect: curRes?.rect ?? null, refs, profileId, zoom, out: outSize, values: vals[profileId] };
      const r = await api.areaSave(await b64Of(full.c), rec); setBusy('');
      if (!r.ok) return setErr(r.error);
      notify('The picture with the changed part is on the canvas, next to the original.'); sess.req.onDone?.(r.assetId); onClose(true);
    } catch (e) { setBusy(''); setErr((e as Error).message); }
  };

  /* ---------- viewport ---------- */
  const wrap = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const vp = useRef({ z: 1, x: 0, y: 0, fit: true });
  const ix = useRef<{ mode: 'pan' | 'size' | Tool; x: number; y: number; px: number; py: number; pts: P[] } | null>(null);
  const hover = useRef<P | null>(null), space = useRef(false);
  const [, redraw] = useState(0);
  const toPic = (e: { clientX: number; clientY: number }): P => { const r = cv.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - vp.current.x) / vp.current.z, y: (e.clientY - r.top - vp.current.y) / vp.current.z }; };
  const painting = tool === 'brush' || tool === 'eraser', maxBrush = size ? Math.round(Math.min(size.W, size.H) * 0.5) : 500;
  const draw = () => {
    const c = cv.current, w = wrap.current, s = size; if (!c || !w || !s || !src.current || w.clientWidth < 40 || w.clientHeight < 40) return;   // not shown now
    const dpr = window.devicePixelRatio || 1, vw = w.clientWidth, vh = w.clientHeight; if (c.width !== Math.round(vw * dpr) || c.height !== Math.round(vh * dpr)) { c.width = Math.round(vw * dpr); c.height = Math.round(vh * dpr); }
    const v = vp.current; if (v.fit) { v.z = Math.min((vw - 32) / s.W, (vh - 32) / s.H); v.x = (vw - s.W * v.z) / 2; v.y = (vh - s.H * v.z) / 2; }
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, vw, vh); g.imageSmoothingQuality = 'high'; g.imageSmoothingEnabled = v.z < 2;
    const V = hold ? 'orig' : view;
    g.drawImage(src.current, v.x, v.y, s.W * v.z, s.H * v.z);
    if (V === 'result' && shown.current) g.drawImage(shown.current, v.x, v.y, s.W * v.z, s.H * v.z);
    else if (V === 'edit' && editPic.current && cur) { const q = curRes?.rect ?? { x: 0, y: 0, w: s.W, h: s.H }; g.drawImage(editPic.current.c, v.x + q.x * v.z, v.y + q.y * v.z, q.w * v.z, q.h * v.z); }
    if (!hold && V !== 'edit' && mask.current && !(shown.current && V === 'result')) {   // the selection, as a coral veil
      const m = mk(mask.current.width, mask.current.height), mg = m.getContext('2d')!; mg.drawImage(mask.current, 0, 0); mg.globalCompositeOperation = 'source-in'; mg.fillStyle = 'rgba(255,107,74,.5)'; mg.fillRect(0, 0, m.width, m.height);
      g.drawImage(m, v.x, v.y, s.W * v.z, s.H * v.z);
    }
    if (!hold && rect) { g.setLineDash([7, 5]); g.lineWidth = 1.5; g.strokeStyle = '#FFD27A'; g.strokeRect(v.x + rect.x * v.z, v.y + rect.y * v.z, rect.w * v.z, rect.h * v.z); g.setLineDash([]); }
    const i = ix.current;
    if (i && i.mode !== 'pan' && i.mode !== 'size' && i.mode !== 'brush' && i.mode !== 'eraser' && i.pts.length) {
      const X = (p: P) => v.x + p.x * v.z, Y = (p: P) => v.y + p.y * v.z; const a = i.pts[0]!, b = i.pts.at(-1)!;
      g.beginPath();
      if (i.mode === 'lasso') i.pts.forEach((p, k) => (k ? g.lineTo(X(p), Y(p)) : g.moveTo(X(p), Y(p))));
      else if (i.mode === 'box') g.rect(X(a), Y(a), (b.x - a.x) * v.z, (b.y - a.y) * v.z);
      else g.ellipse((X(a) + X(b)) / 2, (Y(a) + Y(b)) / 2, Math.abs(X(b) - X(a)) / 2, Math.abs(Y(b) - Y(a)) / 2, 0, 0, Math.PI * 2);
      g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke(); g.setLineDash([5, 5]); g.strokeStyle = '#111'; g.stroke(); g.setLineDash([]);
    }
    if (i?.mode === 'size') {   // the size, while it is being dragged
      const q = { x: v.x + i.pts[0]!.x * v.z, y: v.y + i.pts[0]!.y * v.z }, bx = q.x - 95, by = q.y + Math.max(24, (brush / 2) * v.z + 16);
      g.fillStyle = 'rgba(15,27,45,.88)'; g.beginPath(); g.roundRect(bx, by, 190, 30, 9); g.fill(); g.fillStyle = 'rgba(255,255,255,.22)'; g.beginPath(); g.roundRect(bx + 10, by + 12, 110, 6, 3); g.fill();
      g.fillStyle = '#FF6B4A'; g.beginPath(); g.roundRect(bx + 10, by + 12, Math.max(6, 110 * Math.min(1, brush / maxBrush)), 6, 3); g.fill(); g.fillStyle = '#fff'; g.font = '600 12px "JetBrains Mono Variable", monospace'; g.textBaseline = 'middle'; g.fillText(`${brush} px`, bx + 130, by + 16);
    }
    if (hover.current && painting && !space.current) { g.beginPath(); g.arc(v.x + hover.current.x * v.z, v.y + hover.current.y * v.z, Math.max(2, (brush / 2) * v.z), 0, Math.PI * 2); g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 0.75; g.strokeStyle = '#111'; g.stroke(); }
  };
  useEffect(() => { draw(); });
  useEffect(() => { const w = wrap.current; if (!w) return; const ro = new ResizeObserver(() => redraw((n) => n + 1)); ro.observe(w); return () => ro.disconnect(); }, []);
  const dab = (a: P, b: P) => { const m = mask.current!, k = m.width / size!.W, g = g2(m); g.globalCompositeOperation = erase ? 'destination-out' : 'source-over'; g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, brush * k); g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(a.x * k, a.y * k); g.lineTo(b.x * k + 0.01, b.y * k); g.stroke(); g.globalCompositeOperation = 'source-over'; };
  const down = (e: React.PointerEvent) => {
    if (!size) return; try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* no active pointer */ }
    const p = toPic(e);
    if (e.button === 1 || space.current) { ix.current = { mode: 'pan', x: e.clientX, y: e.clientY, px: vp.current.x, py: vp.current.y, pts: [] }; return; }
    if (e.button !== 0) return;
    if (painting && e.shiftKey) { ix.current = { mode: 'size', x: e.clientX, y: brush, px: 0, py: 0, pts: [p] }; return; }   // Shift and drag sideways: brush size, as in Sketch
    if (view !== 'orig' && shown.current) setView('orig');   // painting: show the selection on the picture
    ix.current = { mode: tool, x: 0, y: 0, px: p.x, py: p.y, pts: [p] };
    if (painting) { dab(p, p); draw(); }
  };
  const move = (e: React.PointerEvent) => {
    if (!size) return; const p = toPic(e); hover.current = p; const i = ix.current;
    if (!i) { draw(); return; }
    if (i.mode === 'pan') { vp.current = { ...vp.current, fit: false, x: i.px + e.clientX - i.x, y: i.py + e.clientY - i.y }; draw(); return; }
    if (i.mode === 'size') { hover.current = i.pts[0]!; setBrush(Math.max(4, Math.min(maxBrush, Math.round(i.y + ((e.clientX - i.x) * 0.8) / vp.current.z)))); return; }
    if (i.mode === 'brush' || i.mode === 'eraser') { dab(i.pts.at(-1)!, p); i.pts.push(p); draw(); return; }
    if (i.mode === 'lasso') { i.pts.push(p); draw(); return; }
    // Shift: square or circle, Alt: from the centre (as in Sketch)
    const o = { x: i.px, y: i.py }; let dx = p.x - o.x, dy = p.y - o.y; if (e.shiftKey) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
    i.pts = [e.altKey ? { x: o.x - dx, y: o.y - dy } : o, { x: o.x + dx, y: o.y + dy }]; draw();
  };
  const up = () => {
    const i = ix.current; ix.current = null; if (!i || i.mode === 'pan' || i.mode === 'size' || !size) return;
    const m = mask.current!, k = m.width / size.W, g = g2(m); g.globalCompositeOperation = erase ? 'destination-out' : 'source-over'; g.fillStyle = '#fff';
    const a = i.pts[0]!, b = i.pts.at(-1)!;
    if (i.mode === 'lasso' && i.pts.length > 2) { g.beginPath(); i.pts.forEach((p, n) => (n ? g.lineTo(p.x * k, p.y * k) : g.moveTo(p.x * k, p.y * k))); g.closePath(); g.fill(); }
    else if (i.mode === 'box' && i.pts.length > 1) g.fillRect(Math.min(a.x, b.x) * k, Math.min(a.y, b.y) * k, Math.abs(b.x - a.x) * k, Math.abs(b.y - a.y) * k);
    else if (i.mode === 'ellipse' && i.pts.length > 1) { g.beginPath(); g.ellipse(((a.x + b.x) / 2) * k, ((a.y + b.y) / 2) * k, (Math.abs(b.x - a.x) / 2) * k, (Math.abs(b.y - a.y) / 2) * k, 0, 0, Math.PI * 2); g.fill(); }
    g.globalCompositeOperation = 'source-over'; remember(); setRev((r) => r + 1);
  };
  useEffect(() => {
    const el = cv.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.shiftKey || e.altKey) { setBrush((b) => Math.max(4, Math.round(b * ((e.deltaY || e.deltaX) < 0 ? 1.15 : 1 / 1.15)))); return; }
      const v = vp.current, r = el.getBoundingClientRect(), z = Math.min(16, Math.max(0.05, v.z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))), cx = e.clientX - r.left, cy = e.clientY - r.top;
      vp.current = { fit: false, z, x: cx - ((cx - v.x) / v.z) * z, y: cy - ((cy - v.y) / v.z) * z }; draw();
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  });
  const zoomTo = (z: number) => { const w = wrap.current; if (!w) return; const v = vp.current, cx = w.clientWidth / 2, cy = w.clientHeight / 2; vp.current = { fit: false, z, x: cx - ((cx - v.x) / v.z) * z, y: cy - ((cy - v.y) / v.z) * z }; redraw((n) => n + 1); };
  const fit = () => { vp.current.fit = true; redraw((n) => n + 1); };
  const clear = () => setAll((a) => new Uint8Array(a.length)), all = () => setAll((a) => new Uint8Array(a.length).fill(1)), invert = () => setAll((a) => a.map((x) => (x ? 0 : 1)));
  sess.ctl = { step, canUndo: () => history.current.at > 0, canRedo: () => history.current.at < history.current.list.length - 1 };
  useEffect(() => {
    if (!active) return;
    const dn = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; if (!sess.el.isConnected || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || document.querySelector('.dscrim, .dmenu, .dpop, .mPicker')) return;
      const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
      if (e.code === 'Space') { space.current = true; e.preventDefault(); return; }
      if (ctrl) { const f = ({ a: all, d: clear, '0': fit, '1': () => zoomTo(1), i: invert } as Record<string, () => void>)[k]; if (f) { e.preventDefault(); e.stopPropagation(); f(); } return; }
      if (e.altKey) return;
      if (k === '[' || k === ']') { e.preventDefault(); setBrush((b) => Math.max(4, Math.min(maxBrush, Math.round(b * (k === ']' ? 1.2 : 1 / 1.2))))); return; }
      const tl = TOOLS.find((x) => x.key.toLowerCase() === k)?.id; if (tl) { e.preventDefault(); e.stopPropagation(); setTool(tl); } else if (k === 'x') { e.stopPropagation(); setMinus((v) => !v); }
    };
    const upk = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false; };
    window.addEventListener('keydown', dn, true); window.addEventListener('keyup', upk, true); return () => { window.removeEventListener('keydown', dn, true); window.removeEventListener('keyup', upk, true); };
  });
  useEffect(() => { if (!pop) return; const f = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.skPop')) setPop(null); }; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setPop(null); }; window.addEventListener('pointerdown', f, true); window.addEventListener('keydown', k); return () => { window.removeEventListener('pointerdown', f, true); window.removeEventListener('keydown', k); }; }, [pop]);
  void tick;

  const num = (label: string, key: keyof Settings, min: number, max: number, unit: string, k = 1, title?: string) => (
    <label className="eaNum" title={title}><span>{label}</span><input type="range" min={min} max={max} step={1} value={st[key] * k} onChange={(e) => { const v = Number(e.target.value) / k; setSt((s) => ({ ...s, [key]: v })); if (view !== 'result' && cur) setView('result'); }} /><input className="inp mono" type="number" min={min} max={max} step={1} aria-label={label} value={Math.round(st[key] * k * 100) / 100} onChange={(e) => setSt((s) => ({ ...s, [key]: (Number(e.target.value) || 0) / k }))} /><i>{unit}</i></label>
  );
  const side = size ? Math.min(size.W, size.H) : 1000;
  const maxRefs = model ? imageSlots(model).reduce((n, s) => n + (s.type === 'image_list' ? s.max : 1), 0) - 1 : 0;
  const info = TOOLS.find((t) => t.id === tool)!;
  const sizeRow = <label className="skOpt"><span>Size</span><input type="range" min={4} max={maxBrush} value={brush} aria-label="Brush size" onChange={(e) => setBrush(Number(e.target.value))} /><input className="inp mono" type="number" min={4} max={maxBrush} value={brush} aria-label="Brush size value" onChange={(e) => setBrush(Math.max(4, Math.min(maxBrush, Number(e.target.value) || 4)))} /><em>px</em></label>;
  const addSeg = <Seg size="sm" label="Selecting" value={minus ? 'minus' : 'plus'} onChange={(v) => setMinus(v === 'minus')} options={[{ value: 'plus', label: 'Add', icon: 'plus' }, { value: 'minus', label: 'Remove', icon: 'minus', title: 'X switches' }]} />;
  return (
    <div className="eaRoot noPeek" aria-label="Edit area">
      <div className="eaMain">
        <nav className="skTools" aria-label="Selection tools">
          {TOOLS.map((t) => <button key={t.id} type="button" className={tool === t.id ? 'on' : ''} aria-pressed={tool === t.id} aria-label={t.label} title={`${t.label} (${t.key})`} onClick={() => setTool(t.id)} onContextMenu={(e) => { e.preventDefault(); setTool(t.id); const r = e.currentTarget.getBoundingClientRect(); setPop({ x: r.right + 6, y: r.top }); }}><Icon name={t.icon} size={19} /></button>)}
          <span className="sp" />
          <button type="button" aria-label="Undo the selection step" title="Undo the selection step (Ctrl+Z)" disabled={history.current.at <= 0} onClick={() => step(-1)}><Icon name="undo" size={18} /></button>
          <button type="button" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={history.current.at >= history.current.list.length - 1} onClick={() => step(1)}><Icon name="redo" size={18} /></button>
        </nav>
        <div className="eaView" ref={wrap}>
          <canvas ref={cv} style={{ cursor: painting ? 'none' : 'crosshair' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { hover.current = null; draw(); }} onContextMenu={(e) => { e.preventDefault(); setPop({ x: e.clientX, y: e.clientY }); }} />
          {!size && !err && <div className="eaWait"><Spinner /> Opening the picture…</div>}
          {busy && <div className="eaWait"><Spinner /> {busy}</div>}
          {cur && <div className="eaCompare"><Seg size="sm" label="Show" value={view} onChange={setView} options={[{ value: 'result', label: 'Result' }, { value: 'orig', label: 'Original + selection' }, { value: 'edit', label: "Model's whole edit" }]} /><Button size="sm" title="Hold to see the original" onPointerDown={() => setHold(true)} onPointerUp={() => setHold(false)} onPointerLeave={() => setHold(false)}>Hold: original</Button></div>}
        </div>
        <aside className="eaSide">
          {err && <Notice tone="bad">{err}</Notice>}
          <span className="lbl">What should change there</span>
          <MentionBox live rows={4} place="form" value={prompt} onSave={setPrompt} onCtrlEnter={() => void generate()} placeholder="e.g. Make the jacket red. Type @ to point at this picture or a reference."
            known={{ this: { asset: source, label: 'This picture' }, ...Object.fromEntries(refs.map((r) => [r, { asset: r, label: nameOf(r) }])) }} cands={[{ id: 'this', asset: source, label: 'This picture', n: 1 }, ...refs.map((r, i) => ({ id: r, asset: r, label: nameOf(r), n: i + 2, sub: 'Reference' }))]} />
          <div className="row" title={KEEP}><Toggle on={keep} label="Ask to keep everything else the same" onChange={setKeep} /><span className="small">Ask to keep everything else the same</span></div>
          <div className="row"><Button size="sm" icon="wand" disabled={writing || !prompt.trim() || !model} title="The LLM writes the prompt for this model, following its guide" onClick={() => void enhance()}>{writing ? 'Writing…' : 'Enhance'}</Button>{before !== null && <Button size="sm" kind="quiet" icon="undo" onClick={() => { setPrompt(before); setBefore(null); }}>My text</Button>}</div>
          {maxRefs > 0 && <><span className="lbl">References <span className="faint">up to {maxRefs}; @ in the prompt points at one</span></span><div className="row wrap" style={{ alignItems: 'flex-end' }}>{refs.map((r, i) => <div key={r} data-peek={r}><Tile src={thumbUrl(r)} badge={String(i + 2)} onRemove={() => setRefs(refs.filter((x) => x !== r))}><PrepInput id={r} selected={selected} onReplace={(n) => { setRefs((l) => l.map((x) => (x === r ? n : x))); setPrompt((t) => t.split(`@[${r}]`).join(`@[${n}]`)); }} /></Tile></div>)}
            {refs.length < maxRefs && <AddSource kinds={['image']} max={maxRefs - refs.length} selected={selected} exclude={[source, ...refs]} className="tile add" what="Add reference pictures for the edit." onPick={(p) => setRefs((l) => [...new Set([...l, ...p])].slice(0, maxRefs))}><Icon name="plus" size="s" /><span>Reference</span></AddSource>}</div></>}
          {models.length > 1 && <label className="field"><span className="lbl">Model</span><select className="selc" value={model?.id} onChange={(e) => setProfileId(e.target.value)}>{models.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>}
          <div className="row" title="The model sees only the selection with some room around it, at full detail. Good for faces and small things."><Toggle on={zoom} label="Zoom in" onChange={setZoom} /><span className="small">Zoom in on the selection</span>{zoom && sel && !rect && <span className="xs faint">(the selection is already most of the picture)</span>}</div>
          {model && sizeInfo(model).ok && <SizeRow label="Model works at" ratio={inW / inH} step={sizeInfo(model).step} value={outSize} onChange={setOutSize} />}
          {planned && <span className="xs faint mono">{'→'} {planned.w}×{planned.h} · {planned.mp.toFixed(2)} MP, fitted back to {inW}×{inH}</span>}
          {model && <StepSettings key={model.id} profile={model} foldKey="areaSettings" note="for this edit only" values={vals[model.id] ?? {}} onChange={(k, v) => setVals((x) => ({ ...x, [model.id]: { ...(x[model.id] ?? {}), [k]: v } }))} onReset={() => setVals((x) => ({ ...x, [model.id]: {} }))} />}
          {!model && <Notice tone="warn">No image-edit model is turned on (Settings › ComfyUI).</Notice>}
          <div className="row"><Stepper value={count} onChange={setCount} label="Results" max={8} /><Button kind="primary" icon="create" style={{ flex: 1 }} disabled={!model || !size} onClick={() => void generate()}>{running ? `Generate more (${running} running)` : 'Generate'}</Button></div>
          {results.length > 0 && <><span className="lbl">Results</span><div className="eaResults">
            {results.map((r) => <button key={r.job} type="button" className={'eaRes' + (r.asset && r.asset === cur ? ' on' : '')} disabled={!r.asset} title={r.error ?? (r.asset ? 'Use this result' : '')} onClick={() => { setCur(r.asset!); setView('result'); }}>{r.asset ? <img src={thumbUrl(r.asset)} alt="" /> : r.state === 'failed' ? <Icon name="warn" /> : <span className="small">{r.state === 'running' ? `${Math.round((r.pct ?? 0) * 100)}%` : 'Queued'}</span>}</button>)}
          </div></>}
          {cur && <div className="eaAdjust">
            <div className="row"><span className="lbl">How it blends in</span><span className="sp" style={{ flex: 1 }} /><Button size="sm" kind="quiet" icon="undo" title="Soft edge, grow, strength, colour and nudge back to what this picture started with" onClick={() => setSt({ grow: 0, feather: defFeather(side), opacity: 1, match: 1, dx: 0, dy: 0 })}>Defaults</Button></div>
            {num('Soft edge', 'feather', 1, Math.round(side * 0.15), 'px')}
            {num('Grow', 'grow', -Math.round(side * 0.08), Math.round(side * 0.15), 'px', 1, 'Makes the selection larger or smaller')}
            {num('Strength', 'opacity', 0, 100, '%', 100)}
            {num('Match colour', 'match', 0, 100, '%', 100, 'Takes out the colour and light difference measured around the selection')}
            <div className="row"><span className="small" style={{ width: 78 }}>Nudge</span><span className="xs faint">x</span><input className="inp mono" type="number" step={1} style={{ width: 62 }} aria-label="Nudge x" value={st.dx} onChange={(e) => setSt({ ...st, dx: Number(e.target.value) || 0 })} /><span className="xs faint">y</span><input className="inp mono" type="number" step={1} style={{ width: 62 }} aria-label="Nudge y" value={st.dy} onChange={(e) => setSt({ ...st, dy: Number(e.target.value) || 0 })} /><span className="xs faint">px (lined up by itself)</span></div>
            {cut > 0.18 && <Notice tone="warn"><span>The edit also changed what lies right outside the selection ({Math.round(cut * 100)}% of its border), so something may be cut off.</span><Button size="sm" onClick={() => setSt((s) => ({ ...s, grow: s.grow + Math.round(side * 0.025) }))}>Grow the selection</Button></Notice>}
            <Button kind="primary" icon="check" disabled={!!busy || !sel} onClick={() => void save()}>{req.onPatch ? 'Put it on a new layer' : 'Keep this'}</Button>
            <span className="xs faint">{req.onPatch ? 'Only the changed part.' : 'A new picture next to the original; pixels outside the selection stay as they are. Open Edit area on it again to change any of this.'}</span>
          </div>}
        </aside>
      </div>
      <footer className="skBar" aria-label="Tool options">
        <span className="skHint" title={info.hint}><b>{info.label}</b><span className="faint"> · {info.hint}</span></span><span className="sp" />
        {painting && sizeRow}{tool !== 'eraser' && addSeg}
        <span className="skSep v" /><Button size="sm" kind="quiet" title="Ctrl+A" onClick={all}>Select all</Button><Button size="sm" kind="quiet" title="Ctrl+I" onClick={invert}>Invert</Button><Button size="sm" kind="quiet" title="Ctrl+D" onClick={clear}>Clear</Button>
        <span className="skSep v" /><IconButton size="sm" icon="minus" label="Zoom out" onClick={() => zoomTo(vp.current.z / 1.25)} /><button type="button" className="skZoom mono" title="Zoom to 100% (Ctrl+1)" onClick={() => zoomTo(1)}>{Math.round(vp.current.z * 100)}%</button><IconButton size="sm" icon="plus" label="Zoom in" onClick={() => zoomTo(vp.current.z * 1.25)} /><IconButton size="sm" icon="fit" label="Fit in the window (Ctrl+0)" onClick={fit} />
      </footer>
      {pop && active && createPortal(<div className="skPop" style={{ left: Math.min(pop.x, window.innerWidth - 300), top: Math.min(pop.y, window.innerHeight - 240) }} role="dialog" aria-label={`${info.label} options`} onContextMenu={(e) => e.preventDefault()}>
        <div className="skPopH"><Icon name={info.icon} size={15} /><b>{info.label}</b><span className="sp" /><span className="mono xs faint">{info.key}</span></div>
        <div className="skPopS">{painting && sizeRow}{tool !== 'eraser' && <div className="skPopRow">{addSeg}</div>}{!painting && <span className="xs faint">{info.hint}</span>}</div>
        <div className="skPopF"><Button size="sm" kind="quiet" icon="marquee" onClick={() => { all(); setPop(null); }}>Select all</Button><Button size="sm" kind="quiet" onClick={() => { invert(); setPop(null); }}>Invert</Button><Button size="sm" kind="quiet" onClick={() => { clear(); setPop(null); }}>Clear</Button><Button size="sm" kind="quiet" icon="fit" onClick={() => { fit(); setPop(null); }}>Fit</Button></div>
      </div>, document.body)}
    </div>
  );
}
