import '../editArea/editArea.css';
/* Edit workspace: the AI edit panel (right side). Without an AI layer it starts a new edit from the selection (or the whole picture); with one it shows how that
   layer was made and lets everything be changed: its results, how it blends in, its selection, more results. */
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { C, api, imageSlots, thumbUrl } from '../shared.tsx';
import { sizeInfo } from '../size.tsx';
import { PrepInput, SizeRow } from '../PrepInput.tsx';
import { StepSettings } from '../StepSettings.tsx';
import { AddSource } from '../AddSource.tsx';
import { MentionBox, resolveMentions } from '../MentionBox.tsx';
import { assetName } from '../Canvas.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Button, Notice, Spinner, Stepper, Tile, Toggle, InfoTip } from '../ui/ui.tsx';
import { emit, requestDraw, setPeek, setSelection, useSketches, type SLayer, type STab } from './model.ts';
import { KEEP, aiModels, blend, catchUp, changeAi, defFeather, generate, isBlending, newAi, picture, planSize, printDiffers, printOf, selOfAi, setAiSel, zoomRect } from './ai.ts';
import { selBounds } from './selection.ts';
import type { AiData, AiSettings } from './aiData.ts';

/** The form of a new edit, kept while the document is open. */
const forms = new WeakMap<STab, AiData>();

