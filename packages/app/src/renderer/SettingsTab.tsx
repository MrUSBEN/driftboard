import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton, Sheet, Toggle, InfoTip } from './ui/ui.tsx';
import { useTheme } from './theme/theme.ts';
import { DefaultsPane } from './DefaultsPane.tsx';
import { Icon } from './ui/Icon.tsx';
import { type SettingsPane } from './Shell.tsx';
import { confirmUser } from './Ask.tsx';
import { api } from './shared.tsx';
import { ComfyPane } from './ComfyPane.tsx';
import { KEY_ACTIONS, allBinds, combo, saveBinds, resetBinds } from './keys.ts';
import { FIXED_CONTROLS } from './controls.ts';
import type { GuideInfo, LlmSettings, LlmStatus } from '../main/api.ts';

const LEVELS = ['off', 'low', 'medium', 'high'] as const;
/** Usual local addresses; one click fills the address in. */
const SERVERS = [{ name: 'LM Studio', url: 'http://127.0.0.1:1234/v1' }, { name: 'Unsloth', url: 'http://127.0.0.1:8888/v1' }, { name: 'Ollama', url: 'http://127.0.0.1:11434/v1' }, { name: 'Basalt', url: 'http://127.0.0.1:8089/v1' }, { name: 'llama.cpp', url: 'http://127.0.0.1:8080/v1' }, { name: 'KoboldCpp', url: 'http://127.0.0.1:5001/v1' }];
const KIND_NAME = { lmstudio: 'LM Studio', ollama: 'Ollama', unsloth: 'Unsloth', basalt: 'Basalt', openai: 'an OpenAI-compatible server' } as const;
const CTX = [8192, 16384, 32768, 65536];

