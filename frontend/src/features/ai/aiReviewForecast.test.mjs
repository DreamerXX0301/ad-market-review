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
    {
      exports,
      require: (id) => mocks[id] || {},
      URLSearchParams,
      requestAnimationFrame: (fn) => fn(),
    },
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
const messages = [];
const conversation = { session: old, messages, config_matches: true };
const other = { ...old, session_id: "other", title: "另一段测试对话" };
const reads = [];
let stream = {};
let nextKey = () => "fixture";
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
const { AIComposerNotice } = await compile("./AIContent.tsx", {
  "react/jsx-runtime": { jsx, jsxs: jsx },
});
let showLatest = false;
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
    requestKey: () => nextKey(),
    useApi(path) {
      const data = !path
        ? null
        : path === "/ai/providers"
          ? models
          : path.startsWith("/ai/sessions?")
            ? history
            : path.endsWith("/other")
              ? { session: other, messages: [], config_matches: true }
              : conversation;
      return { data, reload: () => reads.push(path) };
    },
  },
  "../../lib/format": { dateTime: () => "" },
  "./aiState": await compile("./aiState.ts"),
  "./aiAttachments": await compile("./aiAttachments.ts"),
  "./aiApi": {
    useAITask: (id) => ({
      pending: !!id && !stream.finished,
      reload: () => reads.push("task:" + id),
    }),
    aiWrite: async (path, body) => {
      sent.push({ path, body });
      return { task_id: "task", session_id: old.session_id };
    },
  },
  "./aiTabSync": { subscribeAIChanges: noop, publishAIChange: noop },
  "./useAIStream": { useAIStream: (id) => (id ? stream : {}) },
  "./useAIChatFollow": {
    useAIChatFollow: () => ({ reset: noop, resume: noop, showLatest }),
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
const authorize = () =>
  elements.filter((e) => e.props.type === "checkbox").map((e) => e.props);
const choose = () => {
  assert.equal(authorize().length, 2);
  for (const input of authorize())
    input.onChange({ target: { checked: true } });
};
const field = (type) => elements.find((e) => e.type === type).props;
const submit = async () => {
  const before = sent.length;
  field("form").onSubmit({ preventDefault: noop });
  await new Promise(setImmediate);
  assert.equal(sent.length, before + 1);
  return sent.at(-1);
};

// Compact classic composers reserve a single line. Keep the accessible name
// independent from short contextual hints, and do not truncate typed content.
for (const context of [
  { kind: "market", allHistory: true },
  { kind: "market" },
  { kind: "stock", instrumentId: "600001.SH" },
]) {
  mount(context);
  const input = field("textarea");
  assert.equal(input.rows, 1);
  assert.equal(input["aria-label"], "你的问题");
  assert.ok(input.placeholder && Array.from(input.placeholder).length <= 8);
  const long = "合成".repeat(1001);
  input.onChange({ target: { value: long } });
  render(context);
  assert.equal(field("textarea").value, long);
  assert.equal(field("textarea")["aria-invalid"], true);
}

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
for (const index of [0, 1]) {
  mount();
  authorize()[index].onChange({ target: { checked: true } });
  render();
  assert.equal(authorize().filter((b) => b.checked).length, 1);
  assert.ok(!("review_forecast" in (await submit()).body));
}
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
elements
  .find((e) => e.type === "select" && e.props["aria-label"] === "对话模型")
  .props.onChange({ target: { value: "deepseek" } });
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
field("form").onSubmit({ preventDefault: noop });
await new Promise(setImmediate);
assert.equal(
  sent.at(-1),
  accepted,
  "wait for the saved answer before another send",
);
messages.push({
  role: "assistant",
  task_id: "task",
  state: "completed",
  text: "测试回答",
});
render();
assert.equal(field("textarea")["aria-label"], "继续提问");
assert.equal(field("textarea").placeholder, "继续提问");
// Reaching the bottom must not move the interrupted answer between pointer down and up.
const jump = () =>
  elements.find((e) => e.props.className === "ai-scroll-latest")?.props;
for (showLatest of [true, false]) {
  render();
  assert.ok(jump());
  assert.equal(jump().disabled, !showLatest);
  assert.equal(jump()["aria-hidden"], !showLatest);
}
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

// Drive the same controller the desk receives. Transport termination alone
// cannot unlock another generation or overwrite a saved fragment.
const deskProps = { kind: "market", allHistory: true, desk: {} };
function desk() {
  render(deskProps);
  return elements[0].props.model;
}
const breakPoint = {
  message_id: "break",
  task_id: "partial",
  role: "assistant",
  state: "failed",
  partial: true,
  can_continue: true,
  reason_code: "output_truncated",
  text: "统计区间202",
};
messages.splice(
  0,
  messages.length,
  {
    message_id: "q",
    task_id: "partial",
    role: "user",
    state: "completed",
    text: "原问题",
  },
  breakPoint,
);
mount(deskProps);
desk().openHistory(old);
const before = sent.length;
desk().startReading();
assert.equal(desk().reading, true);
desk().prepareContinuation(breakPoint);
assert.equal(desk().reading, false, "续答草稿须退出只读模式");
assert.equal(sent.length, before);
assert.equal(desk().continuation, breakPoint);
assert.match(desk().text, /补全断句/);
desk().cancelContinuation();
assert.equal(desk().text, "");
desk().setText("保留已经写下的要求");
desk().prepareContinuation(breakPoint);
assert.equal(desk().text, "保留已经写下的要求");
desk().cancelContinuation();
assert.equal(desk().text, "保留已经写下的要求");
desk().prepareContinuation(breakPoint);
breakPoint.can_continue = false;
assert.equal(desk().allowed, false);
await desk().send();
assert.equal(
  sent.length,
  before,
  "stale continuation is never converted to a normal send",
);
breakPoint.can_continue = true;
const beforeReads = reads.length;
nextKey = () => {
  throw new Error("无法生成安全随机标识");
};
await desk().send();
assert.equal(reads.length, beforeReads);
assert.equal(sent.length, before);
assert.equal(desk().submitting, false);
assert.equal(desk().pending, false);
assert.equal(desk().continuationId, breakPoint.message_id);
assert.equal(desk().text, "保留已经写下的要求");
assert.match(desk().error, /安全随机标识/);
nextKey = () => "fixture-recovered";
const ready = desk();
await Promise.all([ready.send(), ready.send()]);
assert.equal(sent.length, before + 1);
assert.equal(sent.at(-1).body.request_key, "fixture-recovered");
assert.equal(sent.at(-1).body.continue_from_message_id, breakPoint.message_id);
assert.ok(!("review_forecast" in sent.at(-1).body));
stream = { finished: true, terminalState: "completed", text: "片段" };
const waiting = desk();
assert.equal(waiting.waitingForArchive, true);
assert.equal(waiting.displayed.at(-1).state, "confirming");
stream = {
  finished: true,
  terminalState: "failed",
  terminalReason: "network_error",
  text: "片段",
};
assert.equal(desk().displayed.at(-1).partial, true);
assert.equal(desk().displayed.at(-1).reason_code, "network_error");
const readCount = reads.length;
waiting.reloadAnswer();
assert.ok(reads.length > readCount);
await waiting.send();
assert.equal(sent.length, before + 1);
desk().openHistory(other);
assert.equal(desk().displayed.length, 0);
assert.equal(desk().continuationId, "");
messages.push(
  {
    message_id: "resume",
    task_id: "task",
    role: "user",
    state: "completed",
    text: "继续",
  },
  {
    message_id: "done",
    task_id: "task",
    role: "assistant",
    state: "completed",
    text: "完整归档✅",
  },
);
desk().openHistory(old);
assert.equal(desk().displayed.at(-1).text, "完整归档✅");
assert.equal(desk().pending, false);
conversation.message_limit = messages.length;
assert.equal(desk().atCapacity, true);
desk().setText("已满");
await desk().send();
assert.equal(sent.length, before + 1);
console.log(
  "续答仅显式发送、断点失效、双击去重、待回读锁定、切换与会话容量检查通过",
);

// A second tab can consume the last available round while the first is editing.
// A cancelled queued question can also leave just one of the 40 slots free.
conversation.message_limit = 40;
old.as_of = "2026-11-08";
for (const size of [39, 40]) {
  messages.length = 0;
  for (let i = 1; i <= 19; i++) {
    const task_id = "round-" + i;
    messages.push(
      { role: "user", message_id: "q" + i, task_id, text: "合成提问" },
      i === 19
        ? { ...breakPoint, task_id }
        : { role: "assistant", message_id: "a" + i, task_id, text: "合成回答" },
    );
  }
  mount(deskProps);
  desk().openHistory(old);
  assert.equal(desk().atCapacity, false);
  const priorBreak = messages.at(-1);
  desk().prepareContinuation(priorBreak);
  const template = desk().text;
  assert.match(template, /补全断句/);
  // Identical, explicitly typed text must survive. An untouched suggestion
  // must not become an unrelated ordinary question in the next chat.
  if (size === 40) desk().setText(template);
  const n = sent.length;
  priorBreak.can_continue = false;
  messages.push({
    role: "user",
    task_id: "last",
    task_state: size === 39 ? "cancelled" : "failed",
    message_id: "q20",
    text: "另一标签的请求",
  });
  if (size === 40)
    messages.push({ ...priorBreak, task_id: "last", message_id: "a20" });
  const full = desk();
  assert.equal(full.atCapacity, true);
  assert.equal(full.continuationId, "");
  assert.equal(full.text, size === 40 ? template : "");
  assert.equal(full.messageActions(messages.at(-1)).onAsk, undefined);
  assert.equal(full.messageActions(messages.at(-1)).onContinue, undefined);
  await full.send();
  const draft = "未提交的补充要求🧭";
  full.setText(draft);
  const model = desk();
  elements = [];
  visit(AIComposerNotice({ model }));
  const action = field("button");
  assert.equal(action.type, "button");
  assert.equal(action.disabled, false);
  action.onClick();
  assert.equal(desk().sessionId, "");
  assert.equal(desk().text, draft);
  assert.equal(desk().displayed.length, 0);
  assert.equal(sent.length, n, "opening a draft never submits");
  await desk().send();
  assert.equal(sent.length, n + 1);
  const { path, body } = sent.at(-1);
  assert.equal(path, "/sessions");
  assert.equal(body.text, draft);
  assert.equal(body.as_of, old.as_of);
  for (const key of [
    "continue_from_message_id",
    "review_forecast",
    "attachments",
  ])
    assert.ok(!(key in body));
}
// The classic sidebar also offers a new chat without a draft confirmation.
mount();
elements.find((e) => e.props.className === "ai-history-open").props.onClick();
render();
field("textarea").onChange({ target: { value: "满额后仍可编辑" } });
render();
assert.equal(field("textarea")["aria-label"], "新对话草稿");
const count = sent.length;
elements
  .find((e) => e.props.className?.includes("ai-new-chat"))
  .props.onClick();
render();
assert.equal(field("textarea").value, "满额后仍可编辑");
assert.equal(sent.length, count);
const fresh = await submit();
assert.equal(fresh.path, "/sessions");
assert.equal(fresh.body.as_of, old.as_of);
assert.ok(!("market_scope" in fresh.body));
console.log(
  "第 20 轮截断和排队取消均保留自写草稿，新对话不带入断点、不自动提交",
);

for (const stage of [
  "auction",
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
  "close",
]) {
  const props = { ...route, marketScope: undefined, marketStage: stage };
  mount(props);
  const first = (await submit()).body;
  assert.equal(first.market_stage, stage);
  assert.equal(first.market_scope, undefined);
}
const indexProps = {
  ...route,
  marketScope: undefined,
  indexId: "000001.SH",
  indexPeriod: "M",
  origin: { page: "research", surface: "page", period: "M" },
};
mount(indexProps);
const indexBody = (await submit()).body;
assert.equal(indexBody.index_id, "000001.SH");
assert.equal(indexBody.index_period, "M");
assert.equal(indexBody.origin.page, "research");
assert.equal(indexBody.instrument_id, undefined);
mount();
const countBefore = sent.length;
field("textarea").onChange({ target: { value: "🧭".repeat(2001) } });
render();
assert.equal(Array.from(field("textarea").value).length, 2001);
field("form").onSubmit({ preventDefault: noop });
assert.equal(sent.length, countBefore);
field("textarea").onChange({ target: { value: "🧭".repeat(2000) } });
render();
field("textarea").onKeyDown({
  key: "Enter",
  ctrlKey: true,
  nativeEvent: { isComposing: true },
  preventDefault: noop,
});
assert.equal(sent.length, countBefore);
assert.equal(Array.from((await submit()).body.text).length, 2000);
