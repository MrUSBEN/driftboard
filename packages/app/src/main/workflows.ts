/* Your own ComfyUI workflows: read one from a file (JSON, or a picture / clip ComfyUI made), from ComfyUI's saved workflows, or from a paste;
   turn it into a form; keep it as a profile in the user's profiles folder. */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { ffmpegPath } from '@driftboard/media';
import { ComfyClient } from '@driftboard/adapter-comfy';
import { randomUUID } from 'node:crypto';
import { applySlots, swapFile, buildManifest, upgradeManifest, Manifest as ManifestSchema, detect, fieldsOf, loadProfile, readWorkflow, slug, type Detected, type FormField, type Graph, type Manifest, type ObjectInfo, type Profile } from '@driftboard/profiles';

export interface WorkflowDraft { id?: string; title: string; kind: 'image' | 'video' | 'audio'; output: string; outputType: 'image' | 'video' | 'audio'; fields: FormField[]; graph: Graph; guide?: string }
export type WorkflowRead = { ok: true; name: string; graph: Graph; warnings: string[]; notes?: string[]; detected: Detected } | { ok: false; error: string };
export type WorkflowOpened = { ok: true; name: string; graph: Graph; warnings: string[]; detected: Detected; fields: FormField[]; manifest: Manifest; source: 'bundled' | 'user' } | { ok: false; error: string };

/** PNG text chunks (ComfyUI writes "prompt" and "workflow" there). */
export function pngText(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}; if (buf.toString('latin1', 1, 4) !== 'PNG') return out;
  for (let p = 8; p + 8 < buf.length;) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt') { const z = d.indexOf(0); if (z > 0) out[d.toString('latin1', 0, z)] = d.toString('latin1', z + 1); }
    else if (type === 'iTXt') { const z = d.indexOf(0); if (z > 0 && d[z + 1] === 0) { const a = d.indexOf(0, z + 3), b = d.indexOf(0, a + 1); if (b > 0) out[d.toString('latin1', 0, z)] = d.toString('utf8', b + 1); } }
    p += 12 + len; if (type === 'IEND') break;
  }
  return out;
}
/** ffmetadata text: key=value lines, where = ; # backslash and newline are escaped with a backslash. */
export function parseMeta(text: string): Record<string, string> {
  const tags: Record<string, string> = {}, bs = String.fromCharCode(92), nl = String.fromCharCode(10), cr = String.fromCharCode(13);
  let key = '', val = '', inVal = false;
  const push = () => { if (inVal && key) tags[key.toLowerCase()] = val; key = ''; val = ''; inVal = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === bs && i + 1 < text.length) { const n = text[++i]!; if (n === cr && text[i + 1] === nl) i++; if (inVal) val += n; else key += n; }
    else if (c === nl) push(); else if (c === '=' && !inVal) inVal = true; else if (c !== cr) { if (inVal) val += c; else key += c; }
  }
  push(); return tags;
}
const mediaTags = (file: string) => new Promise<Record<string, string>>((res) => execFile(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'ffmetadata', '-'], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (_e, out) => res(parseMeta(String(out)))));

