import UiIcon from '../UiIcon.tsx';
import { createPortal } from 'react-dom';
import CanvasMarkdown from './CanvasMarkdown.tsx';
import { useEffect, useMemo, useRef, useState, type PointerEvent as PE, type CSSProperties } from 'react';
import GraphPresence, { type Selection } from './GraphPresence.tsx';
import {
  canvasSnapshot,
  canvasItems,
  editCanvas,
  addCanvasItem,
  updateCanvasItem,
  removeCanvasItems,
  coordinate,
  type GraphItem,
} from './canvas-model.ts';
import { bounds, canvasPoint, fitCanvas, duplicateCanvasSelection, type CanvasView } from './canvas-geometry.ts';
import './canvas-editor.css';
type Props = {
  source: string;
  onChange: (source: string) => void;
  writable: boolean;
  documentId: string;
  csrf: string;
  language?: string;
  onUndo?: () => void;
  onRedo?: () => void;
  canEdit?: boolean;
  onRequestEdit?: () => void;
};
const colors = ['', '1', '2', '3', '4', '5', '6'],
  palette: Record<string, string> = {
    '1': '#e36b78',
    '2': '#e6a05b',
    '3': '#d4bd52',
    '4': '#65b486',
    '5': '#65aac8',
    '6': '#ad88dc',
  };
