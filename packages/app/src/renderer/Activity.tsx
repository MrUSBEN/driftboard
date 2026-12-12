/* Activity: one panel for everything that runs or ran. Jobs (generations and LLM tasks, was the Queue tab),
   Messages (every message that popped up, was the bell) and Log (was the Log tab). The status bar opens it. */
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { C, api, draftFromJob, thumbUrl, type Draft, type JobView } from './shared.tsx';
import { confirmUser, tellUser } from './Ask.tsx';
import { useBatch, findCard, askedAt, cancel as cancelCards } from './batch/store.ts';
import { Icon } from './ui/Icon.tsx';
import { Button, IconButton, Progress, Seg, StatusPill, Tile, Empty, Menu, type MenuItem, InfoTip } from './ui/ui.tsx';
import { useProfileTitle } from './Shell.tsx';
import type { ExportRec, LlmTask } from '../main/api.ts';
import type { LogEntry } from '../main/logger.ts';

export interface Note { id: number; ts: number; msg: string; level: 'info' | 'warn' | 'error' }
export type ActivityTab = 'jobs' | 'messages' | 'log';
const hhmmss = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

export function ActivityPanel({ tab, setTab, notes, clearNotes, openDraft, notify, focus }: { tab: ActivityTab; setTab: (t: ActivityTab) => void; notes: Note[]; clearNotes: () => void; openDraft: (d: Draft) => void; notify: (m: string) => void; focus: (assetId: string) => void }) {
  const { jobs } = useContext(C);
  const [errors, setErrors] = useState(0);
  useEffect(() => { void api.logList().then((l) => setErrors(l.filter((r) => r.level === 'error').length)); return api.onLog((e) => { if (e.level === 'error') setErrors((n) => n + 1); }); }, []);
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  return (
    <>
      <div className="ph"><h2>Activity</h2></div>
      <div className="stages" role="tablist" aria-label="Activity">
        {([['jobs', 'Jobs', active], ['messages', 'Messages', notes.length], ['log', 'Log', errors]] as const).map(([k, l, n]) =>
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <span className="cnt">{n}</span> : null}</button>)}
      </div>
      {tab === 'jobs' ? <JobsView openDraft={openDraft} focus={focus} /> : tab === 'messages' ? <MessagesView notes={notes} clear={clearNotes} openLog={() => setTab('log')} /> : <LogView notify={notify} />}
    </>
  );
}

/* ---------- Jobs ---------- */
type Filter = 'all' | 'active' | 'done' | 'failed';
const FINISHED = ['done', 'failed', 'cancelled', 'interrupted'];
const shownStatus = (j: { status: string; error?: string | null }) => (j.status === 'failed' && /^Interrupted/.test(j.error ?? '') ? 'interrupted' : j.status);

/** One line of the list: what it is, where it stands, and on a click everything about it. */
interface Item { id: string; type: JobType; status: string; /** queued: its place in line; finished: when it ended */ at: number; title: string; sub?: string; thumb?: string; pct?: number; cancel?: () => void; detail?: ReactNode }
type JobType = 'gen' | 'llm' | 'export';
const TYPE_ICON = { gen: 'create', llm: 'llm', export: 'export' } as const;
const PAGE = 40;

