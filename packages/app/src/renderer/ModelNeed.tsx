/* Optional AI tools that run on the user's ComfyUI (background removal, snap to object). The app never downloads a model:
   when one is missing it says which file, where it goes, and opens the page to get it from. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './shared.tsx';
import { Button, Dialog, IconButton, InfoTip } from './ui/ui.tsx';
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

/** What to do to get a missing model: file, size, folder (shown in the help icon in Settings, in full in the dialog). */
function HowTo({ which }: { which: ToolModel }) {
  const m = TOOL_MODELS[which], st = useToolModels()[which];
  return <>
    <span>Download <span className="mono">{m.file}</span> ({m.size}) from its page and put it in <span className="mono">{m.folder}</span>. Driftboard never downloads models.</span>
    {st.error && <span className="dim">{st.error}</span>}
  </>;
}
/** One optional model as one line: state, name, what it is for (hover), and icon buttons; the details sit behind (!) when it is missing. */
export function ModelInfo({ which }: { which: ToolModel }) {
  const m = TOOL_MODELS[which], st = useToolModels()[which]; const [busy, setBusy] = useState(false); const [copied, setCopied] = useState(false);
  return <div className="modelRow">
    <Icon name={st.ok ? 'check' : st.ok === null ? 'clock' : 'warn'} size={16} style={{ color: st.ok ? 'var(--ok)' : 'var(--warn)' }} />
    <b title={m.does}>{m.name}</b>
    <span className="xs faint" title={st.ok ? st.model : undefined}>{st.ok ? 'Installed' : st.ok === null ? 'Checking…' : 'Not installed'}</span>
    {!st.ok && st.ok !== null && <InfoTip tone="warn" label={`How to get ${m.name}`}><b>{m.does}</b><HowTo which={which} /></InfoTip>}
    <span className="sp" />
    {!st.ok && <IconButton size="sm" icon="ext" label="Open the download page" onClick={() => void api.openModelPage(m.page)} />}
    {!st.ok && <IconButton size="sm" icon={copied ? 'check' : 'copy'} label={copied ? 'Copied' : `Copy the file name (${m.file})`} onClick={() => { void navigator.clipboard.writeText(m.file).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }} />}
    <IconButton size="sm" icon="regen" label={busy ? 'Checking…' : 'Check again'} disabled={busy} onClick={() => { setBusy(true); void checkModel(which).finally(() => setBusy(false)); }} />
  </div>;
}
/** The same as a small dialog, opened from a greyed-out button. */
export function ModelNeedDialog({ which, onClose }: { which: ToolModel; onClose: () => void }) {
  return <Dialog title={`${TOOL_MODELS[which].name} is needed`} icon="warn" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}><div className="col small" style={{ gap: 10 }}><span className="dim">{TOOL_MODELS[which].does}</span><HowTo which={which} /><ModelInfo which={which} /></div></Dialog>;
}
