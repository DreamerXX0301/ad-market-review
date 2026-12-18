import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const compile = (source) =>
  ts
    .transpileModule(source, {
      fileName: "modal.tsx",
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replaceAll(
      '"react/jsx-runtime"',
      JSON.stringify(import.meta.resolve("react/jsx-runtime")),
    );
const helpers = encode(
  compile(
    await fs.readFile(new URL("./modalLayers.ts", import.meta.url), "utf8"),
  ),
);
const source = await fs.readFile(new URL("./UI.tsx", import.meta.url), "utf8");
const modal = source.slice(
  source.indexOf("export function Modal("),
  source.indexOf("export type Column ="),
);
const slots = [];
let cursor = 0,
  dirty = false,
  layoutEffects = [],
  effects = [],
  frames = [],
  hosts = [],
  drawer = null,
  focusTarget = null;
const events = new Map();
const keyHandlers = new Set();
globalThis.HTMLElement = class {};
globalThis.Element = globalThis.HTMLElement;
globalThis.HTMLInputElement = class extends HTMLElement {};
globalThis.getComputedStyle = () => ({ visibility: "visible" });
const same = (a, b) =>
  a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
function element(name, attrs = {}) {
  return Object.assign(new globalThis.HTMLElement(), {
    name,
    isConnected: true,
    dataset: { modalLayer: attrs["data-modal-layer"] },
    focus() {
      focusTarget = this;
      globalThis.document.activeElement = this;
    },
    closest() {
      return attrs.inert || attrs["aria-hidden"] || attrs.disabled ? {} : null;
    },
    getClientRects() {
      return attrs.inert ? [] : [{}];
    },
    querySelectorAll() {
      return [];
    },
    contains(target) {
      return target === this || target?.scope === this;
    },
    getAttribute() {
      return null;
    },
    removeAttribute() {},
    setAttribute() {},
  });
}
const opener = element("alert list button"),
  main = element("main");
globalThis.document = {
  activeElement: opener,
  body: element("body"),
  querySelector(selector) {
    return selector === ".stock-drawer"
      ? drawer
      : selector === "main"
        ? main
        : null;
  },
  querySelectorAll() {
    return hosts;
  },
  addEventListener(type, fn) {
    if (type === "keydown") keyHandlers.add(fn);
  },
  removeEventListener(type, fn) {
    if (type === "keydown") keyHandlers.delete(fn);
  },
};
globalThis.window = {
  addEventListener(type, fn) {
    if (!events.has(type)) events.set(type, new Set());
    events.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    events.get(type)?.delete(fn);
  },
};
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
const placement = {
  slot: null,
  setSlot(node) {
    placement.slot = node;
  },
};
globalThis.__modalHandoffHooks = {
  useContext: (context) => (context === "message-slot" ? placement : null),
  useId: () => "reminder-modal",
  useRef(value) {
    const i = cursor++;
    return (slots[i] ??= { value: { current: value } }).value;
  },
  useState(initial) {
    const i = cursor++;
    const slot = (slots[i] ??= {
      value: typeof initial === "function" ? initial() : initial,
    });
    return [
      slot.value,
      (next) => {
        const value = typeof next === "function" ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          dirty = true;
        }
      },
    ];
  },
  useLayoutEffect(callback, deps) {
    globalThis.__modalHandoffHooks.useEffect(callback, deps, layoutEffects);
  },
  useEffect(callback, deps, queue = effects) {
    const i = cursor++;
    if (!slots[i] || !same(slots[i].deps, deps)) {
      const previous = slots[i];
      slots[i] = { deps, cleanup: previous?.cleanup };
      queue.push(() => {
        slots[i].cleanup?.();
        slots[i].cleanup = callback();
      });
    }
  },
};
const prelude = `import {modalLayers,canRestoreModalFocus,modalContains,modalTabStops} from ${JSON.stringify(helpers)};const {useContext,useId,useRef,useState,useEffect,useLayoutEffect}=globalThis.__modalHandoffHooks;const usePageActive=()=>globalThis.__modalWorkspaceActive;const ModalParentContext={Provider:()=>null};const X=()=>null;const STOCK_DRAWER_VISIBILITY_EVENT="workbench-stock-drawer-visibility";export const activeLayer=modalLayers.top;`;
globalThis.__modalWorkspaceActive = true;
const message = source.slice(
  source.indexOf("function keepDialogFocus("),
  source.indexOf("export const STOCK_DRAWER_VISIBILITY_EVENT"),
);
const renderer = `
  const ToastSlot = "message-slot", CheckCircle2 = "check", XCircle = "error";
`;
const { Modal, activeLayer, Toast } = await import(
  encode(compile(prelude + renderer + message + modal))
);
let closeCount = 0;
const props = {
  title: "划线提醒",
  escapeUnderStock: true,
  onClose: () => closeCount++,
};
function attach(node) {
  if (!node || typeof node !== "object") return;
  if (typeof node.type === "string" && node.props.ref) {
    const host = element(node.type, node.props);
    if (typeof node.props.ref === "function") node.props.ref(host);
    else node.props.ref.current = host;
    if (node.props["data-modal-layer"]) hosts.push(host);
  }
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children])
    attach(child);
}
function render(beforePaint) {
  let tree;
  let n = 0;
  do {
    dirty = false;
    cursor = 0;
    hosts = [];
    placement.slot = null;
    tree = Modal(props);
    attach(tree);
    for (const effect of layoutEffects.splice(0)) effect();
    if (n === 0) beforePaint?.(tree.props.children.props.children);
    for (const effect of effects.splice(0)) effect();
    assert.ok(++n < 12);
  } while (dirty);
  const dialog = tree.props.children.props.children;
  assert.equal(
    !!placement.slot,
    dialog.props["aria-modal"] === true,
    "only the current interactive dialog can receive a message",
  );
  return tree.props.children;
}
let dismissed = 0;
const toast = (kind) =>
  Toast({
    createPortal: (notice, slot) => ({ notice, slot }),
    kind,
    message: "确认消息",
    dismiss: () => dismissed++,
  });
