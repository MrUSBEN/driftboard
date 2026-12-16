import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySlots, buildManifest, detect, fieldsOf, readWorkflow, slug, plainPrompt, swapFile, upgradeManifest, Manifest, type FormField, type ObjectInfo, type Profile } from '../src/index.ts';

const info: ObjectInfo = {
  UNETLoader: { input: { required: { unet_name: [['m.safetensors']], weight_dtype: [['default']] } }, output: ['MODEL'] },
  CLIPLoader: { input: { required: { clip_name: [['c.safetensors']], type: [['x']] } }, output: ['CLIP'] },
  VAELoader: { input: { required: { vae_name: [['v.safetensors']] } }, output: ['VAE'] },
  CLIPTextEncode: { input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP'] } }, output: ['CONDITIONING'] },
  EmptyLatentImage: { input: { required: { width: ['INT', { step: 8 }], height: ['INT', { step: 8 }], batch_size: ['INT', {}] } }, output: ['LATENT'] },
  KSampler: { input: { required: { model: ['MODEL'], seed: ['INT', { control_after_generate: true }], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: [['euler', 'dpm']], scheduler: [['simple']], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], denoise: ['FLOAT', {}] } }, output: ['LATENT'] },
  VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } }, output: ['IMAGE'] },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'x' }] } }, output: [], output_node: true },
  LoadImage: { input: { required: { image: [['a.png'], { image_upload: true }] } }, output: ['IMAGE', 'MASK'] },
  ImageScale: { input: { required: { image: ['IMAGE'], width: ['INT', {}], height: ['INT', {}] } }, output: ['IMAGE'] },
  VideoNode: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], width: ['INT', { step: 16 }], height: ['INT', { step: 16 }], length: ['INT', { min: 1, step: 4 }], seed: ['INT', {}] }, optional: { start_image: ['IMAGE'], refs: ['COMFY_AUTOGROW_V3', { template: { max: 5 } }] } }, output: ['IMAGE'] },
  SaveVideo: { input: { required: { video: ['IMAGE'], format: ['COMFY_DYNAMICCOMBO_V3', { options: [{ key: 'auto', inputs: {} }, { key: 'mp4', inputs: { required: { crf: ['INT', {}] } } }] }] } }, output: [], output_node: true },
};
const sub = 'aaaa-bbbb';
// prompt box and sampler in a subgraph; a reroute, a bypassed scale, a primitive seed, a note
const ui = { nodes: [
  { id: 1, type: 'UNETLoader', widgets_values: ['m.safetensors', 'default'], outputs: [{ name: 'MODEL', type: 'MODEL' }] },
  { id: 2, type: 'CLIPLoader', widgets_values: ['c.safetensors', 'x'], outputs: [{ name: 'CLIP', type: 'CLIP' }] },
  { id: 3, type: 'VAELoader', widgets_values: ['v.safetensors'], outputs: [{ name: 'VAE', type: 'VAE' }] },
  { id: 4, type: 'CLIPTextEncode', title: 'Positive prompt', inputs: [{ name: 'clip', type: 'CLIP', link: 11 }, { name: 'text', type: 'STRING', widget: { name: 'text' }, link: null }], widgets_values: ['a red bicycle'] },
  { id: 5, type: 'CLIPTextEncode', title: 'Negative', inputs: [{ name: 'clip', type: 'CLIP', link: 12 }], widgets_values: ['blurry'] },
  { id: 6, type: 'EmptyLatentImage', widgets_values: [1024, 768, 1] },
  { id: 7, type: 'Reroute', inputs: [{ name: '', link: 13 }], outputs: [{ name: '', type: 'MODEL' }] },
  { id: 8, type: sub, inputs: [{ name: 'model', type: 'MODEL', link: 14 }, { name: 'pos', type: 'CONDITIONING', link: 15 }, { name: 'neg', type: 'CONDITIONING', link: 16 }, { name: 'lat', type: 'LATENT', link: 17 }, { name: 'steps', type: 'INT', widget: { name: 'steps' }, link: null }], widgets_values: [30], properties: {} },
  { id: 9, type: 'VAEDecode', inputs: [{ name: 'samples', link: 18 }, { name: 'vae', link: 19 }] },
  { id: 10, type: 'ImageScale', mode: 4, inputs: [{ name: 'image', type: 'IMAGE', link: 20 }], outputs: [{ name: 'IMAGE', type: 'IMAGE' }], widgets_values: [64, 64] },
  { id: 11, type: 'SaveImage', inputs: [{ name: 'images', link: 21 }], widgets_values: ['out'] },
  { id: 12, type: 'MarkdownNote', widgets_values: ['hi'] },
], links: [[11, 2, 0, 4, 0, 'CLIP'], [12, 2, 0, 5, 0, 'CLIP'], [13, 1, 0, 7, 0, 'MODEL'], [14, 7, 0, 8, 0, 'MODEL'], [15, 4, 0, 8, 1, 'C'], [16, 5, 0, 8, 2, 'C'], [17, 6, 0, 8, 3, 'L'], [18, 8, 0, 9, 0, 'L'], [19, 3, 0, 9, 1, 'VAE'], [20, 9, 0, 10, 0, 'IMAGE'], [21, 10, 0, 11, 0, 'IMAGE']],
definitions: { subgraphs: [{ id: sub, name: 'Sample', inputs: [{ name: 'model' }, { name: 'pos' }, { name: 'neg' }, { name: 'lat' }, { name: 'steps' }], outputs: [{ name: 'LATENT' }],
  nodes: [{ id: 1, type: 'KSampler', inputs: [{ name: 'model', link: 1 }, { name: 'positive', link: 2 }, { name: 'negative', link: 3 }, { name: 'latent_image', link: 4 }, { name: 'steps', widget: { name: 'steps' }, link: 5 }, { name: 'seed', widget: { name: 'seed' }, link: 7 }], widgets_values: [5, 'randomize', 20, 4.5, 'dpm', 'simple', 1] }, { id: 2, type: 'PrimitiveNode', widgets_values: [777, 'fixed'] }],
  links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 1, target_slot: 0 }, { id: 2, origin_id: -10, origin_slot: 1, target_id: 1, target_slot: 1 }, { id: 3, origin_id: -10, origin_slot: 2, target_id: 1, target_slot: 2 }, { id: 4, origin_id: -10, origin_slot: 3, target_id: 1, target_slot: 3 }, { id: 5, origin_id: -10, origin_slot: 4, target_id: 1, target_slot: 4 }, { id: 6, origin_id: 1, origin_slot: 0, target_id: -20, target_slot: 0 }, { id: 7, origin_id: 2, origin_slot: 0, target_id: 1, target_slot: 5 }] }] } };

