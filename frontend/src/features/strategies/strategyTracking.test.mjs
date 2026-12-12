import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const compile = (source) =>
  ts
    .transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
      },
    })
    .outputText.replace(/export \{\};?\n?/g, "");
const helperSource = await fs.readFile(
  new URL("./strategyResultPresentation.ts", import.meta.url),
  "utf8",
);
const helpers = await import(
  "data:text/javascript;base64," +
    Buffer.from(compile(helperSource)).toString("base64")
);
const source = await fs.readFile(
  new URL("./Strategies.tsx", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "Strategies.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const page = ast.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === "useStockStrategies",
);
function handler(name, scope) {
  const declaration = page.body.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  assert.ok(declaration, `missing ${name} handler`);
  return new Function(
    "scope",
    `with(scope){${compile(declaration.getText(ast))};return ${name};}`,
  )(scope);
}
const filteredIds = Array.from({ length: 57 }, (_, index) => `stock-${index}`);
const selections = [];
const filters = [];
const setSelected = (value) => selections.push([...value]);
handler("selectAllMatches", {
  tableCandidates: filteredIds.map((instrument_id) => ({ instrument_id })),
  setSelected,
})();
assert.deepEqual(selections, [filteredIds], "select all spans filtered pages");
const filter = { branch: "", priorityOnly: false, annualLimitOnly: true };
handler("changeZoneFilter", {
  setZoneFilter: (value) => filters.push(value),
  setSelected,
})(filter);
assert.deepEqual(filters, [filter]);
assert.deepEqual(selections, [filteredIds, []], "changing filters clears picks");
const chosen = {
  strategy_id: "strategy",
  version: 9,
  run_availability: { business_date: "2026-11-18" },
};
const run = {
  strategy_id: "strategy",
  run_id: "source-v6",
  strategy_version: 6,
  business_date: "2026-11-18",
  status: "completed",
  matched_count: 26,
  items: [],
  tracking_admission: {
    can_add: true,
    reason: null,
    current_strategy_version: 9,
    current_business_date: "2026-11-18",
    result_reused: true,
    source_run_id: "source-v6",
    source_strategy_version: 6,
  },
};
function context(overrides = {}) {
  const actions = [];
  const scope = {
    ...helpers,
    run,
    chosen,
    selected: new Set(["600001.SH"]),
    dataDate: "2026-11-18",
    trackingGate: helpers.stockTrackingAdmission(run, chosen),
    runGate: { blocked: false, completed: true },
    currentRunScope: "version9-day18",
    runScopeRef: { current: "version9-day18" },
    runSubmitting: { current: false },
    busy: "",
    runningElsewhere: false,
    runningChosen: false,
    batchBusy: false,
    requestKey: () => "test-request",
    list: (value) => value.items || [],
    setBusy: (value) => actions.push(["busy", value]),
    setError: (value) => actions.push(["error", value]),
    setSelected: (value) => actions.push(["selected", value]),
    setDecision: (value) => actions.push(["decision", value]),
    setRun: (value) => actions.push(["setRun", value]),
    toast: (value) => actions.push(["toast", value]),
    saved: {
      restoring: false,
      candidatesReady: true,
      loadRun: (id) => actions.push(["loadRun", id]),
      retry: () => actions.push(["retry"]),
    },
    result: {
      reload: () => actions.push(["reload"]),
      setData: () => actions.push(["setData"]),
    },
    history: { reload: () => actions.push(["history"]) },
    onRefresh: () => actions.push(["refresh"]),
    startTaskRequest: () => actions.push(["startTask"]),
    finishTaskRequest: () => actions.push(["finishTask"]),
    post: async (path, body) => {
      actions.push(["post", path, body]);
      return {
        added_count: 1,
        skipped: [],
        tracking_run_id: "receipt-v9",
        source_run_id: "source-v6",
        result_reused: true,
      };
    },
    ...overrides,
  };
  return { scope, actions };
}
let joinButton;
function visit(node) {
  if (
    ts.isJsxElement(node) &&
    node.openingElement.tagName.getText(ast) === "button"
  ) {
    const attrs = node.openingElement.attributes.properties;
    if (
      attrs.some(
        (attr) =>
          ts.isJsxAttribute(attr) &&
          attr.name.getText(ast) === "onClick" &&
          attr.initializer?.expression?.getText(ast) === "join",
      )
    )
      joinButton = attrs.find(
        (attr) =>
          ts.isJsxAttribute(attr) && attr.name.getText(ast) === "disabled",
      ).initializer.expression;
  }
  ts.forEachChild(node, visit);
}
visit(ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="StockStrategies"));
assert.ok(joinButton);
const disabled = (scope) =>
  new Function("scope", `with(scope){return ${joinButton.getText(ast)};}`)(
    scope,
  );
