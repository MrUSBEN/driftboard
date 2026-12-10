import { addPending } from './pendingPlace.ts';
import { AddSource } from './AddSource.tsx';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { askUser } from './Ask.tsx';
import { PrepInput } from './PrepInput.tsx';
import { SlotField } from './SlotField.tsx';
import { LoraCard } from './LoraCard.tsx';
import { checkPrompt, providedOf, detectPromptKind, KIND_LABEL } from './promptKind.ts';
import { Icon } from './ui/Icon.tsx';
import { Button, Chip, Empty, IconButton, Notice, Popover, Progress, Section, Spinner, Stepper, Tile, InfoTip } from './ui/ui.tsx';
import { SizeChooser, resolveSize, withSize, ratioText, type SizeChoice } from './size.tsx';
import { defaultSize, useDefaults } from './defaults.ts';
import { MentionBox, chipify, plainMentions, resolveMentions, type Cand } from './MentionBox.tsx';
import { C, api, thumbUrl, assignAssets, heldStartSeconds, imageSlots, inputIds, mediaSlots, mediaSlotKind, tagsOf, valuesOfDraft, type Draft, type Manifest, type PromptBlock, type PromptRecipe, type Slot } from './shared.tsx';
import { assetName } from './Canvas.tsx';
import { BlocksPanel } from './BlocksPanel.tsx';
import { activeBlocks, assemblePrompt } from '@driftboard/director/src/blocks.ts';

const IO = ['image', 'image_list', 'video', 'video_list', 'audio_list', 'lora_list'];