const make = (graph: ReturnType<typeof readWorkflow>['graph'], more: Partial<FormField> = {}): { profile: Profile; fields: FormField[] } => {
  const d = detect(graph, info), used = new Set<string>();
  const fields = d.candidates.filter((c) => c.pick).map((c): FormField => { let id = slug(c.role === 'prompt' ? 'prompt' : c.label), n = 2; while (used.has(id)) id = slug(c.label) + n++; used.add(id); return { ...c, id, ...more }; });
  const m = buildManifest({ id: 'mine', title: 'Mine', kind: d.kind, output: d.outputs[0]!.node, outputType: d.outputs[0]!.type, fields, graph });
  assert.deepEqual(m.problems, []); Manifest.parse(m.manifest);
  return { profile: { manifest: Manifest.parse(m.manifest), workflow: graph, dir: '', guide: '' }, fields };
};

test("the editor's format: subgraph, reroute, bypass, primitive, outside values", () => {
  const { graph, warnings } = readWorkflow(ui, info); assert.deepEqual(warnings, []);
  const k = Object.values(graph).find((n) => n.class_type === 'KSampler')!;
  assert.deepEqual(k.inputs.model, ['1', 0]); assert.deepEqual(k.inputs.positive, ['4', 0]); assert.deepEqual(k.inputs.latent_image, ['6', 0]);
  assert.deepEqual([k.inputs.seed, k.inputs.steps, k.inputs.cfg, k.inputs.sampler_name, k.inputs.denoise], [777, 30, 4.5, 'dpm', 1]);
  assert.deepEqual(graph['11']!.inputs.images, ['9', 0], 'the bypassed node is gone'); assert.equal(Object.values(graph).some((n) => /Reroute|Note|Primitive|ImageScale/.test(n.class_type)), false);
  assert.equal(graph['4']!.inputs.text, 'a red bicycle');
});
test('the form: prompt, negative, size, seed, models, LoRAs; and it runs', () => {
  const { graph } = readWorkflow(JSON.stringify(ui), info), d = detect(graph, info);
  assert.deepEqual(d.candidates.filter((c) => c.pick).map((c) => c.role ?? c.model ?? c.type), ['prompt', 'negative_prompt', 'aspect', 'loras', 'seed', 'number', 'number', 'enum', 'enum', 'number', 'unet', 'clip', 'vae'].map((x) => x));
  const { profile, fields } = make(graph);
  const r = applySlots(profile, { prompt: 'a cat', seed: 9, custom_width: 1283, custom_height: 720, loras: [{ name: 'l.safetensors', strength: 1 }] });
  assert.equal(r.graph['4']!.inputs.text, 'a cat'); assert.equal(r.graph['5']!.inputs.text, 'blurry'); assert.deepEqual([r.graph['6']!.inputs.width, r.graph['6']!.inputs.height], [1280, 720]);
  const k = Object.values(r.graph).find((n) => n.class_type === 'KSampler')!; assert.equal(k.inputs.seed, 9); assert.equal(r.graph[(k.inputs.model as [string, number])[0]]!.class_type, 'LoraLoaderModelOnly');
  // reading it back for editing gives the same fields
  assert.deepEqual(fieldsOf(profile.manifest, graph, info).map((f) => [f.id, f.type]), fields.map((f) => [f.id, f.type]));
});
test('a video workflow: first frame can be left out, pictures list, seconds become frames on the grid', () => {
  const api = { a: { class_type: 'UNETLoader', inputs: { unet_name: 'm.safetensors', weight_dtype: 'default' } }, b: { class_type: 'CLIPLoader', inputs: { clip_name: 'c.safetensors', type: 'x' } }, t: { class_type: 'CLIPTextEncode', inputs: { text: 'x', clip: ['b', 0] } }, i: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, r0: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, r1: { class_type: 'LoadImage', inputs: { image: 'a.png' } },
    v: { class_type: 'VideoNode', inputs: { model: ['a', 0], positive: ['t', 0], width: 832, height: 480, length: 81, seed: 1, start_image: ['i', 0], 'refs.ref_0': ['r0', 0], 'refs.ref_1': ['r1', 0] } }, s: { class_type: 'SaveVideo', inputs: { video: ['v', 0], format: 'mp4', 'format.crf': 19 } } };
  const { graph } = readWorkflow({ prompt: api }, info), d = detect(graph, info); assert.equal(d.kind, 'video');
  const by = (f: (c: (typeof d.candidates)[0]) => boolean) => d.candidates.find(f)!;
  assert.ok(by((c) => c.role === 'first_frame').canSkip); assert.equal(by((c) => c.type === 'image_list').grow!.max, 5); assert.deepEqual(by((c) => c.role === 'duration').frames, { fps: 24, step: 4, offset: 1 });
  const { profile } = make(graph, { required: false });
  const x = applySlots(profile, { prompt: 'go', seconds: 5, custom_width: 640, custom_height: 360, pictures: ['p.png', 'q.png', 'z.png'] });
  assert.equal(x.graph.v!.inputs.length, 121); assert.equal(x.graph.v!.inputs.start_image, undefined); assert.equal(x.graph.i, undefined); assert.deepEqual([x.graph.v!.inputs.width, x.graph.v!.inputs.height], [640, 368]);
  assert.equal(Object.keys(x.graph.v!.inputs).filter((k) => k.startsWith('refs.')).length, 3);
  assert.equal(applySlots(profile, { prompt: 'go', first_frame: 'f.png' }).graph.i!.inputs.image, 'f.png');
});
test('what is not a workflow says so', () => {
  assert.throws(() => readWorkflow('hello', info), /not JSON/); assert.throws(() => readWorkflow({ a: 1 }, info), /No nodes/);
  assert.deepEqual(readWorkflow({ 1: { class_type: 'Gone', inputs: {} } }, info).warnings, ['Gone']);
});

