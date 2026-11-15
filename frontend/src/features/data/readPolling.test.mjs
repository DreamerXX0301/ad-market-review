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
const path = Function("tab", "strategyId", `return (${eventPath});`);
assert.equal(path("active", "one"), null);
assert.equal(path("history", "one"), null);
assert.equal(
  path("alerts", "one"),
  "/tracking-events?view=browse&limit=200&strategy_id=one&event_type=alert",
);
assert.equal(
  path("alerts", ""),
  "/tracking-events?view=browse&limit=200&event_type=alert",
);
console.log(
  "data polling and tracking event reads follow the active page and selected tab",
);
