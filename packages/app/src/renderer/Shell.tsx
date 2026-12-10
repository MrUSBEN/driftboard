/* The app shell of the Sand Atelier design: top bar, floating rail, status bar, connection pills, the one Undo/Redo.
   Panels themselves live in their own files; App.tsx puts it all together. */
import { openHistory } from './History.tsx';
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { C, api } from './shared.tsx';
import { Icon, type IconName } from './ui/Icon.tsx';
import { Button, IconButton, Menu, Popover, Progress, Spinner, ThemeSwitch, Field, Chip, type MenuItem } from './ui/ui.tsx';
import { Wordmark } from './ui/Wordmark.tsx';
import { FilmChip } from './DefaultsPane.tsx';
import { undoInLast, undoInfo, useUndoTarget } from './undoRouter.ts';
import { bindOf } from './keys.ts';
import { openPalette } from './CommandPalette.tsx';
import { askUser } from './Ask.tsx';
import type { DirectorProgress, LlmProgress, LlmStatus, ProjectView } from '../main/api.ts';
import type { LogEntry } from '../main/logger.ts';

export type PanelId = 'create' | 'story' | 'sketch' | 'auto' | 'assistant' | 'library' | 'activity';
export type SettingsPane = 'comfy' | 'llm' | 'defaults' | 'guides' | 'keys' | 'look';
export type ComfyState = { ok: boolean; version?: string; error?: string; url: string } | null;

/** A profile's title for the UI (ids stay in the Inspector and Settings). */
export function useProfileTitle() {
  const { allProfiles } = useContext(C);
  return useCallback((id: string | null | undefined) => (id ? allProfiles.find((p) => p.id === id)?.title ?? id : 'Job'), [allProfiles]);
}

/* ---------- top bar ---------- */
export function TopBar({ project, comfy, refreshComfy, openProjects, openSettings, notify }: { project: ProjectView | null; comfy: ComfyState; refreshComfy: () => void; openProjects: () => void; openSettings: (p?: SettingsPane) => void; notify: (m: string) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const about = () => void askUser({ title: 'About Driftboard', message: 'A local-first desktop app for making short AI films. ComfyUI makes the pictures and clips, an LLM server (LM Studio, Unsloth, Ollama or similar) writes; everything stays on this computer.\n\nFree software under the GPL-3.0 licence. The name and logo are not covered by the GPL (see BRAND.md).', buttons: [{ id: 'ok', label: 'Close', kind: 'primary' }] });
  const items: MenuItem[] = [
    { label: 'Projects…', icon: 'folder', onClick: openProjects },
    { label: 'Project history…', icon: 'clock', disabled: !project, sub: 'Everything made, as it happened', onClick: () => openHistory('view') },
    { label: 'Clean up the project…', icon: 'trash', disabled: !project, sub: 'Clear files nothing uses', onClick: () => openHistory('clean') },
    { sep: true },
    { label: 'Settings', icon: 'settings', onClick: () => openSettings() },
    { label: 'Controls and shortcuts', icon: 'keyboard', onClick: () => openSettings('keys') },
    { label: 'Command palette', icon: 'command', hint: bindOf('app.palette'), onClick: openPalette },
    { sep: true },
    { label: 'About Driftboard', icon: 'info', onClick: about },
  ];
  return (
    <header className="top" data-undo-ignore="" data-area="top">
      <button type="button" className="logo" title="Driftboard menu" aria-label="Driftboard menu" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 6 }); }}><Wordmark height={15} /></button>
      {menu && <Menu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} label="Driftboard menu" />}
      <span className="vsep" />
      <button type="button" className="topBtn" title="Projects: switch, open, new" onClick={openProjects}><Icon name="folder" /><b>{project ? project.name : 'Projects'}</b><Icon name="chev" size="s" /></button>
      {project && <IconButton size="sm" icon="clock" label="Project history and clean-up" onClick={() => openHistory('view')} />}
      {project && <FilmChip />}
      <span className="sp" />
      {project && <button type="button" className="palette" title={`Command palette (${bindOf('app.palette')})`} onClick={openPalette}><Icon name="search" size="s" /><span>Search actions, shots, files</span><span className="sp" /><span className="kbd">{bindOf('app.palette')}</span></button>}
      {project && <UndoButton notify={notify} />}
      <span className="vsep" />
      <ComfyPill comfy={comfy} refresh={refreshComfy} openSettings={openSettings} />
      <LlmPill openSettings={openSettings} notify={notify} />
      <span className="vsep" />
      <ThemeSwitch />
    </header>
  );
}

