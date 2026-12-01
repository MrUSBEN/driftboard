import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangeLinear } from '../src/renderer/CanvasMenu.tsx';

const b = (id: string, x = 0, y = 0) => ({ id, x, y, w: 180, h: 130 });

test('arrangeLinear: row, column and grid keep order and never overlap', () => {
  const boxes = ['a', 'b', 'c', 'd', 'e'].map((id, i) => b(id, 500 + i, 300 - i));
  const row = arrangeLinear(boxes, 'row'); assert.ok(new Set(row.map((m) => m.y)).size === 1); assert.ok(row[1]!.x > row[0]!.x + 180);
  const col = arrangeLinear(boxes, 'column'); assert.ok(new Set(col.map((m) => m.x)).size === 1); assert.ok(col[1]!.y > col[0]!.y + 130);
  const grid = arrangeLinear(boxes, 'grid');
  for (const p of grid) for (const q of grid) if (p !== q) assert.ok(Math.abs(p.x - q.x) >= 180 || Math.abs(p.y - q.y) >= 130, 'overlap');
});