assert.equal(toast("success").props.className, "toast success");
let backdrop = render();
assert.notEqual(backdrop.props.style?.display, "none");
assert.equal(activeLayer(), "reminder-modal");
assert.ok(placement.slot);
for (const kind of ["success", "error"]) {
  const { notice, slot } = toast(kind);
  assert.equal(slot, placement.slot);
  const [, text, close] = notice.props.children;
  assert.equal(text.props.children, "确认消息");
  assert.equal(text.props.role, kind === "error" ? "alert" : "status");
  assert.equal(text.props.tabIndex, kind === "error" ? 0 : undefined);
  assert.equal(close.props.type, "button");
  close.props.onClick();
}
assert.equal(dismissed, 2);
assert.equal(closeCount, 0, "message dismissal cannot close the dialog");
globalThis.__modalWorkspaceActive = false;
backdrop = render();
assert.equal(
  activeLayer(),
  null,
  "a retained but hidden route cannot own modal keyboard handling",
);
assert.equal(backdrop.props.children.props.inert, true);
opener.focus();
for (const fn of frames.splice(0)) fn();
assert.equal(
  focusTarget,
  opener,
  "hiding a route must leave the current page focus alone",
);
globalThis.__modalWorkspaceActive = true;
backdrop = render();
assert.equal(
  activeLayer(),
  "reminder-modal",
  "returning registers the same retained modal",
);
drawer = element("stock drawer");
for (const fn of events.get("workbench-stock-drawer-visibility"))
  fn({ detail: { open: true } });
backdrop = render();
assert.equal(
  backdrop.props.hidden,
  true,
  "a suspended modal must leave the visual layer as well as the accessibility layer",
);
assert.equal(
  backdrop.props.style?.display,
  "none",
  "display:flex stylesheet must not override the hidden handoff backdrop",
);
const suspendedModal = backdrop.props.children;
assert.equal(toast("error").props.className, "toast error");
assert.equal(suspendedModal.props.inert, true);
assert.equal(
  activeLayer(),
  null,
  "a suspended parent cannot block drawer focus or Escape",
);
assert.equal(keyHandlers.size, 0);
// Returning from a protected-stock preview reveals the preserved dialog with a working close button.
drawer = null;
for (const fn of events.get("workbench-stock-drawer-visibility"))
  fn({ detail: { open: false } });
