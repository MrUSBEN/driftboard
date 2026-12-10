/* Continuity: a run of clips (the timeline, or a selection on the canvas), one by one. What was measured is kept in the project, so opening it again shows
   everything at once; only new clips need a check. Every fix makes a copy, says what changed, and can be undone at any time. */
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { C, api, thumbUrl } from './shared.tsx';
import { Button, Dialog, IconButton, Notice, Seg, Spinner, InfoTip } from './ui/ui.tsx';
import { Icon } from './ui/Icon.tsx';
import type { ClipCut, DriftNums, DriftRow, LookReq } from '../main/api.ts';

/** What the continuity popup works on: clips in playing order, as the film shows them (source seconds start..end). On the timeline each item carries its clip id so a fix can swap the clip in place. */
export interface ContinuityReq {
  title: string;
  items: (ClipCut & { clipId?: string })[];
  /** timeline: give the clip another source of the same length (its place, trims and links stay) */
  replace?: (clipId: string, assetId: string) => Promise<string | false | void> | string | false | void;
  /** timeline: add a cross-dissolve between two neighbouring clips */
  dissolve?: (leftClipId: string, rightClipId: string) => void;
  /** timeline: even out the sound at a join; deltaDb = this clip's start minus the previous clip's end (positive = louder) */
  setAudio?: (clipId: string, prevClipId: string, deltaDb: number) => void;
}
export const openContinuity = (r: ContinuityReq) => window.dispatchEvent(new CustomEvent('driftboard-continuity', { detail: r }));

type Item = ContinuityReq['items'][number];
type Fixed = { ok: true; assetId: string } | { ok: false; error: string };
type Problem = DriftRow['problems'][number];
const PROBLEM: Record<Problem, string> = { drift: 'Light or colour differs', start: 'Exposure settles during the first moments', join: 'The join with the clip before jumps', soft: 'The join is softer than the clip before', audio: 'The sound changes loudness at the join', flash: 'A short flash or flicker inside the clip' };
const cut = (x: Item): ClipCut => ({ assetId: x.assetId, start: x.start, end: x.end });
const signed = (n: number, unit = '') => `${n > 0 ? '+' : ''}${n}${unit}`;

/** Before and after on top of each other, with a line to drag between them. */
function Compare({ before, after, busy, tags = ['Before', 'After'] }: { before: string; after: string; busy?: boolean; tags?: [string, string] }) {
  const [x, setX] = useState(0.5); const box = useRef<HTMLDivElement>(null); const on = useRef(false);
  const go = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); setX(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))); };
  return (
    <div ref={box} className="cmpBox" role="slider" aria-label="Compare before and after" aria-valuenow={Math.round(x * 100)} tabIndex={0} title="Drag the line. Double-click puts it in the middle."
      onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setX((v) => Math.max(0, Math.min(1, v + (e.key === 'ArrowLeft' ? -0.02 : 0.02)))); } }}
      onPointerDown={(e) => { on.current = true; e.currentTarget.setPointerCapture(e.pointerId); go(e); }} onPointerMove={(e) => { if (on.current) go(e); }} onPointerUp={() => { on.current = false; }} onPointerCancel={() => { on.current = false; }} onDoubleClick={() => setX(0.5)}>
      <img src={after} alt="After" draggable={false} /><img src={before} alt="Before" draggable={false} style={{ clipPath: `inset(0 ${(1 - x) * 100}% 0 0)` }} />
      <i className="cmpLine" style={{ left: `${x * 100}%` }}><b /></i><span className="cmpTag l">{tags[0]}</span><span className="cmpTag r">{tags[1]}{busy && <Spinner />}</span>
    </div>
  );
}

