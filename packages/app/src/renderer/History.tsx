/*
 * Project history and clean-up: one window over the app.
 * History (read-only): every generation, edit and import as a flow in time, newest on the right, with what each file
 * is for now. Clean up: the same flow (or a list) (or a grid) with a normal selection (click, Ctrl, Shift), filters and warnings: clear what is
 * selected, or everything else that is shown.
 * The window keeps its keys and pointer to itself, so the canvas and timeline under it never react.
 */
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  busy: { text: 'In use', tip: 'A job, an open form, an Edit document, a Batch card or the chat uses it', icon: 'pin' },
  needed: { text: 'Needed', tip: 'Something that stays was made from it', icon: 'link' },
  kept: { text: 'Kept', tip: 'You chose to keep it', icon: 'check' },
  recent: { text: 'New', tip: 'Made in the last 24 hours', icon: 'clock' },
  likely: { text: 'Probably used', tip: 'Signs that you used it (something was made from it, you named or filed it...): check it yourself', icon: 'info' },
  leftover: { text: 'Leftover', tip: 'Nothing uses it', icon: 'trash' },
  helper: { text: 'Working copy', tip: 'A copy the app makes by itself and makes again when needed', icon: 'copy' },
  own: { text: 'Your file', tip: 'Imported or drawn by you: cannot be made again', icon: 'import' },
};
const PROTECTED = new Set<HLabel>(['used', 'busy', 'needed', 'kept']);
const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const when = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayOf = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/* ---------- smart filters ---------- */
type F = 'leftover' | 'recent' | 'likely' | 'helper' | 'own' | 'protected' | 'image' | 'video' | 'audio' | 'older' | 'dead' | 'offcanvas' | 'trash' | 'big';
const FILTERS: { id: F; label: string; tip: string; group: 'what' | 'type' | 'smart' }[] = [
  { id: 'leftover', label: 'Leftovers', tip: 'Nothing uses them', group: 'what' },
  { id: 'likely', label: 'Probably used', tip: 'Signs say you used them: check before clearing', group: 'what' },
  { id: 'helper', label: 'Working copies', tip: 'Copies the app makes again by itself', group: 'what' },
  { id: 'own', label: 'Your files', tip: 'Imported or drawn: cannot be made again', group: 'what' },
  { id: 'protected', label: 'Staying', tip: 'In a film, in use, needed or kept', group: 'what' },
  { id: 'recent', label: 'New', tip: 'Made in the last 24 hours', group: 'what' },
  { id: 'image', label: 'Pictures', tip: '', group: 'type' }, { id: 'video', label: 'Clips', tip: '', group: 'type' }, { id: 'audio', label: 'Sounds', tip: '', group: 'type' },
  { id: 'older', label: 'Older tries', tip: 'Not the newest result of their generation', group: 'smart' },
  { id: 'dead', label: 'Dead ends', tip: 'Nothing was made from them', group: 'smart' },
  { id: 'offcanvas', label: 'Not on the canvas', tip: '', group: 'smart' },
  { id: 'trash', label: 'In the Library trash', tip: '', group: 'smart' },
  { id: 'big', label: 'Big (over 50 MB)', tip: '', group: 'smart' },
];
/** on the timeline of any film of the project, or not */
type OnTl = 'all' | 'on' | 'off';
type Mods = { shift: boolean; ctrl: boolean };
const modsOf = (e: React.MouseEvent): Mods => ({ shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;
type Age = 'any' | 'day' | 'week' | 'month';
const AGE_MS: Record<Age, number> = { any: 0, day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };

/* ---------- flow chart geometry ---------- */
const COLW = 188, ROWH = 156, CARDW = 168, CARDH = 132, PADX = 40, PADY = 56;

/** Clean up for an archive: what matters first, the rest by how likely it is wanted */
const SECTIONS: { id: string; label: string; tip: string; has: (s: HAssetState) => boolean }[] = [
  { id: 'clip', label: 'In your films', tip: 'On the timeline of a film: always stays', has: (s) => s.film === 'clip' },
  { id: 'source', label: 'Pictures that made them', tip: 'The pictures the clips in your films were made from directly', has: (s) => s.film === 'source' },
  { id: 'way', label: 'Optional: worth a look', tip: 'Earlier steps of what stays, files you named, kept or use elsewhere, and your own files', has: (s) => /^(needed|kept|busy|likely|own)$/.test(s.label) },
  { id: 'rest', label: 'Optional: other tries', tip: 'New files, leftovers and working copies', has: () => true },
];
const sectionOf = (s: HAssetState) => SECTIONS.findIndex((x) => x.has(s));

type Layout = 'flow' | 'list' | 'grid';

function HistoryWindow({ mode0, focus0, onClose }: { mode0: Mode; focus0?: string; onClose: () => void }) {
  const { assets, story, allProfiles } = useContext(C);
  const [h, setH] = useState<HistoryView | null>(null);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<Mode>(mode0);
  const [layout, setLayout] = useState<Layout>('flow');
  const [tool, setTool] = useState<'select' | 'move'>('select');   // what a plain drag does in the flow chart while cleaning up
  const [moreF, setMoreF] = useState(false);   // the row of finer filters
  const panFlow = useRef<(dx: number, dy: number) => void>(() => {});
  const [focus, setFocus] = useState<string | null>(focus0 ?? null);
  const [picked, setSel] = useState<Set<string>>(new Set());   // in the whole project; `sel` is the part that is shown
  const anchor = useRef<string | null>(null);   // where a Shift range starts
  const win = useRef<HTMLDivElement>(null);
  const [arch, setArch] = useState(false);   // picking for an archive: a click adds or removes, nothing is lost by a click
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [onTl, setOnTl] = useState<OnTl>('all');
  const [filters, setFilters] = useState<Set<F>>(new Set());
  const [age, setAge] = useState<Age>('any');
  const [place, setPlace] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [ask, setAsk] = useState<null | { ids: string[]; stay?: Set<string> }>(null);
  const [done, setDone] = useState<null | { cleared: number; bytes: number; skipped: number }>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const v = await api.historyGet(formHolds()); if (!v) { setErr('Open a project first.'); return; } setH(v); setErr(''); }
    catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { win.current?.focus(); }, []);   // so Ctrl+A, Delete and Escape work at once
  useEffect(() => { if (h) setSel((s) => { const n = new Set([...s].filter((id) => h.assets[id])); return n.size === s.size ? s : n; }); }, [h]);

  const name = (id: string) => { const a = assets.get(id); return a ? assetName(a, story.meta) : 'File'; };
  const title = (n: HNode) => (n.profileId ? allProfiles.find((p) => p.id === n.profileId)?.title ?? n.title : n.title);
  const nodeById = useMemo(() => new Map((h?.nodes ?? []).map((n) => [n.id, n])), [h]);

  /** inside the picked folder (with its subfolders) or canvas group */
  const inPlace = useCallback((id: string) => {
    if (!place) return true;
    const p = h?.place[id];
    if (place === 'none') return !p?.folder;
    if (place.startsWith('group:')) return p?.group === place.slice(6);
    const f = place.slice(7); return p?.folder === f || !!p?.folder?.startsWith(f + '/');
  }, [h, place]);
  const placeName = place === 'none' ? 'no folder' : place.replace(/^(folder|group):/, '');

  /* what is shown: filters inside a group are "any of", groups together are "all of" */
  const shows = useCallback((s: HAssetState) => {
    if (!h) return false;
    if (mode !== 'clean') return true;   // the filters belong to Clean up
    if (onTl !== 'all' && (s.label === 'used') !== (onTl === 'on')) return false;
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
  }, [h, mode, onTl, filters, age, inPlace, story.meta]);
  const all = useMemo(() => Object.values(h?.assets ?? {}), [h]);
  const shown = useMemo(() => all.filter(shows), [all, shows]);
  const shownSet = useMemo(() => new Set(shown.map((s) => s.id)), [shown]);
  const filtering = mode === 'clean' && (filters.size > 0 || age !== 'any' || !!place || onTl !== 'all');
  /** only what is shown counts as selected: nothing hidden by a filter or in another folder is ever cleared */
  const sel = useMemo(() => (mode === 'clean' ? new Set([...picked].filter((id) => shownSet.has(id))) : new Set<string>()), [picked, shownSet, mode]);
  const canClear = (id: string) => !!h?.assets[id] && !h.assets[id]!.locked;
  const going = [...sel].filter(canClear), rest = shown.filter((s) => !s.locked && s.label !== 'kept' && !sel.has(s.id)).map((s) => s.id);
  const bytesOf = (ids: string[]) => ids.reduce((b, id) => b + (h?.assets[id]?.bytes ?? 0), 0);
  const listRows = useMemo(() => (h ? rowsOf(h, shown) : []), [h, shown]);
  const gridOrder = useMemo(() => [...shown].sort((a, b) => (arch ? sectionOf(a) - sectionOf(b) : 0) || b.created - a.created), [shown, arch]);
  /** the files in the order they are drawn: what a Shift range runs over */
  const order = useMemo(() => (layout === 'grid' ? gridOrder.map((s) => s.id) : layout === 'list' ? listRows.flatMap((r) => r.list.map((s) => s.id)) : (h?.nodes ?? []).flatMap((n) => n.outputs).filter((id) => shownSet.has(id))), [layout, gridOrder, listRows, h, shownSet]);
  const tlCount = useMemo(() => { const c = { on: 0, off: 0 }; for (const s of all) if (inPlace(s.id)) c[s.label === 'used' ? 'on' : 'off']++; return c; }, [all, inPlace]);
  const places = useMemo(() => { const f = new Set<string>(place.startsWith('folder:') ? [place.slice(7)] : []), g = new Set<string>(place.startsWith('group:') ? [place.slice(6)] : []);   /* the picked one stays listed when it is emptied */ for (const p of Object.values(h?.place ?? {})) { if (p.folder) p.folder.split('/').forEach((_, i, a) => f.add(a.slice(0, i + 1).join('/'))); if (p.group) g.add(p.group); } return { folders: [...f].sort(), groups: [...g].sort() }; }, [h, place]);

  const rel = useMemo(() => (h && focus && h.assets[focus] ? relatives(h, focus) : null), [h, focus]);
  const totals = useMemo(() => { const t = { bytes: 0, count: 0, clearable: 0, clearBytes: 0 }; for (const s of all) { t.bytes += s.bytes; t.count++; if (s.pre) { t.clearable++; t.clearBytes += s.bytes; } } return t; }, [all]);

  /** add to or take from the selection */
  const tick = (ids: string[], on: boolean) => {
    const go = on ? ids.filter((id) => shownSet.has(id)) : ids;
    if (ids.length && !go.length) { showToast('Hidden by the filters: only shown files can be selected'); return; }
    setSel((s) => { const n = new Set(s); for (const id of go) on ? n.add(id) : n.delete(id); return n; });
  };
  /** a click on a file, as in Explorer: alone = only this one, Ctrl = add or remove it, Shift = everything from the last click to here */
  const pick = (id: string, m: Mods) => {
    if (mode !== 'clean') { setFocus(id); return; }
    if (!shownSet.has(id)) { setFocus(id); return; }
    const from = anchor.current ? order.indexOf(anchor.current) : -1, to = order.indexOf(id);
    if (m.shift && from >= 0 && to >= 0) { const range = order.slice(Math.min(from, to), Math.max(from, to) + 1); setSel((s) => new Set(m.ctrl || arch ? [...s, ...range] : range)); }
    else { anchor.current = id; if (m.ctrl || arch) tick([id], !sel.has(id)); else setSel(new Set([id])); }
    setFocus(id);
  };
  const toggleOne = (id: string, m: Mods) => (m.shift ? pick(id, { shift: true, ctrl: true }) : (anchor.current = id, tick([id], !sel.has(id))));
  const startArchive = () => {
    if (arch) { setArch(false); setSel(new Set()); return; }
    const want = all.filter((s) => s.film || s.label === 'kept').map((s) => s.id);
    if (!all.some((s) => s.film)) { showToast('No film has clips on its timeline yet, so there is nothing to start from'); return; }
    setArch(true); setOnTl('all'); setFilters(new Set()); setAge('any'); setSel(new Set(want));
  };
  /** drag a box over the files; near an edge the view moves along. In the flow chart the Move tool gives a plain drag back to the chart */
  const startBox = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement, area = t.closest<HTMLElement>('.hiList, .hiFlow');
    if (mode !== 'clean' || e.button !== 0 || !area || t.closest('.hiNav, input')) return;
    const r = area.getBoundingClientRect(), add = e.ctrlKey || e.metaKey || e.shiftKey;
    if (e.clientX > r.left + area.clientWidth) return;   // the scrollbar
    const flow = area.classList.contains('hiFlow');
    if (flow && tool === 'move' && !add) return;
    const base = add || arch ? [...picked] : [], hit = new Set<string>();
    let x0 = e.clientX - r.left + area.scrollLeft, y0 = e.clientY - r.top + area.scrollTop, px = e.clientX, py = e.clientY, on = false, raf = 0, last = '';
    const draw = () => {
      const ax = x0 - area.scrollLeft + r.left, ay = y0 - area.scrollTop + r.top;
      const L = Math.min(ax, px), R = Math.max(ax, px), T = Math.min(ay, py), B = Math.max(ay, py);
      const l = Math.max(L, r.left), tp = Math.max(T, r.top);
      setBox({ left: l, top: tp, width: Math.max(0, Math.min(R, r.right) - l), height: Math.max(0, Math.min(B, r.bottom) - tp) });
      // only drawn files are looked at; one that scrolled away inside the box stays in it. A "+3" stands for the files behind it
      for (const el of area.querySelectorAll<HTMLElement>('[data-peek], [data-more]')) {
        const q = el.getBoundingClientRect(), inside = q.right > L && q.left < R && q.bottom > T && q.top < B;
        for (const id of el.dataset.more?.split(' ') ?? [el.dataset.peek!]) if (inside && shownSet.has(id)) hit.add(id); else hit.delete(id);
      }
      const key = [...hit].join(); if (key !== last) { last = key; setSel(new Set([...base, ...hit])); }
    };
    const edge = (p: number, a: number, b: number) => (p < a + 30 ? -14 : p > b - 30 ? 14 : 0);
    const tickScroll = () => {
      const dx = flow ? edge(px, r.left, r.right) : 0, dy = edge(py, r.top, r.bottom);
      if (flow && (dx || dy)) { x0 -= dx; y0 -= dy; panFlow.current(-dx, -dy); draw(); }
      else if (dy) { const was = area.scrollTop; area.scrollTop += dy; if (area.scrollTop !== was) draw(); }
      raf = requestAnimationFrame(tickScroll);
    };
    const mv = (ev: PointerEvent) => {
      px = ev.clientX; py = ev.clientY;
      if (!on) { if (Math.abs(px - e.clientX) + Math.abs(py - e.clientY) < 6) return; on = true; if (!base.length) setSel(new Set()); raf = requestAnimationFrame(tickScroll); }
      draw();
    };
    const end = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      cancelAnimationFrame(raf); setBox(null); if (!on) return;
      const eat = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };   // the click that ends the drag is not a click on a file
      window.addEventListener('click', eat, true); setTimeout(() => window.removeEventListener('click', eat, true), 0);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  /** a whole generation (its header in the flow chart) */
  const pickAll = (ids: string[], m: Mods) => { if (mode !== 'clean') return; const go = ids.filter((id) => shownSet.has(id)); if (m.ctrl || m.shift || arch) tick(go, !go.every((id) => sel.has(id))); else setSel(new Set(go)); };
  /** right-click: a file outside the selection becomes the selection, as in Explorer */
  const openMenu = (x: number, y: number, id: string) => { if (mode === 'clean' && !arch && !sel.has(id) && shownSet.has(id)) { anchor.current = id; setSel(new Set([id])); } setMenu({ x, y, id }); };
  const selectAll = () => setSel((s) => new Set([...s, ...order]));
  /** a plain swap of everything shown, film and kept files too: clearing leaves those out by itself. The swap of an archive pick is what goes, so picking ends */
  const invert = () => { setArch(false); setSel((s) => new Set([...[...s].filter((id) => !shownSet.has(id)), ...shown.filter((x) => !s.has(x.id)).map((x) => x.id)])); };
  const keep = async (ids: string[], on: boolean) => { await api.historyKeep(ids, on); if (on) tick(ids, false); await load(); showToast(on ? `Keeping ${ids.length} ${ids.length === 1 ? 'file' : 'files'} and what ${ids.length === 1 ? 'it was' : 'they were'} made from` : 'No longer kept'); };
  const toggle = (f: F) => setFilters((s) => { const n = new Set(s); n.has(f) ? n.delete(f) : n.add(f); return n; });

  const secHead = (i: number) => {
    const list = gridOrder.filter((s) => sectionOf(s) === i), on = list.filter((s) => sel.has(s.id)).length;
    return <label className="hiSec" title={SECTIONS[i]!.tip}><input type="checkbox" checked={on === list.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < list.length; }} onChange={(e) => tick(list.map((s) => s.id), e.target.checked)} /><b>{SECTIONS[i]!.label}</b><span className="small dim">{on} of {list.length} · {gb(list.reduce((b, s) => b + s.bytes, 0))}</span></label>;
  };
  const goMode = (m: Mode) => { setMode(m); setDone(null); };

  /* clearing: first what it would touch, then for real */
  const clearSelected = () => { if (going.length) setAsk({ ids: going }); };
  const clearRest = () => { if (rest.length) setAsk({ ids: rest, stay: sel }); };
  const risk = useMemo(() => (h && ask ? clearRisk(h, ask.ids, ask.stay) : null), [h, ask]);
  const doClear = async (ids: string[]) => {
    setAsk(null); setBusy(true);
    try { const r = await api.historyClear(ids, formHolds()); setDone(r); setFocus(null); await load(); showToast(`Cleared ${files(r.cleared)} (${gb(r.bytes)})`); }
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
    if (mode === 'clean') {
      const many = !arch && sel.has(id) && sel.size > 1, ids = many ? [...sel] : [id], free = ids.filter(canClear);   // on a selected file: the whole selection
      const kept = ids.every((x) => h.assets[x]?.label === 'kept');
      items.push(
        { sep: true }, { header: many ? `${ids.length} selected` : 'Clean up' },
        kept ? { label: 'Stop keeping', icon: 'x', onClick: () => void keep(ids, false) } : { label: many ? `Keep ${ids.length}` : 'Keep it', icon: 'check', disabled: !free.length, sub: 'Marked as kept, with everything made to get there', onClick: () => void keep(free, true) },
        { label: 'Select its whole generation', icon: 'grid', disabled: !sib.length, sub: sib.length ? files(sib.length + 1) : 'No other results', onClick: () => tick([id, ...sib], true) },
        { label: 'Keep it, select the rest of its generation', icon: 'swap', disabled: !sib.length, onClick: () => { if (!s.locked) void keep([id], true); setSel(new Set(sib)); } },
        { label: 'Select everything made from it', icon: 'branch', disabled: !r.down.size, onClick: () => tick([...r.down], true) },
        { label: 'Select what it was made from', icon: 'back', disabled: !r.up.size, onClick: () => tick([...r.up], true) },
        { sep: true },
        { label: many ? `Clear ${files(free.length)}…` : 'Clear it…', icon: 'trash', danger: true, disabled: !free.length, sub: free.length ? undefined : 'In a film, or a job needs it', onClick: () => setAsk({ ids: free }) },
      );
    }
    return items;
  };

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();   // the canvas, timeline and app keys stay quiet while the window is open
    if (menu || ask) return;
    if (e.key === 'Escape') onClose();
    if (mode !== 'clean' || (e.target as HTMLElement).matches('select, input[type=text]')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); }
    if (e.key === 'Delete' && !arch) { e.preventDefault(); clearSelected(); }
  };

  return createPortal(<div className="dscrim hiScrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={win} className="hiWin" role="dialog" aria-modal="true" aria-label="Project history" onKeyDown={onKey} onKeyUp={(e) => e.stopPropagation()} tabIndex={-1}>
      <header className="hiHead">
        <Icon name="clock" size="l" />
        <h2>Project history</h2>
        <Seg size="sm" label="Mode" value={mode} onChange={goMode} options={[{ value: 'view', label: 'History', icon: 'clock' }, { value: 'clean', label: 'Clean up', icon: 'trash' }]} />
        <Seg size="sm" label="Layout" value={layout} onChange={setLayout} options={[{ value: 'grid', label: 'Grid', icon: 'grid' }, { value: 'list', label: 'List', icon: 'list' }, { value: 'flow', label: 'Flow', icon: 'lineage' }]} />
        <span className="sp" />
        {h && <span className="small dim">{totals.count} files · {gb(totals.bytes)}{totals.clearable ? <> · <b>{gb(totals.clearBytes)}</b> leftovers</> : null}</span>}
        <IconButton icon="restore" label="Read the project again" onClick={() => void load()} />
        <IconButton icon="x" label="Close (Esc)" onClick={onClose} />
      </header>
      {mode === 'clean' && h && <div className="hiFilters" role="toolbar" aria-label="Smart filters">
        {(places.folders.length > 0 || places.groups.length > 0) && <select className="selc sm hiPlace" aria-label="Folder to clean up" title="Work in one folder: only files in it are shown, selected and cleared" value={place} onChange={(e) => setPlace(e.target.value)}><option value="">All folders</option>{places.folders.map((f) => <option key={'f' + f} value={'folder:' + f}>Folder: {f}</option>)}{places.folders.length > 0 && <option value="none">Not in a folder</option>}{places.groups.map((g) => <option key={'g' + g} value={'group:' + g}>Canvas group: {g}</option>)}</select>}
        <Seg size="sm" label="Timeline" value={onTl} onChange={setOnTl} options={[{ value: 'all', label: 'All', count: tlCount.on + tlCount.off }, { value: 'on', label: 'On a timeline', count: tlCount.on, title: 'On the timeline of any film of this project' }, { value: 'off', label: 'Not on a timeline', count: tlCount.off, title: 'On no film\'s timeline' }]} />
        <Button size="sm" kind="quiet" icon="chev" aria-expanded={moreF} title="Leftovers, kind, age and more" onClick={() => setMoreF((x) => !x)}>Filters{filters.size + (age !== 'any' ? 1 : 0) > 0 ? ` (${filters.size + (age !== 'any' ? 1 : 0)})` : ''}</Button>
        {moreF && <div className="hiMoreF">{(['what', 'type', 'smart'] as const).map((g) => <div key={g} className="fg">{FILTERS.filter((f) => f.group === g).map((f) => {
          const n = all.filter((s) => f.id === 'protected' ? PROTECTED.has(s.label) : f.group === 'what' ? s.label === f.id : f.group === 'type' ? s.kind === f.id : true).length;
          return <button key={f.id} type="button" className={'chip' + (filters.has(f.id) ? ' on' : '')} aria-pressed={filters.has(f.id)} title={f.tip || undefined} onClick={() => toggle(f.id)}>{f.label}{f.group !== 'smart' && <span className="faint"> {n}</span>}</button>;
        })}</div>)}
        <select className="selc sm" aria-label="Age" value={age} onChange={(e) => setAge(e.target.value as Age)}><option value="any">Any age</option><option value="day">Older than a day</option><option value="week">Older than a week</option><option value="month">Older than a month</option></select></div>}
        {filtering && <Button size="sm" kind="quiet" icon="x" onClick={() => { setFilters(new Set()); setAge('any'); setPlace(''); setOnTl('all'); }}>Show all</Button>}
        <span className="sp" />
        <Button size="sm" kind={arch ? 'primary' : 'secondary'} icon="bookmark" aria-pressed={arch} title="Selects what an archive needs: the clips in your films and the pictures they were made from. Add what you like, then clear the others" onClick={startArchive}>Pick for archive</Button>
        <span className="hiSel" role="group" aria-label="Select">
          <span className="small dim">Select</span>
          <Button size="sm" kind="quiet" disabled={!shown.length} title="Every shown file (Ctrl+A)" onClick={selectAll}>All</Button>
          <Button size="sm" kind="quiet" disabled={!sel.size} onClick={() => setSel(new Set())}>None</Button>
          <Button size="sm" kind="quiet" disabled={!shown.length} title="Swap selected and not selected, for every shown file. Files in a film can be selected but are never cleared" onClick={invert}>Invert</Button>
          <Button size="sm" kind="quiet" disabled={!shown.some((s) => s.pre)} title="Shown files that nothing uses, and working copies the app makes again" onClick={() => setSel(new Set(shown.filter((s) => s.pre).map((s) => s.id)))}>Leftovers</Button>
          <InfoTip label="How to select">Click a file to select it. Ctrl+click adds or removes one, Shift+click takes everything in between, dragging a box takes what it touches (in Flow, the middle mouse button moves the chart), Ctrl+A takes all that is shown. Then clear what you selected, or keep it and clear the others. Only shown files are ever cleared.</InfoTip>
        </span>
      </div>}
      <div className="hiMain" onPointerDownCapture={startBox}>
        {!h ? <div className="hiLoad">{err ? <Notice tone="bad">{err}</Notice> : <><Spinner /> Reading the project…</>}</div>
          : !h.nodes.length ? <Empty icon="clock" title="Nothing made yet">Generations, edits and imports show up here as they happen.</Empty>
          : layout === 'flow' ? <Flow h={h} mode={mode} sel={sel} focus={focus} rel={rel} shownSet={filtering ? shownSet : null} name={name} title={title} onFocus={setFocus} onPick={pick} onTick={toggleOne} onAll={pickAll} onMenu={openMenu} arch={arch} tool={tool} onTool={setTool} onNone={() => { if (!arch) setSel(new Set()); }} pan={panFlow} />
          : !shown.length ? <div className="hiList"><Empty icon="search" title="Nothing matches">Change the filters above.</Empty></div>
          : layout === 'list' ? <List rows={listRows} h={h} mode={mode} sel={sel} focus={focus} name={name} title={title} onNone={() => { if (!arch) setSel(new Set()); }} onPick={pick} onTick={toggleOne} onAll={(ids, on) => tick(ids, on)} onMenu={openMenu} />
          : <div className={'hiList hiGrid' + (arch ? ' arch' : '')} onClick={(e) => { if (e.target === e.currentTarget && !arch) setSel(new Set()); }}>{gridOrder.map((s, i) => { const sec = arch ? sectionOf(s) : -1; return <Fragment key={s.id}>{arch && (i === 0 || sectionOf(gridOrder[i - 1]!) !== sec) && secHead(sec)}<Thumb s={s} mode={mode} ticked={sel.has(s.id)} ring={s.id === focus ? 'focus' : undefined} name={name(s.id)} onPick={(m) => pick(s.id, m)} onTick={(m) => toggleOne(s.id, m)} onMenu={(x, y) => openMenu(x, y, s.id)} /></Fragment>; })}</div>}
        {h && <Side h={h} id={focus} mode={mode} sel={sel} name={name} title={title} onFocus={setFocus} onTick={toggleOne} onKeep={(id, on) => void keep([id], on)} onClose={() => setFocus(null)} onCanvas={(id) => { onClose(); showOnCanvas(id); }} />}
      </div>
      {mode === 'clean' && <footer className="hiFoot">
        {done ? <Notice icon="check"><span><b>Cleared {files(done.cleared)} ({gb(done.bytes)}).</b>{done.skipped ? ` ${done.skipped} stayed because they are in use.` : ''} Their recipes are in Library › Cleared, where any of them can be made again.<br />
          <span className="dim"><Icon name="info" size="s" /> Tip: ComfyUI keeps its own copies of everything it made and every picture it was sent, in its <span className="mono">output</span> and <span className="mono">input</span> folders. When no job is running you can delete what is in those two folders to free that space as well.</span></span></Notice>
          : <span className="small dim">{LEGEND.map((l) => <span key={l} className={'hiKey l-' + l}><i />{LABELS[l].text}</span>)}</span>}
        <span className="sp" />
        <span className="small hiCount"><b>{sel.size}</b> of {shown.length} selected{sel.size ? ` · ${gb(bytesOf([...sel]))}` : ''}</span>
        <Button kind={arch ? 'danger-solid' : 'secondary'} icon="trash" disabled={!rest.length || busy} title={sel.size ? `Keeps what you selected and clears the other shown files (${gb(bytesOf(rest))}). Files in a film always stay` : `Every shown file (${gb(bytesOf(rest))}). Files in a film always stay`} onClick={clearRest}>{sel.size ? `Keep selected, clear the other ${rest.length}…` : `Clear all ${rest.length} shown…`}</Button>
        {!arch && <Button kind="danger-solid" icon="trash" disabled={!going.length || busy} title={sel.size && !going.length ? 'These are in a film, or a job needs them: they always stay' : undefined} onClick={clearSelected}>{busy ? 'Clearing…' : `Clear selected${going.length ? ` (${going.length})` : ''}…`}</Button>}
      </footer>}
      {mode === 'view' && <footer className="hiFoot"><span className="small dim">{LEGEND.map((l) => <span key={l} className={'hiKey l-' + l}><i />{LABELS[l].text}</span>)}</span><span className="sp" /><InfoTip label="How to move around">Drag to move · wheel to zoom · click a file for its trail · right-click for more</InfoTip><Button size="sm" icon="trash" onClick={() => goMode('clean')}>Clean up…</Button></footer>}
      {menu && <Menu x={menu.x} y={menu.y} items={menuItems(menu.id)} label="File" onClose={() => setMenu(null)} />}
      {ask && risk && h && <ClearDialog h={h} ids={ask.ids} risk={risk} stay={ask.stay?.size ?? 0} archive={arch && !!ask.stay} where={place ? placeName : ''} name={name} onCancel={() => setAsk(null)} onClear={(ids) => void doClear(ids)} />}
    </div>
    {box && <div className="hiBox" style={box} />}
  </div>, document.body);
}
const LEGEND: HLabel[] = ['used', 'needed', 'kept', 'busy', 'recent', 'likely', 'leftover', 'helper', 'own'];

