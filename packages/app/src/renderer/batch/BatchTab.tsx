/* Batch: many Create forms at once. A card grid to see everything at a glance; one card opens its real Create form
   beside the grid, several open the shared settings; the bar at the bottom runs the selection. */
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { selectClips, getState } from '@driftboard/editor';
import './batch.css';
import { C, api, thumbUrl, proxyUrl, assetUrl, videoModelFor, getVolume, setVolume, type Asset, type Draft } from '../shared.tsx';
import { assetName } from '../Canvas.tsx';
import { GenerateTab } from '../Generate.tsx';
import { AddSource } from '../AddSource.tsx';
import { askText, confirmUser } from '../Ask.tsx';
import { useStore, joinForTimeline, addToTimeline } from '../editorBridge.tsx';
import { plainMentions } from '../MentionBox.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Button, IconButton, Menu, Seg, Empty, Dialog, Progress, InfoTip, type MenuItem } from '../ui/ui.tsx';
import { isEnhanced } from '../formModel.ts';
import { cardInput, cardKind, moveTo, newId, type Card } from './model.ts';
import { assetCard, textCard, pictureModel } from './make.ts';
import { jobsByCard, resultsOf, pickOf, statusOf, type Status } from './results.ts';
import { useBatch, current, select, addCards, removeCards, reorder, newBatch, openBatch, renameBatch, deleteBatch, setDraft, patchCard, enhance, generate, cancel, blocker } from './store.ts';
import { BulkPanel } from './BulkPanel.tsx';
import { UpscaleCards } from './UpscaleCards.tsx';

type Size = 'S' | 'M' | 'L';
type GenMode = 'generate' | 'both';
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const kept = <T extends string>(k: string, all: readonly T[], or: T): T => { try { const v = localStorage.getItem(k) as T; return all.includes(v) ? v : or; } catch { return or; } };