export function AiPanel({ tab: t, layer, selected, notify, onNew, pictureName }: { tab: STab; /** the chosen AI layer (none: a new edit) */ layer: SLayer | null; selected: string[]; notify: (m: string) => void; onNew: () => void; pictureName: string }) {
  const { assets, profiles, story } = useContext(C); const { rev } = useSketches();
  const [, force] = useState(0), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [count, setCount] = useState(1);
  const [writing, setWriting] = useState(false), [before, setBefore] = useState<string | null>(null);
  const models = aiModels(profiles);
  useEffect(() => { void catchUp(t); setErr(''); setBefore(null); }, [t, layer]);
  useEffect(() => () => setPeek(null), [layer]);
  let form = layer?.ai ?? forms.get(t); if (!form) { form = newAi(t, models[0]?.id ?? ''); forms.set(t, form); }
  const a = form, model = models.find((m) => m.id === a.profileId) ?? models[0];
  const nameOf = (id: string) => { const x = assets.get(id); return x ? assetName(x, story.meta) : 'picture'; };
  const set = (p: Partial<AiData>) => { if (layer) changeAi(t, layer, p, 'AI edit form'); else Object.assign(a, p); force((n) => n + 1); };
  const setSt = (p: Partial<AiSettings>) => { if (!layer) return; changeAi(t, layer, { settings: { ...layer.ai!.settings, ...p } }, 'Blending'); void blend(layer); force((n) => n + 1); };
  const sel = layer ? selOfAi(t, layer) : t.sel, rect = zoomRect(t, sel, a.zoom), planned = model ? planSize(t, a, rect, model) : null, inW = rect?.w ?? t.w, inH = rect?.h ?? t.h;
  const maxRefs = model ? imageSlots(model).reduce((n, s) => n + (s.type === 'image_list' ? s.max : 1), 0) - 1 : 0;
  const b = sel ? selBounds(sel) : null, side = Math.min(t.w, t.h);
  const run = async () => { if (!model || busy) return; setBusy(true); setErr(''); try { const r = await generate({ t, layer: layer ?? undefined, form: a, sel: t.sel, count, model }); if (!r.ok) setErr(r.error); else if (!layer) { forms.delete(t); if (t.sel) setSelection(t, null); } } catch (e) { setErr((e as Error).message); } setBusy(false); emit(); };
  /** The LLM writes the prompt for this model from what is asked; the old text can be brought back. */
  const enhance = async () => {
    if (!model || !a.prompt.trim()) return; setWriting(true); setErr('');
    try {
      const idea = resolveMentions(a.prompt, (id) => (id === 'this' ? '<Picture 1>' : a.refs.includes(id) ? `<Picture ${a.refs.indexOf(id) + 2}>` : undefined), () => undefined);
      const r = await api.llmEnhance({ profileId: model.id, idea, inputs: [{ n: 1, role: 'the picture to edit', name: pictureName }, ...a.refs.map((x, i) => ({ n: i + 2, role: 'reference picture', name: nameOf(x) }))] });
      if (!r.ok) { if (r.error !== 'Cancelled') setErr(r.error); } else { setBefore(a.prompt); set({ prompt: r.prompt }); }
    } catch (e) { setErr((e as Error).message); }
    setWriting(false);
  };
  // did the picture below change since this was made?
  const stale = useMemo(() => !!layer?.ai && printDiffers(layer.ai.print, printOf(t, layer.id)), [rev, layer, t]);   // eslint-disable-line react-hooks/exhaustive-deps
  const results = layer?.ai?.results ?? [], working = results.filter((r) => r.state === 'queued' || r.state === 'running').length, shown = results.find((r) => r.asset && r.asset === a.cur);
  const holding = useRef(false);
  const holdOff = () => { if (!holding.current) return; holding.current = false; setPeek(null); if (layer) layer.visible = true; requestDraw(); };
  const holdOrig = () => { if (layer) { holding.current = true; layer.visible = false; requestDraw(); } };
  const holdWhole = () => { if (!shown?.asset || !layer) return; holding.current = true; const dx = layer.x - a.px, dy = layer.y - a.py, r = shown.rect ?? { x: 0, y: 0, w: shown.w, h: shown.h }; void picture(shown.asset).then((c) => { if (holding.current) setPeek({ canvas: c, x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }); }); };
  const hold = (f: () => void) => ({ onPointerDown: f, onPointerUp: holdOff, onPointerLeave: holdOff, onPointerCancel: holdOff });
  const num = (label: string, key: keyof AiSettings, min: number, max: number, unit: string, k = 1, title?: string) => (
    <label className="eaNum" title={title}><span>{label}</span><input type="range" min={min} max={max} step={1} value={a.settings[key] * k} aria-label={label} onChange={(e) => setSt({ [key]: Number(e.target.value) / k })} /><input className="inp mono" type="number" min={min} max={max} step={1} aria-label={`${label} value`} value={Math.round(a.settings[key] * k * 100) / 100} onChange={(e) => setSt({ [key]: (Number(e.target.value) || 0) / k })} /><i>{unit}</i></label>
  );
  return (
    <div className="aiPanel noPeek">
      <div className="row"><b className="small">{layer ? layer.name : 'New AI edit'}</b><span className="sp" style={{ flex: 1 }} />{layer && <Button size="sm" kind="quiet" icon="plus" title="Start another AI edit on top of everything" onClick={onNew}>New edit</Button>}</div>
      {err && <Notice tone="bad">{err}</Notice>}
      {layer
        ? <div className="row wrap"><span className="xs faint">{sel ? `Changes ${Math.round(b!.x1 - b!.x0)} × ${Math.round(b!.y1 - b!.y0)} px` : 'Changes the whole picture'}</span><Button size="sm" kind="quiet" icon="marquee" disabled={!sel} title="Select what this edit may change, to adjust it with the selection tools" onClick={() => setSelection(t, sel)}>Load its selection</Button><Button size="sm" kind="quiet" disabled={!t.sel} title="The current selection becomes what this edit may change; the results stay" onClick={() => { setAiSel(t, layer, t.sel); notify('The edit uses the current selection now'); }}>Use current selection</Button></div>
        : <span className="xs faint">{sel ? `Only the selection changes (${Math.round(b!.x1 - b!.x0)} × ${Math.round(b!.y1 - b!.y0)} px)` : 'Changes the whole picture'}{!sel && <InfoTip>Nothing is selected: the whole picture may change. Select a part with M, N, L or Q to change only that.</InfoTip>}</span>}
      <MentionBox live rows={4} place="form" value={a.prompt} onSave={(v) => { if (v !== a.prompt) set({ prompt: v }); }} onCtrlEnter={() => void run()} placeholder="What should change? Type @ to point at this picture or a reference."
        known={{ this: { asset: shown?.source ?? t.origin ?? '', label: 'This picture' }, ...Object.fromEntries(a.refs.map((r) => [r, { asset: r, label: nameOf(r) }])) }} cands={[{ id: 'this', asset: shown?.source ?? t.origin ?? '', label: 'This picture', n: 1 }, ...a.refs.map((r, i) => ({ id: r, asset: r, label: nameOf(r), n: i + 2, sub: 'Reference' }))]} />
      <div className="row"><Button size="sm" icon="wand" disabled={writing || !a.prompt.trim() || !model} title="The LLM writes the prompt for this model, following its guide" onClick={() => void enhance()}>{writing ? 'Writing…' : 'Enhance'}</Button>{before !== null && <Button size="sm" kind="quiet" icon="undo" onClick={() => { set({ prompt: before }); setBefore(null); }}>My text</Button>}</div>
      <div className="row" title={KEEP}><Toggle on={a.keep} label="Ask to keep everything else the same" onChange={(v) => set({ keep: v })} /><span className="small">Ask to keep everything else the same</span></div>
      {maxRefs > 0 && <><span className="lbl">References <span className="faint">up to {maxRefs}</span></span><div className="row wrap" style={{ alignItems: 'flex-end' }}>{a.refs.map((r, i) => <div key={r} data-peek={r}><Tile src={thumbUrl(r)} badge={String(i + 2)} onRemove={() => set({ refs: a.refs.filter((x) => x !== r) })}><PrepInput id={r} selected={selected} onReplace={(n) => set({ refs: a.refs.map((x) => (x === r ? n : x)), prompt: a.prompt.split(`@[${r}]`).join(`@[${n}]`) })} /></Tile></div>)}
        {a.refs.length < maxRefs && <AddSource kinds={['image']} max={maxRefs - a.refs.length} selected={selected} exclude={a.refs} className="tile add" what="Add reference pictures for the edit." onPick={(p) => set({ refs: [...new Set([...a.refs, ...p])].slice(0, maxRefs) })}><Icon name="plus" size="s" /><span>Reference</span></AddSource>}</div></>}
      {models.length > 1 && <label className="field"><span className="lbl">Model</span><select className="selc" value={model?.id} onChange={(e) => set({ profileId: e.target.value, values: {} })}>{models.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>}
      <div className="row" title="The model sees only the selection with some room around it, at full detail. Good for faces and small things."><Toggle on={a.zoom} label="Zoom in" onChange={(v) => set({ zoom: v })} /><span className="small">Zoom in on the selection</span>{a.zoom && sel && !rect && <span className="xs faint">(the selection is already most of the picture)</span>}</div>
      {model && sizeInfo(model).ok && <SizeRow label="Model works at" ratio={inW / inH} step={sizeInfo(model).step} value={a.out} onChange={(v) => set({ out: v })} />}
      {planned && <span className="xs faint mono">{'→'} {planned.w}×{planned.h} · {planned.mp.toFixed(2)} MP, fitted back to {inW}×{inH}</span>}
      {model && <StepSettings key={model.id} profile={model} foldKey="areaSettings" note="for this edit only" values={a.values} onChange={(k, v) => set({ values: { ...a.values, [k]: v } })} onReset={() => set({ values: {} })} />}
      {!model && <Notice tone="warn">No image-edit model is turned on (Settings › ComfyUI).</Notice>}
      {stale && <Notice tone="warn">The picture below changed since this was made. Generate makes new results from how it is now.</Notice>}
      <div className="row"><Stepper value={count} onChange={setCount} label="Results" max={8} /><Button kind="primary" icon="create" style={{ flex: 1 }} disabled={!model || busy} onClick={() => void run()}>{busy ? 'Sending…' : working ? `Generate more (${working} running)` : layer ? 'Generate more' : 'Generate'}</Button></div>
      {results.length > 0 && <><span className="lbl">Results</span><div className="eaResults">
        {results.map((r) => <button key={r.job} type="button" className={'eaRes' + (r.asset && r.asset === a.cur ? ' on' : '')} disabled={!r.asset} title={r.error ?? (r.asset ? 'Use this result' : '')} onClick={() => { changeAi(t, layer!, { cur: r.asset! }, 'Use another result'); void blend(layer!); force((n) => n + 1); }}>{r.asset ? <img src={thumbUrl(r.asset)} alt="" /> : r.state === 'failed' ? <Icon name="warn" /> : <span className="small">{r.state === 'running' ? `${Math.round((r.pct ?? 0) * 100)}%` : 'Queued'}</span>}</button>)}
      </div></>}
      {layer && shown && <div className="eaAdjust">
        <div className="row"><Button size="sm" title="Hold to see the picture without this edit" {...hold(holdOrig)}>Hold: without it</Button><Button size="sm" title="Hold to see everything the model made" {...hold(holdWhole)}>Hold: whole result</Button>{isBlending(layer) && <Spinner />}</div>
        <div className="row"><span className="lbl">How it blends in</span><span className="sp" style={{ flex: 1 }} /><Button size="sm" kind="quiet" icon="undo" title="Soft edge, grow, strength, colour and nudge back to the start" onClick={() => setSt({ grow: 0, feather: defFeather(side), opacity: 1, match: 1, dx: 0, dy: 0 })}>Defaults</Button></div>
        {num('Soft edge', 'feather', 1, Math.round(side * 0.15), 'px')}
        {num('Grow', 'grow', -Math.round(side * 0.08), Math.round(side * 0.15), 'px', 1, 'Makes the selection larger or smaller')}
        {num('Strength', 'opacity', 0, 100, '%', 100)}
        {num('Match colour', 'match', 0, 100, '%', 100, 'Takes out the colour and light difference measured around the selection')}
        <div className="row"><span className="small" style={{ width: 78 }}>Nudge</span><span className="xs faint">x</span><input className="inp mono" type="number" step={1} style={{ width: 62 }} aria-label="Nudge x" value={a.settings.dx} onChange={(e) => setSt({ dx: Number(e.target.value) || 0 })} /><span className="xs faint">y</span><input className="inp mono" type="number" step={1} style={{ width: 62 }} aria-label="Nudge y" value={a.settings.dy} onChange={(e) => setSt({ dy: Number(e.target.value) || 0 })} /><span className="xs faint">px</span></div>
        {sel && (a.cut ?? 0) > 0.18 && <Notice tone="warn"><span>The edit also changed what lies right outside the selection ({Math.round(a.cut! * 100)}% of its border), so something may be cut off.</span><Button size="sm" onClick={() => setSt({ grow: a.settings.grow + Math.round(side * 0.025) })}>Grow the selection</Button></Notice>}
      </div>}
    </div>
  );
}
