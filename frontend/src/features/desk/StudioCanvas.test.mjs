import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { loadStudio } from "./studioTestUtils.mjs";

const geometry = await loadStudio("./studioGeometry.ts");
const { outputText } = ts.transpileModule(
  readFileSync(new URL("./StudioCanvas.tsx", import.meta.url), "utf8"),
  {
    fileName: "StudioCanvas.tsx",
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
  "ResizeObserver",
  outputText + "\nreturn exports.default;",
);
const bars = Array.from({ length: 60 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
  high: 11 + i,
  low: 9 + i,
  close: 10 + i,
  volume: i + 1,
}));

// Keep the component's refs and state across renders. The plot's actual React
// pointer handlers and its native touchmove listener run against the same node.
function mount(t, options = {}) {
  const zone = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 100 }),
    setPointerCapture() {},
    closest: () => null,
  });
  const shell = Object.assign(new EventTarget(), {
    clientWidth: 390,
    clientHeight: 402,
    focus() {},
  });
  const slots = [],
    effects = [];
  let hook, timer, observer, plot, keydown;
  const controller = { current: null };
  const hooks = {
    useState(initial) {
      const i = hook++;
      if (!(i in slots)) slots[i] = initial;
      return [
        slots[i],
        (v) => {
          slots[i] = typeof v === "function" ? v(slots[i]) : v;
        },
      ];
    },
    useRef(current) {
      return (slots[hook++] ??= { current });
    },
    useMemo: (fn) => fn(),
    useImperativeHandle(ref, factory) {
      ref.current = factory();
    },
    useLayoutEffect(fn) {
      if (!plot) effects.push(fn);
    },
    useEffect(fn) {
      if (!plot) effects.push(fn);
    },
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: hooks,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./studioGeometry": geometry,
    "../../components/chartPreferences": { CHART_INDICATOR_ORDER: [] },
  };
  const Canvas = load(
    (name) => modules[name] ?? {},
    {},
    {
      innerWidth: 390,
      setTimeout(fn) {
        return (timer = fn);
      },
      clearTimeout(id) {
        if (timer === id) timer = null;
      },
    },
    class {
      constructor(fn) {
        observer = fn;
      }
      observe() {}
      disconnect() {}
    },
  );
  function render() {
    hook = 0;
    const result = Canvas({
      scene: {
        bars,
        period: "D",
        fit: true,
        mas: [],
        panes: ["volume"],
        lines: [],
      },
      onWindow() {},
      controller,
      ...options,
    });
    const [quote, region] = result.props.children;
    region.props.ref.current = shell;
    keydown = region.props.onKeyDown;
    plot = region.props.children.props;
    plot.ref.current = zone;
    const cursor = plot.children.find(
      (child) => child?.type?.name === "Cursor",
    );
    return { ...cursor.props, bar: quote.props.bar };
  }
  render();
  for (const start of effects) {
    const cleanup = start();
    if (cleanup) t.after(cleanup);
  }
  render();
  function pointer(name, x, y, id = 1, type = "touch", target = zone) {
    const e = {
      currentTarget: zone,
      target,
      pointerType: type,
      pointerId: id,
      button: 0,
      clientX: x,
      clientY: y + 100,
    };
    if (name === "Lost") plot.onLostPointerCapture(e);
    else plot["onPointer" + name](e);
    if (name === "Up" || name === "Cancel") {
      plot.onLostPointerCapture(e);
      if (type === "touch") plot.onPointerLeave(e);
    }
    return render();
  }
  return {
    pointer,
    hold() {
      timer?.();
      return render();
    },
    keepWindow() {
      controller.current.keepWindow();
      return render();
    },
    key(key, options = {}) {
      keydown({
        target: shell,
        currentTarget: shell,
        key,
        nativeEvent: {},
        preventDefault() {},
        stopPropagation() {},
        ...options,
      });
    },
    resize(width, height = shell.clientHeight) {
      shell.clientWidth = width;
      shell.clientHeight = height;
      observer();
      return render();
    },
    blocksScroll() {
      return !zone.dispatchEvent(new Event("touchmove", { cancelable: true }));
    },
  };
}

function check({ g, read, bar }, x, y, fixed) {
  const index = g.index(x);
  assert.equal(read?.index, index);
  assert.equal(read.y, y);
  if (fixed !== undefined) assert.equal(read.fixed, fixed);
  assert.equal(bar.date, bars[index].date);
  assert.equal(bar.close, bars[index].close);
}

for (const pinned of [false, true]) {
  test(
    pinned
      ? "点选后直接续拖，先纵移也要换到手指下的日期"
      : "长按后先纵移再左右折返，不让原生滚动接管",
    (t) => {
      const chart = mount(t),
        send = chart.pointer;
      if (pinned) {
        send("Down", 123, 82);
        check(send("Up", 123, 82), 123, 82, true);
      }
      const { g } = send("Down", 195, 82);
      if (!pinned) {
        assert.equal(chart.blocksScroll(), false);
        check(chart.hold(), 195, 82);
      }
      const path = [
        [0, 4],
        [1, 9],
        [2, 14],
        [3, 20],
        [5, 27],
        [19, 33],
        [51, 29],
        [86, 5],
        [45, 2],
        [0, 0],
        [-76, 9],
        [-102, 6],
        [-47, 7],
        [58, 8],
      ];
      for (const [dx, dy] of path) {
        const frame = send("Move", 195 + dx, 82 + dy);
        assert(chart.blocksScroll());
        assert.deepEqual(frame.g.range, g.range);
        check(frame, 195 + dx, 82 + dy);
      }
      check(send("Up", 253, 90), 253, 90, true);
      assert(!chart.blocksScroll());
      send("Down", 253, 90);
      send("Move", 254, 92);
      assert.equal(send("Up", 254, 92).read, null);
    },
  );
}

