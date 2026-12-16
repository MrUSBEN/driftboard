import { useContext, useEffect, useRef, useState } from 'react';
import { C, api, autoAssign, imageSlots, thumbUrl, valuesOfDraft, type Draft, type Manifest } from './shared.tsx';
import { MPS, resolveSize, sizeInfo, withSize } from './size.tsx';
import { PREP_MPS } from './sizeCalc.ts';
import { openEdit } from './sketch/docs.ts';
import { aiModels } from './sketch/ai.ts';
import { MentionBox, resolveMentions } from './MentionBox.tsx';
import { AddSource } from './AddSource.tsx';
import { Icon } from './ui/Icon.tsx';
import { Button, Notice, Popover, Spinner, Tile, InfoTip } from './ui/ui.tsx';
import { TrimDialog } from './MediaDialogs.tsx';
import { openUpscale } from './UpscaleDialog.tsx';
import type { MediaOp } from '@driftboard/media';

const VID_MPS = [0.1, 0.25, 0.5, 1, 2];

/** "1024×576 · 0.59 MP" for a picture's size, or '' when it is not known. */
export const sizeText = (a?: { width: number | null; height: number | null }) => (a?.width && a.height ? `${a.width}×${a.height} · ${((a.width * a.height) / 1e6).toFixed(2)} MP` : '');

/** What the image model is asked to do by default when a picture is enhanced; the form lets you change it, and your change is remembered. */
export const ENHANCE_PROMPT = 'Make the image high resolution: restore sharp fine detail, clean lines and crisp textures. Keep the composition, the people, their clothes, the colours and the light exactly the same.';
export const loadPrompt = () => { try { return localStorage.getItem('driftboard.enhancePrompt') || ENHANCE_PROMPT; } catch { return ENHANCE_PROMPT; } };

/** The edit model Prepare and the Batch upscale use: your last pick, else the first installed. */
export function useEditModel(profiles: Manifest[]) {
  const [id, setId] = useState(() => { try { return localStorage.getItem('driftboard.editModel') ?? ''; } catch { return ''; } });
  const models = aiModels(profiles);
  return { models, editor: models.find((m) => m.id === id) ?? models[0], pick: (v: string) => { setId(v); try { localStorage.setItem('driftboard.editModel', v); } catch { /* ignore */ } } };
}