test('a node that changed since the workflow was saved: its values are lined up again and it says so', () => {
  const i: ObjectInfo = { ...info,
    Upscale: { input: { required: { images: ['IMAGE'], scale: ['FLOAT', { default: 2 }], quality: ['COMBO', { default: 'ULTRA', options: ['LOW', 'ULTRA'] }], deblur: ['COMBO', { default: 'OFF', options: ['OFF', 'LOW'] }] } }, output: ['IMAGE'] },
    Own: { input: { required: { images: ['IMAGE'], model: [['']], seed: ['INT', {}], seed_mode: [['fixed', 'randomize']], keep: [['Unload', 'Keep']] } }, output: ['IMAGE'] } };
  const r = readWorkflow({ nodes: [{ id: 1, type: 'LoadImage', widgets_values: ['a.png', 'image'] }, { id: 2, type: 'Upscale', inputs: [{ name: 'images', link: 1 }], widgets_values: ['scale by multiplier', 1.5, 'LOW'] }, { id: 3, type: 'Own', inputs: [{ name: 'images', link: 2 }], widgets_values: ['some-model', 7, 'fixed', 'Keep'] }, { id: 4, type: 'SaveImage', inputs: [{ name: 'images', link: 3 }], widgets_values: ['x'] }], links: [[1, 1, 0, 2, 0, 'I'], [2, 2, 0, 3, 0, 'I'], [3, 3, 0, 4, 0, 'I']] }, i);
  assert.deepEqual({ ...r.graph['2']!.inputs, images: 0 }, { images: 0, scale: 1.5, quality: 'LOW', deblur: 'OFF' });
  assert.deepEqual({ ...r.graph['3']!.inputs, images: 0 }, { images: 0, model: 'some-model', seed: 7, seed_mode: 'fixed', keep: 'Keep' });
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0]!, /another version/);
});

