/*
 * Project history and clean-up: one window over the app.
 * History (read-only): every generation, edit and import as a flow in time, newest on the right, with what each file
 * is for now. Clean up: the same flow (or a list) with ticks, smart filters and warnings, then Clear.
 * The window keeps its keys and pointer to itself, so the canvas and timeline under it never react.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clearRisk, relatives, type HAssetState, type HLabel, type HNode } from '@driftboard/core/src/history.ts';
import type { HistoryView, ClearedItem } from '../main/history.ts';
import { C, api, assetUrl, thumbUrl } from './shared.tsx';
import { Button, Dialog, Empty, IconButton, Menu, Notice, Seg, Spinner, showToast, type MenuItem, InfoTip } from './ui/ui.tsx';
import { Icon, type IconName } from './ui/Icon.tsx';
import { showOnCanvas } from './MediaPeek.tsx';
import { assetName } from './Canvas.tsx';
import { formHolds } from './formHolds.ts';
import './history.css';

/* ---------- opening ---------- */
type Mode = 'view' | 'clean';
export const openHistory = (mode: Mode = 'view', focus?: string) => window.dispatchEvent(new CustomEvent('driftboard-history', { detail: { mode, focus } }));
export function HistoryHost() {
  const [req, setReq] = useState<{ mode: Mode; focus?: string; n: number } | null>(null);
  useEffect(() => { const f = (e: Event) => { const d = (e as CustomEvent<{ mode: Mode; focus?: string }>).detail; setReq((r) => ({ mode: d.mode, focus: d.focus, n: (r?.n ?? 0) + 1 })); }; window.addEventListener('driftboard-history', f); return () => window.removeEventListener('driftboard-history', f); }, []);
  const close = useCallback(() => setReq(null), []);
  return req ? <HistoryWindow key={req.n} mode0={req.mode} focus0={req.focus} onClose={close} /> : null;
}

/* ---------- words and colours ---------- */
export const LABELS: Record<HLabel, { text: string; tip: string; icon: IconName }> = {
  used: { text: 'In a film', tip: 'On the timeline of a film: never cleared', icon: 'film' },
  busy: { text: 'In use', tip: 'A job, a form or another part of the project holds it: never cleared', icon: 'pin' },
  needed: { text: 'Needed', tip: 'Something that stays was made from it', icon: 'link' },
  kept: { text: 'Kept', tip: 'You chose to keep it', icon: 'check' },
  recent: { text: 'New', tip: 'Made in the last 24 hours: left alone', icon: 'clock' },
  likely: { text: 'Probably used', tip: 'Signs that you used it (something was made from it, you named or filed it...). Not ticked: check it yourself', icon: 'info' },
  leftover: { text: 'Leftover', tip: 'Nothing uses it', icon: 'trash' },
  helper: { text: 'Working copy', tip: 'A copy the app makes by itself and makes again when needed', icon: 'copy' },
  own: { text: 'Your file', tip: 'Imported or drawn by you: cannot be made again, so never ticked by itself', icon: 'import' },
};
const PROTECTED = new Set<HLabel>(['used', 'busy', 'needed', 'kept', 'recent']);
const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const when = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayOf = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/* ---------- smart filters ---------- */
type F = 'leftover' | 'likely' | 'helper' | 'own' | 'protected' | 'image' | 'video' | 'audio' | 'older' | 'dead' | 'offcanvas' | 'trash' | 'big';
const FILTERS: { id: F; label: string; tip: string; group: 'what' | 'type' | 'smart' }[] = [
  { id: 'leftover', label: 'Leftovers', tip: 'Nothing uses them', group: 'what' },
  { id: 'likely', label: 'Probably used', tip: 'Signs say you used them: check before clearing', group: 'what' },
  { id: 'helper', label: 'Working copies', tip: 'Copies the app makes again by itself', group: 'what' },
  { id: 'own', label: 'Your files', tip: 'Imported or drawn: cannot be made again', group: 'what' },
  { id: 'protected', label: 'Staying', tip: 'In a film, in use, needed, kept or new', group: 'what' },
  { id: 'image', label: 'Pictures', tip: '', group: 'type' }, { id: 'video', label: 'Clips', tip: '', group: 'type' }, { id: 'audio', label: 'Sounds', tip: '', group: 'type' },
  { id: 'older', label: 'Older tries', tip: 'Not the newest result of their generation', group: 'smart' },
  { id: 'dead', label: 'Dead ends', tip: 'Nothing was made from them', group: 'smart' },
  { id: 'offcanvas', label: 'Not on the canvas', tip: '', group: 'smart' },
  { id: 'trash', label: 'In the Library trash', tip: '', group: 'smart' },
  { id: 'big', label: 'Big (over 50 MB)', tip: '', group: 'smart' },
];
type Age = 'any' | 'day' | 'week' | 'month';
const AGE_MS: Record<Age, number> = { any: 0, day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };

/* ---------- flow chart geometry ---------- */
const COLW = 188, ROWH = 156, CARDW = 168, CARDH = 132, PADX = 40, PADY = 56;

