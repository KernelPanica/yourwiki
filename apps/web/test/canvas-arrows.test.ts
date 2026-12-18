import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasArrow, canvasBorder, canvasPort, canvasWirePath } from '../src/content-parity/canvas-arrows.ts';

const node = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
test('automatic connections adapt from horizontal to vertical and diagonal positions', () => {
  const a = node(0, 0),
    b = node(200, 0),
    horizontal = canvasArrow(a, b, {})!;
  assert.deepEqual(horizontal.start, { x: 101, y: 50 });
  assert.deepEqual(horizontal.end, { x: 196, y: 50 });
  const vertical = canvasArrow(a, node(0, 200), {})!;
  assert.deepEqual(vertical.start, { x: 50, y: 101 });
  assert.deepEqual(vertical.end, { x: 50, y: 196 });
  const diagonal = canvasArrow(a, node(200, 200), {})!;
  assert.ok(diagonal.start.x < 100 && diagonal.start.x > 97);
  near(diagonal.start.x, diagonal.start.y);
  near(diagonal.end.x, diagonal.end.y);
  assert.ok(!diagonal.path.includes('C'));
});
test('rounded border clipping intersects the corner circle', () => {
  const p = canvasBorder(node(0, 0), { x: 250, y: 250 });
  near(Math.hypot(p.x - 90, p.y - 90), 10);
  assert.deepEqual(canvasBorder(node(0, 0), { x: 250, y: 50 }), { x: 100, y: 50 });
});
test('stored source and target ports stay pinned when nodes move', () => {
  const a = node(0, 0),
    b = node(200, 160),
    edge = { fromSide: 'top', toSide: 'bottom' };
  const geometry = canvasArrow(a, b, edge)!;
  const p = canvasPort(a, 'top'),
    q = canvasPort(b, 'bottom'),
    length = Math.hypot(q.x - p.x, q.y - p.y);
  near((geometry.start.x - p.x) / (q.x - p.x), 1 / length);
  near((q.y - geometry.end.y) / (q.y - p.y), 4 / length);
  assert.deepEqual(edge, { fromSide: 'top', toSide: 'bottom' });
});
test('coincident, overlapping and touching cards omit reversed or hidden connections', () => {
  for (const b of [node(0, 0), node(20, 0), node(100, 0), node(104, 0)])
    assert.equal(canvasArrow(node(0, 0), b, {}), null);
  assert.ok(canvasArrow(node(0, 0), node(106, 0), {}));
});
test('short bidirectional heads shrink without overlapping', () => {
  const geometry = canvasArrow(node(0, 0), node(110, 0), { fromEnd: 'arrow', toEnd: 'arrow' })!;
  const coordinates = [...geometry.heads.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }));
  const first = coordinates.slice(0, 3),
    last = coordinates.slice(3);
  assert.ok(Math.max(...first.map((p) => p.x)) < Math.min(...last.map((p) => p.x)));
  assert.equal(canvasArrow(node(0, 0), node(200, 0), { toEnd: 'none' })!.heads, '');
  assert.equal((canvasArrow(node(0, 0), node(200, 0), {})!.heads.match(/M/g) || []).length, 1);
});
test('wire preview starts at the dragged port and tolerates invalid coordinates', () => {
  assert.equal(canvasWirePath(node(0, 0), { from: 'a', side: 'top', x: 200, y: 250 }), 'M50 0L200 250');
  assert.equal(canvasWirePath(node(0, 0), { from: 'a', side: 'left', x: NaN, y: Infinity }), 'M0 50L0 50');
});