test('size: a node that works it out from its own settings; steps of the node that makes the latent', () => {
  const i: ObjectInfo = { ...info, Res: { input: { required: { megapixel: [['0.5', '1.0']], divisible_by: [['8', '16']] } }, output: ['INT', 'INT'] }, Lat32: { input: { required: { width: ['INT', { step: 32 }], height: ['INT', { step: 32 }] } }, output: ['LATENT'] } };
  const g = { a: { class_type: 'Res', inputs: { megapixel: '1.0', divisible_by: '8' } }, l: { class_type: 'Lat32', inputs: { width: ['a', 0] as [string, number], height: ['a', 1] as [string, number] } }, s: { class_type: 'SaveImage', inputs: { images: ['l', 0] as [string, number], filename_prefix: 'x' } } };
  const c = detect(g, i).candidates.find((x) => x.type === 'size')!;
  assert.deepEqual(c.size!.width, [{ node: 'l', input: 'width' }]); assert.equal(c.size!.multiple, 32);
});

test("%date:...% in a file name is filled in, as ComfyUI's editor does", () => {
  const { graph } = readWorkflow(ui, info); graph['11']!.inputs.filename_prefix = 'a/%date:yyyy-MM-dd%_%date:hhmmss%';
  const { profile } = make(graph); const r = applySlots(profile, { prompt: 'x' });
  assert.match(String(r.graph['11']!.inputs.filename_prefix), /^a\/\d{4}-\d\d-\d\d_\d{6}$/);
});

