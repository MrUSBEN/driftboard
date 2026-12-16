/* Upscale many cards at once: clips go through the AI upscalers, pictures through the image-edit model (all jobs). */
import { useContext, useState } from 'react';
import { C, api } from '../shared.tsx';
import { MPS, resolveSize } from '../sizeCalc.ts';
import { sizeInfo } from '../size.tsx';
import { EditModelRow, editValues, loadPrompt, useEditModel } from '../PrepInput.tsx';
import { scaleOf, upscaleTo, upscaleValues } from '../upscaleCalc.ts';
import { UpscaleMethods, useUpscalers } from '../UpscaleDialog.tsx';
import { Button, Dialog, Notice, Seg, InfoTip } from '../ui/ui.tsx';
import type { Card } from './model.ts';
import { patchCard } from './store.ts';

export function UpscaleCards({ cards, results, input, notify, onClose }: { cards: Card[]; results: (c: Card) => string | undefined; input: (c: Card) => string | undefined; notify: (m: string) => void; onClose: () => void }) {
  const { assets, profiles } = useContext(C);
  const edit = useEditModel(profiles), editor = edit.editor;
  const [prompt, setPrompt] = useState(loadPrompt);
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
      let r;
      if (x.a.kind === 'video') r = await api.generate(method, { ...upscaleValues(method, x.a.id, x.to, x.from, model), __batch: x.c.id }, undefined, undefined, { ignoreWarnings: true });
      else {
        const size = resolveSize({ purpose: 'match', mp }, { aspect: '16:9', mp: 1, seconds: 5 }, x.a, sizeInfo(editor!).step);
        r = await api.generate(editor!.id, { ...editValues(editor!, x.a.id, prompt, size), __batch: x.c.id }, undefined, undefined, { ignoreWarnings: true });
      }
      // the newest result stands for the card again
      if (r.ok) { made++; patchCard(x.c.id, (c) => { const { pick: _pick, ...rest } = c; return rest; }); } else bad.push(r.error);
    }
    try { localStorage.setItem('driftboard.enhancePrompt', prompt); } catch { /* ignore */ }
    notify(`Upscale: ${made} queued${bad.length ? `, ${bad.length} failed (${bad[0]})` : ''}`);
    onClose();
  };

  return (
    <Dialog title="Upscale the selected cards" width="w2" onClose={onClose} footer={<><Button kind="quiet" onClick={onClose}>Cancel</Button><Button kind="primary" icon="upscale" disabled={!!busy || !fit.length || (clips > 0 && !ok) || (pics > 0 && !editor)} onClick={() => void go()}>{busy ? `Working… ${busy}` : `Upscale ${fit.length}`}</Button></>}>
      <div className="row wrap"><span className="lbl">Upscale the cards'</span><Seg label="What to upscale" size="sm" value={source} onChange={setSource} options={[{ value: 'results', label: 'Chosen results' }, { value: 'inputs', label: 'Inputs' }]} /></div>
      <div className="row wrap"><span className="lbl">To about</span><select className="selc" style={{ width: 'auto' }} aria-label="Target megapixels" value={mp} onChange={(e) => setMp(Number(e.target.value))}>{MPS.filter((m) => m >= 0.3).map((m) => <option key={m} value={m}>{m} MP</option>)}</select>
        <span className="small dim">{clips} clip{clips === 1 ? '' : 's'} · {pics} picture{pics === 1 ? '' : 's'}{todo.length - fit.length > 0 ? ` · ${todo.length - fit.length} already that big` : ''}{capped ? ' · small clips stop at 4×' : ''}</span>
        <InfoTip>Each keeps its own shape and joins the queue. Clips use the upscaler chosen below; pictures are redone by the edit model with the prompt below.</InfoTip></div>
      {pics > 0 && (editor ? <label className="upPrompt"><span className="lbl">Pictures: what the edit model is asked</span><textarea className="ta" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }} /></label> : <Notice tone="warn"><span>No image-edit workflow is installed, so pictures cannot be upscaled.</span></Notice>)}
      {pics > 0 && <EditModelRow {...edit} disabled={!!busy} />}
      {clips > 0 && <UpscaleMethods health={health} models={models} method={method} setMethod={setMethod} model={model} setModel={setModel} compact />}
      {!todo.length && <Notice tone="warn"><span>{source === 'results' ? 'The selected cards have no results yet.' : 'The selected cards have no pictures or clips.'}</span></Notice>}
    </Dialog>
  );
}
