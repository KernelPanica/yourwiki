import { coordinate, type GraphItem } from './canvas-model.ts';

export type CanvasPoint = { x: number; y: number };
export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasWire = { from: string; side: string; x: number; y: number };
export type CanvasArrow = { start: CanvasPoint; end: CanvasPoint; label: CanvasPoint; path: string; heads: string };
const side = (value: unknown): value is CanvasSide => ['top', 'right', 'bottom', 'left'].includes(String(value));
function box(node: GraphItem) {
  return {
    x: coordinate(node.x, 0),
    y: coordinate(node.y, 0),
    width: coordinate(node.width, 280, 80, 10000),
    height: coordinate(node.height, 180, 60, 10000),
  };
}
export function canvasPort(node: GraphItem, port: unknown): CanvasPoint {
  const b = box(node);
  return port === 'left'
    ? { x: b.x, y: b.y + b.height / 2 }
    : port === 'right'
      ? { x: b.x + b.width, y: b.y + b.height / 2 }
      : port === 'top'
        ? { x: b.x + b.width / 2, y: b.y }
        : { x: b.x + b.width / 2, y: b.y + b.height };
}
const center = (node: GraphItem): CanvasPoint => {
  const b = box(node);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** The centre ray meets the straight border or the card's rounded corner. */
export function canvasBorder(node: GraphItem, toward: CanvasPoint): CanvasPoint {
  const c = center(node),
    b = box(node),
    dx = toward.x - c.x,
    dy = toward.y - c.y,
    length = Math.hypot(dx, dy);
  if (!length) return c;
  const ux = dx / length,
    uy = dy / length,
    ax = Math.abs(ux),
    ay = Math.abs(uy),
    w = b.width / 2,
    h = b.height / 2,
    r = Math.min(10, w, h);
  let distance = Math.min(ax ? w / ax : Infinity, ay ? h / ay : Infinity);
  if (ax * distance > w - r && ay * distance > h - r) {
    const x = w - r,
      y = h - r,
      cross = x * ay - y * ax;
    distance = x * ax + y * ay + Math.sqrt(Math.max(0, r * r - cross * cross));
  }
  return { x: c.x + ux * distance, y: c.y + uy * distance };
}
const point = (p: CanvasPoint) => `${p.x} ${p.y}`;
/** Open heads shrink together so even a short bidirectional edge cannot overlap. */
function arrow(start: CanvasPoint, end: CanvasPoint, fromArrow: boolean, toArrow: boolean): CanvasArrow | null {
  const dx = end.x - start.x,
    dy = end.y - start.y,
    length = Math.hypot(dx, dy);
  if (length <= 5) return null;
  const ux = dx / length,
    uy = dy / length;
  const p = { x: start.x + ux, y: start.y + uy },
    q = { x: end.x - ux * 4, y: end.y - uy * 4 },
    available = length - 5;
  const head = Math.min(9, available * (fromArrow && toArrow ? 0.4 : 0.7)),
    wing = head * 0.55;
  const headPath = (tip: CanvasPoint, direction: number) => {
    const x = tip.x - direction * ux * head,
      y = tip.y - direction * uy * head;
    return `M${x - uy * wing} ${y + ux * wing}L${point(tip)}L${x + uy * wing} ${y - ux * wing}`;
  };
  return {
    start: p,
    end: q,
    label: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 - 12 },
    path: `M${point(p)}L${point(q)}`,
    heads: (fromArrow ? headPath(p, -1) : '') + (toArrow ? headPath(q, 1) : ''),
  };
}
export function canvasArrow(from: GraphItem, to: GraphItem, edge: GraphItem): CanvasArrow | null {
  const a = center(from),
    b = center(to);
  if (a.x === b.x && a.y === b.y) return null;
  const p = side(edge.fromSide)
    ? canvasPort(from, edge.fromSide)
    : canvasBorder(from, side(edge.toSide) ? canvasPort(to, edge.toSide) : b);
  const q = side(edge.toSide) ? canvasPort(to, edge.toSide) : canvasBorder(to, side(edge.fromSide) ? p : a);
  // Intersecting cards have no visible gap: never reverse the arrow through them.
  if ((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y) <= 0) return null;
  return arrow(p, q, edge.fromEnd === 'arrow', edge.toEnd !== 'none');
}
export function canvasWirePath(node: GraphItem, wire: CanvasWire): string {
  const p = side(wire.side) ? canvasPort(node, wire.side) : canvasBorder(node, wire),
    q = { x: coordinate(wire.x, p.x), y: coordinate(wire.y, p.y) };
  return `M${point(p)}L${point(q)}`;
}