test('a picture with a job of its own stays on its loader, and its size can be chosen', () => {
  const i: ObjectInfo = { ...info,
    Resize: { input: { required: { input: ['IMAGE'], resize_type: [['stretch to multiple']] } }, output: ['IMAGE'] },
    GetImageSize: { input: { required: { image: ['IMAGE'] } }, output: ['INT', 'INT'] },
    Refs: { input: { required: { images: ['COMFY_AUTOGROW_V3', { template: { max: 4 } }] } }, output: ['LATENT'] },
    Back: { input: { required: { image: ['IMAGE'], reference: ['IMAGE'] } }, output: ['IMAGE'] },
    Sched: { input: { required: { width: ['INT', {}], height: ['INT', {}] } }, output: ['SIGMAS'] } };
  const g = { a: { class_type: 'LoadImage', inputs: { image: 'old.png' } }, r: { class_type: 'Resize', inputs: { input: ['a', 0], resize_type: 'stretch to multiple', 'resize_type.multiple': 32 } },
    s: { class_type: 'GetImageSize', inputs: { image: ['r', 0] } }, d: { class_type: 'Sched', inputs: { width: ['s', 0], height: ['s', 1] } }, f: { class_type: 'Refs', inputs: { 'images.image0': ['r', 0] } },
    b: { class_type: 'Back', inputs: { image: ['f', 0], reference: ['a', 0], sigmas: ['d', 0] } }, o: { class_type: 'SaveImage', inputs: { images: ['b', 0], filename_prefix: 'x' } } } as unknown as ReturnType<typeof readWorkflow>['graph'];
  const d = detect(g, i), used = new Set<string>();
  const fields = d.candidates.filter((c) => c.pick).map((c): FormField => { let id = slug(c.label), n = 2; while (used.has(id)) id = slug(c.label) + n++; used.add(id); return { ...c, id }; });
  const built = buildManifest({ id: 'p', title: 'p', kind: 'image', output: 'o', outputType: 'image', fields, graph: g });
  assert.deepEqual(built.problems, []);
  const p: Profile = { manifest: Manifest.parse(built.manifest), workflow: g, dir: '', guide: '' };
  const x = applySlots(p, { pictures: ['one.png', 'two.png'], custom_width: 650, custom_height: 500 });
  assert.equal(x.graph.a!.inputs.image, 'one.png'); assert.deepEqual(x.graph.b!.inputs.reference, ['a', 0]); assert.deepEqual(x.graph.f!.inputs['images.image0'], ['r', 0]);
  assert.ok(x.graph.f!.inputs['images.image1']); assert.equal(JSON.stringify(x.graph).includes('old.png'), false);
  assert.deepEqual([x.values.custom_width, x.values.custom_height], [640, 512]);
  assert.throws(() => applySlots(p, {}), /at least 1|needs/);
  // a profile saved before pictures had roles is brought up to date from its wiring
  const old = { ...p.manifest, slots: p.manifest.slots.filter((s) => s.label !== 'Size').map((s) => (s.type === 'image_list' ? { ...s, min: 0, autogrow: { ...s.autogrow, main: undefined } } : s)) };
  const up = upgradeManifest(old, g);
  assert.ok(up.slots.some((s) => s.type === 'image_list' && s.min === 1 && s.autogrow.main?.node === 'a'));
  assert.ok(up.slots.some((s) => s.type === 'enum' && s.customSize?.picture === 'pictures' && s.customSize.multiple === 32));
});

test('the prompt is what the user types; same pictures for two nodes are one field; a missing LoRA can be left out', () => {
  const i: ObjectInfo = { ...info,
    Refiner: { display_name: 'Local LLM Refiner', input: { required: { system_prompt: ['STRING', { multiline: true }], prompt: ['STRING', { multiline: true }] } }, output: ['STRING'] },
    A: { input: { required: { text: ['STRING', {}], images: ['COMFY_AUTOGROW_V3', { template: { max: 4 } }] } }, output: ['IMAGE'] },
    B: { input: { required: { inputs: ['COMFY_AUTOGROW_V3', { template: { max: 4 } }] } }, output: ['IMAGE'] },
    LoraLoaderModelOnly: { input: { required: { model: ['MODEL'], lora_name: [['have.safetensors']] } }, output: ['MODEL'] } };
  const g = { p: { class_type: 'Refiner', inputs: { system_prompt: 'x'.repeat(900), prompt: 'a fox' } }, l: { class_type: 'LoadImage', inputs: { image: 'a.png' } },
    u: { class_type: 'UNETLoader', inputs: { unet_name: 'm.safetensors' } }, r: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['u', 0], lora_name: 'gone.safetensors' } },
    a: { class_type: 'A', inputs: { text: ['p', 0], 'images.image_1': ['l', 0], model: ['r', 0] } }, b: { class_type: 'B', inputs: { 'inputs.input0': ['l', 0] } },
    o: { class_type: 'SaveImage', inputs: { images: ['a', 0], more: ['b', 0], filename_prefix: 'x' } } } as unknown as ReturnType<typeof readWorkflow>['graph'];
  const d = detect(g, i);
  assert.deepEqual(d.candidates.filter((c) => c.role === 'prompt').map((c) => c.input), ['prompt']);
  const lists = d.candidates.filter((c) => c.type === 'image_list'); assert.equal(lists.length, 1); assert.equal(lists[0]!.grow!.main, undefined);
  assert.deepEqual(d.noFiles.map((f) => [f.value, f.lora]), [['gone.safetensors', true]]);
  const cut = swapFile(g, d.noFiles[0]!, ''); assert.equal(cut.r, undefined); assert.deepEqual(cut.a!.inputs.model, ['u', 0]);
  const fields: FormField[] = [{ ...lists[0]!, id: 'pictures' }];
  const m = Manifest.parse(buildManifest({ id: 'p', title: 'p', kind: 'image', output: 'o', outputType: 'image', fields, graph: cut }).manifest);
  const x = applySlots({ manifest: m, workflow: cut, dir: '', guide: '' }, { pictures: ['1.png', '2.png'] }).graph;
  const at = (n: string) => Object.keys(x[n]!.inputs).filter((k) => k.includes('.')).sort();
  assert.deepEqual([at('a'), at('b')].sort(), [['images.image_1', 'images.image_2'], ['inputs.input0', 'inputs.input1']]);
});