export function GenerateTab({ draft, setDraft, selectedAssets, stack, setStack }: { draft: Draft | null; setDraft: React.Dispatch<React.SetStateAction<Draft | null>>; selectedAssets: string[]; stack: Draft[]; setStack: (s: Draft[]) => void }) {
  const { profiles, story, assets, film } = useContext(C);
  const defs = useDefaults();
  const nameOf = (id: string) => { const a = assets.get(id); return a ? assetName(a, story.meta) : 'input'; };
  const kindOf = (id: string) => assets.get(id)?.kind;
  const [error, setError] = useState('');
  const [batch, setBatch] = useState(1);
  const [sent, setSent] = useState(false);
  const [options, setOptions] = useState<Record<string, string[]>>({});
  const [enh, setEnh] = useState<{ busy: boolean; warnings: string[]; error?: string }>({ busy: false, warnings: [] });
  const [moreOpen, setMoreOpen] = useState(false);
  const [heldBusy, setHeldBusy] = useState('');
  const dragIn = useRef<{ slot: string; i: number } | null>(null);
  useEffect(() => { setError(''); setSent(false); }, [draft]);
  useEffect(() => { setEnh({ busy: false, warnings: [] }); }, [draft?.profileId, draft?.title]);
  const pid = draft?.profileId ?? profiles.find((p) => p.kind === 'video')?.id ?? profiles[0]?.id;
  useEffect(() => { if (!pid) return; let live = true; void api.profileOptions(pid).then((o) => { if (live) setOptions(o); }).catch(() => {}); return () => { live = false; }; }, [pid]);
  /** The open story's film blocks (or the project default): every prompt carries them, the prompt box is only the action. */
  const [sb, setSb] = useState<{ blocks: PromptBlock[]; source: 'story' | 'project' | 'starter' }>({ blocks: [], source: 'starter' });
  useEffect(() => { let live = true; void api.storyBlocks(story.activeId ?? undefined).then((b) => { if (live) setSb(b); }).catch(() => {}); return () => { live = false; }; }, [story]);
  /** Your defaults from Settings → ComfyUI, and which optional nodes ComfyUI has: both decide what the form shows. */
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const [has, setHas] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!pid) return; let live = true;
    const need = [...new Set(profiles.find((p) => p.id === pid)?.slots.flatMap((s) => (s.type === 'boolean' && s.needsNodes) || []) ?? [])];
    void api.comfyPrefs().then((p) => { if (live) setSaved(p.profiles[pid]?.defaults ?? {}); }).catch(() => {});
    void (need.length ? api.comfyHas(need) : Promise.resolve({})).then((h) => { if (live) setHas(h); }).catch(() => {});
    return () => { live = false; };
  }, [pid, profiles]);
  // a Continue with held frames: take the clip's last frame as a picture, so it can be seen, enhanced and mentioned (as in the Story)
  const seamKey = draft?.seam && !draft.seam.asset ? `${draft.seam.clip}|${draft.seam.at ?? ''}` : '';
  useEffect(() => {
    const sm = draft?.seam; if (!seamKey || !sm) return; let live = true;
    void api.frameExtract(sm.clip, sm.at !== undefined ? { frame: Math.max(0, sm.at - 1) } : 'last', draft?.origin).then((r) => { if (live && r.ok) setDraft((c) => (c?.seam && c.seam.clip === sm.clip && c.seam.at === sm.at ? { ...c, seam: { ...c.seam, asset: r.assetId } } : c)); }).catch(() => {});
    return () => { live = false; };
  }, [seamKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const d0: Draft | null = profiles.length ? draft ?? { profileId: profiles.find((p) => p.kind === 'video')?.id ?? profiles[0]!.id, values: {}, inputs: {}, title: 'Create' } : null;
  const profile0 = d0 ? profiles.find((p) => p.id === d0.profileId) ?? profiles[0]! : null;
  const inKey = JSON.stringify(d0?.inputs ?? {});
  const tags = useMemo(() => (d0 && profile0 ? tagsOf(profile0, d0.inputs) : new Map<string, string>()), [profile0, inKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!d0 || !profile0) return <div className="pb"><Empty icon="chip" title="No models to use">Turn on at least one workflow in Settings › ComfyUI, or check that ComfyUI is running.</Empty></div>;
  const d: Draft = d0, profile: Manifest = profile0;
  const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
  /** Back to the form this one was opened from, with all its settings. */
  const popDraft = () => { const prev = stack[stack.length - 1]; if (!prev) return; setStack(stack.slice(0, -1)); setDraft(prev); };
  const setVal = (id: string, v: unknown) => set({ values: { ...d.values, [id]: v } });

  /* ---- inputs: everything ever put in stays with the form until you take it out; a model that cannot take some of it shows them as not used ---- */
  const heldSlot = (s: { role?: string }) => s.role === 'guide_start' || s.role === 'guide_end';
  const poolOf = (x: Draft) => [...new Set([...(x.pool ?? []), ...Object.entries(x.inputs).filter(([k]) => { const s = profile.slots.find((y) => y.id === k); return !s || (!heldSlot(s) && s.role !== 'guide_still'); }).flatMap(([, v]) => v)])];
  const changeProfile = (id: string) => {
    const p = profiles.find((x) => x.id === id)!;
    const pool = poolOf(d), kept = { ...(d.kept ?? {}), [profile.id]: { values: d.values, inputs: d.inputs } };
    const before = kept[id];
    let inputs: Record<string, string[]>;
    if (before) {   // back to a model used in this form: its inputs as they were, plus what came in since
      const heldIds = p.slots.filter((s) => heldSlot(s) || s.role === 'guide_still').map((s) => s.id);
      const own = Object.entries(before.inputs).filter(([k]) => !heldIds.includes(k)).flatMap(([, v]) => v).filter((a) => pool.includes(a));
      inputs = { ...assignAssets(p, [...new Set([...own, ...pool])], kindOf), ...Object.fromEntries(Object.entries(before.inputs).filter(([k]) => heldIds.includes(k))) };
    } else inputs = assignAssets(p, pool, kindOf);
    set({ profileId: id, values: { ...(before?.values ?? {}), prompt: d.values.prompt, ...(d.values.__action !== undefined ? { __action: d.values.__action } : {}) }, inputs, pool, kept });
  };
  const setInput = (slot: string, ids: string[]) => setDraft({ ...d, pool: [...new Set([...poolOf(d), ...ids])], inputs: { ...d.inputs, [slot]: ids } });
  /** Take an asset out of the form altogether. */
  const dropAsset = (id: string) => {
    const out = (m: Record<string, string[]>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.filter((x) => x !== id)]));
    setDraft({ ...d, pool: poolOf(d).filter((x) => x !== id), inputs: out(d.inputs), kept: d.kept ? Object.fromEntries(Object.entries(d.kept).map(([k, v]) => [k, { ...v, inputs: out(v.inputs) }])) : undefined });
  };
  /** Put a prepared (enhanced, resized, edited) picture in the place of another, everywhere in the form, chips in the prompt included. */
  const swapAsset = (from: string, to: string) => setDraft((c) => {
    const x = c ?? d; const map = (m: Record<string, string[]>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map((i) => (i === from ? to : i))]));
    const prompt = typeof x.values.prompt === 'string' ? x.values.prompt.split(`@[${from}]`).join(`@[${to}]`) : x.values.prompt;
    return { ...x, values: { ...x.values, prompt }, pool: (x.pool ?? []).map((i) => (i === from ? to : i)), inputs: map(x.inputs), kept: x.kept ? Object.fromEntries(Object.entries(x.kept).map(([k, v]) => [k, { ...v, inputs: map(v.inputs) }])) : undefined };
  });
  const openImg = imageSlots(profile).filter((s) => s.role !== 'guide_still');
  const stills = imageSlots(profile).filter((s) => s.role === 'guide_still');
  const held = mediaSlots(profile).filter(heldSlot), openMed = mediaSlots(profile).filter((s) => !heldSlot(s));
  const listImg = openImg.find((s) => s.type === 'image_list');
  /** Add things of any kind: each goes to the next free place for its kind; what does not fit stays with the form, unused. */
  const addAny = (ids: string[]) => {
    const inputs = { ...d.inputs };
    for (const id of ids) {
      const k = kindOf(id) ?? 'image';
      for (const s of k === 'image' ? openImg : openMed.filter((m) => mediaSlotKind(m) === k)) {
        const cur = inputs[s.id] ?? [], max = s.type === 'image' || s.type === 'video' ? 1 : s.max;
        if (cur.includes(id)) break;
        if (cur.length < max) { inputs[s.id] = [...cur, id]; break; }
      }
    }
    setDraft({ ...d, pool: [...new Set([...poolOf(d), ...ids])], inputs });
  };
  const used = new Set(inputIds(d.inputs));
  const parked = [...new Set([...poolOf(d), ...Object.values(d.kept ?? {}).flatMap((k) => Object.entries(k.inputs).filter(([s]) => !s.startsWith('guide_')).flatMap(([, v]) => v))])].filter((id) => !used.has(id) && assets.get(id));

  /** The first input picture/clip that has a size: what the "match input" sizes follow. */
  const src = (() => { for (const s of openImg) for (const id of d.inputs[s.id] ?? []) { const a = assets.get(id); if (a?.width && a.height) return a; } return undefined; })();
  const frameSlot = profile.kind === 'video' ? openImg.find((s) => s.role === 'first_frame') : undefined;
  const frame = frameSlot ? assets.get((d.inputs[frameSlot.id] ?? [])[0] ?? '') : undefined;
  const sizeUi = profile.slots.some((s) => s.type === 'enum' && !!(s as { customSize?: unknown }).customSize);
  const step = (profile.slots.find((s) => (s as Slot).customMultiple) as Slot | undefined)?.customMultiple ?? film.step ?? 8;
  const isSizeSlot = (s: Slot) => sizeUi && ((s.type === 'enum' && !!s.customSize) || (s.type === 'number' && /megapixel/.test(s.id)));
  /** The size this model starts with: its own default, else pictures / clips, else the project (Settings › Defaults). */
  const dflt = defaultSize(defs, profile, { purpose: 'film' }).choice;
  const dfltMp = (() => { try { return Math.round(resolveSize(dflt, film, null, step).mp * 100) / 100; } catch { return undefined; } })();
  /** What the chooser shows: the draft's own choice, else a custom size it already carries, else follow the first frame, else the default. */
  const choice: SizeChoice = (d.values.__size as SizeChoice | undefined) ?? (d.values.custom_width !== undefined ? { purpose: 'custom', w: Number(d.values.custom_width), h: Number(d.values.custom_height), ...(d.values.custom_multiple ? { step: Number(d.values.custom_multiple) } : {}) } : frame ? { purpose: 'match', mp: dflt.res ? undefined : dflt.mp ?? dfltMp, res: dflt.res, step: dflt.step } : dflt);
  const setChoice = (c: SizeChoice) => setVal('__size', c);
  /** The size this generation will run at, so inputs smaller than it can be flagged. */
  const targetMp = (() => { if (!sizeUi) return undefined; try { return Math.round(resolveSize(choice, film, src, step).mp * 100) / 100; } catch { return undefined; } })();
  /** Settings of this profile that are not inputs or the size; optional speed-ups only when ComfyUI has their nodes. */
  const settings = profile.slots.filter((s) => !IO.includes(s.type) && !isSizeSlot(s as Slot)
    && !(s.type === 'boolean' && s.needsNodes?.some((n) => !has[n]))
    && !(s.role === 'guide_frames' || s.role === 'guide_still_frame' || s.id === 'guide_audio'));
  const advanced = settings.filter((s) => s.advanced);
  const modelSlot = advanced.find((s) => s.type === 'enum' && (s.model === 'unet' || s.model === 'checkpoint')) as Slot | undefined;
  const shownOf = (s: Slot) => String(d.values[s.id] ?? saved[s.id] ?? s.wfDefault ?? '');
  const durSlot = profile.slots.find((s) => s.type === 'number' && s.role === 'duration') as (Slot & { min?: number; max?: number }) | undefined;
  /** The length this form starts with: the one saved for the model, else the project's shot length. */
  const durDefault = durSlot ? (saved[durSlot.id] as number | undefined) ?? Math.min(durSlot.max ?? 60, Math.max(durSlot.min ?? 1, defs.seconds?.[profile.id] ?? film.seconds)) : undefined;
  const secs = durSlot ? (d.values[durSlot.id] as number | undefined) ?? durDefault : undefined;
  const savedFor = (s: Slot) => (durSlot && s.id === durSlot.id ? durDefault : saved[s.id]);
  /** The draft as it runs: the length on screen is sent even when it was not touched. */
  const full: Draft = durSlot && d.values[durSlot.id] === undefined && durDefault !== undefined ? { ...d, values: { ...d.values, [durSlot.id]: durDefault } } : d;
  const useBlocks = profile.slots.some((s) => s.role === 'prompt') && profile.kind === 'video';
  const blocks = useBlocks ? activeBlocks(sb.blocks, d.blockUse) : [];

  /* ---- the prompt: @ chips stand for inputs; the model reads <Picture 2>, <Video 1>, ... ---- */
  const raw = String(d.values.prompt ?? '');
  const prompt = resolveMentions(raw, (id) => tags.get(id), (id) => (id === 'seam' ? 'the last frame of the clip before' : assets.get(id) ? nameOf(id) : undefined));
  const seamPic = d.seam?.asset && assets.get(d.seam.asset) ? d.seam.asset : undefined;
  const known: Record<string, { asset: string; label: string }> = { ...Object.fromEntries([...used, ...parked].map((id) => [id, { asset: id, label: nameOf(id) }])), ...(seamPic ? { seam: { asset: seamPic, label: 'Last frame of the clip before' } } : {}) };
  const short = (t: string) => t.replace(/[<>]/g, '').replace('Picture ', '').replace('Video ', 'V').replace('Audio ', 'A');
  const takesKind = (id: string) => (kindOf(id) === 'image' ? openImg.length > 0 : openMed.some((m) => mediaSlotKind(m) === kindOf(id)));
  const cands: Cand[] = [
    ...(seamPic ? [{ id: 'seam', asset: seamPic, label: 'Last frame of the clip before', n: 'last', sub: d.seam?.enhanced ? 'Enhanced · pinned at the end of the held frames' : 'End of the held frames' } as Cand] : []),
    ...[...tags].map(([id, t]) => ({ id, asset: id, label: nameOf(id), n: short(t), sub: t.replace(/[<>]/g, '') })),
    ...selectedAssets.filter((id) => !used.has(id) && takesKind(id)).slice(0, 6).map((id) => ({ id: 'add-' + id, asset: id, label: nameOf(id), sub: 'Selected on the canvas', add: async () => { addAny([id]); return id; } })),
  ];
  /** What the user wrote as the action (the prompt box holds the finished prompt after Enhance or Assemble). */
  const action = String(d.values.__action ?? raw);
  /** The prompt versions with the one on screen saved first when it was edited since (so going back never loses typing). */
  const versionsNow = () => {
    const list = [...(d.promptVersions ?? [])]; const at = d.promptAt ?? list.length - 1;
    if (!list.length) return [{ text: raw, label: 'Your text' }];
    if (list[at]?.text !== raw) list.push({ text: raw, label: 'Edited', action: d.values.__action as string | undefined });
    return list;
  };
  /** Show a new prompt and keep it as the newest version. */
  const addVersion = (text: string, label: string, actionText: string) => {
    const list = [...versionsNow(), { text, label, action: actionText }];
    set({ values: { ...d.values, __action: actionText, prompt: text }, promptVersions: list, promptAt: list.length - 1 });
  };
  const showVersion = (k: number) => {
    const list = versionsNow(); const v = list[k]; if (!v) return;
    set({ values: { ...d.values, prompt: v.text, __action: v.action }, promptVersions: list, promptAt: k });
  };
  const versions = d.promptVersions ?? []; const at = d.promptAt ?? versions.length - 1;
  const assemble = () => addVersion(assemblePrompt(action, blocks), 'Assembled', action);
  const saveBlockToStory = async (id: string, text: string) => {
    await api.storySetBlocks(sb.source === 'story' && story.activeId ? story.activeId : 'project', sb.blocks.map((b) => (b.id === id ? { ...b, text } : b)));
    setSb(await api.storyBlocks(story.activeId ?? undefined));
  };

  /** Turn the idea in the prompt box into a prompt written for this model (uses the LLM and the profile's guide). */
  const enhance = async () => {
    const inputs: { n: number; tag?: 'Picture' | 'Video' | 'Audio'; role: string; name?: string }[] = [];
    let n = 0;
    for (const s of openImg) for (const id of d.inputs[s.id] ?? []) {
      const role = s.role === 'first_frame' ? 'the literal first frame (opening frame) of the video' : s.role === 'last_frame' ? 'the literal last frame of the video' : s.type === 'image_list' ? 'reference picture' : 'input picture';
      inputs.push({ n: ++n, role, name: story.meta[id]?.name });
    }
    for (const s of openMed) {
      const tag = mediaSlotKind(s) === 'audio' ? 'Audio' as const : 'Video' as const;
      (d.inputs[s.id] ?? []).forEach((id, i) => inputs.push({ n: i + 1, tag, role: tag === 'Audio' ? 'reference audio: the voice or sound to keep' : 'reference video: the motion or look to follow', name: story.meta[id]?.name }));
    }
    // held frames are not a picture the prompt can point at: the LLM is told so (a Continue from the last frame alone is)
    const filled = (role: string) => held.some((s) => s.role === role && (d.inputs[s.id] ?? []).length > 0);
    const kind = filled('guide_end') ? 'bridge-held' as const : filled('guide_start') ? 'continue-held' as const : d.kind;
    setEnh({ busy: true, warnings: [] });
    const r = await api.llmEnhance({ profileId: profile.id, idea: prompt, seconds: secs, inputs, kind, blocks, previousPrompt: d.previous });
    if (r.ok) { setEnh({ busy: false, warnings: r.warnings }); addVersion(chipify(r.prompt, tags), `Enhanced ${versionsNow().filter((v) => v.label.startsWith('Enhanced')).length + 1}`, raw); }
    else if (r.error === 'Cancelled') setEnh({ busy: false, warnings: ['Stopped: the prompt was not changed.'] });
    else setEnh({ busy: false, warnings: [], error: r.error });
  };

  const promptSlot = profile.slots.find((s) => s.type === 'text' && s.role === 'prompt') as Slot | undefined;
  const go = async () => {
    setError('');
    const warns = checkPrompt(prompt, providedOf(profile.slots, d.inputs), profile.slots);
    if (warns.length) {
      const a = await askUser({ title: 'This prompt does not match its inputs', lines: warns, message: 'Run it anyway, or go back and change the prompt, the inputs or the model (a text-to-video model takes no pictures; a first/last-frame model needs them).', buttons: [{ id: 'cancel', label: 'Go back' }, { id: 'run', label: 'Run anyway', kind: 'danger' }] });
      if (a !== 'run') return;
    }
    let values = valuesOfDraft(profile, full); delete values.__match; delete values.__size; delete values.__action;
    if (promptSlot) values[promptSlot.id] = prompt;
    // the job remembers how its prompt was made, so Continue / Bridge from its clip can carry the same blocks on
    if (useBlocks) values.__prompt = { action: plainMentions(action, (id) => tags.get(id) ?? (assets.get(id) ? nameOf(id) : '')), blocks, storyId: story.activeId ?? undefined } satisfies PromptRecipe;
    if (sizeUi) values = withSize(values, resolveSize(choice, film, src, step));
    const n = Math.max(1, Math.min(12, batch)); const hasSeed = profile.slots.some((s) => s.role === 'seed');
    let failed = '';
    for (let i = 0; i < n; i++) {
      const v = { ...values }; if (n > 1 && hasSeed && (i > 0 || v.seed === undefined)) v.seed = Math.floor(Math.random() * 2 ** 31);   // each of a batch gets its own seed
      const r = await api.generate(profile.id, v, d.origin, d.shotId, { ignoreWarnings: true });
      if (!r.ok) { failed = r.error; break; }
      if (i === 0 && d.place) addPending(r.job.id, d.place);   // the first result of a batch goes to its place on the timeline
    }
    if (failed) setError(failed); else setSent(true);
  };

  const isVideo = profile.kind === 'video';
  const kind = detectPromptKind(prompt).kind;
  const warns = prompt.trim() ? checkPrompt(prompt, providedOf(profile.slots, d.inputs), profile.slots) : [];
  const size = sizeUi ? (() => { try { return resolveSize(choice, film, src, step); } catch { return null; } })() : null;
  const seedSlot = profile.slots.find((s) => s.role === 'seed');
  const seedText = seedSlot ? (d.values[seedSlot.id] !== undefined && batch === 1 ? `seed ${d.values[seedSlot.id]}` : 'a new seed for each result') : '';
  const words = prompt.trim() ? prompt.trim().split(/\s+/).length : 0;
  const hasInputs = openImg.length + mediaSlots(profile).length > 0;

  const tile = (slot: { id: string; type: string }, ids: string[], id: string, i: number, badge: string | undefined) => {
    const a = assets.get(id);
    const list = slot.type !== 'image' && slot.type !== 'video';
    return (
      <div className={`slotTile${a && a.kind !== 'image' ? ' media' : ''}`} key={slot.id + id + i} data-peek={id} draggable={list && ids.length > 1} title={`${nameOf(id)}${a?.width ? ` · ${a.width}×${a.height}` : ''}${list && ids.length > 1 ? ' · drag to change the order' : ''} · hold Alt to see it large`}
        onDragStart={(e) => { dragIn.current = { slot: slot.id, i }; e.dataTransfer.effectAllowed = 'move'; }} onDragOver={(e) => { if (dragIn.current?.slot === slot.id) e.preventDefault(); }}
        onDrop={(e) => { const from = dragIn.current; dragIn.current = null; if (!from || from.slot !== slot.id || from.i === i) return; e.preventDefault(); e.stopPropagation(); const l = [...ids]; const [x] = l.splice(from.i, 1); l.splice(i, 0, x!); setDraft({ ...d, inputs: { ...d.inputs, [slot.id]: l } }); }}>
        <Tile src={a?.kind === 'audio' ? undefined : thumbUrl(id)} kind={a?.kind === 'audio' ? 'audio' : 'image'} badge={badge} onRemove={() => dropAsset(id)} removeLabel="Remove this input">
          {a && <PrepInput id={id} selected={selectedAssets} targetMp={a.kind === 'image' ? targetMp : undefined} onReplace={(n) => swapAsset(id, n)} />}
          {a?.kind !== 'image' && a?.duration_ms ? <span className="dur">{(a.duration_ms / 1000).toFixed(1)} s</span> : null}
        </Tile>
      </div>
    );
  };
  const badgeOf = (id: string) => { const t = tags.get(id); return t ? short(t) : undefined; };
  const addKinds = [...new Set([...(openImg.length ? ['image' as const] : []), ...openMed.map(mediaSlotKind)])];
  const exclude = [...used];
  const selN = selectedAssets.filter((id) => takesKind(id) && !used.has(id)).length;
  const capText = listImg ? [`${listImg.type === 'image_list' ? listImg.max : 1} pictures`, ...openMed.map((m) => `${m.type === 'video' ? 1 : m.max} ${mediaSlotKind(m) === 'audio' ? 'sounds' : 'clips'}`)].join(', ') : '';
  const holds = held.some((s) => s.role === 'guide_start' && (d.inputs[s.id] ?? []).length > 0);
  /** One strip for everything the model is given; it stays in view while the prompt is written. */
  const strip = (
    <div className="refStrip">
      <div className="refHead"><Icon name="import" size="s" /><b>{listImg ? 'References' : 'Inputs'}</b><span className="xs faint">{listImg ? `up to ${capText}` : ''}</span><span className="sp" /><span className="xs faint">@ in the prompt points at one</span></div>
      <div className="refRow">
        {seamPic && holds && (
          <div className="slotTile seam" data-peek={seamPic} title="The last frame of the clip this one carries on from. Enhance it (Prepare) and it is pinned at the end of the held frames, so the clip goes on from a sharp picture.">
            <Tile src={thumbUrl(seamPic)} badge={d.seam?.enhanced ? 'Enhanced' : 'Last frame'}><PrepInput id={seamPic} selected={selectedAssets} targetMp={targetMp} onReplace={(n) => setDraft((c) => (c?.seam ? { ...c, seam: { ...c.seam, asset: n, enhanced: true } } : c))} /></Tile>
            {d.seam?.enhanced && <button type="button" className="linkBtn xs" title="Back to the plain last frame" onClick={() => set({ seam: { ...d.seam!, asset: undefined, enhanced: false } })}>Undo enhance</button>}
          </div>)}
        {openImg.filter((s) => s.type === 'image').map((s) => {
          const ids = d.inputs[s.id] ?? [];
          return <div className="slotOne" key={s.id}><span className="lbl">{s.label ?? s.id.replace(/_/g, ' ')}{s.type === 'image' && s.required && <span className="req" aria-label="required">*</span>}</span>
            {ids.length ? ids.map((id, i) => tile(s, ids, id, i, badgeOf(id))) : <AddSource kinds={['image']} max={1} selected={selectedAssets} exclude={exclude} className="tile add" what="Add a picture to the form." onPick={(p) => setInput(s.id, p.slice(0, 1))}><Icon name="plus" size="s" /><span>Add</span></AddSource>}</div>;
        })}
        {openImg.filter((s) => s.type === 'image_list').flatMap((s) => (d.inputs[s.id] ?? []).map((id, i, ids) => tile(s, ids, id, i, badgeOf(id))))}
        {openMed.filter((s) => s.type === 'video').map((s) => { const ids = d.inputs[s.id] ?? [], k = mediaSlotKind(s); return <div className="slotOne" key={s.id}><span className="lbl">{s.label ?? s.id.replace(/_/g, ' ')}{s.type === 'video' && s.required && <span className="req" aria-label="required">*</span>}</span>
          {ids.length ? ids.map((id, i) => tile(s, ids, id, i, badgeOf(id))) : <AddSource kinds={[k]} max={1} selected={selectedAssets} exclude={exclude} className="tile add" what={k === 'audio' ? 'Add a sound to the form.' : 'Add a clip to the form.'} onPick={(p) => setInput(s.id, p.slice(0, 1))}><Icon name="plus" size="s" /><span>Add</span></AddSource>}</div>; })}
        {openMed.filter((s) => s.type !== 'video').flatMap((s) => (d.inputs[s.id] ?? []).map((id, i, ids) => tile(s, ids, id, i, badgeOf(id))))}
        {(listImg || openMed.some((m) => m.type !== 'video')) && <AddSource kinds={addKinds} selected={selectedAssets} exclude={exclude} className="tile add" what="Add references to the form." onPick={addAny}><Icon name="plus" size="s" /><span>{selN ? `Add (${selN} selected)` : 'Add'}</span></AddSource>}
      </div>
      {parked.length > 0 && <div className="refRow parked"><span className="xs faint" title="They stay with this form and come back when you choose a model that takes them">Not used by this model</span>
        {parked.map((id) => <div className="slotTile mini" key={'p' + id} data-peek={id} title={nameOf(id)}><Tile src={kindOf(id) === 'audio' ? undefined : thumbUrl(id)} kind={kindOf(id) === 'audio' ? 'audio' : 'image'} onRemove={() => dropAsset(id)} removeLabel="Take it out of the form" /></div>)}</div>}
    </div>
  );
  /** The settings that belong to one held-frames input (shown with it, only when it is filled). */
  const paramsFor = (s: { id: string; role?: string }) => profile.slots.filter((p) => !IO.includes(p.type) && (s.role === 'guide_start' ? p.id === s.id + '_frames' || p.id === 'guide_audio' : p.id === s.id + '_frames'));
  const heldFilled = held.filter((s) => (d.inputs[s.id] ?? []).length > 0);
  const stillFilled = stills.filter((s) => (d.inputs[s.id] ?? []).length > 0);
  const heldSec = heldStartSeconds(profile, valuesOfDraft(profile, { ...full, values: { ...full.values, __heldSec: 0 } }));
  /** A clip chosen by hand: its last (or first) frames are cut out and held, as Continue on the canvas does. */
  const pickHeld = async (s: { id: string; role?: string }, clip: string) => {
    const start = s.role === 'guide_start'; setHeldBusy(start ? 'Taking the last frames of the clip…' : 'Taking the first frames of the clip…');
    const short2 = (assets.get(clip)?.duration_ms ?? 0) < 1400;   // already a cut of held frames
    const g = short2 ? null : await api.guideClip(clip, { side: start ? 'tail' : 'head', frames: 22 });
    setHeldBusy('');
    if (g && !g.ok) return setError(g.error);
    setDraft((c) => { const x = c ?? d; return { ...x, kind: start ? x.kind ?? 'continue' : 'bridge', inputs: { ...x.inputs, [s.id]: [g?.ok ? g.assetId : clip] }, values: g?.ok ? { ...x.values, [s.id + '_frames']: g.frames } : x.values, ...(start && g?.ok ? { seam: { clip } } : {}) }; });
  };
  const clearSlot = (s: { id: string; role?: string }) => { const { [s.id]: _gone, ...rest } = d.inputs; setDraft({ ...d, inputs: rest, ...(s.role === 'guide_start' ? { seam: undefined } : {}) }); };
  const moreInputs = held.length > 0 || stillFilled.length > 0 ? (
    <div className={'moreBar' + (moreOpen ? ' open' : '')}>
      <button type="button" className="moreH" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><Icon name="cont" size="s" /><b>More inputs</b><span className={'xs ' + (heldFilled.length ? 'inUse' : 'faint')}>{heldFilled.length ? heldFilled.map((s) => (s.role === 'guide_start' ? 'continues a clip' : 'arrives at a clip')).join(', ') : 'continue or bridge clips'}</span><span className="sp" /><Icon name={moreOpen ? 'chev' : 'chevR'} size="s" /></button>
      {moreOpen && <div className="moreB">
        {held.map((s) => { const ids = d.inputs[s.id] ?? []; return (
          <div className="field" key={s.id}><span className="lbl">{s.role === 'guide_start' ? 'Start from the end of' : 'Arrive at the start of'} <InfoTip>The new clip repeats the held frames. On the timeline a mark shows where the new part starts, so you can trim there.</InfoTip></span>
            <div className="row wrap" style={{ alignItems: 'flex-start' }}>
              {ids.map((id) => <div className="slotTile" key={id} data-peek={id}><Tile src={thumbUrl(id)} onRemove={() => clearSlot(s)} removeLabel="Remove" /></div>)}
              {!ids.length && <AddSource kinds={['video']} max={1} selected={selectedAssets} className="tile add" what="Pick a clip: its frames at that end are held." onPick={(p) => void pickHeld(s, p[0]!)}><Icon name="plus" size="s" /><span>Add</span></AddSource>}
              {ids.length > 0 && <div className="optSet" style={{ flex: 1 }}>{paramsFor(s).map((p) => <SlotField key={profile.id + p.id} slot={p as Slot} value={d.values[p.id]} onChange={(v) => setVal(p.id, v)} options={options[p.id]} saved={saved[p.id]} />)}</div>}
            </div></div>); })}
        {heldBusy && <div className="row"><Spinner /><span className="small">{heldBusy}</span></div>}
        {stillFilled.map((s) => <div className="field" key={s.id}><span className="lbl">Picture pinned at frame {String(d.values[s.id + '_frame'] ?? 0)}</span><div className="row"><div className="slotTile" data-peek={d.inputs[s.id]![0]}><Tile src={thumbUrl(d.inputs[s.id]![0]!)} onRemove={() => clearSlot(s)} removeLabel="Remove" /></div></div></div>)}
      </div>}
    </div>
  ) : null;
  return (
    <div className="create">
      <div className="ph"><h2>{d.title === 'Generate' ? 'Create' : d.title}</h2><span className="sp" /><Button size="sm" kind="quiet" icon="plus" title="Start a new empty form" onClick={() => { setStack([]); setDraft(null); setBatch(1); }}>New</Button></div>
      {stack.length > 0 && <div className="row backRow"><Button size="sm" kind="quiet" icon="back" title="Go back to the form you came from, with all its settings" onClick={popDraft}>Back to {stack[stack.length - 1]!.title}</Button>{stack.length > 1 && <span className="xs faint">{stack.map((x) => x.title).join(' › ')} › {d.title}</span>}</div>}
      <div className="pb">
        <ModelPicker profiles={profiles} current={profile} onPick={changeProfile} />
        {hasInputs || parked.length ? <>{strip}{moreInputs}</> : <Notice>{profile.title} takes no inputs: text only.</Notice>}
        {promptSlot && <Section title={isVideo && useBlocks && blocks.length ? 'Action' : 'Prompt'} icon="pencil" actions={prompt.trim() ? <span className={'chip ' + (warns.length ? 'bad' : 'ok')} title="What the prompt is written for, from the inputs it mentions"><Icon name={warns.length ? 'warn' : 'check'} size={12} />Reads as: {KIND_LABEL[kind]}</span> : undefined}>
          {d.previous && <div className="row"><Chip on icon="cont" title={d.previous} onRemove={() => set({ previous: undefined })} removeLabel="Do not use the previous clip's prompt">Previous clip's prompt</Chip><span className="xs faint">carried into Enhance</span></div>}
          <MentionBox live place="form" rows={6} value={raw} cands={cands} known={known} onSave={(v) => setDraft((c) => ({ ...(c ?? d), values: { ...(c ?? d).values, [promptSlot.id]: v } }))} placeholder={(isVideo && blocks.length ? 'What happens in this clip. The film blocks below add the look, place, characters and sound.' : isVideo ? 'What happens in this clip.' : 'Describe the picture.') + (hasInputs ? ' Type @ to point at an input.' : '')} />
          {warns.length > 0 && <Notice tone="bad">{warns.map((w, i) => <span key={i}>{w}</span>)}<span>Change the prompt, the inputs or the model.</span></Notice>}
          {enh.busy && <div className="working"><div className="row"><Spinner /><b className="small">Writing the prompt with the LLM…</b><InfoTip>Uses this model's guide. The GPU is freed afterwards if Settings › LLM says so.</InfoTip></div><Progress label="Writing the prompt" /></div>}
          {enh.warnings.length > 0 && <Notice tone="warn">{enh.warnings.map((w, i) => <span key={i}>{w}</span>)}</Notice>}
          {enh.error && <Notice tone="bad">{enh.error}<span>Check that the LLM server is running (top bar), then try again.</span></Notice>}
          <div className="row wrap">
            <Button size="sm" icon="wand" disabled={enh.busy || !prompt.trim()} title={blocks.length || d.previous ? 'Write the action up as a full prompt for this model: the film blocks and the previous clip are carried in (LLM)' : 'Write this idea up as a full prompt for the chosen model, using its guide (LLM)'} onClick={enhance}>{enh.busy ? 'Writing…' : 'Enhance'}</Button>
            {useBlocks && blocks.length > 0 && <Button size="sm" kind="quiet" disabled={!action.trim()} title="Put the action and the film blocks together without the LLM" onClick={assemble}>Assemble</Button>}
            <span className="sp" /><span className="xs faint">{words} word{words === 1 ? '' : 's'}</span>
          </div>
          {versions.length > 1 && <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }} title="Earlier versions of the prompt: what you wrote and each Enhance. Typing in between is kept as its own version.">
              <IconButton size="sm" icon="undo" label="Previous version of the prompt" disabled={at <= 0} onClick={() => showVersion(at - 1)} />
              <span className="xs dim" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flex: 1 }}>Version {Math.min(at, versions.length - 1) + 1}/{versions.length}: {versions[at]?.label ?? 'Edited'}{versions[at] && versions[at]!.text !== raw ? ' (edited)' : ''}</span>
              <IconButton size="sm" icon="redo" label="Next version of the prompt" disabled={at >= versions.length - 1} onClick={() => showVersion(at + 1)} />
              {at > 0 && <Button size="sm" kind="quiet" title="Back to what you wrote first" onClick={() => showVersion(0)}>Original</Button>}
            </div>}
          {useBlocks && <BlocksPanel blocks={sb.blocks} source={sb.source} use={d.blockUse ?? {}} onUse={(u) => set({ blockUse: u })} onSaveToStory={(id, t) => void saveBlockToStory(id, t)} storyName={story.stories.find((x) => x.id === story.activeId)?.name} />}
        </Section>}
        {profile.slots.filter((s) => s.type === 'lora_list').map((s) => <LoraCard key={profile.id + s.id} profileId={profile.id} slot={s as Slot} value={d.values[s.id]} saved={saved[s.id]} files={options[s.id]} onChange={(v) => setVal(s.id, v)} onSaved={(v) => setSaved((x) => ({ ...x, [s.id]: v }))} />)}
        {sizeUi && <Section title="Size" icon="fit" actions={size ? <span className="mono xs dim">{size.w}×{size.h}</span> : undefined}><SizeChooser value={choice} onChange={setChoice} src={src} frame={frame} step={step} /></Section>}
        {settings.some((s) => !s.advanced && s !== promptSlot) && <Section title="Settings" icon="settings">
          {settings.filter((s) => !s.advanced && s !== promptSlot).map((s) => <SlotField key={profile.id + s.id} slot={s as Slot} value={d.values[s.id]} onChange={(v) => setVal(s.id, v)} options={options[s.id]} saved={savedFor(s as Slot)} />)}
        </Section>}
        {advanced.length > 0 && <Section title="Advanced" icon="chip" count={modelSlot ? `· ${shownOf(modelSlot)}` : undefined} fold foldKey="createAdvanced" defaultOpen={false}>
          {advanced.map((s) => <SlotField key={profile.id + s.id} slot={s as Slot} value={d.values[s.id]} onChange={(v) => setVal(s.id, v)} options={options[s.id]} saved={saved[s.id]} />)}
          <span className="xs faint">For this generation only <InfoTip>Defaults for these live in Settings › ComfyUI. A change here is for this generation only.</InfoTip></span>
        </Section>}
      </div>
      <div className="pf">
        {sent && <Notice><span>Queued{batch > 1 ? ` ${batch}` : ''}. {batch > 1 ? 'They land' : 'It lands'} on the canvas{d.origin ? ' next to where it started' : ''} when done. <button type="button" className="linkBtn" onClick={() => window.dispatchEvent(new CustomEvent('driftboard-open-activity', { detail: 'jobs' }))}>Show in Activity</button></span></Notice>}
        {error && <Notice tone="bad"><span>{error}</span><span className="xs">Nothing was queued.</span></Notice>}
        <div className="row"><span className="lbl" style={{ whiteSpace: 'nowrap' }}>Results go to</span>
          <select className="selc" style={{ flex: 1, minWidth: 0 }} aria-label="Results go to" value={d.shotId ?? ''} onChange={(e) => set({ shotId: e.target.value || undefined })}>
            <option value="">the canvas only</option>
            {story.all.map(({ scene, shots }) => <optgroup key={scene.id} label={scene.name}>{shots.map((s) => <option key={s.id} value={s.id}>the canvas + shot “{s.name}”</option>)}</optgroup>)}
          </select></div>
        <div className="row">
          <Stepper value={batch} onChange={setBatch} label="Results" />
          <Button kind="primary" icon="create" style={{ flex: 1 }} onClick={go}>Generate{batch > 1 ? ` ${batch}` : ''}{size ? ` · ${size.w}×${size.h}` : ''}{isVideo && secs ? ` · ${secs} s` : ''}</Button>
        </div>
        <span className="xs faint">{profile.title}{size ? ` · ${size.mp.toFixed(2)} MP · ${ratioText(size.w, size.h)}` : ''}{seedText ? ` · ${seedText}` : ''}{isVideo && secs && heldSec ? ` · runs ${(Number(secs) + heldSec).toFixed(1)} s` : ''}{isVideo && secs && heldSec ? <InfoTip>The {heldSec.toFixed(1)} s of held frames come first (marked on the timeline).</InfoTip> : null}</span>
      </div>
    </div>
  );
}

