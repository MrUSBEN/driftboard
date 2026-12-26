import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { LlmClient, loadGuides, type Backend, type Guide, type Thinking } from '@driftboard/adapter-llm';
import { BasaltServer, DEFAULT_BASALT, modelFiles, type BasaltSettings } from './basalt.ts';

export type Task = 'director' | 'enhance' | 'chat';
export interface LlmSettings {
  url: string; model: string;
  /** which kind of server: 'auto' asks it (LM Studio, Ollama, or any other OpenAI-compatible one) */
  backend: Backend | 'auto';
  /** context length asked for when the app loads the model */
  contextLength: number;
  /** fail-safe: when a prompt does not fit, the model is reloaded with a bigger context, up to this many tokens */
  maxContext: number;
  /** reasoning level per kind of task */
  thinking: Record<Task, Thinking>;
  /** free the GPU before every ComfyUI job */
  unloadBeforeJob: boolean;
  /** free ComfyUI's models and cache before LLM work (ComfyUI keeps them in VRAM otherwise, which slows the LLM) */
  freeComfyBeforeLlm: boolean;
  /** free the GPU when a batch of LLM work (director step, "write all prompts") ends */
  unloadAfterBatch: boolean;
  /** free the GPU after this many idle minutes (0 = never) */
  idleMinutes: number;
  /** let LLM calls run while ComfyUI is generating (needs memory for both); off = they wait their turn */
  allowDuringJobs: boolean;
  /** Basalt run by the app */
  basalt: BasaltSettings;
}
/** One LLM call or batch, kept for the Queue tab (memory only, newest last). */
export interface LlmTaskRec { id: string; kind: Task; label: string; /** queued = waiting for its turn on the graphics card */ status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; /** the caller's own name for it, to cancel just this one */ key?: string; /** when it was asked for: its place in the queue */ at: number; started: number; ended?: number; error?: string; model: string }
/** Turns the API key into something safe to write to disk, and back (the app uses Windows' own protection). */
export interface Secrets { encrypt: (text: string) => string | null; decrypt: (stored: string) => string | null }
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };

export const DEFAULT_SETTINGS: LlmSettings = {
  url: 'http://127.0.0.1:1234/v1', model: '', backend: 'auto', contextLength: 16384, maxContext: 81920,
  thinking: { director: 'medium', enhance: 'medium', chat: 'low' },
  unloadBeforeJob: true, freeComfyBeforeLlm: true, unloadAfterBatch: true, idleMinutes: 1, allowDuringJobs: false, basalt: DEFAULT_BASALT,
};

const effortOf = (t: Thinking) => (t === 'off' ? 'none' : t);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Everything about using the LLM from the app: settings, guide files, loading the model with the right context,
 * and freeing the GPU at the right moments. One client lives for the whole run; settings change it in place.
 */
export class LlmHub {
  client = new LlmClient({ baseUrl: DEFAULT_SETTINGS.url });
  s: LlmSettings = structuredClone(DEFAULT_SETTINGS);
  guides = new Map<string, Guide>();
  /** returns true while ComfyUI is generating (set by the app) */
  gpuBusy: () => boolean = () => false;
  /** true while a job asked for at or before `at` is still waiting or running (set by the app) */
  jobsAhead: (at: number) => boolean = () => false;
  /** how often a waiting task looks again */
  pollMs = 300;
  /** written to the app log (set by the app) */
  onLog: (level: 'info' | 'warn' | 'error', msg: string) => void = () => {};
  /** frees ComfyUI memory (set by the app) */
  freeComfy: () => Promise<boolean> = async () => false;
  /** LLM tasks for the Queue tab */
  tasks: LlmTaskRec[] = [];
  onTasks: (t: LlmTaskRec[]) => void = () => {};
  private seq = 0;
  /** One abort per running task, so Cancel stops any LLM work (Enhance, chat, director steps, batches). */
  private aborts = new Map<string, AbortController>();
  /** Stop every LLM task, running or waiting. */
  cancelAll() { for (const a of this.aborts.values()) a.abort(); }
  /** Stop one task, named by its id or the caller's key. */
  cancel(name: string) { for (const t of this.tasks) if (t.id === name || t.key === name) this.aborts.get(t.id)?.abort(); }
  /** Tasks waiting or running, in the order they were asked for: one LLM call at a time. */
  private line: { id: string; at: number; started: boolean }[] = [];
  /** A run of tasks asked for at this time is still coming: jobs asked for later let it go first. */
  private held: number | null = null;
  hold(at: number | null) { this.held = at; }
  /** jobs waiting in beforeJob: they are not using the graphics card */
  private gated = 0;
  private busy = 0;
  private idle: NodeJS.Timeout | null = null;
  readonly basalt: BasaltServer;

  /** the API key and the one server it belongs to (it is never sent anywhere else) */
  private key: { value: string; origin: string; stored: string | null } | null = null;

