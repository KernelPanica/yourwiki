import { Fragment, type ReactNode } from 'react';
import CanvasLink from './CanvasLink.tsx';

/** Render a small safe Markdown subset without HTML injection or remote embeds. Source remains unchanged. */
function inline(text: string): ReactNode[] {
  return text
    .split(
      /(!?\[[^\]]+\]\([^\s)]+\)|\[\[(?:resource:)?[A-Za-z0-9_.:-]+(?:\|[^\]]+)?\]\]|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g,
    )
    .map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith('`') && part.endsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
      if (part.startsWith('*') && part.endsWith('*')) return <em key={i}>{part.slice(1, -1)}</em>;
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (link)
        return (
          <CanvasLink key={i} href={link[2]} fallback={part}>
            {link[1]}
          </CanvasLink>
        );
      const reference = /^\[\[(?:resource:)?([A-Za-z0-9_.:-]+)(?:\|([^\]]+))?\]\]$/.exec(part);
      if (reference)
        return (
          <CanvasLink key={i} href={'/documents/' + encodeURIComponent(reference[1])} fallback={part}>
            {reference[2] ?? reference[1]}
          </CanvasLink>
        );
      return <Fragment key={i}>{part}</Fragment>;
    });
}
export default function CanvasMarkdown({ text }: { text: string }) {
  let fenced = false;
  return (
    <>
      {text.split('\n').map((line, i) => {
        if (line.startsWith('```')) {
          fenced = !fenced;
          return null;
        }
        if (fenced) return <pre key={i}>{line || ' '}</pre>;
        const h = /^(#{1,6})\s+(.*)$/.exec(line);
        if (h)
          return (
            <div key={i} className={'canvas-md-heading level-' + h[1].length}>
              {inline(h[2])}
            </div>
          );
        if (line.startsWith('> ')) return <blockquote key={i}>{inline(line.slice(2))}</blockquote>;
        if (/^[-*] /.test(line))
          return (
            <div key={i} className="canvas-md-list">
              • {inline(line.slice(2))}
            </div>
          );
        return <div key={i}>{line ? inline(line) : null}</div>;
      })}
    </>
  );
}
