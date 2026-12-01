/* The LoRAs of one generation: file, strength, on/off, in loading order. A form starts with the model's saved default; a change is for that form only. */
import { useMemo, useState } from 'react';
import { api, type Slot } from './shared.tsx';
import { Icon } from './ui/Icon.tsx';
import { Button, IconButton, Popover, Toggle } from './ui/ui.tsx';

export interface LoraUse { name: string; strength: number; on?: boolean }
const short = (n: string) => n.split(String.fromCharCode(92)).pop()!.split('/').pop()!.replace(/[.]safetensors$/i, '');

/** Pick a LoRA file: search, folders kept in the name. */
function LoraPicker({ anchor, files, current, onPick, onClose }: { anchor: HTMLElement; files: string[] | undefined; current?: string; onPick: (n: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => { const w = q.toLowerCase().split(' ').filter(Boolean); return (files ?? []).filter((f) => w.every((x) => f.toLowerCase().includes(x))).slice(0, 300); }, [q, files]);
  return (
    <Popover anchor={anchor} onClose={onClose} width={380} title="LoRA">
      <input className="inp" autoFocus placeholder="Search" aria-label="Search LoRA files" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && list[0]) { onPick(list[0]); onClose(); } }} />
      <div className="loraList">
        {list.map((f) => <button key={f} type="button" className={'mi' + (f === current ? ' act' : '')} title={f} onClick={() => { onPick(f); onClose(); }}><span className="mt">{short(f)}{f !== short(f) + '.safetensors' && <span className="sub2">{f}</span>}</span></button>)}
        {!list.length && <span className="xs faint">{files === undefined ? 'ComfyUI is not reachable, so its LoRA files are not known.' : files.length ? 'Nothing matches.' : "ComfyUI has no files in its loras folder."}</span>}
      </div>
    </Popover>
  );
}

export function LoraCard({ profileId, slot, value, saved, files, onChange, onSaved }: { profileId: string; slot: Slot; value: unknown; saved: unknown; files?: string[]; onChange: (v: LoraUse[]) => void; onSaved: (v: LoraUse[] | undefined) => void }) {
  const list = ((value ?? saved ?? []) as LoraUse[]).filter((x) => x && typeof x.name === 'string');
  const dflt = (saved ?? []) as LoraUse[];
  const isDefault = JSON.stringify(list) === JSON.stringify(dflt);
  const [pick, setPick] = useState<{ el: HTMLElement; i: number } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const max = slot.type === 'lora_list' ? slot.max : 8;
  const set = (i: number, p: Partial<LoraUse>) => onChange(list.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const choose = (n: string) => { if (!pick) return; if (pick.i < 0) onChange([...list, { name: n, strength: 1, on: true }]); else set(pick.i, { name: n }); };
  return (
    <div className="loraCard">
      <div className="row"><Icon name="chip" size="s" /><b className="small">LoRAs</b>{list.length > 0 && <span className="xs faint">{list.filter((x) => x.on !== false).length} on{value === undefined && dflt.length ? ' · your default' : ''}</span>}<span className="sp" />
        {!isDefault && <Button size="sm" kind="quiet" title="Every new form of this model starts with these LoRAs" onClick={() => { void api.comfySetDefault(profileId, slot.id, list.length ? list : undefined); onSaved(list.length ? list : undefined); }}>{list.length ? 'Save as default for this model' : 'Default: no LoRAs'}</Button>}
        {!isDefault && dflt.length > 0 && <Button size="sm" kind="quiet" title="Back to the saved default" onClick={() => onChange(dflt)}>Reset</Button>}
        <Button size="sm" icon="plus" disabled={list.length >= max} onClick={(e) => setPick({ el: e.currentTarget, i: -1 })}>Add</Button></div>
      {list.map((l, i) => {
        const missing = files !== undefined && !files.includes(l.name);
        return (
          <div className={'loraRow' + (l.on === false ? ' off' : '')} key={i} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => { if (drag !== null) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (drag === null || drag === i) return; const c = [...list]; const [x] = c.splice(drag, 1); c.splice(i, 0, x!); setDrag(null); onChange(c); }}>
            <Toggle on={l.on !== false} label={`Use ${short(l.name)}`} onChange={(v) => set(i, { on: v })} />
            <button type="button" className={'btn sm loraName' + (missing ? ' bad' : '')} title={missing ? `${l.name} is not in ComfyUI's loras folder` : l.name} onClick={(e) => setPick({ el: e.currentTarget, i })}>{missing && <Icon name="warn" size={11} />}{short(l.name)}</button>
            <input type="range" min={-1} max={2} step={0.05} value={Math.max(-1, Math.min(2, l.strength))} aria-label={`Strength of ${short(l.name)}`} onChange={(e) => set(i, { strength: Number(e.target.value) })} onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }} draggable />
            <input className="inp mono" type="number" step={0.05} min={-10} max={10} value={l.strength} aria-label={`Strength of ${short(l.name)}`} onChange={(e) => set(i, { strength: Number(e.target.value) || 0 })} />
            <IconButton size="sm" icon="x" label={`Remove ${short(l.name)}`} onClick={() => onChange(list.filter((_, k) => k !== i))} />
          </div>
        );
      })}
      {pick && <LoraPicker anchor={pick.el} files={files} current={pick.i >= 0 ? list[pick.i]?.name : undefined} onPick={choose} onClose={() => setPick(null)} />}
    </div>
  );
}
