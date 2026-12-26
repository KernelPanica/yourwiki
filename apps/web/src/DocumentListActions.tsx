import { useEffect, useState } from "react";
import UiIcon from "./UiIcon.tsx";
import { pinKey, readPins } from "./WikiNavigation.tsx";
import {
  configuredTaskDocumentHref,
  type DocumentIntent,
} from "./document-actions.ts";
import { sessionSnapshot } from "./session-fence.ts";

export default function DocumentListActions({
  item,
  userId,
}: {
  item: { id: string; title: string; format?: string; canWrite?: boolean };
  userId?: string | undefined;
}) {
  const ru = document.documentElement.lang === "ru";
  const [pins, setPins] = useState(() => (userId ? readPins(userId) : []));
  useEffect(() => {
    const update = () => setPins(userId ? readPins(userId) : []);
    const storage = (event: StorageEvent) => {
      if (userId && (event.key === pinKey(userId) || event.key === null))
        update();
    };
    update();
    window.addEventListener("yourwiki:pins", update);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener("yourwiki:pins", update);
      window.removeEventListener("storage", storage);
    };
  }, [userId]);
  const href = "/documents/" + encodeURIComponent(item.id);
  const task = configuredTaskDocumentHref(item.id);
  const intent = (action: DocumentIntent) => href + "#wiki-action=" + action;
  function togglePin() {
    if (!userId || sessionSnapshot().blocked) return;
    const current = readPins(userId);
    const next = current.includes(item.id)
      ? current.filter((id) => id !== item.id)
      : [...current, item.id].slice(-200);
    setPins(next);
    try {
      localStorage.setItem(pinKey(userId), JSON.stringify(next));
    } catch {}
    window.dispatchEvent(new CustomEvent("yourwiki:pins", { detail: userId }));
  }
  return (
    <>
      <a href={href}>
        <UiIcon name="external" />
        {ru ? "Открыть" : "Open"}
      </a>
      {item.canWrite &&
        ["md", "markdown", "txt", "text"].includes(item.format ?? "") && (
          <a href={intent("edit")}>
            <UiIcon name="edit" />
            {ru ? "Открыть в редакторе" : "Open in editor"}
          </a>
        )}
      {item.canWrite && (
        <a href={intent("rename")}>
          <UiIcon name="edit" />
          {ru ? "Переименовать" : "Rename"}
        </a>
      )}
      {task && (
        <a
          className="file-tree-task-link"
          href={task}
          target="_blank"
          rel="noopener noreferrer"
        >
          <UiIcon name="external" />
          {ru ? "Связать с задачей" : "Link to task"}
        </a>
      )}
      <a href={intent("info")}>
        <UiIcon name="info" />
        {ru ? "Информация о файле" : "File information"}
      </a>
      {userId && (
        <button type="button" onClick={togglePin}>
          <UiIcon name="plus" />
          {pins.includes(item.id)
            ? ru
              ? "Открепить у себя"
              : "Unpin for me"
            : ru
              ? "Закрепить у себя"
              : "Pin for me"}
        </button>
      )}
    </>
  );
}
