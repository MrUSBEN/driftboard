/* Sketch tab: the Layers panel (right side). Opacity, show/hide, rename (double-click), reorder (drag), right-click menu. */
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../ui/Icon.tsx';
import { IconButton, Spinner } from '../ui/ui.tsx';
import { addLayer, activeLayer, commitOpacity, duplicateLayer, emit, mergeDown, moveLayer, removeLayer, requestDraw, setLayerProp, useSketches, type SLayer, type STab } from './model.ts';

function Thumb({ tab, layer }: { tab: STab; layer: SLayer }) {
  const ref = useRef<HTMLCanvasElement>(null); const { rev } = useSketches();
  useEffect(() => {
    const c = ref.current; if (!c) return; const x = c.getContext('2d')!; const W = 40, H = 40; const s = Math.min(W / tab.w, H / tab.h);
    x.clearRect(0, 0, W, H); const ox = (W - tab.w * s) / 2, oy = (H - tab.h * s) / 2;
    x.save(); x.beginPath(); x.rect(ox, oy, tab.w * s, tab.h * s); x.clip(); x.fillStyle = '#e8e8e8'; x.fillRect(ox, oy, tab.w * s, tab.h * s); x.fillStyle = '#f7f7f7';
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if ((i + j) % 2) x.fillRect(ox + (i * tab.w * s) / 6, oy + (j * tab.h * s) / 6, (tab.w * s) / 6, (tab.h * s) / 6);
    x.imageSmoothingQuality = 'high'; x.drawImage(layer.canvas, ox + layer.x * s, oy + layer.y * s, layer.canvas.width * s, layer.canvas.height * s); x.restore();
  }, [rev, tab, layer, layer.canvas]);
  return <canvas ref={ref} width={40} height={40} className="skThumb" aria-hidden="true" />;
}

export function SketchLayers({ tab, onMenu, onAi }: { tab: STab; onAi: (l: SLayer) => void; onMenu: (l: SLayer, x: number, y: number) => void }) {
  useSketches();
  const [, force] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const fromOp = useRef(0);
  const act = activeLayer(tab);
  const list = [...tab.layers].reverse();
  const endOpacity = () => { commitOpacity(tab, act.id, fromOp.current); force((n) => n + 1); };
  return (
    <aside className="skLayers" aria-label="Layers">
      <div className="skPh"><b>Layers</b><span className="sp" /><span className="xs faint">{tab.layers.length}</span></div>
      <div className="skOp">
        <span className="small dim">Opacity</span>
        <input type="range" min={0} max={100} value={Math.round(act.opacity * 100)} aria-label="Layer opacity"
          onPointerDown={() => { fromOp.current = act.opacity; }} onKeyDown={() => { fromOp.current = act.opacity; }}
          onChange={(e) => { act.opacity = Number(e.target.value) / 100; requestDraw(); force((n) => n + 1); }}
          onPointerUp={endOpacity} onKeyUp={endOpacity} />
        <output className="mono xs">{Math.round(act.opacity * 100)}%</output>
      </div>
      <div className="skList" role="listbox" aria-label="Layer list">
        {list.map((l) => (
          <div key={l.id} role="option" aria-selected={l.id === tab.active} tabIndex={0}
            className={'skRow' + (l.id === tab.active ? ' on' : '') + (!l.visible ? ' off' : '') + (over === l.id ? ' over' : '')}
            draggable={editing !== l.id}
            onDragStart={(e) => { e.dataTransfer.setData('application/x-sketch-layer', l.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-sketch-layer')) { e.preventDefault(); setOver(l.id); } }}
            onDragLeave={() => setOver((o) => (o === l.id ? null : o))}
            onDrop={(e) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('application/x-sketch-layer'); if (id && id !== l.id) moveLayer(tab, id, tab.layers.indexOf(l)); }}
            onClick={() => { tab.active = l.id; requestDraw(); emit(); }}
            onContextMenu={(e) => { e.preventDefault(); tab.active = l.id; onMenu(l, e.clientX, e.clientY); }}
            onKeyDown={(e) => { if (e.key === 'F2') setEditing(l.id); }}>
            <button type="button" className="skEye" aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`} title={l.visible ? 'Hide' : 'Show'} onClick={(e) => { e.stopPropagation(); setLayerProp(tab, l.id, { visible: !l.visible }, l.visible ? 'Hide layer' : 'Show layer'); }}><Icon name={l.visible ? 'eye' : 'eyeoff'} size="s" /></button>
            <Thumb tab={tab} layer={l} />
            {editing === l.id
              ? <input className="inp skRename" autoFocus defaultValue={l.name} aria-label="Layer name" onClick={(e) => e.stopPropagation()} onFocus={(e) => e.target.select()}
                  onBlur={(e) => { const n = e.target.value.trim(); setEditing(null); if (n && n !== l.name) setLayerProp(tab, l.id, { name: n }, 'Rename layer'); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setEditing(null); } }} />
              : <span className="skName" title="Double-click to rename" onDoubleClick={() => setEditing(l.id)}>{l.name}{l.opacity < 1 && <em className="mono xs faint"> {Math.round(l.opacity * 100)}%</em>}</span>}
            {l.ai && <button type="button" className="skAi" title="Change this AI edit" onClick={(e) => { e.stopPropagation(); onAi(l); }}>{l.ai.results.some((r) => r.state === 'queued' || r.state === 'running') ? <Spinner /> : 'AI'}</button>}
          </div>
        ))}
      </div>
      <div className="skFoot">
        <IconButton size="sm" icon="plus" label="New layer" onClick={() => addLayer(tab)} />
        <IconButton size="sm" icon="copy" label="Duplicate layer" onClick={() => duplicateLayer(tab, tab.active)} />
        <IconButton size="sm" icon="merge" label="Merge down" disabled={tab.layers.indexOf(act) <= 0} onClick={() => mergeDown(tab, tab.active)} />
        <span className="sp" />
        <IconButton size="sm" icon="up" label="Move layer up" disabled={tab.layers.indexOf(act) >= tab.layers.length - 1} onClick={() => moveLayer(tab, tab.active, tab.layers.indexOf(act) + 1)} />
        <IconButton size="sm" icon="chev" label="Move layer down" disabled={tab.layers.indexOf(act) <= 0} onClick={() => moveLayer(tab, tab.active, tab.layers.indexOf(act) - 1)} />
        <IconButton size="sm" icon="trash" kind="danger" label={tab.layers.length === 1 ? 'Clear layer' : 'Delete layer'} onClick={() => removeLayer(tab, tab.active)} />
      </div>
    </aside>
  );
}