/** The newest answer for what is asked now: while one is being made, only the last question waits. */
function useLatest<T>(key: string | null, ask: () => Promise<T>): { v: T | null; busy: boolean } {
  const [v, setV] = useState<T | null>(null), [busy, setBusy] = useState(false);
  const st = useRef<{ now: string | null; next: (() => Promise<T>) | null; nextKey: string | null; live: boolean }>({ now: null, next: null, nextKey: null, live: true });
  useEffect(() => { st.current.live = true; return () => { st.current.live = false; }; }, []);
  useEffect(() => {
    const s = st.current; if (key === null) { setV(null); return; }
    s.next = ask; s.nextKey = key; if (s.now !== null) return;
    const pump = async () => {
      while (s.next && s.live) { const f = s.next; s.now = s.nextKey; s.next = null; setBusy(true); try { const x = await f(); if (s.live) setV(x); } catch { /* the next question tries again */ } }
      s.now = null; if (s.live) setBusy(false);
    };
    void pump();
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { v, busy };
}

interface Mark { from: number; to: number; label: string; go?: () => void }
/** Frames of a clip: drag to look at another one. Behind it its brightness; on it where something was found. */
function SeekBar({ n, pos, onPos, fps, curve, range, marks, band, label }: { n: number; pos: number; onPos: (f: number) => void; fps: number; curve?: number[]; range?: [number, number]; marks?: Mark[]; /** what is measured */ band?: [number, number]; label: string }) {
  const box = useRef<HTMLDivElement>(null), on = useRef(false), from = useRef(0); const [tip, setTip] = useState(''); const last = Math.max(1, n - 1), pct = (f: number) => `${(Math.max(0, Math.min(last, f)) / last) * 100}%`;
  const go = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); onPos(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))) * last)); };
  const [lo, hi] = range ?? [0, 255];
  /** The mark under the pointer (the narrowest, when they lie over each other). */
  const markAt = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(), x = e.clientX - r.left; return (marks ?? []).filter((m) => { const a = (m.from / last) * r.width - 6, b = (Math.max(m.from, m.to) / last) * r.width + 6; return x >= a && x <= b; }).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]; };
  return (
    <div className="seekWrap">
      <div ref={box} className="seekBar" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={last} aria-valuenow={pos} tabIndex={0} title={tip}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); onPos(Math.max(0, Math.min(last, pos + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 12 : 1)))); } }}
        onPointerDown={(e) => { on.current = true; from.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); if (!markAt(e)) go(e); }} onPointerMove={(e) => { if (on.current) { if (Math.abs(e.clientX - from.current) > 3 || !markAt(e)) go(e); } else setTip(markAt(e)?.label ?? ''); }} onPointerUp={(e) => { if (on.current && Math.abs(e.clientX - from.current) <= 3) { const m = markAt(e); if (m) (m.go ?? (() => onPos(m.from)))(); } on.current = false; }} onPointerCancel={() => { on.current = false; }}>
        {band && <i className="seekBand" style={{ left: pct(band[0]), width: `${(Math.max(1, band[1] - band[0]) / last) * 100}%` }} title="What is measured" />}
        {curve && curve.length > 1 && <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden><polyline vectorEffect="non-scaling-stroke" points={curve.map((y, k) => `${(k / (curve.length - 1)) * 100},${94 - ((y - lo) / Math.max(1, hi - lo)) * 88}`).join(' ')} /></svg>}
        {marks?.map((m, k) => <i key={k} className="seekMark" style={{ left: pct(m.from), width: m.to > m.from ? `max(8px, ${((m.to - m.from) / last) * 100}%)` : undefined }} title={m.label} />)}
        <i className="seekPos" style={{ left: pct(pos) }} />
      </div>
      <span className="mono xs">{(pos / fps).toFixed(2)} s</span>
    </div>
  );
}

interface Adj { to: number; measure: 'join' | 'whole'; reach: 'whole' | 'fade'; light: number; color: number; fadeSec: number; refAt?: number; manual: { brightness: number; contrast: number; saturation: number; warmth: number; tint: number } }
const NONE = { brightness: 0, contrast: 0, saturation: 0, warmth: 0, tint: 0 };
type ViewId = 'look' | 'join' | 'applied' | `flash${number}`;