export function BatchTab({ selectedAssets, notify, focus, full, setFull }: { selectedAssets: string[]; notify: (m: string) => void; focus: (assetId: string) => void; full: boolean; setFull: (on: boolean) => void }) {
  const { assets, story, jobs, progress, profiles } = useContext(C);
  const editor = useStore();
  const { file, sel, note, loaded } = useBatch();
  const batch = current(file);
  const cards = batch.cards;
  const [only, setOnly] = useState(false);
  const [q, setQ] = useState('');
  const [size, setSizeS] = useState<Size>(() => kept('driftboard.batchSize', ['S', 'M', 'L'] as const, 'M'));
  const [mode, setModeS] = useState<GenMode>(() => kept('driftboard.batchGen', ['generate', 'both'] as const, 'generate'));
  const setMode = (m: GenMode) => { setModeS(m); keep('driftboard.batchGen', m); };
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [upscale, setUpscale] = useState(false);
  const [picking, setPicking] = useState<PickRow[] | null>(null);
  const [lines, setLines] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const kindOf = (id: string) => assets.get(id)?.kind;
  const nameOf = (id: string) => { const a = assets.get(id); return a ? assetName(a, story.meta) : 'input'; };
  const byCard = useMemo(() => jobsByCard(jobs), [jobs]);
  const view = new Map(cards.map((c) => {
    const j = byCard.get(c.id), results = resultsOf(c, j, assets, story.meta);
    return [c.id, { results, pick: pickOf(c, results), status: statusOf(c, j, progress, results.length, isEnhanced(c.draft), blocker(c, profiles)), kind: cardKind(c, kindOf) }];
  }));

  const chosen = cards.filter((c) => sel.has(c.id));
  const ids = chosen.map((c) => c.id);
  const text = (c: Card) => plainMentions(String(c.draft.values.prompt ?? ''), (id) => (assets.get(id) ? nameOf(id) : ''));
  const needle = q.trim().toLowerCase();
  const shown = cards.filter((c) => (!only || sel.has(c.id)) && (!needle || `${c.draft.title} ${text(c)}`.toLowerCase().includes(needle)));

  /* ---- selecting ---- */
  const toggle = (id: string) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); anchor.current = id; select(n); };
  const click = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchor.current) {
      const a = shown.findIndex((c) => c.id === anchor.current), b = shown.findIndex((c) => c.id === id);
      if (a >= 0 && b >= 0) return select([...(e.ctrlKey || e.metaKey ? sel : []), ...shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((c) => c.id)]);
    }
    if (e.ctrlKey || e.metaKey) return toggle(id);
    anchor.current = id; select([id]);
  };
  const by = (f: (c: Card) => boolean) => () => select(cards.filter(f).map((c) => c.id));
  const count = (f: (c: Card) => boolean) => String(cards.filter(f).length);
  const info = (c: Card) => view.get(c.id)!;
  const selectMenu = (): MenuItem[] => [
    { label: 'All', hint: 'Ctrl+A', onClick: by(() => true) }, { label: 'None', hint: 'Esc', onClick: by(() => false) }, { label: 'Invert', onClick: by((c) => !sel.has(c.id)) },
    { sep: true },
    { label: 'Pictures', hint: count((c) => info(c).kind === 'image'), onClick: by((c) => info(c).kind === 'image') },
    { label: 'Clips', hint: count((c) => info(c).kind === 'video'), onClick: by((c) => info(c).kind === 'video') },
    { label: 'Text cards', hint: count((c) => info(c).kind === 'text'), onClick: by((c) => info(c).kind === 'text') },
    { sep: true },
    { label: 'Without results', hint: count((c) => !info(c).results.length), onClick: by((c) => !info(c).results.length) },
    { label: 'Prompt not written', hint: count((c) => !isEnhanced(c.draft)), onClick: by((c) => !isEnhanced(c.draft)) },
    { label: 'Failed', hint: count((c) => info(c).status.tone === 'bad'), onClick: by((c) => info(c).status.tone === 'bad') },
  ];
  const at = (e: React.MouseEvent) => { const r = e.currentTarget.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4 }; };

  /* ---- adding ---- */
  const addAssets = (list: { id: string; kind: string; name: string }[]) => {
    if (list.length && !addCards(list.map((a) => assetCard(a.id, a.kind, a.name, profiles)))) notify('No model to make cards for: turn one on in Settings › ComfyUI.');
  };
  const addIds = (list: string[]) => addAssets(list.map((id, i) => ({ id, kind: kindOf(id) ?? 'image', name: assets.has(id) ? nameOf(id) : `Card ${cards.length + i + 1}` })));
  const drop = async (e: React.DragEvent) => {
    e.preventDefault();
    const own = e.dataTransfer.getData('application/x-driftboard-asset');
    if (own) return addIds([own]);
    const files = [...e.dataTransfer.files]; if (!files.length) return;
    const got = await api.boardImportPaths(files.map((f) => api.pathFor(f)), 0, 0);
    if (!got.length) return notify('No pictures, clips or sounds in what was dropped.');
    const all = new Map((await api.assets()).map((a: Asset) => [a.id, a]));
    addAssets(got.map((id, i) => ({ id, kind: all.get(id)?.kind ?? 'image', name: all.get(id)?.original_name?.replace(/\.\w+$/, '') ?? `Card ${cards.length + i + 1}` })));
  };
  /** Dropped between cards: the closest one is meant; past the last card means the end. */
  const nearest = (e: React.DragEvent) => {
    const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card]')].map((el) => ({ id: el.dataset.card!, r: el.getBoundingClientRect() }));
    const last = tiles[tiles.length - 1];
    if (!last || e.clientY > last.r.bottom || (e.clientY >= last.r.top && e.clientX > last.r.right)) return null;
    const far = (r: DOMRect) => Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
    return tiles.reduce((a, b) => (far(b.r) < far(a.r) ? b : a)).id;
  };
  /* one card from nothing, ready to write in */
  const addEmpty = (kind: 'image' | 'video') => {
    const p = kind === 'video' ? videoModelFor(profiles, { image: 0, video: 0, audio: 0 }) : pictureModel(profiles);
    if (!p) return notify(`No ${kind === 'video' ? 'video' : 'picture'} model: turn one on in Settings › ComfyUI.`);
    addCards([{ id: newId(), draft: { profileId: p.id, values: { prompt: '' }, inputs: {}, title: `Card ${cards.length + 1}` } }]);
  };
  const copyChosen = () => addCards(chosen.map((c) => ({ id: newId(), draft: { ...structuredClone(c.draft), title: `${c.draft.title} copy` } })));
  const addMenu: MenuItem[] = [
    { header: 'New card' },
    { label: 'Picture from words', icon: 'image', onClick: () => addEmpty('image') },
    { label: 'Clip from words', icon: 'film', onClick: () => addEmpty('video') },
    { label: 'Many from a list…', icon: 'note', sub: 'One card per line', onClick: () => setLines('') },
    ...(chosen.length ? [{ label: `Copy of ${chosen.length} selected`, icon: 'copy' as const, onClick: copyChosen }] : []),
    { sep: true },
  ];
  const addText = () => {
    const list = (lines ?? '').split('\n').map((t) => t.trim()).filter(Boolean);
    addCards(list.map((t, i) => textCard(t, profiles, cards.length + i + 1))); setLines(null);
  };

  /* ---- running ---- */
  const run = () => { if (mode === 'both') enhance(ids, 'generate'); else void generate(ids); };
  const picksOfChosen = () => chosen.map((c) => info(c).pick).filter((x): x is string => !!x);
  /** What each chosen card can put on the timeline: its results, and for a sound card the sound itself. */
  const offers = () => chosen.map((c) => { const i = info(c), input = cardInput(c); const list = i.results.length ? i.results : i.kind === 'audio' && input ? [input] : []; return { card: c, list, pick: i.pick ?? list[list.length - 1] }; }).filter((o) => o.list.length);
  const putOn = async (ids: string[]) => {
    if (!editor || !ids.length) return;
    await joinForTimeline(editor, ids);
    const there = new Set(selectClips(getState(editor)).filter((c) => c.type !== 'audio').map((c) => c.assetId));
    const go = ids.filter((id) => !there.has(id));
    const r = await addToTimeline(editor, go);
    notify(`Timeline: ${r.added} added${ids.length > go.length ? `, ${ids.length - go.length} already there` : ''}`);
  };
  const toTimeline = () => {
    const list = offers(); if (!list.length) return notify('The selected cards have no results yet.');
    // several to choose from: show them, so it is clear what goes in
    if (list.some((o) => o.list.length > 1)) return setPicking(list.map((o) => ({ id: o.card.id, title: o.card.draft.title, list: o.list, on: [o.pick!] })));
    void putOn(list.map((o) => o.pick!));
  };
  const useAsInput = () => { const picks = picksOfChosen(); if (!picks.length) return notify('The selected cards have no results yet.'); addIds(picks); };
  const busy = chosen.some((c) => info(c).status.busy);

  const remove = async (list: string[]) => {
    const n = `${list.length} card${list.length === 1 ? '' : 's'}`;
    if (await confirmUser(`Remove ${n} from the batch?`, 'Pictures, clips and results stay in the Library. Ctrl+Z over the Batch brings the cards back.', 'Remove', true)) removeCards(list);
  };

  /* ---- keys ---- */
  const onKey = (e: React.KeyboardEvent) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); select(shown.map((c) => c.id)); }
    else if (e.key === 'Escape' && sel.size) { e.stopPropagation(); select([]); }
    else if (e.key === 'Delete' && ids.length && (e.target as HTMLElement).closest('.batchGrid')) { e.stopPropagation(); void remove(ids); }
  };
  useEffect(() => { if (only && !sel.size) setOnly(false); }, [only, sel.size]);

  const one = chosen.length === 1 ? chosen[0]! : undefined;
  return (
    <div className="batch" onKeyDown={onKey}>
      <div className="batchHead">
        <h2>Batch</h2>
        <select className="selc batchPick" aria-label="Batch" value={batch.id} onChange={(e) => openBatch(e.target.value)}>{file.list.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.cards.length}</option>)}</select>
        <IconButton size="sm" icon="more" label="This batch: new, rename, delete" onClick={(e) => setMenu({ ...at(e), items: [
          { label: 'New batch…', icon: 'plus', onClick: () => void askText('New batch', 'Name', { value: `Batch ${file.list.length + 1}`, ok: 'Create' }).then((n) => { if (n) newBatch(n); }) },
          { label: 'Rename…', icon: 'pencil', onClick: () => void askText('Rename batch', 'Name', { value: batch.name, ok: 'Rename' }).then((n) => { if (n) renameBatch(n); }) },
          { label: 'Delete batch…', icon: 'trash', danger: true, sub: 'Its cards; the files stay', onClick: () => void confirmUser(`Delete “${batch.name}”?`, `Its ${cards.length} card${cards.length === 1 ? '' : 's'} go. Pictures, clips and results stay in the Library.`, 'Delete batch', true).then((ok) => { if (ok) deleteBatch(); }) },
        ] })} />
        <AddSource extra={addMenu} kinds={['image', 'video', 'audio']} selected={selectedAssets} className="btn sm" what="Add cards to the batch." title="Add cards" onPick={addIds}><Icon name="plus" size="s" />Add</AddSource>
        <Button size="sm" kind="quiet" title="Select by kind or state" onClick={(e) => setMenu({ ...at(e), items: selectMenu() })}>Select ▾</Button>
        <Seg label="Show" size="sm" value={only ? 'sel' : 'all'} onChange={(v) => setOnly(v === 'sel')} options={[{ value: 'all', label: 'All', count: cards.length }, { value: 'sel', label: 'Selected', count: chosen.length }]} />
        <span className="sp" />
        <Seg label="Card size" size="sm" value={size} onChange={(v) => { setSizeS(v); keep('driftboard.batchSize', v); }} options={[{ value: 'S', label: 'S' }, { value: 'M', label: 'M' }, { value: 'L', label: 'L' }]} />
        <input className="inp batchSearch" placeholder="Search" aria-label="Search names and prompts" value={q} onChange={(e) => setQ(e.target.value)} />
        <InfoTip>Click a card to open its form. Ctrl+click or the round mark adds to the selection, Shift+click takes a run, Ctrl+A all. Drag cards to set their order (used by To timeline). Drop files or Library items here to add them.</InfoTip>
        <IconButton size="sm" className="batchFullBtn" icon="fullscreen" on={full} label={full ? 'Back to the side panel' : 'Use the whole window'} onClick={() => setFull(!full)} />
      </div>

      <div className="batchMain">
        <div className={'batchGrid s' + size} role="listbox" aria-multiselectable="true" aria-label="Cards" tabIndex={-1}
          onClick={(e) => { if (e.target === e.currentTarget) select([]); }}
          onDragOver={(e) => { const t = e.dataTransfer.types; if (t.includes('Files') || t.includes('application/x-driftboard-asset') || t.includes('application/x-driftboard-card')) e.preventDefault(); }}
          onDrop={(e) => { const moving = e.dataTransfer.getData('application/x-driftboard-card'); if (moving) { e.preventDefault(); reorder(moveTo(cards, new Set(moving.split(',')), nearest(e))); } else void drop(e); }}>
          {shown.map((c) => <CardTile key={c.id} card={c} info={info(c)} on={sel.has(c.id)} input={cardInput(c)} text={text(c)} model={profiles.find((p) => p.id === c.draft.profileId)?.title ?? 'Model is off'}
            onClick={click} onToggle={toggle} dragIds={() => (sel.has(c.id) ? ids : [c.id])} onDropCards={(moving) => reorder(moveTo(cards, new Set(moving), c.id))} />)}
          {!shown.length && loaded && <div className="batchEmpty">{cards.length ? <Empty icon="search" title="Nothing matches" /> : <Empty icon="import" title="No cards yet">Drop pictures or clips here, or use Add.</Empty>}</div>}
        </div>

        <aside className="batchSide" aria-label="Selected cards">
          {!chosen.length && <div className="batchNone"><Icon name="layout" size="l" /><span>Nothing selected</span></div>}
          {one && <>
            <CardResults card={one} results={info(one).results} pick={info(one).pick} status={info(one).status} focus={focus} />
            <GenerateTab key={one.id} batchId={one.id} selectedAssets={selectedAssets} draft={one.draft} stack={[]} setStack={() => {}}
              setDraft={(next) => setDraft(one.id, (d: Draft) => (typeof next === 'function' ? next(d) : next) ?? d)} />
          </>}
          {chosen.length > 1 && <BulkPanel cards={chosen} />}
        </aside>
      </div>

      <div className="batchBar">
        <b>{chosen.length} selected</b>
        <Button size="sm" icon="regen" disabled={!ids.length} title="Write the prompts with the LLM, one after the other" onClick={() => enhance(ids)}>Enhance</Button>
        <span className="batchSplit">
          <Button size="sm" kind="primary" icon="create" disabled={!ids.length} title={mode === 'both' ? 'Write every prompt first, then queue them all' : 'Queue the cards with their prompts as they are'} onClick={run}>{mode === 'both' ? 'Enhance + Generate' : 'Generate'}</Button>
          <Button size="sm" kind="primary" disabled={!ids.length} aria-label="Choose how Generate works" title="Choose how Generate works" onClick={(e) => setMenu({ ...at(e), items: [
            { label: 'Generate', sub: 'Prompts as they are', recommended: mode === 'generate', onClick: () => setMode('generate') },
            { label: 'Enhance + Generate', sub: 'Write each prompt, then queue', recommended: mode === 'both', onClick: () => setMode('both') },
          ] })}>▾</Button>
        </span>
        <Button size="sm" icon="upscale" disabled={!ids.length} onClick={() => setUpscale(true)}>Upscale…</Button>
        <Button size="sm" kind="quiet" icon="film" disabled={!ids.length} title="Put results on the timeline in card order; you choose when a card has several" onClick={toTimeline}>To timeline</Button>
        <Button size="sm" kind="quiet" icon="plus" disabled={!ids.length} title="A new card from each card's chosen result (a picture becomes a clip card)" onClick={useAsInput}>Use as input</Button>
        {busy && <Button size="sm" kind="quiet" icon="x" title="Stop writing and take the queued jobs of these cards out of the queue" onClick={() => cancel(ids)}>Cancel</Button>}
        <IconButton size="sm" icon="trash" disabled={!ids.length} label="Remove from the batch (the files stay)" onClick={() => void remove(ids)} />
        <span className="sp" />
        {note && <span className="batchNote" role="status">{note}</span>}
        <Button size="sm" kind="quiet" onClick={() => window.dispatchEvent(new CustomEvent('driftboard-open-activity', { detail: 'jobs' }))}>Activity</Button>
      </div>

      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {picking && <TimelinePick rows={picking} setRows={setPicking} onClose={() => setPicking(null)} onAdd={() => {
        for (const r of picking) if (r.on.length === 1) patchCard(r.id, (c) => ({ ...c, pick: r.on[0]! }));
        // in card order, and a card's own in the order they were made
        void putOn(picking.flatMap((r) => r.list.filter((id) => r.on.includes(id)))); setPicking(null);
      }} />}
      {upscale && <UpscaleCards cards={chosen} results={(c) => info(c).pick} input={cardInput} notify={notify} onClose={() => setUpscale(false)} />}
      {lines !== null && <Dialog title="Text cards" width="w2" onClose={() => setLines(null)} footer={<><Button kind="quiet" onClick={() => setLines(null)}>Cancel</Button><Button kind="primary" disabled={!lines.trim()} onClick={addText}>Add cards</Button></>}>
        <textarea className="ta" rows={10} autoFocus aria-label="One card per line" placeholder="One card per line" value={lines} onChange={(e) => setLines(e.target.value)} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }} />
      </Dialog>}
    </div>
  );
}

