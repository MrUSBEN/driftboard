/* Upscale many cards at once: clips go through the AI upscalers (jobs), pictures are resized here. */
import { useContext, useState } from 'react';
import { C, api } from '../shared.tsx';
import { MPS } from '../sizeCalc.ts';
import { scaleOf, upscaleTo, upscaleValues } from '../upscaleCalc.ts';
import { UpscaleMethods, useUpscalers } from '../UpscaleDialog.tsx';
import { Button, Dialog, Notice, Seg, InfoTip } from '../ui/ui.tsx';
import type { Card } from './model.ts';
import { patchCard } from './store.ts';

export function UpscaleCards({ cards, results, input, notify, onClose }: { cards: Card[]; results: (c: Card) => string | undefined; input: (c: Card) => string | undefined; notify: (m: string) => void; onClose: () => void }) {
  const { assets } = useContext(C);
  const [source, setSource] = useState<'results' | 'inputs'>(() => (cards.some((c) => results(c)) ? 'results' : 'inputs'));
  const [mp, setMp] = useState(2);
  const [method, setMethod] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState('');
  const { health, models, ok } = useUpscalers(true, method, setMethod, model, setModel);

  const todo = cards.flatMap((c) => {
    const id = source === 'results' ? results(c) : input(c); const a = id ? assets.get(id) : undefined;
    if (!a || a.kind === 'audio' || !a.width || !a.height) return [];
    const from = { width: a.width, height: a.height };
    let to = upscaleTo({ mp }, from);
    // RTX goes to 4× at most: a small clip is taken that far instead of being left out
    if (a.kind === 'video' && method === 'upscale-rtx' && scaleOf(to, from) > 4) to = upscaleTo({ custom: { w: from.width * 4, h: from.height * 4 } }, from);
    return [{ c, a, from, to, scale: scaleOf(to, from) }];
  });
  const fit = todo.filter((x) => x.scale > 1.001);
  const capped = method === 'upscale-rtx' && fit.some((x) => x.a.kind === 'video' && x.to.w * x.to.h < mp * 0.9e6);
  const clips = fit.filter((x) => x.a.kind === 'video').length, pics = fit.length - clips;

  const go = async () => {
    let made = 0; const bad: string[] = [];
    for (const [i, x] of fit.entries()) {
      setBusy(`${i + 1} of ${fit.length}`);
      if (x.a.kind === 'video') {
        const r = await api.generate(method, { ...upscaleValues(method, x.a.id, x.to, x.from, model), __batch: x.c.id }, undefined, undefined, { ignoreWarnings: true });
        if (r.ok) made++; else bad.push(r.error);
      } else {
        const r = await api.mediaEdit(x.a.id, { op: 'upscale', toMp: mp });
        if (r.ok) { made++; patchCard(x.c.id, (c) => ({ ...c, extra: [...(c.extra ?? []), r.assetId], pick: r.assetId })); } else bad.push(r.error);
      }
    }
    notify(`Upscale: ${made} ${clips ? 'queued or done' : 'done'}${bad.length ? `, ${bad.length} failed (${bad[0]})` : ''}`);
    onClose();
  };

  return (
    <Dialog title="Upscale the selected cards" width="w2" onClose={onClose} footer={<><Button kind="quiet" onClick={onClose}>Cancel</Button><Button kind="primary" icon="upscale" disabled={!!busy || !fit.length || (clips > 0 && !ok)} onClick={() => void go()}>{busy ? `Working… ${busy}` : `Upscale ${fit.length}`}</Button></>}>
      <div className="row wrap"><span className="lbl">Upscale the cards'</span><Seg label="What to upscale" size="sm" value={source} onChange={setSource} options={[{ value: 'results', label: 'Chosen results' }, { value: 'inputs', label: 'Inputs' }]} /></div>
      <div className="row wrap"><span className="lbl">To about</span><select className="selc" style={{ width: 'auto' }} aria-label="Target megapixels" value={mp} onChange={(e) => setMp(Number(e.target.value))}>{MPS.filter((m) => m >= 0.3).map((m) => <option key={m} value={m}>{m} MP</option>)}</select>
        <span className="small dim">{clips} clip{clips === 1 ? '' : 's'} · {pics} picture{pics === 1 ? '' : 's'}{todo.length - fit.length > 0 ? ` · ${todo.length - fit.length} already that big` : ''}{capped ? ' · small clips stop at 4×' : ''}</span>
        <InfoTip>Each keeps its own shape. Clips use the upscaler chosen below and join the ComfyUI queue. Pictures are resized here with the app's standard resize (no AI).</InfoTip></div>
      {clips > 0 && <UpscaleMethods health={health} models={models} method={method} setMethod={setMethod} model={model} setModel={setModel} compact />}
      {!todo.length && <Notice tone="warn"><span>{source === 'results' ? 'The selected cards have no results yet.' : 'The selected cards have no pictures or clips.'}</span></Notice>}
    </Dialog>
  );
}