/** Capabilities of a workflow profile in plain words: what it takes in. */
export function capsOf(p: Manifest): string[] {
  const out: string[] = [];
  if (p.slots.some((s) => s.role === 'prompt')) out.push('text');
  if (p.slots.some((s) => s.role === 'first_frame')) out.push('first frame');
  if (p.slots.some((s) => s.role === 'last_frame')) out.push('last frame');
  const list = p.slots.find((s) => s.type === 'image_list'); if (list && list.type === 'image_list') out.push(`pictures ×${list.max}`);
  if (p.slots.some((s) => s.type === 'image' && s.role !== 'first_frame' && s.role !== 'last_frame' && !/guide_still/.test(s.id))) out.push('picture');
  if (p.slots.some((s) => s.role === 'guide_start' || s.role === 'guide_end')) out.push('held frames');
  if (p.slots.some((s) => s.type === 'video_list')) out.push('video');
  if (p.slots.some((s) => s.type === 'audio_list')) out.push('sound');
  if (p.kind === 'video' && !p.slots.some((s) => s.type === 'image' || s.type === 'image_list' || s.type === 'video' || s.type === 'video_list')) out.push('no inputs');
  return out;
}

/** The model picker: each model with what it takes, grouped by video and pictures; models missing a file say so. */
function ModelPicker({ profiles, current, onPick }: { profiles: Manifest[]; current: Manifest; onPick: (id: string) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [health, setHealth] = useState<Record<string, boolean>>({});
  useEffect(() => { if (!anchor) return; let live = true; void api.comfyHealth().then((h) => { if (live) setHealth(Object.fromEntries(h.map((x) => [x.id, x.ok]))); }).catch(() => {}); return () => { live = false; }; }, [anchor]);
  const row = (p: Manifest) => (
    <button key={p.id} type="button" role="menuitem" className={'mi' + (p.id === current.id ? ' act' : '')} onClick={() => { setAnchor(null); if (p.id !== current.id) onPick(p.id); }}>
      <Icon name={p.kind === 'video' ? 'video' : 'image'} />
      <span className="mt"><b style={{ fontWeight: 600 }}>{p.title}</b>{p.id === current.id && <span className="rec">current</span>}
        <span className="capRow">{capsOf(p).map((c) => <span key={c} className="chip">{c}</span>)}{health[p.id] === false && <span className="chip bad"><Icon name="warn" size={11} />needs a model file or node</span>}</span></span>
    </button>
  );
  return (
    <div className="field">
      <span className="lbl">Model</span>
      <button type="button" className="btn modelBtn" aria-haspopup="menu" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <Icon name={current.kind === 'video' ? 'video' : 'image'} size="l" />
        <span className="mt"><b>{current.title}</b><span className="capRow">{capsOf(current).map((c) => <span key={c} className="chip">{c}</span>)}</span></span>
        <Icon name="chev" size="s" />
      </button>
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={Math.max(320, anchor.offsetWidth)} title="Model">
        <div className="dmenu modelList" role="menu" style={{ position: 'static', boxShadow: 'none', border: 0, padding: 0, background: 'transparent', minWidth: 0, maxWidth: 'none', animation: 'none', maxHeight: 'none' }}>
          {profiles.some((p) => p.kind === 'video') && <div className="mh">Video</div>}{profiles.filter((p) => p.kind === 'video').map(row)}
          {profiles.some((p) => p.kind !== 'video') && <div className="mh">Pictures</div>}{profiles.filter((p) => p.kind !== 'video').map(row)}
        </div>
        <span className="xs faint">Turn models on or off and set their defaults in Settings › ComfyUI.</span>
      </Popover>}
    </div>
  );
}
