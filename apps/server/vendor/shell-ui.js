// ../core/dist/index.js
var Html = class {
  value;
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
};
function esc(value) {
  if (value instanceof Html)
    return value.value;
  if (value === null || value === void 0 || value === false)
    return "";
  if (Array.isArray(value))
    return value.map(esc).join("");
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, (character) => entities[character]);
}
function avatarInitials(name, strategy, fallback = "?") {
  const initials = strategy === "compact" ? name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2) : name.trim().split(/\s+/).slice(0, 2).map((word) => strategy === "words-codepoints" ? Array.from(word)[0] : word[0]).join("");
  return initials.toUpperCase() || fallback;
}

// src/shell-ui.ts
var paths = {
  profile: "M20 21a8 8 0 0 0-16 0M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  settings: "M3 6h7m4 0h7M3 12h12m4 0h2M3 18h3m4 0h11M10 3v6m5 0v6m-9 0v6",
  logout: "M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5",
  chevron: "m6 9 6 6 6-6",
  check: "m5 12 5 5 9-10"
};
function renderShellIcon(icon, className = "") {
  return `<svg class="i ${esc(className)}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[icon]}"/></svg>`;
}
function url(value) {
  if (!value) return "";
  try {
    const parsed = new URL(value, "https://shell.invalid/");
    if (["https:", "http:"].includes(parsed.protocol)) return esc(value);
  } catch {
  }
  return "";
}
function translated(copy) {
  return copy ? ` data-ru="${esc(copy.ru)}" data-en="${esc(copy.en)}"` : "";
}
function avatarImage(src, size, fallback) {
  const alt = url(fallback);
  return `<img class="appswitch-logo" alt="" width="${size}" height="${size}" src="${url(src)}"${alt ? ` data-fallback="${alt}"` : ""}>`;
}
var productArtwork = {
  yourspace: '<g transform="rotate(-35 16 16)" stroke-width="1.5"><ellipse cx="16" cy="16" rx="11" ry="5"/><circle cx="16" cy="16" r="6.25" fill="var(--yws-brand-tile,#565449)"/><path d="M27 16A11 5 0 0 1 5 16"/><circle cx="27" cy="16" r="2.4" fill="var(--yws-brand-tile,#565449)"/></g>',
  yourdash: '<path d="M9 23v-7M16 23V9M23 23v-4" stroke-width="2.5"/>',
  yourtask: '<path d="M23.5 17.75v2.75a4 4 0 0 1-4 4h-8a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4h8a4 4 0 0 1 3.35 1.81" stroke-width="1.8"/><path d="m11.5 15.75 3.5 3.5 10-10" stroke-width="2.25"/>',
  yourwiki: '<path d="M6 7h6a4 4 0 0 1 4 4v14a5 5 0 0 0-5-4H6z M26 7h-6a4 4 0 0 0-4 4v14a5 5 0 0 1 5-4h5z" stroke-width="2"/>'
};
function productMark(id, size) {
  const artwork = Object.hasOwn(productArtwork, id) ? productArtwork[id] : void 0;
  return artwork ? `<svg class="appswitch-logo" data-shell-product="${esc(id)}" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="7" fill="var(--yws-brand-tile,#565449)"/><g fill="none" stroke="var(--yws-brand-foreground,#FFFBF4)" stroke-linecap="round" stroke-linejoin="round">${artwork}</g></svg>` : void 0;
}
function renderProductSwitcher(options) {
  const { products, translations } = options;
  const here = products.find((p) => p.id === options.currentId) ?? products[0];
  if (!here) return "";
  const mark = (p, size) => p.markHtml ?? productMark(p.id, size) ?? (url(p.logo) ? avatarImage(p.logo, size, p.fallbackLogo) : renderAvatar({ name: p.name }));
  const rows = products.map((p) => {
    const current = p.id === here.id;
    const link = url(p.href);
    const currentMark = current ? renderShellIcon("check", "appswitch-check") + `<span class="vh"${translated(translations?.currentLabel)}>${esc(options.currentLabel)}</span>` : "";
    return `<li><a class="appswitch-item" data-shell-product-id="${esc(p.id)}"${current ? ' data-shell-current="true"' : ' style="--yws-brand-tile:#565449;--yws-brand-foreground:#FFFBF4"'}${link ? ` href="${link}"` : ' aria-disabled="true"'}${current ? ' aria-current="true"' : ""}>${mark(p, 32)}<span class="appswitch-text"><span class="appswitch-name">${esc(p.name)}</span><span class="appswitch-desc"${translated(p.descriptionTranslations)}>${esc(p.description)}</span></span>${currentMark}</a></li>`;
  }).join("");
  return `<details class="appswitch"${options.id ? ` id="${esc(options.id)}"` : ""}><summary class="appswitch-trigger">${options.triggerMarkHtml ?? mark(here, 28)}<span class="appswitch-current">${esc(here.name)}</span><span class="vh"${translated(translations?.openLabel)}>${esc(options.openLabel)}</span>${renderShellIcon("chevron", "appswitch-chevron")}</summary><div class="appswitch-menu"><p class="appswitch-title" aria-hidden="true"${translated(translations?.label)}>${esc(options.label)}</p><ul>${rows}</ul></div></details>`;
}
function renderTopBar({ label, switcherHtml, endHtml = "" }) {
  return `<nav class="appbar" aria-label="${esc(label)}">${switcherHtml}<div class="appbar-end" data-slot="appbar-end">${endHtml}</div></nav>`;
}
function renderAvatar({ name, initials, src, className = "" }) {
  const source = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(src ?? "") ? esc(src) : url(src);
  const letters = esc(initials ?? avatarInitials(name, "words-codepoints"));
  return `<span class="shell-avatar ${esc(className)}" aria-hidden="true">${source ? `<img src="${source}" alt="">` : letters}</span>`;
}
function actionButton(item) {
  const post = item.method === "post";
  const action = url(item.action);
  const fields = Object.entries(item.fields ?? {}).map(([key, value]) => `<input type="hidden" name="${esc(key)}" value="${esc(value)}">`).join("");
  const button = `<button class="${esc(item.className ?? "shell-profile-item")}" type="${post ? "submit" : "button"}"${post ? action ? "" : " disabled" : ` data-shell-action="${esc(item.action)}"`}>${item.icon ? renderShellIcon(item.icon) : ""}${esc(item.label)}</button>`;
  return post ? `<form method="post" action="${action}">${fields}${button}</form>` : button;
}
function renderLogout(item) {
  return actionButton({ ...item, icon: "logout", action: item.action ?? "logout" });
}
function renderProfileMenu(options) {
  const rows = options.items.map((item) => item.href === void 0 ? actionButton(item) : `<a class="shell-profile-item" href="${url(item.href) || "#"}">${item.icon ? renderShellIcon(item.icon) : ""}${esc(item.label)}</a>`).join("");
  return `<details class="shell-profile"${options.id ? ` id="${esc(options.id)}"` : ""}><summary class="shell-profile-trigger" role="button" aria-label="${esc(options.label)}">${options.avatarHtml ?? renderAvatar({ name: options.name ?? "" })}</summary><div class="shell-profile-panel" role="group" aria-label="${esc(options.menuLabel ?? options.label)}">${options.name ? `<strong class="shell-profile-name">${esc(options.name)}</strong>` : ""}${options.subtitle ? `<small class="shell-profile-subtitle">${esc(options.subtitle)}</small>` : ""}${rows}${options.extraHtml ?? ""}</div></details>`;
}
function bind(trigger, panel, details, options) {
  const doc = trigger.ownerDocument;
  const controller = new AbortController();
  const events = { signal: controller.signal };
  let timer;
  let transient = false;
  const open = () => details ? details.open : !panel.hidden;
  const contains = (n) => !!n && (trigger.contains(n) || panel.contains(n));
  const sync = () => {
    trigger.setAttribute("aria-expanded", String(open()));
    if (details?.classList.contains("shell-profile")) panel.hidden = !details.open;
  };
  const setOpen = (value) => {
    const changed = value !== open();
    if (details) details.open = value;
    else {
      panel.hidden = !value;
      panel.classList.toggle("open", value);
    }
    sync();
    if (value && changed) options.onOpen?.();
    if (!value) transient = false;
  };
  sync();
  details?.addEventListener("toggle", sync, events);
  trigger.addEventListener("click", (event) => {
    clearTimeout(timer);
    if (transient) {
      event.preventDefault();
      transient = false;
      return;
    }
    if (!details) setOpen(!open());
  }, events);
  const outside = (e) => {
    if (!contains(e.target)) setOpen(false);
  };
  doc.addEventListener("click", outside, events);
  doc.addEventListener("focusin", outside, events);
  const keydown = (e) => {
    if (e.key === "Escape" && open()) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    if (e.target.closest("input,textarea,select,[contenteditable=true]")) return;
    setOpen(true);
    const items = Array.from(panel.querySelectorAll(options.itemSelector ?? "a[href],button:not(:disabled)")).filter((el) => !el.closest("[hidden], [inert]") && el.getAttribute("aria-disabled") !== "true" && doc.defaultView?.getComputedStyle(el).display !== "none");
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(doc.activeElement);
    let next = (at + 1) % items.length;
    if (e.key === "ArrowUp") next = at <= 0 ? items.length - 1 : at - 1;
    if (e.key === "Home") next = 0;
    if (e.key === "End") next = items.length - 1;
    items[next].focus();
  };
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && transient && !contains(e.target)) keydown(e);
  }, events);
  for (const element of [trigger, panel]) {
    element.addEventListener("keydown", keydown, events);
    if (!options.hover) continue;
    element.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(timer);
      if (!open()) {
        transient = true;
        setOpen(true);
      }
    }, events);
    element.addEventListener("pointerleave", (e) => {
      if (!transient || contains(e.relatedTarget)) return;
      timer = setTimeout(() => {
        if (!contains(doc.activeElement)) setOpen(false);
      }, 160);
    }, events);
  }
  return () => {
    clearTimeout(timer);
    controller.abort();
    if (details) panel.hidden = false;
  };
}
var accentTiles = { blue: "#0C5CAB", olive: "#565449", orange: "#9A4627", purple: "#7147A4", green: "#477B19" };
var siblingAccentSharing = {
  domain: "ageofsilence.net",
  origins: { yourspace: "https://space.ageofsilence.net", yourwiki: "https://wiki.ageofsilence.net", yourtask: "https://taska.ageofsilence.net", yourdash: "https://dash.ageofsilence.net" }
};
function sharingFor(win, configured) {
  if (configured === false) return;
  const config = configured ?? siblingAccentSharing;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(config.domain)) return;
  const origins = /* @__PURE__ */ new Map();
  try {
    for (const [id, value] of Object.entries(config.origins)) {
      if (!Object.hasOwn(productArtwork, id)) return;
      const origin = new URL(value);
      if (origin.protocol !== "https:" || origin.port || origin.username || origin.password || origin.origin !== value || !origin.hostname.endsWith("." + config.domain)) return;
      origins.set(id, origin.origin);
    }
  } catch {
    return;
  }
  if (![...origins.values()].includes(win.location.origin)) return;
  return { domain: config.domain, origins };
}
function syncFavicon(doc, id, color) {
  const mark = productMark(id, 32);
  if (!mark) return;
  const svg = mark.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ').replaceAll("var(--yws-brand-tile,#565449)", color).replaceAll("var(--yws-brand-foreground,#FFFBF4)", "#FFFBF4");
  const href = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  const icon = doc.head.querySelector('link[data-yws-favicon],link[rel="icon"][type="image/svg+xml"]') ?? doc.createElement("link");
  if (icon.getAttribute("href") === href) return;
  icon.rel = "icon";
  icon.type = "image/svg+xml";
  icon.setAttribute("sizes", "any");
  icon.dataset.ywsFavicon = id;
  icon.href = href;
  if (!icon.isConnected) doc.head.append(icon);
}
function decodeChoices(raw) {
  const choices = /* @__PURE__ */ new Map();
  for (const field of raw.split("|")) {
    const [id, value, ...rest] = field.split(":");
    if (!id || !value || rest.length || !Object.hasOwn(productArtwork, id)) continue;
    if (Object.hasOwn(accentTiles, value.replace(/^default\./, ""))) choices.set(id, value);
  }
  return choices;
}
function bindProductFavicon(doc, id) {
  const win = doc.defaultView;
  if (!win || !Object.hasOwn(productArtwork, id)) return () => {
  };
  const update = () => {
    const { ywsAccent, ywsPalette } = doc.documentElement.dataset;
    const palette = [ywsAccent, ywsPalette].find((value) => value && Object.hasOwn(accentTiles, value)) ?? "olive";
    syncFavicon(doc, id, accentTiles[palette]);
  };
  update();
  const observer = new win.MutationObserver(update);
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-yws-accent", "data-yws-palette"] });
  return () => observer.disconnect();
}
function bindProductAccents(details, configured) {
  const doc = details.ownerDocument;
  const win = doc.defaultView;
  if (!win || !details.classList.contains("appswitch")) return () => {
  };
  const sharing = sharingFor(win, configured);
  const currentId = details.querySelector("[data-shell-current]")?.dataset.shellProductId;
  if (!currentId || !Object.hasOwn(productArtwork, currentId)) return () => {
  };
  const validAccent = (value) => value && Object.hasOwn(accentTiles, value) ? value : void 0;
  const root = doc.documentElement;
  const scope = () => root.dataset.ywsAccentScope ?? "";
  const scoped = () => /^[a-f0-9]{32}$/.test(scope());
  const localKey = (id) => "yws.brand." + id + "." + scope();
  const cookieName = () => "yws.accents." + scope();
  const read = () => {
    if (!scoped() || !sharing || sharing.origins.get(currentId) !== win.location.origin) return;
    try {
      const cookies = new Map(doc.cookie.split(";").map((pair) => {
        const i = pair.indexOf("=");
        return [pair.slice(0, i).trim(), pair.slice(i + 1)];
      }));
      const value = cookies.get(cookieName());
      if (value !== void 0) return decodeChoices(value);
      return decodeChoices([...sharing.origins.keys()].map((id) => id + ":" + (cookies.get(localKey(id)) ?? "")).join("|"));
    } catch {
      return;
    }
  };
  const disposeIcon = bindProductFavicon(doc, currentId);
  let loadedScope = "";
  const publish = () => {
    const choices = read();
    if (loadedScope !== scope()) {
      loadedScope = scope();
      const saved = validAccent(choices?.get(currentId));
      if (saved && !root.dataset.ywsAccent) {
        root.dataset.ywsAccent = saved;
        win.dispatchEvent(new win.Event("yws-accent-account"));
      }
    }
    const accent = validAccent(root.dataset.ywsAccent);
    const palette = validAccent(root.dataset.ywsPalette) ?? "olive";
    if (!scoped()) return;
    try {
      win.localStorage.setItem(localKey(currentId), accent ?? palette);
    } catch {
    }
    if (!choices || !sharing) return;
    const value = accent ?? "default." + palette;
    choices.set(currentId, value);
    const encoded = Array.from(choices, ([id, choice]) => id + ":" + choice).join("|");
    const attrs = "; Domain=" + sharing.domain + "; Path=/; Secure; SameSite=Lax";
    try {
      doc.cookie = cookieName() + "=" + encoded + "; Max-Age=31536000" + attrs;
      if (doc.cookie.split(";").some((c) => c.trim() === cookieName() + "=" + encoded)) {
        for (const id of sharing.origins.keys()) {
          if (doc.cookie.includes(localKey(id) + "=")) doc.cookie = localKey(id) + "=; Max-Age=0" + attrs;
        }
      }
    } catch {
    }
  };
  const sync = () => {
    const choices = read();
    for (const row of details.querySelectorAll("[data-shell-product-id]:not([data-shell-current])")) {
      let accent;
      const id = row.dataset.shellProductId ?? "";
      try {
        if (row.hasAttribute("href")) {
          const origin = new URL(row.href).origin;
          if (sharing?.origins.get(id) === origin) accent = validAccent(choices?.get(id)?.replace(/^default\./, ""));
          if (!accent && scoped() && origin === win.location.origin) accent = validAccent(win.localStorage.getItem(localKey(id)) ?? void 0);
        }
      } catch {
      }
      row.style.setProperty("--yws-brand-tile", accentTiles[accent ?? "olive"]);
      row.style.setProperty("--yws-brand-foreground", "#FFFBF4");
    }
  };
  publish();
  sync();
  const observer = new win.MutationObserver(() => {
    publish();
    sync();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-yws-accent", "data-yws-palette", "data-yws-accent-scope"] });
  const controller = new win.AbortController();
  const events = { signal: controller.signal };
  win.addEventListener("storage", sync, events);
  win.addEventListener("focus", sync, events);
  details.addEventListener("toggle", sync, events);
  if ("cookieStore" in win) win.cookieStore?.addEventListener("change", sync, events);
  return () => {
    disposeIcon();
    observer.disconnect();
    controller.abort();
  };
}
function bindShellMenu(details, options = {}) {
  const trigger = details.querySelector(":scope > summary");
  const panel = trigger?.nextElementSibling;
  if (!trigger || !panel) return () => {
  };
  const disposeAccents = bindProductAccents(details, options.accentSharing);
  const dispose = bind(trigger, panel, details, options);
  return () => {
    dispose();
    disposeAccents();
  };
}
function bindPopupMenu(trigger, panel, options = {}) {
  return bind(trigger, panel, void 0, options);
}
var tourKey = (key) => "yws.tour." + key;
function pendingTour(key) {
  try {
    const value = JSON.parse(sessionStorage.getItem(tourKey(key)) || "null");
    if (value && value.path === location.pathname + location.search && Number.isSafeInteger(value.index) && value.until > Date.now()) return value;
  } catch {
  }
}
function hasPendingTour(key) {
  return !!pendingTour(key);
}
var closeActiveTour;
function showProductTour({ language, steps, resumeKey, onFinish }) {
  closeActiveTour?.();
  const ru = language === "ru";
  const dialog = document.createElement("dialog");
  dialog.className = "yws-tour first-visit-tour";
  dialog.lang = language;
  dialog.setAttribute("aria-labelledby", "yws-tour-title");
  dialog.setAttribute("aria-describedby", "yws-tour-copy");
  function make(tag, parent, cls) {
    const node = document.createElement(tag);
    node.className = "yws-tour-" + cls;
    parent.append(node);
    return node;
  }
  const ring = make("div", dialog, "ring");
  ring.setAttribute("aria-hidden", "true");
  const panel = make("div", dialog, "panel");
  const header = make("div", panel, "header");
  const count = make("span", header, "count");
  const progress = make("progress", header, "progress");
  progress.max = steps.length || 1;
  progress.setAttribute("aria-hidden", "true");
  const content = make("div", panel, "content");
  content.setAttribute("aria-live", "polite");
  content.setAttribute("aria-atomic", "true");
  const title = make("h2", content, "title");
  title.id = "yws-tour-title";
  const copy = make("p", content, "copy");
  copy.id = "yws-tour-copy";
  const action = make("button", panel, "action");
  const footer = make("div", panel, "footer");
  const skip = make("button", footer, "skip"), back = make("button", footer, "back"), next = make("button", footer, "next");
  for (const button of [skip, back, next, action]) button.type = "button";
  skip.textContent = ru ? "\u041F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0442\u0443\u0440" : "Skip tour";
  back.textContent = ru ? "\u041D\u0430\u0437\u0430\u0434" : "Back";
  const resume = resumeKey ? pendingTour(resumeKey) : void 0;
  let index = resume?.index ?? 0, disposed = false, cleanup, waiting = false;
  let frame = 0, timer = 0, target = null;
  function reset() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    target = null;
    const fn = cleanup;
    cleanup = void 0;
    fn?.();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    reset();
    window.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", schedule, true);
    if (dialog.open) dialog.close?.();
    dialog.remove();
    if (closeActiveTour === dispose) closeActiveTour = void 0;
  }
  function finish(outcome) {
    if (disposed) return;
    dispose();
    onFinish?.(outcome);
  }
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(position);
  }
  function position() {
    if (!target || disposed) return;
    const r = target.getBoundingClientRect(), w = innerWidth, h = innerHeight;
    const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
    const x = clamp(r.left - 5, 6, w - 12), y = clamp(r.top - 5, 6, h - 12);
    const right = clamp(r.right + 5, x + 6, w - 6), bottom = clamp(r.bottom + 5, y + 6, h - 6);
    Object.assign(ring.style, { left: x + "px", top: y + "px", width: right - x + "px", height: bottom - y + "px" });
    const pw = panel.offsetWidth, ph = panel.offsetHeight;
    let left = (x + right - pw) / 2, top = bottom + 16;
    if (top + ph > h - 12) {
      if (y >= ph + 28) top = y - ph - 16;
      else if (w - right > pw + 28 || x > pw + 28) {
        left = w - right > pw + 28 ? right + 16 : x - pw - 16;
        top = (y + bottom - ph) / 2;
      } else if (y > h - bottom) top = 12;
    }
    panel.style.left = clamp(left, 12, w - pw - 12) + "px";
    panel.style.top = clamp(top, 12, h - ph - 12) + "px";
  }
  function advance(direction) {
    if (waiting || disposed) return;
    if (index + direction >= steps.length) return finish("completed");
    if (index + direction < 0) return;
    index += direction;
    void show(direction);
  }
  async function show(direction) {
    reset();
    waiting = true;
    const step = steps[index];
    if (!step || disposed) return finish("skipped");
    const missing = () => {
      if (disposed) return;
      index += direction;
      if (index < 0 || index >= steps.length) finish("skipped");
      else void show(direction);
    };
    if (step.path && step.path !== location.pathname + location.search) {
      if (!resumeKey || !step.path.startsWith("/") || new URL(step.path, location.href).origin !== location.origin) return missing();
      try {
        sessionStorage.setItem(tourKey(resumeKey), JSON.stringify({ index, direction, path: step.path, until: Date.now() + 6e4 }));
      } catch {
        return missing();
      }
      dispose();
      location.assign(step.path);
      return;
    }
    cleanup = step.cleanup;
    try {
      if (step.prepare) await step.prepare();
    } catch {
      return missing();
    }
    const until = Date.now() + 2e3;
    function find() {
      if (disposed) return;
      const el = typeof step.target === "string" ? Array.from(document.querySelectorAll(step.target)).find(visible) : step.target();
      if (!el || !visible(el)) {
        if (Date.now() >= until) return missing();
        timer = window.setTimeout(find, 60);
        return;
      }
      target = el;
      el.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
      count.textContent = ru ? "\u0428\u0430\u0433 " + (index + 1) + " \u0438\u0437 " + steps.length : "Step " + (index + 1) + " of " + steps.length;
      progress.value = index + 1;
      title.textContent = step.title;
      copy.textContent = step.text;
      action.hidden = !(step.action && step.onAction);
      action.textContent = step.action ?? "";
      back.disabled = index === 0;
      next.textContent = index === steps.length - 1 ? ru ? "\u0417\u0430\u0432\u0435\u0440\u0448\u0438\u0442\u044C" : "Finish" : ru ? "\u0414\u0430\u043B\u0435\u0435" : "Next";
      if (!dialog.isConnected) {
        document.body.append(dialog);
        if (dialog.showModal) dialog.showModal();
        else dialog.open = true;
      }
      panel.scrollTop = 0;
      waiting = false;
      position();
      schedule();
      timer = window.setTimeout(position, 320);
      (direction === -1 && index > 0 ? back : next).focus({ preventScroll: true });
    }
    find();
  }
  function visible(el) {
    return el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  }
  dialog.oncancel = (e) => {
    e.preventDefault();
    finish("skipped");
  };
  skip.onclick = () => finish("skipped");
  back.onclick = () => advance(-1);
  next.onclick = () => advance(1);
  action.onclick = () => {
    if (!waiting) {
      const fn = steps[index].onAction;
      finish("skipped");
      fn?.();
    }
  };
  dialog.onkeydown = (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      advance(e.key === "ArrowRight" ? 1 : -1);
    }
    e.stopPropagation();
  };
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
  closeActiveTour = dispose;
  if (resumeKey) try {
    sessionStorage.removeItem(tourKey(resumeKey));
  } catch {
  }
  void show(resume?.direction === -1 ? -1 : 1);
  return dispose;
}
export {
  bindPopupMenu,
  bindProductFavicon,
  bindShellMenu,
  hasPendingTour,
  renderAvatar,
  renderLogout,
  renderProductSwitcher,
  renderProfileMenu,
  renderShellIcon,
  renderTopBar,
  showProductTour
};
