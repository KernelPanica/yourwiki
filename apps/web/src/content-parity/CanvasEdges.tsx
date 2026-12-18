import type { PointerEvent } from 'react';
import type { GraphItem } from './canvas-model.ts';
import { canvasArrow, canvasWirePath, type CanvasWire } from './canvas-arrows.ts';

type Props = {
  nodes: GraphItem[];
  edges: GraphItem[];
  edgeId: string;
  wire: CanvasWire | null;
  color: (value: unknown) => string | undefined;
  onEdgePointerDown: (event: PointerEvent<SVGGElement>, edge: GraphItem) => void;
};
export default function CanvasEdges({ nodes, edges, edgeId, wire, color, onEdgePointerDown }: Props) {
  const byId = new Map(nodes.map((node) => [node.id, node])),
    origin = wire ? byId.get(wire.from) : undefined;
  return (
    <svg className="canvas-edges">
      {edges.map((edge) => {
        const from = byId.get(String(edge.fromNode)),
          to = byId.get(String(edge.toNode));
        if (!from || !to) return null;
        const geometry = canvasArrow(from, to, edge);
        if (!geometry) return null;
        return (
          <g
            key={edge.id}
            className={'canvas-edge' + (edgeId === edge.id ? ' selected' : '')}
            style={{ color: color(edge.color) || undefined }}
            onPointerDown={(event) => onEdgePointerDown(event, edge)}
          >
            <path className="canvas-edge-hit" d={geometry.path} />
            <path d={geometry.path + geometry.heads} strokeLinecap="round" strokeLinejoin="round" />
            {!!edge.label && (
              <text x={geometry.label.x} y={geometry.label.y} textAnchor="middle">
                {String(edge.label)}
              </text>
            )}
          </g>
        );
      })}
      {wire && origin && <path className="canvas-wire" d={canvasWirePath(origin, wire)} />}
    </svg>
  );
}
