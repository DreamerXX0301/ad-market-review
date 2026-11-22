import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const source = await fs.readFile(
  new URL("./strategyResultPresentation.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const {
  readStrategySelection: read,
  rememberStrategySelection: remember,
  resolvedStrategyId: resolve,
  savedRunNotice: notice,
  stockTrackingAdmission: admission,
  strategyResultReuseMessage: reuseMessage,
  strategyDecisionCounts,
  nextDecisionTab,
} = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) || null,
  setItem: (key, value) => storage.set(key, value),
};
remember("stock", "stock-2");
remember("sector", "sector-1");
remember("target", "sector");
assert.equal(read("stock"), "stock-2");
assert.equal(read("sector"), "sector-1");
assert.equal(read("target"), "sector");
assert.deepEqual(
  [...storage.values()],
  ["stock-2", "sector-1", "sector"],
  "only non-sensitive selection IDs are persisted",
);
assert.equal(
  resolve(
    [{ strategy_id: "stock-1" }, { strategy_id: "stock-2" }],
    read("stock"),
  ),
  "stock-2",
);
assert.equal(
  resolve([{ strategy_id: "stock-1" }], "deleted-strategy"),
  "stock-1",
);
assert.equal(resolve([], "stock-2"), "");
const run = {
  strategy_id: "stock-2",
  business_date: "2026-10-20",
  strategy_version: 7,
};
assert.equal(notice(null, { version: 7 }, "2026-10-20"), null);
const current = notice(run, { version: 7 }, "2026-10-20");
assert.equal(current.stale, false);
assert.equal(
  current.attention,
  false,
  "a current result does not repeat metadata in a full-width notice",
);
assert.match(current.context, /已保存结果.*2026-10-20.*V7/);
const dated = notice(run, { version: 7 }, "2026-10-21");
assert.equal(dated.stale, true);
assert.match(dated.message, /当前行情日 2026-10-21/);
const edited = notice(run, { version: 8 }, "2026-10-20");
assert.match(edited.message, /当前规则 V8/);
assert.match(
  notice(run, { version: 8 }, "2026-10-21", true).message,
  /上次已保存/,
);
assert.equal(dated.attention, true);
const chosen = {
  strategy_id: "stock-2",
  version: 9,
  run_availability: { business_date: "2026-10-20" },
};
const oldEquivalent = {
  ...run,
  strategy_version: 6,
  status: "completed",
  tracking_admission: {
    can_add: true,
    reason: null,
    current_strategy_version: 9,
    current_business_date: "2026-10-20",
    result_reused: true,
    source_run_id: "original-v6",
    source_strategy_version: 6,
  },
};
const reuseSnapshot = structuredClone(oldEquivalent);
assert.equal(admission(oldEquivalent, chosen, "2026-10-20").canAdd, true);
assert.equal(
  reuseMessage(oldEquivalent, chosen, "2026-10-20"),
  "沿用 V6 已保存结果，已按当前 V9 规则核验",
);
assert.equal(notice(oldEquivalent, chosen, "2026-10-20").stale, false);
assert.equal(notice(oldEquivalent, chosen, "2026-10-20").attention, true);
assert.match(
  notice(oldEquivalent, chosen, "2026-10-20").message,
  /沿用 V6.*当前 V9.*核验/,
);
assert.equal(
  admission(oldEquivalent, chosen, "2026-10-19").canAdd,
  true,
  "server business day remains independent of the market view date",
);
assert.equal(notice(oldEquivalent, chosen, "2026-10-19").stale, false);
assert.match(
  notice(oldEquivalent, chosen, "2026-10-19").message,
  /沿用 V6.*当前 V9.*核验/,
);
const changed = {
  ...oldEquivalent,
  tracking_admission: {
    ...oldEquivalent.tracking_admission,
    can_add: false,
    result_reused: false,
    reason: "选股规则已变化，请运行当前规则。",
  },
};
assert.equal(admission(changed, chosen).canAdd, false);
assert.match(admission(changed, chosen).reason, /规则已变化/);
assert.equal(
  reuseMessage(changed, chosen),
  "",
  "numeric versions never prove rule equivalence",
);
assert.equal(notice(changed, chosen, "2026-10-20").stale, true);
assert.equal(
  admission(oldEquivalent, { ...chosen, version: 10 }).canAdd,
  false,
  "late old-version admission cannot enable tracking",
);
assert.equal(
  admission(oldEquivalent, {
    ...chosen,
    run_availability: { business_date: "2026-10-21" },
  }).canAdd,
  false,
  "late old-day admission cannot enable tracking",
);
assert.equal(
  admission({ ...oldEquivalent, strategy_id: "other" }, chosen).canAdd,
  false,
);
const legacy = { ...run, status: "completed", strategy_version: 9 };
assert.equal(
  admission(legacy, chosen).canAdd,
  true,
  "older API fallback accepts the exact current completed version/day only",
);
assert.equal(
  admission({ ...legacy, strategy_version: 6 }, chosen).canAdd,
  false,
);
assert.equal(
  admission({ ...legacy, business_date: "2026-10-19" }, chosen).canAdd,
  false,
);
assert.equal(
  admission(
    { ...legacy, tracking_admission: { ...changed.tracking_admission } },
    chosen,
  ).canAdd,
  false,
  "explicit server rejection cannot fall back to matching version/day",
);
const receipt = {
  ...oldEquivalent,
  strategy_version: 9,
  result_reuse: {
    source_run_id: "original-v6",
    source_strategy_version: 6,
    target_strategy_version: 9,
  },
};
assert.match(notice(receipt, chosen, "2026-10-20").message, /沿用 V6.*当前 V9/);
assert.equal(reuseMessage(receipt, { ...chosen, version: 10 }), "");
assert.deepEqual(
  oldEquivalent,
  reuseSnapshot,
  "presentation keeps original run evidence unchanged",
);
assert.deepEqual(
  strategyDecisionCounts({
    matched_count: 0,
    counts: { matched: 9, unknown: 2 },
    unmatched_count: 100,
    items: [],
  }),
  { matched: 0, unknown: 2, unmatched: 100 },
);
assert.deepEqual(
  strategyDecisionCounts({
    items: [
      { decision: "matched" },
      { decision: "unknown" },
      { decision: "unmatched" },
      { decision: "unknown" },
    ],
  }),
  { matched: 1, unknown: 2, unmatched: 1 },
);
assert.deepEqual(strategyDecisionCounts({}), {
  matched: null,
  unknown: null,
  unmatched: null,
});
assert.equal(strategyDecisionCounts({ matched_count: "5" }).matched, null);
assert.equal(nextDecisionTab(2, "ArrowRight"), 0);
assert.equal(nextDecisionTab(0, "ArrowLeft"), 2);
assert.equal(nextDecisionTab(1, "Home"), 0);
assert.equal(nextDecisionTab(1, "End"), 2);
assert.equal(nextDecisionTab(1, "Enter"), null);
globalThis.localStorage = {
  getItem() {
    throw Error("blocked");
  },
  setItem() {
    throw Error("blocked");
  },
};
assert.equal(read("stock"), "");
assert.doesNotThrow(() => remember("stock", "stock-2"));
console.log(
  "Saved strategy results: isolated preferences, deleted selection fallback, dated/versioned history and retained prior result passed",
);
