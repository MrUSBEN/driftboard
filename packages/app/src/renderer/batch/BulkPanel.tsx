/* Several cards selected: only what they share is offered, built from each model's own settings. A change goes to every
   card it applies to; a field that differs says Mixed and stays as it is until it is changed. */
import { useContext, useEffect, useState } from 'react';
import { C, api, type Draft, type Manifest, type Slot } from '../shared.tsx';
import { SlotField } from '../SlotField.tsx';
import { LoraCard } from '../LoraCard.tsx';
import { SizeChooser } from '../size.tsx';
import { useDefaults } from '../defaults.ts';
import { Button, Chip, Section, Seg, Stepper, InfoTip } from '../ui/ui.tsx';
import { IO, formModel, isEnhanced, switchModel, versionsOf, type FormEnv } from '../formModel.ts';
import { addLine, shared, type Card } from './model.ts';
import { select, setDraft } from './store.ts';

const Mixed = ({ on }: { on: boolean }) => (on ? <span className="mixed">Mixed</span> : null);

export function BulkPanel({ cards }: { cards: Card[] }) {
  const { assets, profiles, film } = useContext(C);
  const defs = useDefaults();
  const kindOf = (id: string) => assets.get(id)?.kind;
  const profileOf = (c: Card) => profiles.find((p) => p.id === c.draft.profileId);
  const groups = new Map<string, Card[]>(); for (const c of cards) groups.set(c.draft.profileId, [...(groups.get(c.draft.profileId) ?? []), c]);
  const only: Manifest | undefined = groups.size === 1 ? profileOf(cards[0]!) : undefined;
  const [line, setLine] = useState('');
  const [mode, setMode] = useState<'add' | 'replace'>('add');
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const [options, setOptions] = useState<Record<string, string[]>>({});
  const [has, setHas] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setSaved({}); setOptions({}); if (!only) return; let live = true;
    void api.comfyPrefs().then((p) => { if (live) setSaved(p.profiles[only.id]?.defaults ?? {}); }).catch(() => {});
    void api.profileOptions(only.id).then((o) => { if (live) setOptions(o); }).catch(() => {});
    const need = [...new Set(only.slots.flatMap((s) => (s.type === 'boolean' && s.needsNodes) || []))];
    if (need.length) void api.comfyHas(need).then((h) => { if (live) setHas(h); }).catch(() => {});
    return () => { live = false; };
  }, [only?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  const env: FormEnv = { assets, meta: {}, film, defs, saved: only ? saved : {}, blocks: [], nameOf: () => 'input' };
  const models = cards.flatMap((c) => { const p = profileOf(c); return p ? [{ c, p, m: formModel(c.draft, p, env) }] : []; });
  const patch = (list: Card[], fn: (d: Draft) => Draft) => { for (const c of list) setDraft(c.id, fn); };
  const setValue = (list: Card[], key: string, v: unknown) => patch(list, (d) => { const values = { ...d.values }; if (v === undefined) delete values[key]; else values[key] = v; return { ...d, values }; });

  const withSize = models.filter((x) => x.m.sizeUi), withDur = models.filter((x) => x.m.durSlot);
  const size = shared(withSize.map((x) => x.m.choice));
  const secs = shared(withDur.map((x) => x.m.secs));
  const lengths = withDur.length ? { min: Math.max(...withDur.map((x) => x.m.durSlot!.min ?? 1)), max: Math.min(...withDur.map((x) => x.m.durSlot!.max ?? 60)) } : null;
  const takes = shared(cards.map((c) => c.draft.takes ?? 1));
  const model = shared(cards.map((c) => c.draft.profileId));
  const of = (n: number) => (n < cards.length ? <span className="xs faint">{n} of {cards.length}</span> : null);

  const settings = only && models[0] ? only.slots.filter((s) => !IO.includes(s.type) && !models[0]!.m.isSizeSlot(s as Slot) && s.role !== 'prompt' && s.role !== 'duration' && s.type !== 'text'
    && !(s.type === 'boolean' && s.needsNodes?.some((n) => !has[n])) && s.role !== 'guide_frames' && s.role !== 'guide_still_frame' && !/^guide_/.test(s.id)) : [];
  const field = (s: Slot) => { const v = shared(cards.map((c) => c.draft.values[s.id])); return <div key={s.id} className={v.mixed ? 'isMixed' : ''}><Mixed on={v.mixed} /><SlotField slot={s} value={v.value} onChange={(x) => setValue(cards, s.id, x)} options={options[s.id]} saved={v.mixed ? undefined : saved[s.id]} /></div>; };

  const apply = () => {
    const t = line.trim(); if (!t) return;
    patch(cards, (d) => {
      // after what the user wrote, not after the LLM's version of it: the next Enhance writes from both together
      const base = isEnhanced(d) ? String(d.values.__action ?? d.values.prompt ?? '') : String(d.values.prompt ?? '');
      const text = mode === 'add' ? addLine(base, t) : t;
      const list = [...versionsOf(d), { text, label: mode === 'add' ? 'Line added' : 'Replaced' }];
      const values: Record<string, unknown> = { ...d.values, prompt: text }; delete values.__action;
      return { ...d, values, promptVersions: list, promptAt: list.length - 1 };
    });
    setLine('');
  };
  const enhanced = cards.filter((c) => isEnhanced(c.draft)).length;

  return (
    <div className="create bulk">
      <div className="ph"><h2>{cards.length} cards</h2><InfoTip>A change goes to every selected card it applies to. “Mixed” fields stay as they are until you change them.</InfoTip></div>
      <div className="pb">
        {groups.size > 1 && <div className="row wrap" aria-label="Narrow to one model">{[...groups].map(([id, list]) => <Chip key={id} onClick={() => select(list.map((c) => c.id))} title="Select only these, to see all of this model's settings">{profiles.find((p) => p.id === id)?.title ?? 'Model is off'} {list.length}</Chip>)}</div>}
        <label className="field"><span className="lbl">Model <Mixed on={model.mixed} /></span>
          <select className="selc" aria-label="Model" value={model.value ?? ''} onChange={(e) => { const to = profiles.find((p) => p.id === e.target.value); if (to) patch(cards, (d) => switchModel(d, profiles.find((p) => p.id === d.profileId) ?? to, to, kindOf)); }}>
            {model.mixed && <option value="">Mixed</option>}
            <optgroup label="Video">{profiles.filter((p) => p.kind === 'video').map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</optgroup>
            <optgroup label="Pictures">{profiles.filter((p) => p.kind !== 'video').map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</optgroup>
          </select></label>
        <div className="row wrap">
          {lengths && <label className="field"><span className="lbl">Length (s) {of(withDur.length)} <Mixed on={secs.mixed} /></span>
            <input className="inp mono" type="number" style={{ width: 90 }} aria-label="Length in seconds" min={lengths.min} max={lengths.max} placeholder={secs.mixed ? 'Mixed' : ''} value={secs.value ?? ''} onChange={(e) => { const v = e.target.value === '' ? undefined : Number(e.target.value); for (const x of withDur) setValue([x.c], x.m.durSlot!.id, v); }} /></label>}
          <div className="field"><span className="lbl">Results each <Mixed on={takes.mixed} /></span><Stepper label="Results each" value={takes.value ?? 1} onChange={(n) => patch(cards, (d) => ({ ...d, takes: n }))} /></div>
        </div>
        <Section title="Prompts" icon="pencil" actions={<span className="xs faint">{enhanced} of {cards.length} written</span>}>
          <textarea className="ta" rows={3} aria-label="A line for every selected card" placeholder="A line for every selected card" value={line} onChange={(e) => setLine(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <div className="row"><Seg label="How the line applies" size="sm" value={mode} onChange={setMode} options={[{ value: 'add', label: 'Add to each' }, { value: 'replace', label: 'Replace' }]} /><span className="sp" /><Button size="sm" disabled={!line.trim()} onClick={apply}>Apply</Button></div>
        </Section>
        {withSize.length > 0 && <Section title="Size" icon="fit" actions={<>{of(withSize.length)}<Mixed on={size.mixed} /></>}>
          <SizeChooser value={size.value ?? withSize[0]!.m.choice} onChange={(c) => setValue(withSize.map((x) => x.c), '__size', c)} step={withSize[0]!.m.step} />
        </Section>}
        {settings.some((s) => !s.advanced && s.type !== 'lora_list') && <Section title="Settings" icon="settings">{settings.filter((s) => !s.advanced).map((s) => field(s as Slot))}</Section>}
        {only && only.slots.filter((s) => s.type === 'lora_list').map((s) => { const v = shared(cards.map((c) => c.draft.values[s.id])); return <div key={s.id}><Mixed on={v.mixed} /><LoraCard profileId={only.id} slot={s as Slot} value={v.value} saved={saved[s.id]} files={options[s.id]} onChange={(x) => setValue(cards, s.id, x)} onSaved={(x) => setSaved((y) => ({ ...y, [s.id]: x }))} /></div>; })}
        {settings.some((s) => s.advanced) && <Section title="Advanced" icon="chip" fold foldKey="batchAdvanced" defaultOpen={false}>{settings.filter((s) => s.advanced).map((s) => field(s as Slot))}</Section>}
      </div>
    </div>
  );
}
