import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const moduleUrl = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
async function compile(file) {
  const url = new URL(file, import.meta.url);
  return ts.transpileModule(await readFile(url, "utf8"), {
    fileName: url.pathname,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
const slots = [];
const observers = [];
const instances = [];
let cursor = 0;
let routeVisible = true;
let layout = [];
let effects = [];
function useRef(initial) {
  return (slots[cursor++] ??= { current: initial });
}
function useLifecycle(callback, deps, pending) {
  const index = cursor++;
  const prior = slots[index];
  if (prior?.deps.every((value, key) => Object.is(value, deps[key]))) return;
  slots[index] = { callback, deps, cleanup: prior?.cleanup };
  pending.push(slots[index]);
}
globalThis.chartLifecycleHooks = {
  useRef,
  useLayoutEffect: (callback, deps) => useLifecycle(callback, deps, layout),
  useEffect: (callback, deps) => useLifecycle(callback, deps, effects),
  useWorkspacePageVisible: () => routeVisible,
};
globalThis.chartLifecycleClient = {
  init() {
    const instance = {
      options: [],
      actions: [],
      resizes: 0,
      disposed: false,
      setOption(option, options) {
        this.options.push({ option, options });
      },
      dispose() {
        this.disposed = true;
      },
      dispatchAction(action, options) {
        this.actions.push({ action, options });
      },
      getOption() {
        return this.renderedView;
      },
      isDisposed() {
        return this.disposed;
      },
      resize() {
        this.resizes++;
      },
      renderedView: {},
    };
    instances.push(instance);
    return instance;
  },
};
globalThis.ResizeObserver = class {
  constructor(callback) {
    this.callback = callback;
    observers.push(this);
  }
  observe(node) {
    this.node = node;
  }
  disconnect() {
    this.disconnected = true;
  }
};
const replacements = {
  react: moduleUrl(
    "export const {useEffect,useLayoutEffect,useRef}=globalThis.chartLifecycleHooks",
  ),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "echarts/core": moduleUrl(
    "export const use=()=>{}; export const init=globalThis.chartLifecycleClient.init",
  ),
  "echarts/renderers": moduleUrl("export const CanvasRenderer={}"),
  "./chartRetainedView": moduleUrl(await compile("./chartRetainedView.ts")),
  "./workspacePageVisibility": moduleUrl(
    "export const useWorkspacePageVisible=globalThis.chartLifecycleHooks.useWorkspacePageVisible",
  ),
};
const script = (await compile("./EChart.tsx")).replace(
  /from "([^"]+)"/g,
  (match, specifier) =>
    replacements[specifier] ? 'from "' + replacements[specifier] + '"' : match,
);
const { EChart } = await import(moduleUrl(script));
const node = { clientWidth: 900, clientHeight: 330 };
function flush(queue) {
  queue.forEach((item) => item.cleanup?.());
  queue.forEach((item) => (item.cleanup = item.callback()));
}
function render(visible, option, onReady) {
  cursor = 0;
  layout = [];
  effects = [];
  routeVisible = visible;
  const view = EChart({ option, onReady });
  view.props.ref.current = node;
  flush(layout);
  flush(effects);
}
const observed = [];
const original = {
  xAxis: { data: ["2026-11-12", "2026-11-13"] },
  series: { name: "已核验序列", type: "line", data: [20, 30] },
  legend: { data: ["已核验序列"] },
  dataZoom: [{ type: "inside" }],
};
render(false, original, () =>
  assert.fail("hidden first render initialized a chart"),
);
assert.equal(instances.length, 0);
render(true, original, (instance) => observed.push(instance));
assert.equal(observed.length, 1);
assert.equal(observers[0].node, node);
observers[0].callback();
assert.equal(instances[0].resizes, 1);
node.clientWidth = 0;
observers[0].callback();
assert.equal(instances[0].resizes, 1, "no-width chart does not resize");
node.clientWidth = 900;
instances[0].renderedView = {
  dataZoom: [
    { start: 35, end: 85 },
    { start: 0, end: Infinity },
  ],
  legend: [{ selected: { 已核验序列: false, 无效键: "bad" } }],
};
render(false, original);
assert.ok(instances[0].disposed);
assert.ok(observers[0].disconnected);
observers[0].callback();
assert.equal(instances[0].resizes, 1, "stale observer ignores disposed charts");

render(true, structuredClone(original), (instance) => observed.push(instance));
assert.deepEqual(observed, instances);
assert.deepEqual(instances[1].options[1], {
  option: { legend: [{ selected: { 已核验序列: false } }] },
  options: { silent: true },
});
assert.deepEqual(instances[1].actions, [
  {
    action: { type: "dataZoom", dataZoomIndex: 0, start: 35, end: 85 },
    options: { silent: true },
  },
]);
instances[1].renderedView = instances[0].renderedView;
render(false, original);
render(true, { ...original, xAxis: { data: ["2026-11-11", "2026-11-12"] } });
assert.equal(instances[2].options.length, 1);
assert.deepEqual(
  instances[2].actions,
  [],
  "another dates window uses its own view",
);
slots.forEach((item) => item.cleanup?.());
assert.ok(instances[2].disposed);
assert.ok(observers[2].disconnected);
