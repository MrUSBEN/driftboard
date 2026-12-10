import { useEffect, useMemo, useState } from 'react';
import { api, type Asset } from './shared.tsx';
import { MPS } from './sizeCalc.ts';
import { scaleOf, upscaleTo, upscaleValues, type UpSize } from './upscaleCalc.ts';
import { SizeRow } from './PrepInput.tsx';
import { Button, Dialog, Notice, Spinner, showToast, InfoTip } from './ui/ui.tsx';

/** The upscalers: each is a bundled profile marked `tool: "upscale"`. Order = the order offered. */
const METHODS = [
  { id: 'upscale-rtx', name: 'RTX Video Super Resolution', tag: 'Fast', does: 'NVIDIA\'s real-time upscaler. Sharpens and cleans; up to 4× in one go.', needs: 'ComfyUI pack comfyui-rtx-simple and an RTX card' },
  { id: 'upscale-seedvr2', name: 'SeedVR2', tag: 'Best quality, slow', does: 'Diffusion video upscaler: restores real detail and keeps frames consistent.', needs: 'ComfyUI pack seedvr2_videoupscaler with its model and VAE in models/SEEDVR2' },
  { id: 'upscale-esrgan', name: 'ESRGAN models', tag: 'Stock nodes', does: 'Frame by frame with any model in ComfyUI/models/upscale_models (RealESRGAN, 4x NMKD, OmniSR…). Frames are held in memory, so long clips at big sizes can run out.', needs: 'a model file in ComfyUI/models/upscale_models' },
] as const;

type Req = { asset: Asset; originItem?: string; onDone?: (assetId: string) => void };
let open: ((r: Req) => void) | null = null;
/** Open the Upscale dialog for a clip. `onDone` is called with the new clip when the job has finished (otherwise it just lands on the canvas). */
export const openUpscale = (asset: Asset, originItem?: string, onDone?: (assetId: string) => void) => open?.({ asset, originItem, onDone });

/** Mounted once in the app: shows the dialog when openUpscale is called. */
export function UpscaleHost() {
  const [req, setReq] = useState<Req | null>(null);
  useEffect(() => { open = setReq; return () => { open = null; }; }, []);
  return req ? <UpscaleDialog {...req} onClose={() => setReq(null)} /> : null;
}

type Health = Awaited<ReturnType<typeof api.comfyHealth>>[number];

/** What ComfyUI has for each method, and ESRGAN's model files. `method` falls back to the first one that works. */
export function useUpscalers(on: boolean, method: string, setMethod: (m: string) => void, model: string, setModel: (m: string) => void) {
  const [health, setHealth] = useState<Record<string, Health> | null>(null);
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return; let live = true;
    void api.comfyHealth().then((l) => { if (!live) return; const h = Object.fromEntries(l.map((x) => [x.id, x])); setHealth(h); if (!h[method]?.ok) setMethod(METHODS.find((x) => h[x.id]?.ok)?.id ?? METHODS[0].id); }).catch(() => { if (live) setHealth({}); });
    return () => { live = false; };
  }, [on]);
  useEffect(() => { if (!on || method !== 'upscale-esrgan') return; let live = true; void api.profileOptions(method).then((o) => { if (!live) return; const l = o.upscale_model ?? []; setModels(l); if (!l.includes(model)) setModel(l.includes('RealESRGAN_x4plus.safetensors') ? 'RealESRGAN_x4plus.safetensors' : l[0] ?? ''); }).catch(() => {}); return () => { live = false; }; }, [on, method]);
  return { health, models, ok: !!health?.[method]?.ok };
}

/** The methods as radio cards: one that is not installed is greyed out and says what is missing. Plus ESRGAN's model list. */
export function UpscaleMethods({ health, models, method, setMethod, model, setModel, compact }: { health: Record<string, Health> | null; models: string[]; method: string; setMethod: (m: string) => void; model: string; setModel: (m: string) => void; compact?: boolean }) {
  return <>
    {!health ? <div className="row"><Spinner /><span className="small">Checking what ComfyUI has…</span></div> : <div className="col" style={{ gap: 6 }} role="radiogroup" aria-label="Method">
      {METHODS.map((m) => {
        const h = health[m.id]; const good = !!h?.ok; const why = !h ? 'Not found: the profile is off or missing.' : [...h.missingNodes.map((n) => `node ${n}`), ...h.missingModels.map((x) => x.name), ...(h.error && !h.missingNodes.length && !h.missingModels.length ? [h.error] : [])].join(', ');
        return <label key={m.id} className="card" style={{ display: 'flex', gap: 10, padding: '8px 10px', margin: 0, alignItems: 'flex-start', flexShrink: 0, cursor: good ? 'pointer' : 'default', opacity: good ? 1 : 0.65, borderColor: method === m.id ? 'var(--accent, currentColor)' : undefined }}>
          <input type="radio" name="upmethod" checked={method === m.id} disabled={!good} onChange={() => setMethod(m.id)} style={{ marginTop: 3 }} />
          <span className="col" style={{ gap: 2 }}><span><b>{m.name}</b> <span className="xs faint">{m.tag}</span></span>{!compact && <span className="xs">{m.does}</span>}
            {!good && <span className="xs" style={{ color: 'var(--warn)' }}>Needs {m.needs}. {why ? `Missing: ${why}.` : ''} Driftboard never downloads anything.</span>}</span></label>;
      })}
    </div>}
    {method === 'upscale-esrgan' && models.length > 0 && <div className="row"><span className="lbl">Model</span><select className="selc" style={{ width: 'auto', minWidth: 0 }} aria-label="Upscale model" value={model} onChange={(e) => setModel(e.target.value)}>{models.map((x) => <option key={x} value={x}>{x}</option>)}</select></div>}
  </>;
}