  constructor(private f: { settings: string; bundled: string; user: string }, private secrets: Secrets = { encrypt: () => null, decrypt: () => null }) {
    this.basalt = new BasaltServer(path.join(path.dirname(f.settings), 'basalt-running.json'));
    this.basalt.onLog = (l, m) => this.onLog(l, m);
  }

  /** The app runs Basalt itself: basalt.exe is chosen and the server address is its own. */
  get managed() {
    const b = this.s.basalt; if (!b.exe || !(this.s.backend === 'auto' || this.s.backend === 'basalt')) return false;
    try { const u = new URL(this.s.url); return /^(127\.0\.0\.1|localhost)$/.test(u.hostname) && Number(u.port) === b.port; } catch { return false; }
  }
  /** Start Basalt, or start it again when its settings changed. False = the user runs one on this port, which keeps its own settings. */
  private async startBasalt(context: number): Promise<boolean> {
    await this.basalt.ensure(this.s.basalt, this.s.model, context, () => this.llmLoaded());
    if (this.basalt.state !== 'external') return true;
    const list = await this.client.models(); if (list.length && !list.some((m) => m.id === this.client.model)) this.client.model = list[0]!.id;   // it has its own name for its model
    return false;
  }

  /** whether a key is saved for the server address in use */
  get hasKey() { return !!this.key && this.key.origin === originOf(this.s.url); }
  /** Save (or with an empty text, forget) the API key for the server address in use. */
  async setKey(value: string) {
    const v = value.trim();
    this.key = v ? { value: v, origin: originOf(this.s.url), stored: this.secrets.encrypt(v) } : null;
    this.apply();
    await this.save();
  }
  private async save() {
    const key = this.key?.stored ? { stored: this.key.stored, origin: this.key.origin } : undefined;
    await fs.writeFile(this.f.settings, JSON.stringify({ ...this.s, key }, null, 2)).catch(() => {});
  }

  async init() {
    try {
      const { key, ...c } = JSON.parse(await fs.readFile(this.f.settings, 'utf8')) as Partial<LlmSettings> & { key?: { stored: string; origin: string } };
      const value = key ? this.secrets.decrypt(key.stored) : null;
      if (key && value) this.key = { value, origin: key.origin, stored: key.stored };
      this.s = { ...DEFAULT_SETTINGS, ...c, thinking: { ...DEFAULT_SETTINGS.thinking, ...(c.thinking ?? {}) }, basalt: { ...DEFAULT_BASALT, ...(c.basalt ?? {}) } };
    } catch { /* defaults */ }
    if (process.env.LLM_URL) this.s.url = process.env.LLM_URL;
    if (process.env.LLM_MODEL) this.s.model = process.env.LLM_MODEL;
    this.apply();
    await this.reloadGuides();
  }
  private apply() {
    this.client.baseUrl = this.s.url.replace(/\/+$/, '');
    this.client.model = this.s.model;
    this.client.backend = this.managed ? 'basalt' : this.s.backend;
    this.client.restart = this.managed ? (n) => this.startBasalt(n) : undefined;
    this.client.apiKey = this.hasKey ? this.key!.value : undefined;
    this.client.contextLength = this.s.contextLength;
    this.client.maxContextLength = Math.max(this.s.maxContext, this.s.contextLength);
  }
  async set(patch: Partial<Omit<LlmSettings, 'basalt'>> & { basalt?: Partial<BasaltSettings> }) {
    this.s = { ...this.s, ...patch, thinking: { ...this.s.thinking, ...(patch.thinking ?? {}) }, basalt: { ...this.s.basalt, ...(patch.basalt ?? {}) } };
    this.apply();
    if (!this.managed && this.busy === 0) await this.basalt.stop();   // another server is used now
    await this.save();
  }

  /* ----------------------------------------------------------- guides */
  async reloadGuides() { this.guides = await loadGuides([this.f.bundled, this.f.user]); }
  guide = (id: string) => this.guides.get(id);
  async saveGuide(id: string, body: string) {
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Bad guide id');
    const g = this.guides.get(id);
    await fs.mkdir(this.f.user, { recursive: true });
    await fs.writeFile(path.join(this.f.user, `${id}.md`), `---\ntitle: ${g?.title ?? id}\n${g?.durationLine ? `durationLine: ${g.durationLine}\n` : ''}---\n${body.trim()}\n`);
    await this.reloadGuides();
  }
  async resetGuide(id: string) { await fs.rm(path.join(this.f.user, `${id}.md`), { force: true }); await this.reloadGuides(); }

