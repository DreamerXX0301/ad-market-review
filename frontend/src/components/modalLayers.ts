type Layer = { id: string; parent: string | null };

/** Let the message expire on time without moving a pressed control before its native click. */
export function keepModalToastSpace(slot: HTMLElement) {
  const dialog = slot.parentElement;
  if (!dialog) return;
  let clear: (() => void) | undefined;
  function hold(event: PointerEvent | KeyboardEvent) {
    if (!slot.firstElementChild) return;
    if (
      "pointerId" in event
        ? !event.isPrimary || event.button !== 0
        : event.repeat || (event.key !== " " && event.key !== "Enter")
    )
      return;
    clear?.();
    const id = "pointerId" in event ? event.pointerId : event.key;
    const pending = new AbortController();
    const options = { capture: true, signal: pending.signal };
    let frame = 0;
    slot.style.minHeight = slot.getBoundingClientRect().height + "px";
    slot.style.display = "block";
    function reset() {
      pending.abort();
      cancelAnimationFrame(frame);
      slot.style.minHeight = "";
      slot.style.display = "";
      clear = undefined;
    }
    function release(e: PointerEvent | KeyboardEvent) {
      if (("pointerId" in e ? e.pointerId : e.key) !== id) return;
      pending.abort();
      frame = requestAnimationFrame(reset);
    }
    clear = reset;
    if ("pointerId" in event) {
      window.addEventListener("pointerup", release, options);
      window.addEventListener("pointercancel", release, options);
    } else window.addEventListener("keyup", release, options);
    window.addEventListener("blur", reset, { signal: pending.signal });
  }
  const capture = { capture: true };
  dialog.addEventListener("pointerdown", hold, capture);
  dialog.addEventListener("keydown", hold, capture);
  return () => {
    dialog.removeEventListener("pointerdown", hold, capture);
    dialog.removeEventListener("keydown", hold, capture);
    clear?.();
  };
}

export function createModalLayers() {
  const layers: Layer[] = [];
  const listeners = new Set<() => void>();
  const eventLayers = new WeakMap<object, string | null>();
  const top = () => layers.at(-1)?.id ?? null;
  const notify = () => listeners.forEach((listener) => listener());
  function descendsFrom(layer: Layer, parent: string) {
    const seen = new Set<string>();
    let current = layer.parent;
    while (current && !seen.has(current)) {
      if (current === parent) return true;
      seen.add(current);
      current = layers.find((entry) => entry.id === current)?.parent ?? null;
    }
    return false;
  }
  return {
    top,
    has: (id: string) => layers.some((layer) => layer.id === id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    register(id: string, parent: string | null = null) {
      const existing = layers.findIndex((layer) => layer.id === id);
      if (existing >= 0) layers.splice(existing, 1);
      const entry = { id, parent };
      // React may mount a nested child's effect before its parent.
      // A parent must still sit below every already registered descendant.
      const descendant = layers.findIndex((layer) => descendsFrom(layer, id));
      layers.splice(descendant < 0 ? layers.length : descendant, 0, entry);
      notify();
      return () => {
        const index = layers.indexOf(entry);
        if (index >= 0) {
          layers.splice(index, 1);
          notify();
        }
      };
    },
    isTopForEvent(id: string | null, event: object) {
      // Removing a child synchronously must not make the same Escape eligible
      // to close its parent later in that event's listener sequence.
      if (!eventLayers.has(event)) eventLayers.set(event, top());
      return eventLayers.get(event) === id;
    },
  };
}

export const modalLayers = createModalLayers();

// Keyboard shortcuts belong to the enclosing dialog, or to the page/drawer
// when there is no dialog. Capture and bubble must see the same owner.
export function ownsModalShortcut(root: HTMLElement | null, e: KeyboardEvent) {
  return (
    !!root &&
    !e.defaultPrevented &&
    !e.repeat &&
    !e.isComposing &&
    e.keyCode !== 229 &&
    modalLayers.isTopForEvent(
      root.closest<HTMLElement>("[data-modal-layer]")?.dataset.modalLayer ??
        null,
      e,
    )
  );
}

export function canRestoreModalFocus(
  target: HTMLElement | null,
  activeLayer: HTMLElement | null = null,
) {
  return (
    !!target &&
    target.isConnected &&
    typeof target.focus === "function" &&
    !target.closest('[hidden], [inert], [aria-hidden="true"], :disabled') &&
    target.getClientRects().length > 0 &&
    getComputedStyle(target).visibility === "visible" &&
    (!activeLayer || activeLayer.contains(target))
  );
}

const tabbableSelector = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "iframe",
  "summary",
  "[tabindex]",
  '[contenteditable]:not([contenteditable="false"])',
  "audio[controls]",
  "video[controls]",
].join(",");

function visibleTabStop(node: HTMLElement) {
  return (
    node.tabIndex >= 0 &&
    !node.matches(":disabled") &&
    canRestoreModalFocus(node)
  );
}

export function modalContains(
  root: HTMLElement,
  layer: string | null,
  target: EventTarget | null,
) {
  return (
    target instanceof Element &&
    (root.contains(target) ||
      target.closest<HTMLElement>("[data-modal-portal-owner]")?.dataset
        .modalPortalOwner === layer)
  );
}

export function modalTabStops(
  root: HTMLElement,
  layer: string | null,
): HTMLElement[] {
  const controls = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>(tabbableSelector)].filter(
      visibleTabStop,
    );
  const nodes = controls(root);
  for (const portal of document.querySelectorAll<HTMLElement>(
    "[data-modal-portal-owner]",
  )) {
    if (portal.dataset.modalPortalOwner !== layer || root.contains(portal))
      continue;
    const anchor = nodes.findIndex(
      (node) => node.id === portal.dataset.modalPortalAnchor,
    );
    nodes.splice(
      anchor < 0 ? nodes.length : anchor + 1,
      0,
      ...controls(portal),
    );
  }
  return nodes.filter((node) => {
    if (
      !(node instanceof HTMLInputElement) ||
      node.type !== "radio" ||
      !node.name
    )
      return true;
    const peers = nodes.filter(
      (candidate): candidate is HTMLInputElement =>
        candidate instanceof HTMLInputElement &&
        candidate.type === "radio" &&
        candidate.name === node.name &&
        candidate.form === node.form,
    );
    return node === (peers.find((peer) => peer.checked) ?? peers[0]);
  });
}
