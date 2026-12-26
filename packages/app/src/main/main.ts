import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, shell, type MenuItemConstructorOptions } from 'electron';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Project, projectFile, isPurged } from '@driftboard/core';
import { applySlots, loadProfileSet, type Profile } from '@driftboard/profiles';
import { ComfyPrefs } from './comfyPrefs.ts';
import { chainReport, joinOffsets, type FrameLevel, measureClip, type ClipDrift, type ClipMeasure, type DriftRef, type Look, type LookManual, smoothJoins, clipSeries, clipLook, lookMap, lookFilter, lookApply, previewFrame, cutMedia, cutFrames, validGuideFrames, frameStats, probe, makePoster, makeProxy, frameAt, lastFrame, renderTimeline, transformMedia, fitImage, applyAlphaMask, type MediaOp, type RenderPlan } from '@driftboard/media';
import { existsSync, createReadStream, statSync, cpSync, renameSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { ComfyClient, JobRunner } from '@driftboard/adapter-comfy';
import { LlmHub } from './llmHub.ts';
import { logger, log } from './logger.ts';
import { zipStore } from './zip.ts';
import { upscaleRunner, type UpscaleChoice } from './exportUpscale.ts';
import { totalmem } from 'node:os';
import { bgMask, bgModels, samMask, samModels } from './bgRemove.ts';
import { Workflows, type WorkflowDraft } from './workflows.ts';
import { registerLlm } from './llmApi.ts';
import { findModels, modelFiles } from './basalt.ts';
import { historyView, clearFiles, clearedList, clearable, loadKeep, saveKeep } from './history.ts';
import { ScriptPlans, type ElCat, type ScriptPlanOpts } from './script.ts';
import { DirectorService, lintPrompt, type TargetProfile, type Bible } from '@driftboard/director';
import type { JobView, ExportRec } from './api.ts';

const MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac' };
/**
 * Serve a file with real byte-range support (206 + Content-Range). Without it the player cannot seek into a part of a clip
 * it has not downloaded yet: the seek silently stays at 0 until the whole clip was played once.
 */
function serveFile(file: string, req: Request): Response {
  let size: number; try { size = statSync(file).size; } catch { return new Response('not found', { status: 404 }); }
  const type = MIME[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get('range') ?? '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return new Response(Readable.toWeb(createReadStream(file)) as unknown as ReadableStream, { status: 200, headers: { ...base, 'Content-Length': String(size) } });
  let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream, { status: 206, headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
}

/** A project name as a Windows folder name: characters Windows refuses become spaces, no dots or spaces at the end. */
function folderName(name: string): string {
  const s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) || !s ? `Project ${s}`.trim() : s.slice(0, 120);
}

const priv = { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true };
protocol.registerSchemesAsPrivileged([{ scheme: 'driftboard-asset', privileges: priv }, { scheme: 'driftboard-thumb', privileges: priv }, { scheme: 'driftboard-proxy', privileges: priv }]);

let win: BrowserWindow | null = null;
let project: Project | null = null;
let runner: JobRunner | null = null;
let profiles: Profile[] = [];
let comfyUrl = process.env.COMFY_URL ?? 'http://127.0.0.1:8188';
// User data lives in %APPDATA%/Driftboard. A build from before the rename kept it in %APPDATA%/@meldreel/app: copy it over once (the old folder stays).
{
  // Dev/test hook: DRIFTBOARD_USERDATA runs on throwaway settings, so a test never touches the real ones.
  const dst = process.env.DRIFTBOARD_USERDATA ?? path.join(app.getPath('appData'), 'Driftboard'), old = path.join(app.getPath('appData'), '@meldreel', 'app');
  if (!process.env.DRIFTBOARD_USERDATA && !existsSync(dst) && existsSync(old)) {
    try { rmSync(dst + '.tmp', { recursive: true, force: true }); cpSync(old, dst + '.tmp', { recursive: true }); renameSync(dst + '.tmp', dst); } catch { /* start fresh if the old folder cannot be copied */ }
  }
  app.setPath('userData', dst);
}
const prefs = new ComfyPrefs(path.join(app.getPath('userData'), 'comfy.json')).load();
if (!process.env.COMFY_URL && prefs.s.url) comfyUrl = prefs.s.url;
/** Profiles that failed to load (a broken user profile is skipped, not fatal). */
let profileErrors: string[] = [];
let hasNodes: (classes: string[]) => Promise<Record<string, boolean>> = async (c) => Object.fromEntries(c.map((x) => [x, false]));
const userProfilesDir = () => path.join(app.getPath('userData'), 'profiles');
const bundledProfilesDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'profiles') : path.resolve(__dirname, '../../../profiles'));
async function reloadProfiles() {
  const r = await loadProfileSet([{ dir: bundledProfilesDir(), source: 'bundled' }, { dir: userProfilesDir(), source: 'user' }]);
  profiles = r.profiles; profileErrors = r.errors;
  for (const e of r.errors) log.warn('profiles', e);
}
/** A recipe from an older profile version may name settings that no longer exist (e.g. the removed upscale switch): drop them so it still runs. */
const keepKnown = (profileId: string, values: Record<string, unknown>) => {
  const p = profiles.find((x) => x.manifest.id === profileId); if (!p) return values;
  const known = new Set([...p.manifest.slots.map((s) => s.id), 'custom_width', 'custom_height', 'custom_multiple']);
  return Object.fromEntries(Object.entries(values).filter(([k]) => known.has(k) || k.startsWith('__')));
};
if (app.isPackaged && !process.env.DRIFTBOARD_FFMPEG) process.env.DRIFTBOARD_FFMPEG = path.join(process.resourcesPath, 'ffmpeg.exe');   // ffmpeg ships next to the app, not inside app.asar
const hub = new LlmHub({ settings: path.join(app.getPath('userData'), 'llm.json'), bundled: app.isPackaged ? path.join(process.resourcesPath, 'guides') : path.resolve(__dirname, '../../../guides'), user: path.join(app.getPath('userData'), 'guides') }, {
  encrypt: (t) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t).toString('base64') : null),
  decrypt: (s) => { try { return safeStorage.decryptString(Buffer.from(s, 'base64')); } catch { return null; } },
});
let director: DirectorService | null = null;

/** What the director needs to know about each video profile: allowed lengths, reference count, prompt guide. */
function targets(): TargetProfile[] {
  return profiles.filter((p) => p.manifest.kind === 'video' && p.manifest.slots.some((s) => s.type === 'text' && s.role === 'prompt')).map((p) => {
    const sec = p.manifest.slots.find((s) => s.type === 'number' && s.role === 'duration') as { min?: number; max?: number } | undefined;
    const base = p.manifest.director?.seconds ?? [3, 5, 8, 10];
    const seconds = base.filter((n) => (sec?.min === undefined || n >= sec.min) && (sec?.max === undefined || n <= sec.max));
    const g = hub.guide(p.manifest.guide ?? '');
    // a model that takes held frames can continue a clip as the same take; those frames are repeated at the clip's start
    const gs = p.manifest.slots.find((s) => s.role === 'guide_start'); const gf = gs && p.manifest.slots.find((s) => s.id === gs.id + '_frames') as { default?: number } | undefined;
    const heldSec = gs ? (gf?.default ?? 22) / ((p.manifest as { frameGrid?: { fps?: number } }).frameGrid?.fps ?? 24) : 0;
    return { heldSec, freeSeconds: !!sec, id: p.manifest.id, title: p.manifest.title, seconds: seconds.length ? seconds : base, maxRefs: p.manifest.director?.maxRefs ?? 0, maxAudioRefs: (p.manifest.slots.find((s) => s.type === 'audio_list') as { max?: number } | undefined)?.max ?? 0, maxVideoRefs: (p.manifest.slots.find((s) => s.type === 'video_list') as { max?: number } | undefined)?.max ?? 0, promptGuide: g?.body ?? p.guide, durationLine: g?.durationLine, firstFrame: p.manifest.director?.firstFrame, lastFrame: p.manifest.director?.lastFrame };
  });
}
function makeDirector() {
  const p = project!;
  director = new DirectorService({ llm: hub.client, guides: hub.guide, load: () => p.loadBlob('director'), save: (j) => p.saveBlob('director', j), target: (id) => { const t = targets(); return t.find((x) => x.id === id) ?? t[0]; }, emit: (pr) => send('directorProgress', pr) });
}
let client = new ComfyClient({ baseUrl: comfyUrl });
const lastProject = () => path.join(app.getPath('userData'), 'last-project.txt');

const jobView = (j: import('@driftboard/core').Job): JobView => ({ ...j, inputs: project!.jobs.inputs(j.id), outputs: project!.jobs.outputs(j.id).filter((o) => { const a = project!.assets.get(o.assetId); return !a || !isPurged(a); }) });
const send = (ch: string, ...a: unknown[]) => win?.webContents.send(ch, ...a);

/** An export is upscaling on ComfyUI right now (it runs outside the job runner). */
let exportOnGpu = false;

function makeRunner() {
  runner?.removeAllListeners();
  const r = new JobRunner(project!, client, profiles, { fitPicture: fitImage, beforeJob: (job) => hub.beforeJob(Date.parse(job.created_at)), defaults: (id) => prefs.defaults(id) });
  runner = r;
  hub.gpuBusy = () => r.busy || exportOnGpu;
  hub.jobsAhead = (at) => !!project && (['queued', 'running'] as const).some((s) => project!.jobs.list(s).some((j) => Date.parse(j.created_at) <= at));
  hub.freeComfy = () => client.free().then(() => true, () => false);
  const seen = new Map<string, string>(), started = new Map<string, number>();
  r.on('job', (j) => {
    send('job', jobView(j)); if (j.status === 'done') void onJobDone(j.id);
    if ((j.status === 'failed' || j.status === 'cancelled') && j.shot_id) onShotJobEnded?.(j.shot_id);
    if (j.status === 'failed' || j.status === 'cancelled') onAssignedJob?.(j.id, null);
    if (seen.get(j.id) !== j.status) {
      seen.set(j.id, j.status);
      if (j.status === 'running') started.set(j.id, Date.now());
      const secs = started.has(j.id) && j.status !== 'running' && j.status !== 'queued' ? ` after ${Math.round((Date.now() - started.get(j.id)!) / 1000)}s` : '';
      (j.status === 'failed' ? log.error : log.info)('comfy', `job ${j.id.slice(0, 8)} ${j.profile_id ?? ''} ${j.status}${secs}${j.error ? ': ' + j.error : ''}`);
    }
  });
  r.on('progress', (id, f) => send('progress', id, f));
}

/** Probe new outputs (size, duration) and put them on the board next to the gen item that made them. */
/** Set up in register(): a shot got a new take (a continuing part may be waiting for it), or a shot's job ended without one. */
let onShotTake: ((shotId: string, assetId: string) => void) | null = null;
let onShotJobEnded: ((shotId: string) => void) | null = null;
/** Set up in register(): a job whose result is assigned somewhere (a storyboard frame, a bible picture) finished or failed. */
let onAssignedJob: ((jobId: string, assetId: string | null) => void) | null = null;
async function onJobDone(jobId: string) {
  const p = project; if (!p) return;
  const outs = p.jobs.outputs(jobId);
  for (const o of outs) await probeAsset(p, o.assetId);
  const job = p.jobs.get(jobId);
  if (job?.params.includes('"__area"')) { /* a result of an AI edit: shown in the edit, not on the canvas */ }
  else if (job?.origin && p.board.item(job.origin)) p.board.placeResults(job.origin, outs.map((o) => o.assetId));
  else if (job) {
    // no origin (Run again, Generate, Story runs): put results next to their first input on the board, else on a free spot
    const parent = p.jobs.inputs(jobId).map((i) => p.board.items().find((b) => b.kind === 'asset' && b.ref === i.assetId)).find(Boolean);
    if (parent) p.board.placeResults(parent.id, outs.map((o) => o.assetId));
    else p.board.placeNew(outs.map((o) => o.assetId));
  }
  if (job?.shot_id && p.story.shot(job.shot_id)) for (const o of outs) p.story.addTake(job.shot_id, o.assetId);
  send('board');
  onAssignedJob?.(jobId, outs[0]?.assetId ?? null);
  const firstVideo = outs.find((o) => p.assets.get(o.assetId)?.kind === 'video');
  if (job?.shot_id && firstVideo) onShotTake?.(job.shot_id, firstVideo.assetId);
}

async function probeAsset(p: Project, id: string) {
  const a = p.assets.get(id);
  if (!a || a.width !== null || a.kind === 'other') return;
  const info = await probe(p.assets.pathFor(a));
  p.db.run('UPDATE assets SET width = ?, height = ?, duration_ms = ?, fps = ?, has_audio = ? WHERE id = ?',
    info.width ?? null, info.height ?? null, info.durationMs ?? null, info.fps ?? null, info.hasAudio ? 1 : 0, id);
}

const posters = new Map<string, Promise<void>>();
function posterFor(p: Project, id: string): Promise<string | null> {
  const a = p.assets.get(id); if (!a) return Promise.resolve(null);
  const dest = path.join(p.dir, 'thumbs', `${id}.jpg`);
  if (existsSync(dest)) return Promise.resolve(dest);
  let job = posters.get(id);
  if (!job) { job = makePoster(p.assets.pathFor(a), dest).finally(() => posters.delete(id)); posters.set(id, job); }
  return job.then(() => dest, () => null);
}

const proxies = new Map<string, Promise<void>>();
function proxyFor(p: Project, id: string): Promise<string | null> {
  const a = p.assets.get(id); if (!a || a.kind !== 'video') return Promise.resolve(null);
  const dest = path.join(p.dir, 'proxies', `${id}.mp4`);
  if (existsSync(dest)) return Promise.resolve(dest);
  let job = proxies.get(id);
  if (!job) { job = makeProxy(p.assets.pathFor(a), dest).finally(() => proxies.delete(id)); proxies.set(id, job); }
  return job.then(() => dest, () => null);
}

const boardView = () => ({ items: project!.board.items(), edges: project!.board.edges(), lineage: project!.board.lineage(), views: project!.board.views(), canUndo: project!.docs.canUndo, canRedo: project!.docs.canRedo, undoLabel: project!.docs.undoLabel, redoLabel: project!.docs.redoLabel });

/* ---- known projects: a list kept in the user folder so any project can be reopened, relinked or deleted from one screen ---- */
interface Recent { dir: string; name: string; opened: number }
const recentsFile = () => path.join(app.getPath('userData'), 'projects.json');
const readRecents = async (): Promise<Recent[]> => { try { return JSON.parse(await import('node:fs/promises').then((fs) => fs.readFile(recentsFile(), 'utf8'))) as Recent[]; } catch { return []; } };
const writeRecents = (l: Recent[]) => import('node:fs/promises').then((fs) => fs.writeFile(recentsFile(), JSON.stringify(l, null, 2))).catch(() => {});
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
async function remember(dir: string, name: string) { const l = (await readRecents()).filter((r) => !same(r.dir, dir)); l.unshift({ dir, name, opened: Date.now() }); await writeRecents(l.slice(0, 100)); }

async function attach(p: Project) {
  // switching is safe: every edit is already in the project's database; a backup is taken and the old project closed cleanly before the new one opens
  if (project && project !== p) { runner?.removeAllListeners(); await project.backup().catch(() => {}); log.info('project', `saved and closed ${project.info.name}`); }
  runner?.removeAllListeners(); if (project && project !== p) project.close();
  project = p; await remember(p.dir, p.info.name);
  makeRunner();
  makeDirector();
  await import('node:fs/promises').then((fs) => fs.writeFile(lastProject(), p.dir)).catch(() => {});
  void runner?.kick();   // resume anything still queued from last time
  return { dir: p.dir, name: p.info.name };
}