const color = (v: unknown) => palette[String(v)] ?? (/^#[a-f\d]{6}$/i.test(String(v)) ? String(v) : '');
import CanvasEdges from './CanvasEdges.tsx';
import { Glyph, Inspector, Navigator, NodeIcon, nodeKind } from './CanvasTools.tsx';
import CanvasLink from './CanvasLink.tsx';
import { documentHref } from './canvas-links.ts';
import './canvas-workspace.css';
export default function CanvasEditor({
  source,
  onChange,
  writable,
  documentId,
  csrf,
  language,
  onUndo,
  onRedo,
  canEdit,
  onRequestEdit,
}: Props) {
  const ru = (language ?? navigator.language).startsWith('ru'),
    t = (r: string, e: string) => (ru ? r : e),
    stage = useRef<HTMLDivElement>(null),
    [view, setView] = useState<CanvasView>({ x: 60, y: 60, zoom: 1 }),
    [selected, setSelected] = useState<string[]>([]),
    [edgeId, setEdgeId] = useState(''),
    [edgeMenu, setEdgeMenu] = useState<{ left: number; top: number } | null>(null),
    menu = useRef<HTMLDivElement | null>(null),
    [edit, setEdit] = useState(''),
    [preview, setPreview] = useState<string | null>(null),
    [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null),
    [wire, setWire] = useState<{ from: string; side: string; x: number; y: number } | null>(null),
    [hand, setHand] = useState(false);
  const manual = useRef(false),
    mobilePanel = useRef(false);
  const [nav, setNav] = useState(false),
    [paint, setPaint] = useState(false),
    [connectFrom, setConnectFrom] = useState('');

  const presence = useRef<Selection>({ nodeIds: [] }),
    space = useRef(false),
    pinching = useRef(false),
    latest = useRef(source);
  latest.current = source;
  presence.current.nodeIds = selected;
  const graph = useMemo(() => {
      try {
        return canvasSnapshot(preview ?? source);
      } catch {
        return null;
      }
    }, [source, preview]),
    nodes = graph ? canvasItems(graph, 'nodes') : [],
    edges = graph ? canvasItems(graph, 'edges') : [],
    active = nodes.find((n) => n.id === selected[0]),
    edge = edges.find((n) => n.id === edgeId);
  const current = useRef({ nodes, edges, view, writable });
  current.current = { nodes, edges, view, writable };
  const editing = writable && edit ? nodes.find((n) => n.id === edit) : undefined;
  mobilePanel.current = !!editing;
  const narrow = () => !!stage.current && stage.current.closest('.canvas-editor')!.clientWidth < 1080;
  function focusNode(node: GraphItem) {
    const el = stage.current;
    if (!el) return;
    const b = bounds([node]);
    setView((v) => ({
      ...v,
      x: el.clientWidth / 2 - ((b.left + b.right) * v.zoom) / 2,
      y:
        el.clientHeight * (el.clientWidth < 720 && mobilePanel.current ? 0.29 : 0.5) -
        ((b.top + b.bottom) * v.zoom) / 2,
    }));
  }
  function navigate(node: GraphItem) {
    setEdgeId('');
    setSelected([node.id!]);
    setPaint(false);
    if (connectFrom && node.id !== connectFrom && writable) {
      connect(connectFrom, node.id!);
      setConnectFrom('');
    }
    if (editing) setEdit(node.id!);
    if (narrow()) setNav(false);
    focusNode(node);
  }
  useEffect(() => {
    setPaint(false);
    setConnectFrom('');
  }, [selected, edgeId, writable]);
  useEffect(() => {
    if (edit && !editing) setEdit('');
  }, [edit, editing]);

  useEffect(() => {
    if (!edgeMenu) return;
    const outside = (e: PointerEvent) => {
        if (!menu.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.canvas-edge')) {
          setEdgeMenu(null);
          setEdgeId('');
        }
      },
      key = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.stopImmediatePropagation();
          setEdgeMenu(null);
          setEdgeId('');
          stage.current?.focus();
        }
      };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key, true);
    };
  }, [edgeMenu]);
  function mutate(action: Parameters<typeof editCanvas>[1]) {
    if (writable) onChange(editCanvas(latest.current, action));
  }
  function zoomBy(factor: number) {
    manual.current = true;
    const el = stage.current;
    if (!el) return;
    const p = { x: el.clientWidth / 2, y: el.clientHeight / 2 };
    setView((v) => {
      const at = canvasPoint(p, v),
        zoom = Math.max(0.05, Math.min(4, v.zoom * factor));
      return { zoom, x: p.x - at.x * zoom, y: p.y - at.y * zoom };
    });
  }
  function fit(selection = false) {
    manual.current = selection;
    const el = stage.current;
    if (el)
      setView(
        fitCanvas(selection ? nodes.filter((n) => selected.includes(n.id!)) : nodes, el.clientWidth, el.clientHeight),
      );
  }

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let width = 0,
      height = 0;
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      if (!width || (!manual.current && w >= 650)) {
        const items = current.current.nodes;
        const rail = el.closest('.canvas-editor')?.querySelector('.canvas-nav') && w >= 650 ? 64 : 0;
        const initial = fitCanvas(items, w - rail, h);
        initial.x += rail;
        if (initial.zoom > 1.12) {
          initial.x = w / 2 + ((initial.x - w / 2) * 1.12) / initial.zoom;
          initial.y = h / 2 + ((initial.y - h / 2) * 1.12) / initial.zoom;
          initial.zoom = 1.12;
        }
        if (w < 650 && items.length && initial.zoom < 0.85) {
          const first = items.find((n) => n.type === 'text') ?? items[0],
            b = bounds([first]);
          const zoom = Math.min(1, Math.max(0.5, (w - 32) / (b.right - b.left)));
          setView({ zoom, x: w / 2 - ((b.left + b.right) * zoom) / 2, y: h / 2 - ((b.top + b.bottom) * zoom) / 2 });
        } else setView(initial);
      } else {
        const dx = (w - width) / 2,
          dy = (h - height) / 2;
        setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      }
      width = w;
      height = h;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [documentId, !!graph]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      manual.current = true;
      e.preventDefault();
      const r = el.getBoundingClientRect(),
        p = { x: e.clientX - r.left, y: e.clientY - r.top };
      setView((v) => {
        if (e.ctrlKey || e.metaKey) {
          const world = canvasPoint(p, v),
            zoom = Math.min(4, Math.max(0.05, v.zoom * Math.exp(-e.deltaY * 0.005)));
          return { zoom, x: p.x - world.x * zoom, y: p.y - world.y * zoom };
        }
        return { ...v, x: v.x - e.deltaX - (e.shiftKey ? e.deltaY : 0), y: v.y - (e.shiftKey ? 0 : e.deltaY) };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let initial: { distance: number; world: { x: number; y: number }; zoom: number } | null = null;
    const measure = (e: TouchEvent) => {
      const a = e.touches[0],
        b = e.touches[1],
        r = el.getBoundingClientRect();
      return {
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        center: { x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top },
      };
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const m = measure(e),
        v = current.current.view;
      initial = { distance: Math.max(1, m.distance), world: canvasPoint(m.center, v), zoom: v.zoom };
      pinching.current = true;
      setPreview(null);
      setWire(null);
      setBox(null);
    };
    const move = (e: TouchEvent) => {
      if (!initial || e.touches.length !== 2) return;
      e.preventDefault();
      manual.current = true;
      const m = measure(e),
        zoom = Math.min(4, Math.max(0.05, (initial.zoom * m.distance) / initial.distance));
      setView({ zoom, x: m.center.x - initial.world.x * zoom, y: m.center.y - initial.world.y * zoom });
    };
    const end = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        initial = null;
        pinching.current = false;
      }
    };
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, []);
  useEffect(() => {
    if (!writable) {
      setEdit('');
      setPreview(null);
      setWire(null);
    }
  }, [writable]);
  function add(type: 'text' | 'group' | 'link', position?: { x: number; y: number }) {
    if (!writable) return;
    setHand(false);
    const el = stage.current,
      p = position ?? canvasPoint({ x: (el?.clientWidth ?? 800) / 2, y: (el?.clientHeight ?? 600) / 2 }, view),
      id = crypto.randomUUID();
    mutate((s) =>
      addCanvasItem(s, 'nodes', {
        id,
        type,
        x: Math.round(p.x - (position ? 0 : type === 'group' ? 250 : 140)),
        y: Math.round(p.y - (position ? 0 : type === 'group' ? 180 : 90)),
        width: type === 'group' ? 500 : 280,
        height: type === 'group' ? 360 : 180,
        [type === 'text' ? 'text' : type === 'group' ? 'label' : 'url']: type === 'group' ? t('Группа', 'Group') : '',
      }),
    );
    setSelected([id]);
    setEdgeId('');
    setEdit(id);
    if (narrow()) setNav(false);
    mobilePanel.current = true;
    focusNode({
      x: p.x - (position ? 0 : type === 'group' ? 250 : 140),
      y: p.y - (position ? 0 : type === 'group' ? 180 : 90),
      width: type === 'group' ? 500 : 280,
      height: type === 'group' ? 360 : 180,
    });
  }
  function remove() {
    mutate((s) => removeCanvasItems(s, new Set([...selected, ...(edgeId ? [edgeId] : [])])));
    setSelected([]);
    setEdgeId('');
    setEdgeMenu(null);
    setEdit('');
  }
  function duplicate() {
    if (!writable) return;
    const value = duplicateCanvasSelection(latest.current, selected);
    onChange(value.source);
    setSelected(value.ids);
  }
  function finishEdit() {
    setEdit('');
  }
  function startEdit(n: GraphItem) {
    if (!writable) {
      if (!canEdit) return;
      onRequestEdit?.();
    }
    setEdgeId('');
    setEdit(n.id!);
    setSelected([n.id!]);
    if (narrow()) setNav(false);
    mobilePanel.current = true;
    focusNode(n);
  }
  function group() {
    if (!selected.length) return add('group');
    const b = bounds(nodes.filter((n) => selected.includes(n.id!))),
      id = crypto.randomUUID();
    mutate((s) =>
      addCanvasItem(s, 'nodes', {
        id,
        type: 'group',
        label: t('Группа', 'Group'),
        x: b.left - 30,
        y: b.top - 50,
        width: b.right - b.left + 60,
        height: b.bottom - b.top + 80,
      }),
    );
    setSelected([id]);
  }
  function connect(a: string, b: string, side?: string, to?: string) {
    mutate((s) =>
      addCanvasItem(s, 'edges', {
        id: crypto.randomUUID(),
        fromNode: a,
        toNode: b,
        fromSide: side,
        toSide: to,
        toEnd: 'arrow',
      }),
    );
  }
  function align(axis: 'x' | 'y') {
    const items = nodes.filter((n) => selected.includes(n.id!));
    const value = Math.min(...items.map((n) => coordinate(n[axis], 0)));
    mutate((s) => items.forEach((n) => updateCanvasItem(s, 'nodes', n.id!, { [axis]: value })));
  }
  function key(event: React.KeyboardEvent) {
    if ((event.target as HTMLElement).closest('textarea,input,select,a,button')) return;
    if (event.code === 'Space') {
      event.preventDefault();
      space.current = true;
    }
    if (event.key === 'Escape') {
      setEdit('');
      setSelected([]);
      setEdgeId('');
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
      event.preventDefault();
      setSelected(nodes.map((n) => n.id!));
    }
    if (event.shiftKey && (event.key === '!' || event.code === 'Digit1')) {
      event.preventDefault();
      fit();
    }
    if (event.shiftKey && (event.key === '@' || event.code === 'Digit2')) {
      event.preventDefault();
      fit(true);
    }
    if (!writable) return;
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.shiftKey || event.key.toLowerCase() === 'y') onRedo?.();
      else onUndo?.();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'd') {
      event.preventDefault();
      duplicate();
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove();
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const delta = event.shiftKey ? 20 : 5;
      mutate((s) =>
        nodes
          .filter((n) => selected.includes(n.id!))
          .forEach((n) =>
            updateCanvasItem(s, 'nodes', n.id!, {
              x: coordinate(n.x, 0) + (event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0),
              y: coordinate(n.y, 0) + (event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0),
            }),
          ),
      );
    }
  }
  function gesture(event: PE, mode: 'pan' | 'box' | 'move' | 'resize' | 'wire', node?: GraphItem, side = 'right') {
    if ((event.button !== 0 && event.button !== 1) || (mode !== 'pan' && mode !== 'box' && !writable)) return;
    event.preventDefault();
    event.stopPropagation();
    const el = stage.current!,
      capture = event.currentTarget as HTMLElement;
    el.focus();
    finishEdit();
    const start = { x: event.clientX, y: event.clientY },
      rect = el.getBoundingClientRect(),
      initial = latest.current,
      v = { ...view },
      origin = canvasPoint({ x: start.x - rect.left, y: start.y - rect.top }, v);
    let next = initial,
      moved = false,
      ids = selected.includes(node?.id ?? '') ? selected : node ? [node.id!] : [];
    if (mode === 'move' && node) {
      if (event.shiftKey) {
        setSelected(selected.includes(node.id!) ? selected.filter((id) => id !== node.id) : [...selected, node.id!]);
        return;
      }
      setSelected(ids);
      setEdgeId('');
      if (node.type === 'group') {
        const b = bounds([node]);
        ids = [
          ...new Set([
            ...ids,
            ...nodes
              .filter(
                (n) =>
                  coordinate(n.x, 0) >= b.left &&
                  coordinate(n.y, 0) >= b.top &&
                  coordinate(n.x, 0) + coordinate(n.width, 280, 80, 10000) <= b.right &&
                  coordinate(n.y, 0) + coordinate(n.height, 180, 60, 10000) <= b.bottom,
              )
              .map((n) => n.id!),
          ]),
        ];
      }
    }
    if (mode === 'wire' && node) setWire({ from: node.id!, side, x: origin.x, y: origin.y });
    capture.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId || pinching.current) return;
      const dx = (e.clientX - start.x) / v.zoom,
        dy = (e.clientY - start.y) / v.zoom;
      moved = moved || Math.abs(dx) + Math.abs(dy) > 3;
      const p = canvasPoint({ x: e.clientX - rect.left, y: e.clientY - rect.top }, v);
      if (mode === 'pan') manual.current = true;
      if (mode === 'pan') setView({ ...v, x: v.x + e.clientX - start.x, y: v.y + e.clientY - start.y });
      if (mode === 'box')
        setBox({
          x: Math.min(origin.x, p.x),
          y: Math.min(origin.y, p.y),
          w: Math.abs(p.x - origin.x),
          h: Math.abs(p.y - origin.y),
        });
      if (mode === 'wire' && node) setWire({ from: node.id!, side, x: p.x, y: p.y });
      if (mode === 'move' || mode === 'resize') {
        next = editCanvas(initial, (s) => {
          for (const n of canvasItems(s, 'nodes'))
            if (ids.includes(n.id!))
              updateCanvasItem(
                s,
                'nodes',
                n.id!,
                mode === 'move'
                  ? { x: Math.round(coordinate(n.x, 0) + dx), y: Math.round(coordinate(n.y, 0) + dy) }
                  : {
                      width: Math.round(Math.max(120, coordinate(n.width, 280) + dx)),
                      height: Math.round(Math.max(80, coordinate(n.height, 180) + dy)),
                    },
              );
        });
        setPreview(next);
      }
    };
    const end = (e: PointerEvent, cancel = false) => {
      if (e.pointerId !== event.pointerId) return;
      capture.removeEventListener('pointermove', move);
      capture.removeEventListener('pointerup', up);
      capture.removeEventListener('pointercancel', abort);
      capture.removeEventListener('lostpointercapture', abort);
      if (capture.hasPointerCapture(event.pointerId)) capture.releasePointerCapture(event.pointerId);
      setPreview(null);
      setBox(null);
      setWire(null);
      if (cancel || pinching.current || (!current.current.writable && mode !== 'pan' && mode !== 'box')) return;
      if (latest.current !== initial && (mode === 'move' || mode === 'resize')) return;
      if ((mode === 'move' || mode === 'resize') && moved) onChange(next);
      if (mode === 'box') {
        const p = canvasPoint({ x: e.clientX - rect.left, y: e.clientY - rect.top }, v),
          b = {
            left: Math.min(origin.x, p.x),
            right: Math.max(origin.x, p.x),
            top: Math.min(origin.y, p.y),
            bottom: Math.max(origin.y, p.y),
          };
        setSelected(
          nodes
            .filter(
              (n) =>
                coordinate(n.x, 0) >= b.left &&
                coordinate(n.y, 0) >= b.top &&
                coordinate(n.x, 0) + coordinate(n.width, 280, 80, 10000) <= b.right &&
                coordinate(n.y, 0) + coordinate(n.height, 180, 60, 10000) <= b.bottom,
            )
            .map((n) => n.id!),
        );
        setEdgeId('');
      }
      if (mode === 'wire' && node) {
        const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node-id]');
        if (target && target.dataset.nodeId !== node.id)
          connect(node.id!, target.dataset.nodeId!, side, target.dataset.side);
      }
    };
    const up = (e: PointerEvent) => end(e),
      abort = (e: PointerEvent) => end(e, true);
    capture.addEventListener('pointermove', move);
    capture.addEventListener('pointerup', up);
    capture.addEventListener('pointercancel', abort);
    capture.addEventListener('lostpointercapture', abort);
  }
  if (!graph)
    return (
      <p role="alert">
        {t('Не удалось прочитать холст. Исходный файл сохранён.', 'Cannot read canvas. The source file is preserved.')}
      </p>
    );
  const swatches = (
    <>
      {colors.map((c) => (
        <button
          key={c}
          className="canvas-swatch"
          aria-label={t('Цвет ', 'Color ') + (c || t('по умолчанию', 'default'))}
          style={{ background: color(c) || 'var(--surface)' }}
          onClick={() =>
            mutate((s) => {
              if (edge) updateCanvasItem(s, 'edges', edge.id!, { color: c });
              else selected.forEach((id) => updateCanvasItem(s, 'nodes', id, { color: c }));
            })
          }
        />
      ))}
    </>
  );
  const pos = active && selected.length === 1 && !paint ? bounds([active]) : null;
  const pinned =
    pos && stage.current && stage.current.clientWidth > 800
      ? {
          left: Math.max(
            145,
            Math.min(stage.current.clientWidth - 145, view.x + ((pos.left + pos.right) * view.zoom) / 2),
          ),
          top: Math.max(8, Math.min(stage.current.clientHeight - 132, view.y + pos.top * view.zoom - 68)),
        }
      : undefined;
  const selectionToolbar =
    writable && !editing && (selected.length > 0 || edge) ? (
      <div className="canvas-selection" style={pinned} role="toolbar" aria-label={t('Выделение', 'Selection')}>
        {active && selected.length === 1 && (
          <>
            <button
              className="canvas-primary"
              aria-label={t('Изменить', 'Edit card')}
              title={t('Изменить', 'Edit card')}
              onClick={() => startEdit(active)}
            >
              <UiIcon name="edit" />
              <span>{t('Изменить', 'Edit card')}</span>
            </button>
            <button
              aria-pressed={!!connectFrom}
              aria-label={t('Связать', 'Connect')}
              title={t('Связать', 'Connect')}
              onClick={() => {
                setConnectFrom(connectFrom ? '' : active.id!);
                setHand(false);
              }}
            >
              <Glyph name="link" />
            </button>
          </>
        )}
        {active && (
          <button aria-label={t('Дублировать', 'Duplicate')} title={t('Дублировать', 'Duplicate')} onClick={duplicate}>
            <Glyph name="copy" />
          </button>
        )}
        {selected.length > 1 && (
          <>
            <button onClick={group}>{t('Сгруппировать', 'Group selection')}</button>
            <button onClick={() => align('x')}>{t('По левому краю', 'Align left')}</button>
            <button onClick={() => align('y')}>{t('По верхнему краю', 'Align top')}</button>
            {selected.length === 2 && (
              <button onClick={() => connect(selected[0], selected[1])}>
                {t('Соединить', 'Connect selected cards')}
              </button>
            )}
          </>
        )}
        {edge ? (
          swatches
        ) : (
          <>
            <button
              aria-expanded={paint}
              aria-label={t('Цвет', 'Color')}
              title={t('Цвет', 'Color')}
              onClick={() => setPaint(!paint)}
            >
              <Glyph name="palette" />
            </button>
            {paint && <div className="canvas-colors">{swatches}</div>}
          </>
        )}
        {edge && (
          <>
            <input
              aria-label={t('Подпись соединения', 'Connection label')}
              value={String(edge.label ?? '')}
              onChange={(e) => mutate((s) => updateCanvasItem(s, 'edges', edge.id!, { label: e.target.value }))}
            />
            <select
              aria-label={t('Направление', 'Direction')}
              value={edge.toEnd === 'none' ? 'none' : edge.fromEnd === 'arrow' ? 'both' : 'one'}
              onChange={(e) =>
                mutate((s) =>
                  updateCanvasItem(s, 'edges', edge.id!, {
                    fromEnd: e.target.value === 'both' ? 'arrow' : 'none',
                    toEnd: e.target.value === 'none' ? 'none' : 'arrow',
                  }),
                )
              }
            >
              <option value="one">→</option>
              <option value="both">↔</option>
              <option value="none">—</option>
            </select>
          </>
        )}
        <button title={t('Удалить', 'Delete selected')} aria-label={t('Удалить', 'Delete selected')} onClick={remove}>
          <UiIcon name="trash" />
        </button>
      </div>
    ) : null;
  const toggleNav = () => {
    setNav(!nav);
    if (narrow()) finishEdit();
  };
  return (
    <div
      className="canvas-editor"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (edit) finishEdit();
          else if (paint) setPaint(false);
          else if (connectFrom) setConnectFrom('');
          else setNav(false);
        }
      }}
    >
      {nav && <Navigator nodes={nodes} selected={selected} t={t} close={() => setNav(false)} go={navigate} />}
      <div className="canvas-desk">
        <div className="canvas-toolbar" role="toolbar" aria-label={t('Инструменты холста', 'Canvas tools')}>
          <button
            aria-pressed={!hand}
            aria-label={t('Выбрать', 'Select')}
            title={t('Выбрать', 'Select')}
            onClick={() => setHand(false)}
          >
            <Glyph name="cursor" />
          </button>
          <button
            aria-pressed={hand}
            aria-label={t('Перемещение', 'Pan')}
            title={t('Перемещение', 'Pan')}
            onClick={() => setHand(!hand)}
          >
            <UiIcon name="hand" />
          </button>
          {writable && (
            <>
              <button
                aria-label={t('Текстовая карточка', 'Text card')}
                title={t('Текстовая карточка', 'Text card')}
                onClick={() => add('text')}
              >
                <Glyph name="type" />
                <span>{t('Текст', 'Text')}</span>
              </button>
              <button aria-label={t('Ссылка', 'Link')} title={t('Ссылка', 'Link')} onClick={() => add('link')}>
                <Glyph name="link" />
                <span>{t('Ссылка', 'Link')}</span>
              </button>
              <button aria-label={t('Группа', 'Group')} title={t('Группа', 'Group')} onClick={group}>
                <Glyph name="group" />
                <span>{t('Группа', 'Group')}</span>
              </button>
            </>
          )}
        </div>
        <div className="canvas-objects">
          <button
            aria-expanded={nav}
            onClick={toggleNav}
            aria-label={t('Объекты холста', 'Canvas objects')}
            title={t('Объекты холста', 'Canvas objects')}
          >
            <Glyph name="list" />
            <span>{t('Объекты', 'Objects')}</span>
          </button>
        </div>
        <div className="canvas-zoom">
          <button aria-label={t('Уменьшить', 'Zoom out')} onClick={() => zoomBy(1 / 1.2)}>
            <Glyph name="minus" />
          </button>
          <output>{Math.round(view.zoom * 100)}%</output>
          <button aria-label={t('Увеличить', 'Zoom in')} onClick={() => zoomBy(1.2)}>
            <UiIcon name="plus" />
          </button>
          <button title={t('Вписать', 'Fit')} aria-label={t('Вписать', 'Fit')} onClick={() => fit()}>
            <Glyph name="fit" />
          </button>
        </div>
        {connectFrom && (
          <div className="canvas-connect" role="status">
            {t('Выберите вторую карточку', 'Select another card')}
          </div>
        )}

        <div
          className={'canvas-stage' + (hand ? ' is-hand' : '')}
          ref={stage}
          tabIndex={0}
          aria-label={t('Рабочая область холста', 'Canvas workspace')}
          onPointerDownCapture={(e) => {
            if ((e.button === 1 || space.current) && !(e.target as Element).closest('a,button,input,textarea'))
              gesture(e, 'pan');
          }}
          onAuxClick={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
          onKeyDown={key}
          onKeyUp={(e) => {
            if (e.code === 'Space') space.current = false;
          }}
          onBlur={() => (space.current = false)}
          onPointerDown={(e) => {
            if (
              e.button === 1 ||
              space.current ||
              hand ||
              (e.pointerType === 'touch' && !(e.target as Element).closest('[data-node-id],.canvas-edge'))
            )
              gesture(e, 'pan');
            else if (!(e.target as HTMLElement).closest('[data-node-id],.canvas-edge')) gesture(e, 'box');
          }}
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('[data-node-id],.canvas-edge')) {
              const r = e.currentTarget.getBoundingClientRect();
              add('text', canvasPoint({ x: e.clientX - r.left, y: e.clientY - r.top }, view));
            }
          }}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            presence.current.pointer = canvasPoint({ x: e.clientX - r.left, y: e.clientY - r.top }, view);
          }}
          onPointerLeave={() => (presence.current.pointer = null)}
        >
          <div className="canvas-world" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})` }}>
            <GraphPresence documentId={documentId} csrf={csrf} selection={presence} />
            <CanvasEdges
              nodes={nodes}
              edges={edges}
              edgeId={edgeId}
              wire={wire}
              color={color}
              onEdgePointerDown={(ev, e) => {
                finishEdit();
                if (ev.button !== 0) return;
                ev.stopPropagation();
                setEdgeId(e.id!);
                setSelected([]);
                setEdgeMenu({
                  left: Math.max(12, Math.min(ev.clientX + 12, innerWidth - 328)),
                  top: Math.max(12, Math.min(ev.clientY + 12, innerHeight - 340)),
                });
              }}
            />
            {nodes.map((n, i) => (
              <article
                key={n.id}
                data-node-id={n.id}
                data-type={String(n.type)}
                className={
                  'canvas-card graph-node' +
                  (selected.includes(n.id!) ? ' selected' : '') +
                  (n.type === 'group' ? ' canvas-group' : '')
                }
                aria-label={String(
                  n.type === 'text' ? n.text || t('Карточка', 'Card') : (n.label ?? n.url ?? n.file ?? n.type),
                )}
                aria-selected={selected.includes(n.id!)}
                style={
                  {
                    left: coordinate(n.x, 0),
                    top: coordinate(n.y, 0),
                    width: coordinate(n.width, 280, 80, 10000),
                    height: coordinate(n.height, 180, 60, 10000),
                    zIndex: n.type === 'group' ? 0 : i + 2,
                    '--card-color': color(n.color) || undefined,
                  } as CSSProperties
                }
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).closest('textarea,input,a,button')) return;
                  if (connectFrom) {
                    e.stopPropagation();
                    navigate(n);
                    return;
                  }
                  if (hand || space.current || e.button === 1) gesture(e, 'pan');
                  else if (writable) gesture(e, 'move', n);
                  else setSelected([n.id!]);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!(e.target as HTMLElement).closest('a,button')) startEdit(n);
                }}
              >
                <div className="canvas-card-kind">
                  <NodeIcon node={n} />
                  {nodeKind(n, t)}
                </div>
                <div className="canvas-card-content">
                  {n.type === 'text' ? (
                    <CanvasMarkdown text={String(n.text ?? '')} />
                  ) : (
                    String(n.label || n.url || n.file || nodeKind(n, t))
                  )}
                </div>
                {(n.type === 'link' || n.type === 'file') && (
                  <CanvasLink
                    className="graph-node-link"
                    href={
                      n.type === 'link'
                        ? String(n.url ?? '')
                        : (documentHref(String(n.file ?? '')) ?? String(n.file ?? ''))
                    }
                    fallback={null}
                  >
                    {n.type === 'link' ? t('Открыть ссылку', 'Open link') : t('Открыть файл', 'Open file')}{' '}
                    <UiIcon name="external" size={16} />
                  </CanvasLink>
                )}
                {writable && edit !== n.id && (
                  <>
                    {['top', 'right', 'bottom', 'left'].map((side) => (
                      <button
                        key={side}
                        data-node-id={n.id}
                        data-side={side}
                        className={'canvas-port port-' + side}
                        aria-label={t('Связать: ', 'Connect: ') + side}
                        onPointerDown={(e) => gesture(e, 'wire', n, side)}
                      />
                    ))}
                    <button
                      className="canvas-resize"
                      aria-label={t('Изменить размер', 'Resize card')}
                      onPointerDown={(e) => gesture(e, 'resize', n)}
                    >
                      ◢
                    </button>
                  </>
                )}
              </article>
            ))}
            {box && <div className="canvas-marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
          </div>
          {!nodes.length && (
            <div className="canvas-empty">
              <strong>{t('Пространство для ваших идей', 'Space for your ideas')}</strong>
              <p>
                {writable
                  ? t(
                      'Двойной клик — новая карточка. Соединяйте идеи, перетаскивая точки на краях.',
                      'Double-click to add a card. Drag the dots on card edges to connect ideas.',
                    )
                  : t('На холсте пока нет карточек.', 'This canvas has no cards yet.')}
              </p>
            </div>
          )}
        </div>
        {edge && edgeMenu
          ? createPortal(
              <div
                ref={menu}
                className="canvas-edge-menu"
                role="dialog"
                aria-modal="false"
                aria-label={t('Настройки связи', 'Connection settings')}
                style={{ position: 'fixed', left: edgeMenu.left, top: edgeMenu.top }}
              >
                <header>
                  <strong>{t('Настройки связи', 'Connection settings')}</strong>
                  <button
                    type="button"
                    aria-label={t('Закрыть настройки связи', 'Close connection settings')}
                    onClick={() => {
                      setEdgeId('');
                      setEdgeMenu(null);
                    }}
                  >
                    <UiIcon name="close" />
                  </button>
                </header>
                {selectionToolbar}
              </div>,
              document.body,
            )
          : selectionToolbar}
      </div>
      {editing && (
        <Inspector
          key={editing.id}
          node={editing}
          t={t}
          go={navigate}
          close={finishEdit}
          colors={swatches}
          remove={remove}
          links={nodes.filter((n) =>
            edges.some(
              (e) =>
                (e.fromNode === editing.id && e.toNode === n.id) || (e.toNode === editing.id && e.fromNode === n.id),
            ),
          )}
          patch={(patch) => mutate((s) => updateCanvasItem(s, 'nodes', editing.id!, patch))}
        />
      )}
    </div>
  );
}