/** Basalt run by the app: where it is, and what "basalt serve" is started with. The model and context are the usual fields below. */
function BasaltBox({ s, st, set, notify, reload }: { s: LlmSettings; st: LlmStatus | null; set: (p: Parameters<typeof api.llmSet>[0]) => Promise<void>; notify: (m: string) => void; reload: () => Promise<void> }) {
  const [more, setMore] = useState(false);
  const b = s.basalt, pick = async (w: 'exe' | 'models') => { const r = await api.basaltPick(w); if (r.error) notify(r.error); if (r.ok) await reload(); };
  const file = (label: string, value: string, w: 'exe' | 'models', tip: string) => <>
    <label>{label} <InfoTip>{tip}</InfoTip></label>
    <div className="row"><input type="text" readOnly style={{ flex: 1, minWidth: 0 }} value={value} title={value} placeholder="Not chosen" /><Button size="sm" icon="folder" onClick={() => void pick(w)}>Choose…</Button>
      {w === 'exe' && value && <IconButton size="sm" icon="x" label="Stop running Basalt from the app" onClick={() => void set({ basalt: { exe: '' } }).then(reload)} />}</div></>;
  const kvs = ['int8', 'fp16', 'nvfp4', 'fp8'];
  return <div className="bsBox">
    {file('Basalt program', b.exe, 'exe', 'Choose basalt.exe (in the bin folder of Basalt). The app then starts Basalt when it needs it, with the settings here, and closes it when you close the app. Leave it empty to start Basalt yourself.')}
    {b.exe && <>
      {file('Models folder', b.models, 'models', 'The folder with your .basalt files. The list under Model shows them.')}
      <div className="row bsOpts">
        <label className="row">Chat memory <InfoTip>How the context is stored (--kv). int8 takes half the graphics memory of fp16, nvfp4 the least. Not every model takes every kind.</InfoTip><select value={b.kv} onChange={(e) => void set({ basalt: { kv: e.target.value } })}><option value="">model default</option>{kvs.map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="row"><input type="checkbox" checked={b.vision === 'dynamic'} onChange={(e) => void set({ basalt: { vision: e.target.checked ? 'dynamic' : 'off' } })} />Can see pictures</label>
        <Button size="sm" kind="quiet" icon="chev" aria-expanded={more} onClick={() => setMore(!more)}>More</Button>
      </div>
      {more && <div className="row bsOpts">
        <label className="row">Port <input type="number" key={b.port} style={{ width: 84 }} min={1024} max={65535} defaultValue={b.port} onBlur={(e) => { const p = Number(e.target.value); if (p !== b.port && p >= 1024 && p <= 65535) void set({ basalt: { port: p }, url: `http://127.0.0.1:${p}/v1` }).then(reload); }} /></label>
        <label className="row" style={{ flex: 1 }}>Extra options <InfoTip>Added to "basalt serve" as typed, for example --top-k 20 --ple-io ram. Temperature and thinking are set by the app for each request.</InfoTip><input type="text" key={b.extra} style={{ flex: 1, minWidth: 0 }} defaultValue={b.extra} onBlur={(e) => e.target.value.trim() !== b.extra && void set({ basalt: { extra: e.target.value.trim() } })} /></label>
      </div>}
      <div className="row"><span className="note">{st?.basalt === 'external' ? 'You started this Basalt yourself: it keeps its own settings' : st?.basalt === 'running' ? 'Running, started by the app' : st?.basalt === 'starting' ? 'Starting…' : 'Starts when it is needed'}</span>
        <InfoTip>Changed settings are used from the next LLM task on: Basalt is started again for them.</InfoTip><span className="sp" />
        {st?.basalt === 'running' && <Button size="sm" onClick={() => void api.basaltStop().then(reload)}>Close Basalt</Button>}</div>
    </>}
  </div>;
}

function LlmPane({ notify }: { notify: (m: string) => void }) {
  const [s, setS] = useState<(LlmSettings & { hasKey: boolean }) | null>(null);
  const [st, setSt] = useState<LlmStatus | null>(null);

  const refresh = useCallback(async () => { setSt(await api.llmStatus()); }, []);
  const load = useCallback(async () => { setS(await api.llmSettings()); await refresh(); }, [refresh]);
  useEffect(() => { void load(); }, [load]);
  if (!s) return <div className="empty">Loading…</div>;

  const set = async (patch: Parameters<typeof api.llmSet>[0]) => { await api.llmSet(patch); setS(await api.llmSettings()); };
  const check = (key: 'unloadBeforeJob' | 'freeComfyBeforeLlm' | 'unloadAfterBatch' | 'allowDuringJobs', label: string, hint: string) => (
    <label className="row" style={{ color: 'var(--text)', margin: '6px 0' }} title={hint}><input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked })} />{label}</label>
  );
  const cur = st?.models.find((m) => m.id === s.model) ?? st?.models.find((m) => m.loaded && !m.embedding);
  const portOf = (u: string) => { try { return Number(new URL(u).port); } catch { return 0; } };
  const isBasalt = s.backend === 'basalt' || (s.backend === 'auto' && (portOf(s.url) === s.basalt.port || st?.caps?.kind === 'basalt'));
  const onOffOnly = !!cur?.reasoning && cur.reasoning.includes('on') && !cur.reasoning.includes('low');   // e.g. Gemma: only on/off

  return (
    <>
      <h2>LLM</h2>
      <div className="card">
        <div className="row"><span className={'dot' + (st?.ok && st.basalt !== 'stopped' ? ' ok' : '')} /><span className="note">{st?.ok && st.basalt === 'stopped' ? 'On-Demand' : st?.ok && st.basalt === 'starting' ? 'Starting…' : st?.ok ? 'Server connected' : (st?.error ?? 'Server not reachable')}</span><span className="sp" />
          <IconButton size="sm" kind="secondary" icon="regen" label="Check again" onClick={refresh} />
          <Button size="sm" icon="chip" title="Unload every loaded model to free GPU memory" onClick={async () => { const n = await api.llmUnload(); notify(!n && st?.keyProblem ? st.keyProblem : `Unloaded ${n} model${n === 1 ? '' : 's'}`); void refresh(); }}>Free GPU</Button></div>
        <label>Server</label>
        <div className="row">
          <select value={s.backend} onChange={(e) => set({ backend: e.target.value as LlmSettings['backend'] }).then(refresh)} title="Auto asks the server what it is">
            <option value="auto">Auto-detect</option><option value="lmstudio">LM Studio</option><option value="unsloth">Unsloth</option><option value="ollama">Ollama</option><option value="basalt">Basalt</option><option value="openai">Other OpenAI-compatible (llama.cpp, KoboldCpp, Jan…)</option>
          </select>
          {SERVERS.map((x) => <button key={x.url} className="ghost" style={{ whiteSpace: 'nowrap' }} title={`Use ${x.url}`} onClick={() => set({ url: x.name === 'Basalt' ? `http://127.0.0.1:${s.basalt.port}/v1` : x.url, ...(s.backend === 'auto' ? {} : { backend: 'auto' as const }) }).then(refresh)}>{x.name}</button>)}
        </div>
        <label>Server address (OpenAI-compatible, ends in /v1)</label>
        <input type="text" defaultValue={s.url} key={s.url} onBlur={(e) => e.target.value !== s.url && set({ url: e.target.value }).then(refresh)} />
        {isBasalt && <BasaltBox s={s} st={st} set={set} notify={notify} reload={load} />}
        <label>API key <InfoTip>Only if the server asks for one.{s.hasKey ? ' A key is saved for this address.' : ''}</InfoTip></label>
        <div className="row">
          <input type="password" style={{ flex: 1 }} key={`${s.url}|${s.hasKey}`} placeholder={s.hasKey ? 'Saved. Paste a new key to replace it' : 'Paste the key'} autoComplete="off"
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={async (e) => { const v = e.target.value.trim(); if (!v) return; e.target.value = ''; await api.llmSetKey(v); await load(); }} />
          {s.hasKey && <Button size="sm" onClick={async () => { await api.llmSetKey(''); await load(); }}>Remove key</Button>}
        </div>
        {st?.ok && st.caps && <div className="note">Found: {KIND_NAME[st.caps.kind]}{st.caps.loadUnload && !st.keyProblem && <InfoTip>{st.caps.setContext ? 'The app loads the model with the context below and frees the GPU before ComfyUI runs.' : 'The app loads the model when it needs it and frees the GPU before ComfyUI runs. The context size is the one Basalt was started with. Choose basalt.exe above to let the app start it with the context you want.'}</InfoTip>}</div>}
        {st?.ok && st.caps && !st.caps.loadUnload && <div className="warn">This server cannot load or unload models on request, so the app cannot free the GPU before a generation. Unload the model yourself (or give ComfyUI and the LLM enough memory together), and set its context size in the server itself.</div>}
        {st?.ok && st.keyProblem && <div className="warn">{st.keyProblem} Until then the app cannot free the GPU before a generation.</div>}
        <label>Model</label>
        <select value={s.model} onChange={(e) => set({ model: e.target.value }).then(refresh)}>
          <option value="">(first available)</option>
          {st?.models.filter((m) => !m.embedding).map((m) => <option key={m.id} value={m.id}>{m.id}{m.loaded ? ` • loaded${m.context ? ` (${Math.round(m.context / 1024)}k)` : ''}` : ''}</option>)}
        </select>
        {!(st?.ok && st.caps?.kind === 'basalt' && !st.caps.setContext) && <><label>Context length <InfoTip>Default context: the app loads the model with this before LLM work (a model you loaded yourself is used as is if it has at least 8k). A project call uses about 2–4k tokens, so 16k leaves plenty of room.</InfoTip> {cur?.maxContext ? <span className="note">(this model allows up to {Math.round(cur.maxContext / 1024)}k)</span> : null}</label>
        <div className="row">
          <select value={CTX.includes(s.contextLength) ? s.contextLength : 'custom'} onChange={(e) => e.target.value !== 'custom' && set({ contextLength: Number(e.target.value) })}>
            {CTX.map((n) => <option key={n} value={n}>{n / 1024}k tokens{n === 16384 ? ' (default)' : ''}</option>)}
            {!CTX.includes(s.contextLength) && <option value="custom">{s.contextLength} tokens</option>}
          </select>
          <input type="number" style={{ width: 110 }} value={s.contextLength} min={2048} step={1024} onChange={(e) => set({ contextLength: Math.max(2048, Number(e.target.value) || 16384) })} />
        </div>
        <label>Maximum context (fail-safe) <InfoTip>If a prompt does not fit, the model is reloaded with a bigger context, doubling up to this limit, and the call is retried. Uses more GPU memory while it is bigger.</InfoTip></label>
        <div className="row">
          <input type="number" style={{ width: 110 }} value={s.maxContext} min={s.contextLength} step={1024} onChange={(e) => set({ maxContext: Math.max(s.contextLength, Number(e.target.value) || 81920) })} />
          <span className="note">tokens · 80k = 81920</span>
        </div></>}
      </div>

      <h2 style={{ marginTop: 12 }}>Thinking <InfoTip>More thinking gives better creative decisions but takes longer. Models that only have thinking on/off treat low, medium and high the same. The app allows extra tokens for thinking so answers are not cut off.</InfoTip></h2>
      <div className="card">
        {(['enhance', 'chat'] as const).map((t) => (
          <div className="row" key={t} style={{ margin: '4px 0' }}>
            <span style={{ width: 110 }}>{t === 'enhance' ? 'Enhance / prompts' : 'Chat'}</span>
            {onOffOnly
              ? <select value={s.thinking[t] === 'off' ? 'off' : 'on'} onChange={(e) => set({ thinking: { [t]: e.target.value === 'on' ? 'medium' : 'off' } as never })}><option value="off">off</option><option value="on">on</option></select>
              : <select value={s.thinking[t]} onChange={(e) => set({ thinking: { [t]: e.target.value } as never })}>{LEVELS.map((l) => <option key={l}>{l}</option>)}</select>}
          </div>
        ))}
      </div>

      <h2 style={{ marginTop: 12 }}>Freeing the GPU <InfoTip>Tip: write all your prompts first, then generate. The model is loaded once, used for everything, and unloaded before the first video starts.</InfoTip></h2>
      <div className="card">
        {check('unloadAfterBatch', 'Unload when a batch of LLM work ends', 'After a batch of prompts, free the GPU straight away')}
        {check('freeComfyBeforeLlm', 'Free ComfyUI memory before LLM work', 'ComfyUI keeps its models in VRAM after a job; this empties them so the LLM loads fast and runs at full speed')}
        {check('unloadBeforeJob', 'Unload before each ComfyUI job', 'Safety net: the model is always gone when image/video jobs start')}
        <div className="row" style={{ margin: '6px 0' }}>Unload after <input type="number" style={{ width: 64 }} min={0} value={s.idleMinutes} onChange={(e) => set({ idleMinutes: Math.max(0, Number(e.target.value) || 0) })} /> idle minutes <span className="note">(0 = never; for single Enhance and chat)</span></div>
        {check('allowDuringJobs', 'Allow LLM work while ComfyUI is generating', 'Needs memory for both models at once')}
      </div>

    </>
  );
}