function register() {
  /** Every IPC call goes through here: thrown errors and {ok:false} answers are written to the log (the user sees them in the Log tab). */
  const h = (name: string, fn: (...a: any[]) => unknown) => ipcMain.handle(name, async (_e, ...a) => {
    try {
      const r = await fn(...a);
      if (r && typeof r === 'object' && (r as { ok?: unknown }).ok === false && !(r as { cancelled?: unknown }).cancelled) log.warn('ipc', `${name}: ${(r as { error?: string }).error ?? 'failed'}`);
      return r;
    } catch (e) { log.error('ipc', `${name} threw: ${(e as Error).stack ?? (e as Error).message}`); throw e; }
  });
  h('logList', () => logger.list());
  h('logClear', () => logger.clear());
  h('logAdd', (level: 'info' | 'warn' | 'error', source: string, msg: string) => { logger.add(level, source, msg); });
  h('logReveal', () => { if (logger.path) shell.showItemInFolder(logger.path); return logger.path; });
  h('comfyStatus', async () => { try { const s = await client.ping(); return { ok: true, version: s.version, url: comfyUrl }; } catch (e) { return { ok: false, error: (e as Error).message, url: comfyUrl }; } });
  h('setComfyUrl', async (url: string) => { comfyUrl = url; client = new ComfyClient({ baseUrl: url }); optionCache.clear(); hasCache.clear(); await prefs.setUrl(url); if (project) makeRunner(); });

  /* ------------------------------------------------------------ Settings → ComfyUI */
  h('comfyPrefs', () => ({ url: comfyUrl, profiles: prefs.s.profiles, userDir: userProfilesDir(), errors: profileErrors }));
  h('comfySetDefault', async (id: string, key: string, value: unknown) => { await prefs.setDefault(id, key, value); });
  h('comfySetEnabled', async (id: string, on: boolean) => { await prefs.setEnabled(id, on); });
  h('comfyResetProfile', async (id: string) => { await prefs.reset(id); });
  h('comfyHas', async (classes: string[]) => hasNodes(classes));
  /** Per profile: is everything it would send right now (your models and switches included) installed in ComfyUI? */
  h('comfyHealth', async () => {
    const out: { id: string; ok: boolean; missingNodes: string[]; missingModels: { kind: string; name: string }[]; error?: string }[] = [];
    for (const p of profiles) {
      try {
        const v: Record<string, unknown> = { ...prefs.defaults(p.manifest.id) };
        for (const s of p.manifest.slots) {
          if (s.type === 'text' && s.required && v[s.id] === undefined) v[s.id] = 'x';
          if ((s.type === 'image' || s.type === 'video') && s.required) v[s.id] = s.type === 'image' ? 'x.png' : 'x.mp4';
          if ((s.type === 'image' || s.type === 'video' || s.type === 'image_list' || s.type === 'video_list' || s.type === 'audio_list') && !('required' in s && s.required)) delete v[s.id];
          // a list that must not be empty (the picture to edit) gets stand-ins, or the check itself would fail
          if ((s.type === 'image_list' || s.type === 'video_list' || s.type === 'audio_list') && s.min > 0) v[s.id] = Array(s.min).fill('x.png');
        }
        const r = await client.preflight(p.manifest, applySlots(p, keepKnown(p.manifest.id, v)).graph);
        out.push({ id: p.manifest.id, ...r });
      } catch (e) { out.push({ id: p.manifest.id, ok: false, missingNodes: [], missingModels: [], error: (e as Error).message }); }
    }
    return out;
  });
  h('openProfilesFolder', async () => { await import('node:fs/promises').then((fs) => fs.mkdir(userProfilesDir(), { recursive: true })); await shell.openPath(userProfilesDir()); return userProfilesDir(); });
  const wf = new Workflows({ url: () => comfyUrl, userDir: userProfilesDir, profiles: () => profiles, reload: async () => { await reloadProfiles(); optionCache.clear(); runner?.setProfiles(profiles); } });
  h('workflowPick', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import a ComfyUI workflow', properties: ['openFile'], filters: [{ name: 'Workflow, or a picture or clip made by ComfyUI', extensions: ['json', 'png', 'mp4', 'webm', 'mkv', 'mov'] }] });
    return r.canceled || !r.filePaths[0] ? { ok: false, error: '', cancelled: true } : wf.fromFile(r.filePaths[0]);
  });
  h('workflowFile', (file: string) => wf.fromFile(file));
  h('workflowText', (text: string) => wf.fromText(text));
  h('workflowComfyList', () => wf.comfyList().catch(() => []));
  h('workflowComfy', (p: string) => wf.fromComfy(p));
  h('workflowOpen', (id: string) => wf.open(id));
  h('workflowSave', (d: WorkflowDraft, base?: string) => wf.save(d, base));
  h('workflowTest', (d: WorkflowDraft) => wf.test(d));
  h('workflowDelete', async (id: string) => {
    const p = profiles.find((x) => x.manifest.id === id); if (!p || p.source !== 'user') return { ok: false, error: 'Only your own workflows can be deleted.' };
    try { await shell.trashItem(p.dir); await reloadProfiles(); optionCache.clear(); runner?.setProfiles(profiles); return { ok: true }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('reloadProfiles', async () => { await reloadProfiles(); optionCache.clear(); runner?.setProfiles(profiles); return { count: profiles.length, errors: profileErrors }; });
  h('projectCurrent', () => (project ? { dir: project.dir, name: project.info.name } : null));
  /**
   * New project: the user names it, then picks WHERE it goes; the app makes the project's own folder there, named like
   * the project (a number is added when that name is taken). Picking an empty folder that already has the project's
   * name (made by hand before) uses that folder as it is.
   */
  h('projectNew', async (name?: string) => {
    const fs = await import('node:fs/promises');
    const title = (name ?? '').trim() || 'New project';
    const lastFile = path.join(app.getPath('userData'), 'last-project-parent.txt');
    const last = await fs.readFile(lastFile, 'utf8').then((t) => t.trim(), () => '');
    const r = await dialog.showOpenDialog(win!, { title: `Where should the folder "${title}" go?`, buttonLabel: 'Create the project here', defaultPath: last || app.getPath('documents'), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const picked = r.filePaths[0];
    const safe = folderName(title);
    const isEmpty = async (d: string) => (await fs.readdir(d).catch(() => ['x'])).length === 0;
    let dir: string;
    if (path.basename(picked).toLowerCase() === safe.toLowerCase() && await isEmpty(picked)) dir = picked;
    else {
      dir = path.join(picked, safe);
      for (let n = 2; await fs.access(dir).then(() => true, () => false); n++) dir = path.join(picked, `${safe} ${n}`);
    }
    await fs.writeFile(lastFile, path.dirname(dir)).catch(() => {});
    return attach(await Project.create(dir, title));
  });
  h('projectList', async () => {
    const fs = await import('node:fs/promises');
    const out = [];
    for (const r of await readRecents()) {
      const ok = await fs.access(await projectFile(r.dir)).then(() => true, () => false);
      out.push({ ...r, missing: !ok, current: !!project && same(project.dir, r.dir) });
    }
    return out;
  });
  h('projectSwitch', async (dir: string) => {
    try { return { ok: true, project: await attach(await Project.open(dir)) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('projectForget', async (dir: string) => { await writeRecents((await readRecents()).filter((r) => !same(r.dir, dir))); });
  /** The folder moved: point the entry at the new place (it must hold a Driftboard project). */
  h('projectRelink', async (oldDir: string) => {
    const fs = await import('node:fs/promises');
    const r = await dialog.showOpenDialog(win!, { title: 'Find the project folder (the one containing project.driftboard.json)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'Cancelled' };
    const dir = r.filePaths[0];
    try {
      const info = JSON.parse(await fs.readFile(await projectFile(dir), 'utf8')) as { name: string };
      const l = (await readRecents()).filter((x) => !same(x.dir, oldDir) && !same(x.dir, dir)); l.unshift({ dir, name: info.name, opened: Date.now() }); await writeRecents(l);
      return { ok: true };
    } catch { return { ok: false, error: 'That folder is not a Driftboard project (no project.driftboard.json).' }; }
  });
  /** Delete a project folder: to the Recycle Bin (recoverable). The open project cannot be deleted. */
  h('projectDelete', async (dir: string) => {
    if (project && same(project.dir, dir)) return { ok: false, error: 'This project is open. Open another one first.' };
    try { await shell.trashItem(path.resolve(dir)); } catch (e) { if (await import('node:fs/promises').then((fs) => fs.access(dir).then(() => true, () => false))) return { ok: false, error: (e as Error).message }; }
    await writeRecents((await readRecents()).filter((r) => !same(r.dir, dir))); log.info('project', `moved ${dir} to the Recycle Bin`); return { ok: true };
  });
  h('projectRename', async (dir: string, name: string) => {
    const fs = await import('node:fs/promises'); const nm = name.trim(); if (!nm) return;
    if (project && same(project.dir, dir)) await project.rename(nm);
    else { const f = await projectFile(dir); const info = JSON.parse(await fs.readFile(f, 'utf8')); info.name = nm; await fs.writeFile(f, JSON.stringify(info, null, 2)); }
    await writeRecents((await readRecents()).map((r) => (same(r.dir, dir) ? { ...r, name: nm } : r)));
  });
  h('projectOpen', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Open a Driftboard project folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return attach(await Project.open(r.filePaths[0]));
  });
  /** Settings › LLM: choose basalt.exe (the app then looks for the models near it) or the models folder. */
  h('basaltPick', async (what: 'exe' | 'models'): Promise<{ ok: boolean; error?: string }> => {
    const r = await dialog.showOpenDialog(win!, what === 'exe'
      ? { title: 'Choose basalt.exe', properties: ['openFile'], defaultPath: hub.s.basalt.exe || undefined, filters: [{ name: 'Basalt', extensions: ['exe'] }] }
      : { title: 'Folder with your .basalt model files', properties: ['openDirectory'], defaultPath: hub.s.basalt.models || undefined });
    const p = r.filePaths[0]; if (r.canceled || !p) return { ok: false };
    if (what === 'exe' && path.basename(p).toLowerCase() !== 'basalt.exe') return { ok: false, error: `That is ${path.basename(p)}. Choose basalt.exe (in Basalt's bin folder).` };
    if (what === 'models' && !(await modelFiles(p)).length) return { ok: false, error: 'No .basalt files in that folder.' };
    const models = what === 'models' ? p : (await modelFiles(hub.s.basalt.models)).length ? hub.s.basalt.models : await findModels(p), files = await modelFiles(models);
    await hub.set({ basalt: { models, ...(what === 'exe' ? { exe: p } : {}) }, ...(what === 'exe' ? { url: `http://127.0.0.1:${hub.s.basalt.port}/v1`, backend: 'basalt' as const } : {}), ...(files.includes(hub.s.model) ? {} : { model: files[0] ?? '' }) });
    return { ok: true };
  });
  h('basaltStop', () => hub.basalt.stop());
  const llmx = registerLlm({ h, hub, project: () => project, profiles: () => profiles, targets, send, imageData: async (id) => {
    // a picture (or a clip's poster) at most 768 px wide as a JPEG data URL, small enough for a vision model's context
    const p = project; const a = p?.assets.get(id); if (!p || !a) return null;
    const tmp = path.join(p.dir, 'thumbs', `vis-${id.slice(0, 8)}-${Date.now()}.jpg`);
    try {
      const src = a.kind === 'video' ? await posterFor(p, id) : p.assets.pathFor(a);
      if (!src) return null;
      await transformMedia(src, tmp, { op: 'resize', width: Math.min(768, a.width ?? 768) }, 'image', {});
      return 'data:image/jpeg;base64,' + (await import('node:fs/promises').then((fs) => fs.readFile(tmp))).toString('base64');
    } catch (e) { log.warn('llm', `could not prepare picture ${id.slice(0, 8)}: ${(e as Error).message}`); return null; }
    finally { await import('node:fs/promises').then((fs) => fs.rm(tmp, { force: true })); }
  } });
  const D = () => { if (!director) throw new Error('Open or create a project first.'); return director; };
  h('directorState', () => ({ state: D().state, targets: targets().map((t) => ({ id: t.id, title: t.title, seconds: t.seconds, maxRefs: t.maxRefs, maxAudioRefs: t.maxAudioRefs, maxVideoRefs: t.maxVideoRefs })) }));
  h('directorSetScript', (text: string, style?: string) => D().setScript(text, style));
  h('directorSetTarget', (id: string) => D().setTarget(id));
  h('directorInterpret', async (text: string) => {
    try { return { ok: true, state: await hub.use('director', () => D().interpret(text), { batch: true, label: 'Interpret script' }) }; }
    catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('directorSetInterpreted', (text: string) => D().setInterpreted(text));
  h('directorUseInterpreted', () => D().useInterpreted());
  h('directorMissing', async (source: string, interpreted: string) => (await import('@driftboard/director')).missingDialogue(source, interpreted));
  h('directorUpdate', (patch: any) => D().update(patch));
  h('directorCancel', () => D().cancel());
  h('directorRun', async (step: any, opts?: { only?: string | string[]; force?: boolean }) => {
    try {
      const old = D().state.bible;
      const state = await hub.use('director', () => D().run(step, opts), { batch: true });
      if (step === 'bible') blocksFromBible(state.storyId, old, state.bible);
      return { ok: true, state };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /**
   * The bible step decides the film blocks that hold for the whole film: its style is the "Film look" block (one setting,
   * not two), and it proposes camera style, sound, music and dialogue language from the script's tone. A block is filled
   * only when it is empty or still holds what the previous bible proposed: what the user wrote is never replaced.
   */
  const blocksFromBible = (storyId: string | undefined, old: Bible | undefined, bible: Bible | undefined) => {
    if (!project || !storyId || !bible) return;
    const blocks = project.story.blocks(storyId).blocks.map((b) => ({ ...b }));
    const want: [string, string, string, string | undefined][] = [
      ['look', 'Film look', bible.style, old?.style],
      ...(['camera', 'sound', 'music', 'language'] as const).map((k): [string, string, string, string | undefined] => [k, ({ camera: 'Camera style', sound: 'Sound and ambience', music: 'Background music', language: 'Dialogue language' })[k], bible.blocks?.[k] ?? '', old?.blocks?.[k]]),
    ];
    let changed = false;
    for (const [id, name, text, before] of want) {
      if (!text.trim()) continue;
      const b = blocks.find((x) => x.id === id);
      if (b && b.text.trim() && b.text.trim() !== (before ?? '').trim()) continue;   // the user's own text wins
      if (b) { if (b.text !== text) { b.text = text; changed = true; } } else { blocks.push({ id, name, text }); changed = true; }
    }
    if (changed) { project.story.setBlocks(storyId, blocks); send('board'); }
  };
  h('directorAccept', () => {
    const d = D(), p = project!;
    if (d.state.bible) p.story.setBible(d.state.bible);
    // running it again updates the same story; the first time makes a new one (named by the user, else by the LLM in the background)
    let sid = d.state.storyId && p.story.story(d.state.storyId) ? d.state.storyId : undefined;
    if (!sid) {
      const name = d.state.name?.trim() || `Story ${p.story.stories().length + 1}`;
      sid = llmx.newStory(name, d.state.scriptText || d.state.parsed?.text || '', !d.state.name?.trim()).id;
      d.update({ storyId: sid });
    } else p.saveBlob('active_story', sid);
    const r = p.story.importPlan(d.buildPlan(), { keepEditedPrompts: true, storyId: sid });
    send('board'); return r;
  });
  /* director runs: each run is its own project (state + storyboard). The open run is the live director state; it is written back to its slot whenever the list is read or the user switches. */
  type RunRec = { id: string; name: string; ts: number; summary: string; state: unknown; storyboard: unknown };
  const runs = (): RunRec[] => {
    try { const raw = project?.loadBlob('director_runs'); if (raw) return JSON.parse(raw) as RunRec[]; } catch { /* below */ }
    // first time: old "Saved" snapshots become runs, and so does whatever is open now
    let l: RunRec[] = []; try { l = (JSON.parse(project?.loadBlob('director_snapshots') ?? '[]') as RunRec[]).map((x) => ({ id: x.id, name: x.name, ts: x.ts, summary: x.summary, state: x.state, storyboard: x.storyboard })); } catch { /* none */ }
    if (director && !dirEmpty()) { const r = recOf(Math.random().toString(36).slice(2, 10), ''); l.push(r); }
    saveRuns(l); return l;
  };
  const saveRuns = (l: RunRec[]) => project?.saveBlob('director_runs', JSON.stringify(l));
  const sbNow = () => { try { return JSON.parse(project?.loadBlob('storyboard') ?? 'null'); } catch { return null; } };
  const dirEmpty = () => { const s = D().state, sb = sbNow() as { frames?: unknown[] } | null; return !s.scriptText.trim() && !s.bible && !s.scenes?.length && !Object.keys(s.shots).length && !(sb?.frames?.length); };
  const recOf = (id: string, oldName: string): RunRec => { const s = D().state; const sb = sbNow() as { frames?: unknown[] } | null; return { id, name: s.name?.trim() || oldName || s.parsed?.title || (s.scriptText.trim().slice(0, 30) || 'Untitled run'), ts: Date.now(), summary: `${s.parsed ? (s.parsed.mode === 'screenplay' ? s.parsed.scenes.length + ' scenes' : 'story text') : 'no script'} · ${s.bible ? s.bible.characters.length + ' characters · ' : ''}${Object.values(s.shots).reduce((n, x) => n + x.shots.length, 0)} shots · ${sb?.frames?.length ?? 0} pictures`, state: JSON.parse(JSON.stringify(s)), storyboard: sb }; };
  const activeRun = (): string | null => project?.loadBlob('director_active') || null;
  const setActiveRun = (id: string | null) => project?.saveBlob('director_active', id ?? '');
  const syncRun = () => { const id = activeRun(); const l = runs(); const i = l.findIndex((x) => x.id === id); if (!id || i < 0) return l; l[i] = recOf(id, l[i]!.name); saveRuns(l); return l; };
  const cards = (l: RunRec[]) => l.map(({ id, name, ts, summary }) => ({ id, name, ts, summary })).reverse();
  h('directorRuns', () => { const l = syncRun(); const a = activeRun(); return { activeId: l.some((x) => x.id === a) ? a : null, runs: cards(l) }; });
  h('directorNewRun', () => {
    syncRun();
    project!.saveBlob('storyboard', JSON.stringify({ frames: [], idea: '' })); D().reset();
    const l = runs(); const r = recOf(Math.random().toString(36).slice(2, 10), `Run ${l.length + 1}`); l.push(r); saveRuns(l); setActiveRun(r.id); return D().state;
  });
  h('directorOpenRun', (id: string) => {
    syncRun(); const l = runs(), r = l.find((x) => x.id === id); if (!r) throw new Error('That run is gone.');
    project!.saveBlob('storyboard', JSON.stringify(r.storyboard ?? { frames: [], idea: '' })); setActiveRun(id);
    return D().loadState(r.state as never);
  });
  h('directorBack', () => { syncRun(); setActiveRun(null); });
  h('directorRunEdit', (id: string, patch: { name?: string; remove?: boolean }) => {
    syncRun(); let l = runs();
    if (patch.remove) { l = l.filter((x) => x.id !== id); if (activeRun() === id) setActiveRun(null); }
    else { l = l.map((x) => (x.id === id ? { ...x, name: patch.name?.trim() || x.name } : x)); if (activeRun() === id && patch.name?.trim()) D().update({ name: patch.name.trim() }); }
    saveRuns(l); return cards(l);
  });
  h('directorClearAll', () => { project!.saveBlob('storyboard', JSON.stringify({ frames: [], idea: '' })); return D().reset(); });
  h('directorImportFile', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import a script', properties: ['openFile'], filters: [{ name: 'Script', extensions: ['fountain', 'txt', 'md'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return (await import('node:fs/promises')).readFile(r.filePaths[0], 'utf8');
  });
  h('timelineLoad', () => project?.loadTimeline() ?? null);
  h('timelineSave', (json: string) => { project?.saveTimeline(json); });
  h('reveal', (p: string) => { shell.showItemInFolder(p); });
  h('exportsDir', () => { const d = path.join(project!.dir, 'exports'); void import('node:fs/promises').then((fs) => fs.mkdir(d, { recursive: true })); return d; });
  h('assetReveal', (id: string) => { const a = project?.assets.get(id); if (a) shell.showItemInFolder(project!.assets.pathFor(a)); });
  /** Save media outside the project: one file as it is, several as one zip. The user picks where. */
  h('assetsDownload', async (ids: string[]) => {
    try {
      if (!project) throw new Error('Open or create a project first.');
      const fsp = await import('node:fs/promises');
      const files = ids.map((id) => project!.assets.get(id)).filter((a): a is NonNullable<typeof a> => !!a).map((a) => ({ a, p: project!.assets.pathFor(a) }));
      if (!files.length) throw new Error('Nothing to download.');
      const nameOf = (x: { a: { id: string; original_name?: string | null }; p: string }) => { const ext = path.extname(x.p); const base = (x.a.original_name ?? '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || x.a.id.slice(0, 8); return base + ext; };
      if (files.length === 1) {
        const f = files[0]!;
        const r = await dialog.showSaveDialog(win!, { title: 'Download media', defaultPath: path.join(app.getPath('downloads'), nameOf(f)) });
        if (r.canceled || !r.filePath) return { ok: false, error: 'Cancelled', cancelled: true };
        await fsp.copyFile(f.p, r.filePath); return { ok: true, path: r.filePath, count: 1 };
      }
      const r = await dialog.showSaveDialog(win!, { title: `Download ${files.length} files as a zip`, defaultPath: path.join(app.getPath('downloads'), `${project.info.name} media.zip`), filters: [{ name: 'Zip archive', extensions: ['zip'] }] });
      if (r.canceled || !r.filePath) return { ok: false, error: 'Cancelled', cancelled: true };
      const seen = new Map<string, number>();
      const entries = files.map((f) => { let n = nameOf(f); const k = n.toLowerCase(); const c = seen.get(k) ?? 0; seen.set(k, c + 1); if (c) n = n.replace(/(\.[^.]*)?$/, ` (${c + 1})$1`); return { name: n, path: f.p }; });
      await zipStore(entries, r.filePath); return { ok: true, path: r.filePath, count: files.length };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  let exportAbort: AbortController | null = null;
  h('exportCancel', () => { exportAbort?.abort(); });
  /* Every export of the project (film or clip bundle), newest first: shown in Activity › Jobs, kept in the project. */
  const exportsOf = (): ExportRec[] => { try { return JSON.parse(project?.loadBlob('exports') ?? '[]') as ExportRec[]; } catch { return []; } };
  const exportSave = (r: ExportRec) => { const p = project; if (!p) return; const l = [r, ...exportsOf().filter((x) => x.id !== r.id)].slice(0, 100); p.saveBlob('exports', JSON.stringify(l)); send('exports', l); };
  const randomId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  h('exportsList', () => exportsOf().map((r) => (r.status === 'running' && !exportAbort ? { ...r, status: 'failed' as const, error: 'Interrupted when the app closed' } : { ...r, missing: r.status === 'done' && !existsSync(r.path) })));
  h('exportForget', (ids: string[]) => { const p = project; if (!p) return; const l = exportsOf().filter((x) => !ids.includes(x.id) || x.status === 'running'); p.saveBlob('exports', JSON.stringify(l)); send('exports', l); });
  /** The upscaler for one export: the same profiles and saved settings as the Upscale dialog, on a ComfyUI connection of its own. */
  const exportUpscaler = (choice: UpscaleChoice, signal: AbortSignal) => {
    const profile = profiles.find((x) => x.manifest.id === choice.method && x.manifest.tool === 'upscale');
    if (!profile) throw new Error('That upscaler is not installed.');
    return upscaleRunner({ client: new ComfyClient({ baseUrl: comfyUrl }), profile, defaults: prefs.defaults(choice.method), choice, budget: totalmem() * 0.25, signal, before: () => hub.beforeJob() });
  };
  h('exportTimeline', async (plan: RenderPlan, opts: { name?: string; ask?: boolean; dir?: string; upscale?: UpscaleChoice & { w: number; h: number } } = {}) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    if (exportAbort) return { ok: false, error: 'An export is already running.' };
    const fsp = await import('node:fs/promises');
    const safe = (opts.name?.trim() || project.info.name).replace(/[\\/:*?"<>|]/g, '_');
    let pick: { canceled: boolean; filePath?: string };
    if (process.env.DRIFTBOARD_EXPORT_PATH) pick = { canceled: false, filePath: process.env.DRIFTBOARD_EXPORT_PATH };
    else if (opts.ask) pick = await dialog.showSaveDialog(win!, { title: 'Export film', defaultPath: path.join(opts.dir || path.join(project.dir, 'exports'), `${safe}.mp4`), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
    else {   // straight into the project's exports folder, never overwriting an earlier export
      const dir = opts.dir || path.join(project.dir, 'exports'); await fsp.mkdir(dir, { recursive: true });
      let f = path.join(dir, `${safe}.mp4`), n = 2; while (await fsp.access(f).then(() => true, () => false)) f = path.join(dir, `${safe} (${n++}).mp4`);
      pick = { canceled: false, filePath: f };
    }
    if (pick.canceled || !pick.filePath) return { ok: false, error: 'Cancelled', cancelled: true };
    const mapped: RenderPlan = { ...plan, clips: plan.clips.map((c) => { const a = project!.assets.get(c.file); if (!a) throw new Error(`Asset ${c.file.slice(0, 8)} is missing`); return { ...c, file: project!.assets.pathFor(a) }; }) };
    exportAbort = new AbortController();
    const signal = exportAbort.signal, up = opts.upscale, film = pick.filePath;
    let rec: ExportRec = { id: randomId(), kind: 'film', path: film, status: 'running', started: Date.now(), clips: plan.clips.filter((c) => c.kind !== 'audio').length };
    exportSave(rec);
    let saved = false, tmp = '';
    try {
      const upscaler = up ? exportUpscaler(up, signal) : null;
      await upscaler?.check();   // before the render: a missing node should not cost a whole export first
      log.info('export', `start: ${plan.clips.length} clips → ${film}`); const t0 = Date.now();
      const share = up ? 0.15 : 1;
      await renderTimeline(mapped, film, { onProgress: (f) => send('exportProgress', f * share * (up ? 1 : 0.999)), signal });
      saved = true;
      log.info('export', `done in ${Math.round((Date.now() - t0) / 1000)}s`);
      let result = film;
      if (up && upscaler) {
        const stem = film.replace(/\.mp4$/i, '') + ` (upscaled ${up.w}x${up.h})`;
        let big = `${stem}.mp4`; for (let n = 2; existsSync(big); n++) big = `${stem} (${n}).mp4`;
        tmp = path.join(path.dirname(film), `.upscale-${rec.id}`);
        const cuts = [...new Set(plan.clips.filter((c) => c.kind !== 'audio').flatMap((c) => [Math.round(c.start * plan.fps), Math.round((c.start + c.duration) * plan.fps)]))];
        exportOnGpu = true;
        await upscaler.upscale(film, big, up, tmp, { cuts, onProgress: (f, i, n) => {
          const note = n > 1 ? `Upscaling piece ${i} of ${n}` : 'Upscaling';
          if (rec.note !== note) { rec = { ...rec, note }; exportSave(rec); }
          send('exportProgress', Math.min(0.999, share + (1 - share) * f));
        } });
        result = big;
        log.info('export', `upscaled to ${up.w}x${up.h} in ${Math.round((Date.now() - t0) / 1000)}s → ${big}`);
      }
      exportSave({ ...rec, path: result, note: undefined, status: 'done', finished: Date.now() });
      return { ok: true, path: result };
    } catch (e) {
      const cancelled = signal.aborted;
      const kept = up && saved ? `The film without upscale was saved as ${path.basename(film)}.` : '';
      const error = cancelled ? kept : [(e as Error).message, kept].filter(Boolean).join(' ');
      if (!cancelled) log.error('export', (e as Error).message);
      exportSave({ ...rec, note: undefined, status: cancelled ? 'cancelled' : 'failed', finished: Date.now(), error: error || undefined });
      return { ok: false, error: error || 'Cancelled', cancelled, film: up && saved ? film : undefined };
    } finally { exportOnGpu = false; exportAbort = null; send('exportProgress', 1); if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  });
  /** The timeline's source files, whole and untouched, in one zip: named in timeline order, with the sound files (or each clip's sound as WAV) when asked. */
  h('exportBundle', async (o: { clips: { assetId: string; name: string }[]; sounds: { assetId: string; name: string }[]; clipSound: boolean; name?: string; ask?: boolean; upscale?: UpscaleChoice & { sizes: Record<string, { w: number; h: number }> } }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    if (exportAbort) return { ok: false, error: 'An export is already running.' };
    const p = project, fsp = await import('node:fs/promises');
    const clean = (x: string) => x.replace(/[^\p{L}\p{N} ._()-]+/gu, '_').trim().slice(0, 80) || 'clip';
    const dir = path.join(p.dir, 'exports'); await fsp.mkdir(dir, { recursive: true });
    const base = clean(o.name?.trim() || p.info.name) + (o.upscale ? ' clips (upscaled)' : ' clips');
    let out = path.join(dir, `${base}.zip`);
    for (let n = 2; existsSync(out); n++) out = path.join(dir, `${base} (${n}).zip`);
    if (o.ask) { const r = await dialog.showSaveDialog(win!, { title: 'Export the clips as a zip', defaultPath: out, filters: [{ name: 'Zip archive', extensions: ['zip'] }] }); if (r.canceled || !r.filePath) return { ok: false, error: 'Cancelled', cancelled: true }; out = r.filePath; }
    let rec: ExportRec = { id: randomId(), kind: 'clips', path: out, status: 'running', started: Date.now(), clips: o.clips.length };
    exportAbort = new AbortController(); exportSave(rec);
    const signal = exportAbort.signal, up = o.upscale; let zipping = false;
    const tmp = path.join(p.dir, 'thumbs', `bundle-${Date.now()}`); await fsp.mkdir(tmp, { recursive: true });
    try {
      const upscaler = up ? exportUpscaler(up, signal) : null;
      // each file is upscaled once, however often it is on the timeline; a clip with no size here goes in as it is
      const todo = up ? [...new Set(o.clips.map((c) => c.assetId))].filter((id) => up.sizes[id] && p.assets.get(id)?.kind === 'video') : [];
      const bigger = new Map<string, string>();
      const share = todo.length ? 0.9 : 0;
      if (todo.length) { await upscaler!.check(); exportOnGpu = true; }
      for (const [i, id] of todo.entries()) {
        const a = p.assets.get(id)!, dest = path.join(tmp, `up-${i}.mp4`);
        await upscaler!.upscale(p.assets.pathFor(a), dest, up!.sizes[id]!, path.join(tmp, 'work'), { onProgress: (f, n, of) => {
          const note = `Upscaling clip ${i + 1} of ${todo.length}${of > 1 ? `, piece ${n} of ${of}` : ''}`;
          if (rec.note !== note) { rec = { ...rec, note }; exportSave(rec); }
          send('exportProgress', (share * (i + f)) / todo.length);
        } });
        bigger.set(id, dest);
      }
      exportOnGpu = false;
      const entries: { name: string; path: string }[] = []; const pad = (n: number) => String(n).padStart(Math.max(2, String(o.clips.length).length), '0');
      for (const [i, c] of o.clips.entries()) {
        const a = p.assets.get(c.assetId); if (!a) throw new Error(`Clip ${i + 1} is missing its file.`);
        const nm = `${pad(i + 1)}_${clean(c.name)}`; const big = bigger.get(a.id); entries.push({ name: `${nm}.${big ? 'mp4' : a.ext}`, path: big ?? p.assets.pathFor(a) });
        if (o.clipSound && a.kind === 'video' && a.has_audio) { const wav = path.join(tmp, `${i}.wav`); await cutMedia(p.assets.pathFor(a), wav, { start: 0, end: (a.duration_ms ?? 0) / 1000 + 1, mode: 'audio' }); entries.push({ name: `sound/${nm}.wav`, path: wav }); }
        if (exportAbort.signal.aborted) throw new Error('Export cancelled');
        send('exportProgress', share + ((1 - share) * 0.5 * (i + 1)) / Math.max(1, o.clips.length));
      }
      for (const [i, c] of o.sounds.entries()) { const a = p.assets.get(c.assetId); if (a) entries.push({ name: `sound/track_${pad(i + 1)}_${clean(c.name)}.${a.ext}`, path: p.assets.pathFor(a) }); }
      if (!entries.length) throw new Error('The timeline has no clips.');
      zipping = true;
      await zipStore(entries, out, (f) => send('exportProgress', Math.min(0.999, share + (1 - share) * (0.5 + f / 2))));
      exportSave({ ...rec, note: undefined, status: 'done', finished: Date.now() });
      return { ok: true, path: out, count: entries.length };
    } catch (e) { const cancelled = signal.aborted; if (zipping) await fsp.rm(out, { force: true }).catch(() => {}); if (!cancelled) log.error('export', (e as Error).message); exportSave({ ...rec, note: undefined, status: cancelled ? 'cancelled' : 'failed', finished: Date.now(), error: cancelled ? undefined : (e as Error).message }); return { ok: false, error: (e as Error).message, cancelled }; }
    finally { exportOnGpu = false; exportAbort = null; send('exportProgress', 1); await fsp.rm(tmp, { recursive: true, force: true }); }
  });
  /** Manifests plus what the form needs: each slot's current value in the workflow (shown as the default), and the size node's step. */
  h('profiles', () => profiles.map((p) => ({
    ...p.manifest, source: p.source ?? 'bundled', enabled: prefs.enabled(p.manifest.id),
    slots: p.manifest.slots.map((s) => {
      const t = 'bind' in s && s.bind?.[0] ? p.workflow[s.bind[0].node]?.inputs[s.bind[0].input] : undefined;
      const wfDefault = (s.type === 'number' || s.type === 'enum') && (typeof t === 'number' || typeof t === 'string') ? t : undefined;
      const cs = s.type === 'enum' ? s.customSize : undefined;
      const customMultiple = cs ? cs.multiple ?? (cs.node ? p.workflow[cs.node]?.inputs.multiple as number | undefined : undefined) ?? 8 : undefined;
      return { ...s, ...(wfDefault !== undefined ? { wfDefault } : {}), ...(customMultiple ? { customMultiple } : {}) };
    }),
  })));
  /** Allowed values of each enum slot, read from the running ComfyUI (so dropdowns always match the installed nodes). */
  const optionCache = new Map<string, Record<string, string[]>>();
  /** Which node classes ComfyUI has (for optional speed-ups such as SageAttention). */
  const hasCache = new Map<string, boolean>();
  hasNodes = async (classes: string[]) => {
    const ask = classes.filter((c) => !hasCache.has(c));
    if (ask.length) { try { const info = await client.objectInfo(ask); for (const c of ask) hasCache.set(c, !!info[c]); } catch { return Object.fromEntries(classes.map((c) => [c, false])); } }
    return Object.fromEntries(classes.map((c) => [c, hasCache.get(c) ?? false]));
  };
  const optionsOf = async (profileId: string): Promise<Record<string, string[]>> => {
    const p = profiles.find((x) => x.manifest.id === profileId); if (!p) return {};
    const hit = optionCache.get(profileId); if (hit) return hit;
    const out: Record<string, string[]> = {};
    try {
      const enums = p.manifest.slots.filter((s) => s.type === 'enum' && s.bind?.length);
      const classes = [...new Set(enums.map((s) => p.workflow[(s as { bind: { node: string }[] }).bind[0]!.node]?.class_type).filter(Boolean) as string[])];
      const info = await client.objectInfo(classes);
      for (const s of enums) {
        const b = (s as { bind: { node: string; input: string }[] }).bind[0]!;
        const spec = (info[p.workflow[b.node]?.class_type ?? ''] as { input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> } } | undefined)?.input;
        const def = spec?.required?.[b.input] ?? spec?.optional?.[b.input];
        const opts = Array.isArray(def?.[0]) ? (def![0] as string[]) : ((def?.[1] as { options?: string[] } | undefined)?.options);
        if (Array.isArray(opts) && opts.length) out[s.id] = opts.map(String);
      }
      const lo = p.manifest.slots.filter((s) => s.type === 'lora_list');
      if (lo.length) { const files = await client.modelFiles('lora').catch(() => [] as string[]); for (const s of lo) out[s.id] = files; }
      if (Object.keys(out).length) optionCache.set(profileId, out);
    } catch { /* ComfyUI not reachable: the form falls back to a plain field */ }
    return out;
  };
  h('profileOptions', (profileId: string) => optionsOf(profileId));
  const B = () => project!.board;
  const changed = <T,>(fn: () => T) => { const r = fn(); send('board'); return r; };
  h('board', () => (project ? boardView() : { items: [], edges: [], lineage: [], views: [], canUndo: false, canRedo: false }));
  /** Working parts (cut-outs for the model, raw results of an edit): kept out of the Library, unless someone put one on the canvas. */
  const partIds = (): Set<string> => {
    const p = project!; const rows = p.db.all<{ id: string }>(`SELECT id FROM jobs WHERE params LIKE '%"__area"%' OR params LIKE '%"areaCrop"%'`);
    const on = new Set(p.board.items().filter((i) => i.kind === 'asset').map((i) => i.ref)), out = new Set<string>();
    for (const r of rows) for (const o of p.jobs.outputs(r.id)) if (!on.has(o.assetId)) out.add(o.assetId);
    return out;
  };
  h('story', () => {
    if (!project) return { tree: [], all: [], stories: [], activeId: null, meta: {}, tags: [], folders: [], ms: { stories: [], items: [], refs: [] } };
    const st = project.story, stories = st.stories(), all = st.tree();
    let active = project.loadBlob('active_story'); if (active && !stories.some((s) => s.id === active)) active = null;
    if (!active && stories.length === 1) active = stories[0]!.id;
    const cards = stories.map((s) => { const t = all.filter((x) => x.scene.storyId === s.id); const shots = t.flatMap((x) => x.shots); return { id: s.id, name: s.name, created: s.created, scenes: t.length, shots: shots.length, takes: shots.reduce((n, x) => n + x.takes.length, 0), picked: shots.filter((x) => x.pick).length }; });
    return { tree: active ? st.tree(active) : [], all, stories: cards, activeId: active, meta: (() => { const m: Record<string, import('@driftboard/core').AssetMeta & { part?: boolean }> = Object.fromEntries(st.allMeta()); for (const id of partIds()) m[id] = { ...m[id], part: true }; return m; })(), tags: st.allTags(), folders: st.folders(), ms: project.manual.view(), bible: st.bible() };
  });
  h('storyActive', (id: string | null) => { project?.saveBlob('active_story', id ?? ''); send('board'); });
  const STORY_OPS = new Set(['addStory', 'renameStory', 'removeStory', 'addScene', 'updateScene', 'removeScene', 'moveScene', 'addShot', 'updateShot', 'removeShot', 'moveShot', 'addTake', 'removeTake', 'setTakeStatus', 'setTakeNote', 'setPick', 'setMeta', 'addTag', 'removeTag', 'renameMany', 'tagMany', 'moveMany', 'addFolder', 'renameFolder', 'removeFolder']);
  h('storyOp', (op: string, ...args: unknown[]) => {
    if (!project || !STORY_OPS.has(op)) throw new Error(`Unknown story operation ${op}`);
    // a prompt the user edited: check its spoken lines again (the warnings written with the old text no longer apply)
    if (op === 'updateShot' && args[1] && typeof args[1] === 'object' && 'prompt' in (args[1] as object)) {
      const patch = args[1] as { prompt?: string; promptWarnings?: string[] }; const sh = project.story.shot(args[0] as string);
      patch.promptWarnings = lintPrompt(patch.prompt ?? '', { dialogue: sh?.brief?.dialogue ?? [] }, []).warnings.filter((w) => /missing from the prompt/.test(w));
    }
    const r = (project.story as unknown as Record<string, (...a: unknown[]) => unknown>)[op]!(...args);
    send('board'); return r;
  });
  const MS_OPS = new Set(['ensureStory', 'addStory', 'renameStory', 'removeStory', 'addShot', 'addDivider', 'removeItem', 'moveItem', 'setFolded', 'renameItem', 'patchShot', 'addInput', 'updateInput', 'moveInput', 'removeInput', 'setPick', 'addExtra', 'removeExtra', 'groupShots', 'addRef', 'updateRef', 'removeRef', 'renameGroup']);
  h('msOp', (op: string, ...args: unknown[]) => {
    if (!project || !MS_OPS.has(op)) throw new Error(`Unknown manual story operation ${op}`);
    const r = (project.manual as unknown as Record<string, (...a: unknown[]) => unknown>)[op]!(...args);
    send('board'); return r;
  });
  h('boardArrange', () => changed(() => project!.board.arrangeScenes(project!.story)));
  h('viewSave', (name: string, x: number, y: number, zoom: number) => changed(() => project!.board.saveView(name, x, y, zoom)));
  h('viewDelete', (id: string) => changed(() => project!.board.deleteView(id)));
  h('boardPlace', (c: any[]) => changed(() => B().place(c)));
  h('boardAddNote', (x: number, y: number) => changed(() => B().addItem({ kind: 'note', x, y, w: 220, h: 120, text: '' }, 'Add note')));
  h('boardAddGroup', (x: number, y: number, w = 520, h = 360) => changed(() => B().addItem({ kind: 'group', x, y, w, h, text: 'Group' }, 'Add group')));
  h('boardAddAssets', (ids: string[], x: number, y: number) => changed(() => x === 0 && y === 0 ? void B().placeNew(ids) : project!.docs.batch('Add assets', () => ids.forEach((id, i) => B().addAsset(id, x + (i % 5) * 200, y + Math.floor(i / 5) * 150)))));
  h('boardRemove', (ids: string[]) => changed(() => B().remove(ids)));
  /** Library delete: hide the assets (trash) and take them off the canvas, one undo step. Files and everything that uses them keep working. */
  h('libraryTrash', (ids: string[], on: boolean) => changed(() => project!.docs.batch(on ? 'Delete from library' : 'Restore from library', () => {
    project!.story.trashAssets(ids, on);
    if (on) { const set = new Set(ids); const items = B().items().filter((i) => i.kind === 'asset' && i.ref && set.has(i.ref)).map((i) => i.id); if (items.length) B().remove(items); }
  })));
  /** Delete forever: the file leaves the disk, and the canvas, story takes and shot inputs forget it. Not undoable. */
  h('libraryPurge', async (ids: string[]) => {
    if (!project) return { deleted: 0, kept: 0 };
    const p = project, fsp = await import('node:fs/promises'); const gone: string[] = []; let kept = 0;
    for (const id of new Set(ids)) {
      if (!p.assets.get(id)) continue;
      // a waiting or running job still needs the file
      if (p.db.get("SELECT 1 AS x FROM job_inputs i JOIN jobs j ON j.id = i.job_id WHERE i.asset_id = ? AND j.status IN ('queued','running')", id)) { kept++; continue; }
      try {
        await p.assets.purge(id); gone.push(id);
        for (const f of [path.join(p.dir, 'thumbs', `${id}.jpg`), path.join(p.dir, 'proxies', `${id}.mp4`)]) await fsp.rm(f, { force: true });
      } catch (e) { kept++; log.warn('app', `could not delete ${id.slice(0, 8)}: ${(e as Error).message}`); }
    }
    if (gone.length) {
      const set = new Set(gone);
      p.docs.batch('Delete forever', () => {
        const items = B().items().filter((i) => i.kind === 'asset' && i.ref && set.has(i.ref)).map((i) => i.id); if (items.length) B().remove(items);
        p.story.forgetTakes(gone); p.manual.forget(gone);
        for (const id of gone) p.docs.set('asset_meta', id, undefined);
      });
      for (const j of p.jobs.list()) if (p.jobs.outputs(j.id).some((o) => set.has(o.assetId))) send('job', jobView(j));
    }
    send('board'); return { deleted: gone.length, kept };
  });
  /* ---------- project history and clean-up (main/history.ts) ---------- */
  type XHold = { assetId: string; why: string };
  h('historyGet', (extra: XHold[] = []) => (project ? historyView(project, extra) : null));
  h('historyClearable', () => (project ? clearable(project) : { bytes: 0, count: 0 }));
  h('historyKeep', (ids: string[], on: boolean) => { if (!project) return; const k = loadKeep(project); for (const id of ids) on ? k.add(id) : k.delete(id); saveKeep(project, k); });
  h('historyClear', async (ids: string[], extra: XHold[] = []) => {
    if (!project) return { cleared: 0, bytes: 0, skipped: ids.length };
    const p = project;
    const r = await clearFiles(p, ids, extra, { poster: (id) => posterFor(p, id), changed: () => send('board'), warn: (m) => log.warn('app', m) });
    for (const j of p.jobs.list()) send('job', jobView(j));
    log.info('app', `clean-up: ${r.cleared} files cleared (${(r.bytes / 1e9).toFixed(2)} GB)${r.skipped ? `, ${r.skipped} kept because they are in use` : ''}`);
    return r;
  });
  h('historyCleared', () => (project ? clearedList(project, (id) => profiles.some((x) => x.manifest.id === id)) : []));
  /** Make cleared files again from their recipe (same settings and seed); results land on the canvas like any generation. */
  h('historyMakeAgain', async (ids: string[]) => {
    if (!project || !runner) return { ok: false, queued: 0, error: 'Open a project first.' };
    const list = clearedList(project, (id) => profiles.some((x) => x.manifest.id === id)); let queued = 0; const errors: string[] = [];
    for (const id of ids) {
      const c = list.find((x) => x.id === id); const j = c?.jobId ? project.jobs.get(c.jobId) : undefined;
      if (!c || !j?.profile_id || !c.canMake) { errors.push(c?.why ?? 'No recipe'); continue; }
      try { await runner.enqueue({ profileId: j.profile_id, values: keepKnown(j.profile_id, JSON.parse(j.params) as Record<string, unknown>) }); queued++; } catch (e) { errors.push((e as Error).message); }
    }
    return { ok: queued > 0 || !errors.length, queued, error: errors[0] };
  });
  h('boardConnect', (f: string, t: string, slot?: string) => changed(() => B().connect(f, t, slot)));
  h('boardDisconnect', (id: string) => changed(() => B().disconnect(id)));
  h('boardUpdate', (id: string, patch: any) => changed(() => B().update(id, patch)));
  h('boardUndo', () => changed(() => project?.docs.undo()));
  h('boardRedo', () => changed(() => project?.docs.redo()));
  h('boardImportPaths', async (paths: string[], x: number, y: number) => {
    if (!project) return [];
    const ids: string[] = [];
    for (const f of paths) {
      const info = await probe(f);
      if (!info.hasVideo && !info.hasAudio) continue;   // not media
      ids.push((await project.assets.importFile(f, { width: info.width, height: info.height, durationMs: info.durationMs, fps: info.fps, hasAudio: info.hasAudio })).id);
    }
    changed(() => project!.docs.batch('Import', () => ids.forEach((id, i) => B().addAsset(id, x + (i % 5) * 200, y + Math.floor(i / 5) * 150))));
    return ids;
  });
  /** No LoRAs is a choice of its own: an empty list is sent, so the saved default does not come back. */
  const isLoras = (profileId: string, slot: string) => !!profiles.find((x) => x.manifest.id === profileId)?.manifest.slots.some((x) => x.id === slot && x.type === 'lora_list');
  h('generate', async (profileId: string, values: Record<string, unknown>, origin?: string, shotId?: string, _opts?: { ignoreWarnings?: boolean }) => {
    if (!runner) return { ok: false, error: 'Open or create a project first.' };
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) if (v !== '' && v !== undefined && !(Array.isArray(v) && !v.length && !isLoras(profileId, k))) clean[k] = v;
    // a typed-in value that ComfyUI's list does not have would only fail later with a cryptic node error: say it now
    const opts = await optionsOf(profileId);
    for (const [slot, list] of Object.entries(opts)) { const v = clean[slot]; if (typeof v === 'string' && !list.includes(v)) return { ok: false, error: `${slot}: "${v}" is not one of: ${list.join(', ')}` }; }
    try { return { ok: true, job: jobView(await runner.enqueue({ profileId, values: clean, origin, shotId })) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** Image/video edit (resize, crop, trim, upscale): writes a NEW asset, leaves the original, puts it on the canvas next to the original. */
  h('mediaEdit', async (assetId: string, op: MediaOp, originItemId?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project; const a = p.assets.get(assetId);
    if (!a || (a.kind !== 'image' && a.kind !== 'video' && a.kind !== 'audio')) return { ok: false, error: 'Only pictures, videos and sounds can be edited.' };
    const tmp = path.join(p.dir, 'thumbs', `edit-${Date.now()}.${a.kind === 'video' ? 'mp4' : a.kind === 'audio' ? 'wav' : (a.ext === 'jpg' || a.ext === 'jpeg' ? 'jpg' : 'png')}`);
    try {
      await transformMedia(p.assets.pathFor(a), tmp, op, a.kind, { width: a.width ?? undefined, height: a.height ?? undefined });
      const out = await p.assets.importFile(tmp, {});
      await probeAsset(p, out.id);
      await import('node:fs/promises').then((fs) => fs.rm(tmp, { force: true }));
      p.jobs.recordDone('edit', [{ assetId, role: 'source' }], [{ assetId: out.id, role: 'result' }], { ...op });
      const origin = (originItemId && p.board.item(originItemId)) || p.board.items().find((i) => i.kind === 'asset' && i.ref === assetId);
      const item = origin ? p.board.placeResults(origin.id, [out.id])[0]! : p.board.addAsset(out.id, 0, 0);
      send('board');
      return { ok: true, assetId: out.id, itemId: item.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** Background removal (BiRefNet on the user's ComfyUI): a transparent PNG copy next to the original, the original stays. */
  h('bgRemove', async (assetId: string, originItemId?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project, a = p.assets.get(assetId); if (!a || a.kind !== 'image') return { ok: false, error: 'Only pictures can have their background removed.' };
    const fsp = await import('node:fs/promises'); const thumbs = path.join(p.dir, 'thumbs'); await fsp.mkdir(thumbs, { recursive: true });
    const maskF = path.join(thumbs, `bgmask-${Date.now()}.png`), tmp = path.join(thumbs, `nobg-${Date.now()}.png`);
    try {
      await fsp.writeFile(maskF, await bgMask(client, await fsp.readFile(p.assets.pathFor(a))));
      await applyAlphaMask(p.assets.pathFor(a), maskF, tmp);
      const out = await p.assets.importFile(tmp, {}); await probeAsset(p, out.id);
      const name = p.story.meta(assetId).name ?? a.original_name?.replace(/[.][^.]+$/, '') ?? 'Picture';
      if (!p.story.meta(out.id).name) { const m = p.story.meta(assetId); p.story.setMeta(out.id, { name: `${name} (no background)`, folder: m.folder, tags: m.tags } as never); }
      send('job', jobView(p.jobs.recordDone('edit', [{ assetId, role: 'source' }], [{ assetId: out.id, role: 'result' }], { op: 'removeBackground' })));
      const origin = (originItemId && p.board.item(originItemId)) || p.board.items().find((i) => i.kind === 'asset' && i.ref === assetId);
      const item = origin ? p.board.placeResults(origin.id, [out.id])[0]! : p.board.placeNew([out.id])[0]!;
      send('board'); return { ok: true, assetId: out.id, itemId: item.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
    finally { await fsp.rm(maskF, { force: true }); await fsp.rm(tmp, { force: true }); }
  });
  /** The subject mask of a picture given as PNG base64 (white = keep): the Edit workspace uses it for a layer or a selection. */
  h('bgMask', async (b64: string) => {
    try { return { ok: true, b64: Buffer.from(await bgMask(client, Buffer.from(b64, 'base64'))).toString('base64') }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** SAM3 on ComfyUI: the object under the points (pixel coordinates of the PNG); mask PNG base64, white = keep. */
  h('samMask', async (b64: string, pos: { x: number; y: number }[], neg: { x: number; y: number }[], box?: { x: number; y: number; w: number; h: number }) => {
    try { return { ok: true, b64: Buffer.from(await samMask(client, Buffer.from(b64, 'base64'), pos, neg, { box })).toString('base64') }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('samReady', async () => { const r = await samModels(client); return r.error ? { ok: false, error: r.error } : { ok: true, model: r.models[0] }; });
  h('bgReady', async () => { const r = await bgModels(client); return r.error ? { ok: false, error: r.error } : { ok: true, model: r.models[0] }; });
  /** A model's download page, in the user's browser (only Hugging Face pages: the app never downloads models itself). */
  h('openModelPage', (url: string) => { if (/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+/.test(url)) void shell.openExternal(url); });
  /** The picture or clip a chain started from (follow "made from" links back): its first frame is the look every later clip is held to. */
  const lineageRoot = (assetId: string): string => {
    const jobs = project!.jobs.list().map(jobView);
    let cur = assetId;
    for (let i = 0; i < 300; i++) {
      const j = jobs.find((x) => x.status === 'done' && x.outputs.some((o) => o.assetId === cur));
      const next = j?.inputs.find((x) => x.role === 'guide_start' || x.role === 'first_frame' || x.role === 'clip' || x.role === 'source')?.assetId;
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  };
  const SEAM_FADE_S = 2;
  /** Put a fixed copy on the canvas next to its original (canvas use of the continuity check); the timeline check keeps the canvas clean. */
  /** A fixed copy is called like the clip it was made from. */
  const nameCopy = (p: Project, outId: string, srcId: string) => {
    const a = p.assets.get(srcId); if (!a || outId === srcId) return;
    const shot = p.story.tree().flatMap((t) => t.shots).find((x) => x.takes.some((k) => k.assetId === srcId));
    const name = p.story.meta(srcId).name ?? a.original_name?.replace(/[.][^.]+$/, '') ?? (shot ? `${shot.name} (take)` : 'Clip');
    p.db.run('UPDATE assets SET original_name = ? WHERE id = ?', `${name}.mp4`, outId);
  };
  const placeCopy = (srcId: string, outId: string) => {
    const origin = project!.board.items().find((i) => i.kind === 'asset' && i.ref === srcId);
    if (origin) project!.board.placeResults(origin.id, [outId]); else project!.board.addAsset(outId, 0, 0);
  };
  h('seamMatch', async (clip: { assetId: string; start?: number; end?: number }, prevCut: { assetId: string; start?: number; end?: number }, opts?: { fadeSec?: number; place?: boolean }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project; const fsp = await import('node:fs/promises');
    const assetId = clip.assetId, a = p.assets.get(assetId), prev = p.assets.get(prevCut.assetId);
    if (!a || a.kind !== 'video' || !prev || prev.kind !== 'video') return { ok: false, error: 'Both must be video clips.' };
    try {
      const thumbs = path.join(p.dir, 'thumbs'); const tmp = path.join(thumbs, `seam-${Date.now()}.mp4`);
      await fsp.mkdir(thumbs, { recursive: true });
      // where the film leaves the clip before: the middle of its last frames, so one odd frame does not set the level
      const ps = await clipSeries(p.assets.pathFor(prev)), end = Math.min(ps.length, prevCut.end ? Math.round(prevCut.end * (prev.fps ?? 24)) : ps.length), tail = ps.slice(Math.max(0, end - 5), end);
      const mid = (k: 'y' | 'u' | 'v') => tail.map((x) => x[k]).sort((x, y) => x - y)[tail.length >> 1]!;
      await smoothJoins(p.assets.pathFor(a), tmp, { start: { frame: clip.start ? Math.round(clip.start * (a.fps ?? 24)) : 0, target: { y: mid('y'), u: mid('u'), v: mid('v') } }, fadeSec: opts?.fadeSec ?? SEAM_FADE_S });
      const out = await p.assets.importFile(tmp, {}); await probeAsset(p, out.id); await fsp.rm(tmp, { force: true }); nameCopy(p, out.id, assetId);
      p.jobs.recordDone('edit', [{ assetId, role: 'source' }], [{ assetId: out.id, role: 'result' }], { op: 'seamMatchManual', prev: prevCut.assetId });
      if (opts?.place !== false) placeCopy(assetId, out.id);
      send('board');
      return { ok: true, assetId: out.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** Smooth short flashes inside a clip (frame ranges from the continuity check) onto the clip's own steady level. A copy; the original stays. */
  h('smoothFlashes', async (assetId: string, flashes: { from: number; to: number }[], opts?: { place?: boolean }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project; const fsp = await import('node:fs/promises');
    const a = p.assets.get(assetId); if (!a || a.kind !== 'video') return { ok: false, error: 'Not a video clip.' };
    try {
      const thumbs = path.join(p.dir, 'thumbs'); const tmp = path.join(thumbs, `flash-${Date.now()}.mp4`);
      await fsp.mkdir(thumbs, { recursive: true });
      await smoothJoins(p.assets.pathFor(a), tmp, { flashes, fadeSec: SEAM_FADE_S });
      const out = await p.assets.importFile(tmp, {}); await probeAsset(p, out.id); await fsp.rm(tmp, { force: true }); nameCopy(p, out.id, assetId);
      p.jobs.recordDone('edit', [{ assetId, role: 'source' }], [{ assetId: out.id, role: 'result' }], { op: 'smoothFlash', flashes });
      if (opts?.place !== false) placeCopy(assetId, out.id);
      send('board');
      return { ok: true, assetId: out.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** The generated clip a timeline copy of an earlier version was made from (held frames cut off, join smoothed): follows those edits back. */
  const JOIN_OPS = new Set(['seamMatch', 'joinTrim', 'joinSmooth', 'joinTrim2']);
  const rawOfJoin = (assetId: string): string => {
    const jobs = project!.jobs.list().map(jobView);
    let cur = assetId;
    for (let i = 0; i < 10; i++) {
      const j = jobs.find((x) => x.kind === 'edit' && x.status === 'done' && x.outputs.some((o) => o.assetId === cur));
      const op = j ? (JSON.parse(j.params) as { op?: string }).op : undefined;
      if (!j || !op || !JOIN_OPS.has(op)) break;
      cur = j.inputs[0]!.assetId;
    }
    return cur;
  };
  /*
   * Continuing parts of a long shot: a part waits for a take of the part before it, then starts from that take's last
   * frames (held frames, like Continue with held frames). Run all registers them; they run by themselves as takes arrive.
   * Kept in the project, so a restart in the middle of a run does not lose them.
   */
  type Chain = { profileId: string; values: Record<string, unknown>; shotId: string; count: number };
  const loadChains = (): Record<string, Chain[]> => { try { return JSON.parse(project?.loadBlob('chains') ?? '{}') as Record<string, Chain[]>; } catch { return {}; } };
  const saveChains = (c: Record<string, Chain[]>) => project?.saveBlob('chains', JSON.stringify(c));
  const startChain = async (prevAsset: string, c: Chain): Promise<string | null> => {
    const pr = profiles.find((x) => x.manifest.id === c.profileId); if (!pr || !runner || !project) return 'the video model is gone';
    const gs = pr.manifest.slots.find((s) => s.role === 'guide_start'); if (!gs) return `${pr.manifest.title} cannot continue a clip from its frames`;
    const fr = pr.manifest.slots.find((s) => s.id === gs.id + '_frames') as { id: string; default?: number } | undefined;
    const g = await guideOf(prevAsset, 'tail', fr?.default ?? 22);
    if (!g.ok) return g.error;
    const values: Record<string, unknown> = { ...c.values, [gs.id]: g.assetId, ...(fr ? { [fr.id]: g.frames } : {}) };
    // like Continue on the canvas: the part keeps reference pictures; when it has none of its own, the pictures the part before was made from go along
    const refSlot = pr.manifest.slots.find((s) => s.type === 'image_list' && s.role === 'reference') as { id: string; max?: number } | undefined;
    if (refSlot && !((values[refSlot.id] as string[] | undefined) ?? []).length) {
      const made = project.jobs.list().map(jobView).find((j) => j.status === 'done' && j.outputs.some((o) => o.assetId === prevAsset));
      const pics = (made?.inputs ?? []).filter((i) => project!.assets.get(i.assetId)?.kind === 'image').map((i) => i.assetId);
      if (pics.length) values[refSlot.id] = [...new Set(pics)].slice(0, refSlot.max ?? 9);
    }
    // the held frames are part of the generated length: add them, so the new part is as long as planned (they are trimmed on the timeline)
    const dur = pr.manifest.slots.find((s) => s.type === 'number' && s.role === 'duration') as { id: string; max?: number } | undefined;
    const fps = (pr.manifest as { frameGrid?: { fps?: number } }).frameGrid?.fps ?? 24;
    if (dur && Number(values[dur.id]) > 0) values[dur.id] = Math.min(dur.max ?? Infinity, Math.round((Number(values[dur.id]) + g.frames / fps) * 100) / 100);
    const seed = pr.manifest.slots.find((s) => s.role === 'seed');
    for (let k = 0; k < Math.max(1, c.count); k++) {
      const v = { ...values }; if (k > 0 && seed) v[seed.id] = Math.floor(Math.random() * 2 ** 31);
      try { await runner.enqueue({ profileId: c.profileId, values: v, shotId: c.shotId }); } catch (e) { return (e as Error).message; }
    }
    return null;
  };
  const shotName = (id: string) => project?.story.shot(id)?.name ?? 'a shot';
  onShotTake = (shotId, assetId) => {
    const all = loadChains(); const waiting = all[shotId]; if (!waiting?.length) return;
    delete all[shotId]; saveChains(all);   // the first take of the part before releases them; later takes do not start them again
    for (const c of waiting) void startChain(assetId, c).then((err) => {
      if (err) log.warn('story', `${shotName(c.shotId)} could not continue from ${shotName(shotId)}: ${err}`);
      else log.info('story', `${shotName(c.shotId)} queued, continuing from ${shotName(shotId)}`);
    });
  };
  onShotJobEnded = (shotId) => {
    const all = loadChains(); if (!all[shotId]?.length || !project) return;
    const stillComing = project.jobs.list().some((j) => j.shot_id === shotId && (j.status === 'queued' || j.status === 'running'));
    if (stillComing) return;
    // nothing more will come for the part before: the parts after it are dropped (and so are the ones waiting on them)
    const dropped: string[] = []; const drop = (id: string) => { for (const c of all[id] ?? []) { dropped.push(shotName(c.shotId)); drop(c.shotId); } delete all[id]; };
    drop(shotId); saveChains(all);
    log.warn('story', `${shotName(shotId)} did not finish, so ${dropped.join(', ')} ${dropped.length === 1 ? 'was' : 'were'} not run: run ${dropped.length === 1 ? 'it' : 'them'} again once it has a take.`);
  };
  /*
   * Results that go somewhere when they are done: a shot's storyboard frame (its first frame), or a bible element's
   * reference picture (the first picture of a batch wins). A frame can wait for the frame of the shot before it in the
   * scene, which then goes along as the last reference picture, so people, clothing and light match across the cut.
   * Kept in the project, so they survive a restart.
   */
  type Assign = { kind: 'frame'; shotId: string } | { kind: 'bibleRef'; cat: 'characters' | 'places' | 'props'; id: string; batch: string; /** a story's Script panel (missing = Auto's bible) */ script?: string };
  type FrameWait = { shotId: string; profileId: string; values: Record<string, unknown>; refSlot: string; max: number };
  const loadJson = <T,>(k: string, d: T): T => { try { return JSON.parse(project?.loadBlob(k) ?? '') as T; } catch { return d; } };
  const saveJson = (k: string, v: unknown) => project?.saveBlob(k, JSON.stringify(v));
  const enqueueAssigned = async (profileId: string, values: Record<string, unknown>, a: Assign): Promise<string | null> => {
    if (!runner) return 'Open or create a project first.';
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) if (v !== '' && v !== undefined && !(Array.isArray(v) && !v.length && !isLoras(profileId, k))) clean[k] = v;
    try { const j = await runner.enqueue({ profileId, values: clean }); const all = loadJson<Record<string, Assign>>('assign', {}); all[j.id] = a; saveJson('assign', all); return null; }
    catch (e) { return (e as Error).message; }
  };
  /** Shots whose frame is being made right now, or is waiting for the frame before it (so a third frame can wait on a second that is itself still waiting). */
  const framesComing = () => new Set([
    ...Object.values(loadJson<Record<string, Assign>>('assign', {})).filter((a): a is Extract<Assign, { kind: 'frame' }> => a.kind === 'frame').map((a) => a.shotId),
    ...Object.values(loadJson<Record<string, FrameWait[]>>('frameWaits', {})).flat().map((w) => w.shotId),
  ]);
  onAssignedJob = (jobId, assetId) => {
    const all = loadJson<Record<string, Assign>>('assign', {}); const a = all[jobId]; if (!a || !project) return;
    delete all[jobId];
    if (a.kind === 'bibleRef' && a.script) {
      if (assetId) { for (const [k, v] of Object.entries(all)) if (v.kind === 'bibleRef' && v.batch === a.batch) delete all[k]; scripts.picture(a.script, a.cat, a.id, assetId); }
      saveJson('assign', all); return;
    }
    if (a.kind === 'bibleRef') {
      if (assetId && D().state.bible) {
        for (const [k, v] of Object.entries(all)) if (v.kind === 'bibleRef' && v.batch === a.batch) delete all[k];   // the other pictures of the batch stay on the canvas
        const b = D().state.bible!;
        const bible = { ...b, [a.cat]: (b[a.cat] ?? []).map((e) => (e.id === a.id ? { ...e, refAsset: assetId } : e)) };
        const st = D().update({ bible }); project.story.setBible(st.bible!); send('director', st);
      }
      saveJson('assign', all); return;
    }
    saveJson('assign', all);
    const waits = loadJson<Record<string, FrameWait[]>>('frameWaits', {}); const next = waits[a.shotId] ?? [];
    if (assetId) {
      const sh = project.story.shot(a.shotId);
      if (sh) project.story.updateShot(a.shotId, { frames: { ...(sh.frames ?? {}), first: assetId } }, 'Storyboard frame');
      send('board');
      // each waiting frame leaves the wait list only once it is queued, so it always counts as coming (a frame after it can wait on it)
      for (const w of next) {
        const refs = [...((w.values[w.refSlot] as string[] | undefined) ?? []), assetId].slice(-w.max);
        void enqueueAssigned(w.profileId, { ...w.values, [w.refSlot]: refs }, { kind: 'frame', shotId: w.shotId }).then((err) => {
          const now = loadJson<Record<string, FrameWait[]>>('frameWaits', {});
          now[a.shotId] = (now[a.shotId] ?? []).filter((x) => x.shotId !== w.shotId); if (!now[a.shotId]!.length) delete now[a.shotId];
          if (err) {   // the frames waiting on this one would wait forever: drop them too
            const gone: string[] = []; const drop = (id: string) => { for (const x of now[id] ?? []) { gone.push(shotName(x.shotId)); drop(x.shotId); } delete now[id]; };
            drop(w.shotId);
            log.warn('story', `${shotName(w.shotId)}: the storyboard frame could not be queued: ${err}${gone.length ? ` (so ${gone.join(', ')} not either)` : ''}`);
          }
          saveJson('frameWaits', now); send('board');
        });
      }
    } else if (next.length) {
      delete waits[a.shotId];
      // the frame before failed: the frames waiting for it would name a picture that is not there, so they are not made
      const names: string[] = []; const drop = (id: string, list: FrameWait[]) => { for (const w of list) { names.push(shotName(w.shotId)); const more = waits[w.shotId] ?? []; delete waits[w.shotId]; drop(w.shotId, more); } };
      drop(a.shotId, next); saveJson('frameWaits', waits);
      log.warn('story', `The storyboard frame of ${shotName(a.shotId)} was not made, so ${names.join(', ')} ${names.length === 1 ? 'was' : 'were'} not made either: make ${names.length === 1 ? 'it' : 'them'} again.`);
    }
  };
  /**
   * Make a storyboard frame for a shot. `after` names the shot before it in the scene: its frame is appended to the
   * reference pictures (the prompt already counts it as the last one); if that frame is still being made, this one waits.
   */
  h('frameMake', async (shotId: string, profileId: string, values: Record<string, unknown>, after?: { shotId: string; refSlot: string; max: number }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    if (after) {
      if (framesComing().has(after.shotId)) {
        const waits = loadJson<Record<string, FrameWait[]>>('frameWaits', {});
        waits[after.shotId] = [...(waits[after.shotId] ?? []).filter((w) => w.shotId !== shotId), { shotId, profileId, values, refSlot: after.refSlot, max: after.max }]; saveJson('frameWaits', waits);
        return { ok: true, waiting: true };
      }
      const prev = project.story.shot(after.shotId)?.frames?.first;
      if (!prev) return { ok: false, error: `${shotName(after.shotId)} has no storyboard frame yet` };
      values = { ...values, [after.refSlot]: [...((values[after.refSlot] as string[] | undefined) ?? []), prev].slice(-after.max) };
    }
    const err = await enqueueAssigned(profileId, values, { kind: 'frame', shotId });
    return err ? { ok: false, error: err } : { ok: true, waiting: false };
  });
  h('framesComing', () => [...framesComing()]);
  /* the Script panel of the Story: each story has its own plan */
  const scripts = new ScriptPlans({ project: () => project, hub, targets, emit: (e) => send('script', e), changed: () => send('board') });
  h('scriptView', (id: string) => scripts.view(id));
  h('scriptPlan', (id: string, o: ScriptPlanOpts) => scripts.plan(id, o));
  h('scriptUpdate', (id: string, patch: any) => scripts.update(id, patch));
  h('scriptCancel', (id: string) => scripts.cancel(id));
  h('scriptClear', (id: string) => scripts.clear(id));
  h('scriptAdd', (id: string, keys: string[]) => scripts.add(id, keys));
  h('scriptPicture', (id: string, cat: ElCat, elId: string, asset?: string) => scripts.picture(id, cat, elId, asset));
  h('scriptMake', async (id: string, profileId: string, values: Record<string, unknown>, cat: ElCat, elId: string, batch: string) => { const err = await enqueueAssigned(profileId, values, { kind: 'bibleRef', cat, id: elId, batch, script: id }); return err ? { ok: false, error: err } : { ok: true }; });
  /** Make a reference picture for a bible element; the first picture of the batch to finish becomes its reference. */
  h('bibleRefMake', async (profileId: string, values: Record<string, unknown>, cat: 'characters' | 'places' | 'props', id: string, batch: string) => {
    const err = await enqueueAssigned(profileId, values, { kind: 'bibleRef', cat, id, batch });
    return err ? { ok: false, error: err } : { ok: true };
  });
  /** Generate a part that continues the shot before it. Starts now from that shot's pick (or first usable take) when `useExisting` and there is one; otherwise waits for its next take. */
  h('generateAfter', async (prevShotId: string, profileId: string, values: Record<string, unknown>, shotId: string, count = 1, useExisting = false) => {
    if (!runner || !project) return { ok: false, error: 'Open or create a project first.' };
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) if (v !== '' && v !== undefined && !(Array.isArray(v) && !v.length && !isLoras(profileId, k))) clean[k] = v;
    const c: Chain = { profileId, values: clean, shotId, count };
    const prev = project.story.shot(prevShotId);
    const have = useExisting ? prev?.pick ?? prev?.takes.find((t) => t.status !== 'rejected' && project!.assets.get(t.assetId)?.kind === 'video')?.assetId : undefined;
    if (have) { const err = await startChain(have, c); return err ? { ok: false, error: err } : { ok: true, waiting: false }; }
    const all = loadChains(); all[prevShotId] = [...(all[prevShotId] ?? []).filter((x) => x.shotId !== shotId), c]; saveChains(all);
    return { ok: true, waiting: true };
  });
  /** Held frames of a clip as a new asset: its last (tail) or first (head) frames, or the ones that end / begin at `at` (a frame of the clip: where the timeline cuts it). */
  const guideOf = async (clipId: string, side: 'tail' | 'head', want: number, at?: number): Promise<{ ok: true; assetId: string; frames: number; matched: boolean; from: number } | { ok: false; error: string }> => {
    const p = project!; const fsp = await import('node:fs/promises');
    const clip = p.assets.get(clipId);
    if (!clip || clip.kind !== 'video') return { ok: false, error: 'Not a video clip' };
    try {
      const fps = clip.fps ?? 24; const src = p.assets.pathFor(clip); const total = (await clipSeries(src)).length;
      const frames = validGuideFrames(want);
      const from = side === 'tail' ? Math.min(total, at ?? total) - frames : Math.max(0, at ?? 0);
      if (from < 0 || from + frames > total) return { ok: false, error: at === undefined ? `The clip has only ${total} frames; ${frames} are needed.` : `${frames} frames are needed at this end of the clip; the cut leaves fewer.` };
      const cut = path.join(p.dir, 'thumbs', `guide-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.mp4`);
      await cutFrames(src, cut, from, frames, fps);
      const made = await p.assets.importFile(cut, {}); await probeAsset(p, made.id); await fsp.rm(cut, { force: true });
      p.jobs.recordDone('guide', [{ assetId: clipId, role: 'clip' }], [{ assetId: made.id, role: 'result' }], { side, frames, from });
      send('board');
      return { ok: true, assetId: made.id, frames, matched: false, from };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  };
  h('guideClip', async (clipId: string, opts: { side: 'tail' | 'head'; frames: number; matchColor?: boolean; at?: number }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const g = await guideOf(clipId, opts.side, opts.frames, opts.at); if (!g.ok) return g;
    const rootId = lineageRoot(clipId); const rootA = project.assets.get(rootId);
    return { ...g, keystone: rootA?.kind === 'image' ? rootId : undefined };
  });
  /** For each clip: the generated clip it was trimmed from, when it is a timeline copy an earlier version of the app made (held frames cut off, join smoothed). */
  h('fullClips', (assetIds: string[]) => Object.fromEntries((project ? assetIds : []).map((id) => [id, rawOfJoin(id)])));
  /** Fixes the continuity check makes: each is a copy whose job says what it was made from, so Undo works whenever the popup is opened again. */
  const FIX_OPS = new Set(['seamMatchManual', 'smoothFlash', 'colorMatch', 'lookMatch']);
  /** The finished fixes, read once for all rows of a check. */
  let fixMemo: { j: JobView; op: string }[] | null = null;
  const fixJobs = () => fixMemo ?? project!.jobs.list().filter((j) => j.kind === 'edit' && j.status === 'done').map((j) => ({ j: jobView(j), op: (JSON.parse(j.params) as { op?: string }).op ?? '' })).filter((x) => FIX_OPS.has(x.op) && x.j.inputs[0] && x.j.outputs[0]);
  const fixHistory = (assetId: string): string[] => {
    const jobs = fixJobs(), out: string[] = [];
    for (let cur = assetId, i = 0; i < 20; i++) {
      const j = jobs.find((x) => x.j.outputs.some((o) => o.assetId === cur))?.j;
      if (!j || !project!.assets.get(j.inputs[0]!.assetId)) break;
      cur = j.inputs[0]!.assetId; out.unshift(cur);
    }
    return out;
  };
  /** A clip as the film shows it. */
  type Cut = { assetId: string; start?: number; end?: number };
  const framesOf = (c: Cut) => { const a = project!.assets.get(c.assetId)!; const fps = a.fps ?? 24; return { file: project!.assets.pathFor(a), fps, from: c.start ? Math.round(c.start * fps) : 0, to: c.end ? Math.round(c.end * fps) : undefined }; };
  /* Measurements are kept in the project (a clip's file never changes), so opening the popup shows them at once and only new clips are measured. */
  type Kept = { at: number; m: ClipMeasure };
  let kept: { p: Project; map: Map<string, Kept> } | null = null;
  const keptMap = () => {
    const p = project!; if (kept?.p === p) return kept.map;
    let o: Record<string, Kept> = {}; try { const d = JSON.parse(p.loadBlob('drift_measures') ?? '{}') as { v?: number; items?: Record<string, Kept> }; if (d.v === 3) o = d.items ?? {}; } catch { /* measured again */ }
    kept = { p, map: new Map(Object.entries(o)) }; return kept.map;
  };
  const cutKey = (c: Cut) => { const f = framesOf(c); return `${c.assetId}|${f.from}|${f.to ?? ''}`; };
  const keep = (k: string, m: ClipMeasure) => { const map = keptMap(); map.set(k, { at: Date.now(), m }); const list = [...map].sort((x, y) => x[1].at - y[1].at).slice(-600); project!.saveBlob('drift_measures', JSON.stringify({ v: 3, items: Object.fromEntries(list) })); };
  /** Every version of a clip the continuity fixes made: the original, what was made from it, and what was made from those. */
  const versionsOf = (assetId: string) => {
    const jobs = fixJobs();
    const root = fixHistory(assetId)[0] ?? assetId, out: { assetId: string; op: string; parent?: string; at: string }[] = [{ assetId: root, op: '', at: '' }], seen = new Set([root]);
    for (let k = 0; k < out.length && out.length < 40; k++) for (const x of jobs) if (x.j.inputs[0]!.assetId === out[k]!.assetId && !seen.has(x.j.outputs[0]!.assetId) && project!.assets.get(x.j.outputs[0]!.assetId)) { seen.add(x.j.outputs[0]!.assetId); out.push({ assetId: x.j.outputs[0]!.assetId, op: x.op, parent: out[k]!.assetId, at: x.j.created_at }); }
    return [out[0]!, ...out.slice(1).sort((a, b) => (a.at < b.at ? -1 : 1))];
  };
  const lastFix = (assetId: string) => { const j = fixJobs().find((x) => x.j.outputs.some((o) => o.assetId === assetId))?.j; return j ? JSON.parse(j.params) as Record<string, unknown> & { op: string } : undefined; };
  /** Rows of the continuity popup. `measure`: which clips to measure now (none = only what is known), `again`: also the ones already known. */
  h('driftCheck', async (list: Cut[], o: { measure?: number[]; again?: boolean; ref?: DriftRef } = {}) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project;
    try {
      const cuts = list.filter((c) => p.assets.get(c.assetId)?.kind === 'video');
      if (cuts.length !== list.length || !cuts.length) return { ok: false, error: cuts.length ? 'A clip is not in the project any more.' : 'Select one or more video clips.' };
      for (const i of o.measure ?? []) { const c = cuts[i]; if (!c) continue; const k = cutKey(c); if (o.again || !keptMap().has(k)) keep(k, await measureClip(framesOf(c), path.join(p.dir, 'thumbs'))); }
      fixMemo = fixJobs();
      const of = (c: Cut) => keptMap().get(cutKey(c))?.m ?? null;
      const ends = cuts.map(of), to = o.ref ?? 'prev', rep = chainReport(ends, to);
      const rows = cuts.map((c, i) => {
        const history = fixHistory(c.assetId), r = rep[i];
        // how it was before any fix, against the same neighbours
        const orig = history.length ? of({ ...c, assetId: history[0]! }) : null;
        const was = orig ? chainReport(ends.map((e, k) => (k === i ? orig : e)), to)[i] : null;
        const nums = (x: ClipDrift | null | undefined) => (x ? { brightnessPct: x.brightnessPct, saturationPct: x.saturationPct, contrastPct: x.contrastPct, cast: x.cast, startShiftPct: x.startShiftPct, audioJumpDb: x.audioJumpDb, seamBrightness: x.seamBrightness, seamColor: x.seamColor, seamSharpness: x.seamSharpness } : undefined);
        const fr = framesOf(c);
        return { from: fr.from, fps: fr.fps, curve: ends[i]?.curve, versions: versionsOf(c.assetId), index: i + 1, assetId: c.assetId, measured: !!ends[i], ref: r?.ref, history, fix: history.length ? lastFix(c.assetId) : undefined, problems: r?.problems ?? [], flags: r?.flags ?? [], flashes: r?.flashes, now: nums(r), was: nums(was) };
      });
      return { ok: true, rows };
    } catch (e) { return { ok: false, error: (e as Error).message }; } finally { fixMemo = null; }
  });
  /* Light and colour of one clip: matched to another (the frames that meet at the join, or the whole of both) and / or set by hand. */
  type LookReq = { clip: Cut; ref?: Cut; side: 'prev' | 'next' | 'other'; measure: 'join' | 'whole'; light: number; color: number; manual?: Partial<LookManual>; whole: boolean; fadeSec: number; /** the frame shown: 0..1 of the clip (default: where the two meet) */ at?: number; /** match to about a second around this frame of the target */ refAt?: number };
  const lookCache = new Map<string, Promise<Look>>(), totals = new Map<string, Promise<number>>();
  const lookAt = (file: string, from: number, count: number) => { const k = `${file}|${from}|${count}`; let v = lookCache.get(k); if (!v) { v = clipLook(file, from, count); v.catch(() => lookCache.delete(k)); lookCache.set(k, v); if (lookCache.size > 200) lookCache.delete(lookCache.keys().next().value!); } return v; };
  const totalOf = (file: string) => { let v = totals.get(file); if (!v) { v = clipSeries(file).then((s) => s.length); v.catch(() => totals.delete(file)); totals.set(file, v); } return v; };
  const lookPlan = async (r: LookReq) => {
    const c = framesOf(r.clip), q = r.ref ? framesOf(r.ref) : c, N = 24;
    const cTotal = await totalOf(c.file), qTotal = await totalOf(q.file);
    const cTo = Math.min(cTotal, c.to ?? cTotal), qTo = Math.min(qTotal, q.to ?? qTotal);
    const join = r.measure === 'join' && r.side !== 'other' && !!r.ref;
    const n = Math.max(1, Math.min(N, cTo - c.from)), m = Math.max(1, Math.min(N, qTo - q.from));
    const mine = !join ? { from: c.from, count: Math.max(1, cTo - c.from) } : r.side === 'prev' ? { from: c.from, count: n } : { from: cTo - n, count: n };
    const other = r.refAt !== undefined ? { from: Math.max(q.from, Math.min(qTo - 1, q.from + r.refAt) - 12), count: Math.max(1, Math.min(24, qTo - q.from)) } : !join ? { from: q.from, count: Math.max(1, qTo - q.from) } : r.side === 'prev' ? { from: qTo - m, count: m } : { from: q.from, count: m };
    const a = await lookAt(c.file, mine.from, mine.count), b = r.ref ? await lookAt(q.file, other.from, other.count) : a;
    const map = lookMap(a, b, { light: r.light, color: r.color }, r.manual);
    const fade = r.whole || r.side === 'other' ? undefined : r.side === 'prev' ? { atSec: c.from / c.fps, overSec: r.fadeSec, side: 'start' as const } : { atSec: cTo / c.fps, overSec: r.fadeSec, side: 'end' as const };
    const meet = r.side === 'next' ? cTo - 1 : r.side === 'prev' ? c.from : c.from + Math.floor((cTo - c.from) / 2);
    return { file: c.file, filter: lookFilter(map, fade), frame: r.at === undefined ? meet : Math.min(cTo - 1, c.from + Math.round(r.at * (cTo - 1 - c.from))), refFile: q.file, refFrame: r.side === 'next' ? q.from : r.side === 'prev' ? qTo - 1 : q.from + Math.floor((qTo - q.from) / 2) };
  };
  h('lookPreview', async (r: LookReq) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try {
      const x = await lookPlan(r); const url = (b: Buffer) => 'data:image/jpeg;base64,' + b.toString('base64');
      const [before, after] = await Promise.all([previewFrame(x.file, x.frame, undefined, 900), previewFrame(x.file, x.frame, x.filter, 900)]);
      return { ok: true, before: url(before), after: url(after) };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** One frame of a clip (counted from where the film starts it). */
  h('clipFrame', async (c: Cut, frame: number) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try { const f = framesOf(c); return { ok: true, pic: 'data:image/jpeg;base64,' + (await previewFrame(f.file, f.from + Math.max(0, frame), undefined, 900)).toString('base64') }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** What smoothing a join or flashes does to one frame, worked out without making a file. */
  const seriesCache = new Map<string, Promise<FrameLevel[]>>();
  const seriesOf = (file: string) => { let v = seriesCache.get(file); if (!v) { v = clipSeries(file); v.catch(() => seriesCache.delete(file)); seriesCache.set(file, v); if (seriesCache.size > 60) seriesCache.delete(seriesCache.keys().next().value!); } return v; };
  h('fixPreview', async (c: Cut, fix: { prev?: Cut; flashes?: { from: number; to: number }[] }, frame: number) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try {
      const f = framesOf(c), s = await seriesOf(f.file); let start: { frame: number; target: FrameLevel } | undefined;
      if (fix.prev) { const q = framesOf(fix.prev), ps = await seriesOf(q.file), end = Math.min(ps.length, q.to ?? ps.length), tail = ps.slice(Math.max(0, end - 5), end); const mid = (k: 'y' | 'u' | 'v') => tail.map((x) => x[k]).sort((a, b) => a - b)[tail.length >> 1]!; start = { frame: f.from, target: { y: mid('y'), u: mid('u'), v: mid('v') } }; }
      const off = joinOffsets(s, { start, flashes: fix.flashes, fadeSec: SEAM_FADE_S, fps: f.fps }), k = Math.min(s.length - 1, f.from + Math.max(0, frame));
      const add = (n: number) => `clip(val+(${n}),0,255)`, filter = `format=yuv420p,lutyuv=y='${add(off.y[k]!)}':u='${add(off.u[k]!)}':v='${add(off.v[k]!)}'`;
      const url = (b: Buffer) => 'data:image/jpeg;base64,' + b.toString('base64'); const [before, after] = await Promise.all([previewFrame(f.file, k, undefined, 900), previewFrame(f.file, k, filter, 900)]);
      return { ok: true, before: url(before), after: url(after) };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('lookMatch', async (r: LookReq, opts?: { place?: boolean }) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project; const fsp = await import('node:fs/promises');
    try {
      const x = await lookPlan(r); const thumbs = path.join(p.dir, 'thumbs'); await fsp.mkdir(thumbs, { recursive: true });
      const tmp = path.join(thumbs, `look-${Date.now()}.mp4`);
      await lookApply(x.file, tmp, x.filter);
      const out = await p.assets.importFile(tmp, {}); await probeAsset(p, out.id); await fsp.rm(tmp, { force: true }); nameCopy(p, out.id, r.clip.assetId);
      p.jobs.recordDone('edit', [{ assetId: r.clip.assetId, role: 'source' }], [{ assetId: out.id, role: 'result' }], { op: 'lookMatch', ref: r.ref?.assetId, side: r.side, measure: r.measure, light: r.light, color: r.color, refAt: r.refAt, manual: r.manual, whole: r.whole, fadeSec: r.fadeSec });
      if (opts?.place !== false) placeCopy(r.clip.assetId, out.id);
      send('board');
      return { ok: true, assetId: out.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('frameExtract', async (clipId: string, which: 'first' | 'last' | { frame: number }, origin?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project;
    const clip = p.assets.get(clipId);
    if (!clip || clip.kind !== 'video') return { ok: false, error: 'Not a video clip' };
    const tmp = path.join(p.dir, 'thumbs', `frame-${Date.now()}.png`);
    try {
      const src = p.assets.pathFor(clip);
      if (which === 'last') await lastFrame(src, tmp);
      else await frameAt(src, tmp, which === 'first' ? 0 : which.frame, clip.fps ?? 24);
      const info = await probe(tmp);
      const frame = await p.assets.importFile(tmp, { width: info.width, height: info.height });
      const label = which === 'last' ? 'last' : which === 'first' ? 'first' : `f${which.frame}`;
      p.jobs.recordDone('extract', [{ assetId: clipId, role: 'clip' }], [{ assetId: frame.id, role: 'frame' }], { which: label });
      let itemId = p.board.items().find((i) => i.kind === 'asset' && i.ref === frame.id)?.id;
      if (!itemId) {
        const src2 = (origin && p.board.item(origin)) || p.board.items().find((i) => i.kind === 'asset' && i.ref === clipId);
        itemId = src2 ? p.board.placeResults(src2.id, [frame.id])[0]!.id : p.board.addAsset(frame.id, 0, 0).id;
      }
      send('board');
      return { ok: true, assetId: frame.id, itemId };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
    finally { await import('node:fs/promises').then((fs) => fs.rm(tmp, { force: true })); }
  });
  /** A cut of a clip as it plays on the timeline (trim, speed) becomes its own file on the canvas: picture + sound, picture only or sound only. */
  h('clipToCanvas', async (assetId: string, cut: { start: number; end: number; speed?: number; mode: 'both' | 'video' | 'audio' }, origin?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    const p = project; const fsp = await import('node:fs/promises');
    const a = p.assets.get(assetId);
    if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return { ok: false, error: 'Not a video or sound clip' };
    const mode = a.kind === 'audio' ? 'audio' : cut.mode;
    if (mode === 'audio' && a.kind === 'video' && !a.has_audio) return { ok: false, error: 'This clip has no sound.' };
    const { cutMedia } = await import('@driftboard/media');
    const tmp = path.join(p.dir, 'thumbs', `cut-${Date.now()}.${mode === 'audio' ? 'wav' : 'mp4'}`);
    try {
      await cutMedia(p.assets.pathFor(a), tmp, { ...cut, mode, hasAudio: !!a.has_audio });
      const info = await probe(tmp);
      const made = await p.assets.importFile(tmp, { width: info.width, height: info.height, durationMs: info.durationMs, fps: info.fps, hasAudio: info.hasAudio });
      await probeAsset(p, made.id);
      p.jobs.recordDone('edit', [{ assetId, role: 'source' }], [{ assetId: made.id, role: 'result' }], { op: 'cut', mode, start: cut.start, end: cut.end, speed: cut.speed ?? 1 });
      const src2 = (origin && p.board.item(origin)) || p.board.items().find((i) => i.kind === 'asset' && i.ref === assetId);
      const itemId = src2 ? p.board.placeResults(src2.id, [made.id])[0]!.id : p.board.addAsset(made.id, 0, 0).id;
      send('board');
      return { ok: true, assetId: made.id, itemId };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
    finally { await fsp.rm(tmp, { force: true }); }
  });
  h('assets', async () => {
    if (!project) return [];
    // older imports may lack size/duration: fill them in once
    for (const a of project.db.all<{ id: string }>("SELECT id FROM assets WHERE width IS NULL AND kind IN ('image','video') AND meta NOT LIKE '%\"purged\":true%'")) await probeAsset(project, a.id);
    return project.db.all<{ meta: string }>('SELECT * FROM assets ORDER BY created_at DESC').filter((a) => !isPurged(a));
  });
  h('importAssets', async () => {
    if (!project) return [];
    const r = await dialog.showOpenDialog(win!, { title: 'Import images', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images and video', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm', 'mov'] }] });
    if (r.canceled) return [];
    const out = [];
    for (const f of r.filePaths) { const i = await probe(f); out.push(await project.assets.importFile(f, { width: i.width, height: i.height, durationMs: i.durationMs, fps: i.fps, hasAudio: i.hasAudio })); }
    return out;
  });
  /* Sketch tab: sketches and cutouts live in <project>/sketches/<id>/ (layer PNGs + doc.json); the index is the blob "sketch_lib".
     Only a sketch the user sends to the canvas becomes a project asset. */
  const sketchDir = (id: string) => { if (!project || !/^[\w-]{1,64}$/.test(id)) throw new Error('Bad sketch id'); return path.join(project.dir, 'sketches', id); };
  /** `all`: every file the document has now (those not in `files` did not change). */
  h('sketchSave', async (id: string, files: Record<string, string>, all?: string[]) => {
    const fsp = await import('node:fs/promises'); const dir = sketchDir(id);
    await fsp.mkdir(dir, { recursive: true });
    const keep = new Set([...Object.keys(files), ...(all ?? [])]);
    for (const f of keep) if (!/^[\w.-]{1,80}$/.test(f)) throw new Error('Bad file name');
    // the document's list is written last, so a save that is cut off leaves the one before
    for (const [f, b64] of Object.entries(files).sort((a, b) => Number(a[0] === 'doc.json') - Number(b[0] === 'doc.json'))) { const tmp = path.join(dir, f + '.tmp'); await fsp.writeFile(tmp, Buffer.from(b64, 'base64')); await fsp.rename(tmp, path.join(dir, f)); }
    for (const old of await fsp.readdir(dir)) if (!keep.has(old)) await fsp.rm(path.join(dir, old), { force: true });
  });
  h('sketchLoad', async (id: string) => {
    const fsp = await import('node:fs/promises'); const dir = sketchDir(id); const out: Record<string, string> = {};
    try { for (const f of await fsp.readdir(dir)) out[f] = (await fsp.readFile(path.join(dir, f))).toString('base64'); } catch { /* none */ }
    return out;
  });
  h('sketchRemove', async (ids: string[]) => { const fsp = await import('node:fs/promises'); for (const id of ids) await fsp.rm(sketchDir(id), { recursive: true, force: true }); });
  /** A picture of the project as base64 (the custom file protocol would taint a canvas, so the sketch tab reads pictures through here). */
  h('assetData', async (id: string) => {
    if (!project) return null; const a = project.assets.get(id); if (!a || a.kind !== 'image') return null;
    const fsp = await import('node:fs/promises'); const ext = a.ext.toLowerCase();
    return { mime: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png', b64: (await fsp.readFile(project.assets.pathFor(a))).toString('base64') };
  });
  /** `replace`: the picture this sketch became before; its places on the canvas get the new one and it goes to the Trash. */
  /** Pictures from files, into the Library only. */
  h('importPaths', async (paths: string[]) => {
    if (!project) return []; const ids: string[] = [];
    for (const f of paths) { const i = await probe(f).catch(() => null); if (!i?.hasVideo || i.hasAudio || (i.durationMs ?? 0) > 200) continue; ids.push((await project.assets.importFile(f, { width: i.width, height: i.height })).id); }
    send('board'); return ids;
  });
  /** A finished picture of the Edit workspace that is used in place (an input somewhere): in the Library, not on the canvas. */
  h('editAsset', async (b64: string, name: string, origin?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try {
      const p = project, a = await p.assets.importBuffer(Buffer.from(b64, 'base64'), 'png', {}); await probeAsset(p, a.id);
      if (origin && origin !== a.id && p.assets.get(origin) && !madeOnce(p, a.id)) p.jobs.recordDone('edit', [{ assetId: origin, role: 'source' }], [{ assetId: a.id, role: 'result' }], { op: 'editPicture' });
      if (name && !p.story.meta(a.id).name) p.story.setMeta(a.id, { name }); send('board'); return { ok: true, assetId: a.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** Working parts of deleted edits: gone for good, unless something else uses them. */
  h('partsPurge', async (ids: string[]) => {
    if (!project) return 0; const p = project, want = new Set(ids), fsp = await import('node:fs/promises'); let n = 0;
    for (const r of p.db.all<{ id: string }>(`SELECT id FROM jobs WHERE status IN ('done','failed','cancelled') AND (params LIKE '%"__area"%' OR params LIKE '%"areaCrop"%')`)) { const o = p.jobs.outputs(r.id); if (o.length && o.every((x) => want.has(x.assetId))) { for (const i of p.jobs.inputs(r.id)) if (p.db.get(`SELECT 1 AS x FROM job_outputs o JOIN jobs j ON j.id = o.job_id WHERE o.asset_id = ? AND j.params LIKE '%"areaCrop"%'`, i.assetId)) want.add(i.assetId); p.db.run('DELETE FROM jobs WHERE id = ?', r.id); } }
    for (const r of p.db.all<{ id: string }>(`SELECT id FROM jobs WHERE params LIKE '%"areaCrop"%'`)) { const o = p.jobs.outputs(r.id); if (o.length && o.every((x) => want.has(x.assetId) && !p.db.get('SELECT 1 AS x FROM job_inputs WHERE asset_id = ?', x.assetId))) p.db.run('DELETE FROM jobs WHERE id = ?', r.id); }
    for (const id of want) {
      const a = p.assets.get(id); if (!a || p.board.items().some((i) => i.ref === id) || p.db.get('SELECT 1 AS x FROM job_inputs WHERE asset_id = ?', id) || p.db.get('SELECT 1 AS x FROM job_outputs WHERE asset_id = ?', id) || p.story.meta(id).name) continue;
      if (![...p.assets.unreferenced()].some((x) => x.id === id)) continue;
      await fsp.rm(p.assets.pathFor(a), { force: true }); p.db.run('DELETE FROM assets WHERE id = ?', id); n++;
    }
    send('board'); return n;
  });
  h('sketchToCanvas', async (b64: string, name: string, replace?: string, origin?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try {
      const a = await project.assets.importBuffer(Buffer.from(b64, 'base64'), 'png', {});
      await probeAsset(project, a.id);
      if (origin && origin !== a.id && project.assets.get(origin)) { if (!madeOnce(project, a.id)) send('job', jobView(project.jobs.recordDone('edit', [{ assetId: origin, role: 'source' }], [{ assetId: a.id, role: 'result' }], { op: 'editPicture' }))); }
      else if (!project.jobs.list().some((j) => j.kind === 'sketch' && project!.jobs.outputs(j.id).some((o) => o.assetId === a.id))) send('job', jobView(project.jobs.recordDone('sketch', [], [{ assetId: a.id, role: 'result' }], {})));   // so the canvas knows it as a sketch
      const p = project, olds = replace && replace !== a.id ? p.board.items().filter((i) => i.kind === 'asset' && i.ref === replace) : [];
      const item = p.docs.batch('Send the sketch', () => {
        if (replace && replace !== a.id) { const m = p.story.meta(replace); p.story.setMeta(a.id, { tags: m.tags, folder: m.folder, note: m.note } as never); p.story.trashAssets([a.id], false); for (const o of olds) p.board.update(o.id, { ref: a.id }, 'Replace the sketch'); p.story.trashAssets([replace], true); }
        else if (p.story.meta(a.id).trashed) p.story.trashAssets([a.id], false);
        if (name) p.story.setMeta(a.id, { name });
        return olds[0] ?? p.board.placeNew([a.id])[0]!;
      });
      send('board');
      return { ok: true, assetId: a.id, itemId: item.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /* Edit area: a cut-out for the model (not on the canvas), the finished picture next to its original, and how it was made (so it can be opened and changed again). */
  const madeOnce = (p: Project, id: string) => p.jobs.list().some((j) => j.kind === 'edit' && p.jobs.outputs(j.id).some((o) => o.assetId === id));
  h('areaCrop', async (b64: string, sourceId?: string) => {
    if (!project) return { ok: false, error: 'Open or create a project first.' };
    try {
      const p = project; const a = await p.assets.importBuffer(Buffer.from(b64, 'base64'), 'png', {}); await probeAsset(p, a.id);
      const known = p.board.items().some((i) => i.ref === a.id) || !!p.db.get('SELECT 1 AS x FROM job_inputs WHERE asset_id = ?', a.id) || !!p.db.get('SELECT 1 AS x FROM job_outputs WHERE asset_id = ?', a.id) || Date.now() - Date.parse(a.created_at) > 8000;   // a picture the user already has is not a part
      if (sourceId !== a.id && !known) p.jobs.recordDone('edit', sourceId && p.assets.get(sourceId) ? [{ assetId: sourceId, role: 'source' }] : [], [{ assetId: a.id, role: 'result' }], { op: 'areaCrop' });
      return { ok: true, assetId: a.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('areaRecord', (id: string) => { try { return JSON.parse(project?.loadBlob('area:' + id) ?? 'null'); } catch { return null; } });
  h('blobGet', (k: string) => project?.loadBlob(k) ?? null);
  h('blobSet', (k: string, v: string) => { project?.saveBlob(k, v); });
  h('jobs', () => (project ? project.jobs.list().map(jobView).reverse() : []));
  h('enqueue', async (profileId: string, values: Record<string, unknown>) => {
    if (!runner) return { ok: false, error: 'Open or create a project first.' };
    try { return { ok: true, job: jobView(await runner.enqueue({ profileId, values })) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  /** Batch size: n more runs of a finished job with the same settings, each with a fresh random seed. Results land next to the original. */
  h('variations', async (jobId: string, n: number) => {
    if (!runner || !project) return { ok: false, error: 'No project' };
    const j = project.jobs.get(jobId); if (!j?.profile_id) return { ok: false, error: 'That result was not made by a generation, so there is nothing to repeat.' };
    const p = profiles.find((x) => x.manifest.id === j.profile_id); let queued = 0;
    try {
      for (let i = 0; i < Math.max(1, Math.min(12, n)); i++) {
        const values = keepKnown(j.profile_id, JSON.parse(j.params) as Record<string, unknown>);
        if (p?.manifest.slots.some((s) => s.role === 'seed')) values.seed = Math.floor(Math.random() * 2 ** 31); else delete values.seed;
        await runner.enqueue({ profileId: j.profile_id, values, origin: j.origin ?? undefined, shotId: j.shot_id ?? undefined }); queued++;
      }
      return { ok: true, queued };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  h('cancel', (id: string) => runner?.cancel(id));
  h('retry', async (id: string, nudgeSeed: boolean) => {
    if (!runner || !project) return { ok: false, error: 'No project' };
    const j = project.jobs.get(id);
    if (!j?.profile_id) return { ok: false, error: 'Job has no profile' };
    const values = keepKnown(j.profile_id, JSON.parse(j.params) as Record<string, unknown>);
    if (nudgeSeed && typeof values.seed === 'number') values.seed = values.seed + 1;
    try { await runner.enqueue({ profileId: j.profile_id, values }); return { ok: true }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
}

app.whenReady().then(async () => {
  hub.basalt.cleanUp();
  await hub.init();
  await reloadProfiles();
  protocol.handle('driftboard-asset', (req) => {
    if (!project) return new Response('no project', { status: 404 });
    const id = new URL(req.url).hostname;
    const a = project.assets.get(id);
    if (!a) return new Response('not found', { status: 404 });
    return serveFile(project.assets.pathFor(a), req);
  });
  protocol.handle('driftboard-thumb', async (req) => {
    if (!project) return new Response('no project', { status: 404 });
    const f = await posterFor(project, new URL(req.url).hostname);
    return f ? net.fetch(pathToFileURL(f).toString()) : new Response('no poster', { status: 404 });
  });
  protocol.handle('driftboard-proxy', async (req) => {
    if (!project) return new Response('no project', { status: 404 });
    const f = await proxyFor(project, new URL(req.url).hostname);
    return f ? serveFile(f, req) : new Response('no proxy', { status: 404 });
  });
  logger.init(path.join(app.getPath('userData'), 'logs'), (e) => send('log', e));
  hub.onLog = (level, msg) => { logger.add(level, 'llm', msg); };
  hub.onTasks = (t) => send('llmTasks', t);
  log.info('app', `started (${app.getVersion()}, electron ${process.versions.electron})`);
  process.on('uncaughtException', (e) => log.error('app', `uncaught: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log.error('app', `unhandled rejection: ${(e as Error)?.stack ?? String(e)}`));
  register();
  win = new BrowserWindow({ width: 1280, height: 860, backgroundColor: '#E9E2D5', title: 'Driftboard', icon: existsSync(path.join(__dirname, '../build/icon.png')) ? path.join(__dirname, '../build/icon.png') : undefined, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false } });
  // right-click in a text box: spelling suggestions (the red underline), Add to dictionary, and the usual edit commands. Menus the app draws itself prevent this one.
  win.webContents.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    const wc = win!.webContents; const items: MenuItemConstructorOptions[] = [];
    if (p.misspelledWord) {
      for (const w of p.dictionarySuggestions.slice(0, 6)) items.push({ label: w, click: () => wc.replaceMisspelling(w) });
      if (!p.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({ label: `Add "${p.misspelledWord}" to the dictionary`, click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    }
    if (p.isEditable) items.push({ role: 'undo', enabled: p.editFlags.canUndo }, { role: 'redo', enabled: p.editFlags.canRedo }, { type: 'separator' }, { role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
    else items.push({ role: 'copy', enabled: p.editFlags.canCopy });
    Menu.buildFromTemplate(items).popup({ window: win! });
  });
  if (process.env.DRIFTBOARD_SMOKE) win.webContents.on('console-message', (e: any) => { void import('node:fs/promises').then((fs) => fs.appendFile(process.env.DRIFTBOARD_SMOKE + '.console.txt', `[${e.level ?? ''}] ${e.message ?? ''}
`)); });
  await win.loadFile(path.join(__dirname, 'renderer/index.html'));
  try {
    const dir = process.env.DRIFTBOARD_PROJECT ?? (await import('node:fs/promises').then((fs) => fs.readFile(lastProject(), 'utf8'))).trim();
    if (dir) await attach(await Project.open(dir));
  } catch { /* no previous project */ }
  // Dev/test hook: save a screenshot and the page text, then quit.
  if (process.env.DRIFTBOARD_SMOKE && process.env.DRIFTBOARD_SCRIPT) {
    // Dev/test hook: run a script inside the page (drives the real UI), save its result, then fall through to the screenshot.
    await new Promise((r) => setTimeout(r, 2000));
    const fs = await import('node:fs/promises');
    const code = await fs.readFile(process.env.DRIFTBOARD_SCRIPT, 'utf8');
    let out: unknown;
    try { out = await win.webContents.executeJavaScript(`(async () => { ${code} })()`); } catch (e) { out = { scriptError: String(e) }; }
    await fs.writeFile(process.env.DRIFTBOARD_SMOKE + '.script.json', JSON.stringify(out, null, 2));
  }
  if (process.env.DRIFTBOARD_SMOKE) {
    await new Promise((r) => setTimeout(r, 2500));
    const fs = await import('node:fs/promises');
    win.show(); win.webContents.invalidate();   // a hidden or occluded window may never produce a frame to capture
    const shot = await Promise.race([win.webContents.capturePage(), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
    if (shot) await fs.writeFile(process.env.DRIFTBOARD_SMOKE + '.png', shot.toPNG());
    if (process.env.DRIFTBOARD_PERF) await fs.writeFile(process.env.DRIFTBOARD_SMOKE + '.perf.json', JSON.stringify(await win.webContents.executeJavaScript('window.__perf()'), null, 2));
    await fs.writeFile(process.env.DRIFTBOARD_SMOKE + '.txt', await win.webContents.executeJavaScript('document.body.innerText'));
    app.quit();
  }
});
app.on('will-quit', () => hub.basalt.stopNow());
app.on('window-all-closed', () => { project?.close(); app.quit(); });