/** One Undo/Redo for the whole app. It acts on the area the pointer was over last and says which, like Ctrl+Z. */
function UndoButton({ notify }: { notify: (m: string) => void }) {
  const t = useUndoTarget();
  useContext(C);   // re-render when the project's history changes
  const info = undoInfo(t);
  const outline = (on: boolean) => { if (t?.el) t.el.classList.toggle('areaOutline', on); };
  useEffect(() => () => outline(false));
  const what = t ? `${t.area}${info?.undo ? `: ${info.undo}` : ''}` : 'point at an area first';
  const redoWhat = t ? `${t.area}${info?.redo ? `: ${info.redo}` : ''}` : '';
  return (
    <div className="undoBtn" onMouseEnter={() => outline(true)} onMouseLeave={() => outline(false)}>
      <button type="button" disabled={!info?.canUndo} title={`Undo (${bindOf('canvas.undo')}) acts on the area under the pointer: ${what}`} onClick={() => undoInLast(false, notify)}>
        <Icon name="undo" /><span className="scope">{info?.canUndo ? `Undo · ${what}` : t ? `Nothing to undo · ${t.area}` : 'Undo'}</span>
      </button>
      <button type="button" disabled={!info?.canRedo} title={`Redo (${bindOf('canvas.redo')})${redoWhat ? ': ' + redoWhat : ''}`} aria-label={`Redo${redoWhat ? ' · ' + redoWhat : ''}`} onClick={() => undoInLast(true, notify)}><Icon name="redo" /></button>
    </div>
  );
}

/* ---------- connection pills ---------- */
function ComfyPill({ comfy, refresh, openSettings }: { comfy: ComfyState; refresh: () => void; openSettings: (p?: SettingsPane) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [health, setHealth] = useState<{ ready: number; broken: number } | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!anchor || !comfy?.ok) { setHealth(null); return; }
    let live = true;
    void api.comfyHealth().then((h) => { if (live) setHealth({ ready: h.filter((x) => x.ok).length, broken: h.filter((x) => !x.ok).length }); }).catch(() => {});
    return () => { live = false; };
  }, [anchor, comfy?.ok]);
  const ok = !!comfy?.ok;
  return (
    <>
      <button type="button" className={'conn' + (anchor ? ' open' : '')} aria-haspopup="dialog" aria-expanded={!!anchor} title={ok ? `ComfyUI ${comfy?.version ?? ''} at ${comfy?.url}` : comfy?.error ?? 'ComfyUI not reachable'} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <span className={'dot' + (ok ? ' ok' : '')} />ComfyUI{ok ? '' : ' offline'}
      </button>
      {anchor && <Popover anchor={anchor} align="end" onClose={() => setAnchor(null)} width={360}>
        <div className="row"><span className={'dot' + (ok ? ' ok' : '')} /><h4 style={{ margin: 0 }}>ComfyUI</h4><span className="sp" /><span className="xs dim">{comfy ? (ok ? `Connected · version ${comfy.version}` : 'Not reachable') : 'Checking…'}</span></div>
        {!ok && <div className="notice bad"><Icon name="warn" /><div className="nb small">{comfy?.error ? `${comfy.error}. ` : ''}Nothing answers at this address. Start ComfyUI, or change the address. Generations wait in the queue until it is back.</div></div>}
        <Field label="Server address">
          <div className="row">
            <input className="inp mono" defaultValue={comfy?.url} key={comfy?.url} onBlur={async (e) => { if (e.target.value && e.target.value !== comfy?.url) { await api.setComfyUrl(e.target.value); refresh(); } }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
            <Button size="sm" icon="regen" disabled={checking} onClick={async () => { setChecking(true); try { await refresh(); } finally { setChecking(false); } }}>{checking ? 'Checking…' : 'Check again'}</Button>
          </div>
        </Field>
        {health && <div className="row">{health.ready > 0 && <Chip tone="ok" icon="check">{health.ready} workflow{health.ready === 1 ? '' : 's'} ready</Chip>}{health.broken > 0 && <Chip tone="bad" icon="warn">{health.broken} need{health.broken === 1 ? 's' : ''} a model file or node</Chip>}</div>}
        <div className="row"><span className="sp" /><Button size="sm" onClick={() => { setAnchor(null); openSettings('comfy'); }}>Open settings</Button></div>
      </Popover>}
    </>
  );
}