/* ---------- a file as a small tile (thumbnail, state, tick) ---------- */
function Thumb({ s, mode, ticked, dim, ring, name, onPick, onTick, onMenu, big }: { s: HAssetState; mode: Mode; ticked: boolean; dim?: boolean; ring?: 'focus' | 'up' | 'down'; name: string; onPick: (m: Mods) => void; onTick: (m: Mods) => void; onMenu: (x: number, y: number) => void; big?: boolean }) {
  return <div className={`hiT l-${s.label}${dim ? ' dim' : ''}${ring ? ' r-' + ring : ''}${ticked ? ' ticked' : ''}${big ? ' big' : ''}`} data-peek={s.id}
    title={`${name}\n${LABELS[s.label].text}: ${s.reasons.join('; ')}\n${gb(s.bytes)}`}
    onClick={(e) => { e.stopPropagation(); onPick(modsOf(e)); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onMenu(e.clientX, e.clientY); }} onPointerDown={(e) => e.stopPropagation()}>
    {s.kind === 'audio' ? <span className="snd"><Icon name="sound" /></span> : <img src={thumbUrl(s.id)} alt="" loading="lazy" draggable={false} />}
    {s.kind === 'video' && <span className="vk"><Icon name="video" size="s" /></span>}
    <span className="st" />
    {mode === 'clean' && <button type="button" className="tk" role="checkbox" aria-checked={ticked} aria-label={`Select ${name}`} onClick={(e) => { e.stopPropagation(); onTick(modsOf(e)); }}>{ticked && <Icon name="check" size="s" />}</button>}
    {mode === 'clean' && s.locked && <span className="lk" title={s.reasons.join('; ')}><Icon name={LABELS[s.label].icon} size="s" /></span>}
  </div>;
}

