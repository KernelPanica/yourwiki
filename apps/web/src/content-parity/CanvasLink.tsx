import type { ReactNode } from 'react';
import { canvasLinkTarget } from './canvas-links.ts';
import { requestNavigation } from '../navigation-guard.ts';

export type CanvasLinkProps = { href: string; children?: ReactNode; className?: string; fallback?: ReactNode };

/** Native anchors retain keyboard activation and modifier-click navigation. */
export default function CanvasLink({ href, children, className, fallback }: CanvasLinkProps) {
  const target = canvasLinkTarget(href);
  if (!target) return <>{fallback !== undefined ? fallback : (children ?? href)}</>;
  return (
    <a
      className={className}
      href={target.href}
      title={target.href}
      target={target.external ? '_blank' : undefined}
      rel={target.external ? 'noopener noreferrer' : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (
          target.external ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        // The app router accepts document paths; full URLs with query/hash use its editor departure guard.
        if (/[?#]/.test(target.href)) void requestNavigation(() => window.location.assign(target.href));
        else window.dispatchEvent(new CustomEvent('yourwiki:navigate', { detail: target.href }));
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      {children ?? href}
    </a>
  );
}