/** Shown only when there is a choice. */
export function EditModelRow({ models, editor, pick, disabled }: ReturnType<typeof useEditModel> & { disabled?: boolean }) {
  if (models.length < 2) return null;
  return <label className="field"><span className="lbl">Model</span><select className="selc" disabled={disabled} value={editor?.id} onChange={(e) => pick(e.target.value)}>{models.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>;
}

/** What to send the edit model to redo one picture at a size. */
export function editValues(editor: Manifest, assetId: string, prompt: string, size: { w: number; h: number } | null) {
  const text = resolveMentions(prompt, () => '<Picture 1>', () => undefined);
  const d: Draft = { profileId: editor.id, values: { prompt: text }, inputs: autoAssign(editor, [assetId]), title: 'Enhance picture' };
  let values = valuesOfDraft(editor, d); delete values.__match; delete values.__size; delete values.__action;
  // one picture in: let the model see all of it
  const det = editor.slots.find((s) => s.type === 'enum' && s.numbers && Object.values(s.numbers).includes('long_side'));
  if (det && det.type === 'enum') values[det.id] = Object.keys(det.numbers!).find((k) => det.numbers![k] === 'long_side');
  if (sizeInfo(editor).ok && size) values = withSize(values, size);
  values.seed = Math.floor(Math.random() * 2 ** 31);
  return values;
}

/**
 * The "prepare this input" button every picture input has (Create, Story shots, Assistant attachments, Storyboard...):
 * shows the real size, resizes to a chosen size, enhances with the edit model, or swaps in another picture.
 * The original asset is never changed: every option makes a new asset and calls onReplace with it.
 * `targetMp` (the size the generation will run at) marks inputs that are smaller than that.
 */
export function PrepInput({ id, onReplace, selected, targetMp }: { id: string; onReplace: (newId: string) => void; selected?: string[]; targetMp?: number }) {
  const { assets, profiles } = useContext(C);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [form, setForm] = useState(false);
  const [prompt, setPrompt] = useState(loadPrompt);
  const [out, setOut] = useState<{ mp?: number; custom?: { w: number; h: number } }>({});   // empty = the same size as the input
  const [job, setJob] = useState<string | null>(null);
  const alive = useRef(true);
  const ghost = useRef<HTMLSpanElement>(null);
  const edit = useEditModel(profiles);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [trim, setTrim] = useState(false);
  const [speed, setSpeed] = useState('1');
  const a = assets.get(id);
  if (!a || (a.kind !== 'image' && a.kind !== 'video' && a.kind !== 'audio')) return null;
  if (a.kind !== 'image') {
    // video and sound: trim, resize (video) or change the speed (sound). Every option makes a new asset; the original stays.
    const isAudio = a.kind === 'audio';
    const run = async (op: MediaOp, label: string) => {
      setBusy(label); setErr('');
      const r = await api.mediaEdit(id, op);
      setBusy('');
      if (r.ok) { setAnchor(null); onReplace(r.assetId); } else setErr(r.error);
    };
    const vmp = a.width && a.height ? (a.width * a.height) / 1e6 : 0;
    const vr = a.width && a.height ? a.width / a.height : 16 / 9;
    const dur = (a.duration_ms ?? 0) / 1000;
    const sp = Number(speed);
    return (
      <span className="prep" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="prepB" aria-haspopup="dialog" aria-expanded={!!anchor} title={`Prepare this ${isAudio ? 'sound' : 'clip'}: trim${isAudio ? ', speed' : ', resize'}`} onClick={(e) => { setAnchor(anchor ? null : e.currentTarget); setErr(''); }}><Icon name="prep" size={10} />Prepare</button>
        {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={340}>
          <div className="row" style={{ alignItems: 'flex-start' }}><Tile src={isAudio ? undefined : thumbUrl(id)} kind={isAudio ? 'audio' : 'image'} style={{ width: 84 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><h4>Prepare {isAudio ? 'sound' : 'clip'}</h4><span className="mono xs">{[!isAudio && vmp ? sizeText(a) : '', dur ? `${dur.toFixed(2)} s` : ''].filter(Boolean).join(' · ') || 'details unknown'}</span></div></div>
          <Button size="sm" icon="trim" style={{ justifyContent: 'flex-start' }} disabled={!!busy || !dur} onClick={() => setTrim(true)}>Trim…</Button>
          {isAudio ? <>
            <span className="lbl">Speed (a new sound; pitch stays)</span>
            <div className="row wrap">{[0.5, 0.75, 1.25, 1.5, 2].map((x) => <Button key={x} size="sm" disabled={!!busy} onClick={() => void run({ op: 'speed', factor: x }, `Speed ×${x}…`)}>×{x}</Button>)}</div>
            <div className="row"><span className="xs faint">Custom ×</span>
              <input className="inp mono" type="number" min={0.25} max={4} step={0.05} style={{ width: 76 }} aria-label="Speed" value={speed} onChange={(e) => setSpeed(e.target.value)} />
              <Button size="sm" disabled={!!busy || !(sp >= 0.25 && sp <= 4) || sp === 1} onClick={() => void run({ op: 'speed', factor: sp }, `Speed ×${sp}…`)}>Change speed</Button></div>
            {dur > 0 && sp >= 0.25 && sp <= 4 && sp !== 1 && <span className="xs faint mono">{'→'} {(dur / sp).toFixed(2)} s</span>}
          </> : <>
            <span className="lbl">Resize (a new clip; the original stays)</span>
            <div className="row wrap">{VID_MPS.map((x) => <Button key={x} size="sm" disabled={!!busy || !(vmp > 0) || Math.abs(x - vmp) / vmp < 0.03} title={x < vmp ? `Scale down to about ${x} MP` : `Upscale to about ${x} MP`} onClick={() => void run(x < vmp ? { op: 'resize', scale: Math.sqrt(x / vmp) } : { op: 'upscale', toMp: x }, `Resizing to ${x} MP…`)}>{x} MP{x === targetMp ? ' (target)' : ''}</Button>)}</div>
            <CustomSize ratio={vr} step={2} disabled={!!busy} go={(w, h) => void run({ op: 'resize', width: w, height: h }, `Resizing to ${w}×${h}…`)} />
            <span className="xs faint">Plain resize (Lanczos). The sound is kept.</span>
            <Button size="sm" icon="upscale" style={{ justifyContent: 'flex-start' }} disabled={!!busy} title="RTX, SeedVR2 or ESRGAN. The new clip replaces this one here when it is done" onClick={() => { setAnchor(null); openUpscale(a, undefined, onReplace); }}>Upscale with AI…</Button>
          </>}
          {busy && <div className="row"><Spinner /><span className="small">{busy}</span></div>}
          {err && <Notice tone="bad">{err}</Notice>}
        </Popover>}
        {trim && <TrimDialog asset={a} onCancel={() => setTrim(false)} onOk={(st, en) => { setTrim(false); void run({ op: 'trim', start: st, end: en }, 'Trimming…'); }} />}
      </span>
    );
  }
  const mp = a.width && a.height ? (a.width * a.height) / 1e6 : 0;
  const small = !!targetMp && mp > 0 && mp < targetMp * 0.9;
  const editor = edit.editor;
  const step = editor ? sizeInfo(editor).step : 8;
  const ratio = a.width && a.height ? a.width / a.height : 1;
  /** A new picture at about `toMp` megapixels (ratio kept) or at an exact size: plain resize (Lanczos). */
  const resize = async (to: { mp?: number; w?: number; h?: number }) => {
    const label = to.mp ? `${to.mp} MP` : `${to.w}×${to.h}`;
    setBusy(`Resizing to ${label}…`); setErr('');
    const k = to.mp ? Math.sqrt(to.mp / mp) : 1;
    const r = await api.mediaEdit(id, to.mp ? (k < 1 ? { op: 'resize', scale: k } : { op: 'upscale', toMp: to.mp }) : { op: 'resize', width: to.w, height: to.h });
    setBusy('');
    if (r.ok) { setAnchor(null); onReplace(r.assetId); } else setErr(r.error);
  };
  /** What the enhanced picture will measure. */
  const outSize = (() => { try { return resolveSize(out.custom ? { purpose: 'custom', ...out.custom } : out.mp ? { purpose: 'match', mp: out.mp } : { purpose: 'same' }, { aspect: '16:9', mp: 1, seconds: 5 }, a, step); } catch { return null; } })();
  /** Run the image-edit model on this picture with the (editable) prompt and wait for its result, which replaces the picture. */
  const enhance = async () => {
    if (!editor) return;
    setErr(''); try { localStorage.setItem('driftboard.enhancePrompt', prompt); } catch { /* ignore */ }
    const values = editValues(editor, id, prompt, outSize);
    setBusy('Enhancing with the edit model…');
    const r = await api.generate(editor.id, values, undefined, undefined, { ignoreWarnings: true });
    if (!r.ok) { setBusy(''); return setErr(r.error); }
    setJob(r.job.id);
    const off = api.onJob((j) => {
      if (j.id !== r.job.id) return;
      if (j.status === 'done' && j.outputs[0]) { off(); setBusy(''); setJob(null); if (alive.current) { setForm(false); setAnchor(null); } onReplace(j.outputs[0].assetId); }
      else if (j.status === 'failed' || j.status === 'cancelled') { off(); setBusy(''); setJob(null); if (alive.current) setErr(j.error || 'The edit did not finish.'); }
    });
  };
  const sizes = [...new Set([...PREP_MPS, ...(targetMp && !PREP_MPS.some((x) => Math.abs(x - targetMp) / x < 0.04) ? [Math.round(targetMp * 100) / 100] : [])])].sort((x, y) => x - y);
  return (
    <span className="prep" onClick={(e) => e.stopPropagation()}>
      <button type="button" className={`prepB${small ? ' small' : ''}`} aria-haspopup="dialog" aria-expanded={!!anchor} title={small ? `${sizeText(a)}: smaller than the ${targetMp} MP this runs at. Click to enhance or resize.` : `${sizeText(a)}. Prepare this input: enhance, resize, replace`} onClick={(e) => { setAnchor(anchor ? null : e.currentTarget); setErr(''); }}><Icon name="prep" size={10} />{small ? 'small' : 'Prepare'}</button>
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={360}>
        <div className="row" style={{ alignItems: 'flex-start' }}><Tile src={thumbUrl(id)} style={{ width: 84 }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><h4>Prepare input <InfoTip>The original stays. The new picture is saved in the Library and takes its place here.</InfoTip></h4><span className="mono xs">{sizeText(a) || 'size unknown'}</span>
            {targetMp ? (small ? <span className="xs" style={{ color: 'var(--warn)' }}>smaller than the {targetMp} MP this runs at</span> : mp > targetMp * 1.5 ? <span className="xs faint">bigger than the {targetMp} MP this runs at <InfoTip>Scaled when it runs; scale it down here to keep a smaller copy.</InfoTip></span> : <span className="xs faint">fits the {targetMp} MP this runs at</span>) : null}</div></div>
        <Button size="sm" icon="wand" style={{ justifyContent: 'flex-start' }} disabled={!editor} on={form} title={editor ? 'Sharpen, add detail or change the picture with the edit model, using the prompt below. The result replaces it here' : 'No image-edit workflow is installed'} onClick={() => setForm((f) => !f)}>Enhance with the edit model…</Button>
        {form && editor && <div className="prepForm">
          <EditModelRow {...edit} disabled={!!busy} />
          <span className="lbl">What to do with the picture{edit.models.length < 2 ? ` (${editor.title})` : ''}</span>
          <MentionBox live rows={4} place="form" disabled={!!busy} value={prompt} cands={[{ id, asset: id, label: 'This picture', n: 1 }]} known={{ [id]: { asset: id, label: 'This picture' } }} placeholder="Describe the change. Type @ to point at the picture." onSave={setPrompt} />
          <SizeRow label="Result size" ratio={ratio} step={step} value={out} onChange={setOut} disabled={!!busy} />
          {outSize && <span className="xs faint mono">{'→'} {outSize.w}×{outSize.h} · {outSize.mp.toFixed(2)} MP</span>}
          <div className="row wrap">
            <Button size="sm" kind="primary" disabled={!!busy || !prompt.trim()} onClick={() => void enhance()}>Make the new picture</Button>
            <Button size="sm" kind="quiet" disabled={!!busy || prompt === ENHANCE_PROMPT} onClick={() => setPrompt(ENHANCE_PROMPT)}>Back to the default prompt</Button>
            {job && <Button size="sm" kind="quiet" onClick={() => void api.cancel(job)}>Cancel</Button>}
          </div>
        </div>}
        <Button size="sm" icon="brush" style={{ justifyContent: 'flex-start' }} disabled={!editor} title="Draw on it, cut out, change a part with AI. Use in place puts the result here" onClick={() => { setAnchor(null); openEdit([id], onReplace); }}>Edit this picture…</Button>
        <span className="lbl">Resize only (a new picture; the original stays)</span>
        <div className="row wrap">{sizes.map((x) => <Button key={x} size="sm" disabled={!!busy || !(mp > 0) || Math.abs(x - mp) / mp < 0.03} title={mp > 0 && x < mp ? `Scale down to about ${x} MP` : `Upscale to about ${x} MP`} onClick={() => void resize({ mp: x })}>{x} MP{x === targetMp ? ' (target)' : ''}</Button>)}</div>
        <CustomSize ratio={ratio} step={2} disabled={!!busy} go={(w, h) => void resize({ w, h })} />
        <span className="xs faint">Plain resize (Lanczos): more pixels but no new detail.</span>
        <Button size="sm" icon="restore" style={{ justifyContent: 'flex-start' }} title="Use another picture instead: from the canvas, the Library or your computer" onClick={() => { setAnchor(null); setTimeout(() => ghost.current?.querySelector<HTMLButtonElement>('button')?.click(), 0); }}>Replace with another picture…</Button>
        {busy && <div className="row"><Spinner /><span className="small">{busy}</span></div>}
        {err && <Notice tone="bad">{err}</Notice>}
      </Popover>}
      {/* the shared Add menu, opened from the Replace button above; it lives outside the popover so closing that does not close it */}
      <span ref={ghost} className="prepGhost"><AddSource kinds={['image']} max={1} selected={selected ?? []} exclude={[id]} className="prepGhostB" what="Pick the picture that replaces this one." onPick={(ids) => onReplace(ids[0]!)}>Replace</AddSource></span>
    </span>
  );
}

/** Width × height boxes that keep the picture's ratio (type one, the other follows), with a button. */
function CustomSize({ ratio, step, disabled, go }: { ratio: number; step: number; disabled?: boolean; go: (w: number, h: number) => void }) {
  const [w, setW] = useState(0), [h, setH] = useState(0);
  const snap = (n: number) => Math.max(step, Math.round(n / step) * step);
  return <div className="row"><span className="xs faint">Custom</span>
    <input className="inp mono" type="number" style={{ width: 76 }} aria-label="Width" placeholder="width" value={w || ''} onChange={(e) => { const v = Number(e.target.value); setW(v); setH(v > 0 ? snap(v / ratio) : 0); }} /><span className="dim">×</span>
    <input className="inp mono" type="number" style={{ width: 76 }} aria-label="Height" placeholder="height" value={h || ''} onChange={(e) => { const v = Number(e.target.value); setH(v); setW(v > 0 ? snap(v * ratio) : 0); }} />
    <Button size="sm" disabled={disabled || !(w > 15 && h > 15 && w <= 8192 && h <= 8192)} onClick={() => go(snap(w), snap(h))}>Resize</Button></div>;
}

/** The size of a result made from one picture: the same, a quick MP pick, any MP, or an exact width × height. */
export function SizeRow({ label, ratio, step, value, onChange, disabled, noSame }: { noSame?: boolean; label: string; ratio: number; step: number; value: { mp?: number; custom?: { w: number; h: number } }; onChange: (v: { mp?: number; custom?: { w: number; h: number } }) => void; disabled?: boolean }) {
  const snap = (n: number) => Math.max(step, Math.round(n / step) * step);
  const mode = value.custom ? 'custom' : value.mp ? String(value.mp) : 'same';
  return <div className="row wrap" style={{ gap: 6 }}><span className="lbl">{label}</span>
    <select className="selc" style={{ width: 'auto' }} aria-label={label} disabled={disabled} value={MPS.includes(value.mp ?? 0) || mode === 'same' || mode === 'custom' ? mode : 'x'} onChange={(e) => { const v = e.target.value; onChange(v === 'same' ? {} : v === 'custom' ? { custom: { w: snap(Math.sqrt(1e6 * ratio)), h: snap(Math.sqrt(1e6 / ratio)) } } : v === 'x' ? value : { mp: Number(v) }); }}>
      {!noSame && <option value="same">Same as the input</option>}
      {value.mp && !MPS.includes(value.mp) ? <option value="x">{value.mp} MP</option> : null}
      {MPS.map((m) => <option key={m} value={m}>{m} MP</option>)}
      <option value="custom">Exact size…</option>
    </select>
    {value.custom ? <>
      <input className="inp mono" type="number" style={{ width: 76 }} aria-label="Width" disabled={disabled} step={step} value={value.custom.w} onChange={(e) => { const w = Number(e.target.value); onChange({ custom: { w, h: w > 0 ? snap(w / ratio) : value.custom!.h } }); }} /><span className="dim">×</span>
      <input className="inp mono" type="number" style={{ width: 76 }} aria-label="Height" disabled={disabled} step={step} value={value.custom.h} onChange={(e) => onChange({ custom: { w: value.custom!.w, h: Number(e.target.value) } })} /></>
      : <input className="inp mono" type="number" min={0.1} max={16} step={0.1} style={{ width: 64 }} aria-label="Megapixels" title="Any MP" placeholder="MP" disabled={disabled} value={value.mp ?? ''} onChange={(e) => { const v = Number(e.target.value); onChange(v > 0 ? { mp: v } : {}); }} />}
  </div>;
}
