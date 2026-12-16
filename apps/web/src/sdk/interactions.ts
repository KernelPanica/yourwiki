const tabbable = 'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]';

interface DialogOptions {
  initialFocus?: HTMLElement | null;
  requestClose: () => void;
}

interface DialogStack {
  items: HTMLElement[];
  overflow: string;
}

const stacks = new WeakMap<Document, DialogStack>();

/** Mount a modal, keeping focus and Escape in the topmost dialog. */
export function mountDialog(element: HTMLElement, {initialFocus, requestClose}: DialogOptions): () => void {
  const document = element.ownerDocument;
  const previous = document.activeElement as HTMLElement | null;
  let stack = stacks.get(document);
  if (!stack) {
    stack = {items: [], overflow: document.body.style.overflow};
    stacks.set(document, stack);
    document.body.style.overflow = 'hidden';
  }
  const {items, overflow} = stack;
  const native = element.tagName === 'DIALOG' ? element as HTMLDialogElement : null;
  if (native && !native.open) {
    if (typeof native.showModal === 'function') native.showModal();
    else native.open = true;
  }
  items.push(element);

  function candidates() {
    return Array.from(element.querySelectorAll<HTMLElement>(tabbable)).filter(node => {
      if (node.tabIndex < 0 || node.matches(':disabled') || node.closest('[hidden],[inert]')) return false;
      const style = document.defaultView?.getComputedStyle(node);
      return style?.visibility !== 'hidden' && style?.display !== 'none';
    });
  }

  function focusInitial() {
    (initialFocus ?? element.querySelector<HTMLElement>('[autofocus]') ?? candidates()[0] ?? element).focus();
  }

  if (initialFocus || !element.contains(previous)) focusInitial();

  function cancel(event: Event) {
    event.preventDefault();
    if (items.at(-1) === element) requestClose();
  }

  function keydown(event: KeyboardEvent) {
    if (items.at(-1) !== element || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      cancel(event);
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = candidates();
    const first = controls[0], last = controls.at(-1);
    const current = controls.indexOf(document.activeElement as HTMLElement);
    if (!first || !last || current < 0 || (event.shiftKey ? current === 0 : current === controls.length - 1)) {
      event.preventDefault();
      (event.shiftKey ? last ?? element : first ?? element).focus();
    }
  }

  function retainFocus(event: FocusEvent) {
    if (items.at(-1) === element && !element.contains(event.target as Node)) focusInitial();
  }

  document.addEventListener('keydown', keydown);
  document.addEventListener('focusin', retainFocus);
  native?.addEventListener('cancel', cancel);
  return () => {
    document.removeEventListener('keydown', keydown);
    document.removeEventListener('focusin', retainFocus);
    native?.removeEventListener('cancel', cancel);
    const top = items.at(-1) === element;
    items.splice(items.lastIndexOf(element), 1);
    if (native?.open) {
      if (typeof native.close === 'function') native.close();
      else native.open = false;
    }
    if (!items.length) {
      document.body.style.overflow = overflow;
      stacks.delete(document);
    }
    if (top && previous?.isConnected && !element.contains(previous)) previous.focus();
  };
}

/** A synchronous lock for operations that span a render or network request. */
export function submissionGuard() {
  let active = false;
  return {
    get busy() { return active; },
    async run<T>(submit: () => Promise<T>): Promise<T | undefined> {
      if (active) return undefined;
      active = true;
      try {
        return await submit();
      } finally {
        active = false;
      }
    },
  };
}

/** Error messages interrupt, progress and completed actions use the polite status role. */
export function noticeRole(tone: string): 'alert' | 'status' {
  return tone === 'error' ? 'alert' : 'status';
}