/** Settings › Guides: the text each LLM task follows. Edits are saved in the user folder and replace the built-in one. */
function GuidesPane({ notify }: { notify: (m: string) => void }) {
  const [guides, setGuides] = useState<GuideInfo[]>([]);
  const [edit, setEdit] = useState<string | null>(null);
  const [text, setText] = useState('');
  useEffect(() => { void api.guides().then(setGuides); }, []);
  const g = guides.find((x) => x.id === edit);
  return (
    <>
      <h2>Guides <InfoTip>Each LLM task follows a guide: a plain text file you can edit. Edits are saved in your user folder and override the built-in one.</InfoTip></h2>
      {guides.map((x) => (
        <div className="card" key={x.id}>
          <div className="row"><b style={{ flex: 1 }}>{x.title}</b>{x.custom && <span className="chip coral">your version</span>}
            <Button size="sm" onClick={() => { setEdit(edit === x.id ? null : x.id); setText(x.body); }}>{edit === x.id ? 'Close' : 'Edit'}</Button></div>
          <div className="note">{x.id}{x.durationLine ? ` · the app writes the final “${x.durationLine}” line` : ''}</div>
        </div>
      ))}
      {g && (
        <div className="card">
          <label>{g.title}</label>
          <textarea className="mono" style={{ minHeight: 320, fontSize: 12 }} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row" style={{ marginTop: 6 }}>
            <Button size="sm" kind="primary" onClick={async () => { await api.guideSave(g.id, text); notify('Guide saved'); setGuides(await api.guides()); }}>Save</Button>
            {g.custom && <Button size="sm" onClick={async () => { if (!(await confirmUser('Go back to the built-in guide?', 'Your version of this guide is removed and the built-in text is used again.', 'Reset to built-in'))) return; await api.guideReset(g.id); const gs = await api.guides(); setGuides(gs); setText(gs.find((y) => y.id === g.id)?.body ?? ''); notify('Back to the built-in guide'); }}>Reset to built-in…</Button>}
          </div>
        </div>
      )}
    </>
  );
}