/** The size offered first: the smallest megapixel pick of about twice the source, else exactly double. */
export function defaultUpSize(sw: number, sh: number): UpSize {
  const mp = (sw * sh) / 1e6, m = MPS.find((x) => mp > 0 && x >= mp * 1.9);
  return m ? { mp: m } : { custom: { w: Math.round((sw * 2) / 2) * 2 || 1920, h: Math.round((sh * 2) / 2) * 2 || 1080 } };
}

function UpscaleDialog({ asset, originItem, onDone, onClose }: Req & { onClose: () => void }) {
  const sw = asset.width ?? 0, sh = asset.height ?? 0, mp = sw && sh ? (sw * sh) / 1e6 : 0;
  const ratio = sw && sh ? sw / sh : 16 / 9;
  const dur = (asset.duration_ms ?? 0) / 1000;
  const [method, setMethod] = useState<string>('');
  const [model, setModel] = useState('');
  const { health, models, ok } = useUpscalers(true, method, setMethod, model, setModel);
  // the size to make: a megapixel pick or an exact width × height, like Prepare
  const [out, setOut] = useState<UpSize>(() => defaultUpSize(sw, sh));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const size = useMemo(() => { try { return upscaleTo(out, { width: sw, height: sh }); } catch { return null; } }, [out, sw, sh]);
  const scale = size && sw && sh ? scaleOf(size, { width: sw, height: sh }) : 0;
  const frames = Math.round(dur * 24);
  const ramGb = size ? (size.w * size.h * 3 * 4 * frames) / 1e9 : 0;
  const problems: string[] = [];
  if (size && scale <= 1.001) problems.push('The new size is not bigger than the clip. Pick a bigger one.');
  if (method === 'upscale-rtx' && scale > 4) problems.push(`RTX scales up to 4× (this is ${scale.toFixed(1)}×). Pick a smaller size, or use SeedVR2.`);

  const go = async () => {
    if (!size) return;
    setBusy(true); setErr('');
    const values = upscaleValues(method, asset.id, size, { width: sw, height: sh }, model);
    const r = await api.generate(method, values, originItem, undefined, { ignoreWarnings: true });
    if (!r.ok) { setBusy(false); setErr(r.error); return; }
    showToast(`Upscaling to ${size.w}×${size.h}: follow it in Activity. The result lands on the canvas.`);
    if (onDone) {
      const off = api.onJob((j) => { if (j.id !== r.job.id) return; if (j.status === 'done' && j.outputs[0]) { off(); onDone(j.outputs[0].assetId); } else if (j.status === 'failed' || j.status === 'cancelled') { off(); showToast(`Upscale ${j.status}${j.error ? `: ${j.error.slice(0, 140)}` : ''}`, { tone: 'bad' }); } });
    }
    onClose();
  };

  return (
    <Dialog title="Upscale clip" icon="upscale" width="w2" onClose={onClose} footer={<>
      <span className="sp" /><Button onClick={onClose}>Cancel</Button>
      <Button kind="primary" disabled={busy || !ok || !size || problems.length > 0} onClick={() => void go()}>{busy ? 'Starting…' : `Upscale${size ? ` to ${size.w}×${size.h}` : ''}`}</Button>
    </>}>
      <span className="small dim">{[asset.width ? `${sw}×${sh} · ${mp.toFixed(2)} MP` : '', dur ? `${dur.toFixed(1)} s` : ''].filter(Boolean).join(' · ')} <InfoTip>A new clip is made; the original stays.</InfoTip></span>
      <UpscaleMethods health={health} models={models} method={method} setMethod={setMethod} model={model} setModel={setModel} />
      <SizeRow noSame label="New size" ratio={ratio} step={2} value={out} onChange={setOut} disabled={busy} />
      {size && <span className="xs faint mono">{'→'} {size.w}×{size.h} · {size.mp.toFixed(2)} MP{scale > 0 ? ` · ${scale.toFixed(2)}×` : ''}</span>}
      {method === 'upscale-esrgan' && ramGb > 12 && <Notice tone="warn">About {ramGb.toFixed(0)} GB of memory for {frames} frames at this size: it may run out. Try a smaller size or a shorter clip.</Notice>}
      {problems.map((p) => <Notice key={p} tone="warn">{p}</Notice>)}
      {err && <Notice tone="bad">{err}</Notice>}
    </Dialog>
  );
}
