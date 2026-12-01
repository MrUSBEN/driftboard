/* Story › Script: paste a script, the LLM plans the shots, the ticked ones become cards; the pictures of its characters and places go to the reference shelf. */
import { useContext, useEffect, useState } from 'react';
import { C, api, thumbUrl } from './shared.tsx';
import { AddSource } from './AddSource.tsx';
import { askText, confirmUser } from './Ask.tsx';
import { resolveSize, sizeInfo, withSize } from './size.tsx';
import { Icon } from './ui/Icon.tsx';
import { Button, Chip, IconButton, Notice, Spinner } from './ui/ui.tsx';
import type { ElCat, ScriptView } from '../main/script.ts';
import type { DirectorState } from '../main/api.ts';
import './script.css';

type El = { id: string; name: string; look: string; refAsset?: string };
const CATS: { k: ElCat; title: string; size: 'character' | 'wide' | 'square'; prompt: (style: string, look: string) => string }[] = [
  { k: 'characters', title: 'Characters', size: 'character', prompt: (s, l) => `${s}. Character reference picture, full body, facing the camera, plain neutral background, no text. ${l}` },
  { k: 'places', title: 'Places', size: 'wide', prompt: (s, l) => `${s}. Reference picture of a location, wide establishing view, no people, no text. ${l}` },
  { k: 'props', title: 'Things', size: 'square', prompt: (s, l) => `${s}. Reference picture of a single object, centred, plain neutral background, no text. ${l}` },
];
const Txt = ({ value, onSave, label, rows = 2 }: { value: string; onSave: (v: string) => void; label: string; rows?: number }) => {
  const [t, setT] = useState(value); useEffect(() => setT(value), [value]);
  return <textarea className="ta" rows={rows} aria-label={label} value={t} onChange={(e) => setT(e.target.value)} onBlur={() => { if (t !== value) onSave(t); }} onKeyDown={(e) => e.stopPropagation()} />;
};