test("重绘、越界、跨副图返回，取消时保留最后实测位置并允许续拖", (t) => {
  const chart = mount(t),
    send = chart.pointer;
  send("Down", 150, 74);
  send("Move", 152, 76);
  const { g } = chart.resize(360);
  check(chart.hold(), 152, 76);
  check(send("Move", -10, -20), -10, g.main.top);
  const volume = g.scales[0];
  check(send("Move", 123, volume.top + 3), 123, volume.top + 3);
  check(send("Move", 205, 90), 205, 90);
  check(send("Cancel", 0, -100), 205, 90, true);
  assert(!chart.blocksScroll());
  send("Down", 225, 60, 2);
  check(send("Move", 226, 80, 2), 226, 80);
  check(send("Up", 380, 600, 2), 380, volume.bottom, true);
  send("Down", 186, 54, 3);
  send("Move", 158, 80, 3);
  check(send("Lost", 0, -100, 3), 158, 80, true);
  assert(!chart.blocksScroll());
});

test("未选中时纵滑滚动、短横划平移，双指缩放不触发长按", (t) => {
  const chart = mount(t),
    send = chart.pointer;
  const { g } = send("Down", 150, 100);
  send("Move", 151, 75);
  assert(!chart.blocksScroll());
  send("Cancel", 0, -100);
  assert.equal(chart.hold().read, null);
  send("Down", 150, 100, 2);
  const pan = send("Move", 221, 104, 2);
  assert(pan.g.range.first < g.range.first);
  assert.equal(pan.g.range.count, g.range.count);
  assert.equal(chart.hold().read, null);
  send("Up", 221, 104, 2);
  send("Down", 120, 100, 3);
  send("Down", 200, 100, 4);
  assert(chart.blocksScroll());
  assert(send("Move", 280, 120, 4).g.range.count < g.range.count);
  send("Up", 280, 120, 4);
  send("Up", 120, 100, 3);
  assert(!chart.blocksScroll());
  assert.equal(chart.hold().read, null);
});

test("鼠标悬停显示、移出清空，点击固定后仍可拖动平移", (t) => {
  const { pointer } = mount(t);
  const send = (name, x) => pointer(name, x, 82, 1, "mouse");
  check(send("Move", 123), 123, 82, false);
  assert.equal(send("Leave", 0).read, null);
  send("Down", 123);
  check(send("Up", 123), 123, 82, true);
  check(send("Move", 200), 123, 82, true);
  const { g } = send("Down", 123);
  assert(send("Move", 180).g.range.first < g.range.first);
  assert.equal(send("Up", 180).read, null);
});

test("点在跨柱的板型文字边缘也读原事件日，滑读离开后跟随手指", (t) => {
  const { pointer, hold } = mount(t);
  const event = bars[40];
  const label = {
    closest: (selector) =>
      selector === "[data-board-mark]"
        ? { dataset: { boardMark: event.date } }
        : null,
  };
  const { g } = pointer("Move", 158, 66, 1, "mouse", label);
  const x = g.x(41);
  assert.equal(pointer("Move", x, 70, 1, "mouse", label).bar, event);
  pointer("Down", x, 70, 1, "mouse", label);
  const fixed = pointer("Up", x, 70, 1, "mouse");
  assert(fixed.read.fixed);
  assert.equal(fixed.bar, event);
  pointer("Down", x, 70, 2, "touch", label);
  assert.equal(pointer("Up", x, 70, 2).read, null);
  pointer("Down", x, 70, 3, "touch", label);
  assert.equal(hold().bar, event);
  assert.equal(pointer("Move", g.x(44), 70, 3).bar, bars[44]);
  assert.equal(pointer("Up", g.x(44), 70, 3).bar, bars[44]);
});

test("收起侧栏跨默认窗口断点，主副图固定读数仍在原日和原数值", (t) => {
  for (const pane of ["main", "volume"]) {
    const chart = mount(t);
    const scale = (g) => (pane === "main" ? g.main : g.scales[0]);
    const { g } = chart.resize(390, 470);
    const y = (scale(g).top + scale(g).bottom) / 2;
    chart.pointer("Down", 113, y);
    const before = chart.pointer("Up", 113, y);
    chart.keepWindow();
    for (const [width, height] of [
      [1270, 716],
      [795, 500],
      [390, 470],
    ]) {
      const frame = chart.resize(width, height);
      assert.deepEqual(frame.g.range, g.range);
      assert.equal(frame.bar.date, before.bar.date);
      assert(frame.read.fixed);
      assert(
        Math.abs(scale(frame.g).value(frame.read.y) - scale(g).value(y)) < 1e-8,
      );
    }
  }
});

test("净图快捷键只响应绘图区的一次按键，不抢修饰键、输入、测量或取价", (t) => {
  let count = 0;
  const toggleClean = () => count++;
  const chart = mount(t, { toggleClean });
  chart.key("c");
  chart.key("C");
  assert.equal(count, 2);
  for (const event of [
    { target: {} },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { repeat: true },
    { nativeEvent: { isComposing: true } },
  ])
    chart.key("c", event);
  mount(t, { toggleClean, measurement: {} }).key("c");
  mount(t, { toggleClean, drawing: true }).key("C");
  assert.equal(count, 2);
});
