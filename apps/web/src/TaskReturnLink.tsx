import { configuredTaskDocumentHref, configuredTaskReturnHref } from "./document-actions.ts";
import UiIcon from "./UiIcon.tsx";

/** Task resolves both the resource and the accessible tickets for the current viewer. */
export default function TaskReturnLink({ id, ru, kind = "document" }: { id: string; ru: boolean; kind?: "document" | "folder" }) {
  const back = configuredTaskReturnHref();
  const base = configuredTaskDocumentHref(id, kind);
  const related = base ? new URL(base) : null;
  related?.searchParams.set("view", "linked");
  const backLabel = ru ? "Вернуться в YourTask" : "Return to YourTask";
  const label = ru ? "Связанные тикеты" : "Linked tickets";
  return (
    <>
      {back && (
        <a className="document-task-link document-task-back" href={back} rel="noopener noreferrer" title={backLabel} aria-label={backLabel}>
          <span>{backLabel}</span>
        </a>
      )}
      {related && (
        <a className="document-task-link" href={related.href} target="_blank" rel="noopener noreferrer" title={label} aria-label={label}>
          <UiIcon name="diagram" size={17} /><span>{label}</span>
        </a>
      )}
    </>
  );
}
