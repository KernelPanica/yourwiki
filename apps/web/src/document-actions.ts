export type DocumentIntent = "info" | "rename" | "edit";
export function consumeDocumentIntent(intent: DocumentIntent) {
  if (location.hash !== "#wiki-action=" + intent) return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}
export function taskDocumentHref(base: string, wikiOrigin: string, id: string) {
  try {
    const task = new URL(base);
    if (
      task.username ||
      task.password ||
      !["https:", "http:"].includes(task.protocol)
    )
      return null;
    if (
      task.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(task.hostname)
    )
      return null;
    task.pathname = task.pathname.replace(/\/$/, "") + "/link-document";
    task.search = "";
    task.hash = "";
    task.searchParams.set(
      "url",
      new URL("/documents/" + encodeURIComponent(id), wikiOrigin).href,
    );
    return task.href;
  } catch {
    return null;
  }
}
export function configuredTaskDocumentHref(id: string) {
  const item = document.querySelector<HTMLAnchorElement>(
    '.appswitch-item[data-shell-product-id="yourtask"][href]',
  );
  if (
    !item ||
    item.hidden ||
    item.getAttribute("aria-disabled") === "true" ||
    item.getAttribute("aria-hidden") === "true" ||
    item.closest("li[hidden]")
  )
    return null;
  return taskDocumentHref(item.href, location.origin, id);
}
