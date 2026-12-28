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

/** Only the configured Task origin and a plain immutable ticket route are valid. */
export function taskReturnHref(base:string,query:string) {
 try {
  const configured=new URL(base),raw=new URLSearchParams(query).get("task-return");
  if(!raw)return null;const target=new URL(raw);
  if(!taskDocumentHref(base,"https://wiki.invalid","validation")||target.origin!==configured.origin||target.username||target.password||target.search||target.hash||!/^\/tickets\/[A-Za-z0-9_-]{1,100}$/.test(target.pathname))return null;
  return target.href;
 }catch{return null;}
}
export function configuredTaskReturnHref(query=location.search) {
 const item=document.querySelector<HTMLAnchorElement>('.appswitch-item[data-shell-product-id="yourtask"][href]');
 if(!item||item.hidden||item.getAttribute("aria-disabled")==="true"||item.getAttribute("aria-hidden")==="true"||item.closest("li[hidden]"))return null;
 return taskReturnHref(item.href,query);
}