/** One clip: what can be seen of each problem and fix, with the other side of it beside it. */
function ClipView({ i, items, rows, lens, refIndex, busy, onLook, onJoin, onFlash }: { i: number; items: Item[]; rows: DriftRow[]; lens: number[]; refIndex: number; busy: boolean; onLook: (r: LookReq, replaces: boolean) => void; onJoin: () => void; onFlash: (f: { from: number; to: number }[]) => void }) {
  const it = items[i]!, row = rows[i], fps = row?.fps ?? 24, n = lens[i] ?? 1, fl = (row?.flashes ?? []).map((f) => ({ ...f, a: f.from - row!.from, b: f.to - row!.from })).filter((f) => f.b >= 0 && f.a < n);
  // a clip adjusted here before starts from the version before that, with the same settings, so it can be fine-tuned without piling up
  const prev = row?.fix?.op === 'lookMatch' && row.history.length ? row.fix : null, base = prev ? row!.history.at(-1)! : it.assetId;
  const start = (): Adj => ({ to: refIndex, measure: row?.problems.includes('join') && !row.problems.includes('drift') ? 'join' : 'whole', reach: 'whole', light: 1, color: 1, fadeSec: 2, manual: NONE });
  const [a, setA] = useState<Adj>(() => {
    const d = start(); if (!prev || typeof prev.light !== 'number') return d;
    const to = prev.ref === undefined ? -1 : items.findIndex((x, k) => k !== i && x.assetId === prev.ref);
    return { to: to < 0 && prev.ref !== undefined ? d.to : to, measure: prev.measure === 'join' ? 'join' : 'whole', reach: prev.whole === false ? 'fade' : 'whole', light: prev.light, color: Number(prev.color ?? 1), fadeSec: Number(prev.fadeSec ?? 2), refAt: typeof prev.refAt === 'number' ? prev.refAt : undefined, manual: { ...NONE, ...(prev.manual as Partial<Adj['manual']> | undefined) } };
  });
  const views: { value: ViewId; label: string }[] = [
    { value: 'look', label: 'Light & colour' },
    ...(i > 0 ? [{ value: 'join' as const, label: row?.problems.includes('start') ? 'Join & start' : 'Join' }] : []),
    ...fl.map((_, k) => ({ value: `flash${k}` as const, label: fl.length > 1 ? `Flash ${k + 1}` : 'Flash' })),
    ...(row?.history.length ? [{ value: 'applied' as const, label: 'Original → now' }] : []),
  ];
  const [viewS, setViewS] = useState<ViewId>(() => (row?.history.length ? 'applied' : row?.problems.includes('flash') && !row.problems.includes('drift') && !row.problems.includes('join') ? 'flash0' : row && (row.problems.includes('join') || row.problems.includes('start')) && !row.problems.includes('drift') ? 'join' : 'look'));
  const view = views.some((v) => v.value === viewS) ? viewS : 'look', fk = view.startsWith('flash') ? fl[Number(view.slice(5))] : undefined;
  const set = (p: Partial<Adj>) => setA((x) => ({ ...x, ...p })), hand = (p: Partial<Adj['manual']>) => setA((x) => ({ ...x, manual: { ...x.manual, ...p } }));
  const side: LookReq['side'] = a.to === i - 1 ? 'prev' : a.to === i + 1 ? 'next' : 'other', near = side !== 'other' && a.to >= 0;

  /* ---------- the left side: the clip this one is held against ---------- */
  const left = view === 'look' ? a.to : fk ? i : i > 0 ? i - 1 : i + 1 < items.length ? i + 1 : -1, ln = left >= 0 ? lens[left] ?? 1 : 1, lfps = rows[left]?.fps ?? 24;
  const homeL = view === 'look' ? (side === 'next' ? 0 : side === 'prev' ? ln - 1 : Math.floor(ln / 2)) : fk ? Math.max(0, fk.a - 4) : left === i + 1 ? 0 : ln - 1;
  const homeR = view === 'look' ? (side === 'next' ? n - 1 : side === 'prev' ? 0 : Math.floor(n / 2)) : fk ? Math.round((fk.a + fk.b) / 2) : 0;
  const [pos, setPos] = useState<{ l?: number; r?: number }>({});
  const lf = Math.max(0, Math.min(ln - 1, pos.l ?? homeL)), rf = Math.max(0, Math.min(n - 1, pos.r ?? homeR));
  const show = (v: ViewId, p: { l?: number; r?: number } = {}) => { setViewS(v); setPos(p); };

  const req: LookReq = { clip: { ...cut(it), assetId: base }, ref: a.to >= 0 && items[a.to] ? cut(items[a.to]!) : undefined, side, measure: near ? a.measure : 'whole', light: a.to < 0 ? 0 : a.light, color: a.to < 0 ? 0 : a.color, refAt: a.to >= 0 ? a.refAt : undefined, manual: a.manual, whole: a.reach === 'whole' || !near, fadeSec: a.fadeSec };
  const at = rf / Math.max(1, n - 1), orig = row?.history[0];
  const L = useLatest(left >= 0 ? `${items[left]!.assetId}|${items[left]!.start}|${lf}` : null, () => api.clipFrame(cut(items[left]!), lf));
  const R = useLatest(JSON.stringify([view, rf, it.assetId, view === 'look' ? req : 0]), async (): Promise<{ ok: true; before: string; after: string } | { ok: false; error: string }> => {
    if (view === 'look') return api.lookPreview({ ...req, at });
    if (view === 'join') return api.fixPreview(cut(it), { prev: cut(items[i - 1]!) }, rf);
    if (fk) return api.fixPreview(cut(it), { flashes: [{ from: fk.from, to: fk.to }] }, rf);
    const [b, c] = await Promise.all([api.clipFrame({ ...cut(it), assetId: orig! }, rf), api.clipFrame(cut(it), rf)]);
    return b.ok && c.ok ? { ok: true, before: b.pic, after: c.pic } : { ok: false, error: !b.ok ? b.error : !c.ok ? c.error : '' };
  });
  const err = R.v && !R.v.ok ? R.v.error : L.v && !L.v.ok ? L.v.error : '';
  const none = a.to < 0 && Object.values(a.manual).every((x) => !x);

  /* ---------- marks ---------- */
  const marks = (k: number): Mark[] => {
    const r = rows[k], m = lens[k] ?? 1; if (!r) return []; const here = k === i, out: Mark[] = [];
    if (here && i > 0) {
      if (r.problems.includes('start')) out.push({ from: 0, to: Math.min(12, m - 1), label: 'The exposure settles here', go: () => show('join', { r: 4 }) });
      if (r.problems.includes('join') || r.problems.includes('soft')) out.push({ from: 0, to: 0, label: r.problems.includes('join') ? 'The join with the clip before jumps here' : 'Softer than the clip before', go: () => show('join') });
      else if (r.problems.includes('audio')) out.push({ from: 0, to: 0, label: 'The sound changes loudness here' });
    }
    (r.flashes ?? []).forEach((f, q) => { const x = f.from - r.from, y = f.to - r.from; if (y >= 0 && x < m) out.push({ from: x, to: y, label: `A flash (${f.peak > 0 ? '+' : ''}${f.peak})`, go: here ? () => show(`flash${q}`) : undefined }); });
    const nx = rows[k + 1]; if (nx && (nx.problems.includes('join') || nx.problems.includes('start'))) out.push({ from: m - 1, to: m - 1, label: `The join into clip ${k + 2} jumps` });
    return out;
  };
  const lc = left >= 0 ? rows[left]?.curve : undefined, rc = row?.curve, both = [...(lc ?? []), ...(rc ?? [])];
  const range: [number, number] = both.length ? (() => { const lo = Math.min(...both), hi = Math.max(...both), pad = Math.max(0, (40 - (hi - lo)) / 2); return [lo - pad, hi + pad]; })() : [0, 255];
  const join = req.measure === 'join' && near;
  const bandR: [number, number] | undefined = view !== 'look' ? undefined : !join ? [0, n - 1] : side === 'prev' ? [0, Math.min(24, n - 1)] : [Math.max(0, n - 25), n - 1];
  const bandL: [number, number] | undefined = view !== 'look' ? undefined : a.refAt !== undefined ? [Math.max(0, a.refAt - 12), Math.min(ln - 1, a.refAt + 12)] : !join ? [0, ln - 1] : side === 'prev' ? [Math.max(0, ln - 25), ln - 1] : [0, Math.min(24, ln - 1)];
  const slide = (label: string, value: number, min: number, max: number, on: (v: number) => void, title?: string, unit = '') => <label className="adjRow" title={title} onDoubleClick={() => on(min < 0 ? 0 : max)}><span>{label}</span><input type="range" min={min} max={max} step={1} value={value} aria-label={label} onChange={(e) => on(Number(e.target.value))} /><input className="inp mono" type="number" min={min} max={max} value={value} aria-label={`${label} value`} onChange={(e) => on(Math.max(min, Math.min(max, Number(e.target.value) || 0)))} /><i>{unit}</i></label>;

  return (
    <div className="lookPanel">
      <div className="row wrap"><Seg size="sm" label="What to compare" value={view} onChange={(v) => show(v)} options={views} /><span className="xs faint">{view === 'look' ? 'This clip adjusted, against its target' : view === 'join' ? 'The start stepped onto the end of the clip before, fading out over 2 s; quick flicker in the first second smoothed' : fk ? 'The flash pulled back to the clip\'s steady level' : 'The clip as it was made, against all fixes so far'}</span></div>
      <div className="lookTwo">
        <figure><figcaption>{left < 0 ? 'No target: by hand only' : view === 'look' ? `Clip ${left + 1}: the target` : fk ? `Clip ${i + 1}: just before the flash` : `Clip ${left + 1}${left < i ? ', the one before' : ', the one after'}`}</figcaption>
          {L.v?.ok && left >= 0 ? <img src={L.v.pic} alt="" /> : <div className="lookNone">{left >= 0 && L.busy && <Spinner />}</div>}
          {left >= 0 && <SeekBar label="Moment of the clip on the left" n={ln} pos={lf} fps={lfps} curve={lc} range={range} band={bandL} marks={marks(left).map((m) => ({ ...m, go: undefined }))} onPos={(l) => setPos((p) => ({ ...p, l }))} />}
          {view === 'look' && a.to >= 0 && <div className="row"><Button size="sm" kind="quiet" title="Measure the target on about a second around the frame shown here" onClick={() => set({ refAt: lf })}>Match to this moment</Button>{a.refAt !== undefined && <Button size="sm" kind="quiet" icon="x" onClick={() => set({ refAt: undefined })}>around {(a.refAt / lfps).toFixed(1)} s</Button>}</div>}
        </figure>
        <figure><figcaption>Clip {i + 1}: drag the line for before and after</figcaption>
          {R.v?.ok ? <Compare before={R.v.before} after={R.v.after} busy={R.busy} tags={view === 'applied' ? ['Original', 'Now'] : ['Before', 'After']} /> : <div className="lookNone">{R.busy && <Spinner />}</div>}
          <SeekBar label="Moment of this clip" n={n} pos={rf} fps={fps} curve={rc} range={range} band={bandR} marks={marks(i)} onPos={(r) => setPos((p) => ({ ...p, r }))} />
          {(pos.l !== undefined || pos.r !== undefined) && <div className="row"><Button size="sm" kind="quiet" onClick={() => setPos({})}>Back to where it was found</Button></div>}
        </figure>
      </div>
      {err && <Notice tone="bad">{err}</Notice>}
      {view === 'join' && <div className="row"><span style={{ flex: 1 }}><InfoTip>The preview is worked out; the applied result gets one more correction pass.</InfoTip></span><Button kind="primary" size="sm" icon="check" disabled={busy} onClick={onJoin}>Smooth the join</Button></div>}
      {fk && <div className="row"><span className="xs faint" style={{ flex: 1 }}>{(fk.a / fps).toFixed(2)} to {(fk.b / fps).toFixed(2)} s, {fk.peak > 0 ? '+' : ''}{fk.peak} levels</span>{fl.length > 1 && <Button size="sm" disabled={busy} onClick={() => onFlash(fl.map((f) => ({ from: f.from, to: f.to })))}>Smooth all {fl.length}</Button>}<Button kind="primary" size="sm" icon="check" disabled={busy} onClick={() => onFlash([{ from: fk.from, to: fk.to }])}>Smooth this flash</Button></div>}
      {view === 'look' && <>
        <div className="row wrap">
          <label className="row"><span className="lbl">Match to</span><select className="selc" style={{ width: 'auto' }} value={a.to} disabled={busy} onChange={(e) => { set({ to: Number(e.target.value), refAt: undefined }); setPos((p) => ({ r: p.r })); }}>
            {items.map((_, k) => (k === i ? null : <option key={k} value={k}>Clip {k + 1}{k === i - 1 ? ' (the one before)' : k === i + 1 ? ' (the one after)' : ''}</option>))}<option value={-1}>Nothing: by hand only</option></select></label>
          {near && <label className="row"><span className="lbl">Measured on</span><Seg size="sm" label="Measured on" value={a.measure} onChange={(v) => set({ measure: v })} options={[{ value: 'whole', label: 'Whole clips', title: 'All of this clip against all of the other' }, { value: 'join', label: 'The join', title: 'About a second on both sides of the cut' }]} /></label>}
          {near && <label className="row"><span className="lbl">Changes</span><Seg size="sm" label="Changes" value={a.reach} onChange={(v) => set({ reach: v })} options={[{ value: 'whole', label: 'Whole clip' }, { value: 'fade', label: 'Fade out' }]} /></label>}
          {near && a.reach === 'fade' && <label className="row"><input className="inp mono" type="number" min={0.2} max={10} step={0.5} style={{ width: 64 }} value={a.fadeSec} aria-label="Fade length in seconds" onChange={(e) => set({ fadeSec: Math.max(0.2, Number(e.target.value) || 2) })} /><span className="xs faint">s from the join; the rest stays, so the whole-clip numbers hardly move</span></label>}
        </div>
        <div className="adjTwo">
          <div><b className="xs">Match</b>
            {slide('Brightness', Math.round(a.light * 100), 0, 100, (v) => set({ light: v / 100 }), 'How far blacks, middle and whites (brightness and contrast) are moved to the target', '%')}
            {slide('Colour', Math.round(a.color * 100), 0, 100, (v) => set({ color: v / 100 }), 'How far the colour cast and the colour strength are moved to the target', '%')}</div>
          <div><b className="xs">By hand, on top</b>
            {slide('Brightness', a.manual.brightness, -100, 100, (v) => hand({ brightness: v }))}{slide('Contrast', a.manual.contrast, -100, 100, (v) => hand({ contrast: v }))}{slide('Saturation', a.manual.saturation, -100, 100, (v) => hand({ saturation: v }))}
            {slide('Warmth', a.manual.warmth, -100, 100, (v) => hand({ warmth: v }), 'Left: cooler, right: warmer')}{slide('Tint', a.manual.tint, -100, 100, (v) => hand({ tint: v }), 'Left: greener, right: more magenta')}</div>
        </div>
        <div className="row"><span className="xs faint" style={{ flex: 1 }}>{prev ? 'Changes the adjustment this clip already has (it starts from the clip before that).' : 'Only so far: a different scene is not pulled apart. The original stays; the fixed copy takes its place here.'}</span>
          <Button size="sm" kind="quiet" icon="undo" onClick={() => setA(start())}>Defaults</Button><Button size="sm" kind="primary" icon="check" disabled={busy || none} onClick={() => onLook(req, !!prev)}>{prev ? 'Apply the change' : 'Apply'}</Button></div>
      </>}
    </div>
  );
}