function LlmPill({ openSettings, notify }: { openSettings: (p?: SettingsPane) => void; notify: (m: string) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [st, setSt] = useState<LlmStatus | null>(null);
  const [prog, setProg] = useState<LlmProgress | null>(null);
  const [dir, setDir] = useState<DirectorProgress | null>(null);
  const load = useCallback(async () => { try { setSt(await api.llmStatus()); } catch { /* keep the last state */ } }, []);
  useEffect(() => { void load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (anchor) void load(); }, [anchor, load]);
  useEffect(() => api.onLlmProgress((p) => setProg(p.running ? p : null)), []);
  useEffect(() => api.onDirectorProgress((p) => setDir(p.running ? p : null)), []);
  const busy = prog ?? (dir ? { label: dir.label, done: dir.done, total: dir.total, running: true } : null);
  const loaded = st?.models.find((m) => m.loaded && !m.embedding);
  const kind = st?.caps?.kind === 'lmstudio' ? 'LM Studio' : st?.caps?.kind === 'ollama' ? 'Ollama' : st?.caps?.kind === 'unsloth' ? 'Unsloth' : st?.caps ? 'OpenAI-compatible server' : 'LLM server';
  return (
    <>
      <button type="button" className={'conn' + (anchor ? ' open' : '')} aria-haspopup="dialog" aria-expanded={!!anchor} title={st?.ok ? `${kind} at ${st.url}` : st?.error ?? 'LLM server not reachable'} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <span className={'dot' + (busy ? ' busy' : st?.ok ? ' idle' : '')} />LLM{busy ? ' · writing' : st?.ok ? (loaded ? ' · loaded' : ' · idle') : ' offline'}
      </button>
      {anchor && <Popover anchor={anchor} align="end" onClose={() => setAnchor(null)} width={360}>
        <div className="row"><span className={'dot' + (busy ? ' busy' : st?.ok ? ' ok' : '')} /><h4 style={{ margin: 0 }}>LLM</h4><span className="sp" /><span className="xs dim">{st ? (st.ok ? `${kind} · connected` : 'Not reachable') : 'Checking…'}</span></div>
        {st && !st.ok && <div className="notice bad"><Icon name="warn" /><div className="nb small">{st.error ? `${st.error}. ` : ''}Start your LLM server (LM Studio, Unsloth, Ollama…) or change its address in Settings › LLM.</div></div>}
        <dl className="facts">
          <dt>Model</dt><dd>{loaded ? `${loaded.id} · loaded${loaded.context ? ` (${Math.round(loaded.context / 1024)}k)` : ''}` : st?.model ? `${st.model} · not loaded` : 'first available · not loaded'}</dd>
          <dt>GPU</dt><dd>{loaded ? 'in use by the LLM' : 'free for ComfyUI'}</dd>
        </dl>
        {busy && <div className="working"><div className="row"><Spinner /><b className="small" style={{ flex: 1 }}>{busy.label}{busy.total > 0 ? ` · ${busy.done} of ${busy.total}` : ''}</b><Button size="sm" onClick={() => void (prog ? api.llmCancel() : api.directorCancel())}>Cancel</Button></div><Progress value={busy.total > 0 ? busy.done / busy.total : undefined} label={busy.label} /></div>}
        <div className="row">
          <Button size="sm" icon="chip" title="Unload every loaded model to free GPU memory" onClick={async () => { const n = await api.llmUnload(); notify(`Unloaded ${n} model${n === 1 ? '' : 's'}`); void load(); }}>Free GPU</Button>
          <span className="sp" /><Button size="sm" onClick={() => { setAnchor(null); openSettings('llm'); }}>Open settings</Button>
        </div>
      </Popover>}
    </>
  );
}

/* ---------- rail ---------- */
const RAIL: { id: PanelId; icon: IconName; label: string; sub?: string }[] = [
  { id: 'create', icon: 'create', label: 'Create' }, { id: 'story', icon: 'story', label: 'Story' }, { id: 'sketch', icon: 'sketch', label: 'Edit' },
  { id: 'auto', icon: 'auto', label: 'Auto' },
  { id: 'assistant', icon: 'assistant', label: 'Assistant' }, { id: 'library', icon: 'library', label: 'Library' },
];
/** The old automatic story: off unless switched on in Settings › Appearance. */
export const autoOn = () => { try { return localStorage.getItem('driftboard.showAuto') === '1'; } catch { return false; } };
export const setAutoOn = (on: boolean) => { try { localStorage.setItem('driftboard.showAuto', on ? '1' : '0'); } catch { /* ignore */ } window.dispatchEvent(new Event('driftboard-auto')); };
export function useAutoOn() { const [on, set] = useState(autoOn); useEffect(() => { const f = () => set(autoOn()); window.addEventListener('driftboard-auto', f); return () => window.removeEventListener('driftboard-auto', f); }, []); return on; }
export function Rail({ panel, onPanel, openSettings }: { panel: PanelId | null; onPanel: (p: PanelId) => void; openSettings: () => void }) {
  const { jobs } = useContext(C);
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length, auto = useAutoOn();
  const item = (id: PanelId, icon: IconName, label: string, extra?: ReactNode, sub?: string) => (
    <button key={id} type="button" className={panel === id ? 'on' : ''} aria-pressed={panel === id} title={panel === id ? `Close ${label}` : label} onClick={() => onPanel(id)}><Icon name={icon} size={19} /><span>{label}</span>{sub && <em className="railSub">{sub}</em>}{extra}</button>
  );
  return (
    <nav className="rail" aria-label="Panels">
      {RAIL.filter((r) => r.id !== 'auto' || auto).map((r) => item(r.id, r.icon, r.label, undefined, r.sub))}
      <span className="sp" />
      {item('activity', 'activity', 'Activity', active > 0 ? <i className="badge run" aria-label={`${active} running or queued`}>{active}</i> : undefined)}
      <button type="button" title="Settings" onClick={openSettings}><Icon name="settings" size={19} /><span>Settings</span></button>
    </nav>
  );
}

/* ---------- panel frame: a floating panel with fold / top buttons in its corner ---------- */
/** Fold every card, open every card, back to the top: for long lists (Story, Activity). Replaces the old floating FoldBar. */
export function PanelTools({ folds, scroller }: { folds: boolean; scroller: () => HTMLElement | null }) {
  const [top, setTop] = useState(true);
  useEffect(() => {
    const s = scroller(); if (!s) return;
    s.classList.remove('folded'); s.querySelectorAll('.unfold').forEach((e) => e.classList.remove('unfold'));
    const onScroll = () => setTop(s.scrollTop < 120);
    const onClick = (e: MouseEvent) => {
      if (!s.classList.contains('folded')) return;
      const t = e.target as HTMLElement; const card = t.closest('.vcard, .queueCard') as HTMLElement | null;
      if (!card || t.closest('button, input, select, textarea, a, summary, label, details')) return;
      if (card.firstElementChild?.contains(t)) card.classList.toggle('unfold');
    };
    s.addEventListener('scroll', onScroll); s.addEventListener('click', onClick); onScroll();
    return () => { s.removeEventListener('scroll', onScroll); s.removeEventListener('click', onClick); s.classList.remove('folded'); };
  }, [scroller]);
  const fold = (open: boolean) => { const s = scroller(); if (!s) return; s.classList.toggle('folded', !open); s.querySelectorAll('.unfold').forEach((e) => e.classList.remove('unfold')); window.dispatchEvent(new CustomEvent('driftboard-fold', { detail: { open } })); };
  const [folded, setFolded] = useState(false);
  return (<>
    {folds && <div className="ptools">
      <Button size="sm" kind="quiet" icon={folded ? 'unfoldAll' : 'foldAll'} title={folded ? 'Open every card again' : 'Fold every card to one line; click a card to open just that one'} onClick={() => { fold(folded); setFolded(!folded); }}>{folded ? 'Open all' : 'Fold all'}</Button>
    </div>}
    {!top && <button type="button" className="toTopBtn" title="Back to the top" aria-label="Back to the top" onClick={() => scroller()?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}><Icon name="toTop" /></button>}
  </>);
}

/* ---------- status bar ---------- */
type Area = 'canvas' | 'sketch' | 'timeline' | 'story' | 'library' | 'create' | 'assistant' | 'activity' | 'viewer';
function useAreaUnderPointer(): Area {
  const [area, setArea] = useState<Area>('canvas');
  useEffect(() => {
    const f = (e: PointerEvent) => { const a = (e.target as HTMLElement | null)?.closest?.('[data-area]')?.getAttribute('data-area') as Area | null; if (a && a !== ('top' as Area)) setArea((c) => (c === a ? c : a)); };
    window.addEventListener('pointermove', f, { passive: true }); return () => window.removeEventListener('pointermove', f);
  }, []);
  return area;
}
function hintsFor(area: Area): [string, string][] {
  switch (area) {
    case 'timeline': return [[bindOf('timeline.split'), 'split'], [bindOf('timeline.delete'), 'delete'], [bindOf('timeline.rippleDelete'), 'ripple delete'], [bindOf('timeline.play'), 'play'], ['Alt+click', 'one clip'], ['Ctrl+wheel', 'zoom']];
    case 'story': return [[bindOf('canvas.undo'), 'undo in Story'], ['Double-click', 'rename']];
    case 'sketch': return [[bindOf('canvas.undo'), 'undo in Edit'], ['Shift+drag', 'brush size'], ['Space+drag', 'pan'], ['Wheel', 'zoom'], ['[ ]', 'brush size']];
    case 'library': return [[bindOf('library.selectAll'), 'select all'], [bindOf('library.delete'), 'to Trash'], ['Drag', 'onto the canvas']];
    case 'viewer': return [[bindOf('preview.play'), 'play'], [bindOf('preview.prevFrame') + ' / ' + bindOf('preview.nextFrame'), 'frame'], [bindOf('preview.fullscreen'), 'full screen']];
    default: return [['Drag', 'pan'], ['Shift+drag', 'select'], ['Right-click', 'menu']];
  }
}
/** One line along the bottom: what is running (with %), what is queued, LLM work, export, the latest error, messages, and keyboard hints for the area under the pointer. */
export function StatusBar({ openActivity, unread }: { openActivity: (tab: 'jobs' | 'messages' | 'log') => void; unread: number }) {
  const { jobs, progress } = useContext(C);
  const title = useProfileTitle();
  const area = useAreaUnderPointer();
  const [llm, setLlm] = useState<LlmProgress | null>(null);
  const [dir, setDir] = useState<DirectorProgress | null>(null);
  const [exp, setExp] = useState<number | null>(null);
  const [alert, setAlert] = useState<LogEntry | null>(null);
  const [misc, setMisc] = useState<Record<string, string>>({});
  useEffect(() => { const f = (e: Event) => { const d = (e as CustomEvent<{ id: string; label: string | null }>).detail; setMisc((m) => { const n = { ...m }; if (d.label) n[d.id] = d.label; else delete n[d.id]; return n; }); }; window.addEventListener('driftboard-activity', f); return () => window.removeEventListener('driftboard-activity', f); }, []);
  useEffect(() => api.onLlmProgress((p) => setLlm(p.running ? p : null)), []);
  // single LLM tasks (Enhance, chat, clean-up…) have no progress events: show them from the task list, with the time they have been running
  const [llmTask, setLlmTask] = useState<{ label: string; started: number } | null>(null);
  useEffect(() => { const pick = (l: { status: string; label: string; started: number }[]) => setLlmTask(l.filter((t) => t.status === 'running').at(-1) ?? null); void api.llmTasks().then(pick).catch(() => {}); return api.onLlmTasks(pick); }, []);
  const [, tick] = useState(0);
  useEffect(() => { if (!llmTask) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [llmTask]);
  useEffect(() => api.onDirectorProgress((p) => setDir(p.running ? p : null)), []);
  useEffect(() => api.onExportProgress((f) => setExp(f >= 1 ? null : f)), []);
  useEffect(() => api.onExports((l) => { if (!l.some((x) => x.status === 'running')) setExp(null); }), []);
  useEffect(() => api.onLog((e) => { if (e.level === 'error') setAlert(e); }), []);
  // how much the clean-up could clear: shown from 2 GB, read again a few seconds after things change
  const { board } = useContext(C);
  const [space, setSpace] = useState<{ bytes: number; count: number } | null>(null);
  const hideBelow = useRef(2e9);
  useEffect(() => { const t = setTimeout(() => void api.historyClearable().then((r) => setSpace(r.bytes >= Math.max(2e9, hideBelow.current) ? r : null)).catch(() => {}), 4000); return () => clearTimeout(t); }, [board, jobs.length]);
  const gbs = (b: number) => `${(b / 1e9).toFixed(1)} GB`;
  const running = jobs.find((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued').length;
  const f = running ? progress[running.id] ?? running.progress ?? 0 : 0;
  const pct = (x: number) => `${Math.round(Math.max(0, Math.min(1, x)) * 100)}%`;
  const hints = hintsFor(area);
  const idle = !running && !queued && !llm && !llmTask && !dir && exp === null && !Object.keys(misc).length;
  const since = (t: number) => { const sec = Math.max(0, Math.round((Date.now() - t) / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const item = (key: string, body: ReactNode, open?: () => void, cancel?: { label: string; run: () => void }, cls = 'it', title?: string) => (
    <span key={key} className={cls}>
      {open ? <button type="button" className="itMain" title={title ?? 'Open Activity'} onClick={open}>{body}</button> : <span className="itMain">{body}</span>}
      {cancel && <button type="button" className="x" aria-label={cancel.label} title={cancel.label} onClick={cancel.run}><Icon name="x" size="s" /></button>}
    </span>
  );
  return (
    <footer className="status" role="status" data-undo-ignore="">
      {running && item('job', <><Spinner /><span className="lbl">Running · {title(running.profile_id)}</span><Progress value={f} label="Progress" style={{ width: 70 }} /><span className="mono">{pct(f)}</span></>, () => openActivity('jobs'), { label: 'Cancel this generation', run: () => void api.cancel(running.id) }, 'it', 'Open Activity › Jobs')}
      {queued > 0 && item('q', <>{queued} queued</>, () => openActivity('jobs'))}
      {llm && item('llm', <><Spinner /><span className="lbl">LLM · {llm.label}{llm.total > 0 ? ` ${llm.done}/${llm.total}` : ''}</span></>, () => openActivity('jobs'), { label: 'Cancel the LLM work', run: () => void api.llmCancel() })}
      {!llm && !dir && llmTask && item('llmt', <><Spinner /><span className="lbl">LLM · {llmTask.label}</span><Progress label="LLM working" style={{ width: 50 }} /><span className="mono">{since(llmTask.started)}</span></>, () => openActivity('jobs'), { label: 'Cancel the LLM work', run: () => void api.llmCancel() })}
      {dir && item('dir', <><Spinner /><span className="lbl">Story plan · {dir.label}{dir.total > 0 ? ` ${dir.done}/${dir.total}` : ''}</span></>, () => openActivity('jobs'), { label: 'Cancel', run: () => void api.directorCancel() })}
      {Object.entries(misc).filter(([id]) => !(id.startsWith('director-') && dir)).map(([id, label]) => item(id, <><Spinner /><span className="lbl">{label}</span></>))}
      {exp !== null && item('exp', <><Spinner /><span className="lbl">Exporting</span><span className="mono">{pct(exp)}</span></>, () => openActivity('jobs'), { label: 'Cancel the export', run: () => void api.exportCancel() })}
      {idle && !alert && <span className="it faint"><span className="itMain">Idle</span></span>}
      {alert && item('err', <><Icon name="warn" size="s" /><span className="lbl">{alert.source}: {alert.msg.slice(0, 160)}</span></>, () => openActivity('log'), { label: 'Dismiss', run: () => setAlert(null) }, 'it err', `${alert.msg}

Click to open the log`)}
      {space && item('space', <><Icon name="trash" size="s" />{gbs(space.bytes)} can be cleared</>, () => openHistory('clean'), { label: 'Hide until it grows', run: () => { hideBelow.current = space.bytes * 1.5; setSpace(null); } }, 'it', `${space.count} files nothing uses (leftovers and working copies). Click to review them in Clean up.`)}
      {item('msg', <><Icon name="bell" size="s" />{unread ? `${unread > 99 ? '99+' : unread} new` : 'Messages'}</>, () => openActivity('messages'), undefined, 'it', 'Messages: everything that popped up')}
      <span className="hints" aria-label="Keyboard hints">{hints.map(([k, l]) => <span key={k + l}><b>{k}</b> {l}</span>)}</span>
    </footer>
  );
}

/** Drag handle between panels: drag to resize, double-click to reset. */
export function Gutter({ axis, onStart, onDrag, onReset, label }: { axis: 'x' | 'y'; onStart: () => void; onDrag: (delta: number) => void; onReset?: () => void; label: string }) {
  const start = useRef(0);
  return <div className={'gut ' + axis} role="separator" aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'} aria-label={label} title={`${label}: drag to resize${onReset ? ', double-click to reset' : ''}`} onDoubleClick={onReset}
    onPointerDown={(e) => {
      e.preventDefault(); start.current = axis === 'x' ? e.clientX : e.clientY; onStart();
      const move = (ev: PointerEvent) => onDrag((axis === 'x' ? ev.clientX : ev.clientY) - start.current);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }} />;
}
