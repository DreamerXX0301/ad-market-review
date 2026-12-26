import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { loadStudio } from "./studioTestUtils.mjs";

const geometry = await loadStudio("./studioGeometry.ts");
const { outputText } = ts.transpileModule(
  readFileSync(new URL("./MinutePlot.tsx", import.meta.url), "utf8"),
  {
    fileName: "MinutePlot.tsx",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
);
const load = Function(
  "require",
  "exports",
  "window",
  "requestAnimationFrame",
  "ResizeObserver",
  outputText + "\nreturn exports.MinutePlot;",
);
const rows = Array.from({ length: 48 }, (_, i) => ({
  date: "2026-01-05",
  time: new Date(
    Date.UTC(2026, 0, 5, i < 24 ? 9 : 13, (i < 24 ? 35 : 5) + (i % 24) * 5),
  )
    .toISOString()
    .slice(11, 16),
  close: 10 + i / 100,
  high: 11,
  low: 9,
  reference: 10,
  volume: 1,
}));

// Parent focus is updated on every paint. In particular a touch down can
// render a crosshair before the user chooses to scroll or to drag.
function mount(t) {
  const root = Object.assign(new EventTarget(), {
    clientWidth: 390,
    clientHeight: 294,
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0 }),
  });
  const refs = [],
    pending = new Map();
  let hook,
    onMount,
    handlers,
    frame = 0,
    focus = null;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      memo: (fn) => fn,
      useMemo: (fn) => fn(),
      useRef: (value) => (refs[hook++] ??= { current: value }),
      useState: () => [{ w: root.clientWidth, h: root.clientHeight }, () => {}],
      useLayoutEffect(fn) {
        onMount = fn;
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./studioGeometry": geometry,
    "../../lib/format": { compactQuantity: String, num: String },
  };
  const Plot = load(
    (name) => modules[name],
    {},
    {
      cancelAnimationFrame: (id) => pending.delete(id),
    },
    (fn) => {
      pending.set(++frame, fn);
      return frame;
    },
    class {
      observe() {}
      disconnect() {}
    },
  );
  function render() {
    hook = 0;
    handlers = Plot({
      rows,
      total: rows.length,
      line: false,
      multi: false,
      settings: { metric: "volume" },
      focus,
      read: (value) => {
        focus = value;
      },
    }).props;
    handlers.ref.current = root;
  }
  render();
  const unmount = onMount();
  t.after(unmount);
  function paint() {
    for (const fn of pending.values()) fn();
    pending.clear();
    render();
    return focus;
  }
  function send(name, x, y, timeStamp, pointerId = 1, pointerType = "touch") {
    handlers[name]?.({
      currentTarget: root,
      clientX: x,
      clientY: y,
      timeStamp,
      pointerId,
      pointerType,
      isPrimary: pointerId === 1,
      buttons: 0,
    });
  }
  function blocksScroll(timeStamp) {
    const event = new Event("touchmove", { cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    return !root.dispatchEvent(event);
  }
  return {
    send,
    paint,
    blocksScroll,
    key(key) {
      handlers.onKeyDown({ key, preventDefault() {}, stopPropagation() {} });
    },
  };
}

for (const pinned of [false, true]) {
  test(
    pinned
      ? "分钟图点选后直接续拖，先纵移仍跟手"
      : "分钟图长按纵移后横向折返，前后交易时段读数连续",
    (t) => {
      const { send, paint, blocksScroll } = mount(t);
      if (pinned) {
        send("onPointerDown", 123, 147, 0);
        send("onPointerUp", 123, 147, 50);
        assert.equal(paint(), 12);
      }
      send("onPointerDown", 195, 147, 100);
      assert.equal(paint(), 24);
      let time = 100 + (pinned ? 60 : 425);
      for (const [x, y, index] of [
        [195, 151, 24],
        [196, 156, 24],
        [197, 161, 24],
        [198, 167, 24],
        [200, 174, 25],
        [246, 176, 32],
        [281, 152, 37],
        [119, 156, 12],
        [93, 153, 7],
        [253, 155, 33],
        [391, 202, 47],
        [-10, 85, 0],
        [253, 155, 33],
      ]) {
        send("onPointerMove", x, y, time);
        assert(blocksScroll(time));
        assert.equal(paint(), index);
        time += 36;
      }
      send("onPointerUp", 253, 155, time);
      assert.equal(rows[paint()].time, "13:50");
      assert(!blocksScroll(time + 1));
      send("onPointerDown", 253, 155, time + 20);
      send("onPointerUp", 253, 155, time + 80);
      assert.equal(paint(), null);
    },
  );
}

test("普通纵划让浏览器滚动，直接横划仍可滑读且副指不抢读数", (t) => {
  const { send, paint, blocksScroll } = mount(t);
  send("onPointerDown", 195, 147, 0);
  assert.equal(paint(), 24);
  send("onPointerMove", 197, 125, 52);
  assert(!blocksScroll(52));
  send("onPointerCancel", 0, 0, 60);
  assert.equal(paint(), null);
  send("onPointerDown", 195, 147, 80);
  send("onPointerMove", 216, 148, 112);
  send("onPointerMove", 199, 222, 132);
  assert(blocksScroll(132));
  send("onPointerDown", 77, 193, 135, 2);
  send("onPointerMove", 55, 208, 140, 2);
  send("onPointerUp", 55, 208, 160, 2);
  assert.equal(paint(), 24);
  assert(blocksScroll(164));
  send("onPointerUp", 385, 292, 180);
  assert.equal(paint(), 47);
});

test("取消或丢失捕获保留待绘制的最新柱，下一指直接接上", (t) => {
  const { send, paint, blocksScroll } = mount(t);
  send("onPointerDown", 195, 147, 0);
  paint();
  send("onPointerMove", 93, 155, 415);
  send("onPointerCancel", 0, 0, 417);
  send("onLostPointerCapture", 0, 0, 419);
  assert.equal(paint(), 7);
  assert(!blocksScroll(420));
  send("onPointerDown", 93, 155, 431);
  send("onPointerMove", 94, 185, 459);
  assert(blocksScroll(459));
  send("onPointerMove", 253, 145, 500);
  send("onLostPointerCapture", 0, 0, 501);
  assert.equal(paint(), 33);
  assert(!blocksScroll(502));
});

test("鼠标移出、双击和键盘定位不被前一帧的悬停覆盖", (t) => {
  const { send, paint, key } = mount(t);
  send("onPointerMove", 195, 147, 0, 1, "mouse");
  assert.equal(paint(), 24);
  send("onPointerMove", 253, 155, 25, 1, "mouse");
  key("ArrowLeft");
  assert.equal(paint(), 23);
  key("End");
  assert.equal(paint(), 47);
  send("onPointerLeave", 390, 175, 60, 1, "mouse");
  assert.equal(paint(), null);
  send("onPointerMove", 119, 147, 71, 1, "mouse");
  send("onDoubleClick", 119, 147, 73, 1, "mouse");
  assert.equal(paint(), null);
});
