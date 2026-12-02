import { useEffect, useState } from 'react';
import { Button, Dialog, Field as FieldBox, Menu, type MenuItem as UiMenuItem } from './ui/ui.tsx';
import type { IconName } from './ui/Icon.tsx';

/** One entry of a right-click / "⋯" menu: an action, a group header, or a separator. */
export interface MenuItem { label?: string; onClick?: () => void; disabled?: boolean; danger?: boolean; sep?: boolean; hint?: string; title?: string; header?: string; icon?: IconName; recommended?: boolean; sub?: string; /** which model does it (an AI tool) */ badge?: string }

/** A right-click / "⋯" menu at a screen position, in labelled groups. Closes on outside click, Escape, scroll or after an item runs. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => { window.addEventListener('wheel', onClose, { passive: true }); return () => window.removeEventListener('wheel', onClose); }, [onClose]);
  // drop separators and headers that end up with nothing under them
  const list: UiMenuItem[] = [];
  items.forEach((it, i) => {
    if (it.header !== undefined) { const next = items.slice(i + 1).find((n) => n.header !== undefined || n.sep || n.label); if (next?.label) list.push({ header: it.header }); return; }
    if (it.sep) { if (list.length && !('sep' in list[list.length - 1]!)) list.push({ sep: true }); return; }
    list.push({ label: it.label ?? '', icon: it.icon, hint: it.hint, sub: it.sub, danger: it.danger, disabled: it.disabled, recommended: it.recommended, badge: it.badge, title: it.title, onClick: () => it.onClick?.() });
  });
  while (list.length && 'sep' in list[list.length - 1]!) list.pop();
  return <Menu x={x} y={y} items={list} onClose={onClose} />;
}

export interface Field { key: string; label: string; type: 'number' | 'text' | 'select'; value?: string | number; options?: { value: string; label: string }[]; placeholder?: string; hint?: string }

/** A small form dialog for operations that need numbers or a name (resize, speed, rename, delete with a typed name). Resolves with the values as strings. */
export function ParamDialog({ title, fields, okLabel = 'Apply', message, danger, onOk, onCancel }: { title: string; fields: Field[]; okLabel?: string; message?: string; danger?: boolean; onOk: (v: Record<string, string>) => void; onCancel: () => void }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, f.value === undefined ? '' : String(f.value)])));
  return (
    <Dialog title={title} onClose={onCancel} footer={<><Button onClick={onCancel}>Cancel</Button><Button kind={danger ? 'danger-solid' : 'primary'} onClick={() => onOk(v)}>{okLabel}</Button></>}>
      {message && <div className="msgT">{message}</div>}
      <form className="col" style={{ display: 'flex', flexDirection: 'column', gap: 10 }} onSubmit={(e) => { e.preventDefault(); onOk(v); }}>
        {fields.map((f) => (
          <FieldBox key={f.key} label={f.label}>
            {f.type === 'select'
              ? <select className="selc" value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })}>{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : <input className={'inp' + (f.type === 'number' ? ' mono' : '')} type={f.type === 'number' ? 'number' : 'text'} autoFocus={f === fields[0]} value={v[f.key]} placeholder={f.placeholder} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />}
            {f.hint && <span className="xs faint">{f.hint}</span>}
          </FieldBox>
        ))}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------ arranging */
export interface Box { id: string; x: number; y: number; w: number; h: number }
export interface Move { id: string; x: number; y: number }

/** Lay boxes out in a grid, a row or a column, starting at their current top-left corner, in the order given. */
export function arrangeLinear(boxes: Box[], mode: 'grid' | 'row' | 'column', gap = 24): Move[] {
  if (!boxes.length) return [];
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
  const cw = Math.max(...boxes.map((b) => b.w)) + gap, ch = Math.max(...boxes.map((b) => b.h)) + gap;
  const cols = mode === 'row' ? boxes.length : mode === 'column' ? 1 : Math.max(1, Math.ceil(Math.sqrt((boxes.length * ch) / cw * 1.6)));   // roughly a landscape block
  return boxes.map((b, i) => ({ id: b.id, x: Math.round(x0 + (i % cols) * cw), y: Math.round(y0 + Math.floor(i / cols) * ch) }));
}
