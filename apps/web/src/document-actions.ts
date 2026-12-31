export type DocumentIntent = "info" | "rename" | "edit";
export function consumeDocumentIntent(intent: DocumentIntent) {
  if (location.hash !== "#wiki-action=" + intent) return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}
type ResourceKind = "document" | "folder";
export function taskDocumentHref(base: string, wikiOrigin: string, id: string, kind: ResourceKind = "document") {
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
      new URL((kind === "folder" ? "/folders/" : "/documents/") + encodeURIComponent(id), wikiOrigin).href,
    );
    return task.href;
  } catch {
    return null;
  }
}
function configuredTask() {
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
  return item.href;
}

export function configuredTaskDocumentHref(id: string, kind: ResourceKind = "document") {
  const base = configuredTask();
  return base ? taskDocumentHref(base, location.origin, id, kind) : null;
}

declare const __YOURWIKI_PREVIOUS_TASK_ORIGIN__: string;
declare const __YOURWIKI_CURRENT_TASK_ORIGIN__: string;
const previousTaskOrigin =
  typeof __YOURWIKI_PREVIOUS_TASK_ORIGIN__ === "string" ? __YOURWIKI_PREVIOUS_TASK_ORIGIN__ : "";
const currentTaskOrigin =
  typeof __YOURWIKI_CURRENT_TASK_ORIGIN__ === "string" ? __YOURWIKI_CURRENT_TASK_ORIGIN__ : "";

/** A saved link can name the old installation. Navigation always uses the current directory origin. */
export function taskReturnHref(base: string, query: string, previous = previousTaskOrigin, current = currentTaskOrigin) {
  try {
    const raw = new URLSearchParams(query).get("task-return");
    if (!raw || !taskDocumentHref(base, "https://wiki.invalid", "validation")) return null;
    const configured = new URL(base);
    const target = new URL(raw);
    const moved = previous && configured.origin === current && target.protocol === "https:" && target.origin === previous;
    if (
      (target.origin !== configured.origin && !moved) ||
      target.username || target.password ||
      (target.search && !/^\?tab=(?:comments|history|relations|attachments)$/.test(target.search)) ||
      (target.hash && !/^#(?:new-comment|reply|relations|comment-[a-zA-Z0-9_-]{1,100})$/.test(target.hash)) ||
      !/^\/tickets\/[A-Za-z0-9_-]{1,100}$/.test(target.pathname)
    ) return null;
    return new URL(target.pathname + target.search + target.hash, configured.origin).href;
  } catch {
    return null;
  }
}
export function configuredTaskReturnHref(query=location.search) {
 const base = configuredTask();
 if (!base) return null;
 const setting=(name:string)=>document.querySelector<HTMLMetaElement>('meta[name="yourwiki-'+name+'-task-origin"]')?.content;
 return taskReturnHref(base,query,setting('previous')??previousTaskOrigin,setting('current')??currentTaskOrigin);
}
