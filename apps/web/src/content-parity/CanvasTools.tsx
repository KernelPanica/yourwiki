import { useState, type ReactNode } from 'react';
import UiIcon from '../UiIcon.tsx';
import type { GraphItem } from './canvas-model.ts';
import CanvasLink from './CanvasLink.tsx';

const glyphs = {
  cursor: 'M4 3l16 10-7 1-3 7Z',
  type: 'M4 7V4h16v3M12 4v16M8 20h8',
  link: 'M10 14l4-4M7 11l-2 2a4.25 4.25 0 0 0 6 6l2-2M11 7l2-2a4.25 4.25 0 0 1 6 6l-2 2',
  group: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M8 8h8v8H8z',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M9 12h6',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  minus: 'M5 12h14',
  undo: 'M9 5l-6 6 6 6M4 11h10q7 0 7 8',
  redo: 'M15 5l6 6-6 6M20 11H10q-7 0-7 8',
  palette: 'M12 3a9 9 0 1 0 0 18c5 0-2-6 4-6s6-12-4-12ZM7 11h1m2-4h1m4 1h1m-9 7h1',
};
export function Glyph({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      width="20"
      height="20"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}
type Translate = (ru: string, en: string) => string;
export function nodeKind(n: GraphItem, t: Translate) {
  switch (n.type) {
    case 'group':
      return t('Группа', 'Group');
    case 'file':
      return t('Файл', 'File');
    case 'link':
      return t('Ссылка', 'Link');
    default:
      return t('Заметка', 'Note');
  }
}
export function NodeIcon({ node }: { node: GraphItem }) {
  if (node.type === 'link' || node.type === 'group') return <Glyph name={node.type} />;
  return <UiIcon name={node.type === 'file' ? 'document' : 'markdown'} size={18} />;
}
function title(n: GraphItem, t: Translate) {
  return (
    String(n.label || n.text || n.url || n.file || '')
      .trim()
      .split('\n')[0]
      ?.replace(/^#+\s*/, '') || nodeKind(n, t)
  );
}
function NodeButton({
  n,
  t,
  go,
  active,
}: {
  n: GraphItem;
  t: Translate;
  go: (n: GraphItem) => void;
  active?: boolean;
}) {
  return (
    <button type="button" className="canvas-row" aria-pressed={active} onClick={() => go(n)}>
      <NodeIcon node={n} />
      <span>{title(n, t)}</span>
    </button>
  );
}
export function Navigator({
  nodes,
  t,
  go,
  close,
  selected,
}: {
  nodes: GraphItem[];
  t: Translate;
  go: (n: GraphItem) => void;
  close: () => void;
  selected: string[];
}) {
  const [query, search] = useState('');
  const matches = nodes.filter((n) =>
    [n.label, n.text, n.file, n.url].some((v) =>
      String(v ?? '')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ),
  );
  return (
    <aside className="canvas-pane canvas-nav" aria-label={t('Объекты холста', 'Canvas objects')}>
      <div className="canvas-line">
        <strong>{t('Объекты', 'Objects')}</strong>
        <button aria-label={t('Закрыть список', 'Close list')} onClick={close}>
          <UiIcon name="close" />
        </button>
      </div>
      <input
        type="search"
        aria-label={t('Поиск объектов', 'Find objects')}
        placeholder={t('Найти на холсте', 'Search canvas')}
        value={query}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && matches[0]) go(matches[0]);
        }}
      />
      {matches.length ? (
        matches.map((n) => <NodeButton key={n.id} n={n} t={t} go={go} active={selected.includes(n.id!)} />)
      ) : (
        <p>{t('Нет объектов', 'No objects')}</p>
      )}
      <details className="canvas-help">
        <summary>{t('Горячие клавиши', 'Keyboard shortcuts')}</summary>
        <p>
          {t(
            'Пробел и перетаскивание перемещают холст. Shift и щелчок добавляют карточку к выделению.',
            'Hold Space and drag to pan. Shift-click to add a card to the selection.',
          )}
        </p>
        <p>
          {t(
            'Shift + 1 показывает весь холст, Shift + 2 — выделенные карточки.',
            'Shift + 1 fits the canvas. Shift + 2 fits the selection.',
          )}
        </p>
      </details>
    </aside>
  );
}
export function Inspector({
  node,
  t,
  links,
  go,
  close,
  patch,
  remove,
  colors,
}: {
  node: GraphItem;
  t: Translate;
  links: GraphItem[];
  go: (n: GraphItem) => void;
  close: () => void;
  patch: (value: Record<string, string>) => void;
  remove: () => void;
  colors: ReactNode;
}) {
  const field = node.type === 'text' ? 'text' : node.type === 'link' ? 'url' : node.type === 'file' ? 'file' : 'label';
  const value = String(node[field] ?? '');
  return (
    <aside
      className="canvas-pane canvas-inspector"
      aria-label={t('Редактор карточки', 'Card editor')}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') close();
      }}
    >
      <div className="canvas-line">
        <strong>{nodeKind(node, t)}</strong>
        <button onClick={close} aria-label={t('Закрыть редактор', 'Close editor')}>
          <UiIcon name="close" />
        </button>
      </div>
      {(field === 'url' || field === 'file') && (
        <label>
          {t('Название', 'Title')}
          <input value={String(node.label ?? '')} onChange={(e) => patch({ label: e.target.value })} />
        </label>
      )}
      <label>
        {field === 'text'
          ? t('Текст карточки', 'Card text')
          : field === 'url'
            ? t('Адрес ссылки', 'Link address')
            : field === 'file'
              ? t('Файл или путь', 'File or path')
              : t('Название группы', 'Group name')}
        <textarea
          autoFocus={window.innerWidth > 700}
          rows={field === 'text' ? 7 : 2}
          value={value}
          onChange={(e) => patch({ [field]: e.target.value })}
        />
      </label>
      {field === 'url' && value && (
        <CanvasLink
          href={value}
          fallback={
            <span role="alert">
              {t('Укажите полный адрес http:// или https://', 'Enter a full http:// or https:// address')}
            </span>
          }
        >
          {t('Открыть ссылку', 'Open link')} <UiIcon name="external" size={16} />
        </CanvasLink>
      )}
      <div className="canvas-colors">{colors}</div>
      <div className="canvas-line">
        <button className="canvas-primary" onClick={close}>
          {t('Готово', 'Done')}
        </button>
        <button aria-label={t('Удалить', 'Delete selected')} onClick={remove}>
          <UiIcon name="trash" />
        </button>
      </div>
      {links.length > 0 && (
        <div className="canvas-related">
          <strong>{t('Связи', 'Connections')}</strong>
          {links.map((n) => (
            <NodeButton key={n.id} n={n} t={t} go={go} />
          ))}
        </div>
      )}
    </aside>
  );
}
