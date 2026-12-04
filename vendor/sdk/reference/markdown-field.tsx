import type { ReactNode } from "react";
import { MarkdownEditor } from "@yourworkspace/markdown-editor";
import "@yourworkspace/markdown-editor/styles.css";

export function DescriptionField({ value, update, renderPreview, save }: {
  value: string;
  update: (next: string) => void;
  renderPreview: (source: string) => ReactNode;
  save: () => void;
}) {
  return <MarkdownEditor language="ru" source={value} onChange={update}
    onSave={save} initialTab="split" renderPreview={renderPreview} />;
}
