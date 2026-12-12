import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const source = await fs.readFile(
  new URL("./DataCenter.tsx", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "DataCenter.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const effects = [];
let syncWindowPath;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === "useEffect")
    effects.push(node.arguments[0]);
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(ast) === "syncWindow" &&
    ts.isCallExpression(node.initializer) &&
    node.initializer.expression.getText(ast) === "useApi" &&
    ts.isStringLiteral(node.initializer.arguments[0])
  )
    syncWindowPath = node.initializer.arguments[0].text;
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(syncWindowPath, "/data/sync-window");

// Exercise the component's refresh decisions with each possible first
// response order. Include a second effect pass as in React StrictMode.
function refreshScenario() {
  const reloads = [];
  const scope = {
    selectedId: "job_a",
    data: null,
    recent: [],
    history: {
      data: null,
      loading: true,
      reload: () => reloads.push("history"),
    },
    task: { data: null },
    result: { loading: true, reload: () => reloads.push("status") },
    publishedStatuses: ["succeeded", "partial", "no_change"],
    observedTask: { current: null },
    previousHistoryStatuses: { current: null },
    waitingForChild: false,
    pendingHistoryChain: false,
  };
  const callbacks = ["previousHistoryStatuses", "observedTask"].map((ref) => {
    const effect = effects.find((node) => node.getText(ast).includes(ref));
    assert.ok(effect);
    return Function(
      ...Object.keys(scope),
      `return (${effect.getText(ast)})();`,
    );
  });
  function render() {
    for (const run of callbacks) run(...Object.values(scope));
  }
  function receive(source, status = "succeeded", id = "job_a") {
    if (source === "history") {
      scope.recent = [{ job_id: id, status }];
      scope.history.data = { items: scope.recent };
      scope.history.loading = false;
    } else if (source === "status") {
      scope.data = { latest_task: { job_id: id, status } };
      scope.result.loading = false;
    } else scope.task.data = { task_id: id, status };
    render();
  }
  render();
  return { scope, receive, render, reloads };
}
for (const order of [
  ["status", "history", "detail"],
  ["status", "detail", "history"],
  ["history", "status", "detail"],
  ["history", "detail", "status"],
  ["detail", "history", "status"],
  ["detail", "status", "history"],
]) {
  const { receive, render, reloads } = refreshScenario();
  for (const source of order) receive(source);
  render();
  assert.deepEqual(reloads, [], order.join(" → "));
  receive("history", "running", "job_b");
  receive("history", "partial", "job_b");
  receive("history", "partial", "job_b");
  assert.deepEqual(
    reloads,
    ["status"],
    "refresh once for external publication",
  );
}
for (const reason of [
  "transition",
  "deep-link",
  "waitingForChild",
  "pendingHistoryChain",
  "stale-history",
  "failed-history",
]) {
  const { receive, scope, render, reloads } = refreshScenario();
  if (reason === "transition") receive("detail", "running");
  if (reason === "waitingForChild" || reason === "pendingHistoryChain")
    scope[reason] = true;
  receive("status", "succeeded", reason === "deep-link" ? "job_b" : "job_a");
  if (reason === "failed-history") {
    scope.history.error = "offline";
    scope.history.loading = false;
  } else
    receive("history", reason === "stale-history" ? "running" : "succeeded");
  receive("detail", "succeeded", "job_stale");
  assert.deepEqual(reloads, [], "ignore a superseded selection");
  receive("detail");
  render();
  assert.deepEqual(reloads, ["status", "history"], reason);
}

function timerEffect(name, scheduler) {
  return effects.find((effect) => {
    let found = false;
    function find(node) {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(ast) === scheduler &&
        node.arguments[0]?.getText(ast) === `${name}.reload`
      )
        found = true;
      ts.forEachChild(node, find);
    }
    find(effect);
    return found;
  });
}

assert.equal(timerEffect("result", "setTimeout"), undefined);
assert.equal(timerEffect("result", "setInterval"), undefined);
for (const [name, scheduler, delay] of [
  ["task", "setTimeout", 2000],
  ["history", "setTimeout", 2000],
  ["syncWindow", "setInterval", 60000],
]) {
  const effect = timerEffect(name, scheduler);
  assert.ok(effect, `${name} polling effect is exercised from the component`);
  const timers = [],
    cancelled = [],
    reloads = [];
  const reload = (key) => () => reloads.push(key);
  const schedule = (kind, fn, ms) => {
    timers.push({ kind, fn, ms });
    return timers.length;
  };
  const scope = {
    active: false,
    task: { data: { status: "running" }, reload: reload("task") },
    history: { reload: reload("history") },
    result: { reload: reload("result") },
    syncWindow: { reload: reload("syncWindow") },
    followChain: true,
    chain: { state: "running" },
    publishedStatuses: ["completed"],
    selectedActive: true,
    waitingForChild: false,
    activeHistory: true,
    pendingHistoryChain: false,
    setSelectedId() {
      throw Error("hidden page must not follow a task chain");
    },
    setTimeout(fn, ms) {
      return schedule("timeout", fn, ms);
    },
    clearTimeout(id) {
      cancelled.push({ kind: "timeout", id });
    },
    setInterval(fn, ms) {
      return schedule("interval", fn, ms);
    },
    clearInterval(id) {
      cancelled.push({ kind: "interval", id });
    },
  };
  const run = () =>
    Function(
      ...Object.keys(scope),
      `return (${effect.getText(ast)})();`,
    )(...Object.values(scope));
  assert.equal(run(), undefined);
  assert.equal(
    timers.length,
    0,
    `${name} stops while its page/document is hidden`,
  );
  scope.active = true;
  const cleanup = run();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, delay);
  timers[0].fn();
  assert.deepEqual(reloads, [name]);
  cleanup();
  assert.deepEqual(
    cancelled,
    [{ kind: timers[0].kind, id: 1 }],
    `${name} removes the pending timer on hide/unmount`,
  );
}

const tracking = await fs.readFile(
  new URL("../tracking/Tracking.tsx", import.meta.url),
  "utf8",
);
const trackingAst = ts.createSourceFile(
  "Tracking.tsx",
  tracking,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let eventPath;
function find(node) {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(trackingAst) === "eventsResult"
  )
    eventPath = node.initializer.arguments[0].getText(trackingAst);
  ts.forEachChild(node, find);
}
find(trackingAst);
assert.ok(eventPath);
const path = Function(
  "tab",
  "strategyId",
  "inDesk",
  "eventPages",
  `return (${eventPath});`,
);
const useClassic = () => false;
const useDesk = () => true;
const inactivePages = {
  get endpoint() {
    assert.fail("an inactive alert tab must not use the paged event endpoint");
  },
};
for (const layout of [useClassic, useDesk]) {
  assert.equal(path("active", "one", layout, inactivePages), null);
  assert.equal(path("history", "one", layout, inactivePages), null);
}
assert.equal(
  path("alerts", "one", useClassic, inactivePages),
  "/tracking-events?view=browse&limit=200&strategy_id=one&event_type=alert",
);
assert.equal(
  path("alerts", "", useClassic, inactivePages),
  "/tracking-events?view=browse&limit=200&event_type=alert",
);
const pagedEventPath = "/tracking-events?event_type=alert&limit=200&offset=200&view=browse&strategy_id=one&business_date=2026-12-11";
assert.equal(
  path("alerts", "one", useDesk, { endpoint: pagedEventPath }),
  pagedEventPath,
  "the desk alert tab retains the selected page and business date",
);
console.log(
  "data polling and tracking event reads follow the active page and selected tab",
);
