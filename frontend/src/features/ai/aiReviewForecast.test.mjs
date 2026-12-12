// Exercise the real composer's checkbox, model switch and submit handlers in memory.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

async function compile(file, mocks = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  runInNewContext(
    outputText,
    { exports, require: (id) => mocks[id] || {}, URLSearchParams },
    { filename: file },
  );
  return exports;
}
const models = {
  usage: { day: "2026-11-09" },
  items: [
    { provider_id: "openai", model: "gpt-6.1-sol" },
    { provider_id: "deepseek", model: "deepseek-flash" },
  ].map((row) => ({
    ...row,
    configured: true,
    enabled: true,
    verification: { state: "passed" },
    config_revision: 1,
  })),
};
const route = {
  kind: "market",
  marketScope: "full_review",
  asOf: "2026-11-09",
  initialQuestion: "请完整复盘",
  pageLaunchId: "first",
};
const old = {
  session_id: "older",
  kind: "market",
  title: "已存对话",
  ...models.items[0],
};
const history = { items: [old] };
const sent = [];
const noop = () => {};
let cursor, hooks, effects;
function useState(initial) {
  const i = cursor++;
  if (!(i in hooks))
    hooks[i] = typeof initial === "function" ? initial() : initial;
  return [
    hooks[i],
    (next) => {
      hooks[i] = typeof next === "function" ? next(hooks[i]) : next;
    },
  ];
}
function effect(fn, deps) {
  const i = cursor++;
  if (!hooks[i] || deps.some((v, j) => !Object.is(v, hooks[i][j]))) {
    hooks[i] = deps;
    effects.push(fn);
  }
}
const jsx = (type, props) => ({ type, props });
const { default: Workspace } = await compile("./AIWorkspace.tsx", {
  "react/jsx-runtime": { jsx, jsxs: jsx },
  react: {
    useRef: (current) => useState({ current })[0],
    useState,
    useEffect: effect,
    useLayoutEffect: effect,
  },
  "../../lib/api": {
    usePageActive: () => false,
    requestKey: () => "fixture",
    useApi(path) {
      const data = !path
        ? null
        : path === "/ai/providers"
          ? models
          : path.startsWith("/ai/sessions?")
            ? history
            : { session: old, messages: [], config_matches: true };
      return { data, reload: noop };
    },
  },
  "../../lib/format": { dateTime: () => "" },
  "./aiState": await compile("./aiState.ts"),
  "./aiAttachments": await compile("./aiAttachments.ts"),
  "./aiApi": {
    useAITask: () => ({}),
    aiWrite: async (path, body) => {
      sent.push({ path, body });
      return { task_id: "task", session_id: old.session_id };
    },
  },
  "./aiTabSync": { subscribeAIChanges: noop },
  "./useAIStream": { useAIStream: () => ({}) },
  "./useAIChatFollow": {
    useAIChatFollow: () => ({ reset: noop, resume: noop }),
  },
});
let elements;
function visit(node) {
  if (Array.isArray(node)) return node.forEach(visit);
  if (!node?.props) return;
  elements.push(node);
  visit(node.props.children);
}
function render(props = route) {
  // Flush the initial provider choice and any draft-bound layout resets.
  for (let pass = 0; pass < 3; pass++) {
    cursor = 0;
    effects = [];
    elements = [];
    visit(Workspace(props));
    effects.forEach((fn) => fn());
  }
}
function mount(props = route) {
  hooks = [];
  render(props);
}
const box = () => elements.find((e) => e.props.type === "checkbox")?.props;
const choose = () => box().onChange({ target: { checked: true } });
const field = (type) => elements.find((e) => e.type === type).props;
const submit = async () => {
  const before = sent.length;
  field("form").onSubmit({ preventDefault: noop });
  await new Promise(setImmediate);
  assert.equal(sent.length, before + 1);
  return sent.at(-1);
};

for (const props of [
  { marketScope: undefined },
  { kind: "stock" },
  { asOf: undefined },
  { asOf: "2026-11-06" },
  { newsContext: { kind: "day" } },
]) {
  mount({ ...route, ...props });
  assert.equal(box(), undefined);
  assert.ok(!("review_forecast" in (await submit()).body));
}
mount();
assert.equal(box().checked, false);
const initial = await submit();
assert.equal(initial.body.market_scope, "full_review");
assert.ok(!("review_forecast" in initial.body));

mount();
const prior = sent.length;
for (const change of [
  { asOf: "2026-11-10" },
  { pageLaunchId: "second" },
  { initialQuestion: "换个问题" },
]) {
  choose();
  render({ ...route, ...change });
  assert.ok(!box()?.checked);
  render();
  assert.equal(box().checked, false);
}
choose();
field("textarea").onChange({ target: { value: "改写问题" } });
render();
assert.equal(box().checked, false);
choose();
models.items[0].config_revision++;
render();
assert.equal(box().checked, false);
choose();
field("select").onChange({ target: { value: "deepseek" } });
render();
assert.equal(box().checked, false);
choose();
render();
assert.equal(box().checked, true);
assert.equal(sent.length, prior, "checking or switching never sends");
const accepted = await submit();
assert.equal(accepted.path, "/sessions");
assert.equal(accepted.body.provider_id, "deepseek");
assert.equal(accepted.body.review_forecast, true);
render();
assert.equal(box(), undefined);
field("textarea").onChange({ target: { value: "追问" } });
render();
const followUp = await submit();
assert.equal(followUp.path, "/sessions/older/messages");
assert.ok(!("review_forecast" in followUp.body));

mount();
choose();
elements.find((e) => e.props.className === "ai-history-open").props.onClick();
render();
assert.equal(box(), undefined);
elements
  .find((e) => e.props.className?.includes("ai-new-chat"))
  .props.onClick();
render();
assert.equal(box(), undefined);
console.log(
  "完整复盘预测授权的初始状态、草稿隔离、模型切换、提交和追问检查通过",
);