/** Click a shortcut, press the new keys. Nothing changes until Save; "Set defaults" is the way back. */
function KeysPane({ notify }: { notify: (m: string) => void }) {
  const [b, setB] = useState<Record<string, string>>(allBinds);
  const [saved, setSaved] = useState<Record<string, string>>(allBinds);
  const [rec, setRec] = useState<string | null>(null);
  useEffect(() => {
    if (!rec) return;
    const k = (e: KeyboardEvent) => { e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') { setRec(null); return; } const c = combo(e); if (c) { setB((x) => ({ ...x, [rec]: c })); setRec(null); } };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [rec]);
  const dirty = KEY_ACTIONS.some((a) => b[a.id] !== saved[a.id]);
  const clash = (id: string) => { const a = KEY_ACTIONS.find((x) => x.id === id)!; return KEY_ACTIONS.filter((x) => x.id !== id && x.group === a.group && b[x.id] === b[id]).map((x) => x.label); };
  const groups = [...new Set(KEY_ACTIONS.map((a) => a.group))];
  const [q, setQ] = useState('');
  const match = (...t: string[]) => !q.trim() || t.join(' ').toLowerCase().includes(q.trim().toLowerCase());
  const fixed = FIXED_CONTROLS.map((g) => ({ ...g, items: g.items.filter((c) => match(g.group, c.keys, c.what)) })).filter((g) => g.items.length);
  return (
    <>
      <div className="row"><h2 style={{ margin: 0, flex: 1 }}>Controls <InfoTip><span>Every key, mouse action and combination in the app. The shortcuts at the top can be changed: click one, then press the new keys (Esc cancels). Changes apply when you press Save.</span></InfoTip></h2>
        <input type="search" className="inp" style={{ width: 220 }} placeholder="Find a control" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a control" /></div>
      <h3>Shortcuts you can change</h3>
      <div className="row" style={{ margin: '8px 0' }}>
        <Button size="sm" kind="primary" disabled={!dirty} onClick={() => { saveBinds(b); setSaved(b); notify('Shortcuts saved'); }}>Save</Button>
        <Button size="sm" disabled={!dirty} onClick={() => setB(saved)}>Undo changes</Button>
        <Button size="sm" kind="quiet" title="Put every shortcut back to the built-in one" onClick={async () => { if (await confirmUser('Set every shortcut back to its default?', 'Shortcuts you changed go back to the built-in ones.', 'Set defaults')) { resetBinds(); const d = allBinds(); setB(d); setSaved(d); notify('Shortcuts reset to defaults'); } }}>Set all to default…</Button>
      </div>
      {groups.filter((g) => KEY_ACTIONS.some((a) => a.group === g && match(a.label, b[a.id] ?? ''))).map((g) => (
        <div className="card" key={g}>
          <b>{g}</b>
          {KEY_ACTIONS.filter((a) => a.group === g && match(a.label, b[a.id] ?? '')).map((a) => {
            const c = clash(a.id);
            return (
              <div className="row keyRow" key={a.id}>
                <span style={{ flex: 1 }}>{a.label}</span>
                {b[a.id] !== a.def && <IconButton size="sm" icon="restore" label={`Back to ${a.def}`} onClick={() => setB({ ...b, [a.id]: a.def })} />}
                <button className={'keyBtn' + (rec === a.id ? ' rec' : '')} onClick={() => setRec(rec === a.id ? null : a.id)}>{rec === a.id ? 'Press keys…' : b[a.id]}</button>
                {c.length > 0 && <span className="warn" title={c.join(', ')}>also: {c[0]}</span>}
              </div>
            );
          })}
        </div>
      ))}
      <h3>Mouse, modifiers and fixed keys</h3>
      {fixed.map((g) => (
        <div className="card" key={g.group}>
          <b>{g.group}</b>
          {g.items.map((c) => <div className="row keyRow" key={c.keys + c.what}><span style={{ flex: 1 }}>{c.what}</span><kbd className="kbdChip">{c.keys}</kbd></div>)}
        </div>
      ))}
      {!fixed.length && !groups.some((g) => KEY_ACTIONS.some((a) => a.group === g && match(a.label, b[a.id] ?? ''))) && <span className="small dim">Nothing matches “{q}”.</span>}
    </>
  );
}

/** Settings › Appearance: the look of the app. The same switch sits at the right end of the top bar. */
function AppearancePane() {
  const { choice, set } = useTheme();
  const cards: { id: 'system' | 'light' | 'dark'; name: string; icon: 'monitor' | 'sun' | 'moon' }[] = [{ id: 'system', name: 'Follow Windows', icon: 'monitor' }, { id: 'light', name: 'Light (default)', icon: 'sun' }, { id: 'dark', name: 'Dark', icon: 'moon' }];
  const swatch = (dark: boolean) => <div style={{ flex: 1, background: dark ? '#171512' : '#EDE6DA', padding: 10, display: 'flex', gap: 6, alignItems: 'flex-end' }}><i style={{ width: 34, height: 40, borderRadius: 6, background: dark ? '#1C1916' : '#FCFAF6', border: `1px solid ${dark ? '#2F2A24' : '#E0D7C7'}` }} /><i style={{ width: 26, height: 8, borderRadius: 3, background: '#FF6B4A' }} /></div>;
  return (
    <>
      <h2>Appearance <InfoTip><span>Sand Atelier in light or dark. The same switch sits in the top-right corner of the app. Pictures and video are always shown on a neutral dark background, so you judge colour the same in both.</span><span>System follows Windows (Settings › Personalisation › Colours) and changes along with it.</span></InfoTip></h2>
      <div role="radiogroup" aria-label="Theme" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, maxWidth: 760 }}>
        {cards.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={choice === c.id} className={'dcard hover' + (choice === c.id ? ' sel' : '')} style={{ textAlign: 'left', color: 'var(--text)', font: 'inherit', padding: 11 }} onClick={() => set(c.id)}>
            <div style={{ height: 80, borderRadius: 8, border: '1px solid var(--line2)', overflow: 'hidden', display: 'flex' }}>{c.id === 'system' ? <>{swatch(false)}{swatch(true)}</> : swatch(c.id === 'dark')}</div>
            <div className="row" style={{ marginTop: 8 }}><Icon name={c.icon} size="s" /><b className="small">{c.name}</b></div>
          </button>
        ))}
      </div>
    </>
  );
}