function JobsView({ openDraft, focus }: { openDraft: (d: Draft) => void; focus: (assetId: string) => void }) {
  const { jobs, progress, profiles } = useContext(C);
  const title = useProfileTitle();
  const batch = useBatch();
  const [filter, setFilter] = useState<Filter>('all');
  const [type, setType] = useState<'all' | JobType>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [llmTasks, setLlmTasks] = useState<LlmTask[]>([]);
  useEffect(() => { void api.llmTasks().then(setLlmTasks); return api.onLlmTasks((t) => setLlmTasks([...t])); }, []);
  const [exports, setExports] = useState<ExportRec[]>([]); const [xf, setXf] = useState(0);
  useEffect(() => { const load = () => void api.exportsList().then(setExports).catch(() => {}); load(); const a = api.onExports(load), b = api.onExportProgress(setXf); return () => { a(); b(); }; }, []);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // cleared jobs are only hidden from this list (the lineage and results of a job always stay), remembered per project
  useEffect(() => { void api.blobGet('queue_hidden').then((v) => { try { setHidden(new Set(JSON.parse(v ?? '[]'))); } catch { /* none */ } }); }, []);
  const saveHidden = (s: Set<string>) => { setHidden(s); void api.blobSet('queue_hidden', JSON.stringify([...s])); };
  const toggleHidden = (id: string) => saveHidden(new Set(hidden.has(id) ? [...hidden].filter((x) => x !== id) : [...hidden, id]));

  const cardTitle = (id?: string) => (id ? findCard(id)?.draft.title : undefined);
  const promptOf = (params: string) => { try { return String((JSON.parse(params) as { prompt?: string }).prompt ?? ''); } catch { return ''; } };
  const items: Item[] = [
    ...jobs.filter((j) => j.kind !== 'sketch' || !FINISHED.includes(j.status)).map((j): Item => {
      const f = j.status === 'running' ? progress[j.id] ?? j.progress ?? 0 : undefined;
      return { id: j.id, type: 'gen', status: shownStatus(j), at: Date.parse((FINISHED.includes(j.status) && j.finished_at) || j.created_at), title: j.profile_id ? title(j.profile_id) : j.kind === 'edit' ? 'Media edit' : title(j.profile_id), sub: promptOf(j.params), thumb: j.outputs[0]?.assetId ?? j.inputs[0]?.assetId, pct: f,
        cancel: FINISHED.includes(j.status) ? undefined : () => void api.cancel(j.id),
        detail: <JobCard j={j} f={f ?? null} title={title(j.profile_id)} cleared={hidden.has(j.id)} onHide={() => toggleHidden(j.id)} again={(newSeed) => { const d = draftFromJob(j, profiles, newSeed); if (d) openDraft(d); }} focus={focus} /> };
    }),
    ...llmTasks.map((t): Item => {
      const card = cardTitle(t.key), live = !FINISHED.includes(t.status);
      return { id: t.id, type: 'llm', status: t.status, at: live ? t.at : t.ended ?? t.at, title: card ? `Write prompt · ${card}` : t.label,
        sub: t.error || [card && findCard(t.key!)?.run?.then ? 'then generate' : '', t.ended ? `${Math.round((t.ended - t.started) / 1000)} s` : '', t.model].filter(Boolean).join(' · '),
        cancel: live ? () => (card && findCard(t.key!)?.run ? cancelCards([t.key!]) : void api.llmCancel(t.id)) : undefined };
    }),
    // cards of the Batch whose turn to be written has not reached the LLM yet
    ...batch.file.list.flatMap((b) => b.cards).filter((c) => c.run && c.run.state !== 'failed' && !llmTasks.some((t) => t.key === c.id && !FINISHED.includes(t.status))).map((c): Item => (
      { id: 'card-' + c.id, type: 'llm', status: 'queued', at: askedAt(c.id) ?? 0, title: `Write prompt · ${c.draft.title}`, sub: c.run!.then ? 'then generate' : '', cancel: () => cancelCards([c.id]) })),
    ...exports.map((x): Item => {
      const name = x.path.split(String.fromCharCode(92)).pop()!.split('/').pop()!;
      return { id: x.id, type: 'export', status: x.status, at: x.finished ?? x.started, title: name, sub: x.note || `${x.kind === 'clips' ? 'clips' : 'film'} · ${x.clips}`, pct: x.status === 'running' ? xf : undefined,
        cancel: x.status === 'running' ? () => void api.exportCancel() : undefined,
        detail: <ExportCard x={x} f={xf} cleared={hidden.has(x.id)} onHide={() => toggleHidden(x.id)} /> };
    }),
  ];

  const inFilter = (status: string, f: Filter) => f === 'all' || (f === 'active' ? !FINISHED.includes(status) : f === 'done' ? status === 'done' : FINISHED.includes(status) && status !== 'done');
  const visible = items.filter((i) => showHidden || !hidden.has(i.id));
  const ofType = visible.filter((i) => type === 'all' || i.type === type);
  const shown = ofType.filter((i) => inFilter(i.status, filter));
  // the queue in the order it will happen (running first); what is over, newest first
  const queue = shown.filter((i) => !FINISHED.includes(i.status)).sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || a.at - b.at);
  const past = shown.filter((i) => FINISHED.includes(i.status)).sort((a, b) => b.at - a.at);
  const finished = items.filter((i) => FINISHED.includes(i.status) && !hidden.has(i.id));
  const clear = async (which: 'finished' | 'failed') => {
    const ids = finished.filter((j) => which === 'finished' || j.status !== 'done').map((j) => j.id);
    if (!ids.length) return;
    if (!(await confirmUser(`Clear ${ids.length} ${which === 'failed' ? 'failed or cancelled ' : 'finished '}job${ids.length === 1 ? '' : 's'} from the list?`, 'They are only hidden from this list. Their results stay on the canvas and in the Library, and “Show cleared” brings them back.', 'Clear'))) return;
    saveHidden(new Set([...hidden, ...ids]));
  };
  const more: MenuItem[] = [
    { label: `Clear finished (${finished.length})`, icon: 'check', disabled: !finished.length, onClick: () => void clear('finished') },
    { label: 'Clear failed and cancelled', icon: 'x', disabled: !finished.some((j) => j.status !== 'done'), onClick: () => void clear('failed') },
    { sep: true },
    { label: showHidden ? 'Hide cleared jobs' : `Show cleared (${hidden.size})`, icon: 'eye', disabled: !hidden.size, onClick: () => setShowHidden(!showHidden) },
    { label: 'Restore all cleared', icon: 'restore', disabled: !hidden.size, onClick: () => { saveHidden(new Set()); setShowHidden(false); } },
  ];
  const row = (i: Item, n?: number) => (
    <div key={i.id} className={'actItem' + (hidden.has(i.id) ? ' cleared' : '') + (i.status === 'running' ? ' run' : '')}>
      <div className="actRow">
        <button type="button" className="actMain" aria-expanded={i.detail ? open === i.id : undefined} onClick={() => setOpen(open === i.id ? null : i.id)}>
          {n !== undefined && <span className="actN mono xs faint">{n}</span>}
          <span className="actPic">{i.thumb ? <img src={thumbUrl(i.thumb)} alt="" loading="lazy" /> : <Icon name={TYPE_ICON[i.type]} size="s" />}</span>
          <span className="actText"><b>{i.title}</b>{i.sub && <span>{i.sub}</span>}</span>
          <StatusPill status={i.status} pct={i.pct} />
        </button>
        {i.cancel ? <IconButton size="sm" icon="x" label="Cancel" onClick={i.cancel} />
          : FINISHED.includes(i.status) || i.status === 'interrupted' ? <IconButton size="sm" icon={hidden.has(i.id) ? 'eye' : 'x'} label={hidden.has(i.id) ? 'Show again in this list' : 'Hide from this list'} onClick={() => toggleHidden(i.id)} /> : null}
      </div>
      {i.status === 'running' && <Progress value={i.pct} label={i.title} />}
      {open === i.id && i.detail}
    </div>
  );
  const count = (t: 'all' | JobType) => visible.filter((i) => (t === 'all' || i.type === t) && !FINISHED.includes(i.status)).length || undefined;

  return (
    <div className="pb" data-area="activity">
      <div className="row">
        <Seg label="Kind of job" size="sm" value={type} onChange={(v) => { setType(v); setLimit(PAGE); }} options={([['all', 'All'], ['gen', 'Generate'], ['llm', 'LLM'], ['export', 'Export']] as const).map(([v, l]) => ({ value: v, label: l, count: count(v) }))} />
        <span className="sp" /><IconButton size="sm" icon="more" label="More: clear finished, show cleared" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 240, y: r.bottom + 4 }); }} />
        {menu && <Menu x={menu.x} y={menu.y} items={more} onClose={() => setMenu(null)} />}
      </div>
      <div className="row"><Seg label="Show" size="sm" value={filter} onChange={(v) => { setFilter(v); setLimit(PAGE); }} options={[{ value: 'all', label: 'Any state' }, { value: 'active', label: 'Queue' }, { value: 'done', label: 'Done' }, { value: 'failed', label: 'Failed' }]} /></div>
      {!shown.length && <Empty icon="activity" title={items.length ? 'Nothing here' : 'No jobs yet'}>{items.length ? 'Try another filter.' : 'Generations, LLM work and exports show up here while they run, and stay as a history.'}</Empty>}
      {queue.length > 0 && <div className="ilabel">Queue · {queue.length}</div>}
      {queue.map((i, n) => row(i, n + 1))}
      {past.length > 0 && <div className="ilabel">Finished</div>}
      {past.slice(0, limit).map((i) => row(i))}
      {past.length > limit && <Button size="sm" kind="quiet" onClick={() => setLimit(limit + PAGE)}>Show more ({past.length - limit})</Button>}
    </div>
  );
}