function HistoryWindow({ mode0, focus0, onClose }: { mode0: Mode; focus0?: string; onClose: () => void }) {
  const { assets, story, allProfiles } = useContext(C);
  const [h, setH] = useState<HistoryView | null>(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<Mode>(mode0);
  const [layout, setLayout] = useState<'flow' | 'list'>('flow');
  const [focus, setFocus] = useState<string | null>(focus0 ?? null);
  const [ticked, setSel] = useState<Set<string>>(new Set());   // in the whole project; `sel` is the part in the picked folder
  const [filters, setFilters] = useState<Set<F>>(new Set());
  const [age, setAge] = useState<Age>('any');
  const [place, setPlace] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [ask, setAsk] = useState<null | { ids: string[] }>(null);
  const [done, setDone] = useState<null | { cleared: number; bytes: number; skipped: number }>(null);
  const [busy, setBusy] = useState(false);
  const seeded = useRef(false);

  const load = useCallback(async () => {
    try { const v = await api.historyGet(formHolds()); if (!v) { setErr('Open a project first.'); return; } setH(v); setErr(''); }
    catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // the ticks start from the smart system's choice (leftovers and working copies), once
  useEffect(() => { if (h && !seeded.current) { seeded.current = true; setSel(new Set(Object.values(h.assets).filter((s) => s.pre).map((s) => s.id))); } }, [h]);
  // ticks never point at something that became locked
  useEffect(() => { if (h) setSel((s) => { const n = new Set([...s].filter((id) => h.assets[id] && !h.assets[id]!.locked)); return n.size === s.size ? s : n; }); }, [h]);

  const name = (id: string) => { const a = assets.get(id); return a ? assetName(a, story.meta) : 'File'; };
  const title = (n: HNode) => (n.profileId ? allProfiles.find((p) => p.id === n.profileId)?.title ?? n.title : n.title);
  const nodeById = useMemo(() => new Map((h?.nodes ?? []).map((n) => [n.id, n])), [h]);

  /** inside the picked folder (with its subfolders) or canvas group; ticking and clearing never reach outside it */
  const inPlace = useCallback((id: string) => {
    if (!place) return true;
    const p = h?.place[id];
    if (place === 'none') return !p?.folder;
    if (place.startsWith('group:')) return p?.group === place.slice(6);
    const f = place.slice(7); return p?.folder === f || !!p?.folder?.startsWith(f + '/');
  }, [h, place]);
  const placeName = place === 'none' ? 'no folder' : place.replace(/^(folder|group):/, '');
  const sel = useMemo(() => (place ? new Set([...ticked].filter(inPlace)) : ticked), [ticked, place, inPlace]);

  /* what is shown: filters inside a group are "any of", groups together are "all of" */
  const shows = useCallback((s: HAssetState) => {
    if (!h) return false;
    const has = (g: 'what' | 'type' | 'smart') => FILTERS.some((f) => f.group === g && filters.has(f.id));
    if (has('what') && !((filters.has('protected') && PROTECTED.has(s.label)) || (filters.has(s.label as F)))) return false;
    if (has('type') && !filters.has(s.kind as F)) return false;
    if (filters.has('older') && s.latest) return false;
    if (filters.has('dead') && s.children > 0) return false;
    if (filters.has('offcanvas') && h.place[s.id]?.onCanvas) return false;
    if (filters.has('trash') && !story.meta[s.id]?.trashed) return false;
    if (filters.has('big') && s.bytes < 50e6) return false;
    if (age !== 'any' && Date.now() - s.created < AGE_MS[age]) return false;
    return inPlace(s.id);
  }, [h, filters, age, inPlace, story.meta]);
  const all = useMemo(() => Object.values(h?.assets ?? {}), [h]);
  const shown = useMemo(() => all.filter(shows), [all, shows]);
  const shownSet = useMemo(() => new Set(shown.map((s) => s.id)), [shown]);
  const filtering = filters.size > 0 || age !== 'any' || !!place;
  const places = useMemo(() => { const f = new Set<string>(place.startsWith('folder:') ? [place.slice(7)] : []), g = new Set<string>(place.startsWith('group:') ? [place.slice(6)] : []);   /* the picked one stays listed when it is emptied */ for (const p of Object.values(h?.place ?? {})) { if (p.folder) p.folder.split('/').forEach((_, i, a) => f.add(a.slice(0, i + 1).join('/'))); if (p.group) g.add(p.group); } return { folders: [...f].sort(), groups: [...g].sort() }; }, [h, place]);

  const rel = useMemo(() => (h && focus && h.assets[focus] ? relatives(h, focus) : null), [h, focus]);
  const selBytes = useMemo(() => [...sel].reduce((b, id) => b + (h?.assets[id]?.bytes ?? 0), 0), [sel, h]);
  const totals = useMemo(() => { const t = { bytes: 0, count: 0, clearable: 0, clearBytes: 0 }; for (const s of all) { t.bytes += s.bytes; t.count++; if (s.pre) { t.clearable++; t.clearBytes += s.bytes; } } return t; }, [all]);

  const tick = (all: string[], on: boolean) => {
    const ids = on ? all.filter(inPlace) : all;
    if (all.length && !ids.length) { showToast(`Not in ${placeName}: only files there can be ticked now`); return; }
    setSel((s) => { const n = new Set(s); for (const id of ids) { const st = h?.assets[id]; if (!st || st.locked) continue; on ? n.add(id) : n.delete(id); } return n; });
  };
  /** swap ticked and not ticked: tick what should stay, invert, and everything else is ticked */
  const invert = (ids: string[]) => setSel((s) => { const n = new Set(s); for (const id of ids) { const st = h?.assets[id]; if (!st || st.locked) continue; n.has(id) ? n.delete(id) : n.add(id); } return n; });
  const keep = async (ids: string[], on: boolean) => { await api.historyKeep(ids, on); if (on) tick(ids, false); await load(); showToast(on ? `Keeping ${ids.length} ${ids.length === 1 ? 'file' : 'files'} and what ${ids.length === 1 ? 'it was' : 'they were'} made from` : 'No longer kept'); };
  const toggle = (f: F) => setFilters((s) => { const n = new Set(s); n.has(f) ? n.delete(f) : n.add(f); return n; });

  /* clearing: first what it would touch, then for real */
  const startClear = () => { if (sel.size) setAsk({ ids: [...sel] }); };
  const risk = useMemo(() => (h && ask ? clearRisk(h, ask.ids) : null), [h, ask]);
  const doClear = async (ids: string[]) => {
    setAsk(null); setBusy(true);
    try { const r = await api.historyClear(ids, formHolds()); setDone(r); setSel((s) => new Set([...s].filter((id) => !sel.has(id)))); setFocus(null); await load(); showToast(`Cleared ${r.cleared} ${r.cleared === 1 ? 'file' : 'files'} (${gb(r.bytes)})`); }
    catch (e) { showToast(`Clean-up failed: ${(e as Error).message}`, { tone: 'bad' }); }
    finally { setBusy(false); }
  };

  /* right-click on a file */
  const menuItems = (id: string): MenuItem[] => {
    if (!h) return [];
    const s = h.assets[id]!, n = nodeById.get(s.node), r = relatives(h, id);
    const sib = (n?.outputs ?? []).filter((x) => x !== id && h.assets[x]);
    const items: MenuItem[] = [
      { label: 'Show on the canvas', icon: 'views', disabled: !h.place[id]?.onCanvas, sub: h.place[id]?.onCanvas ? undefined : 'Not on the canvas', onClick: () => { onClose(); showOnCanvas(id); } },
      { label: 'Show in Explorer', icon: 'ext', onClick: () => void api.assetReveal(id) },
      { label: 'Show its trail', icon: 'lineage', sub: `${r.up.size} before · ${r.down.size} after`, onClick: () => setFocus(id) },
    ];
    if (mode === 'clean') items.push(
      { sep: true }, { header: 'Clean up' },
      s.label === 'kept' ? { label: 'Stop keeping it', icon: 'x', onClick: () => void keep([id], false) } : { label: 'Keep it', icon: 'check', disabled: s.locked, sub: 'And everything it was made from', onClick: () => void keep([id], true) },
      sel.has(id) ? { label: 'Untick', icon: 'x', onClick: () => tick([id], false) } : { label: 'Tick to clear', icon: 'trash', disabled: s.locked, onClick: () => tick([id], true) },
      { label: 'Keep it, tick the rest of its generation', icon: 'grid', disabled: !sib.length || s.locked && s.label !== 'used', sub: sib.length ? `${sib.length} other ${sib.length === 1 ? 'result' : 'results'}` : 'No other results', onClick: () => { void keep([id], true); tick(sib, true); } },
      { label: 'Tick everything made from it', icon: 'branch', disabled: !r.down.size, onClick: () => tick([...r.down], true) },
      { label: 'Untick what it was made from', icon: 'back', disabled: !r.up.size, onClick: () => tick([...r.up], false) },
    );
    return items;
  };

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();   // the canvas, timeline and app keys stay quiet while the window is open
    if (e.key === 'Escape' && !menu && !ask) onClose();
  };

  return createPortal(<div className="dscrim hiScrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="hiWin" role="dialog" aria-modal="true" aria-label="Project history" onKeyDown={onKey} onKeyUp={(e) => e.stopPropagation()} tabIndex={-1}>
      <header className="hiHead">
        <Icon name="clock" size="l" />
        <h2>Project history</h2>
        <Seg size="sm" label="Mode" value={mode} onChange={(m) => { setMode(m); setDone(null); }} options={[{ value: 'view', label: 'History', icon: 'clock' }, { value: 'clean', label: 'Clean up', icon: 'trash' }]} />
        <Seg size="sm" label="Layout" value={layout} onChange={setLayout} options={[{ value: 'flow', label: 'Flow', icon: 'lineage' }, { value: 'list', label: 'List', icon: 'list' }]} />
        <span className="sp" />
        {h && <span className="small dim">{totals.count} files · {gb(totals.bytes)}{totals.clearable ? <> · <b>{gb(totals.clearBytes)}</b> can be cleared</> : null}</span>}
        <IconButton icon="restore" label="Read the project again" onClick={() => void load()} />
        <IconButton icon="x" label="Close (Esc)" onClick={onClose} />
      </header>
      {mode === 'clean' && h && <div className="hiFilters" role="toolbar" aria-label="Smart filters">
        {(places.folders.length > 0 || places.groups.length > 0) && <select className="selc sm hiPlace" aria-label="Folder to clean up" title="Work in one folder: only files in it are shown, ticked and cleared" value={place} onChange={(e) => setPlace(e.target.value)}><option value="">All folders</option>{places.folders.map((f) => <option key={'f' + f} value={'folder:' + f}>Folder: {f}</option>)}{places.folders.length > 0 && <option value="none">Not in a folder</option>}{places.groups.map((g) => <option key={'g' + g} value={'group:' + g}>Canvas group: {g}</option>)}</select>}
        {(['what', 'type', 'smart'] as const).map((g) => <div key={g} className="fg">{FILTERS.filter((f) => f.group === g).map((f) => {
          const n = all.filter((s) => f.id === 'protected' ? PROTECTED.has(s.label) : f.group === 'what' ? s.label === f.id : f.group === 'type' ? s.kind === f.id : true).length;
          return <button key={f.id} type="button" className={'chip' + (filters.has(f.id) ? ' on' : '')} aria-pressed={filters.has(f.id)} title={f.tip || undefined} onClick={() => toggle(f.id)}>{f.label}{f.group !== 'smart' && <span className="faint"> {n}</span>}</button>;
        })}</div>)}
        <select className="selc sm" aria-label="Age" value={age} onChange={(e) => setAge(e.target.value as Age)}><option value="any">Any age</option><option value="day">Older than a day</option><option value="week">Older than a week</option><option value="month">Older than a month</option></select>
        {filtering && <Button size="sm" kind="quiet" icon="x" onClick={() => { setFilters(new Set()); setAge('any'); setPlace(''); }}>Show all</Button>}
        <span className="sp" />
        <span className="small dim">{shown.length} shown</span>
        <Button size="sm" kind="quiet" icon="check" disabled={!shown.some((s) => !s.locked)} title="Tick every shown file that can be cleared" onClick={() => tick(shown.map((s) => s.id), true)}>Tick shown</Button>
        <Button size="sm" kind="quiet" icon="x" disabled={!shown.some((s) => sel.has(s.id))} onClick={() => tick(shown.map((s) => s.id), false)}>Untick shown</Button>
          <Button size="sm" kind="quiet" icon="regen" disabled={!shown.some((s) => !s.locked && s.label !== 'kept')} title="Swap ticked and unticked among the shown files: tick what you want to keep, then invert. Files that stay or that you kept are left alone" onClick={() => invert(shown.filter((s) => s.label !== 'kept').map((s) => s.id))}>Invert shown</Button>
        <Button size="sm" kind="quiet" icon="pin" disabled={!shown.some((s) => !s.locked && s.label !== 'kept')} title="Keep every shown file (and what it was made from); kept files are never ticked" onClick={() => void keep(shown.filter((s) => !s.locked && s.label !== 'kept').map((s) => s.id), true)}>Keep shown</Button>
      </div>}
      <div className="hiMain">
        {!h ? <div className="hiLoad">{err ? <Notice tone="bad">{err}</Notice> : <><Spinner /> Reading the project…</>}</div>
          : !h.nodes.length ? <Empty icon="clock" title="Nothing made yet">Generations, edits and imports show up here as they happen.</Empty>
          : layout === 'flow'
            ? <Flow h={h} mode={mode} sel={sel} focus={focus} rel={rel} shownSet={filtering ? shownSet : null} name={name} title={title} onFocus={setFocus} onTick={(id) => tick([id], !sel.has(id))} onMenu={(x, y, id) => setMenu({ x, y, id })} />
            : <List h={h} mode={mode} sel={sel} focus={focus} shown={shown} name={name} title={title} onFocus={setFocus} onTick={(ids, on) => tick(ids, on)} onMenu={(x, y, id) => setMenu({ x, y, id })} />}
        {h && <Side h={h} id={focus} mode={mode} sel={sel} name={name} title={title} onFocus={setFocus} onTick={(id) => tick([id], !sel.has(id))} onKeep={(id, on) => void keep([id], on)} onClose={() => setFocus(null)} onCanvas={(id) => { onClose(); showOnCanvas(id); }} />}
      </div>
      {mode === 'clean' && <footer className="hiFoot">
        {done ? <Notice icon="check"><span><b>Cleared {done.cleared} {done.cleared === 1 ? 'file' : 'files'} ({gb(done.bytes)}).</b>{done.skipped ? ` ${done.skipped} stayed because they are in use.` : ''} Their recipes are in Library › Cleared, where any of them can be made again.<br />
          <span className="dim"><Icon name="info" size="s" /> Tip: ComfyUI keeps its own copies of everything it made and every picture it was sent, in its <span className="mono">output</span> and <span className="mono">input</span> folders. When no job is running you can delete what is in those two folders to free that space as well.</span></span></Notice>
          : <span className="small dim">{LEGEND.map((l) => <span key={l} className={'hiKey l-' + l}><i />{LABELS[l].text}</span>)}</span>}
        <span className="sp" />
        <span className="small hiCount" title={place ? `Only files in ${placeName} are cleared.${ticked.size > sel.size ? ` ${ticked.size - sel.size} ticked elsewhere are left alone.` : ''}` : undefined}><b>{sel.size}</b> ticked{place ? ` in ${placeName}` : ''} · {gb(selBytes)}</span>
        <Button kind="danger-solid" icon="trash" disabled={!sel.size || busy} onClick={startClear}>{busy ? 'Clearing…' : `Clear ${sel.size || ''} ${sel.size === 1 ? 'file' : 'files'}…`}</Button>
      </footer>}
      {mode === 'view' && <footer className="hiFoot"><span className="small dim">{LEGEND.map((l) => <span key={l} className={'hiKey l-' + l}><i />{LABELS[l].text}</span>)}</span><span className="sp" /><InfoTip label="How to move around">Drag to move · wheel to zoom · click a file for its trail · right-click for more</InfoTip><Button size="sm" icon="trash" onClick={() => setMode('clean')}>Clean up…</Button></footer>}
      {menu && <Menu x={menu.x} y={menu.y} items={menuItems(menu.id)} label="File" onClose={() => setMenu(null)} />}
      {ask && risk && h && <ClearDialog h={h} ids={ask.ids} risk={risk} where={place ? placeName : ''} name={name} onCancel={() => setAsk(null)} onClear={(ids) => void doClear(ids)} />}
    </div>
  </div>, document.body);
}
const LEGEND: HLabel[] = ['used', 'needed', 'kept', 'busy', 'recent', 'likely', 'leftover', 'helper', 'own'];

/* ---------- a file as a small tile (thumbnail, state, tick) ---------- */
function Thumb({ s, mode, ticked, dim, ring, name, onFocus, onTick, onMenu, big }: { s: HAssetState; mode: Mode; ticked: boolean; dim?: boolean; ring?: 'focus' | 'up' | 'down'; name: string; onFocus: () => void; onTick: () => void; onMenu: (x: number, y: number) => void; big?: boolean }) {
  return <div className={`hiT l-${s.label}${dim ? ' dim' : ''}${ring ? ' r-' + ring : ''}${ticked ? ' ticked' : ''}${big ? ' big' : ''}`} data-peek={s.id}
    title={`${name}\n${LABELS[s.label].text}: ${s.reasons.join('; ')}\n${gb(s.bytes)}`}
    onClick={(e) => { e.stopPropagation(); onFocus(); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onMenu(e.clientX, e.clientY); }} onPointerDown={(e) => e.stopPropagation()}>
    {s.kind === 'audio' ? <span className="snd"><Icon name="sound" /></span> : <img src={thumbUrl(s.id)} alt="" loading="lazy" draggable={false} />}
    {s.kind === 'video' && <span className="vk"><Icon name="video" size="s" /></span>}
    <span className="st" />
    {mode === 'clean' && <button type="button" className="tk" role="checkbox" aria-checked={ticked} aria-label={s.locked ? `${name}: stays` : `Clear ${name}`} disabled={s.locked} title={s.locked ? LABELS[s.label].tip : ticked ? 'Ticked: will be cleared' : 'Tick to clear'} onClick={(e) => { e.stopPropagation(); onTick(); }}>{s.locked ? <Icon name="pin" size="s" /> : ticked ? <Icon name="check" size="s" /> : null}</button>}
  </div>;
}

/* ---------- flow chart: pans and zooms by itself ---------- */
function Flow({ h, mode, sel, focus, rel, shownSet, name, title, onFocus, onTick, onMenu }: { h: HistoryView; mode: Mode; sel: Set<string>; focus: string | null; rel: { up: Set<string>; down: Set<string> } | null; shownSet: Set<string> | null; name: (id: string) => string; title: (n: HNode) => string; onFocus: (id: string | null) => void; onTick: (id: string) => void; onMenu: (x: number, y: number, id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const W = PADX * 2 + h.cols * COLW, H = PADY + h.rows * ROWH + 20;
  const [v, setV] = useState({ x: 0, y: 0, k: 1 });
  const placed = useRef(false);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight })); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // newest work at the right, its row in the middle (but never past the top of the chart)
  const latest = useCallback(() => { const k = 1, last = h.nodes[h.nodes.length - 1]; const cy = last ? PADY + last.row * ROWH + CARDH / 2 : 0; setV({ k, x: Math.min(0, size.w - W * k - 20), y: Math.min(0, size.h / 2 - cy * k) }); }, [size.w, size.h, W, h.nodes]);
  const fit = () => { const k = Math.max(0.15, Math.min(1, (size.w - 20) / W, (size.h - 20) / H)); setV({ k, x: (size.w - W * k) / 2, y: 10 }); };
  // start on the newest work, at the right
  useEffect(() => { if (!placed.current && size.w > 100 && size.h > 100) { placed.current = true; latest(); } }, [size.w, size.h, latest]);
  // a file asked for (palette, right-click elsewhere): centre it
  useEffect(() => {
    if (!focus) return; const n = h.nodes.find((x) => x.outputs.includes(focus)); if (!n) return;
    setV((cur) => { const cx = PADX + n.col * COLW + CARDW / 2, cy = PADY + n.row * ROWH + CARDH / 2; const sx = cx * cur.k + cur.x, sy = cy * cur.k + cur.y; if (sx > 60 && sx < size.w - 60 && sy > 60 && sy < size.h - 60) return cur; return { ...cur, x: size.w / 2 - cx * cur.k, y: size.h / 2 - cy * cur.k }; });
  }, [focus]);   // eslint-disable-line react-hooks/exhaustive-deps

  const wheel = (e: React.WheelEvent) => {
    const r = box.current!.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (e.ctrlKey || !e.shiftKey) setV((c) => { const k = Math.max(0.12, Math.min(2.5, c.k * Math.exp(-e.deltaY * 0.0015))); return { k, x: px - (px - c.x) * (k / c.k), y: py - (py - c.y) * (k / c.k) }; });
    else setV((c) => ({ ...c, x: c.x - e.deltaY }));
  };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const sx = e.clientX, sy = e.clientY, o = v; let moved = false;
    const mv = (ev: PointerEvent) => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true; setV({ ...o, x: o.x + ev.clientX - sx, y: o.y + ev.clientY - sy }); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (!moved) onFocus(null); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  // only what is on screen is drawn (projects with hundreds of generations stay quick)
  const x0 = (-v.x / v.k) - COLW, x1 = (size.w - v.x) / v.k + COLW;
  const visible = h.nodes.filter((n) => { const x = PADX + n.col * COLW; return x + CARDW >= x0 && x <= x1; });
  const visIds = new Set(visible.map((n) => n.id));
  const byId = new Map(h.nodes.map((n) => [n.id, n]));
  const hot = (id: string) => !!rel && (id === focus || rel.up.has(id) || rel.down.has(id));
  const nodeHot = (n: HNode) => !!rel && n.outputs.some(hot);
  const days: { x: number; label: string }[] = []; let lastDay = '';
  for (const n of h.nodes) { const d = dayOf(n.time); if (d !== lastDay) { lastDay = d; days.push({ x: PADX + n.col * COLW - 10, label: d }); } }
  return <div className="hiFlow" ref={box} onWheel={wheel} onPointerDown={down}>
    <div className="hiPlane" style={{ width: W, height: H, transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})` }}>
      {days.map((d) => <div key={d.x} className="hiDay" style={{ left: d.x, height: H }}><span>{d.label}</span></div>)}
      <svg className="hiLinks" width={W} height={H}>
        {h.links.filter((l) => visIds.has(l.from) || visIds.has(l.to)).map((l, i) => {
          const a = byId.get(l.from)!, b = byId.get(l.to)!;
          const x1 = PADX + a.col * COLW + CARDW, y1 = PADY + a.row * ROWH + CARDH / 2, x2 = PADX + b.col * COLW, y2 = PADY + b.row * ROWH + CARDH / 2;
          const on = !!rel && hot(l.asset) && b.outputs.some(hot), dx = Math.max(30, (x2 - x1) / 2);
          return <path key={i} className={on ? 'on' : rel ? 'off' : ''} d={`M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`} />;
        })}
      </svg>
      {visible.map((n) => {
        const outs = n.outputs.filter((o) => h.assets[o]); const showN = outs.length > 4 ? 3 : 4;
        const dimNode = (rel && !nodeHot(n)) || (shownSet && !outs.some((o) => shownSet.has(o)));
        return <div key={n.id} className={`hiNode k-${n.kind}${dimNode ? ' dim' : ''}${nodeHot(n) ? ' hot' : ''}`} style={{ left: PADX + n.col * COLW, top: PADY + n.row * ROWH, width: CARDW, height: CARDH }} onContextMenu={(e) => { e.preventDefault(); if (outs[0]) onMenu(e.clientX, e.clientY, outs[0]); }}>
          <div className="nh"><b title={n.prompt || title(n)}>{title(n)}</b><span className="xs faint">{outs.length > 1 ? `×${outs.length} · ` : ''}{new Date(n.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span></div>
          <div className={'nt n' + Math.min(outs.length, 4)}>
            {outs.slice(0, showN).map((o) => <Thumb key={o} s={h.assets[o]!} mode={mode} ticked={sel.has(o)} dim={!!shownSet && !shownSet.has(o)} ring={o === focus ? 'focus' : rel?.up.has(o) ? 'up' : rel?.down.has(o) ? 'down' : undefined} name={name(o)} onFocus={() => onFocus(o)} onTick={() => onTick(o)} onMenu={(x, y) => onMenu(x, y, o)} />)}
            {outs.length > showN && <button type="button" className="more" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onFocus(outs[showN]!); }} title="Show them all in the side panel">+{outs.length - showN}</button>}
            {!outs.length && <span className="xs faint gone">cleared</span>}
          </div>
        </div>;
      })}
    </div>
    <div className="hiNav" onPointerDown={(e) => e.stopPropagation()}>
      <IconButton size="sm" icon="minus" label="Zoom out" onClick={() => setV((c) => ({ ...c, k: Math.max(0.12, c.k / 1.3) }))} />
      <span className="mono xs dim">{Math.round(v.k * 100)}%</span>
      <IconButton size="sm" icon="plus" label="Zoom in" onClick={() => setV((c) => ({ ...c, k: Math.min(2.5, c.k * 1.3) }))} />
      <Button size="sm" kind="quiet" onClick={fit}>Fit</Button>
      <Button size="sm" kind="quiet" onClick={latest}>Newest</Button>
    </div>
  </div>;
}

/* ---------- list: one row per generation, biggest first ---------- */
function List({ h, mode, sel, focus, shown, name, title, onFocus, onTick, onMenu }: { h: HistoryView; mode: Mode; sel: Set<string>; focus: string | null; shown: HAssetState[]; name: (id: string) => string; title: (n: HNode) => string; onFocus: (id: string) => void; onTick: (ids: string[], on: boolean) => void; onMenu: (x: number, y: number, id: string) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, HAssetState[]>(); for (const s of shown) (m.get(s.node) ?? m.set(s.node, []).get(s.node)!).push(s);
    return [...m.entries()].map(([id, list]) => ({ n: h.nodes.find((x) => x.id === id)!, list, bytes: list.reduce((b, s) => b + s.bytes, 0) })).filter((g) => g.n).sort((a, b) => b.bytes - a.bytes);
  }, [h, shown]);
  if (!groups.length) return <div className="hiList"><Empty icon="search" title="Nothing matches">Change the filters above.</Empty></div>;
  return <div className="hiList">{groups.map(({ n, list, bytes }) => {
    const can = list.filter((s) => !s.locked), on = can.filter((s) => sel.has(s.id)).length, used = n.outputs.filter((o) => h.assets[o] && PROTECTED.has(h.assets[o]!.label)).length;
    return <section key={n.id} className="hiRow">
      <div className="rh">
        {mode === 'clean' && <input type="checkbox" aria-label="Tick this generation" disabled={!can.length} checked={!!can.length && on === can.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < can.length; }} onChange={(e) => onTick(can.map((s) => s.id), e.target.checked)} />}
        <b>{title(n)}</b>
        <span className="small dim">{n.outputs.length > 1 ? `${n.outputs.length} results${used ? `, ${used} staying` : ''}` : LABELS[list[0]!.label].text} · {when(n.time)} · {gb(bytes)}</span>
        {n.prompt && <span className="xs faint pr" title={n.prompt}>{n.prompt}</span>}
      </div>
      <div className="rt">{list.map((s) => <Thumb key={s.id} s={s} mode={mode} ticked={sel.has(s.id)} ring={s.id === focus ? 'focus' : undefined} name={name(s.id)} onFocus={() => onFocus(s.id)} onTick={() => onTick([s.id], !sel.has(s.id))} onMenu={(x, y) => onMenu(x, y, s.id)} />)}</div>
    </section>;
  })}</div>;
}

/* ---------- side panel: the focused file, why it stays or goes, its trail ---------- */
function Side({ h, id, mode, sel, name, title, onFocus, onTick, onKeep, onClose, onCanvas }: { h: HistoryView; id: string | null; mode: Mode; sel: Set<string>; name: (id: string) => string; title: (n: HNode) => string; onFocus: (id: string) => void; onTick: (id: string) => void; onKeep: (id: string, on: boolean) => void; onClose: () => void; onCanvas: (id: string) => void }) {
  const s = id ? h.assets[id] : undefined;
  if (!s || !id) return <aside className="hiSide empty"><Icon name="lineage" size="l" /><p className="small dim">Click a file to see its trail.</p></aside>;
  const n = h.nodes.find((x) => x.id === s.node), r = relatives(h, id);
  const strip = (ids: string[], label: string) => ids.length ? <div className="sec"><div className="xs dim">{label} ({ids.length})</div><div className="strip">{ids.slice(0, 24).map((x) => h.assets[x] && <Thumb key={x} s={h.assets[x]!} mode={mode} ticked={sel.has(x)} name={name(x)} onFocus={() => onFocus(x)} onTick={() => onTick(x)} onMenu={() => {}} />)}{ids.length > 24 && <span className="xs faint">+{ids.length - 24}</span>}</div></div> : null;
  const sibs = (n?.outputs ?? []).filter((x) => x !== id && h.assets[x]);
  return <aside className="hiSide">
    <div className="row"><b className="nm" title={name(id)}>{name(id)}</b><IconButton size="sm" icon="x" label="Close" onClick={onClose} /></div>
    <div className={'pv l-' + s.label}>{s.kind === 'video' ? <video src={assetUrl(id)} poster={thumbUrl(id)} muted loop controls preload="none" /> : s.kind === 'audio' ? <audio src={assetUrl(id)} controls preload="none" /> : <img src={thumbUrl(id)} alt="" />}</div>
    <div className={'lab l-' + s.label}><Icon name={LABELS[s.label].icon} size="s" /><b>{LABELS[s.label].text}</b><span className="xs dim">{LABELS[s.label].tip}</span></div>
    <ul className="why small">{s.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
    <div className="xs dim">{n ? title(n) : ''} · {when(s.created)} · {gb(s.bytes)}{h.place[id]?.folder ? ` · Folder ${h.place[id]!.folder}` : ''}{h.place[id]?.group ? ` · Group ${h.place[id]!.group}` : ''}</div>
    {n?.prompt && <p className="xs prompt">{n.prompt}</p>}
    <div className="row wrap">
      <Button size="sm" icon="views" disabled={!h.place[id]?.onCanvas} onClick={() => onCanvas(id)}>Show on canvas</Button>
      {mode === 'clean' && !s.locked && (s.label === 'kept' ? <Button size="sm" icon="x" onClick={() => onKeep(id, false)}>Stop keeping</Button> : <Button size="sm" icon="check" onClick={() => onKeep(id, true)}>Keep</Button>)}
      {mode === 'clean' && !s.locked && <Button size="sm" kind={sel.has(id) ? 'primary' : 'secondary'} icon="trash" onClick={() => onTick(id)}>{sel.has(id) ? 'Ticked to clear' : 'Tick to clear'}</Button>}
    </div>
    {strip(sibs, 'Same generation')}
    {strip([...r.up], 'Made from')}
    {strip([...r.down], 'Made from it')}
  </aside>;
}

/* ---------- the question before clearing ---------- */
function ClearDialog({ h, ids, risk, where, name, onCancel, onClear }: { h: HistoryView; ids: string[]; risk: ReturnType<typeof clearRisk>; where: string; name: (id: string) => string; onCancel: () => void; onClear: (ids: string[]) => void }) {
  const [withRisky, setWithRisky] = useState(false);
  const blocked = new Set(risk.blocked.map((b) => b.id)), risky = new Set(risk.warn.map((w) => w.id));
  const go = ids.filter((id) => !blocked.has(id) && (withRisky || !risky.has(id)));
  const bytes = go.reduce((b, id) => b + (h.assets[id]?.bytes ?? 0), 0);
  const own = go.filter((id) => h.assets[id]?.label === 'own').length;
  return <Dialog title={`Clear ${go.length} ${go.length === 1 ? 'file' : 'files'} (${gb(bytes)})?`} icon="trash" onClose={onCancel} width="w3"
    footer={<><Button onClick={onCancel}>Cancel</Button><Button kind="danger-solid" icon="trash" disabled={!go.length} onClick={() => onClear(go)}>Clear {go.length} {go.length === 1 ? 'file' : 'files'}</Button></>}>
    {where && <p className="small">Only from <b>{where}</b>.</p>}
    <p className="small">The files leave the disk and the canvas. Their recipe (model, prompt, settings, seed and inputs) and a small picture stay in <b>Library › Cleared</b>, where each can be made again. This cannot be undone.</p>
    {own > 0 && <Notice tone="warn">{own} of them {own === 1 ? 'is your own file' : 'are your own files'} (imported or drawn). {own === 1 ? 'It has' : 'They have'} no recipe and cannot be made again.</Notice>}
    {risk.blocked.length > 0 && <Notice><span>{risk.blocked.length} {risk.blocked.length === 1 ? 'file stays' : 'files stay'}: {risk.blocked.slice(0, 3).map((b) => `${name(b.id)} (${b.why})`).join(', ')}{risk.blocked.length > 3 ? '…' : ''}</span></Notice>}
    {risk.warn.length > 0 && <Notice tone="warn"><div>
      <b>{risk.warn.length} of these {risk.warn.length === 1 ? 'was' : 'were'} used to make files that stay.</b>
      <ul className="small riskList">{risk.warn.slice(0, 6).map((w) => <li key={w.id}>{name(w.id)} → {w.feeds.slice(0, 3).map((f) => `${name(f)} (${LABELS[h.assets[f]!.label].text.toLowerCase()})`).join(', ')}{w.feeds.length > 3 ? ` +${w.feeds.length - 3}` : ''}</li>)}</ul>
      <span className="small">The files that stay keep working. Only making them again from their recipe would need these first.</span>
      <label className="check"><input type="checkbox" checked={withRisky} onChange={(e) => setWithRisky(e.target.checked)} />Clear these too</label>
    </div></Notice>}
  </Dialog>;
}

/* ---------- Library › Cleared ---------- */
/** Cleared files with their recipe: make one again, or several. */
export function ClearedView({ notify }: { notify: (m: string) => void }) {
  const [list, setList] = useState<ClearedItem[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const load = useCallback(() => void api.historyCleared().then(setList).catch(() => setList([])), []);
  useEffect(() => { load(); }, [load]);
  const make = async (ids: string[]) => { const r = await api.historyMakeAgain(ids); notify(r.queued ? `Making ${r.queued} again: ${r.queued === 1 ? 'it lands' : 'they land'} on the canvas when done${r.error ? ` (${r.error})` : ''}` : r.error ?? 'Nothing to make'); setSel(new Set()); setTimeout(load, 500); };
  if (!list) return <div className="hiLoad"><Spinner /></div>;
  if (!list.length) return <Empty icon="clock" title="Nothing cleared">Files cleared in Project history keep their recipe here. Open it from the broom button above.</Empty>;
  const can = list.filter((c) => c.canMake);
  return <div className="clrView">
    <div className="row"><span className="xs faint" style={{ flex: 1 }}>{list.length} cleared · recipes kept · same settings and seed when made again</span>
      {sel.size > 0 ? <Button size="sm" kind="primary" icon="regen" onClick={() => void make([...sel])}>Make {sel.size} again</Button> : can.length > 0 && <Button size="sm" kind="quiet" onClick={() => setSel(new Set(can.map((c) => c.id)))}>Select all</Button>}
    </div>
    <div className="clrGrid">{list.map((c) => <div key={c.id} className={'clrItem' + (sel.has(c.id) ? ' on' : '') + (c.canMake ? '' : ' no')} title={c.prompt ?? ''} onClick={() => c.canMake && setSel((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })}>
      <div className="th">{c.kind === 'audio' ? <Icon name="sound" /> : <img src={thumbUrl(c.id)} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }} />}{c.kind === 'video' && <span className="vk"><Icon name="video" size="s" /></span>}</div>
      <div className="xs nm">{c.prompt ? c.prompt.slice(0, 60) : c.profileId ?? 'File'}</div>
      <div className="xs faint">{c.cleared ? `Cleared ${when(Date.parse(c.cleared))}` : 'Deleted'} · {gb(c.bytes)}</div>
      {c.canMake ? <Button size="sm" kind="quiet" icon="regen" onClick={(e) => { e.stopPropagation(); void make([c.id]); }}>Make again</Button> : <span className="xs dim">{c.why}</span>}
    </div>)}</div>
  </div>;
}