const testPicture = () => new Promise<Buffer>((res, rej) => execFile(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=512x512', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, out) => (e ? rej(e) : res(out as Buffer))));

export class Workflows {
  private info: { at: number; v: ObjectInfo } | null = null;
  constructor(private o: { url: () => string; userDir: () => string; profiles: () => Profile[]; reload: () => Promise<void> }) {}
  private base() { return this.o.url().replace(/[/]+$/, ''); }
  private async objectInfo(): Promise<ObjectInfo> {
    if (this.info && Date.now() - this.info.at < 120_000) return this.info.v;
    let r: Response; try { r = await fetch(this.base() + '/object_info', { signal: AbortSignal.timeout(60_000) }); } catch { throw new Error('ComfyUI is not reachable. Start it, then try again: its node list is needed to read a workflow.'); }
    if (!r.ok) throw new Error(`ComfyUI answered ${r.status}.`);
    this.info = { at: Date.now(), v: await r.json() as ObjectInfo }; return this.info.v;
  }
  private async read(raw: unknown, name: string): Promise<WorkflowRead> {
    try {
      const info = await this.objectInfo(); const read = readWorkflow(raw, info); let graph = read.graph, detected = detect(graph, info);
      // a LoRA you do not have is simply left out, and said so; other missing files are yours to choose
      const gone = detected.noFiles.filter((f) => f.lora && (f.options.includes('None') || /^LoraLoader/.test(graph[f.node]!.class_type)));
      if (gone.length) { for (const f of gone) graph = swapFile(graph, f, ''); detected = detect(graph, info); }
      return { ok: true, name, graph, notes: read.notes, warnings: [...read.warnings, ...gone.map((f) => `LoRA not in your ComfyUI, left out: ${f.value}`)], detected };
    }
    catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  async fromFile(file: string): Promise<WorkflowRead> {
    const ext = path.extname(file).toLowerCase(), name = path.basename(file, path.extname(file));
    try {
      if (ext === '.json') return await this.read(await fs.readFile(file, 'utf8'), name);
      const t: Record<string, string> = ext === '.png' ? pngText(await fs.readFile(file)) : await mediaTags(file);
      let last: WorkflowRead | null = null;
      for (const k of ['prompt', 'workflow', 'comment']) {
        if (!t[k]) continue; let v: unknown; try { v = JSON.parse(t[k]!); } catch { continue; }
        last = await this.read(v, name); if (last.ok) return last;
      }
      return last ?? { ok: false, error: 'No workflow is stored in this file. Pictures and clips saved by ComfyUI itself carry one; copies made by other programs often lose it.' };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  fromText(text: string) { return this.read(text, 'Pasted workflow'); }
  async comfyList(): Promise<{ path: string; modified: number }[]> {
    const r = await fetch(this.base() + '/api/userdata?dir=workflows&recurse=true&split=false&full_info=true', { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return [];
    const l = await r.json() as { path: string; modified?: number }[];
    return l.filter((x) => /[.]json$/i.test(x.path)).map((x) => ({ path: x.path, modified: x.modified ?? 0 })).sort((a, b) => b.modified - a.modified);
  }
  async fromComfy(p: string): Promise<WorkflowRead> {
    try { const r = await fetch(this.base() + '/api/userdata/' + encodeURIComponent('workflows/' + p), { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`ComfyUI answered ${r.status}.`); return await this.read(await r.text(), path.basename(p, '.json')); }
    catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  /** A profile's workflow and form, to change it (a bundled one: as the start of your own copy). */
  async open(id: string): Promise<WorkflowOpened> {
    try {
      const p = this.o.profiles().find((x) => x.manifest.id === id); if (!p) throw new Error('This workflow is gone.');
      const info = await this.objectInfo();
      return { ok: true, name: p.manifest.title, graph: p.workflow, warnings: [], detected: detect(p.workflow, info), fields: fieldsOf(p.manifest, p.workflow, info), manifest: p.manifest, source: p.source ?? 'bundled' };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  /** Run the workflow once, as the form would, with a plain test picture and a small size: ComfyUI's own answer says whether it works. */
  async test(d: WorkflowDraft): Promise<{ ok: true; seconds: number } | { ok: false; error: string }> {
    try {
      const built = buildManifest({ ...d, title: d.title.trim() || 'Test', id: 'test-run', version: 1 });
      if (built.problems.length) throw new Error(built.problems[0]);
      const manifest = upgradeManifest(ManifestSchema.parse(built.manifest), d.graph), client = new ComfyClient({ baseUrl: this.base() }), started = Date.now();
      let picture: string | undefined;
      const pic = async () => (picture ??= await client.upload(await testPicture(), 'driftboard_test.png'));
      const values: Record<string, unknown> = {};
      for (const s of manifest.slots) {
        if (s.type === 'image' && s.required) values[s.id] = await pic();
        if (s.type === 'image_list' && s.min > 0) values[s.id] = Array(s.min).fill(await pic());
        if ((s.type === 'video' && s.required) || ((s.type === 'video_list' || s.type === 'audio_list') && s.min > 0)) throw new Error('This workflow needs a clip or a sound: a test run cannot make one. Save it and try it in Create.');
        if (s.type === 'text') { const own = d.graph[s.bind[0]!.node]?.inputs[s.bind[0]!.input]; values[s.id] = (typeof own === 'string' && own.trim()) || (s.required ? 'a red apple on a wooden table' : ''); }
        if (s.type === 'enum' && s.customSize?.picture) { values.custom_width = 512; values.custom_height = 512; }
      }
      const g = applySlots({ manifest, workflow: d.graph, dir: '', guide: '' }, values).graph, id = randomUUID();
      await client.submit(g, id);
      const end = await client.waitFor(id, () => {});
      if (end.type === 'error') throw new Error(end.nodeType ? `${end.nodeType}: ${end.message}` : end.message);
      if (end.type !== 'success') throw new Error('The test run did not finish.');
      const h = await client.history(id);
      if (!h?.files.some((f) => f.nodeId === d.output)) throw new Error('It ran, but the result node gave no file.');
      return { ok: true, seconds: Math.round((Date.now() - started) / 100) / 10 };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  /** Save as a profile of the user. `base`: the profile it was opened from; its parts that are not single fields (held frames, pins, switches) stay. */
  async save(d: WorkflowDraft, base?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    try {
      if (!d.title.trim()) throw new Error('Give the workflow a name.');
      if (!d.fields.length) throw new Error('Tick at least one field.');
      const taken = new Set(this.o.profiles().map((p) => p.manifest.id));
      let id = d.id ?? slug(d.title).replace(/_/g, '-'); if (!d.id) for (let n = 2, b = id; taken.has(id); n++) id = `${b}-${n}`;
      const old = this.o.profiles().find((p) => p.manifest.id === id);
      const { manifest, problems } = buildManifest({ ...d, title: d.title.trim(), id, version: old ? old.manifest.version + 1 : 1 });
      if (problems.length) throw new Error(problems[0]);
      const from = base ? this.o.profiles().find((p) => p.manifest.id === base) : undefined;
      if (from) {
        const simple = new Set(fieldsOf(from.manifest, from.workflow, await this.objectInfo()).map((f) => f.id)), orig = new Map(from.manifest.slots.map((s) => [s.id, s]));
        manifest.slots = manifest.slots.map((s) => { const o = orig.get(s.id) as (typeof s & { whenAbsent?: unknown; required?: boolean }) | undefined; if (!o || o.type !== s.type) return s; const off = !!o.whenAbsent && d.fields.find((f) => f.id === s.id)?.required === false; return { ...o, ...s, ...(off ? { whenAbsent: o.whenAbsent, required: o.required } : {}) } as typeof s; });   // what a field knows besides its name stays too
        const have = new Set(manifest.slots.map((s) => s.id)), hasSize = manifest.slots.some((s) => s.type === 'enum' && s.customSize);
        for (const s of from.manifest.slots) if (!have.has(s.id) && !simple.has(s.id) && !(hasSize && s.type === 'enum' && s.customSize)) manifest.slots.push(s);
        Object.assign(manifest, { frameGrid: from.manifest.frameGrid ?? manifest.frameGrid, outputHasAudio: from.manifest.outputHasAudio ?? manifest.outputHasAudio, director: from.manifest.director ?? manifest.director });
      }
      const dir = path.join(this.o.userDir(), id); await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'workflow.json'), JSON.stringify(d.graph, null, 2)); await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      await loadProfile(dir);   // throws when something does not fit
      await this.o.reload();
      return { ok: true, id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
}