export function ScriptPanel({ storyId, selected, notify, onClose }: { storyId: string; selected: string[]; notify: (m: string) => void; onClose: () => void }) {
  const { profiles, film, assets, jobs } = useContext(C);
  const [v, setV] = useState<ScriptView | null>(null);
  const [text, setText] = useState(''), [style, setStyle] = useState('');
  const [target, setTarget] = useState(''), [maxPart, setMaxPart] = useState(10);
  const [label, setLabel] = useState(''), [err, setErr] = useState('');
  const [tick, setTick] = useState<Set<string>>(new Set());
  const [making, setMaking] = useState<Set<string>>(new Set());
  const tickAll = (x: ScriptView) => setTick(new Set(x.scenes.flatMap((s) => (x.state.shots[s.id]?.shots ?? []).map((_, i) => `${s.id}:${i}`)).filter((k) => !x.added[k])));
  useEffect(() => {
    let live = true; setV(null); setErr(''); setLabel('');
    const load = (first: boolean) => void api.scriptView(storyId).then((x) => { if (!live) return; setV(x); if (first) { setText(x.state.scriptText); setStyle(x.state.style); setTarget(x.state.targetId ?? ''); setMaxPart(x.state.maxPart ?? 10); tickAll(x); } });
    load(true);
    const un = api.onScript((e) => { if (e.storyId !== storyId) return; if (e.progress) setLabel(e.progress.running ? `${e.progress.label}${e.progress.total > 1 ? ` (${e.progress.done + 1} of ${e.progress.total})` : ''}` : ''); if (e.changed) load(false); });
    return () => { live = false; un(); };
  }, [storyId]);
  if (!v) return <div className="spPanel"><Spinner /></div>;
  const st: DirectorState = v.state, bible = st.bible;
  const shotsN = v.scenes.reduce((n, s) => n + (st.shots[s.id]?.shots.length ?? 0), 0);
  const imageProfile = profiles.find((p) => p.kind === 'image' && p.slots.some((s) => s.role === 'prompt' && s.type === 'text') && !p.slots.some((s) => s.type === 'image_list' || (s.type === 'image' && s.required))) ?? profiles.find((p) => p.kind === 'image' && !p.slots.some((s) => s.type === 'image' && s.required));
  const plan = async (keepBible: boolean) => {
    if (shotsN && Object.keys(v.added).length < shotsN && !(await confirmUser('Plan again?', 'The planned shots in this panel are replaced. Cards that are already in the story stay.', 'Plan again'))) return;
    setErr(''); setLabel('Starting…');
    const r = await api.scriptPlan(storyId, { text, style, targetId: target || undefined, maxPart, keepBible }); setLabel(''); setV(r.view); if (!r.ok) { if (r.error !== 'Cancelled') setErr(r.error ?? ''); return; }
    tickAll(r.view); notify('The shots are planned: tick the ones you want in the story.');
  };
  const setEl = async (k: ElCat, id: string, patch: Partial<El>) => { if (bible) setV(await api.scriptUpdate(storyId, { bible: { ...bible, [k]: ((bible[k] ?? []) as El[]).map((e) => (e.id === id ? { ...e, ...patch } : e)) } as NonNullable<DirectorState['bible']> })); };
  const make = async (k: (typeof CATS)[number], e: El) => {
    if (!imageProfile || !bible) return;
    const si = sizeInfo(imageProfile); const base: Record<string, unknown> = { prompt: k.prompt(bible.style, e.look) };
    const r = await api.scriptMake(storyId, imageProfile.id, si.ok ? withSize(base, resolveSize({ purpose: k.size }, film, null, si.step)) : base, k.k, e.id, Math.random().toString(36).slice(2));
    if (!r.ok) return notify(r.error);
    setMaking((m) => new Set(m).add(e.id));
  };
  const missing = bible ? CATS.flatMap((k) => ((bible[k.k] ?? []) as El[]).filter((e) => !e.refAsset).map((e) => [k, e] as const)) : [];
  const anyJobs = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  const setShot = async (sc: string, i: number, patch: Record<string, unknown>) => { const entry = st.shots[sc]!; setV(await api.scriptUpdate(storyId, { shots: { ...st.shots, [sc]: { ...entry, shots: entry.shots.map((b, n) => (n === i ? { ...b, ...patch, ...('action' in patch && (b.beats?.length ?? 0) < 2 ? { beats: undefined } : {}) } : b)) } } })); };
  /** The spoken lines of a shot, also in its moments (a new line goes into the last one). */
  const setLines = (sc: string, i: number, lines: { speaker: string; line: string }[]) => {
    const b = st.shots[sc]!.shots[i]!; const eq = (a: { speaker: string; line: string }, c: { speaker: string; line: string }) => a.line === c.line && a.speaker === c.speaker;
    const beats = b.beats?.map((x) => ({ ...x, dialogue: x.dialogue.filter((d) => lines.some((l) => eq(l, d))) })); const fresh = lines.filter((l) => !beats?.some((x) => x.dialogue.some((d) => eq(d, l))));
    if (beats?.length) beats[beats.length - 1]!.dialogue.push(...fresh);
    return setShot(sc, i, { dialogue: lines, ...(beats ? { beats } : {}) });
  };
  const addLine = async (sc: string, i: number) => { const t = await askText('Add a spoken line', 'Name: what they say', { placeholder: 'MARA: It still works.', ok: 'Add' }); if (!t?.trim()) return; const k = t.indexOf(':'); await setLines(sc, i, [...st.shots[sc]!.shots[i]!.dialogue, k > 0 ? { speaker: t.slice(0, k).trim(), line: t.slice(k + 1).trim() } : { speaker: 'Voice', line: t.trim() }]); };
  const lines = (sc: string, i: number) => st.shots[sc]!.shots[i]!.dialogue.map((d, m) => <span key={m} className="dlg">{d.speaker}: “{d.line}” <button type="button" className="linkBtn xs" aria-label="Remove this line" title="Remove this line" onClick={() => void setLines(sc, i, st.shots[sc]!.shots[i]!.dialogue.filter((_, n) => n !== m))}>×</button></span>);
  const add = async () => { const keys = [...tick]; const r = await api.scriptAdd(storyId, keys); setV(r.view); setTick(new Set()); notify(r.added ? `${r.added} shot${r.added === 1 ? '' : 's'} added to the story` : 'Nothing to add: those shots are in the story already.'); };
  const toggle = (keys: string[], on: boolean) => setTick((t) => { const n = new Set(t); for (const k of keys) if (on) n.add(k); else n.delete(k); return n; });

  return (
    <div className="spPanel">
      <div className="spHead"><Icon name="text" size={15} /><b>Script</b><span className="xs faint">paste it, plan the shots, take the ones you want</span><span className="sp" />
        {(st.parsed || text) && <IconButton size="sm" icon="trash" label="Empty this panel" onClick={async () => { if (await confirmUser('Empty the Script panel?', 'The script, its characters and the planned shots leave this panel. The story, the shelf and all pictures stay.', 'Empty', true)) { const x = await api.scriptClear(storyId); setV(x); setText(''); setStyle(''); setTick(new Set()); } }} />}
        <IconButton size="sm" icon="x" label="Close the Script panel" onClick={onClose} /></div>
      <textarea className="ta" rows={st.parsed ? 5 : 9} value={text} aria-label="Script" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Your story or script, as plain text or a screenplay (INT. KITCHEN - NIGHT …). A script with scene headings is taken exactly; anything else the LLM splits into scenes." />
      <input className="inp" value={style} aria-label="Look" placeholder="Look of the film (optional), e.g. 35mm film, warm tungsten, muted colours" onChange={(e) => setStyle(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <div className="row wrap">
        <span className="lbl">Plan for</span><select className="selc" style={{ width: 'auto', maxWidth: 220 }} aria-label="Plan for" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">chosen for each shot</option>{v.targets.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
        <span className="lbl">Longest clip</span><select className="selc" style={{ width: 'auto' }} aria-label="Longest clip" value={maxPart} onChange={(e) => setMaxPart(Number(e.target.value))}>{[5, 8, 10, 12, 15].map((n) => <option key={n} value={n}>{n} s</option>)}</select>
        <IconButton size="sm" icon="import" label="Import a script file…" onClick={async () => { const t = await api.directorImportFile(); if (t) setText(t); }} />
        <span className="sp" />
        {v.running || label ? <><Spinner /><span className="xs">{label || 'Working…'}</span><Button size="sm" kind="quiet" onClick={() => void api.scriptCancel(storyId)}>Cancel</Button></>
          : <>{bible && shotsN > 0 && <Button size="sm" kind="quiet" title="Keep the characters and places as they are here, plan the shots again" disabled={!text.trim()} onClick={() => void plan(true)}>Plan shots again</Button>}<Button kind={shotsN ? undefined : 'primary'} size="sm" icon="wand" disabled={!text.trim()} onClick={() => void plan(false)}>{shotsN ? 'Start over' : 'Plan the shots'}</Button></>}
      </div>
      {err && <Notice tone="bad">{err}</Notice>}
      {bible && <>
        <div className="row"><b className="small">Characters, places and things</b><span className="sp" />{missing.length > 0 && imageProfile && <Button size="sm" icon="create" title={`Made with ${imageProfile.title}. They land on the canvas and the shelf.`} onClick={async () => { for (const [k, e] of missing) if (!(making.has(e.id) && anyJobs)) await make(k, e); }}>Make the missing pictures ({missing.length})</Button>}</div>
        <div className="spEls">
          {CATS.flatMap((k) => ((bible[k.k] ?? []) as El[]).map((e) => (
            <div key={e.id} className="spEl">
              <div className="pic">{e.refAsset && assets.get(e.refAsset) ? <img src={thumbUrl(e.refAsset)} alt={e.name} /> : making.has(e.id) && anyJobs ? <Spinner /> : <Icon name={k.k === 'characters' ? 'person' : k.k === 'places' ? 'place' : 'prop'} size={20} />}</div>
              <div className="tx"><div className="row"><input className="mName" aria-label="Name" defaultValue={e.name} key={e.name} onBlur={(ev) => { const n = ev.target.value.trim(); if (n && n !== e.name) void setEl(k.k, e.id, { name: n }); }} onKeyDown={(ev) => ev.stopPropagation()} /><span className="xs faint">{k.title}</span></div>
                <Txt label={`How ${e.name} looks`} value={e.look} onSave={(x) => void setEl(k.k, e.id, { look: x })} />
                <div className="row"><AddSource kinds={['image']} max={1} selected={selected} className="btn sm quiet" label={e.refAsset ? 'Change…' : 'Choose…'} what={`Choose a picture of ${e.name}.`} onPick={(ids) => { if (ids[0]) void api.scriptPicture(storyId, k.k, e.id, ids[0]).then(setV); }} />
                  {imageProfile && <Button size="sm" kind="quiet" icon="create" onClick={() => void make(k, e)}>{e.refAsset ? 'Make another' : 'Make'}</Button>}
                  {e.refAsset && <Button size="sm" kind="quiet" onClick={() => void api.scriptPicture(storyId, k.k, e.id, undefined).then(setV)}>Take off</Button>}</div></div>
            </div>)))}
        </div>
      </>}
      {st.log.length > 0 && <Notice tone="warn">{st.log.map((w, i) => <span key={i}>{w}</span>)}</Notice>}
      {shotsN > 0 && <>
        <div className="row"><b className="small">Planned shots</b><span className="xs faint">{shotsN}</span><span className="sp" /><Button size="sm" kind="quiet" onClick={() => tickAll(v)}>All</Button><Button size="sm" kind="quiet" onClick={() => setTick(new Set())}>None</Button>
          <Button size="sm" kind="primary" icon="plus" disabled={!tick.size} onClick={() => void add()}>Add {tick.size} to the story</Button></div>
        <div className="spShots">
          {v.scenes.map((sc) => { const list = st.shots[sc.id]?.shots ?? []; if (!list.length) return null; const keys = list.map((_, i) => `${sc.id}:${i}`).filter((k) => !v.added[k]); const on = keys.length > 0 && keys.every((k) => tick.has(k)); return (
            <div key={sc.id}>
              <label className="spScene"><input type="checkbox" checked={on} disabled={!keys.length} onChange={(e) => toggle(keys, e.target.checked)} /><b>{sc.heading}</b><span className="xs faint">{list.length}</span></label>
              {(() => { const ws = st.shots[sc.id]!.warnings.filter((w) => !list.some((b) => b.dialogue.some((d) => w.includes(`"${d.line}"`)))); return ws.length > 0 && <Notice tone="warn">{ws.map((w, n) => <span key={n}>{w}</span>)}</Notice>; })()}
              {list.map((b, i) => { const key = `${sc.id}:${i}`, inStory = !!v.added[key]; return (
                <div key={key} className={'spShot' + (inStory ? ' done' : '')}>
                  <input type="checkbox" aria-label={`Shot ${i + 1}`} checked={inStory || tick.has(key)} disabled={inStory} onChange={(e) => toggle([key], e.target.checked)} />
                  <div className="tx"><div className="row"><b className="xs">{i + 1}</b><span className="xs faint">{b.framing.replace(/-/g, ' ')} · {b.move.replace(/-/g, ' ')} · {b.seconds} s{b.continues ? ' · continues' : ''}{b.beats && b.beats.length > 1 ? ` · ${b.beats.length} moments` : ''}</span><span className="sp" />{!inStory && <Button size="sm" kind="quiet" title="Add a spoken line to this shot" onClick={() => void addLine(sc.id, i)}>+ line</Button>}{inStory && <Chip tone="ok" icon="check">in the story</Chip>}</div>
                    {b.beats && b.beats.length > 1 ? b.beats.map((x, n) => <div key={n} className="small">{x.action}</div>)
                      : <><Txt label={`What happens in shot ${i + 1}`} value={b.action} onSave={(x) => void setShot(sc.id, i, { action: x })} /></>}{lines(sc.id, i)}</div>
                </div>); })}
            </div>); })}
        </div>
      </>}
    </div>
  );
}
