/* Sketch tab: New sketch and Canvas size dialogs, colour popover. */
import { useRef, useState } from 'react';
import { Icon } from '../ui/Icon.tsx';
import { Button, Dialog, Field, Popover, Seg } from '../ui/ui.tsx';
import { PALETTE } from './opts.ts';
import { MAX_SIDE, clampSide, scaleDocument, setCanvasGeometry, setPaper, type STab } from './model.ts';

const ASPECTS: { id: string; label: string; a: number; b: number }[] = [
  { id: '1:1', label: '1:1 Square', a: 1, b: 1 }, { id: '16:9', label: '16:9 Landscape', a: 16, b: 9 }, { id: '9:16', label: '9:16 Portrait', a: 9, b: 16 }, { id: '4:3', label: '4:3', a: 4, b: 3 },
  { id: '3:4', label: '3:4', a: 3, b: 4 }, { id: '3:2', label: '3:2', a: 3, b: 2 }, { id: '2:3', label: '2:3', a: 2, b: 3 }, { id: '21:9', label: '21:9 Wide', a: 21, b: 9 },
];
const RESOLUTIONS = [512, 768, 1024, 1536, 2048, 3072, 4096];   // the long side
const sizeFor = (asp: { a: number; b: number }, long: number) => (asp.a >= asp.b ? { w: long, h: Math.round((long * asp.b) / asp.a) } : { w: Math.round((long * asp.a) / asp.b), h: long });
type PaperKind = 'white' | 'clear' | 'color';