interface PickRow { id: string; title: string; list: string[]; on: string[] }
/** Which of each card's results go on the timeline. */
function TimelinePick({ rows, setRows, onClose, onAdd }: { rows: PickRow[]; setRows: (r: PickRow[]) => void; onClose: () => void; onAdd: () => void }) {
  const n = rows.reduce((m, r) => m + r.on.length, 0);
  const flip = (row: string, id: string) => setRows(rows.map((r) => (r.id !== row ? r : { ...r, on: r.on.includes(id) ? r.on.filter((x) => x !== id) : [...r.on, id] })));
  return (
    <Dialog title="Add to the timeline" width="w2" onClose={onClose} footer={<><Button kind="quiet" onClick={onClose}>Cancel</Button><Button kind="primary" icon="film" disabled={!n} onClick={onAdd}>Add {n}</Button></>}>
      {rows.map((r) => <div key={r.id} className="tlPick">
        <span className="small" title={r.title}>{r.title}</span>
        <div>{r.list.map((id) => <button key={id} type="button" className={r.on.includes(id) ? 'on' : ''} aria-pressed={r.on.includes(id)} data-peek={id} title="Click to take or leave · hold Alt to see it large" onClick={() => flip(r.id, id)}><img src={thumbUrl(id)} alt="" />{r.on.includes(id) && <i><Icon name="check" size={10} /></i>}</button>)}</div>
      </div>)}
    </Dialog>
  );
}