/** One export: how it went, where the file is, and a way to it. */
function ExportCard({ x, f, cleared, onHide }: { x: ExportRec; f: number; cleared: boolean; onHide: () => void }) {
  const now = useNow(x.status === 'running'); const name = x.path.split(String.fromCharCode(92)).pop()!.split('/').pop()!;
  return (
    <div className={'card dcard queueCard vcard' + (cleared ? ' cleared' : '')} style={{ margin: 0 }}>
      <div className="row"><StatusPill status={x.status} pct={x.status === 'running' ? f : undefined} /><b className="small" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={x.path}>{name}</b>
        <span className="mono xs faint">{x.kind === 'clips' ? 'clips' : 'film'} · {x.clips} · {fmtDuration((x.finished ?? now) - x.started)}</span>
        {x.status === 'running' ? <Button size="sm" onClick={() => void api.exportCancel()}>Cancel</Button> : <IconButton size="sm" icon={cleared ? 'eye' : 'x'} label={cleared ? 'Show again in this list' : 'Hide from this list'} onClick={onHide} />}</div>
      {x.status === 'running' && <Progress value={f} label="Export" style={{ marginTop: 8 }} />}
      {x.status === 'running' && x.note && <div className="xs faint" style={{ marginTop: 4 }}>{x.note}</div>}
      {x.status === 'done' && <div className="row" style={{ marginTop: 6 }}><Button size="sm" icon="ext" disabled={x.missing} title={x.missing ? 'The file was moved or deleted' : x.path} onClick={() => void api.reveal(x.path)}>{x.missing ? 'File is gone' : 'Show in Explorer'}</Button><span className="sp" /><span className="xs faint">{new Date(x.started).toLocaleString()}</span></div>}
      {x.error && <div className="notice bad" style={{ marginTop: 8 }}><Icon name="warn" /><div className="nb xs">{x.error}</div></div>}
    </div>
  );
}

