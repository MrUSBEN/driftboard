/* Add any ComfyUI workflow: choose it, see what the app found in it, decide what the form shows (and how it is named and ordered), save, try it. */
import { useContext, useEffect, useMemo, useState } from 'react';
import { C, api, type Slot } from './shared.tsx';
import { SlotField } from './SlotField.tsx';
import { confirmUser } from './Ask.tsx';
import { Icon, type IconName } from './ui/Icon.tsx';
import { Button, IconButton, Notice, Seg, Spinner, Toggle, InfoTip } from './ui/ui.tsx';
import type { Candidate, FormField, MissingFile } from '@driftboard/profiles/src/import.ts';
import { addSave, plainPrompt, swapFile } from '@driftboard/profiles/src/translate.ts';
import type { WorkflowRead } from '../main/workflows.ts';
import './workflowImport.css';

type Read = Extract<WorkflowRead, { ok: true }>;
export interface WorkflowImportReq { /** change this one of yours, or start a copy of a built-in one */ profileId?: string; copy?: boolean }
export const openWorkflowImport = (r: WorkflowImportReq = {}) => window.dispatchEvent(new CustomEvent('driftboard-workflow-import', { detail: r }));
export function WorkflowImportHost({ notify }: { notify: (m: string) => void }) {
  const [req, setReq] = useState<(WorkflowImportReq & { n: number }) | null>(null);
  useEffect(() => { let n = 0; const f = (e: Event) => setReq({ ...(e as CustomEvent<WorkflowImportReq>).detail, n: ++n }); window.addEventListener('driftboard-workflow-import', f); return () => window.removeEventListener('driftboard-workflow-import', f); }, []);
  return req ? <WorkflowImport key={req.n} req={req} notify={notify} onClose={() => setReq(null)} /> : null;
}

const ICON: Record<Candidate['type'], IconName> = { text: 'text', number: 'list', enum: 'list', boolean: 'check', image: 'image', video: 'video', audio: 'sound', image_list: 'image', size: 'fit', loras: 'chip' };
const TYPE: Record<Candidate['type'], string> = { text: 'Text', number: 'Number', enum: 'Choice', boolean: 'On / off', image: 'Picture', video: 'Clip', audio: 'Sound', image_list: 'Pictures (list)', size: 'Size', loras: 'LoRAs' };
/** What a field can be to the app. */
const ROLES: Partial<Record<Candidate['type'], [string, string][]>> = {
  text: [['', 'Just text'], ['prompt', 'The prompt'], ['negative_prompt', 'Negative prompt']],
  number: [['', 'Just a number'], ['seed', 'Seed'], ['duration', 'Length in seconds']],
  image: [['reference', 'A picture'], ['first_frame', 'First frame of the clip'], ['last_frame', 'Last frame of the clip']],
};
const isMedia = (c: Candidate) => c.type === 'image' || c.type === 'video' || c.type === 'audio';
const ONE: Record<string, { label: string; id: string }> = { prompt: { label: 'Prompt', id: 'prompt' }, negative_prompt: { label: 'Negative prompt', id: 'negative' }, seed: { label: 'Seed', id: 'seed' }, duration: { label: 'Seconds', id: 'seconds' } };
const idFor = (c: Candidate, used: Set<string>) => {
  const base = ONE[c.role ?? '']?.id ?? (c.type === 'loras' ? 'loras' : c.type === 'size' ? 'out_aspect' : (c.label || c.input).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'field');
  let id = base; for (let n = 2; used.has(id); n++) id = `${base}_${n}`; return id;
};

