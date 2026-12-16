import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, readWorkflow, type ObjectInfo } from '../src/import.ts';
import { addSave } from '../src/translate.ts';

const info = {
  EmptyImage: { input: { required: { width: ['INT', { default: 512 }], height: ['INT', { default: 512 }] } }, output: ['IMAGE'] },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } }, output: [], output_node: true },
} as unknown as ObjectInfo;

test('a workflow with no result is offered a core save node', () => {
  const graph = { '1': { class_type: 'EmptyImage', inputs: { width: 512, height: 512 } } };
  const offer = detect(graph, info).saves[0]!;
  const added = addSave(graph, offer);
  assert.deepEqual(added.graph[added.node]!.inputs, { filename_prefix: 'ComfyUI', images: ['1', 0] });
  assert.equal(detect(added.graph, info).outputs[0]!.node, added.node);
  assert.equal(detect(added.graph, info).saves.length, 0);
});

test('the notes of a saved workflow are read, not obeyed', () => {
  const read = readWorkflow({ nodes: [{ id: 1, type: 'Note', widgets_values: ['Set width to 768'] }, { id: 2, type: 'EmptyImage', widgets_values: [512, 512] }], links: [] }, info);
  assert.deepEqual(read.notes, ['Set width to 768']);
  assert.equal(read.graph['2']!.inputs.width, 512);
});
