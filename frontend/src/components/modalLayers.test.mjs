import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const source = await fs.readFile(
  new URL("./modalLayers.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const {
  createModalLayers,
  canRestoreModalFocus,
  keepModalToastSpace,
  modalLayers,
  ownsModalShortcut,
} = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);
const stack = createModalLayers();
let notifications = 0;
const unsubscribe = stack.subscribe(() => notifications++);
const removeParent = stack.register("parent");
const removeChild = stack.register("child", "parent");
assert.equal(stack.top(), "child");
const escape = {};
assert.equal(stack.isTopForEvent("child", escape), true);
removeChild();
assert.equal(stack.top(), "parent");
assert.equal(
  stack.isTopForEvent("parent", escape),
  false,
  "one Escape must not also close the newly revealed parent",
);
assert.equal(stack.isTopForEvent("parent", {}), true);
const removeNext = stack.register("next", "parent");
const parentFirstEvent = {};
assert.equal(stack.isTopForEvent("parent", parentFirstEvent), false);
assert.equal(
  stack.isTopForEvent("next", parentFirstEvent),
  true,
  "listener order must not change which layer closes",
);
removeNext();
removeParent();
assert.equal(stack.top(), null);
unsubscribe();
const count = notifications;
const cleanup = stack.register("unsubscribed");
cleanup();
assert.equal(notifications, count);
const nested = createModalLayers();
const removeGrandchild = nested.register("grandchild", "child");
const removeInitialChild = nested.register("child", "parent");
const removeInitialParent = nested.register("parent");
assert.equal(
  nested.top(),
  "grandchild",
  "child-first React passive effects cannot promote the parent above its nested child",
);
const removeSibling = nested.register("sibling");
assert.equal(nested.top(), "sibling");
removeSibling();
assert.equal(nested.top(), "grandchild");
removeInitialParent();
assert.equal(nested.top(), "grandchild");
removeGrandchild();
assert.equal(nested.top(), "child");
removeInitialChild();
assert.equal(nested.top(), null);
const strict = createModalLayers();
const oldCleanup = strict.register("same");
oldCleanup();
const currentCleanup = strict.register("same");
oldCleanup();
assert.equal(
  strict.has("same"),
  true,
  "StrictMode stale cleanup cannot unregister the replayed live layer",
);
const staleCleanup = strict.register("same");
currentCleanup();
assert.equal(strict.has("same"), true);
staleCleanup();
assert.equal(strict.top(), null);
const drawer = { closest: () => null };
const chartInDialog = { closest: () => ({ dataset: { modalLayer: "stock" } }) };
assert.equal(ownsModalShortcut(drawer, {}), true);
const closeStock = modalLayers.register("stock");
assert.equal(ownsModalShortcut(chartInDialog, {}), true);
const closeEvidence = modalLayers.register("evidence", "stock");
const firstEscape = { key: "Escape" };
assert.equal(ownsModalShortcut(chartInDialog, firstEscape), false);
assert.equal(modalLayers.isTopForEvent("evidence", firstEscape), true);
closeEvidence();
closeStock();
assert.equal(
  ownsModalShortcut(drawer, firstEscape),
  false,
  "do not leak one event to a revealed drawer",
);
for (const event of [
  { repeat: true },
  { isComposing: true },
  { keyCode: 229 },
  { defaultPrevented: true },
])
  assert.equal(ownsModalShortcut(drawer, event), false);
assert.equal(
  ownsModalShortcut(drawer, { key: "Escape" }),
  true,
  "a fresh Escape still works",
);
globalThis.getComputedStyle = (node) => ({
  visibility: node.visibility ?? "visible",
});
const focusable = {
  isConnected: true,
  focus() {},
  closest() {
    return null;
  },
  getClientRects() {
    return [{}];
  },
};
assert.equal(canRestoreModalFocus(focusable), true);
for (const element of [
  null,
  { ...focusable, isConnected: false },
  { ...focusable, visibility: "hidden" },
  {
    ...focusable,
    closest() {
      return {};
    },
  },
  {
    ...focusable,
    getClientRects() {
      return [];
    },
  },
  { ...focusable, focus: null },
])
  assert.equal(canRestoreModalFocus(element), false);
assert.equal(
  canRestoreModalFocus(focusable, {
    contains() {
      return false;
    },
  }),
  false,
  "do not restore focus behind a newly opened modal",
);
assert.equal(
  canRestoreModalFocus(focusable, {
    contains() {
      return true;
    },
  }),
  true,
);
// Outside a dialog, reuse the dock's safe-area height with the original
// offset when the classic layout has no dock. Long words must wrap.
const styles = await fs.readFile(
  new URL("../style.css", import.meta.url),
  "utf8",
);
assert.match(
  styles,
  /\.toast\s*\{[^}]*bottom:\s*calc\(15px \+ var\(--dock, 0px\)\)/,
);
assert.match(styles, /\.toast > span\s*\{[^}]*overflow-wrap:\s*anywhere/);

// The timer removes the toast itself. Only the empty slot may hold its old
// height until the browser has dispatched the release and click.
{
  const dialog = new EventTarget();
  globalThis.window = new EventTarget();
  const frames = new Map();
  let next = 0;
  globalThis.requestAnimationFrame = (fn) => {
    frames.set(++next, fn);
    return next;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  const slot = {
    parentElement: dialog,
    firstElementChild: null,
    getBoundingClientRect: () => ({ height: 47.5 }),
    style: { minHeight: "", display: "" },
  };
  const down = () =>
    dialog.dispatchEvent(
      Object.assign(new Event("pointerdown"), {
        pointerId: 7,
        isPrimary: true,
        button: 0,
      }),
    );
  const end = (type, pointerId) =>
    window.dispatchEvent(Object.assign(new Event(type), { pointerId }));
  const released = () => {
    for (const fn of frames.values()) fn();
    assert.deepEqual(slot.style, { minHeight: "", display: "" });
  };
  const detach = keepModalToastSpace(slot);
  down();
  released();
  for (const type of ["pointerup", "pointercancel"]) {
    slot.firstElementChild = {};
    down();
    slot.firstElementChild = null;
    end("pointerup", 8);
    assert.equal(frames.size, 0);
    end(type, 7);
    assert.deepEqual(slot.style, { minHeight: "47.5px", display: "block" });
    assert.equal(slot.firstElementChild, null);
    released();
  }
  slot.firstElementChild = {};
  dialog.dispatchEvent(Object.assign(new Event("keydown"), { key: " " }));
  window.dispatchEvent(Object.assign(new Event("keyup"), { key: " " }));
  assert.equal(slot.style.minHeight, "47.5px");
  released();
  down();
  window.dispatchEvent(new Event("blur"));
  released();
  down();
  detach();
  released();
  down();
  released();
}
console.log(
  "modal layers: nested order, one-event one-close, focus restoration and toast press cleanup passed",
);