/** Measured values of a clip, now and (after a fix) before. */
function Numbers({ r }: { r: DriftRow }) {
  const n = r.now, w = r.was; if (!n) return null;
  const line = (label: string, get: (x: DriftNums) => number | undefined, unit: string, limit: number, note?: string) => {
    const a = get(n), b = w ? get(w) : undefined; if (a === undefined) return null;
    const changed = b !== undefined && Math.abs(b - a) >= 0.1;
    return <tr key={label} className={Math.abs(a) > limit ? 'bad' : ''}><td>{label}</td><td className="mono">{changed && <><s>{signed(b, unit)}</s> <span className="faint">{'→'}</span> </>}<b>{signed(a, unit)}</b></td><td className="xs faint">{note ?? ''}</td></tr>;
  };
  const vs = r.ref ? `against clip ${r.ref}` : '';
  return <table className="contNums"><tbody>
    {r.ref && line('Brightness', (x) => x.brightnessPct, ' %', 8, vs)}{r.ref && line('Contrast', (x) => x.contrastPct, ' %', 999, vs)}{r.ref && line('Colour strength', (x) => x.saturationPct, ' %', 8, vs)}{r.ref && line('Colour cast', (x) => x.cast, '', 5, vs)}
    {line('Join: brightness', (x) => x.seamBrightness, '', 6, 'step at the cut, levels of 255')}{line('Join: colour', (x) => x.seamColor, '', 5, 'step at the cut')}{line('Start', (x) => x.startShiftPct, ' %', 8, 'exposure during the first half second')}{line('Sound at the join', (x) => x.audioJumpDb, ' dB', 3)}
  </tbody></table>;
}