const NAV: { id: SettingsPane; label: string; icon: 'chip' | 'llm' | 'story' | 'keyboard' | 'sun' | 'settings' }[] = [{ id: 'comfy', label: 'ComfyUI', icon: 'chip' }, { id: 'llm', label: 'LLM', icon: 'llm' }, { id: 'defaults', label: 'Defaults', icon: 'settings' }, { id: 'guides', label: 'Guides', icon: 'story' }, { id: 'keys', label: 'Controls', icon: 'keyboard' }, { id: 'look', label: 'Appearance', icon: 'sun' }];
export const loadSettingsPane = (): SettingsPane => { try { const v = localStorage.getItem('driftboard.settingsPane'); return NAV.some((n) => n.id === v) ? v as SettingsPane : 'comfy'; } catch { return 'comfy'; } };
export const saveSettingsPane = (p: SettingsPane) => { try { localStorage.setItem('driftboard.settingsPane', p); } catch { /* ignore */ } };
/** Settings as a full sheet over the app, with its own navigation. Everything is saved as you change it (shortcuts on Save). */
export function SettingsSheet({ pane, setPane, onClose, notify }: { pane: SettingsPane; setPane: (p: SettingsPane) => void; onClose: () => void; notify: (m: string) => void }) {
  return (
    <Sheet title="Settings" nav={NAV} current={pane} onNav={(p) => { setPane(p); saveSettingsPane(p); }} onClose={onClose}>
      <div className="settingsBody" key={pane}>
        {pane === 'keys' ? <KeysPane notify={notify} /> : pane === 'llm' ? <LlmPane notify={notify} /> : pane === 'guides' ? <GuidesPane notify={notify} /> : pane === 'look' ? <AppearancePane /> : pane === 'defaults' ? <DefaultsPane /> : <ComfyPane notify={notify} />}
      </div>
    </Sheet>
  );
}
