// Shared between main, preload and renderer (types only).
import type { DirectorState, Progress as DirectorProgress, Step as DirectorStep } from '@driftboard/director';
import type { ManualView, MShot, MDivider, MItem, MRef, MStory, Seam } from '@driftboard/core';
export type { ManualView, MShot, MDivider, MItem, MRef, MStory, Seam };
import type { Asset, Job, IoRef, BoardItem, BoardEdge, LineageEdge, SceneTree, AssetMeta, BoardViewPos, Shot, BibleData, PromptBlock } from '@driftboard/core';
import type { Manifest } from '@driftboard/profiles';
import type { LlmSettings } from './llmHub.ts';
import type { ChatMsg, Proposal, Frame, Storyboard } from './llmApi.ts';

export type { Asset, Job, IoRef, Manifest, BoardItem, BoardEdge, LineageEdge, SceneTree, AssetMeta, BoardViewPos, Shot, BibleData, PromptBlock };
export interface ProjectView { dir: string; name: string }
export interface JobView extends Job { inputs: IoRef[]; outputs: IoRef[] }
export interface BoardView { items: BoardItem[]; edges: BoardEdge[]; lineage: LineageEdge[]; views: BoardViewPos[]; canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string }
export interface StoryCard { id: string; name: string; created: string; scenes: number; shots: number; takes: number; picked: number }
export interface StoryView { /** the open story's scenes */ tree: SceneTree[]; /** every scene of every story */ all: SceneTree[]; stories: StoryCard[]; activeId: string | null; meta: Record<string, AssetMeta & { /** a working part of an edit: not shown in the Library */ part?: boolean }>; tags: { tag: string; count: number }[]; /** Library folders (paths like "Film/Scene 1") */ folders: string[]; /** the manual story: stories, shots and dividers, the reference shelf */ ms: ManualView; bible?: BibleData }
export type { DirectorState, DirectorProgress, DirectorStep };
export interface DirectorRunCard { id: string; name: string; ts: number; summary: string }
export type { LlmSettings, ChatMsg, Proposal, Frame, Storyboard };
type Batch<T> = Promise<{ ok: true; value: T } | { ok: false; error: string }>;
export interface LlmStatus { ok: boolean; /** Basalt run by the app: is it running, or did the user start one ('external') */ basalt?: import('./basalt.ts').BasaltState; /** what the server can do: LM Studio, Ollama, Unsloth and Basalt load/unload, others only chat */ caps?: import('@driftboard/adapter-llm').BackendCaps; url: string; model: string; models: { id: string; loaded: boolean; embedding: boolean; context?: number; maxContext?: number; reasoning?: string[] }[]; error?: string; /** why load/unload will not work right now (Unsloth without a usable API key) */ keyProblem?: string }
export interface GuideInfo { id: string; title: string; custom: boolean; body: string; durationLine?: string }
/** One clip of the continuity popup. `now` / `was`: measured now, and before any fix (against the same neighbours). */
export interface DriftNums { brightnessPct: number; saturationPct: number; contrastPct?: number; cast?: number; startShiftPct?: number; audioJumpDb?: number; seamBrightness?: number; seamColor?: number; seamSharpness?: number }
export interface ClipVersion { assetId: string; /** which fix made it (empty = the original) */ op: string; parent?: string; at: string }
export interface DriftRow { /** first frame shown, frames per second, brightness of every frame shown */ from: number; fps: number; curve?: number[]; versions: ClipVersion[]; index: number; assetId: string; measured: boolean; /** the clip it is compared with (1-based) */ ref?: number; problems: ('drift' | 'start' | 'join' | 'soft' | 'audio' | 'flash')[]; flags: string[]; flashes?: { from: number; to: number; peak: number }[]; /** the versions this clip had before each continuity fix, oldest first (from the project's edit history) */ history: string[]; /** the newest fix and its settings */ fix?: Record<string, unknown> & { op: string }; now?: DriftNums; was?: DriftNums }
/** A clip as the film shows it: source seconds start..end (the whole clip when left out). */
export interface ClipCut { assetId: string; start?: number; end?: number }
/** Colour match: about a second of `clip` against about a second of `ref` where they meet (prev / next), or the whole of both (other). */
export interface LookReq { clip: ClipCut; /** nothing: only by hand */ ref?: ClipCut; side: 'prev' | 'next' | 'other'; /** what is measured: about a second where the two meet, or the whole of both */ measure: 'join' | 'whole'; /** 0-1 */ light: number; color: number; manual?: Partial<import('@driftboard/media').LookManual>; /** the whole clip, or fading out over fadeSec from the join */ whole: boolean; fadeSec: number; /** the frame shown: 0..1 of the clip (default: where the two meet) */ at?: number; /** match to about a second around this frame of the target */ refAt?: number }
/** One export of the project. */
export interface ExportRec { id: string; kind: 'film' | 'clips'; path: string; status: 'running' | 'done' | 'failed' | 'cancelled'; started: number; finished?: number; clips: number; error?: string; /** what a running export is doing right now */ note?: string; /** the file is no longer there */ missing?: boolean }
import type { UpscaleChoice } from './exportUpscale.ts';
export interface EnhanceInput { n: number; tag?: 'Picture' | 'Video' | 'Audio'; role: string; name?: string }
export type { LlmTaskRec as LlmTask } from './llmHub.ts';
import type { LlmTaskRec as LlmTask } from './llmHub.ts';
export interface LlmProgress { running: boolean; done: number; total: number; label: string }
export interface DirectorTarget { id: string; title: string; seconds: number[]; maxRefs: number; maxAudioRefs?: number; maxVideoRefs?: number; firstFrame?: boolean; lastFrame?: boolean }
export type StoryOp = 'addStory' | 'renameStory' | 'removeStory' | 'addScene' | 'updateScene' | 'removeScene' | 'moveScene' | 'addShot' | 'updateShot' | 'removeShot' | 'moveShot' | 'addTake' | 'removeTake' | 'setTakeStatus' | 'setTakeNote' | 'setPick' | 'setMeta' | 'addTag' | 'removeTag' | 'renameMany' | 'tagMany' | 'moveMany' | 'addFolder' | 'renameFolder' | 'removeFolder';
export interface AppApi {
  board(): Promise<BoardView>;
  boardPlace(changes: { id: string; x: number; y: number; w?: number; h?: number }[]): Promise<void>;
  boardAddNote(x: number, y: number): Promise<void>;
  boardAddGroup(x: number, y: number, w?: number, h?: number): Promise<void>;
  boardAddAssets(assetIds: string[], x: number, y: number): Promise<void>;
  boardRemove(ids: string[]): Promise<void>;
  libraryTrash(ids: string[], on: boolean): Promise<void>;
  libraryPurge(ids: string[]): Promise<{ deleted: number; kept: number }>;
  /** Project history: every generation as a flow, with what each file is for now; `extra` = files an open form holds. */
  historyGet(extra?: { assetId: string; why: string }[]): Promise<import('./history.ts').HistoryView | null>;
  historyClearable(): Promise<{ bytes: number; count: number }>;
  historyKeep(ids: string[], on: boolean): Promise<void>;
  /** Clear files for good (recipe and small picture kept); files in use are skipped. */
  historyClear(ids: string[], extra?: { assetId: string; why: string }[]): Promise<{ cleared: number; bytes: number; skipped: number }>;
  historyCleared(): Promise<import('./history.ts').ClearedItem[]>;
  historyMakeAgain(ids: string[]): Promise<{ ok: boolean; queued: number; error?: string }>;
  boardConnect(from: string, to: string, slot?: string): Promise<void>;
  boardDisconnect(edgeId: string): Promise<void>;
  boardUpdate(id: string, patch: Record<string, unknown>): Promise<void>;
  boardUndo(): Promise<void>;
  boardRedo(): Promise<void>;
  /** Import files by path (drag from Explorer) and put them on the board. */
  boardImportPaths(paths: string[], x: number, y: number): Promise<string[]>;
  pathFor(file: File): string;
  llmStatus(): Promise<LlmStatus>;
  llmSettings(): Promise<LlmSettings & { hasKey: boolean }>;
  /** Save the API key for the current server address; empty text removes it. The key is never sent back. */
  llmSetKey(key: string): Promise<void>;
  llmSet(patch: Partial<Omit<LlmSettings, 'thinking' | 'basalt'>> & { thinking?: Partial<LlmSettings['thinking']>; basalt?: Partial<LlmSettings['basalt']> }): Promise<void>;
  /** Ask for basalt.exe or the folder with its models. */
  basaltPick(what: 'exe' | 'models'): Promise<{ ok: boolean; error?: string }>;
  /** Close the Basalt that the app started. */
  basaltStop(): Promise<void>;
  guides(): Promise<GuideInfo[]>;
  guideSave(id: string, body: string): Promise<void>;
  guideReset(id: string): Promise<void>;
  /** Turn an idea into a prompt with the profile's guide. */
  llmEnhance(req: { profileId: string; idea: string; seconds?: number; inputs?: EnhanceInput[]; /** input pictures the LLM looks at (vision models) */ see?: string[]; kind?: 'continue' | 'bridge' | 'continue-held' | 'bridge-held'; blocks?: PromptBlock[]; previousPrompt?: string; key?: string; at?: number }): Promise<{ ok: true; prompt: string; warnings: string[] } | { ok: false; error: string }>;
  /** Write prompts for story shots as one LLM batch (the model is freed afterwards if the setting says so). */
  llmWritePrompts(shotIds: string[], profileId: string, force?: boolean): Promise<{ ok: true; written: number; failed: string[]; cancelled: boolean } | { ok: false; error: string }>;
  llmCancel(name?: string): Promise<void>;
  llmHold(at: number | null): Promise<void>;
  llmReadLook(assetId: string, kind: 'character' | 'place' | 'prop'): Promise<{ ok: true; look: string } | { ok: false; error: string }>;
  llmTasks(): Promise<LlmTask[]>;
  onLlmTasks(cb: (t: LlmTask[]) => void): () => void;
  onLlmProgress(cb: (p: LlmProgress) => void): () => void;
  chatState(): Promise<ChatMsg[]>;
  chatSend(text: string, action?: string, assetIds?: string[]): Promise<{ ok: true; messages: ChatMsg[] } | { ok: false; error: string }>;
  chatClear(): Promise<void>;
  chatToNote(text: string): Promise<void>;
  llmUnload(): Promise<number>;
  llmDistil(text: string, kind: 'image' | 'video'): Promise<{ ok: true; prompt: string } | { ok: false; error: string }>;
  sbGet(): Promise<Storyboard>;
  sbSet(sb: Storyboard): Promise<void>;
  sbDescribe(ids?: string[], force?: boolean): Batch<{ done: number; failed: string[] }>;
  sbStory(): Batch<{ filled: number }>;
  sbPrompts(ids: string[] | undefined, profileId: string, force?: boolean): Batch<{ written: number; failed: string[] }>;
  sbToStory(sceneName?: string): Promise<{ shots: number }>;
  promptsToStory(list: string[], sceneName?: string, withFrames?: boolean): Promise<{ shots: number }>;
  blobGet(key: string): Promise<string | null>;
  blobSet(key: string, json: string): Promise<void>;
  directorState(): Promise<{ state: DirectorState; targets: DirectorTarget[] }>;
  directorSetScript(text: string, style?: string): Promise<DirectorState>;
  directorSetTarget(id: string): Promise<void>;
  directorUpdate(patch: Partial<Pick<DirectorState, 'bible' | 'scenes' | 'shots' | 'prompts' | 'style' | 'accepted' | 'name' | 'storyId' | 'maxPart'>>): Promise<DirectorState>;
  directorRun(step: DirectorStep, opts?: { only?: string | string[]; force?: boolean }): Promise<{ ok: true; state: DirectorState } | { ok: false; error: string }>;
  /** The Script panel of a story (paste a script, plan shots, take them into the story). */
  scriptView(storyId: string): Promise<import('./script.ts').ScriptView>;
  scriptPlan(storyId: string, o: import('./script.ts').ScriptPlanOpts): Promise<{ ok: boolean; error?: string; view: import('./script.ts').ScriptView }>;
  scriptUpdate(storyId: string, patch: Partial<Pick<DirectorState, 'bible' | 'shots' | 'style' | 'maxPart'>>): Promise<import('./script.ts').ScriptView>;
  scriptCancel(storyId: string): Promise<void>;
  scriptClear(storyId: string): Promise<import('./script.ts').ScriptView>;
  scriptAdd(storyId: string, keys: string[]): Promise<{ added: number; view: import('./script.ts').ScriptView }>;
  /** Set (or take off) the picture of a character, place or thing; it goes to the shelf and to the cards it plays in. */
  scriptPicture(storyId: string, cat: import('./script.ts').ElCat, elId: string, asset?: string): Promise<import('./script.ts').ScriptView>;
  scriptMake(storyId: string, profileId: string, values: Record<string, unknown>, cat: import('./script.ts').ElCat, elId: string, batch: string): Promise<{ ok: true } | { ok: false; error: string }>;
  onScript(cb: (e: import('./script.ts').ScriptEvent) => void): () => void;
  directorCancel(): Promise<void>;
  directorAccept(): Promise<{ scenesAdded: number; shotsAdded: number; shotsUpdated: number }>;
  directorImportFile(): Promise<string | null>;
  onDirectorProgress(cb: (p: DirectorProgress) => void): () => void;
  story(): Promise<StoryView>;
  storyActive(id: string | null): Promise<void>;
  llmName(kind: string, text: string): Promise<string | null>;
  directorInterpret(text: string): Promise<{ ok: true; state: DirectorState } | { ok: false; error: string }>;
  directorSetInterpreted(text: string): Promise<DirectorState>;
  directorUseInterpreted(): Promise<DirectorState>;
  directorMissing(source: string, interpreted: string): Promise<{ speaker: string; line: string; saidBy?: string }[]>;
  directorRuns(): Promise<{ activeId: string | null; runs: DirectorRunCard[] }>;
  directorNewRun(): Promise<DirectorState>;
  directorOpenRun(id: string): Promise<DirectorState>;
  directorBack(): Promise<void>;
  directorRunEdit(id: string, patch: { name?: string; remove?: boolean }): Promise<DirectorRunCard[]>;
  directorClearAll(): Promise<DirectorState>;
  storyOp(op: StoryOp, ...args: unknown[]): Promise<unknown>;
  /** Manual story operations (see ManualStore): add/move shots and dividers, inputs, picks, the shelf. */
  msOp(op: string, ...args: unknown[]): Promise<unknown>;
  boardArrange(): Promise<{ moved: number; scenes: number }>;
  viewSave(name: string, x: number, y: number, zoom: number): Promise<void>;
  viewDelete(id: string): Promise<void>;
  timelineLoad(): Promise<string | null>;
  timelineSave(json: string): Promise<void>;
  /** Render the timeline plan (file fields hold asset ids) to an mp4 the user picks. */
  exportTimeline(plan: unknown, opts?: { name?: string; ask?: boolean; dir?: string; upscale?: UpscaleChoice & { w: number; h: number } }): Promise<{ ok: true; path: string } | { ok: false; error: string; cancelled?: boolean; /** upscale did not finish: the normal film that was saved */ film?: string }>;
  exportCancel(): Promise<void>;
  /** The timeline's source files as one zip, named in order. */
  exportBundle(o: { clips: { assetId: string; name: string }[]; sounds: { assetId: string; name: string }[]; clipSound: boolean; name?: string; ask?: boolean; upscale?: UpscaleChoice & { sizes: Record<string, { w: number; h: number }> } }): Promise<{ ok: true; path: string; count: number } | { ok: false; error: string; cancelled?: boolean }>;
  exportsList(): Promise<ExportRec[]>;
  exportForget(ids: string[]): Promise<void>;
  onExports(cb: (l: ExportRec[]) => void): () => void;
  reveal(path: string): Promise<void>;
  exportsDir(): Promise<string>;
  assetReveal(id: string): Promise<void>;
  assetsDownload(ids: string[]): Promise<{ ok: true; path: string; count: number } | { ok: false; error: string; cancelled?: boolean }>;
  onExportProgress(cb: (fraction: number) => void): () => void;
  /** Start a job from the Generate tab. Image slots hold asset ids. */
  generate(profileId: string, values: Record<string, unknown>, originItemId?: string, shotId?: string, opts?: { ignoreWarnings?: boolean }): Promise<{ ok: true; job: JobView } | { ok: false; error: string }>;
  /** A part that continues the shot before it as the same take: starts from that shot's take now (useExisting and it has one) or as soon as its next take arrives. */
  /** Make a shot's storyboard frame (it becomes the shot's first frame when done); `after`: the frame of that shot goes along as the last reference picture (waits for it while it is being made). */
  frameMake(shotId: string, profileId: string, values: Record<string, unknown>, after?: { shotId: string; refSlot: string; max: number }): Promise<{ ok: true; waiting: boolean } | { ok: false; error: string }>;
  /** Shots whose storyboard frame is being made. */
  framesComing(): Promise<string[]>;
  /** Make a reference picture for a bible element; the first finished picture of the batch becomes its reference. */
  bibleRefMake(profileId: string, values: Record<string, unknown>, cat: 'characters' | 'places' | 'props', id: string, batch: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** The plan changed in the main process (a bible picture arrived). */
  onDirector(cb: (s: DirectorState) => void): () => void;
  generateAfter(prevShotId: string, profileId: string, values: Record<string, unknown>, shotId: string, count?: number, useExisting?: boolean): Promise<{ ok: true; waiting: boolean } | { ok: false; error: string }>;
  /** Cut a frame out of a clip, store it as an asset (lineage: clip -> frame) and put it beside the clip on the board. */
  /** Background removal on ComfyUI (BiRefNet): a transparent PNG copy next to the original. */
  bgRemove(assetId: string, originItemId?: string): Promise<{ ok: true; assetId: string; itemId: string } | { ok: false; error: string }>;
  /** Subject mask (white = keep) of a PNG given as base64. */
  bgMask(b64: string): Promise<{ ok: true; b64: string } | { ok: false; error: string }>;
  /** SAM3 object mask (white = keep) from points on a PNG given as base64. */
  samMask(b64: string, pos: { x: number; y: number }[], neg: { x: number; y: number }[], box?: { x: number; y: number; w: number; h: number }): Promise<{ ok: true; b64: string } | { ok: false; error: string }>;
  /** Whether SAM3 can run (model file and nodes), or why not. */
  samReady(): Promise<{ ok: true; model: string } | { ok: false; error: string }>;
  /** Whether background removal can run (BiRefNet and nodes), or why not. */
  bgReady(): Promise<{ ok: true; model: string } | { ok: false; error: string }>;
  /** Open a model's Hugging Face page in the browser. */
  openModelPage(url: string): Promise<void>;
  mediaEdit(assetId: string, op: import('@driftboard/media').MediaOp, originItemId?: string): Promise<{ ok: true; assetId: string; itemId: string } | { ok: false; error: string }>;
  /** The continuity rows of clips in playing order. Only the clips in `measure` are measured (and kept); the others show what is known. */
  driftCheck(clips: ClipCut[], o?: { measure?: number[]; again?: boolean; ref?: import('@driftboard/media').DriftRef }): Promise<{ ok: true; rows: DriftRow[] } | { ok: false; error: string }>;
  /** Colour match, shown on one frame before it is made: the reference, this clip now, this clip after (data URLs). */
  lookPreview(r: LookReq): Promise<{ ok: true; before: string; after: string } | { ok: false; error: string }>;
  clipFrame(c: ClipCut, frame: number): Promise<{ ok: true; pic: string } | { ok: false; error: string }>;
  fixPreview(c: ClipCut, fix: { prev?: ClipCut; flashes?: { from: number; to: number }[] }, frame: number): Promise<{ ok: true; before: string; after: string } | { ok: false; error: string }>;
  /** A colour-matched copy of a clip. The original stays. */
  lookMatch(r: LookReq, opts?: { place?: boolean }): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>;
  /** Cut the last (tail) or first (head) frames of a clip into a new clip for the "held frames" inputs. Frames snap to 17k+5. matchColor pulls it toward the look of the chain's very first picture. */
  /** A copy of a clip whose start is matched to the end of the previous clip, fading out over `fadeSec`: the join shows no step, the rest of the clip is untouched. */
  seamMatch(clip: ClipCut, prev: ClipCut, opts?: { fadeSec?: number; place?: boolean }): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>;
  smoothFlashes(assetId: string, flashes: { from: number; to: number }[], opts?: { place?: boolean }): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>;
  /** `at`: the frame of the clip the held frames end at (tail) or begin at (head), when the timeline cuts the clip there. */
  guideClip(clipAssetId: string, opts: { side: 'tail' | 'head'; frames: number; at?: number }): Promise<{ ok: true; assetId: string; frames: number; matched: boolean; /** the chain's first picture, when it is a picture: it goes in as <Picture 1> so identity and look are held too */ keystone?: string } | { ok: false; error: string }>;
  /** For each clip: the whole generated clip behind a trimmed copy that an earlier version of the app put on the timeline (itself when there is none). */
  fullClips(assetIds: string[]): Promise<Record<string, string>>;
  frameExtract(clipAssetId: string, which: 'first' | 'last' | { frame: number }, originItemId?: string): Promise<{ ok: true; assetId: string; itemId: string } | { ok: false; error: string }>;
  /** The part of a clip that plays on the timeline (source seconds start..end, speed) as a new file on the canvas. */
  clipToCanvas(assetId: string, cut: { start: number; end: number; speed?: number; mode: 'both' | 'video' | 'audio' }, originItemId?: string): Promise<{ ok: true; assetId: string; itemId: string } | { ok: false; error: string }>;
  /** Sketch tab storage: files of one sketch or cutout as base64 (replaces the folder's contents). */
  sketchSave(id: string, files: Record<string, string>, all?: string[]): Promise<void>;
  sketchLoad(id: string): Promise<Record<string, string>>;
  sketchRemove(ids: string[]): Promise<void>;
  /** A flattened sketch (PNG) becomes a project asset and lands on the canvas. */
  assetData(id: string): Promise<{ mime: string; b64: string } | null>;
  /** Pictures from files, into the Library only. */
  importPaths(paths: string[]): Promise<string[]>;
  editAsset(pngBase64: string, name: string, origin?: string): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>;
  partsPurge(ids: string[]): Promise<number>;
  sketchToCanvas(pngBase64: string, name: string, replace?: string, origin?: string): Promise<{ ok: true; assetId: string; itemId: string } | { ok: false; error: string }>;
  /** Your own ComfyUI workflows (see main/workflows.ts). */
  workflowPick(): Promise<import('./workflows.ts').WorkflowRead | { ok: false; error: string; cancelled: true }>;
  workflowFile(file: string): Promise<import('./workflows.ts').WorkflowRead>;
  workflowText(text: string): Promise<import('./workflows.ts').WorkflowRead>;
  workflowComfyList(): Promise<{ path: string; modified: number }[]>;
  workflowComfy(path: string): Promise<import('./workflows.ts').WorkflowRead>;
  workflowOpen(profileId: string): Promise<import('./workflows.ts').WorkflowOpened>;
  workflowTest(d: import('./workflows.ts').WorkflowDraft): Promise<{ ok: true; seconds: number } | { ok: false; error: string }>;
  workflowSave(d: import('./workflows.ts').WorkflowDraft, base?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  workflowDelete(profileId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Edit area (see renderer/editArea). */
  areaCrop(pngBase64: string, sourceId?: string): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>;
  areaRecord(assetId: string): Promise<{ source: string; edit: string; mask: string; settings: import('../renderer/sketch/aiData.ts').AiSettings; prompt: string; keep: boolean; rect: import('../renderer/sketch/aiData.ts').Rect | null; refs: string[]; profileId: string; zoom: boolean; out?: import('../renderer/sketch/aiData.ts').OutSize; values?: Record<string, unknown> } | null>;
  onBoard(cb: () => void): () => void;
  /** scope: a story id, or 'project' for the default */
  comfyStatus(): Promise<{ ok: boolean; version?: string; error?: string; url: string }>;
  setComfyUrl(url: string): Promise<void>;
  /** Settings → ComfyUI: saved per-profile defaults and on/off, the user profiles folder, profiles that failed to load. */
  comfyPrefs(): Promise<{ url: string; profiles: Record<string, { enabled?: boolean; defaults?: Record<string, unknown> }>; userDir: string; errors: string[] }>;
  comfySetDefault(profileId: string, slotId: string, value: unknown): Promise<void>;
  comfySetEnabled(profileId: string, on: boolean): Promise<void>;
  comfyResetProfile(profileId: string): Promise<void>;
  comfyHas(classes: string[]): Promise<Record<string, boolean>>;
  comfyHealth(): Promise<{ id: string; ok: boolean; missingNodes: string[]; missingModels: { kind: string; name: string }[]; error?: string }[]>;
  openProfilesFolder(): Promise<string>;
  reloadProfiles(): Promise<{ count: number; errors: string[] }>;
  projectCurrent(): Promise<ProjectView | null>;
  /** Ask where, then make a folder named like the project there. */
  projectNew(name?: string): Promise<ProjectView | null>;
  projectOpen(): Promise<ProjectView | null>;
  projectList(): Promise<{ dir: string; name: string; opened: number; missing: boolean; current: boolean }[]>;
  projectSwitch(dir: string): Promise<{ ok: true; project: ProjectView } | { ok: false; error: string }>;
  projectForget(dir: string): Promise<void>;
  projectRelink(oldDir: string): Promise<{ ok: boolean; error?: string }>;
  projectDelete(dir: string): Promise<{ ok: boolean; error?: string }>;
  projectRename(dir: string, name: string): Promise<void>;
  logList(): Promise<import('./logger.ts').LogEntry[]>;
  logClear(): Promise<void>;
  logAdd(level: 'info' | 'warn' | 'error', source: string, msg: string): Promise<void>;
  logReveal(): Promise<string | null>;
  onLog(cb: (e: import('./logger.ts').LogEntry) => void): () => void;
  profiles(): Promise<(Manifest & { source: 'bundled' | 'user'; enabled: boolean })[]>;
  profileOptions(profileId: string): Promise<Record<string, string[]>>;
  assets(): Promise<Asset[]>;
  importAssets(): Promise<Asset[]>;
  jobs(): Promise<JobView[]>;
  enqueue(profileId: string, values: Record<string, unknown>): Promise<{ ok: true; job: JobView } | { ok: false; error: string }>;
  variations(jobId: string, n: number): Promise<{ ok: true; queued: number } | { ok: false; error: string }>;
  cancel(jobId: string): Promise<void>;
  retry(jobId: string, nudgeSeed: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  onJob(cb: (j: JobView) => void): () => void;
  onProgress(cb: (jobId: string, fraction: number) => void): () => void;
}