/** Mounted once in the app. */
const OP: Record<string, string> = { seamMatchManual: 'Join smoothed', smoothFlash: 'Flash smoothed', colorMatch: 'Colour matched', lookMatch: 'Light & colour' };
export function ContinuityHost() {
  const { assets } = useContext(C);
  const [req, setReq] = useState<ContinuityReq | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [rows, setRows] = useState<DriftRow[]>([]);
  const [ref, setRefS] = useState<'prev' | 'first' | number>('prev');
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(''), [doing, setDoing] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const stop = useRef(false), busyRef = useRef(''); busyRef.current = busy;
  const live = useRef({ items, ref }); live.current = { items, ref };
  const close = useCallback(() => { if (!busyRef.current) setReq(null); }, []);

  const load = async (list: Item[], to: typeof ref) => { const r = await api.driftCheck(list.map(cut), { ref: to }); if (r.ok) { setRows(r.rows); return r.rows; } setErr(r.error); return []; };
  /** Measure these clips, one after the other (only what is not known, unless `again`). */
  const check = async (list: Item[], which: number[], again = false, to = live.current.ref) => {
    stop.current = false; setErr('');
    for (const i of which) {
      if (stop.current) break;
      setDoing(i); setBusy(`Measuring clip ${i + 1}…`);
      const r = await api.driftCheck(list.map(cut), { measure: [i], again, ref: to });
      if (r.ok) setRows(r.rows); else { setErr(r.error); break; }
    }
    setDoing(null); setBusy('');
  };
  useEffect(() => {
    const f = (e: Event) => { const d = (e as CustomEvent<ContinuityReq>).detail; setReq(d); setItems(d.items); setRows([]); setErr(''); setBusy(''); setSel(0); setRefS('prev'); void load(d.items, 'prev').then((rs) => { const k = rs.findIndex((r) => r.flags.length); if (k > 0) setSel(k); }); };
    window.addEventListener('driftboard-continuity', f); return () => window.removeEventListener('driftboard-continuity', f);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!req) return null;

  const onTimeline = !!req.replace, place = !onTimeline;
  const setRef = (v: typeof ref) => { setRefS(v); void load(items, v); };
  const unchecked = rows.filter((r) => !r.measured).map((r) => r.index - 1);
  const i = Math.min(sel, items.length - 1), row = rows[i], it = items[i];
  /** Swap clip k to another version (on the timeline too). */
  const swap = async (cur: Item[], k: number, assetId: string): Promise<Item[]> => {
    const x = cur[k]!; if (assetId === x.assetId) return cur;
    if (req.replace && x.clipId && (await req.replace(x.clipId, assetId)) === false) throw new Error('The clip is no longer on the timeline.');
    return cur.map((y, n) => (n === k ? { ...y, assetId } : y));
  };
  const run = async (k: number, label: string, make: (x: Item) => Promise<Fixed>) => {
    setBusy(label); setErr('');
    try {
      const r = await make(items[k]!); if (!r.ok) { setBusy(''); return setErr(r.error); }
      const next = await swap(items, k, r.assetId); setItems(next);
      await check(next, [k]);
    } catch (e) { setErr((e as Error).message); }
    setBusy('');
  };
  /** Show another version of a clip. All versions stay, so any of them can be chosen again. */
  const backTo = async (cur: Item[], k: number, assetId: string) => { await api.libraryTrash([assetId], false); return swap(cur, k, assetId); };
  const toVersion = async (k: number, h: string | undefined) => { if (!h) return; setBusy(`Changing clip ${k + 1}…`); try { const next = await backTo(items, k, h); setItems(next); await load(next, ref); await check(next, [k]); } catch (e) { setErr((e as Error).message); } setBusy(''); };
  const undoAll = async () => { setBusy('Undoing every fix…'); let cur = items; try { for (const r of rows) if (r.history.length) cur = await backTo(cur, r.index - 1, r.history[0]!); } catch (e) { setErr((e as Error).message); } setItems(cur); await load(cur, ref); setBusy(''); };
  const joins = rows.filter((r) => r.index > 1 && r.problems.some((p) => p === 'join' || p === 'start'));
  const fixJoins = async () => {
    let cur = items; const done: number[] = [];
    try { for (const r of joins) { const k = r.index - 1; setBusy(`Smoothing the join into clip ${r.index}…`); const x = await api.seamMatch(cut(cur[k]!), cut(cur[k - 1]!), { place }); if (x.ok) { cur = await swap(cur, k, x.assetId); done.push(k); } } } catch (e) { setErr((e as Error).message); }
    setItems(cur); await check(cur, done);
  };
  // frames each clip shows: known once measured, else from its length
  const lens = items.map((x, k) => rows[k]?.curve?.length ?? Math.max(1, Math.round(((x.end ?? (assets.get(x.assetId)?.duration_ms ?? 1000) / 1000) - (x.start ?? 0)) * (rows[k]?.fps ?? assets.get(x.assetId)?.fps ?? 24))));
  const refIndex = ref === 'prev' ? (i > 0 ? i - 1 : 1) : ref === 'first' ? (i === 0 ? 1 : 0) : ref === i ? (i > 0 ? i - 1 : 1) : ref;
  const btn = (label: string, title: string, go: () => void) => <Button key={label} size="sm" disabled={!!busy} title={title} onClick={go}>{label}</Button>;

  return (
    <Dialog title={req.title} icon="chart" width={Math.min(1320, window.innerWidth - 48)} onClose={close}>
      <div className="contWrap">
        <div className="contTop">
          <label className="row"><span className="lbl">Compare with</span><select className="selc" style={{ width: 'auto' }} value={String(ref)} onChange={(e) => setRef(e.target.value === 'prev' || e.target.value === 'first' ? e.target.value : Number(e.target.value))}><option value="prev">the clip before</option><option value="first">clip 1</option>{items.slice(1).map((_, k) => <option key={k} value={k + 1}>clip {k + 2}</option>)}</select></label>
          <span className="sp" />
          {busy ? <><Spinner /><span className="small">{busy}</span>{doing !== null && <Button size="sm" kind="quiet" onClick={() => { stop.current = true; }}>Stop after this one</Button>}</>
            : <>{unchecked.length > 0 && <Button size="sm" kind="primary" onClick={() => void check(items, unchecked)}>{unchecked.length === items.length ? 'Check all clips' : `Check the ${unchecked.length} new`}</Button>}
              {unchecked.length < items.length && <Button size="sm" kind="quiet" title="Measure every clip again" onClick={() => void check(items, items.map((_, k) => k), true)}>Check all again</Button>}
              <Button size="sm" disabled={!joins.length} title="Smooth every join that jumps (the rest of each clip, and its colour, stays)" onClick={() => void fixJoins()}>Fix all joins</Button>
              {rows.some((r) => r.history.length) && <Button size="sm" title="Every clip as it was before any fix. The fixed versions stay and can be chosen again." onClick={() => void undoAll()}>Undo all fixes</Button>}</>}
        </div>
        {err && <Notice tone="bad">{err}</Notice>}
        <div className="contMain">
          <div className="contList" role="listbox" aria-label="Clips">
            {items.map((x, k) => { const r = rows[k]; return (
              <button key={k} type="button" role="option" aria-selected={k === i} className={'contItem' + (k === i ? ' on' : '')} onClick={() => setSel(k)}>
                <img src={thumbUrl(x.assetId)} alt="" /><span className="t"><b>Clip {k + 1}</b>{r?.history.length ? <span className="xs faint"> fixed{r.history.length > 1 ? ` ×${r.history.length}` : ''}</span> : null}
                  <span className="xs st">{doing === k ? 'Measuring…' : !r?.measured ? 'Not checked' : r.flags.length ? <span className="w">{r.problems.length} to look at</span> : <span className="ok">Looks consistent</span>}</span></span>
                {doing === k ? <Spinner /> : r?.measured && (r.flags.length ? <Icon name="warn" size={14} /> : <Icon name="check" size={14} />)}
              </button>); })}
          </div>
          {it && <div className="contDetail">
            <div className="row"><IconButton size="sm" icon="back" label="The clip before" disabled={i === 0} onClick={() => setSel(i - 1)} /><h3 style={{ margin: 0 }}>Clip {i + 1}</h3><IconButton size="sm" icon="chevR" label="The clip after" disabled={i >= items.length - 1} onClick={() => setSel(i + 1)} /><span className="sp" />
              <Button size="sm" kind={row?.measured ? 'quiet' : 'primary'} disabled={!!busy} onClick={() => void check(items, [i], true)}>{row?.measured ? 'Check this clip again' : 'Check this clip'}</Button>
              {!!row?.history.length && <Button size="sm" icon="undo" disabled={!!busy} title="The version from before the last fix" onClick={() => void toVersion(i, row.history.at(-1))}>Undo fix</Button>}</div>
            {row && row.versions.length > 1 && <div className="row wrap contVer"><span className="lbl">Versions</span>{row.versions.map((v, k) => { const from = row.versions.findIndex((x) => x.assetId === v.parent); return <Button key={v.assetId} size="sm" on={v.assetId === it.assetId} disabled={!!busy} title={v.op ? `${OP[v.op] ?? v.op}, made from ${from <= 0 ? 'the original' : `version ${from}`}${v.at ? `, ${new Date(v.at).toLocaleString()}` : ''}` : 'The clip as it was made'} onClick={() => void toVersion(i, v.assetId)}>{v.op ? `${k} · ${OP[v.op] ?? v.op}` : 'Original'}</Button>; })}</div>}
            {row?.measured && <div className="contInfo">
              <Numbers r={row} /><div className="contProb">
              {row.flags.length === 0 ? <div className="note row" style={{ gap: 5, color: 'var(--ok)' }}><Icon name="check" size="s" />Looks consistent</div> : row.problems.map((p) => <div key={p} className="small" style={{ color: 'var(--warn)' }}>{PROBLEM[p]}{p === 'soft' ? '. Make it again from a sharper input (Prepare › Enhance) or with held frames.' : p === 'drift' ? '. Often this is the story\'s own light; match only what you did not intend.' : ''}</div>)}
              <div className="row wrap">
                {row.problems.includes('audio') && req.setAudio && it.clipId && items[i - 1]?.clipId && row.now?.audioJumpDb !== undefined && btn('Even out the sound', 'Lowers the louder side so the sound is the same level at the cut (the level of the clip on the timeline, nothing is re-encoded)', () => req.setAudio!(it.clipId!, items[i - 1]!.clipId!, row.now!.audioJumpDb!))}
                {i > 0 && req.dissolve && it.clipId && items[i - 1]?.clipId && btn('Add dissolve', 'A cross-dissolve hides a small jump at the cut (the export renders it)', () => req.dissolve!(items[i - 1]!.clipId!, it.clipId!))}
              </div></div></div>}
            <ClipView key={`${i}:${it.assetId}:${row?.measured}:${row?.history.length ?? 0}:${refIndex}`} i={i} items={items} rows={rows} lens={lens} refIndex={items[refIndex] ? refIndex : -1} busy={!!busy}
              onLook={(q) => void run(i, `Adjusting clip ${i + 1}…`, () => api.lookMatch(q, { place }))}
              onJoin={() => void run(i, `Smoothing the join into clip ${i + 1}…`, (x) => api.seamMatch(cut(x), cut(items[i - 1]!), { place }))}
              onFlash={(f) => void run(i, `Smoothing clip ${i + 1}…`, (x) => api.smoothFlashes(x.assetId, f, { place }))} />
          </div>}
        </div>
      </div>
    </Dialog>
  );
}