export function NewSketchDialog({ name, onCreate, onClose }: { name: string; onCreate: (o: { name: string; w: number; h: number; paper: string | null }) => void; onClose: () => void }) {
  const [n, setN] = useState(name); const [asp, setAsp] = useState('16:9'); const [res, setRes] = useState('2048'); const [w, setW] = useState(2048); const [h, setH] = useState(1152); const [pk, setPk] = useState<PaperKind>('white'); const [pc, setPc] = useState('#f4efe6');
  const ok = w >= 1 && h >= 1 && w <= MAX_SIDE && h <= MAX_SIDE;
  const go = () => ok && onCreate({ name: n.trim() || name, w: clampSide(w), h: clampSide(h), paper: pk === 'clear' ? null : pk === 'white' ? '#ffffff' : pc });
  return (
    <Dialog title="New sketch" icon="sketch" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!ok} onClick={go}>Create</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); go(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Name"><input className="inp" autoFocus value={n} onChange={(e) => setN(e.target.value)} /></Field>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Aspect" style={{ flex: 1 }}><select className="selc" value={asp} onChange={(e) => { const v = e.target.value; setAsp(v); const a = ASPECTS.find((x) => x.id === v); if (a && res !== 'custom') { const z = sizeFor(a, Number(res)); setW(z.w); setH(z.h); } }}>{ASPECTS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}<option value="custom">Custom</option></select></Field>
          <Field label="Resolution" style={{ flex: 1 }}><select className="selc" value={res} onChange={(e) => { const v = e.target.value; setRes(v); const a = ASPECTS.find((x) => x.id === asp); if (a && v !== 'custom') { const z = sizeFor(a, Number(v)); setW(z.w); setH(z.h); } }}>{RESOLUTIONS.map((x) => <option key={x} value={String(x)}>{x} px</option>)}<option value="custom">Custom</option></select></Field>
        </div>
        <Field label="Width × height" hint={`Pixels, up to ${MAX_SIDE}. You can change it any time (Canvas size).`}>
          <div className="row"><input className="inp mono" type="number" min={1} max={MAX_SIDE} aria-label="Width" value={w} onChange={(e) => { setW(Number(e.target.value)); setAsp('custom'); setRes('custom'); }} /><span className="dim">×</span><input className="inp mono" type="number" min={1} max={MAX_SIDE} aria-label="Height" value={h} onChange={(e) => { setH(Number(e.target.value)); setAsp('custom'); setRes('custom'); }} /></div>
        </Field>
        <Field label="Paper"><div className="row"><Seg label="Paper" value={pk} onChange={setPk} options={[{ value: 'white', label: 'White' }, { value: 'clear', label: 'Transparent' }, { value: 'color', label: 'Colour' }]} />{pk === 'color' && <input type="color" aria-label="Paper colour" value={pc} onChange={(e) => setPc(e.target.value)} />}</div></Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

export function CanvasSizeDialog({ tab, onClose }: { tab: STab; onClose: () => void }) {
  const [mode, setMode] = useState<'canvas' | 'scale'>('canvas'); const [w, setW] = useState(tab.w); const [h, setH] = useState(tab.h); const [lock, setLock] = useState(true);
  const [ax, setAx] = useState(0.5); const [ay, setAy] = useState(0.5);
  const [pk, setPk] = useState<PaperKind>(tab.paper === null ? 'clear' : tab.paper.toLowerCase() === '#ffffff' ? 'white' : 'color'); const [pc, setPc] = useState(tab.paper && tab.paper.toLowerCase() !== '#ffffff' ? tab.paper : '#f4efe6');
  const ratio = tab.w / tab.h;
  const setWl = (v: number) => { setW(v); if (lock) setH(Math.max(1, Math.round(v / ratio))); };
  const setHl = (v: number) => { setH(v); if (lock) setW(Math.max(1, Math.round(v * ratio))); };
  const ok = w >= 1 && h >= 1 && w <= MAX_SIDE && h <= MAX_SIDE;
  const apply = () => {
    if (!ok) return;
    const nw = clampSide(w), nh = clampSide(h);
    if (nw !== tab.w || nh !== tab.h) { if (mode === 'scale') scaleDocument(tab, nw, nh); else setCanvasGeometry(tab, nw, nh, Math.round((nw - tab.w) * ax), Math.round((nh - tab.h) * ay), 'Canvas size'); }
    setPaper(tab, pk === 'clear' ? null : pk === 'white' ? '#ffffff' : pc); onClose();
  };
  return (
    <Dialog title="Canvas size" icon="resize" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!ok} onClick={apply}>Apply</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); apply(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Seg label="What to change" value={mode} onChange={setMode} options={[{ value: 'canvas', label: 'Change the canvas' }, { value: 'scale', label: 'Scale the picture' }]} />
        <span className="small dim">{mode === 'canvas' ? 'The canvas gets bigger or smaller around the anchor. Nothing is lost: pixels that fall outside stay in their layer and come back when you make the canvas bigger again.' : 'Everything on every layer is scaled to the new size.'}</span>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Width" style={{ flex: 1 }}><input className="inp mono" type="number" autoFocus min={1} max={MAX_SIDE} value={w} onChange={(e) => setWl(Number(e.target.value))} /></Field>
          <button type="button" className={'btn icon' + (lock ? ' on' : '')} aria-pressed={lock} title={lock ? 'Keeping the proportions' : 'Free proportions'} onClick={() => setLock(!lock)}><Icon name={lock ? 'link' : 'unlink'} /></button>
          <Field label="Height" style={{ flex: 1 }}><input className="inp mono" type="number" min={1} max={MAX_SIDE} value={h} onChange={(e) => setHl(Number(e.target.value))} /></Field>
        </div>
        <span className="xs faint mono">Now {tab.w} × {tab.h}{ok && (w !== tab.w || h !== tab.h) ? ` → ${clampSide(w)} × ${clampSide(h)}` : ''}</span>
        {mode === 'canvas' && <Field label="Anchor"><div className="skAnchor" role="radiogroup" aria-label="Anchor">{[0, 0.5, 1].map((y) => [0, 0.5, 1].map((x) => <button key={`${x}${y}`} type="button" role="radio" aria-checked={ax === x && ay === y} className={ax === x && ay === y ? 'on' : ''} onClick={() => { setAx(x); setAy(y); }} aria-label={`${y === 0 ? 'top' : y === 1 ? 'bottom' : 'middle'} ${x === 0 ? 'left' : x === 1 ? 'right' : 'centre'}`} />))}</div></Field>}
        <Field label="Paper"><div className="row"><Seg label="Paper" value={pk} onChange={setPk} options={[{ value: 'white', label: 'White' }, { value: 'clear', label: 'Transparent' }, { value: 'color', label: 'Colour' }]} />{pk === 'color' && <input type="color" aria-label="Paper colour" value={pc} onChange={(e) => setPc(e.target.value)} />}</div></Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** Take a colour from anywhere on screen, even from another program (the system eyedropper). Resolves with "#rrggbb", or null when cancelled or not supported. */
export async function pickScreenColor(): Promise<string | null> {
  const E = (globalThis as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper; if (!E) return null;
  try { return (await new E().open()).sRGBHex.toLowerCase(); } catch { return null; }
}

/** The colour popover: palette, recent colours, the system colour picker and a hex box. */
export function ColorPopover({ anchor, color, recent, onPick, onClose }: { anchor: HTMLElement | null; color: string; recent: string[]; onPick: (hex: string) => void; onClose: () => void }) {
  const [hex, setHex] = useState(color); const nat = useRef<HTMLInputElement>(null);
  const set = (v: string) => { setHex(v); if (/^#[\da-f]{6}$/i.test(v)) onPick(v.toLowerCase()); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={236} title="Colour">
      <div className="skSwatches">{PALETTE.map((c) => <button key={c} type="button" className={'skSw' + (c === color ? ' on' : '')} style={{ background: c }} aria-label={c} title={c} onClick={() => { onPick(c); setHex(c); }} />)}</div>
      {recent.length > 0 && <><span className="xs faint">Recent</span><div className="skSwatches">{recent.map((c) => <button key={c} type="button" className="skSw" style={{ background: c }} aria-label={c} title={c} onClick={() => { onPick(c); setHex(c); }} />)}</div></>}
      <div className="row"><button type="button" className="skBigSw" style={{ background: color }} aria-label="Open the colour picker" onClick={() => nat.current?.click()} /><input ref={nat} type="color" value={color} onChange={(e) => set(e.target.value)} style={{ position: 'absolute', opacity: 0, pointerEvents: 'none', width: 0, height: 0 }} tabIndex={-1} />
        <input className="inp mono" aria-label="Hex colour" value={hex} maxLength={7} onChange={(e) => set(e.target.value)} /><button type="button" className="btn icon sm" title="Pick a colour from anywhere on screen, even another program" aria-label="Pick from the screen" onClick={() => void pickScreenColor().then((c) => { if (c) { onPick(c); setHex(c); } })}><Icon name="picker" size="s" /></button></div>
    </Popover>
  );
}