interface Info { results: string[]; pick?: string; status: Status; kind: string }
function CardTile({ card, info, on, input, text, model, onClick, onToggle, dragIds, onDropCards }: { card: Card; info: Info; on: boolean; input?: string; text: string; model: string; onClick: (e: React.MouseEvent, id: string) => void; onToggle: (id: string) => void; dragIds: () => string[]; onDropCards: (ids: string[]) => void }) {
  const face = info.kind === 'audio' || info.kind === 'text' ? undefined : input;
  const takes = card.draft.takes ?? 1;
  return (
    <div className={'batchCard' + (on ? ' on' : '')} role="option" aria-selected={on} tabIndex={0} draggable data-card={card.id}
      onClick={(e) => onClick(e, card.id)} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onToggle(card.id); } }}
      onDragStart={(e) => { e.dataTransfer.setData('application/x-driftboard-card', dragIds().join(',')); e.dataTransfer.effectAllowed = 'move'; }}
      onDrop={(e) => { const m = e.dataTransfer.getData('application/x-driftboard-card'); if (m) { e.preventDefault(); e.stopPropagation(); onDropCards(m.split(',')); } }}>
      <div className="face" data-peek={face}>
        {face ? <img src={thumbUrl(face)} alt="" loading="lazy" draggable={false} /> : info.kind === 'audio' ? <Icon name="sound" size="l" /> : <span className="words">{text || 'Empty card'}</span>}
        {info.kind !== 'text' && <span className="kind">{info.kind === 'image' ? 'Picture' : info.kind === 'video' ? 'Clip' : 'Sound'}</span>}
        <button type="button" className="mark" aria-label={on ? 'Take out of the selection' : 'Add to the selection'} aria-pressed={on} onClick={(e) => { e.stopPropagation(); onToggle(card.id); }}>{on && <Icon name="check" size={12} />}</button>
        {info.results.length > 0 && <span className="made">{[...new Set([...info.results.slice(-3), info.pick!])].slice(-3).map((r) => <img key={r} className={info.results.length > 1 && r === info.pick ? 'on' : ''} src={thumbUrl(r)} alt="" data-peek={r} draggable={false} />)}</span>}
        {info.status.pct !== undefined && <span className="bar"><i style={{ width: `${Math.round(info.status.pct * 100)}%` }} /></span>}
      </div>
      <b className="nm" title={card.draft.title}>{card.draft.title}</b>
      <span className="ln">{info.kind === 'text' ? model : text || <span className="faint">No prompt</span>}</span>
      <span className="ft"><span className={'st ' + info.status.tone} title={info.status.title ?? info.status.word}>{info.status.word}</span><span className="xs faint md" title={model}>{info.kind === 'text' ? '' : model}{takes > 1 ? ` ×${takes}` : ''}</span></span>
    </div>
  );
}

