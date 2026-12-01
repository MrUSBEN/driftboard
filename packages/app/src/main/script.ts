/* The Script panel of the Story: paste a script, the LLM writes a small bible (characters, places) and plans the shots; the ticked ones become normal
   Story cards and the bible's pictures go to the reference shelf. It uses the same planner as Auto, but each story has its own plan here. */
import type { Project } from '@driftboard/core';
import { DirectorService, shotNames, type Bible, type DirectorState, type Progress, type ShotBrief, type TargetProfile } from '@driftboard/director';
import type { LlmHub } from './llmHub.ts';

export type ElCat = 'characters' | 'places' | 'props';
export interface ScriptView { state: DirectorState; running: boolean; /** "scene:index" of planned shots that are in the story -> the Story shot */ added: Record<string, string>; scenes: { id: string; heading: string }[]; targets: { id: string; title: string; longest: number }[] }
export interface ScriptPlanOpts { text: string; style: string; targetId?: string; maxPart?: number; /** plan the shots again, keep the bible */ keepBible?: boolean }
export type ScriptEvent = { storyId: string; progress?: Progress; changed?: boolean };
interface Links { added: Record<string, string>; /** Story shot -> bible elements in it, for pictures that arrive later */ els: Record<string, string[]> }

const GROUP: Record<ElCat, string> = { characters: 'Characters', places: 'Places', props: 'Props' };
const ROLE: Record<ElCat, string> = { characters: 'person', places: 'place', props: 'prop' };
const CATS: ElCat[] = ['characters', 'places', 'props'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const end = (s: string) => { const t = s.trim(); return !t || /[.!?…"”]$/.test(t) ? t : t + '.'; };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The plain text a planned shot starts with: the frame shows its first moment, the clip tells the whole of it. */
export function shotTexts(b: ShotBrief, bible: Bible | undefined): { frame: string; clip: string } {
  const who = b.characterIds.map((id) => bible?.characters.find((c) => c.id === id)).filter((c) => !!c).map((c) => `${c!.name}: ${end(c!.look)}`);
  const place = bible?.places.find((p) => p.id === b.placeId);
  const things = (b.propIds ?? []).map((id) => bible?.props?.find((p) => p.id === id)).filter((p) => !!p).map((p) => `${p!.name}: ${end(p!.look)}`);
  const beats = b.beats?.length ? b.beats : [{ action: b.action, dialogue: b.dialogue, seconds: b.seconds }];
  const shot = `${cap(b.framing.replace(/-/g, ' '))} shot.`, where = place ? `${place.name}: ${end(place.look)}` : '', style = end(bible?.style ?? '');
  const say = (d: ShotBrief['dialogue']) => d.map((x) => `${cap(x.speaker.toLowerCase())} says: "${x.line}"`).join(' ');
  const join = (l: string[]) => l.filter(Boolean).join(' ');
  return {
    frame: join([shot, end(beats[0]!.action || b.action), where, ...who, ...things, style]),
    clip: join([shot, b.move === 'static' ? 'The camera does not move.' : `Camera: ${b.move.replace(/-/g, ' ')}.`, ...beats.map((x) => join([end(x.action), say(x.dialogue)])), where, style]),
  };
}

export class ScriptPlans {
  private svc = new Map<string, DirectorService>();
  private owner: Project | null = null;
  private busy = new Set<string>();
  constructor(private o: { project: () => Project | null; hub: LlmHub; targets: () => TargetProfile[]; emit: (e: ScriptEvent) => void; changed: () => void }) {}
  private p() { const p = this.o.project(); if (!p) throw new Error('Open or create a project first.'); if (p !== this.owner) { this.owner = p; this.svc.clear(); this.busy.clear(); } return p; }
  private key = (id: string) => 'ms_script:' + id;
  private of(id: string) {
    const p = this.p(); let s = this.svc.get(id);
    if (!s) { s = new DirectorService({ llm: this.o.hub.client, guides: this.o.hub.guide, load: () => p.loadBlob(this.key(id)), save: (j) => p.saveBlob(this.key(id), j), target: (t) => { const l = this.o.targets(); return l.find((x) => x.id === t) ?? l[0]; }, emit: (progress) => this.o.emit({ storyId: id, progress }) }); this.svc.set(id, s); }
    return s;
  }
  private links(id: string): Links { try { return { added: {}, els: {}, ...JSON.parse(this.p().loadBlob(this.key(id) + ':links') ?? '{}') as Partial<Links> }; } catch { return { added: {}, els: {} }; } }
  private saveLinks(id: string, l: Links) { this.p().saveBlob(this.key(id) + ':links', JSON.stringify(l)); }

  view(id: string): ScriptView {
    const s = this.of(id), l = this.links(id), live = new Set(this.p().manual.items(id).map((i) => i.id));
    return { state: s.state, running: this.busy.has(id), added: Object.fromEntries(Object.entries(l.added).filter(([, shot]) => live.has(shot))), scenes: s.sceneList().map((x) => ({ id: x.id, heading: x.heading || x.id })), targets: this.o.targets().map((t) => ({ id: t.id, title: t.title, longest: Math.max(...t.seconds) })) };
  }
  update(id: string, patch: Parameters<DirectorService['update']>[0]) { this.of(id).update(patch); return this.view(id); }
  cancel(id: string) { this.of(id).cancel(); }
  clear(id: string) { const s = this.of(id); s.reset(); this.saveLinks(id, { ...this.links(id), added: {} }); return this.view(id); }

  /** Script -> bible -> (scenes, for a loose text) -> shots. */
  async plan(id: string, o: ScriptPlanOpts): Promise<{ ok: boolean; error?: string; view: ScriptView }> {
    const s = this.of(id);
    if (this.busy.has(id)) return { ok: false, error: 'The plan is already being made.', view: this.view(id) };
    this.busy.add(id); this.o.emit({ storyId: id, changed: true });
    try {
      const old = s.state.bible, fresh = s.state.scriptText.trim() !== o.text.trim() || !s.state.parsed;
      if (fresh) { s.setScript(o.text, o.style); if (o.keepBible && old) s.update({ bible: old }); } else s.update({ style: o.style });
      if (o.targetId) s.setTarget(o.targetId);
      s.update({ maxPart: o.maxPart });
      await this.o.hub.use('director', async () => {
        if (!(o.keepBible && s.state.bible)) {
          await s.run('bible');
          // pictures of characters and places that are still in it stay theirs
          const b = s.state.bible!, keep = <T extends { name: string; refAsset?: string }>(now: T[], was: T[] | undefined) => now.map((e) => ({ ...e, refAsset: e.refAsset ?? was?.find((w) => same(w.name, e.name))?.refAsset }));
          s.update({ bible: { ...b, characters: keep(b.characters, old?.characters), places: keep(b.places, old?.places), props: old?.props ?? b.props } });
        }
        this.o.emit({ storyId: id, changed: true });
        if (s.state.parsed!.mode !== 'screenplay') await s.run('scenes');
        await s.run('shots');
      }, { batch: true, label: 'Plan the shots of a script' });
      this.saveLinks(id, { ...this.links(id), added: {} });   // a new plan: nothing of it is in the story yet
      return { ok: true, view: this.view(id) };
    } catch (e) { return { ok: false, error: (e as Error).message, view: this.view(id) }; }
    finally { this.busy.delete(id); this.o.emit({ storyId: id, changed: true }); }
  }

  private pictureOf(bible: Bible | undefined, elId: string) {
    for (const cat of CATS) { const e = (bible?.[cat] ?? []).find((x) => x.id === elId); if (e?.refAsset) return { asset: e.refAsset, name: e.name, group: GROUP[cat], role: ROLE[cat] }; }
    return undefined;
  }
  private elsOf = (b: ShotBrief) => [...b.characterIds, ...(b.placeId ? [b.placeId] : []), ...(b.propIds ?? [])];

  /** The ticked shots become Story cards at the end of the story, with a divider per scene. */
  add(id: string, keys: string[]) {
    const s = this.of(id), p = this.p(), l = this.links(id), want = new Set(keys.filter((k) => !l.added[k] || !p.manual.shot(l.added[k]!)));
    const target = this.o.targets().find((t) => t.id === s.state.targetId) ?? this.o.targets()[0];
    const parts: Parameters<Project['manual']['addPlan']>[1] = [], order: { key: string; els: string[] }[] = [];
    for (const sc of s.sceneList()) {
      const list = shotNames(s.state.shots[sc.id]?.shots ?? []), shots: (typeof parts)[number]['shots'] = [];
      list.forEach(({ b, name }, i) => {
        const key = `${sc.id}:${i}`; if (!want.has(key)) return;
        const t = shotTexts(b, s.state.bible), els = this.elsOf(b);
        shots.push({ name, seam: b.continues && i > 0 && want.has(`${sc.id}:${i - 1}`) ? (target?.heldSec ? 'held' : 'last') : 'cut', seconds: b.seconds, profileId: s.state.targetId, frame: t.frame, clip: t.clip, note: b.action, pictures: els.map((e) => this.pictureOf(s.state.bible, e)).filter((x) => !!x) });
        order.push({ key, els });
      });
      if (shots.length) parts.push({ name: sc.heading || sc.id, shots });
    }
    const ids = p.manual.addPlan(id, parts);
    ids.forEach((shot, i) => { l.added[order[i]!.key] = shot; l.els[shot] = order[i]!.els; });
    this.saveLinks(id, l); this.o.changed();
    return { added: ids.length, view: this.view(id) };
  }
  /** A character, place or thing got a picture: it is on the shelf, and every card it plays in has it. */
  picture(id: string, cat: ElCat, elId: string, asset: string | undefined) {
    const s = this.of(id), b = s.state.bible; if (!b) return this.view(id);
    const was = (b[cat] ?? []).find((e) => e.id === elId)?.refAsset;
    s.update({ bible: { ...b, [cat]: (b[cat] ?? []).map((e) => (e.id === elId ? { ...e, refAsset: asset } : e)) } as Bible });
    const pic = this.pictureOf(s.state.bible, elId);
    if (pic) { const l = this.links(id); this.p().manual.giveRef(id, Object.entries(l.els).filter(([, e]) => e.includes(elId)).map(([shot]) => shot), pic, was); this.o.changed(); }
    this.o.emit({ storyId: id, changed: true });
    return this.view(id);
  }
}