const allowed = context();
assert.equal(disabled(allowed.scope), false);
await handler("join", allowed.scope)();
assert.deepEqual(
  allowed.actions.find((action) => action[0] === "post"),
  [
    "post",
    "/tracking-rounds",
    { run_id: "source-v6", instrument_ids: ["600001.SH"] },
  ],
);
assert.deepEqual(
  allowed.actions.find((action) => action[0] === "loadRun"),
  ["loadRun", "receipt-v9"],
);
assert.ok(
  allowed.actions.findIndex((action) => action[0] === "loadRun") <
    allowed.actions.findIndex((action) => action[0] === "history"),
  "pin derived receipt before refreshing latest history",
);
assert.match(
  allowed.actions.find((action) => action[0] === "toast")[1],
  /已加入 1 只.*已沿用已保存结果并核验当前规则/,
);
assert.ok(
  allowed.actions.some((action) => action[0] === "error" && action[1] === ""),
);
const rejected = context({
  trackingGate: { canAdd: false, reason: "规则已变化" },
});
assert.equal(disabled(rejected.scope), true);
await handler("join", rejected.scope)();
assert.deepEqual(
  rejected.actions,
  [],
  "a blocked actual handler cannot POST even if invoked directly",
);
let resolveJoin;
const lateJoin = context({
  post: () =>
    new Promise((resolve) => {
      resolveJoin = resolve;
    }),
});
const joining = handler("join", lateJoin.scope)();
lateJoin.scope.runScopeRef.current = "version10-day18";
resolveJoin({
  added_count: 1,
  tracking_run_id: "receipt-v9",
  result_reused: true,
});
await joining;
assert.equal(
  lateJoin.actions.some(
    (action) => action[0] === "loadRun" || action[0] === "toast",
  ),
  false,
  "late tracking response cannot navigate or announce another current scope",
);
assert.ok(
  lateJoin.actions.some((action) => action[0] === "refresh"),
  "committed tracking still refreshes global counts",
);
const reading = context();
reading.scope.post = async (path, body) => {
  reading.actions.push(["post", path, body]);
  return { ...run, result_reused: true };
};
await handler("runStrategy", reading.scope)();
assert.deepEqual(
  reading.actions.find((action) => action[0] === "post"),
  [
    "post",
    "/strategies/strategy/runs?response_decision=matched",
    { request_key: "test-request" },
  ],
);
assert.equal(
  reading.actions.find((action) => action[0] === "setRun")[1].strategy_version,
  6,
  "the original result retains its source version",
);
assert.match(
  reading.actions.find((action) => action[0] === "toast")[1],
  /已读取今日结果：26 只满足.*沿用 V6.*当前 V9.*核验/,
);
assert.equal(
  reading.actions.some(
    (action) => action[0] === "startTask" || action[0] === "finishTask",
  ),
  false,
  "reading a completed result does not announce a selection task",
);
let resolveRun;
const lateRun = context({
  post: () =>
    new Promise((resolve) => {
      resolveRun = resolve;
    }),
});
const readingLate = handler("runStrategy", lateRun.scope)();
lateRun.scope.runScopeRef.current = "version9-day19";
resolveRun({ ...run, result_reused: true });
await readingLate;
assert.equal(
  lateRun.actions.some(
    (action) => action[0] === "setRun" || action[0] === "toast",
  ),
  false,
  "late read result cannot enter a changed day scope",
);
assert.equal(lateRun.scope.runSubmitting.current, false);
for (const name of ["join", "runStrategy"]) {
  let rejectRequest;
  const lateFailure = context({
    post: () =>
      new Promise((_, reject) => {
        rejectRequest = reject;
      }),
  });
  const request = handler(name, lateFailure.scope)();
  lateFailure.scope.runScopeRef.current = "another-strategy-scope";
  rejectRequest(
    Object.assign(Error("previous strategy failed"), { status: 409 }),
  );
  await request;
  assert.equal(
    lateFailure.actions.some((action) => action[0] === "error" && action[1]),
    false,
    `${name} cannot publish an error into another scope`,
  );
  assert.equal(
    lateFailure.actions.some((action) => action[0] === "retry"),
    false,
  );
  assert.ok(lateFailure.actions.some((action) => action[0] === "reload"));
}
const conflict = context({
  post: async () => {
    throw Object.assign(Error("规则已变化"), { status: 409 });
  },
});
await handler("join", conflict.scope)();
assert.ok(
  conflict.actions.some((action) => action[0] === "retry"),
  "a current-scope conflict refetches saved admission instead of leaving the old action enabled",
);
console.log(
  "Strategy tracking: server admission, original-version reuse, derived receipt selection and late-response isolation passed",
);
