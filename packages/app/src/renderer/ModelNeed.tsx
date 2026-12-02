/* Optional AI tools that run on the user's ComfyUI (background removal, snap to object). The app never downloads a model:
   when one is missing it says which file, where it goes, and opens the page to get it from. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './shared.tsx';
import { Button, Dialog } from './ui/ui.tsx';
import { Icon } from './ui/Icon.tsx';

export type ToolModel = 'sam3' | 'birefnet';
export const TOOL_MODELS: Record<ToolModel, { name: string; does: string; file: string; folder: string; size: string; page: string; check: () => Promise<{ ok: boolean; error?: string; model?: string }> }> = {
  sam3: { name: 'SAM3.1', does: 'Snap to object: turns a rough selection into the exact object', file: 'sam3.1_multiplex_fp16.safetensors', folder: 'ComfyUI/models/checkpoints', size: '1.75 GB', page: 'https://huggingface.co/Comfy-Org/sam3.1', check: () => api.samReady() },
  birefnet: { name: 'BiRefNet', does: 'Remove background, Narrow to the subject, Select subject', file: 'birefnet.safetensors', folder: 'ComfyUI/models/background_removal', size: '445 MB', page: 'https://huggingface.co/Comfy-Org/BiRefNet', check: () => api.bgReady() },
};

/* what is installed, checked once and on "Check again", shared by every part of the app */
type State = Record<ToolModel, { ok: boolean | null; error?: string; model?: string }>;
let state: State = { sam3: { ok: null }, birefnet: { ok: null } };
const subs = new Set<() => void>();
const set = (k: ToolModel, v: State[ToolModel]) => { state = { ...state, [k]: v }; subs.forEach((f) => f()); };
export async function checkModel(k: ToolModel) { try { const r = await TOOL_MODELS[k].check(); set(k, { ok: r.ok, error: r.error, model: r.model }); return r.ok; } catch (e) { set(k, { ok: false, error: (e as Error).message }); return false; } }
let started = false;
/** Whether each optional model is there (null while not known yet). */
export function useToolModels(): State {
  useEffect(() => { if (!started) { started = true; void checkModel('sam3'); void checkModel('birefnet'); } }, []);
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
}
export const modelReady = (k: ToolModel) => state[k].ok === true;

/** Where to get a missing model: file, folder, size, the page to download it from, and Check again. */
export function ModelInfo({ which }: { which: ToolModel }) {
  const m = TOOL_MODELS[which], st = useToolModels()[which]; const [busy, setBusy] = useState(false); const [copied, setCopied] = useState(false);
  return <div className="col" style={{ gap: 8 }}>
    <div className="row" style={{ gap: 8, alignItems: 'center' }}>
      <Icon name={st.ok ? 'check' : 'warn'} size={16} style={{ color: st.ok ? 'var(--ok)' : 'var(--warn)' }} />
      <b>{m.name}</b><span className="xs faint">{m.does}</span>
    </div>
    {st.ok ? <span className="xs">Installed: <span className="mono">{st.model}</span></span> : <>
      <span className="xs">Download <span className="mono">{m.file}</span> ({m.size}) yourself and put it in <span className="mono">{m.folder}</span>. Driftboard never downloads models.</span>
      {st.error && <span className="xs faint">{st.error}</span>}
    </>}
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      {!st.ok && <Button size="sm" icon="ext" onClick={() => void api.openModelPage(m.page)}>Open download page</Button>}
      {!st.ok && <Button size="sm" icon="copy" onClick={() => { void navigator.clipboard.writeText(m.file).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>{copied ? 'Copied' : 'Copy file name'}</Button>}
      <Button size="sm" kind="quiet" icon="regen" disabled={busy} onClick={() => { setBusy(true); void checkModel(which).finally(() => setBusy(false)); }}>{busy ? 'Checking…' : 'Check again'}</Button>
    </div>
  </div>;
}
/** The same as a small dialog, opened from a greyed-out button. */
export function ModelNeedDialog({ which, onClose }: { which: ToolModel; onClose: () => void }) {
  return <Dialog title={`${TOOL_MODELS[which].name} is needed`} icon="warn" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}><ModelInfo which={which} /></Dialog>;
}