/** The player's own slider and mute button set the app's one preview volume. */
const keepVolume = (e: React.SyntheticEvent<HTMLMediaElement>) => { const v = e.currentTarget.muted ? 0 : e.currentTarget.volume; if (Math.abs(v - getVolume()) > 0.001) setVolume(v); };

/** One card's results: play them here, choose the one that counts, find it on the canvas. */
function CardResults({ card, results, pick, status, focus }: { card: Card; results: string[]; pick?: string; status: Status; focus: (id: string) => void }) {
  const { assets } = useContext(C);
  if (!results.length && !status.busy && status.tone !== 'bad') return null;
  const a = pick ? assets.get(pick) : undefined;
  return (
    <div className="batchResults">
      {status.tone === 'bad' && <span className="err">{status.title ?? status.word}</span>}
      {status.busy && <Progress value={status.pct} label={status.word} />}
      {a && (a.kind === 'video' ? <video key={a.id} src={proxyUrl(a.id)} poster={thumbUrl(a.id)} controls loop onLoadedMetadata={(e) => { e.currentTarget.volume = getVolume(); }} onVolumeChange={keepVolume} onError={(e) => { const v = e.currentTarget; if (v.src !== assetUrl(a.id)) v.src = assetUrl(a.id); }} /> : a.kind === 'audio' ? <audio key={a.id} src={assetUrl(a.id)} controls onLoadedMetadata={(e) => { e.currentTarget.volume = getVolume(); }} onVolumeChange={keepVolume} /> : <img src={assetUrl(a.id)} alt="" data-peek={a.id} />)}
      {results.length > 0 && <div className="row strip">
        {results.map((r) => <button key={r} type="button" className={'res' + (r === pick ? ' on' : '')} data-peek={r} title="Use this one for To timeline, Use as input and Upscale" aria-pressed={r === pick} onClick={() => patchCard(card.id, (c) => ({ ...c, pick: r }))}><img src={thumbUrl(r)} alt="" /></button>)}
        <span className="sp" />
        {pick && <IconButton size="sm" icon="arrange" label="Show on the canvas" onClick={() => { window.dispatchEvent(new CustomEvent('driftboard-show-canvas', { detail: pick })); focus(pick); }} />}
      </div>}
    </div>
  );
}