  /* ----------------------------------------------------------- GPU handling */
  /** Run LLM work in turn: after the LLM work and the ComfyUI jobs asked for before it, then load the model with the wanted context and free it when appropriate. */
  async use<T>(task: Task, fn: () => Promise<T>, o: { batch?: boolean; label?: string; key?: string; at?: number } = {}): Promise<T> {
    const at = o.at ?? Date.now();
    const rec: LlmTaskRec = { id: `llm-${++this.seq}`, kind: task, label: o.label ?? task, key: o.key, at, status: 'queued', started: Date.now(), model: this.s.model };
    this.tasks.push(rec); if (this.tasks.length > 200) this.tasks.splice(0, this.tasks.length - 200); this.onTasks(this.tasks);
    const ac = new AbortController(); this.aborts.set(rec.id, ac);
    const turn = { id: rec.id, at, started: false };
    const i = this.line.findIndex((x) => !x.started && x.at > at); this.line.splice(i < 0 ? this.line.length : i, 0, turn);
    const leave = () => { this.line.splice(this.line.indexOf(turn), 1); this.aborts.delete(rec.id); };
    const waits = () => this.line[0] !== turn || (!this.s.allowDuringJobs && ((this.gpuBusy() && !this.gated) || this.jobsAhead(at)));
    while (!ac.signal.aborted && waits()) await sleep(this.pollMs);
    if (ac.signal.aborted) {
      leave(); rec.status = 'cancelled'; rec.ended = Date.now(); this.onTasks(this.tasks);
      throw new Error('Cancelled');
    }
    turn.started = true; rec.status = 'running'; rec.started = Date.now(); this.onTasks(this.tasks);
    this.busy++;
    const prevSignal = this.client.signal; this.client.signal = prevSignal ? AbortSignal.any([prevSignal, ac.signal]) : ac.signal;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const t0 = Date.now();
    this.onLog('info', `${task}${o.batch ? ' (batch)' : ''}: start, model ${this.s.model || '(first available)'}`);
    try {
      if (!this.s.model) {
        const id = this.managed ? (await modelFiles(this.s.basalt.models))[0] : (await this.client.models()).find((x) => !x.embedding)?.id;
        if (!id) throw new Error(this.managed ? 'No .basalt model file in the models folder. Choose the folder in Settings, LLM.' : 'The LLM server has no models. Download one in your LLM server.');
        this.s.model = id; this.apply();
      }
      this.client.contextLength = this.s.contextLength;   // back to the default after a fail-safe growth
      if (this.managed) { this.client.model = this.s.model; await this.startBasalt(this.s.contextLength); }
      this.client.reasoningEffort = effortOf(this.s.thinking[task]);
      if (this.s.freeComfyBeforeLlm && !this.gpuBusy() && !(await this.llmLoaded())) await this.freeComfy();
      await this.client.ensureLoaded();
      const r = await fn();
      rec.status = 'done'; rec.ended = Date.now(); rec.model = this.s.model; this.onTasks(this.tasks);
      this.onLog('info', `${task}: done in ${Math.round((Date.now() - t0) / 1000)}s`);
      return r;
    } catch (e) {
      if (ac.signal.aborted) e = new Error('Cancelled');
      rec.status = /^Cancelled$/.test((e as Error).message) ? 'cancelled' : 'failed'; rec.ended = Date.now(); rec.error = (e as Error).message; this.onTasks(this.tasks);
      if (rec.status === 'cancelled') this.onLog('info', `${task}: cancelled after ${Math.round((Date.now() - t0) / 1000)}s`);
      else this.onLog('error', `${task}: failed after ${Math.round((Date.now() - t0) / 1000)}s: ${(e as Error).message}`);
      throw e;
    } finally {
      this.client.signal = prevSignal;
      this.busy--;
      // the next task keeps the model loaded
      if (this.busy === 0 && this.line.length === 1) await this.finished(!!o.batch);
      leave();
    }
  }
  private async llmLoaded() { return (await this.client.models().catch(() => [])).some((m) => m.loaded && !m.embedding); }
  private async finished(batch: boolean) {
    if (batch && this.s.unloadAfterBatch) { await this.client.unloadAll().catch(() => 0); return; }
    if (this.s.idleMinutes > 0) {
      this.idle = setTimeout(() => { this.idle = null; if (this.busy === 0) void this.client.unloadAll().catch(() => 0); }, this.s.idleMinutes * 60_000);
    }
  }
  /** Called before each ComfyUI job: wait for running LLM work and what was asked for before this job, then free the GPU. */
  async beforeJob(at: number = Date.now()) {
    const earlier = () => !this.s.allowDuringJobs && (this.line.some((x) => x.at < at) || (this.held !== null && this.held < at));
    this.gated++;
    try { while (this.busy > 0 || earlier()) await sleep(this.pollMs); } finally { this.gated--; }
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    if (this.s.unloadBeforeJob && (await this.client.models().catch(() => [])).some((m) => m.loaded) && !(await this.client.unloadAll())) {
      this.onLog('warn', `The LLM model could not be unloaded before the job. ${(await this.client.keyProblem().catch(() => null)) ?? ''}`.trim());
    }
  }
}