/* ---------- flow chart: pans and zooms by itself ---------- */
function Flow({ h, mode, sel, focus, rel, shownSet, name, title, onFocus, onPick, onTick, onAll, onMenu, arch, tool, onTool, onNone, pan }: { arch: boolean; onNone: () => void; tool: 'select' | 'move'; onTool: (t: 'select' | 'move') => void; pan: { current: (dx: number, dy: number) => void }; h: HistoryView; mode: Mode; sel: Set<string>; focus: string | null; rel: { up: Set<string>; down: Set<string> } | null; shownSet: Set<string> | null; name: (id: string) => string; title: (n: HNode) => string; onFocus: (id: string | null) => void; onPick: (id: string, m: Mods) => void; onTick: (id: string, m: Mods) => void; onAll: (ids: string[], m: Mods) => void; onMenu: (x: number, y: number, id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const W = PADX * 2 + h.cols * COLW, H = PADY + h.rows * ROWH + 20;
  const [v, setV] = useState({ x: 0, y: 0, k: 1 });
  const placed = useRef(false);
  const [open, setOpen] = useState<string | null>(null);   // the stack that shows all its files
  pan.current = (dx, dy) => setV((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
  const selecting = mode === 'clean' && tool === 'select';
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
    if (e.button === 1) e.preventDefault();
    if (mode === 'clean' && e.button === 0 && (selecting || e.ctrlKey || e.metaKey || e.shiftKey)) return;   // the window draws a box instead
    const sx = e.clientX, sy = e.clientY, o = v; let moved = false;
    const mv = (ev: PointerEvent) => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true; setV({ ...o, x: o.x + ev.clientX - sx, y: o.y + ev.clientY - sy }); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (!moved) { onFocus(null); setOpen(null); } };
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
  return <div className={'hiFlow' + (selecting ? ' pick' : '') + (arch ? ' arch' : '')} ref={box} onClick={() => { if (selecting) { onFocus(null); setOpen(null); onNone(); } }} onWheel={wheel} onPointerDown={down}>
    <div className="hiPlane" style={{ width: W, height: H, transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})` }}>
      {days.map((d) => <div key={d.x} className="hiDay" style={{ left: d.x, height: H }}><span>{d.label}</span></div>)}
      <svg className="hiLinks" width={W} height={H}>
        {h.links.filter((l) => visIds.has(l.from) || visIds.has(l.to)).map((l, i) => {
          const a = byId.get(l.from)!, b = byId.get(l.to)!;
          const x1 = PADX + a.col * COLW + CARDW, y1 = PADY + a.row * ROWH + CARDH / 2, x2 = PADX + b.col * COLW, y2 = PADY + b.row * ROWH + CARDH / 2;
          const on = !!rel && hot(l.asset) && b.outputs.some(hot), dx = Math.max(30, (x2 - x1) / 2);
          return <path key={i} className={on ? 'on' : rel && mode === 'view' ? 'off' : ''} d={`M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`} />;
        })}
      </svg>
      {visible.map((n) => {
        const outs = n.outputs.filter((o) => h.assets[o]); const all = open === n.id, showN = all ? outs.length : outs.length > 4 ? 3 : 4, more = outs.slice(showN), moreSel = more.filter((o) => sel.has(o)).length;
        const dimNode = (mode === 'view' && rel && !nodeHot(n)) || (shownSet && !outs.some((o) => shownSet.has(o)));
        return <div key={n.id} className={`hiNode k-${n.kind}${dimNode ? ' dim' : ''}${nodeHot(n) ? ' hot' : ''}${all ? ' open' : ''}${mode === 'clean' ? ' cl' : ''}`} style={{ left: PADX + n.col * COLW, top: PADY + n.row * ROWH, width: all ? CARDW * 2 : CARDW, height: all ? undefined : CARDH }} onContextMenu={(e) => { e.preventDefault(); if (outs[0]) onMenu(e.clientX, e.clientY, outs[0]); }}>
          <div className="nh" onPointerDown={mode === 'clean' ? (e) => e.stopPropagation() : undefined} onClick={mode === 'clean' ? (e) => { e.stopPropagation(); onAll(outs, modsOf(e)); } : undefined}><b title={n.prompt || title(n)}>{title(n)}</b><span className="xs faint">{outs.length > 1 ? `×${outs.length} · ` : ''}{new Date(n.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span></div>
          <div className={'nt n' + Math.min(outs.length, 4)}>
            {outs.slice(0, showN).map((o) => <Thumb key={o} s={h.assets[o]!} mode={mode} ticked={sel.has(o)} dim={!!shownSet && !shownSet.has(o)} ring={o === focus ? 'focus' : rel?.up.has(o) ? 'up' : rel?.down.has(o) ? 'down' : undefined} name={name(o)} onPick={(m) => onPick(o, m)} onTick={(m) => onTick(o, m)} onMenu={(x, y) => onMenu(x, y, o)} />)}
            {more.length > 0 && <button type="button" data-more={more.join(' ')} className={'more' + (moreSel ? ' on' : '')} onPointerDown={mode === 'view' ? (e) => e.stopPropagation() : undefined} onClick={(e) => { e.stopPropagation(); setOpen(n.id); }} title={`Show all ${outs.length}${moreSel ? ` (${moreSel} of these are selected)` : ''}`}>+{more.length}{moreSel > 0 && <span className="xs">{moreSel} sel.</span>}</button>}
            {all && <button type="button" className="more" onClick={(e) => { e.stopPropagation(); setOpen(null); }}>Less</button>}
            {!outs.length && <span className="xs faint gone">cleared</span>}
          </div>
        </div>;
      })}
    </div>
    <div className="hiNav" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      {mode === 'clean' && <Seg size="sm" label="Dragging" value={tool} onChange={onTool} options={[{ value: 'select', label: 'Select', icon: 'marquee', title: 'Drag a box over files to select them. The middle mouse button moves the chart' }, { value: 'move', label: 'Move', icon: 'move', title: 'Drag to move the chart. Hold Ctrl or Shift to drag a box' }]} />}
      <IconButton size="sm" icon="minus" label="Zoom out" onClick={() => setV((c) => ({ ...c, k: Math.max(0.12, c.k / 1.3) }))} />
      <span className="mono xs dim">{Math.round(v.k * 100)}%</span>
      <IconButton size="sm" icon="plus" label="Zoom in" onClick={() => setV((c) => ({ ...c, k: Math.min(2.5, c.k * 1.3) }))} />
      <Button size="sm" kind="quiet" onClick={fit}>Fit</Button>
      <Button size="sm" kind="quiet" onClick={latest}>Newest</Button>
    </div>
  </div>;
}

/* ---------- list: one row per generation, biggest first ---------- */
type Row = { n: HNode; list: HAssetState[]; bytes: number };
function rowsOf(h: HistoryView, shown: HAssetState[]): Row[] {
  const m = new Map<string, HAssetState[]>(); for (const s of shown) (m.get(s.node) ?? m.set(s.node, []).get(s.node)!).push(s);
  const byId = new Map(h.nodes.map((n) => [n.id, n]));
  return [...m.entries()].map(([id, list]) => ({ n: byId.get(id)!, list, bytes: list.reduce((b, s) => b + s.bytes, 0) })).filter((g) => g.n).sort((a, b) => b.bytes - a.bytes);
}
function List({ rows, h, mode, sel, focus, name, title, onNone, onPick, onTick, onAll, onMenu }: { rows: Row[]; h: HistoryView; mode: Mode; sel: Set<string>; focus: string | null; name: (id: string) => string; title: (n: HNode) => string; onNone: () => void; onPick: (id: string, m: Mods) => void; onTick: (id: string, m: Mods) => void; onAll: (ids: string[], on: boolean) => void; onMenu: (x: number, y: number, id: string) => void }) {
  return <div className="hiList" onClick={(e) => { if (e.target === e.currentTarget) onNone(); }}>{rows.map(({ n, list, bytes }) => {
    const on = list.filter((s) => sel.has(s.id)).length, used = n.outputs.filter((o) => h.assets[o] && PROTECTED.has(h.assets[o]!.label)).length;
    return <section key={n.id} className="hiRow">
      <div className="rh">
        {mode === 'clean' && <input type="checkbox" aria-label="Select this generation" checked={on === list.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < list.length; }} onChange={(e) => onAll(list.map((s) => s.id), e.target.checked)} />}
        <b>{title(n)}</b>
        <span className="small dim">{n.outputs.length > 1 ? `${n.outputs.length} results${used ? `, ${used} staying` : ''}` : LABELS[list[0]!.label].text} · {when(n.time)} · {gb(bytes)}</span>
        {n.prompt && <span className="xs faint pr" title={n.prompt}>{n.prompt}</span>}
      </div>
      <div className="rt">{list.map((s) => <Thumb key={s.id} s={s} mode={mode} ticked={sel.has(s.id)} ring={s.id === focus ? 'focus' : undefined} name={name(s.id)} onPick={(m) => onPick(s.id, m)} onTick={(m) => onTick(s.id, m)} onMenu={(x, y) => onMenu(x, y, s.id)} />)}</div>
    </section>;
  })}</div>;
}

/* ---------- side panel: the focused file, why it stays or goes, its trail ---------- */
function Side({ h, id, mode, sel, name, title, onFocus, onTick, onKeep, onClose, onCanvas }: { h: HistoryView; id: string | null; mode: Mode; sel: Set<string>; name: (id: string) => string; title: (n: HNode) => string; onFocus: (id: string) => void; onTick: (id: string, m: Mods) => void; onKeep: (id: string, on: boolean) => void; onClose: () => void; onCanvas: (id: string) => void }) {
  const s = id ? h.assets[id] : undefined;
  if (!s || !id) return <aside className="hiSide empty"><Icon name="lineage" size="l" /><p className="small dim">Click a file to see its trail.</p></aside>;
  const n = h.nodes.find((x) => x.id === s.node), r = relatives(h, id);
  const strip = (ids: string[], label: string) => ids.length ? <div className="sec"><div className="xs dim">{label} ({ids.length})</div><div className="strip">{ids.slice(0, 24).map((x) => h.assets[x] && <Thumb key={x} s={h.assets[x]!} mode={mode} ticked={sel.has(x)} name={name(x)} onPick={() => onFocus(x)} onTick={() => onTick(x, { shift: false, ctrl: true })} onMenu={() => {}} />)}{ids.length > 24 && <span className="xs faint">+{ids.length - 24}</span>}</div></div> : null;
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
    </div>
    {strip(sibs, 'Same generation')}
    {strip([...r.up], 'Made from')}
    {strip([...r.down], 'Made from it')}
  </aside>;
}

/* ---------- the question before clearing ---------- */
/** Files that deserve a second look are left out until their box is ticked. For an archive, earlier steps go by default. */
function ClearDialog({ h, ids, risk, stay, archive, where, name, onCancel, onClear }: { h: HistoryView; ids: string[]; risk: ReturnType<typeof clearRisk>; stay: number; archive: boolean; where: string; name: (id: string) => string; onCancel: () => void; onClear: (ids: string[]) => void }) {
  const [withRisky, setWithRisky] = useState(archive), [withOwn, setWithOwn] = useState(false), [withBusy, setWithBusy] = useState(false), [withKept, setWithKept] = useState(false);
  const kindOf = useMemo(() => new Map(h.nodes.map((n) => [n.id, n.kind])), [h]);
  const blocked = new Set(risk.blocked.map((b) => b.id)), risky = new Set(risk.warn.map((w) => w.id)), free = ids.filter((id) => !blocked.has(id));
  const own = new Set(free.filter((id) => /^(import|sketch)$/.test(kindOf.get(h.assets[id]?.node ?? '') ?? ''))), inUse = new Set(free.filter((id) => h.assets[id]?.label === 'busy')), kept = new Set(free.filter((id) => h.assets[id]?.label === 'kept'));
  const go = free.filter((id) => (withRisky || !risky.has(id)) && (withOwn || !own.has(id)) && (withBusy || !inUse.has(id)) && (withKept || !kept.has(id)));
  const bytes = go.reduce((b, id) => b + (h.assets[id]?.bytes ?? 0), 0), were = (n: number) => (n === 1 ? 'was' : 'were');
  const where2 = [...new Set([...inUse].flatMap((id) => h.assets[id]!.reasons))].slice(0, 4).join(', ');
  return <Dialog title={`Clear ${files(go.length)} (${go.length ? gb(bytes) : '0 KB'})?`} icon="trash" onClose={onCancel} width="w3"
    footer={<><Button onClick={onCancel}>Cancel</Button><Button kind="danger-solid" icon="trash" disabled={!go.length} onClick={() => onClear(go)}>Clear {files(go.length)}</Button></>}>
    {(where || stay > 0) && <p className="small">{where && <>Only from <b>{where}</b>. </>}{stay > 0 && <>The <b>{stay}</b> you selected {stay === 1 ? 'stays' : 'stay'}.</>}</p>}
    <p className="small">The files leave the disk and the canvas. Their recipe (model, prompt, settings, seed and inputs) and a small picture stay in <b>Library › Cleared</b>, where each can be made again. This cannot be undone.</p>
    {risk.blocked.length > 0 && <Notice><span>{files(risk.blocked.length)} {risk.blocked.length === 1 ? 'stays' : 'stay'}: {risk.blocked.slice(0, 3).map((b) => `${name(b.id)} (${b.why})`).join(', ')}{risk.blocked.length > 3 ? '…' : ''}</span></Notice>}
    {risky.size > 0 && <Notice tone="warn"><div>
      <b>{files(risky.size)} {were(risky.size)} used to make files that stay.</b>
      <ul className="small riskList">{risk.warn.slice(0, 4).map((w) => <li key={w.id}>{name(w.id)} → {w.feeds.slice(0, 3).map(name).join(', ')}{w.feeds.length > 3 ? ` +${w.feeds.length - 3}` : ''}</li>)}{risk.warn.length > 4 && <li>+{risk.warn.length - 4} more</li>}</ul>
      <span className="small">The files that stay keep working. Only making them again from their recipe would need these first.</span>
      <label className="check"><input type="checkbox" checked={withRisky} onChange={(e) => setWithRisky(e.target.checked)} />Clear these too</label>
    </div></Notice>}
    {kept.size > 0 && <Notice tone="warn"><div>
      <b>You marked {files(kept.size)} as Keep.</b>
      <label className="check"><input type="checkbox" checked={withKept} onChange={(e) => setWithKept(e.target.checked)} />Clear these too</label>
    </div></Notice>}
    {own.size > 0 && <Notice tone="warn"><div>
      <b>{files(own.size)} {were(own.size)} imported or drawn by you</b> and cannot be made again.
      <label className="check"><input type="checkbox" checked={withOwn} onChange={(e) => setWithOwn(e.target.checked)} />Clear these too</label>
    </div></Notice>}
    {inUse.size > 0 && <Notice tone="warn"><div>
      <b>{files(inUse.size)} {inUse.size === 1 ? 'is' : 'are'} used elsewhere in the project</b> ({where2}) and would be missing there.
      <label className="check"><input type="checkbox" checked={withBusy} onChange={(e) => setWithBusy(e.target.checked)} />Clear these too</label>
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
