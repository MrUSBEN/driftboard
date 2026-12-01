import { useEffect, useRef, useState } from 'react';
import { api, thumbUrl } from './shared.tsx';
import { Button, Dialog, Notice, Seg, Spinner } from './ui/ui.tsx';
import { Icon } from './ui/Icon.tsx';
import type { ClipCut, DriftRow, LookReq } from '../main/api.ts';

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

const PROBLEM_TEXT: Record<DriftRow['problems'][number], string> = { drift: 'Brightness or colour has drifted from the first clip', start: 'Exposure settles during the first moments', join: 'The join with the previous clip jumps', soft: 'The join with the previous clip is softer', audio: 'The sound changes loudness at the join', flash: 'A short flash or flicker inside the clip' };

type Item = ContinuityReq['items'][number];
type Fixed = { ok: true; assetId: string } | { ok: false; error: string };

/** Colour match of one clip: which clip it should look like, how far it reaches and how strong, with before and after on the frame where they meet. */
function LookPanel({ i, items, busy, onApply, onClose }: { i: number; items: Item[]; busy: boolean; onApply: (r: LookReq) => void; onClose: () => void }) {
  const [to, setTo] = useState(i > 0 ? i - 1 : i + 1);
  const [reach, setReach] = useState<'whole' | 'fade'>('whole');
  const [strength, setStrength] = useState(1);
  const [fadeSec, setFade] = useState(2);
  const [pic, setPic] = useState<{ ref: string; before: string; after: string } | null>(null);
  const [err, setErr] = useState('');
  const [load, setLoad] = useState(true);
  const side: LookReq['side'] = to === i - 1 ? 'prev' : to === i + 1 ? 'next' : 'other';
  const cut = (x: Item): ClipCut => ({ assetId: x.assetId, start: x.start, end: x.end });
  const req: LookReq | null = items[to] ? { clip: cut(items[i]!), ref: cut(items[to]!), side, strength, whole: reach === 'whole' || side === 'other', fadeSec } : null;
  const key = JSON.stringify(req); const n = useRef(0);
  useEffect(() => {
    if (!req) return; const mine = ++n.current; setLoad(true);
    const t = setTimeout(() => { void api.lookPreview(req).then((r) => { if (mine !== n.current) return; setLoad(false); if (r.ok) { setPic(r); setErr(''); } else setErr(r.error); }).catch((e: Error) => { if (mine === n.current) { setLoad(false); setErr(e.message); } }); }, 250);
    return () => clearTimeout(t);
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const word = side === 'prev' ? 'the end of the clip before' : side === 'next' ? 'the start of the clip after' : 'that whole clip';
  return (
    <div className="lookPanel">
      <div className="row wrap">
        <label className="row"><span className="lbl">Match to</span><select className="selc" style={{ width: 'auto' }} value={to} disabled={busy} onChange={(e) => setTo(Number(e.target.value))}>
          {items.map((_, k) => (k === i ? null : <option key={k} value={k}>Clip {k + 1}{k === i - 1 ? ' (the one before)' : k === i + 1 ? ' (the one after)' : ''}</option>))}</select></label>
        {side !== 'other' && <Seg size="sm" label="How far it reaches" value={reach} onChange={setReach} options={[{ value: 'whole', label: 'Whole clip' }, { value: 'fade', label: 'Fade out' }]} />}
        {side !== 'other' && reach === 'fade' && <label className="row"><input className="inp mono" type="number" min={0.2} max={10} step={0.5} style={{ width: 64 }} value={fadeSec} aria-label="Fade length in seconds" onChange={(e) => setFade(Math.max(0.2, Number(e.target.value) || 2))} /><span className="xs faint">s from the join</span></label>}
        <label className="row" style={{ flex: 1, minWidth: 160 }}><span className="lbl">Strength</span><input type="range" min={0} max={1} step={0.05} value={strength} style={{ flex: 1 }} aria-label="Strength" onChange={(e) => setStrength(Number(e.target.value))} /><span className="mono xs">{Math.round(strength * 100)}%</span></label>
      </div>
      <div className="lookPics">
        <figure><figcaption>Clip {to + 1} (match this)</figcaption>{pic && <img src={pic.ref} alt="" />}</figure>
        <figure><figcaption>Clip {i + 1} now</figcaption>{pic && <img src={pic.before} alt="" />}</figure>
        <figure><figcaption>Clip {i + 1} after {load && <Spinner />}</figcaption>{pic && <img src={pic.after} alt="" />}</figure>
      </div>
      {err && <Notice tone="bad">{err}</Notice>}
      <div className="row"><span className="xs faint" style={{ flex: 1 }}>Measured over about a second of both clips ({word}), not one frame. Blacks, middle, whites and colour are moved together and only so far.</span>
        <Button size="sm" kind="quiet" onClick={onClose}>Close</Button><Button size="sm" kind="primary" disabled={busy || !req || strength === 0} onClick={() => req && onApply(req)}>Apply</Button></div>
    </div>
  );
}

/**
 * Mounted once in the app. Measures a run of clips (selection on the canvas, or the whole timeline) where the film really starts and ends them,
 * lists what looks irregular, and offers a fix next to each problem. Every fix makes a copy and can be undone at any time, also after the popup was
 * closed: the versions come from the project's edit history. On the timeline the copies are not put on the canvas; on the canvas they sit next to their original.
 */
export function ContinuityHost() {
  const [req, setReq] = useState<ContinuityReq | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [rows, setRows] = useState<DriftRow[] | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [file, setFile] = useState('');
  const [look, setLook] = useState<number | null>(null);

  const analyze = async (list: Item[]) => {
    setBusy('Measuring every clip and join…'); setErr('');
    const r = await api.driftCheck(list.map((i) => ({ assetId: i.assetId, start: i.start, end: i.end })));
    setBusy('');
    if (r.ok) { setRows(r.rows); setFile(r.file); } else { setRows(null); setErr(r.error); }
  };
  useEffect(() => {
    const f = (e: Event) => { const d = (e as CustomEvent<ContinuityReq>).detail; setReq(d); setItems(d.items); setRows(null); setLook(null); void analyze(d.items); };
    window.addEventListener('driftboard-continuity', f); return () => window.removeEventListener('driftboard-continuity', f);
  }, []);
  if (!req) return null;

  const onTimeline = !!req.replace;
  const place = !onTimeline;
  const close = () => { if (!busy) setReq(null); };
  const cut = (x: Item): ClipCut => ({ assetId: x.assetId, start: x.start, end: x.end });
  /** Swap clip i to another version (on the timeline too). */
  const swap = async (cur: Item[], i: number, assetId: string): Promise<Item[]> => {
    const it = cur[i]!;
    if (assetId === it.assetId) return cur;
    if (req.replace && it.clipId && (await req.replace(it.clipId, assetId)) === false) throw new Error('The clip is no longer on the timeline.');
    return cur.map((x, k) => (k === i ? { ...x, assetId } : x));
  };
  const run = async (i: number, label: string, make: (it: Item) => Promise<Fixed>) => {
    setBusy(label); setErr('');
    try {
      const r = await make(items[i]!);
      if (!r.ok) { setBusy(''); setErr(r.error); return; }
      const next = await swap(items, i, r.assetId); setItems(next); await analyze(next);
    } catch (e) { setBusy(''); setErr((e as Error).message); }
  };
  /** Put back an earlier version of clip i; the fixed copy goes to the Trash. */
  const backTo = async (cur: Item[], i: number, assetId: string): Promise<Item[]> => {
    const old = cur[i]!.assetId; const next = await swap(cur, i, assetId);
    if (!next.some((x) => x.assetId === old)) await api.libraryTrash([old], true);
    return next;
  };
  const undo = async (i: number) => { const prev = rows?.[i]?.history.at(-1); if (!prev) return; setBusy(`Undoing the fix on clip ${i + 1}…`); try { const next = await backTo(items, i, prev); setItems(next); await analyze(next); } catch (e) { setBusy(''); setErr((e as Error).message); } };
  const undoAll = async () => {
    setBusy('Undoing every fix…'); let cur = items;
    try { for (const r of rows ?? []) if (r.history.length) cur = await backTo(cur, r.index - 1, r.history[0]!); } catch (e) { setErr((e as Error).message); }
    setItems(cur); await analyze(cur);
  };
  const fixSeam = (i: number) => run(i, `Smoothing the join into clip ${i + 1}…`, (it) => api.seamMatch(cut(it), cut(items[i - 1]!), { place }));
  const fixFlash = (i: number, r: DriftRow) => run(i, `Smoothing the flash in clip ${i + 1}…`, (it) => api.smoothFlashes(it.assetId, r.flashes ?? [], { place }));
  const applyLook = (i: number, r: LookReq) => { setLook(null); void run(i, `Matching the colour of clip ${i + 1}…`, () => api.lookMatch(r, { place })); };
  const flagged = (rows ?? []).filter((r) => r.index > 1 && r.problems.some((p) => p === 'join' || p === 'start'));
  const fixAll = async () => {
    let cur = items;
    try {
      for (const r of flagged) {
        const i = r.index - 1;
        setBusy(`Smoothing the join into clip ${r.index}…`);
        const x = await api.seamMatch(cut(cur[i]!), cut(cur[i - 1]!), { place });
        if (x.ok) cur = await swap(cur, i, x.assetId);
      }
    } catch (e) { setErr((e as Error).message); }
    setItems(cur); await analyze(cur);
  };
  const anyFix = !!rows?.some((r) => r.history.length);

  return (
    <Dialog title={req.title} icon="chart" width="w3" onClose={close}>
        <div className="note" style={{ marginBottom: 8 }}>Checks brightness and colour against the first clip, exposure at each clip's start, flashes inside a clip and every join{onTimeline ? ', where the timeline really cuts the clips' : ''}. Fixes make copies and never touch the originals{onTimeline ? '; on the timeline the copy takes the clip\'s place' : ''}. Every fix can be undone here at any time.</div>
        {busy && <div className="row"><span className="spin" /> <span>{busy}</span></div>}
        {err && <Notice tone="bad">{err} Check that the clips still exist in the Library, then run the check again.</Notice>}
        {rows && <>
          <div className="note" style={{ color: 'var(--text)', margin: '4px 0' }}>{rows.every((r) => !r.flags.length) ? 'No visible problems.' : `${rows.filter((r) => r.flags.length).length} of ${rows.length} clips have something to look at.`}</div>
          {rows.map((r) => {
            const i = r.index - 1; const it = items[i]!; if (!it) return null;
            const fixes = r.history.length;
            return (
              <div key={r.index + it.assetId} className="contRow">
                <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
                <img className="mini big" src={thumbUrl(it.assetId)} style={{ marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  <b>Clip {r.index}</b>{fixes > 0 && <span className="note"> · fixed{fixes > 1 ? ` ×${fixes}` : ''}</span>} <span className="note">{r.index === 1 ? 'the reference for the others' : `brightness ${r.brightnessPct > 0 ? '+' : ''}${r.brightnessPct}% · colour ${r.saturationPct > 0 ? '+' : ''}${r.saturationPct}% vs clip 1`}{r.startShiftPct !== undefined ? ` · start ${r.startShiftPct > 0 ? '+' : ''}${r.startShiftPct}%` : ''}{r.seamBrightness !== undefined ? ` · join ${r.seamBrightness}/${r.seamColor}` : ''}{r.audioJumpDb !== undefined ? ` · sound ${r.audioJumpDb > 0 ? '+' : ''}${r.audioJumpDb} dB` : ''}</span>
                  {r.flags.length === 0 ? <div className="note row" style={{ gap: 5, color: 'var(--ok)' }}><Icon name="check" size="s" />Looks consistent</div> : r.flags.map((f, k) => <div key={k} className="warn" style={{ margin: '2px 0' }}>{f}</div>)}
                  {r.problems.map((p) => <div key={p} className="note">{PROBLEM_TEXT[p]}{p === 'soft' ? '. Regenerate it from a sharper input (Prepare › Enhance) or use held frames.' : p === 'drift' ? '. Often this is the story\'s own light; match only drift you did not intend.' : ''}</div>)}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {(r.problems.includes('join') || r.problems.includes('start')) && i > 0 && <button disabled={!!busy} title="The start of this clip steps to the end of the clip before it and fades back over 2 seconds; quick flicker in that first second is smoothed. Slower light changes in the story stay." onClick={() => void fixSeam(i)}>Smooth the join</button>}
                  {r.problems.includes('flash') && <button disabled={!!busy} title="Pulls the short flash back to the clip's steady level; the rest of the clip is left as it is" onClick={() => void fixFlash(i, r)}>Smooth the flash</button>}
                  {rows.length > 1 && <button disabled={!!busy} title="Make this clip look like a clip of your choice, with a preview before anything is made" onClick={() => setLook(look === i ? null : i)}>Match colour…</button>}
                  {r.problems.includes('audio') && req.setAudio && it.clipId && items[i - 1]?.clipId && r.audioJumpDb !== undefined && <button disabled={!!busy} title="Lowers the louder side so the sound is the same level at the cut (the audio level of the clip on the timeline, nothing is re-encoded)" onClick={() => { req.setAudio!(it.clipId!, items[i - 1]!.clipId!, r.audioJumpDb!); void analyze(items); }}>Even out the sound</button>}
                  {r.problems.includes('join') && req.dissolve && it.clipId && items[i - 1]?.clipId && <button disabled={!!busy} title="A cross-dissolve hides a small jump at the cut (the export renders it)" onClick={() => { req.dissolve!(items[i - 1]!.clipId!, it.clipId!); void analyze(items); }}>Add dissolve</button>}
                  {fixes > 0 && <button disabled={!!busy} title="Put back the version from before the last fix; the fixed copy goes to the Trash" onClick={() => void undo(i)}><Icon name="undo" size="s" /> Undo fix</button>}
                </div>
                </div>
                {look === i && <LookPanel i={i} items={items} busy={!!busy} onApply={(q) => applyLook(i, q)} onClose={() => setLook(null)} />}
              </div>
            );
          })}
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 10, flexWrap: 'wrap' }}>
            <span className="note">Report saved: {file}</span>
            <span className="row">
              {anyFix && <button disabled={!!busy} onClick={() => void undoAll()} title="Put back every clip as it was before any fix; the fixed copies go to the Trash">Undo all fixes</button>}
              <button disabled={!!busy || !flagged.length} onClick={() => void fixAll()} title="Smooth every join that jumps (the rest of each clip, and its colour, is left as it is)">Fix all joins</button>
              <button disabled={!!busy} onClick={() => void analyze(items)}>Check again</button><button disabled={!!busy} onClick={close}>Close</button>
            </span>
          </div>
        </>}
        {!rows && !busy && <div className="row" style={{ justifyContent: 'flex-end' }}><button onClick={close}>Close</button></div>}
    </Dialog>
  );
}
