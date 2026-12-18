import assert from "node:assert/strict";
import test from "node:test";
import { loadStudio } from "./studioTestUtils.mjs";

const { createSectorReadingRef } = await loadStudio("./sectorTableReadings.ts");

test("sector readings are indivisible at both pinned edges and on resize", (t) => {
  let resize;
  const observed = new Set();
  globalThis.ResizeObserver = class {
    constructor(notify) {
      resize = notify;
    }
    observe = (item) => observed.add(item);
    unobserve = (item) => observed.delete(item);
    disconnect = () => observed.clear();
  };
  globalThis.getComputedStyle = (node) => node.style;
  t.after(() => {
    delete globalThis.ResizeObserver;
    delete globalThis.getComputedStyle;
  });

  const handlers = new Map();
  const name = {
    style: { left: "0px" },
    clientWidth: 90,
    getBoundingClientRect: () => ({ right: name.right }),
    right: 100,
  };
  const actions = {
    offsetWidth: 120,
    getBoundingClientRect: () => ({ left: actions.left }),
    left: 330,
  };
  const box = {
    querySelectorAll: () => [name, actions],
    getBoundingClientRect: () => ({ left: 10 }),
    style: { removeProperty: () => delete box.style.scrollPaddingInline },
    addEventListener: (event, fn) => handlers.set(event, fn),
    removeEventListener: (event, fn) => {
      assert.equal(fn, handlers.get(event));
      handlers.delete(event);
    },
  };
  let scroll = 0;
  const token = (left, right) => ({
    closest: () => box,
    dataset: {},
    getBoundingClientRect: () => ({
      left: left - scroll,
      right: right - scroll,
    }),
  });
  const pct = token(100, 152);
  const longPrice = token(198, 330.25);
  const ref = createSectorReadingRef();
  const removePct = ref(pct);
  const removePrice = ref(longPrice);
  resize();
  assert.equal(box.style.scrollPaddingInline, "90px 120px");
  assert.equal(pct.dataset.cut, undefined);
  assert.equal(longPrice.dataset.cut, "end");
  scroll = 1;
  handlers.get("scroll")();
  assert.equal(pct.dataset.cut, "start");
  assert.equal(longPrice.dataset.cut, undefined);

  // The name scrolls away on narrow screens. The container is now the left edge.
  name.style.left = "auto";
  name.right = -5;
  actions.left = 179;
  scroll = 152;
  resize();
  assert.equal(box.style.scrollPaddingInline, "0px 120px");
  assert.equal(pct.dataset.cut, undefined);
  assert.equal(longPrice.dataset.cut, undefined);
  scroll = 189;
  handlers.get("scroll")();
  assert.equal(longPrice.dataset.cut, "start");
  removePrice();
  assert(!observed.has(longPrice) && observed.has(pct));
  removePct();
  assert.equal(handlers.size, 0);
  assert.equal(observed.size, 0);
  assert.equal(box.style.scrollPaddingInline, undefined);
});