backdrop = render();
assert.notEqual(backdrop.props.style?.display, "none");
const modalClose =
  backdrop.props.children.props.children[0].props.children.find(
    (child) => child?.props?.["aria-label"] === "关闭",
  );
assert.ok(modalClose);
modalClose.props.onClick();
assert.equal(closeCount, 1);
const background = {
  target: backdrop,
  currentTarget: backdrop,
  nativeEvent: {},
  preventDefault() {
    this.defaultPrevented = true;
  },
};
backdrop.props.onMouseDown({ ...background, target: modalClose });
assert.equal(closeCount, 1);
backdrop.props.onMouseDown(background);
assert.equal(closeCount, 2);
assert.ok(
  background.defaultPrevented,
  "the backdrop must not blur restored focus",
);
// A close-and-open-chart handoff must not restore focus to the list behind the drawer.
drawer = element("new stock drawer");
const drawerClose = element("drawer close");
drawerClose.scope = drawer;
drawerClose.focus();
for (const slot of slots) slot?.cleanup?.();
hosts = [];
for (const fn of frames.splice(0)) fn();
assert.equal(
  focusTarget,
  drawerClose,
  "modal cleanup cannot steal focus behind the newly opened stock drawer",
);
// A chart child is already in the DOM on the first commit. The Escape
// handler must work before aria-modal is published on the next render.
const { ownsModalShortcut } = await import(helpers);
props.escapeUnderStock = false;
props.title = "测试指标依据";
drawerClose.tabIndex = 0;
drawerClose.matches = () => false;
drawer.querySelectorAll = () => [drawerClose];
for (const detached of [false, true]) {
  slots.length = 0;
  const metric = element("current summary metric");
  metric.scope = drawer;
  metric.closest = (selector) => (selector === ".stock-drawer" ? drawer : null);
  metric.focus();
  const previous = closeCount;
  render((first) => {
    assert.equal(first.props["aria-modal"], undefined);
    const escape = {
      key: "Escape",
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
    };
    assert.equal(ownsModalShortcut(drawer, escape), false);
    for (const handler of keyHandlers) {
      handler({ ...escape, repeat: true });
      handler({ ...escape, isComposing: true });
      handler({ ...escape, keyCode: 229 });
      assert.equal(closeCount, previous);
      handler(escape);
    }
    assert.equal(closeCount, previous + 1);
    assert.ok(escape.defaultPrevented && escape.stopped);
  });
  metric.isConnected = !detached;
  for (const slot of slots) slot?.cleanup?.();
  hosts = [];
  document.body.focus();
  await Promise.resolve();
  assert.equal(
    focusTarget,
    detached ? drawerClose : metric,
    "restore before the next Tab",
  );
  drawerClose.focus();
  for (const fn of frames.splice(0)) fn();
  assert.equal(
    focusTarget,
    drawerClose,
    "a delayed callback must not undo a later Tab",
  );
  assert.equal(
    ownsModalShortcut(drawer, { key: "Escape", repeat: true }),
    false,
  );
  assert.equal(ownsModalShortcut(drawer, { key: "Escape" }), true);
}
slots.length = 0;
props.closeDisabled = true;
const protectedCount = closeCount;
render();
assert.equal(
  focusTarget,
  hosts[0],
  "a disabled close button leaves focus on the dialog",
);
for (const handler of keyHandlers)
  handler({
    key: "Escape",
    preventDefault() {},
    stopImmediatePropagation() {},
  });
assert.equal(closeCount, protectedCount);
for (const slot of slots) slot?.cleanup?.();
assert.equal(keyHandlers.size, 0);
delete globalThis.__modalHandoffHooks;
delete globalThis.__modalWorkspaceActive;
console.log(
  "modal stock handoff: suspended backdrop hidden, returning dialog closes and navigation focus remains inside drawer passed",
);