function WorkflowImport({ req, notify, onClose }: { req: WorkflowImportReq; notify: (m: string) => void; onClose: () => void }) {
  const { profiles } = useContext(C);
  const [read, setRead] = useState<Read | null>(null);
  const [busy, setBusy] = useState(''), [err, setErr] = useState('');
  const [list, setList] = useState<{ path: string; modified: number }[] | null>(null), [lq, setLq] = useState('');   // ComfyUI's own workflows
  const [paste, setPaste] = useState('');
  const [title, setTitle] = useState(''), [kind, setKind] = useState<'image' | 'video' | 'audio'>('image'), [output, setOutput] = useState('');
  const [guide, setGuide] = useState(''), [guides, setGuides] = useState<{ id: string; title: string }[]>([]);
  const [fields, setFields] = useState<FormField[]>([]);
  const [q, setQ] = useState(''), [open, setOpen] = useState<string | null>(null), [drag, setDrag] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [step, setStep] = useState<'setup' | 'check'>('setup'), [all, setAll] = useState(false);
  const editing = done ?? (req.profileId && !req.copy ? req.profileId : undefined);

  const take = (r: Read, f?: FormField[]) => {
    setRead(r); setErr(''); setStep('setup'); setTitle(r.name); setKind(r.detected.kind); setOutput(r.detected.outputs[0]?.node ?? '');
    const used = new Set<string>();
    setFields(f ?? r.detected.candidates.filter((c) => c.pick).map((c) => { const id = idFor(c, used); used.add(id); return { ...c, id, required: isMedia(c) ? !c.canSkip : undefined }; }));
  };
  useEffect(() => {
    void api.guides().then((g) => setGuides(g.map((x) => ({ id: x.id, title: x.title })))).catch(() => {});
    if (!req.profileId) { void api.workflowComfyList().then(setList).catch(() => setList([])); return; }
    setBusy('Reading the workflow…');
    void api.workflowOpen(req.profileId).then((r) => {
      setBusy(''); if (!r.ok) return setErr(r.error);
      take({ ok: true, name: r.name, graph: r.graph, warnings: r.warnings, detected: r.detected }, r.fields);
      setTitle(req.copy ? `${r.name} (mine)` : r.name); setKind(r.manifest.kind); setOutput(r.manifest.outputs[0]?.node ?? ''); setGuide(r.manifest.guide ?? '');
    });
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const get = async (label: string, f: () => Promise<WorkflowRead | { ok: false; error: string; cancelled?: boolean }>) => { setBusy(label); setErr(''); try { const r = await f(); if (r.ok) take(r); else if (r.error) setErr(r.error); } catch (e) { setErr((e as Error).message); } setBusy(''); };

  const byKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const useFile = (f: MissingFile, value: string) => {
    if (!read) return;
    setRead({ ...read, graph: swapFile(read.graph, f, value), detected: { ...read.detected, noFiles: read.detected.noFiles.filter((x) => x !== f) } });
  };
  /* the swap is read again from the start, so the form fits the changed workflow; it can be taken back */
  const [beforeSwap, setBeforeSwap] = useState<{ read: Read; fields: FormField[] } | null>(null);
  const useBox = async (node: string) => {
    if (!read) return; const was = { read, fields }, name = title;
    setBusy('Reading the workflow…'); setErr('');
    const r = await api.workflowText(JSON.stringify(plainPrompt(read.graph, node))).catch((e: Error) => ({ ok: false as const, error: e.message }));
    setBusy(''); if (!r.ok) return setErr(r.error);
    take({ ...r, name, notes: was.read.notes }); setBeforeSwap(was);
  };
  const useSave = async (i: number) => {
    if (!read) return; const at = read.detected.saves[i]!, name = title, notes = read.notes;
    setBusy('Reading the workflow…'); setErr('');
    const r = await api.workflowText(JSON.stringify(addSave(read.graph, at).graph)).catch((e: Error) => ({ ok: false as const, error: e.message }));
    setBusy(''); if (!r.ok) return setErr(r.error);
    take({ ...r, name, notes, warnings: read.warnings });
  };
  const undoBox = () => { if (!beforeSwap) return; setRead(beforeSwap.read); setFields(beforeSwap.fields); setBeforeSwap(null); };
  const noResult = !!read && !read.detected.outputs.length;
  const toggle = (c: Candidate) => setFields((l) => { if (l.some((f) => f.key === c.key)) return l.filter((f) => f.key !== c.key); return [...l, { ...c, id: idFor(c, new Set(l.map((f) => f.id))), required: isMedia(c) ? !c.canSkip : undefined }]; });
  const patch = (key: string, p: Partial<FormField>) => setFields((l) => l.map((f) => (f.key === key ? { ...f, ...p } : f)));
  const swap = (i: number, j: number) => setFields((l) => { const c = [...l]; [c[i], c[j]] = [c[j]!, c[i]!]; return c; });
  /** Make a field the prompt, the seed, ...: there is one of each, so the one before steps back. */
  const setRole = (f: FormField, role: string) => setFields((l) => {
    const used = new Set(l.map((x) => x.id));
    return l.map((x) => {
      if (x.key !== f.key) { if (!role || role === 'reference' || x.role !== role) return x; const c = { ...x, role: undefined, frames: undefined }; return { ...c, label: x.label === ONE[role]?.label ? x.input : x.label, id: x.id === ONE[role]?.id ? idFor({ ...c, label: x.input + ' 2' }, used) : x.id }; }
      const one = ONE[role];
      return { ...x, role: role || undefined, ...(one ? { label: one.label, id: one.id } : {}), ...(role === 'prompt' ? { advanced: undefined } : {}), frames: role === 'duration' ? x.frames ?? (x.integer ? { fps: 24, step: 1, offset: 0 } : undefined) : undefined };
    });
  });
  /** A field as the form will draw it. */
  const slotLike = (f: FormField): Slot => ({ id: f.id, label: f.label, type: f.type, bind: [], options: f.options, default: f.default, wfDefault: f.type === 'number' && f.frames ? Math.round((Number(f.value) / f.frames.fps) * 10) / 10 : f.value } as unknown as Slot);

  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setTested(null), [fields, output, read]);
  const test = async () => {
    if (!read) return; setErr(''); setTested(null); setBusy('Test run in ComfyUI…');
    const r = await api.workflowTest({ title, kind, output, outputType: read.detected.outputs.find((o) => o.node === output)?.type ?? kind, fields, graph: read.graph }).catch((e: Error) => ({ ok: false as const, error: e.message }));
    setBusy(''); setTested(r.ok ? { ok: true, text: `Test run passed in ${r.seconds} s.` } : { ok: false, text: r.error });
  };
  const save = async () => {
    if (!read) return; setErr('');
    const ot = read.detected.outputs.find((o) => o.node === output)?.type ?? kind;
    const ids = fields.map((f) => f.id), dup = ids.find((x, i) => ids.indexOf(x) !== i); if (dup) return setErr(`Two fields share the id "${dup}": rename one.`);
    if (!output) return setErr('Choose which node gives the result.');
    const open = checks.filter((c) => c.state !== 'ok').map((c) => c.text);
    if (open.length && !(await confirmUser('Save before every check passes?', open.join(' · '), 'Save anyway'))) return;
    setBusy('Saving…'); const r = await api.workflowSave({ id: editing, title, kind, output, outputType: ot, fields, graph: read.graph, guide: guide || undefined }, req.profileId); setBusy('');
    if (!r.ok) return setErr(r.error);
    window.dispatchEvent(new Event('driftboard-profiles')); setDone(r.id); setShowDone(true); notify(`“${title}” is saved: it is in every model list now.`);
  };
  const [showDone, setShowDone] = useState(false);
  const groups = useMemo(() => {
    const words = q.toLowerCase().split(' ').filter(Boolean), m = new Map<string, Candidate[]>();
    for (const c of read?.detected.candidates ?? []) { const h = `${c.label} ${c.nodeTitle} ${c.input} ${String(c.value ?? '')}`.toLowerCase(); if (!words.every((w) => h.includes(w))) continue; (m.get(c.node) ?? m.set(c.node, []).get(c.node)!).push(c); }
    return [...m].sort((a, b) => Number(b[1].some((c) => c.pick)) - Number(a[1].some((c) => c.pick)));
  }, [q, read]);
  const noFile = read?.detected.noFiles ?? [];
  const ready = !!done && profiles.some((p) => p.id === done);
  /* what stands between this and a form that works, each with what to do about it */
  const ids = fields.map((f) => f.id), twice = ids.find((x, i) => ids.indexOf(x) !== i);
  const checks: { state: 'ok' | 'warn' | 'bad' | 'todo'; text: string; next?: string; lines?: string[] }[] = !read ? [] : [
    read.detected.missing.length ? { state: 'bad', text: 'Nodes are missing from your ComfyUI', next: `Install them, then open this again: ${read.detected.missing.join(', ')}` } : { state: 'ok', text: 'ComfyUI has every node' },
    noFile.length ? { state: 'bad', text: 'Files are missing from your ComfyUI', next: 'Go back and choose what to use instead.', lines: noFile.map((f) => f.value) } : { state: 'ok', text: 'Every model file is there' },
    output ? { state: 'ok', text: 'A result node is chosen' } : { state: 'bad', text: 'No result node', next: 'Go back and choose one, or add a save node.' },
    ...(read.detected.loop ? [{ state: 'warn' as const, text: 'The workflow runs in a loop', next: 'Import one that makes a single result.' }] : []),
    !fields.length ? { state: 'bad', text: 'The form is empty', next: 'Go back and tick at least one setting.' } : twice ? { state: 'bad', text: `Two fields share the id "${twice}"`, next: 'Go back and leave one out.' }
      : fields.some((f) => f.role === 'prompt') ? { state: 'ok', text: 'The form has a prompt box' } : { state: 'warn', text: 'No prompt box', next: 'If it should have one, go back and set a text field to “The prompt”.' },
    !tested ? { state: 'todo', text: 'Not tested yet', next: 'Test run does one generation in ComfyUI with a test picture.' }
      : tested.ok ? { state: 'ok', text: tested.text } : { state: 'bad', text: 'The test run failed', next: 'Go back to change the field it names, then test again.', lines: tested.text.replace(/^ComfyUI rejected the workflow: */, '').split('; ').filter(Boolean) },
  ];
  const noteLines = useMemo(() => (read?.notes ?? []).join('\n').split('\n').map((l) => l.trim()).filter(Boolean), [read]);
  /** the line of the author's notes that names this setting */
  const hint = (c: Candidate) => (c.input.length > 3 && !/^(image|text|value|model)$/.test(c.input) ? noteLines.find((l) => l.toLowerCase().includes(c.input.toLowerCase())) : undefined);
  const valueOf = (c: Candidate) => (c.type === 'size' ? (c.size!.picture ? 'from the picture' : c.size!.node || !c.size!.w ? 'size node' : `${c.size!.w}×${c.size!.h}`) : c.type === 'loras' ? 'add LoRAs here' : c.type === 'image_list' ? `up to ${c.grow!.max}` : String(c.value ?? ''));

  const settingsOf = (f: FormField) => (
    <div className="wfSet">
      <label className="field"><span className="lbl">Name in the form</span><input className="inp" value={f.label} onChange={(e) => patch(f.key, { label: e.target.value })} /></label>
      {ROLES[f.type] && <label className="field"><span className="lbl">What it is</span><select className="selc" value={f.role ?? (f.type === 'image' ? 'reference' : '')} onChange={(e) => setRole(f, e.target.value)}>{ROLES[f.type]!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
      {f.type === 'number' && f.role === 'duration' && <div className="row wrap"><Toggle on={!!f.frames} label="The node counts frames" onChange={(v) => patch(f.key, { frames: v ? { fps: 24, step: 1, offset: 0 } : undefined })} /><span className="small">The node counts frames</span>
        {f.frames && <><span className="xs faint">fps</span><input className="inp mono" type="number" style={{ width: 60 }} value={f.frames.fps} onChange={(e) => patch(f.key, { frames: { ...f.frames!, fps: Number(e.target.value) || 24 } })} />
          <span className="xs faint">frames =</span><input className="inp mono" type="number" min={1} style={{ width: 54 }} value={f.frames.step} onChange={(e) => patch(f.key, { frames: { ...f.frames!, step: Math.max(1, Math.round(Number(e.target.value) || 1)) } })} /><span className="xs faint">n +</span><input className="inp mono" type="number" min={0} style={{ width: 54 }} value={f.frames.offset} onChange={(e) => patch(f.key, { frames: { ...f.frames!, offset: Math.max(0, Math.round(Number(e.target.value) || 0)) } })} /></>}</div>}
      {f.type === 'number' && !f.frames && f.role !== 'seed' && <div className="row"><span className="lbl">From</span><input className="inp mono" type="number" style={{ width: 90 }} value={f.min ?? ''} onChange={(e) => patch(f.key, { min: e.target.value === '' ? undefined : Number(e.target.value) })} /><span className="lbl">to</span><input className="inp mono" type="number" style={{ width: 90 }} value={f.max ?? ''} onChange={(e) => patch(f.key, { max: e.target.value === '' ? undefined : Number(e.target.value) })} /></div>}
      {f.type === 'image_list' && <div className="row"><span className="lbl">At most</span><input className="inp mono" type="number" min={1} max={30} style={{ width: 70 }} value={f.max ?? f.grow!.max} onChange={(e) => patch(f.key, { max: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /><span className="xs faint">pictures (Picture 1, 2… in order)</span></div>}
      {isMedia(f) && <div className="row"><Toggle on={f.required !== false} label="Required" disabled={!f.canSkip} onChange={(v) => patch(f.key, { required: v })} /><span className="small">Required</span>{!f.canSkip && <span className="xs faint">the nodes that read it need it</span>}</div>}
      {['number', 'enum', 'boolean', 'text'].includes(f.type) && f.role !== 'prompt' && <div className="row"><Toggle on={!!f.advanced} label="Under Advanced" onChange={(v) => patch(f.key, { advanced: v || undefined })} /><span className="small">Under Advanced (default in Settings › ComfyUI)</span></div>}
      {f.type === 'size' && f.size && !f.size.node && !f.size.picture && <div className="row"><span className="lbl">Round to</span><select className="selc" style={{ width: 'auto' }} value={f.size.multiple} onChange={(e) => patch(f.key, { size: { ...f.size!, multiple: Number(e.target.value) } })}>{[8, 16, 32, 64].map((x) => <option key={x} value={x}>{x} px</option>)}</select></div>}
      <span className="mono xs faint">{f.nodeTitle} · {f.input || 'model'}{f.also?.length ? ` (+${f.also.length} more)` : ''} · id {f.id}</span>
    </div>
  );
  const previewOf = (f: FormField) => (f.type === 'text' ? <textarea className="ta" rows={2} readOnly value={String(f.value ?? '')} aria-label={f.label} />
    : ['number', 'enum', 'boolean'].includes(f.type) ? <div className="wfPrev"><SlotField slot={slotLike(f)} value={f.type === 'boolean' ? f.value : undefined} onChange={() => {}} options={f.options} /></div>
      : <span className="xs faint">{f.type === 'size' ? 'The size chooser' : f.type === 'loras' ? 'The LoRA card' : f.type === 'image_list' ? `Pictures, up to ${f.max ?? f.grow!.max}` : f.required === false ? 'Optional' : 'Required'}</span>);

  return (
    <div className="wfScreen" role="dialog" aria-label="Add a ComfyUI workflow" onDragOver={(e) => { if (!read) e.preventDefault(); }} onDrop={(e) => { if (read) return; e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void get('Reading the file…', () => api.workflowFile(api.pathFor(f))); }}>
      <header className="wfHead"><Icon name="chip" /><h2>{editing ? 'Change a workflow' : req.copy ? 'Your copy of a workflow' : 'Add a ComfyUI workflow'}</h2>
        {!showDone && <ol className="wfSteps" aria-label="Steps">{['Pick', 'Set up', 'Test and save'].map((n, i) => <li key={n} className={i === (!read ? 0 : step === 'setup' ? 1 : 2) ? 'on' : ''} aria-current={i === (!read ? 0 : step === 'setup' ? 1 : 2) ? 'step' : undefined}>{i + 1} {n}</li>)}</ol>}<span className="sp" />
        {read && !showDone && step === 'setup' && !req.profileId && <Button size="sm" kind="quiet" icon="back" onClick={() => { setRead(null); setErr(''); setDone(null); setBeforeSwap(null); }}>Choose another</Button>}
        {read && !showDone && step === 'setup' && <Button kind="primary" disabled={!!busy || noResult} onClick={() => setStep('check')}>Next</Button>}
        {read && !showDone && step === 'check' && <><Button kind="quiet" icon="back" onClick={() => setStep('setup')}>Back</Button>
          <Button icon="create" disabled={!!busy || !output || noResult} title="Run it once in ComfyUI with a test picture" onClick={() => void test()}>Test run</Button>
          <Button kind="primary" icon="check" disabled={!!busy || noResult} onClick={() => void save()}>Save workflow</Button></>}
        <Button kind="quiet" onClick={onClose}>Close</Button></header>
      {err && <div style={{ padding: '8px 14px 0' }}><Notice tone="bad">{err}</Notice></div>}
      {busy && <div className="row" style={{ padding: '10px 16px' }}><Spinner /><span className="small">{busy}</span></div>}
      {showDone ? (
        <div className="wfDone"><Icon name="check" size={34} /><b>“{title}” is ready</b><span className="dim">It is in the model lists (Create, Batch; picture models that take a picture also in Edit area and Prepare). Its defaults and LoRAs are in Settings › ComfyUI.</span>
          <div className="row"><Button kind="primary" icon="create" disabled={!ready} onClick={() => { window.dispatchEvent(new CustomEvent('driftboard-open-profile', { detail: done })); onClose(); }}>Try it in Create</Button><Button onClick={() => setShowDone(false)}>Change it more</Button></div></div>
      ) : !read ? (
        !req.profileId && <div className="wfPick">
          <div className="card"><h3>From a file <InfoTip>A workflow saved in ComfyUI (Export or Export (API)), or a picture or clip ComfyUI made: the workflow is stored inside it. You can also drop the file here.</InfoTip></h3>
            <Button icon="import" onClick={() => void get('Reading the file…', api.workflowPick)}>Choose a file…</Button></div>
          <div className="card"><h3>From your ComfyUI</h3><span className="small dim">The workflows saved in the running ComfyUI.</span>
            {list === null ? <Spinner /> : list.length ? <><input className="inp" placeholder="Search" aria-label="Search ComfyUI workflows" value={lq} onChange={(e) => setLq(e.target.value)} /><div className="wfList">{list.filter((x) => x.path.toLowerCase().includes(lq.toLowerCase())).map((x) => <button key={x.path} type="button" className="mi" onClick={() => void get('Reading the workflow…', () => api.workflowComfy(x.path))}><span className="mt">{x.path.replace(/[.]json$/i, '')}</span><span className="xs faint">{x.modified ? new Date(x.modified).toLocaleDateString() : ''}</span></button>)}</div></> : <span className="xs faint">None found (is ComfyUI running?).</span>}</div>
          <div className="card"><h3>Paste</h3><textarea className="ta mono" rows={5} value={paste} placeholder="Workflow JSON" aria-label="Workflow JSON" onChange={(e) => setPaste(e.target.value)} /><Button disabled={!paste.trim()} onClick={() => void get('Reading…', () => api.workflowText(paste))}>Use this</Button></div>
        </div>
      ) : step === 'check' ? (
        <ul className="wfChecks">{checks.map((c) => <li key={c.text} className={c.state}><Icon name={c.state === 'ok' ? 'check' : c.state === 'bad' ? 'x' : 'info'} size={15} /><div><b>{c.text}</b>{c.next && <div className="dim small">{c.next}</div>}{c.lines?.map((l) => <div key={l} className="mono xs">{l}</div>)}</div></li>)}</ul>
      ) : (
        <div className="wfMain">
          <section className="wfCol">
            <div className="wfTop">
              <label className="field"><span className="lbl">Name</span><input className="inp" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              <div className="row wrap"><span className="lbl">Makes</span><Seg size="sm" label="Makes" value={kind} onChange={setKind} options={[{ value: 'image', label: 'Pictures', icon: 'image' }, { value: 'video', label: 'Clips', icon: 'video' }, { value: 'audio', label: 'Sound', icon: 'sound' }]} />
                <span className="lbl">Result from</span><select className="selc" style={{ width: 'auto', maxWidth: 240 }} aria-label="Result from" value={output} onChange={(e) => { setOutput(e.target.value); const t = read.detected.outputs.find((o) => o.node === e.target.value)?.type; if (t) setKind(t); }}>{read.detected.outputs.map((o) => <option key={o.node} value={o.node}>{o.title} · {o.type} (node {o.node})</option>)}{!read.detected.outputs.length && <option value="">no output node found</option>}</select></div>
              <label className="row"><span className="lbl" title="How the LLM writes prompts for this model (Enhance)">Prompt guide</span><select className="selc" style={{ width: 'auto' }} value={guide} onChange={(e) => setGuide(e.target.value)}><option value="">none</option>{guides.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</select></label>
              {read.warnings.some((w) => w.startsWith('“')) && <Notice tone="warn">{read.warnings.filter((w) => w.startsWith('“')).map((w) => <span key={w}>{w}</span>)}</Notice>}
              {noResult && !read.detected.saves.length && <Notice tone="bad">This workflow makes no picture, clip or sound, so there is no form for it.</Notice>}
              {noResult && read.detected.saves.length > 0 && <Notice tone="warn">Nothing saves a result.{read.detected.saves.slice(0, 3).map((o, i) => <div key={o.from.join()}><Button size="sm" disabled={!!busy} onClick={() => void useSave(i)}>Save the {o.type} of “{o.title}”</Button></div>)}<InfoTip>Adds ComfyUI's own save node in the app's copy only. Test run checks it.</InfoTip></Notice>}
              {read.detected.writers.map((w) => <Notice key={w.node} tone="warn">“{w.title}” needs an LLM server to write the prompt. <Button size="sm" disabled={!!busy} onClick={() => void useBox(w.node)}>Use a plain prompt box</Button> <InfoTip>Puts ComfyUI's own text box in its place, in the app's copy only. What you type goes to the model as written; Enhance can still rewrite it.</InfoTip></Notice>)}
              {beforeSwap && <Notice>A plain prompt box is used instead of the LLM node. <Button size="sm" kind="quiet" onClick={undoBox}>Put it back</Button></Notice>}
              {read.detected.loop && <Notice tone="warn">This workflow runs in a loop. Import one that makes a single result; Batch repeats it for you.</Notice>}
              {read.warnings.some((w) => w.startsWith('LoRA not')) && <Notice>{read.warnings.filter((w) => w.startsWith('LoRA not')).map((w) => <div key={w}>{w}</div>)}</Notice>}
              {noFile.length > 0 && <Notice tone="warn">Not in your ComfyUI. Choose what to use instead:
                {noFile.map((f) => <label key={f.node + f.input} className="field"><span className="lbl">{f.title}: {f.value}</span><select className="selc" value="" onChange={(e) => useFile(f, e.target.value)}><option value="">choose a file…</option>{f.options.filter((o) => o !== 'None').map((o) => <option key={o} value={o}>{o}</option>)}</select></label>)}</Notice>}
              {read.detected.missing.length > 0 && <Notice tone="warn">Your ComfyUI does not have these nodes, so it cannot run yet: {read.detected.missing.join(', ')}. Install them, then open this again.</Notice>}
            </div>
            {noteLines.length > 0 && <details className="wfNotes"><summary className="small">Notes in the workflow</summary><div className="small">{noteLines.map((l, i) => <div key={i}>{l}</div>)}</div></details>}
            <div className="row"><Button size="sm" kind="quiet" icon={all ? 'chev' : 'plus'} aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Hide' : 'Advanced: all settings'}</Button></div>
            {all && <><div className="row"><b className="small">Everything in the workflow</b><span className="xs faint">tick what the form should show</span><span className="sp" /><input className="inp" style={{ width: 170 }} placeholder="Search" aria-label="Search the workflow" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <div className="wfCands">
              {groups.map(([k, cs]) => <div key={k} className="wfNode"><div className="wfNodeH">{cs[0]!.nodeTitle}<span className="mono xs faint">{read.graph[cs[0]!.node]?.class_type}</span></div>
                {cs.map((c) => <label key={c.key} className={'wfCand' + (byKey.has(c.key) ? ' on' : '')}><input type="checkbox" checked={byKey.has(c.key)} onChange={() => toggle(c)} /><Icon name={ICON[c.type]} size={13} /><span className="nm">{c.label}</span>{c.role && <span className="chip">{c.role.replace(/_/g, ' ')}</span>}{hint(c) && <span className="chip" title={hint(c)}>in notes</span>}<span className="v mono" title={String(c.value ?? '')}>{valueOf(c)}</span></label>)}</div>)}
              {!groups.length && <span className="xs faint">Nothing matches.</span>}
            </div></>}
          </section>
          <section className="wfCol form">
            <div className="row"><b className="small">The form</b><span className="xs faint">drag to order · click a field to set it up</span></div>
            <div className="wfForm">
              {fields.map((f, i) => (
                <div key={f.key} className={'wfField' + (open === f.key ? ' open' : '')} draggable={open !== f.key} onDragStart={() => setDrag(i)} onDragOver={(e) => { if (drag !== null) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (drag === null || drag === i) return; setFields((l) => { const c = [...l]; const [x] = c.splice(drag, 1); c.splice(i, 0, x!); return c; }); setDrag(null); }}>
                  <div className="wfFieldH"><Icon name="grip" size={13} /><Icon name={ICON[f.type]} size={13} /><button type="button" className="linkBtn nm" onClick={() => setOpen(open === f.key ? null : f.key)}>{f.label || f.id}</button><span className="xs faint">{TYPE[f.type]}{f.advanced ? ' · advanced' : ''}{f.role ? ` · ${f.role.replace(/_/g, ' ')}` : ''}</span>{f.why && <InfoTip>{f.why}</InfoTip>}<span className="sp" />
                    <IconButton size="sm" icon="up" label="Move up" disabled={i === 0} onClick={() => swap(i, i - 1)} /><IconButton size="sm" icon="chev" label="Move down" disabled={i === fields.length - 1} onClick={() => swap(i, i + 1)} /><IconButton size="sm" icon={open === f.key ? 'check' : 'pencil'} label={open === f.key ? 'Done' : 'Set up'} onClick={() => setOpen(open === f.key ? null : f.key)} /><IconButton size="sm" icon="x" label="Leave out of the form" onClick={() => setFields((l) => l.filter((x) => x.key !== f.key))} /></div>
                  {open === f.key ? settingsOf(f) : previewOf(f)}
                </div>
              ))}
              {!fields.length && <span className="xs faint">Nothing ticked yet.</span>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
