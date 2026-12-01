/* Continuity: a run of clips (the timeline, or a selection on the canvas), one by one. What was measured is kept in the project, so opening it again shows
   everything at once; only new clips need a check. Every fix makes a copy, says what changed, and can be undone at any time. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, thumbUrl } from './shared.tsx';
import { Button, Dialog, IconButton, Notice, Seg, Spinner } from './ui/ui.tsx';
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
function Compare({ before, after, busy }: { before: string; after: string; busy?: boolean }) {
  const [x, setX] = useState(0.5); const box = useRef<HTMLDivElement>(null); const on = useRef(false);
  const go = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); setX(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))); };
  return (
    <div ref={box} className="cmpBox" role="slider" aria-label="Compare before and after" aria-valuenow={Math.round(x * 100)} tabIndex={0} title="Drag the line. Double-click puts it in the middle."
      onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setX((v) => Math.max(0, Math.min(1, v + (e.key === 'ArrowLeft' ? -0.02 : 0.02)))); } }}
      onPointerDown={(e) => { on.current = true; e.currentTarget.setPointerCapture(e.pointerId); go(e); }} onPointerMove={(e) => { if (on.current) go(e); }} onPointerUp={() => { on.current = false; }} onPointerCancel={() => { on.current = false; }} onDoubleClick={() => setX(0.5)}>
      <img src={after} alt="After" draggable={false} /><img src={before} alt="Before" draggable={false} style={{ clipPath: `inset(0 ${(1 - x) * 100}% 0 0)` }} />
      <i className="cmpLine" style={{ left: `${x * 100}%` }}><b /></i><span className="cmpTag l">Before</span><span className="cmpTag r">After{busy && <Spinner />}</span>
    </div>
  );
}

interface Adj { to: number; measure: 'join' | 'whole'; reach: 'whole' | 'fade'; light: number; color: number; fadeSec: number; manual: { brightness: number; contrast: number; saturation: number; warmth: number; tint: number } }
const NONE = { brightness: 0, contrast: 0, saturation: 0, warmth: 0, tint: 0 };

/** Light and colour of one clip: matched to another clip and / or set by hand, with the target beside it and a before / after line. */
function Adjust({ i, items, row, refIndex, busy, onApply }: { i: number; items: Item[]; row: DriftRow | undefined; refIndex: number; busy: boolean; onApply: (r: LookReq, replaces: boolean) => void }) {
  const it = items[i]!;
  // a clip adjusted here before starts from the version before that, with the same settings, so it can be fine-tuned without piling up
  const prev = row?.fix?.op === 'lookMatch' && row.history.length ? row.fix : null, base = prev ? row!.history.at(-1)! : it.assetId;
  const start = (): Adj => ({ to: refIndex, measure: row?.problems.includes('join') && !row.problems.includes('drift') ? 'join' : 'whole', reach: 'whole', light: 1, color: 1, fadeSec: 2, manual: NONE });
  const [a, setA] = useState<Adj>(() => {
    const d = start(); if (!prev || typeof prev.light !== 'number') return d;
    const to = prev.ref === undefined ? -1 : items.findIndex((x, k) => k !== i && x.assetId === prev.ref);
    return { to: to < 0 && prev.ref !== undefined ? d.to : to, measure: prev.measure === 'join' ? 'join' : 'whole', reach: prev.whole === false ? 'fade' : 'whole', light: prev.light, color: Number(prev.color ?? 1), fadeSec: Number(prev.fadeSec ?? 2), manual: { ...NONE, ...(prev.manual as Partial<Adj['manual']> | undefined) } };
  });
  const [at, setAt] = useState<number | undefined>(undefined);
  const [pic, setPic] = useState<{ ref: string | null; before: string; after: string } | null>(null);
  const [err, setErr] = useState(''), [load, setLoad] = useState(true);
  const set = (p: Partial<Adj>) => setA((x) => ({ ...x, ...p })), hand = (p: Partial<Adj['manual']>) => setA((x) => ({ ...x, manual: { ...x.manual, ...p } }));
  const side: LookReq['side'] = a.to === i - 1 ? 'prev' : a.to === i + 1 ? 'next' : 'other', near = side !== 'other' && a.to >= 0;
  const req: LookReq = { clip: { ...cut(it), assetId: base }, ref: a.to >= 0 && items[a.to] ? cut(items[a.to]!) : undefined, side, measure: near ? a.measure : 'whole', light: a.to < 0 ? 0 : a.light, color: a.to < 0 ? 0 : a.color, manual: a.manual, whole: a.reach === 'whole' || !near, fadeSec: a.fadeSec };
  const key = JSON.stringify([req, at]), n = useRef(0);
  useEffect(() => {
    const mine = ++n.current; setLoad(true);
    const t = setTimeout(() => { void api.lookPreview({ ...req, at }).then((r) => { if (mine !== n.current) return; setLoad(false); if (r.ok) { setPic(r); setErr(''); } else setErr(r.error); }).catch((e: Error) => { if (mine === n.current) { setLoad(false); setErr(e.message); } }); }, 180);
    return () => clearTimeout(t);
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const none = a.to < 0 && Object.values(a.manual).every((x) => !x);
  const slide = (label: string, value: number, min: number, max: number, on: (v: number) => void, title?: string, unit = '') => <label className="adjRow" title={title} onDoubleClick={() => on(min < 0 ? 0 : max)}><span>{label}</span><input type="range" min={min} max={max} step={1} value={value} aria-label={label} onChange={(e) => on(Number(e.target.value))} /><input className="inp mono" type="number" min={min} max={max} value={value} aria-label={`${label} value`} onChange={(e) => on(Math.max(min, Math.min(max, Number(e.target.value) || 0)))} /><i>{unit}</i></label>;
  return (
    <div className="lookPanel">
      <div className="lookTwo">
        <figure><figcaption>{a.to >= 0 ? `Clip ${a.to + 1}: the target` : 'No target: by hand only'}</figcaption>{pic?.ref ? <img src={pic.ref} alt="" /> : <div className="lookNone" />}</figure>
        <figure><figcaption>Clip {i + 1}: drag the line</figcaption>{pic ? <Compare before={pic.before} after={pic.after} busy={load} /> : <div className="lookNone">{load && <Spinner />}</div>}
          <label className="adjRow"><span className="faint">Look at</span><input type="range" min={0} max={100} value={at === undefined ? (side === 'next' ? 100 : side === 'prev' ? 0 : 50) : Math.round(at * 100)} aria-label="Which moment of the clip is shown" onChange={(e) => setAt(Number(e.target.value) / 100)} /><Button size="sm" kind="quiet" disabled={at === undefined} onClick={() => setAt(undefined)}>Where they meet</Button></label></figure>
      </div>
      {err && <Notice tone="bad">{err}</Notice>}
      <div className="row wrap">
        <label className="row"><span className="lbl">Match to</span><select className="selc" style={{ width: 'auto' }} value={a.to} disabled={busy} onChange={(e) => set({ to: Number(e.target.value) })}>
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
        <Button size="sm" kind="quiet" icon="undo" onClick={() => setA(start())}>Defaults</Button><Button size="sm" kind="primary" icon="check" disabled={busy || none} onClick={() => onApply(req, !!prev)}>{prev ? 'Apply the change' : 'Apply'}</Button></div>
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
export function ContinuityHost() {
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
  const run = async (k: number, label: string, make: (x: Item) => Promise<Fixed>, replaces = false) => {
    setBusy(label); setErr('');
    try {
      const old = items[k]!.assetId, r = await make(items[k]!); if (!r.ok) { setBusy(''); return setErr(r.error); }
      const next = await swap(items, k, r.assetId); setItems(next);
      if (replaces && old !== r.assetId && !next.some((x) => x.assetId === old)) await api.libraryTrash([old], true);   // the adjustment it takes the place of
      await check(next, [k]);
    } catch (e) { setErr((e as Error).message); }
    setBusy('');
  };
  /** Put back an earlier version of a clip; the fixed copy goes to the Trash. */
  const backTo = async (cur: Item[], k: number, assetId: string) => { const old = cur[k]!.assetId, next = await swap(cur, k, assetId); if (!next.some((x) => x.assetId === old)) await api.libraryTrash([old], true); return next; };
  const undo = async (k: number) => { const h = rows[k]?.history.at(-1); if (!h) return; setBusy(`Undoing the fix on clip ${k + 1}…`); try { const next = await backTo(items, k, h); setItems(next); await load(next, ref); } catch (e) { setErr((e as Error).message); } setBusy(''); };
  const undoAll = async () => { setBusy('Undoing every fix…'); let cur = items; try { for (const r of rows) if (r.history.length) cur = await backTo(cur, r.index - 1, r.history[0]!); } catch (e) { setErr((e as Error).message); } setItems(cur); await load(cur, ref); setBusy(''); };
  const joins = rows.filter((r) => r.index > 1 && r.problems.some((p) => p === 'join' || p === 'start'));
  const fixJoins = async () => {
    let cur = items; const done: number[] = [];
    try { for (const r of joins) { const k = r.index - 1; setBusy(`Smoothing the join into clip ${r.index}…`); const x = await api.seamMatch(cut(cur[k]!), cut(cur[k - 1]!), { place }); if (x.ok) { cur = await swap(cur, k, x.assetId); done.push(k); } } } catch (e) { setErr((e as Error).message); }
    setItems(cur); await check(cur, done);
  };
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
              {rows.some((r) => r.history.length) && <Button size="sm" title="Put back every clip as it was before any fix; the fixed copies go to the Trash" onClick={() => void undoAll()}>Undo all fixes</Button>}</>}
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
              {!!row?.history.length && <Button size="sm" icon="undo" disabled={!!busy} title="Put back the version from before the last fix; the fixed copy goes to the Trash" onClick={() => void undo(i)}>Undo fix</Button>}</div>
            {row?.measured && <div className="contInfo">
              <Numbers r={row} /><div className="contProb">
              {row.flags.length === 0 ? <div className="note row" style={{ gap: 5, color: 'var(--ok)' }}><Icon name="check" size="s" />Looks consistent</div> : row.problems.map((p) => <div key={p} className="small" style={{ color: 'var(--warn)' }}>{PROBLEM[p]}{p === 'soft' ? '. Make it again from a sharper input (Prepare › Enhance) or with held frames.' : p === 'drift' ? '. Often this is the story\'s own light; match only what you did not intend.' : ''}</div>)}
              <div className="row wrap">
                {i > 0 && btn('Smooth the join', 'The start of this clip steps to the end of the clip before it and fades back over 2 seconds; quick flicker in that first second is smoothed. Slower light changes stay.', () => void run(i, `Smoothing the join into clip ${i + 1}…`, (x) => api.seamMatch(cut(x), cut(items[i - 1]!), { place })))}
                {row.problems.includes('flash') && btn('Smooth the flash', 'Pulls the short flash back to the clip\'s steady level; the rest is left as it is', () => void run(i, `Smoothing the flash in clip ${i + 1}…`, (x) => api.smoothFlashes(x.assetId, row.flashes ?? [], { place })))}
                {row.problems.includes('audio') && req.setAudio && it.clipId && items[i - 1]?.clipId && row.now?.audioJumpDb !== undefined && btn('Even out the sound', 'Lowers the louder side so the sound is the same level at the cut (the level of the clip on the timeline, nothing is re-encoded)', () => req.setAudio!(it.clipId!, items[i - 1]!.clipId!, row.now!.audioJumpDb!))}
                {i > 0 && req.dissolve && it.clipId && items[i - 1]?.clipId && btn('Add dissolve', 'A cross-dissolve hides a small jump at the cut (the export renders it)', () => req.dissolve!(items[i - 1]!.clipId!, it.clipId!))}
              </div></div></div>}
            <Adjust key={`${i}:${it.assetId}:${row?.history.length ?? 0}:${row?.fix?.op ?? ''}:${refIndex}`} i={i} items={items} row={row} refIndex={items[refIndex] ? refIndex : -1} busy={!!busy} onApply={(q, replaces) => void run(i, `Adjusting clip ${i + 1}…`, () => api.lookMatch(q, { place }), replaces)} />
          </div>}
        </div>
      </div>
    </Dialog>
  );
}