/** 74 -> "1:14", 3700 -> "1:01:40"; under a minute "42 s". */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
/** Time stat of a job: how long it waited in the queue and how long it ran (live while running). */
function jobTimes(j: JobView, now: number): { waited?: string; ran?: string; running: boolean } {
  const t = (v: string | null) => (v ? Date.parse(v) : NaN);
  const created = t(j.created_at), started = t(j.started_at), ended = t(j.finished_at);
  const waited = Number.isFinite(started) && Number.isFinite(created) && started - created >= 2000 ? fmtDuration(started - created) : undefined;
  if (j.status === 'running' && Number.isFinite(started)) return { waited, ran: fmtDuration(now - started), running: true };
  if (Number.isFinite(started) && Number.isFinite(ended)) return { waited, ran: fmtDuration(ended - started), running: false };
  return { running: false };
}
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, [on]);
  return now;
}

function JobCard({ j, f, title, cleared, onHide, again, focus }: { j: JobView; f: number | null; title: string; cleared: boolean; onHide: () => void; again: (newSeed: boolean) => void; focus: (assetId: string) => void }) {
  const { board } = useContext(C);
  const now = useNow(j.status === 'running');
  const tm = jobTimes(j, now);
  const p = useMemo(() => { try { return JSON.parse(j.params) as Record<string, unknown>; } catch { return {}; } }, [j.params]);
  const st = shownStatus(j);
  const thumb = j.outputs[0]?.assetId ?? j.inputs[0]?.assetId;
  const prompt = String(p.prompt ?? '');
  const size = p.custom_width ? `${p.custom_width}×${p.custom_height}` : p.width ? `${p.width}×${p.height}` : '';
  return (
    <div className={'card dcard queueCard vcard jobCard' + (cleared ? ' cleared' : '')} style={{ margin: 0 }}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
        {thumb ? <Tile src={thumbUrl(thumb)} style={{ width: 88 }} /> : <div className="tile" style={{ width: 88, display: 'grid', placeItems: 'center', color: 'var(--on-media)' }}><Icon name="image" /></div>}
        <div className="col" style={{ gap: 5, minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div className="row"><StatusPill status={st} pct={f ?? undefined} /><span className="sp" /><span className="mono xs faint">{size}</span></div>
          <b className="small" title={j.profile_id ?? undefined}>{title}</b>
          {tm.ran && <span className="mono xs faint" title={tm.waited ? `Waited ${tm.waited} in the queue before it started` : undefined}>{tm.running ? 'Running ' : j.status === 'done' ? 'Took ' : 'Ran '}{tm.ran}{tm.waited ? ` · waited ${tm.waited}` : ''}</span>}
          {f !== null && <Progress value={f} label="Progress" />}
          {j.error && <div className="notice bad" style={{ padding: '6px 8px' }}><Icon name="warn" size="s" /><div className="nb xs" style={{ userSelect: 'text' }}>{j.error}</div></div>}
          {prompt && <details><summary className="xs dim" style={{ cursor: 'pointer' }}>Prompt</summary><div className="prompt full" style={{ marginTop: 4, fontSize: 11.5, color: 'var(--text)', userSelect: 'text' }}>{prompt}</div></details>}
          <div className="row" style={{ gap: 2, flexWrap: 'wrap' }}>
            {(j.status === 'queued' || j.status === 'running') && <Button size="sm" onClick={() => void api.cancel(j.id)}>Cancel</Button>}
            {j.status === 'done' && j.outputs.length > 0 && <Button size="sm" kind="quiet" icon="views" title="Jump to the results on the canvas (results that are not on it are put there first; they stay in the Library either way)" onClick={() => {
              const on = new Set(board.items.filter((i) => i.kind === 'asset' && i.ref).map((i) => i.ref!));
              const ids = j.outputs.map((o) => o.assetId); const missing = ids.filter((id) => !on.has(id));
              void (missing.length ? api.boardAddAssets(missing, 0, 0) : Promise.resolve()).then(() => focus(ids[0]!));
            }}>Show on canvas</Button>}
            {FINISHED.includes(j.status) && j.profile_id && <>
              <Button size="sm" kind="quiet" icon="regen" onClick={() => again(false)}>Run again…</Button>
              <Button size="sm" kind="quiet" icon="dice" onClick={() => again(true)}>New seed…</Button>
              <Button size="sm" kind="quiet" title="Make 4 more with new seeds" onClick={async () => { const r = await api.variations(j.id, 4); if (!r.ok) void tellUser('Could not make more', `${r.error}\n\nCheck that ComfyUI is connected (top bar), then try again.`); }}>×4</Button>
            </>}
            <span className="sp" />
            {FINISHED.includes(j.status) && <IconButton size="sm" icon={cleared ? 'eye' : 'x'} label={cleared ? 'Show again in this list' : 'Hide from this list (results stay)'} onClick={onHide} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Messages ---------- */
function MessagesView({ notes, clear, openLog }: { notes: Note[]; clear: () => void; openLog: () => void }) {
  return (
    <div className="pb" data-area="activity">
      <div className="row"><span className="small dim">Every message that popped up, newest first.</span><span className="sp" /><Button size="sm" kind="quiet" onClick={openLog}>Open log</Button><Button size="sm" kind="quiet" disabled={!notes.length} onClick={clear}>Clear</Button></div>
      {!notes.length && <Empty icon="bell" title="No messages yet">Messages that pop up at the bottom right are kept here.</Empty>}
      {[...notes].reverse().map((n) => (
        <div key={n.id} className="dcard row" style={{ alignItems: 'flex-start', padding: '9px 11px' }}>
          <Icon name={n.level === 'info' ? 'info' : 'warn'} size="s" style={{ color: n.level === 'error' ? 'var(--bad)' : n.level === 'warn' ? 'var(--warn)' : 'var(--dim)', marginTop: 2 }} />
          <span className="small" style={{ flex: 1, userSelect: 'text', color: n.level === 'error' ? 'var(--bad)' : n.level === 'warn' ? 'var(--warn)' : 'var(--text)' }}>{n.msg}</span>
          <span className="mono xs faint">{hhmmss(n.ts)}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------- Log ---------- */
function LogView({ notify }: { notify: (m: string) => void }) {
  const [rows, setRows] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<'all' | 'warn' | 'error'>('all');
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [follow, setFollow] = useState(true);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void api.logList().then((l) => { if (live) setRows(l); });
    const off = api.onLog((e) => setRows((cur) => [...cur.slice(-2999), e]));
    return () => { live = false; off(); };
  }, []);
  useEffect(() => { if (follow) end.current?.scrollIntoView({ block: 'end' }); }, [rows, follow, level, source, q]);
  const sources = useMemo(() => [...new Set(rows.map((r) => r.source))].sort(), [rows]);
  const shown = rows.filter((r) => (level === 'all' || (level === 'error' ? r.level === 'error' : r.level !== 'info')) && (!source || r.source === source) && (!q.trim() || (r.msg + ' ' + r.source).toLowerCase().includes(q.toLowerCase())));
  const text = () => shown.map((r) => `${new Date(r.ts).toISOString()} ${r.level.toUpperCase()} [${r.source}] ${r.msg}`).join('\n');
  const errors = rows.filter((r) => r.level === 'error').length;
  return (
    <div className="pb logTab" data-area="activity">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <InfoTip>Every action and error, with times. Also saved to a file you can send with a bug report.</InfoTip>
        <Seg label="Level" value={level} onChange={setLevel} options={[{ value: 'all', label: 'All' }, { value: 'warn', label: 'Warnings+' }, { value: 'error', label: 'Errors', count: errors || undefined }]} />
        <select className="selc" style={{ width: 130 }} aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}><option value="">all sources</option>{sources.map((s) => <option key={s}>{s}</option>)}</select>
        <span className="sp" />
        <label className="check"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />Follow</label>
      </div>
      <div className="row">
        <input className="inp" placeholder="Filter lines" aria-label="Filter the log" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button size="sm" icon="copy" onClick={() => { void navigator.clipboard.writeText(text()); notify(`Copied ${shown.length} lines`); }}>Copy</Button>
        <Button size="sm" onClick={() => void api.logReveal()}>Show file</Button>
        <Button size="sm" kind="quiet" onClick={async () => { if (await confirmUser('Clear the log?', 'The lines shown here and the log file are emptied. New lines keep coming.', 'Clear the log', true)) { await api.logClear(); setRows([]); } }}>Clear</Button>
      </div>
      <div className="logRows">
        {!shown.length && <Empty icon="list" title="Nothing logged yet" />}
        {shown.map((r) => (
          <div key={r.id} className={'logRow ' + r.level}>
            <span className="t">{hhmmss(r.ts)}</span><span className={'lv ' + r.level}>{r.level}</span><span className="s">{r.source}</span><span className="m">{r.msg}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
    </div>
  );
}
