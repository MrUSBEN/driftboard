/*
 * Basalt run by the app: the user points at basalt.exe, the app starts it with the settings from Settings › LLM,
 * restarts it when they change (its context size is fixed at start) and closes it with the app.
 * It is started without a model, so it takes no graphics memory until one is loaded.
 * A Basalt the user started on the same port is used as it is and never closed.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

export interface BasaltSettings {
  /** full path of basalt.exe; empty = the app does not run Basalt */
  exe: string;
  /** folder with the .basalt model files */
  models: string;
  port: number;
  /** format of the chat memory; empty = the model's own */
  kv: string;
  /** can the model look at pictures */
  vision: 'dynamic' | 'off';
  /** anything else for "basalt serve", as typed */
  extra: string;
}
export const DEFAULT_BASALT: BasaltSettings = { exe: '', models: '', port: 8089, kv: 'int8', vision: 'dynamic', extra: '' };
export type BasaltState = 'stopped' | 'starting' | 'running' | 'external';

/** Options as typed, split at spaces; quotes keep a part together. */
export const splitArgs = (s: string): string[] => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
/** The name a model file goes by in the app and on the server. */
export const modelName = (file: string) => path.basename(file).replace(/\.basalt$/i, '');
export const basaltArgs = (s: BasaltSettings, model: string, context: number): string[] => [
  'serve', path.join(s.models, `${model}.basalt`), '--alias', model, '--port', String(s.port), '--max-context', String(context),
  ...(s.kv ? ['--kv', s.kv] : []), '--vision', s.vision, '--lazy', ...splitArgs(s.extra),
];
export async function modelFiles(dir: string): Promise<string[]> {
  if (!dir) return [];
  return (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => /\.basalt$/i.test(f)).map(modelName).sort();
}
/** A folder with .basalt files near the program: in one of the folders above it, or right inside one of those. */
export async function findModels(exe: string): Promise<string> {
  for (let dir = path.dirname(exe), i = 0; i < 6 && path.dirname(dir) !== dir; i++, dir = path.dirname(dir)) {
    if ((await modelFiles(dir)).length) return dir;
    for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) if (d.isDirectory() && (await modelFiles(path.join(dir, d.name))).length) return path.join(dir, d.name);
  }
  return '';
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BasaltServer {
  onLog: (level: 'info' | 'warn' | 'error', msg: string) => void = () => {};
  /** the context size it was started with */
  context = 0;
  startMs = 180_000; pollMs = 300;
  private child: ChildProcess | null = null;
  private ready = false;
  private outside = false;
  private key = '';
  private tail: string[] = [];
  private starting: Promise<void> | null = null;
  /** `note` remembers the running process, so one left behind by a crash of the app is closed at the next start */
  constructor(private note: string) {}

  get state(): BasaltState { return this.child ? (this.ready ? 'running' : 'starting') : this.outside ? 'external' : 'stopped'; }

  /** Close a Basalt that an earlier run of the app left behind. */
  cleanUp() {
    try {
      const n = JSON.parse(readFileSync(this.note, 'utf8')) as { pid: number; app: number };
      if (n.app !== process.pid && alive(n.app)) return;   // another open Driftboard runs it
      spawnSync('taskkill', ['/F', '/T', '/FI', `PID eq ${n.pid}`, '/FI', 'IMAGENAME eq basalt.exe'], { windowsHide: true });
    } catch { /* nothing left behind */ }
    rmSync(this.note, { force: true });
  }

  /** What answers on the port: Basalt, something else, or nothing. */
  async probe(port: number): Promise<'basalt' | 'other' | null> {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (!r) return null;
    return ((await r.json().catch(() => ({}))) as { service?: string }).service === 'basalt' ? 'basalt' : 'other';
  }
  /** For the settings screen: notices a Basalt that the user started or closed. */
  async look(port: number): Promise<BasaltState> { if (!this.child) this.outside = (await this.probe(port)) === 'basalt'; return this.state; }

  /**
   * Make sure Basalt runs with these settings and at least this context. `loaded`: a model is in memory now, so a server
   * whose context grew for a long prompt is kept; without one it goes back to the wanted size.
   */
  async ensure(s: BasaltSettings, model: string, context: number, loaded: () => Promise<boolean> = async () => false): Promise<void> {
    while (this.starting) await this.starting.catch(() => {});
    if (this.child) {
      if (this.ready && this.key === this.keyOf(s, model) && (this.context === context || (this.context > context && await loaded()))) return;
      await this.stop();
    }
    this.starting = this.start(s, model, context).finally(() => { this.starting = null; });
    return this.starting;
  }
  private keyOf(s: BasaltSettings, model: string) { return [s.exe, ...basaltArgs(s, model, 0)].join('\n'); }

  private async start(s: BasaltSettings, model: string, context: number) {
    this.outside = false;
    const on = await this.probe(s.port);
    if (on === 'basalt') { this.outside = true; return; }
    if (on === 'other') throw new Error(`Another program already uses port ${s.port}. Pick another port for Basalt in Settings, LLM.`);
    if (!existsSync(s.exe)) throw new Error(`basalt.exe is not at ${s.exe} any more. Choose it again in Settings, LLM.`);
    if (!existsSync(path.join(s.models, `${model}.basalt`))) throw new Error(`The model file ${model}.basalt is not in ${s.models}. Pick a model in Settings, LLM.`);
    const args = basaltArgs(s, model, context), t0 = Date.now(); this.tail = []; this.ready = false;
    this.onLog('info', `Starting Basalt: ${args.join(' ')}`);
    // it runs from its own folder (the one above bin), as from a command window there
    const child = spawn(s.exe, args, { cwd: /^bin$/i.test(path.basename(path.dirname(s.exe))) ? path.dirname(path.dirname(s.exe)) : path.dirname(s.exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' } });
    this.child = child; this.key = this.keyOf(s, model); this.context = context;
    let ended = '';
    const read = (b: Buffer) => { for (const l of b.toString('utf8').split(/\r?\n|\r/)) if (l.trim()) { this.tail.push(l.trim()); if (this.tail.length > 40) this.tail.shift(); } };
    child.stdout?.on('data', read); child.stderr?.on('data', read);
    const gone = (why: string) => { if (ended) return; ended = why; if (this.child === child) { const was = this.ready; this.child = null; this.ready = false; rmSync(this.note, { force: true }); if (was) this.onLog('warn', `Basalt stopped by itself. ${this.why()}`); } };
    child.on('error', (e) => gone(e.message)); child.on('exit', (code) => gone(`exit code ${code}`));
    if (child.pid) try { writeFileSync(this.note, JSON.stringify({ pid: child.pid, app: process.pid })); } catch { /* only for after a crash */ }
    while (!ended && Date.now() - t0 < this.startMs) {
      const r = await fetch(`http://127.0.0.1:${s.port}/v1/models`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
      const row = r?.ok ? ((await r.json().catch(() => ({}))) as { data?: { id: string; status?: { value?: string } }[] }).data?.[0] : undefined;
      if (row?.status?.value === 'failed') { const why = this.why(); await this.stop(); throw new Error(`Basalt refused these settings. ${why}`); }
      if (row && row.status?.value !== 'starting' && !ended) { this.ready = true; this.onLog('info', `Basalt is ready (${Math.round((Date.now() - t0) / 1000)}s, ${context} tokens of context)`); return; }
      await sleep(this.pollMs);
    }
    if (!ended) { await this.stop(); throw new Error(`Basalt did not get ready in ${Math.round(this.startMs / 1000)} seconds. ${this.why()}`); }
    throw new Error(`Basalt did not start (${ended}). ${this.why()}`);
  }
  /** The part of its output that says what went wrong. */
  private why() { const bad = this.tail.filter((l) => /error|refus|fail|cannot|not enough|needs/i.test(l)); return (bad.length ? bad.slice(-1) : this.tail.slice(-3)).join(' | ').slice(0, 500); }

  /** End the one the app started (its engine ends with it). A Basalt started by the user is left alone. */
  async stop() {
    const c = this.child; if (!c) return;
    this.child = null; this.ready = false;
    const done = c.exitCode !== null ? Promise.resolve() : new Promise<void>((r) => c.once('exit', () => r()));
    if (c.pid) await new Promise<void>((r) => spawn('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('exit', () => r()).on('error', () => { c.kill(); r(); }));
    await Promise.race([done, sleep(5000)]);
    rmSync(this.note, { force: true }); this.onLog('info', 'Basalt closed');
  }
  /** The same while the app quits, when nothing can be waited for. */
  stopNow() { const c = this.child; if (!c?.pid) return; this.child = null; spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true }); rmSync(this.note, { force: true }); }
}
