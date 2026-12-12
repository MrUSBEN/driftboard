import { createEditorStore, type EditorStoreApi } from './ltx/frontend/views/editor/editor-store.tsx';
import { createInitialEditorState, type EditorModel, type EditorState } from './ltx/frontend/views/editor/editor-state.ts';
import * as A from './ltx/frontend/views/editor/editor-actions.ts';
import { selectActiveTimeline, selectAssets, selectClips } from './ltx/frontend/views/editor/editor-selectors.ts';
import type { Asset as LtxAsset, TimelineClip } from './ltx/frontend/types/project-model.ts';
import type { RenderPlan, RenderClip } from '@driftboard/media';

/** The fields of a Driftboard asset row the editor needs. */
export interface EditorSourceAsset {
  id: string; kind: 'image' | 'video' | 'audio' | 'other';
  width: number | null; height: number | null; duration_ms: number | null; fps: number | null; has_audio: number | null;
}

export const assetUri = (id: string) => `driftboard-asset://${id}`;
export const idFromUri = (uri: string) => uri.replace(/^driftboard-asset:\/\//, '');

export function toEditorAsset(a: EditorSourceAsset, prompt = ''): LtxAsset | null {
  if (a.kind === 'other') return null;
  return {
    id: a.id, type: a.kind, path: assetUri(a.id), prompt, resolution: a.width && a.height ? `${a.width}x${a.height}` : '',
    width: a.width ?? undefined, height: a.height ?? undefined, duration: a.duration_ms ? a.duration_ms / 1000 : undefined, createdAt: 0,
  };
}

export function emptyModel(): EditorModel { return { assets: [], bins: {}, timelines: [], activeTimelineId: null }; }

/** Editor store with one timeline ("Main") ready to use. */
export function createDriftboardEditor(model?: EditorModel): EditorStoreApi {
  const store = createEditorStore(createInitialEditorState(model ?? emptyModel()));
  if (!selectActiveTimeline(store.getState().state)) store.getState().setStateWithoutHistory((s) => A.createTimeline(s, 'Main'));
  return store;
}

export const getModel = (store: EditorStoreApi): EditorModel => store.getState().state.editorModel;
export const getState = (store: EditorStoreApi): EditorState => store.getState().state;
export const edit = (store: EditorStoreApi, f: (s: EditorState) => EditorState) => store.getState().setStateWithHistory(f);

/** Make sure the editor knows these assets (adds missing ones, refreshes sizes/durations). */
export function syncAssets(store: EditorStoreApi, assets: EditorSourceAsset[]) {
  const have = new Map(selectAssets(getState(store)).map((a) => [a.id, a]));
  const add: LtxAsset[] = [];
  let changed = false;
  for (const a of assets) {
    const e = toEditorAsset(a); if (!e) continue;
    const cur = have.get(a.id);
    if (!cur) add.push(e);
    else if (cur.duration !== e.duration || cur.width !== e.width) { changed = true; have.set(a.id, { ...cur, width: e.width, height: e.height, duration: e.duration, resolution: e.resolution }); }
  }
  if (!add.length && !changed) return;
  store.getState().setStateWithoutHistory((s) => ({ ...s, editorModel: { ...s.editorModel, assets: [...add, ...s.editorModel.assets.map((x) => have.get(x.id) ?? x)] } }));
}

/** End of the last clip (the editor's own total never goes below 30 s). */
export const timelineEnd = (s: EditorState) => selectClips(s).reduce((m, c) => Math.max(m, c.startTime + c.duration), 0);

/** Append assets one after another on V1 (and their audio on A1), at the end of the timeline. */
export function appendToTimeline(store: EditorStoreApi, assetIds: string[]) {
  const all = new Map(selectAssets(getState(store)).map((a) => [a.id, a]));
  const assets = assetIds.map((id) => all.get(id)).filter((a): a is LtxAsset => !!a);
  if (!assets.length) return;
  const end = timelineEnd(getState(store));
  edit(store, (s) => A.insertAssetsToTimeline(s, { assets, trackIndex: 0, startTime: end }));
}

/** A sound at `at`, on a sound track with room, a new one when needed: nothing already there is cut or moved. */
function soundAt(s: EditorState, a: LtxAsset, at: number): EditorState {
  const before = new Set(selectClips(s).map((c) => c.id));
  const farEnd = Math.max(0, ...selectClips(s).map((c) => c.startTime + c.duration));
  let next = A.insertAssetsToTimeline(s, { assets: [a], trackIndex: 0, startTime: farEnd + 1 });
  const clip = selectClips(next).find((c) => !before.has(c.id)); if (!clip) return s;
  const free = (i: number) => !selectClips(next).some((c) => before.has(c.id) && c.trackIndex === i && c.startTime < at + clip.duration - 0.01 && c.startTime + c.duration > at + 0.01);
  let track = (selectActiveTimeline(next)?.tracks ?? []).findIndex((t, i) => t.kind === 'audio' && !t.locked && free(i));
  if (track < 0) { next = A.addTrack(next, 'audio'); track = (selectActiveTimeline(next)?.tracks.length ?? 1) - 1; }
  return A.moveClips(next, { clipIds: [clip.id], deltaTime: at - clip.startTime, targetTrackIndex: track });
}

/** "Add to timeline": pictures and clips go after the last one, sounds go in at `at` (one after the other). One undo step. */
export function addMedia(store: EditorStoreApi, assetIds: string[], at: number): { added: number; sounds: number } {
  const all = new Map(selectAssets(getState(store)).map((a) => [a.id, a]));
  const list = assetIds.map((id) => all.get(id)).filter((a): a is LtxAsset => !!a);
  const seen = list.filter((a) => a.type !== 'audio'), sounds = list.filter((a) => a.type === 'audio');
  if (list.length) edit(store, (s0) => {
    let s = seen.length ? A.insertAssetsToTimeline(s0, { assets: seen, trackIndex: 0, startTime: Math.max(0, ...selectClips(s0).map((c) => c.startTime + c.duration)) }) : s0;
    let t = at;
    for (const a of sounds) { s = soundAt(s, a, t); t += a.duration ?? 0; }
    return s;
  });
  return { added: list.length, sounds: sounds.length };
}

/** Drop one asset onto a specific track at a time (patches the track on if it was off). */
export function placeAsset(store: EditorStoreApi, assetId: string, trackIndex: number, time: number) {
  const a = selectAssets(getState(store)).find((x) => x.id === assetId);
  if (!a) return;
  edit(store, (s) => {
    const track = selectActiveTimeline(s)?.tracks[trackIndex];
    const base = track && track.sourcePatched === false ? A.toggleTrackSourcePatched(s, track.id) : s;
    return A.insertAssetsToTimeline(base, { assets: [a], trackIndex, startTime: time });
  });
}

/**
 * Delete clips (with their linked audio/video) and close the gap they leave: everything that starts at or after
 * the removed clips' end moves left by the removed length, on every track so sync is kept.
 */
export function rippleDelete(store: EditorStoreApi, clipIds: string[]) {
  edit(store, (s) => {
    const clips = selectClips(s);
    const ids = new Set<string>();
    for (const id of clipIds) { const c = clips.find((x) => x.id === id); if (c) { ids.add(c.id); for (const l of c.linkedClipIds ?? []) ids.add(l); } }
    const gone = clips.filter((c) => ids.has(c.id));
    if (!gone.length) return s;
    const from = Math.min(...gone.map((c) => c.startTime)), to = Math.max(...gone.map((c) => c.startTime + c.duration));
    const shift = to - from;
    let next = A.deleteClips(s, [...ids]);
    for (const c of selectClips(next)) if (c.startTime >= to - 0.001) next = A.setClipStartTime(next, c.id, Math.max(0, c.startTime - shift));
    return next;
  });
}

/**
 * Ripple: after the clips in `ids` changed length (or start) so their old end `oldEnd` is now `oldEnd + delta`,
 * every other clip that began at or after `oldEnd` on the same tracks moves by `delta`. No gaps, no overlaps, nothing cut.
 */
export function rippleAfter(s: EditorState, ids: string[], oldEnd: number, delta: number): EditorState {
  if (Math.abs(delta) < 1e-6) return s;
  const clips = selectClips(s), set = new Set(ids);
  const tracks = new Set(clips.filter((c) => set.has(c.id)).map((c) => c.trackIndex));
  const move = clips.filter((c) => !set.has(c.id) && tracks.has(c.trackIndex) && c.startTime >= oldEnd - 0.001).map((c) => c.id);
  return move.length ? A.moveClips(s, { clipIds: move, deltaTime: delta }) : s;
}

/** Change the speed of clips (each with its linked group); the clip gets shorter or longer, and with `ripple` the clips after it follow. */
export function setSpeed(s: EditorState, clipIds: string[], speed: number, ripple: boolean): EditorState {
  let next = s; const done = new Set<string>();
  const order = clipIds.map((id) => selectClips(s).find((c) => c.id === id)).filter((c): c is TimelineClip => !!c).sort((a, b) => a.startTime - b.startTime);
  for (const first of order) {
    if (done.has(first.id)) continue;
    const grp = [first.id, ...(first.linkedClipIds ?? []).filter((i) => clipIds.includes(i))];
    const cur = selectClips(next).filter((c) => grp.includes(c.id)); if (!cur.length) continue;
    const oldEnd = Math.max(...cur.map((c) => c.startTime + c.duration));
    for (const c of cur) { done.add(c.id); const old = c.speed || 1; next = A.setClipDuration(A.setClipSpeed(next, c.id, speed), c.id, (c.duration * old) / speed); }
    const newEnd = Math.max(...selectClips(next).filter((c) => grp.includes(c.id)).map((c) => c.startTime + c.duration));
    if (ripple) next = rippleAfter(next, grp, oldEnd, newEnd - oldEnd);
  }
  return next;
}

/** Times worth snapping to: 0, the playhead and every clip edge (excluding the clips being dragged). */
export function snapPoints(s: EditorState, excludeIds: Set<string>, playhead: number): number[] {
  const pts = [0, playhead];
  for (const c of selectClips(s)) if (!excludeIds.has(c.id)) pts.push(c.startTime, c.startTime + c.duration);
  return pts;
}

/**
 * Make the timeline follow the story's picks. For every shot: if one of its takes is already on the timeline
 * but is not the pick, the pick takes its place (same start and track, linked audio goes with it); if none of its
 * takes is on the timeline yet, the pick is appended at the end, in story order. One undo step.
 */
export function applyPicks(store: EditorStoreApi, shots: { pick?: string; takes: string[] }[], opts?: { onlySwap?: boolean }): { swapped: number; appended: number } {
  let swapped = 0, appended = 0;
  const known = new Map(selectAssets(getState(store)).map((a) => [a.id, a]));
  edit(store, (s0) => {
    let s = s0;
    for (const sh of shots) {
      if (!sh.pick) continue;
      const pick = known.get(sh.pick); if (!pick) continue;
      const takes = new Set(sh.takes);
      const clips = selectClips(s);
      if (clips.some((c) => c.assetId === sh.pick && c.type !== 'audio')) continue;                     // already there
      const old = clips.filter((c) => c.assetId && takes.has(c.assetId) && c.type !== 'audio');
      if (old.length) {
        for (const c of old) {
          const ids = [c.id, ...(c.linkedClipIds ?? [])];
          s = A.deleteClips(s, ids);
          const base = selectActiveTimeline(s)?.tracks[c.trackIndex]?.sourcePatched === false ? A.toggleTrackSourcePatched(s, selectActiveTimeline(s)!.tracks[c.trackIndex]!.id) : s;
          s = A.insertAssetsToTimeline(base, { assets: [pick], trackIndex: c.trackIndex, startTime: c.startTime });
          swapped++;
        }
      } else if (opts?.onlySwap) {
        continue;   // follow-up after a new pick: only replace a take that is already on the timeline
      } else {
        const end = selectClips(s).reduce((m, c) => Math.max(m, c.startTime + c.duration), 0);
        s = A.insertAssetsToTimeline(s, { assets: [pick], trackIndex: 0, startTime: end });
        appended++;
      }
    }
    return s;
  });
  return { swapped, appended };
}

/**
 * Put another asset in place of a timeline clip (same track and start; its linked audio goes with it). With `ripple` the new clip
 * has its own full length and the clips after it follow; without, later clips move only when the new clip is longer than the room
 * it has (its end is never cut off).
 * Returns false when the clip or the asset is unknown. One undo step.
 */
/** Returns the id of the new clip (of the same kind as the old one), or false when nothing was replaced. */
export function replaceClip(store: EditorStoreApi, clipId: string, assetId: string, ripple: boolean): string | false {
  const s0 = getState(store);
  const old = selectClips(s0).find((c) => c.id === clipId), pick = selectAssets(s0).find((a) => a.id === assetId);
  if (!old || !pick || old.type === 'audio') return false;
  let newId: string | undefined;
  edit(store, (s) => {
    const group = [old.id, ...(old.linkedClipIds ?? [])];
    const oldEnd = Math.max(...selectClips(s).filter((c) => group.includes(c.id)).map((c) => c.startTime + c.duration));
    const before = new Set(selectClips(s).map((c) => c.id));
    let next = A.deleteClips(s, group);
    const tr = selectActiveTimeline(next)?.tracks[old.trackIndex];
    if (tr && tr.sourcePatched === false) next = A.toggleTrackSourcePatched(next, tr.id);
    // insert past the end first (inserting on top of other clips would cut them), then move the new clip into place
    const farEnd = Math.max(0, ...selectClips(next).map((c) => c.startTime + c.duration));
    next = A.insertAssetsToTimeline(next, { assets: [pick], trackIndex: old.trackIndex, startTime: farEnd });
    const fresh = selectClips(next).filter((c) => !before.has(c.id)).map((c) => c.id);
    const natural = Math.max(...selectClips(next).filter((c) => fresh.includes(c.id)).map((c) => c.duration));
    const after = Math.min(Infinity, ...selectClips(next).filter((c) => !fresh.includes(c.id) && c.trackIndex === old.trackIndex && c.startTime >= oldEnd - 0.01).map((c) => c.startTime));
    const len = natural, over = Math.max(0, old.startTime + natural - after);   // whole, always
    for (const id of fresh) next = A.setClipDuration(next, id, len);
    if (ripple) next = rippleAfter(next, fresh, oldEnd, len - (oldEnd - old.startTime));   // the clips after the old one follow
    else if (over > 0.001) next = rippleAfter(next, fresh, oldEnd, over);
    newId = selectClips(next).find((c) => fresh.includes(c.id) && c.type === old.type)?.id ?? fresh[0];
    return A.moveClips(next, { clipIds: fresh, deltaTime: old.startTime - farEnd });
  });
  return newId ?? false;
}

/**
 * Give a clip (and its linked sound) another source file of the same length, e.g. a colour-matched copy: place, trims, speed, levels and
 * links stay exactly as they are, and the clip keeps its id. One undo step. False when nothing changed.
 */
export function swapSource(store: EditorStoreApi, clipId: string, assetId: string): boolean {
  const s0 = getState(store); const clip = selectClips(s0).find((c) => c.id === clipId), a = selectAssets(s0).find((x) => x.id === assetId);
  if (!clip || !a || clip.assetId === assetId) return false;
  const ids = new Set([clip.id, ...(clip.linkedClipIds ?? []).filter((i) => selectClips(s0).find((c) => c.id === i)?.assetId === clip.assetId)]);
  edit(store, (s) => ({ ...s, editorModel: { ...s.editorModel, timelines: s.editorModel.timelines.map((t) => (t.id !== selectActiveTimeline(s)?.id ? t : { ...t, clips: t.clips.map((c) => (ids.has(c.id) ? { ...c, assetId: a.id, asset: a } : c)) })) } }));
  return true;
}

/**
 * Put a finished clip on the timeline at `start`, whole: nothing is cut to fit and nothing already there is cut or moved. When `gap` seconds
 * are free on `trackIndex` and the clip fits, it goes there; otherwise onto the first video track above with room (a new one when needed), centred
 * over the gap when `center` is set (a bridge: its ends lie over the clips it connects). Its sound takes a sound track with room. One undo step.
 */
export function placeFull(store: EditorStoreApi, assetId: string, o: { start: number; gap: number; trackIndex: number; center?: boolean }): 'gap' | 'above' | false {
  const pick = selectAssets(getState(store)).find((a) => a.id === assetId);
  if (!pick) return false;
  let where: 'gap' | 'above' = 'gap';
  edit(store, (s) => {
    const before = new Set(selectClips(s).map((c) => c.id));
    const farEnd = Math.max(0, ...selectClips(s).map((c) => c.startTime + c.duration));
    const on = selectActiveTimeline(s)?.tracks[o.trackIndex]; let next = on && on.sourcePatched === false ? A.toggleTrackSourcePatched(s, on.id) : s;
    next = A.insertAssetsToTimeline(next, { assets: [pick], trackIndex: o.trackIndex, startTime: farEnd + 1 });
    const fresh = selectClips(next).filter((c) => !before.has(c.id));
    const vid = fresh.find((c) => c.type !== 'audio') ?? fresh[0]; if (!vid) return s;
    const len = vid.duration;
    const freeOn = (st: EditorState, track: number, from: number) => !selectClips(st).some((c) => before.has(c.id) && c.trackIndex === track && c.startTime < from + len - 0.01 && c.startTime + c.duration > from + 0.01);
    const fits = len <= o.gap + 0.05 && freeOn(next, o.trackIndex, o.start);
    const start = fits || !o.center ? o.start : Math.max(0, o.start + o.gap / 2 - len / 2);
    const tracksOf = (st: EditorState, kind: 'video' | 'audio') => (selectActiveTimeline(st)?.tracks ?? []).map((t, i) => ({ t, i })).filter((x) => x.t.kind === kind && !x.t.locked && x.t.type !== 'subtitle').map((x) => x.i);
    const room = (st: EditorState, kind: 'video' | 'audio', list: number[]): [EditorState, number] => {
      const hit = list.find((i) => freeOn(st, i, start));
      if (hit !== undefined) return [st, hit];
      const grown = A.addTrack(st, kind); return [grown, (selectActiveTimeline(grown)?.tracks.length ?? 1) - 1];
    };
    let track = o.trackIndex;
    if (!fits) { where = 'above'; [next, track] = room(next, 'video', tracksOf(next, 'video').filter((i) => i > o.trackIndex)); }
    next = A.moveClips(next, { clipIds: [vid.id], deltaTime: start - vid.startTime, targetTrackIndex: track });
    for (const c of fresh.filter((x) => x.id !== vid.id)) {
      let at: number; [next, at] = room(next, 'audio', [c.trackIndex, ...tracksOf(next, 'audio').filter((i) => i !== c.trackIndex)]);
      next = A.moveClips(next, { clipIds: [c.id], deltaTime: start - c.startTime, targetTrackIndex: at });
    }
    return next;
  });
  return where;
}

/** Where on the timeline each asset is used, for the canvas "used in timeline" badge. */
export function usage(model: EditorModel): Map<string, number> {
  const m = new Map<string, number>();
  const type = new Map(model.assets.map((a) => [a.id, a.type]));
  // a video's linked audio clip is not a second use
  for (const t of model.timelines) for (const c of t.clips) if (c.assetId && (c.type !== 'audio' || type.get(c.assetId) === 'audio')) m.set(c.assetId, (m.get(c.assetId) ?? 0) + 1);
  return m;
}

/** Turn the active timeline into something ffmpeg can render. `fileOf` maps an asset id to a path on disk. */
export function buildRenderPlan(state: EditorState, fileOf: (assetId: string) => string | undefined, opts: { width?: number; height?: number; fps?: number } = {}): RenderPlan {
  const tl = selectActiveTimeline(state);
  if (!tl) throw new Error('No timeline');
  const assets = new Map(selectAssets(state).map((a) => [a.id, a]));
  const clips: RenderClip[] = [];
  let first: LtxAsset | undefined;
  for (const c of tl.clips as TimelineClip[]) {
    if (!c.assetId || (c.type !== 'video' && c.type !== 'image' && c.type !== 'audio')) continue;
    const track = tl.tracks[c.trackIndex];
    if (!track || track.enabled === false) continue;
    const isAudio = c.type === 'audio' || track.kind === 'audio';
    if (isAudio && (track.muted || c.muted)) continue;
    const file = fileOf(c.assetId); if (!file) throw new Error(`Missing file for asset ${c.assetId.slice(0, 8)}`);
    const a = assets.get(c.assetId);
    if (!isAudio && !first && a?.width) first = a;
    clips.push({
      kind: isAudio ? 'audio' : c.type === 'image' ? 'image' : 'video', file,
      start: c.startTime, duration: c.duration, trimStart: c.trimStart, speed: c.speed || 1,
      volume: Math.max(0, c.volume === undefined ? 1 : c.volume > 1 ? c.volume / 100 : c.volume), layer: c.trackIndex, opacity: c.opacity, reversed: c.reversed, flipH: c.flipH, flipV: c.flipV,
      ...(!isAudio && c.transitionIn?.type === 'dissolve' ? { dissolveIn: c.transitionIn.duration } : {}),
      ...(!isAudio && c.transitionOut?.type === 'dissolve' ? { dissolveOut: c.transitionOut.duration } : {}),
    });
  }
  if (!clips.length) throw new Error('The timeline is empty');
  const duration = Math.max(...clips.map((c) => c.start + c.duration));
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(opts.width ?? first?.width ?? 1280), height: even(opts.height ?? first?.height ?? 720), fps: opts.fps ?? 24, duration, clips };
}

export { A as actions };
export * from './ltx/frontend/views/editor/editor-selectors.ts';
export { createEditorStore, type EditorStoreApi } from './ltx/frontend/views/editor/editor-store.tsx';
export type { EditorModel, EditorState } from './ltx/frontend/views/editor/editor-state.ts';
export type { TimelineClip, Track, Timeline } from './ltx/frontend/types/project-model.ts';