test('leaving a picture out takes its own resize step with it; a list the node cannot do without is required', () => {
  const i: ObjectInfo = { ...info,
    Grow: { input: { required: { image: ['IMAGE'] } }, output: ['IMAGE'] },
    Gen: { input: { required: { n: ['INT', {}], model: ['MODEL'] }, optional: { first_frame: ['IMAGE'] } }, output: ['IMAGE'] },
    List: { input: { required: { inputs: ['COMFY_AUTOGROW_V3', { template: { min: 1, max: 4 } }] } }, output: ['IMAGE'] } };
  const g = { l: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, r: { class_type: 'Grow', inputs: { image: ['l', 0] } }, u: { class_type: 'UNETLoader', inputs: { unet_name: 'm.safetensors' } }, v: { class_type: 'Gen', inputs: { n: 1, model: ['u', 0], first_frame: ['r', 0] } },
    k: { class_type: 'LoadImage', inputs: { image: 'a.png' } }, m: { class_type: 'List', inputs: { 'inputs.input0': ['k', 0] } },
    o: { class_type: 'SaveImage', inputs: { images: ['v', 0], more: ['m', 0], filename_prefix: 'x' } } } as unknown as ReturnType<typeof readWorkflow>['graph'];
  const d = detect(g, i), pic = d.candidates.find((c) => c.type === 'image')!, list = d.candidates.find((c) => c.type === 'image_list')!;
  assert.deepEqual([pic.skipRemove, pic.canSkip!.map((x) => x.node), list.grow!.min], [['r'], ['v'], 1]);
  const m = Manifest.parse(buildManifest({ id: 'p', title: 'p', kind: 'image', output: 'o', outputType: 'image', fields: [{ ...pic, id: 'first', required: false }, { ...list, id: 'pictures' }], graph: g }).manifest);
  const x = applySlots({ manifest: m, workflow: g, dir: '', guide: '' }, { pictures: ['1.png'] }).graph;
  assert.equal(x.r, undefined); assert.equal(x.l, undefined); assert.equal(x.v!.inputs.first_frame, undefined);
});

test('a node that needs an LLM server can give way to a plain text box', () => {
  const i: ObjectInfo = { ...info, PrimitiveStringMultiline: { input: { required: { value: ['STRING', { multiline: true }] } }, output: ['STRING'] },
    Writer: { input: { required: { system_prompt: ['STRING', {}], prompt: ['STRING', {}] } }, output: ['STRING', 'STRING'] } };
  const g = { w: { class_type: 'Writer', inputs: { system_prompt: 's', prompt: 'a fox' } }, b: { class_type: 'CLIPLoader', inputs: { clip_name: 'c.safetensors' } }, t: { class_type: 'CLIPTextEncode', inputs: { text: ['w', 0], clip: ['b', 0] } },
    o: { class_type: 'SaveImage', inputs: { images: ['t', 0], filename_prefix: ['w', 1] } } } as unknown as ReturnType<typeof readWorkflow>['graph'];
  assert.deepEqual(detect(g, i).writers.map((w) => w.node), ['w']);
  const x = plainPrompt(g, 'w');
  assert.deepEqual(x.w, { class_type: 'PrimitiveStringMultiline', inputs: { value: 'a fox' }, _meta: { title: 'Prompt' } });
  assert.deepEqual(x.t!.inputs.text, ['w', 0]); assert.equal(x.o!.inputs.filename_prefix, undefined);
  const d = detect(x, i); assert.deepEqual(d.writers, []); assert.equal(d.candidates.find((c) => c.role === 'prompt')!.node, 'w');
});
