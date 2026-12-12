import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Use the actual TS/TSX modules. No local database, API requests or build output.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "data-center-tests",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return ["coverageData", "centerData", "DeskQuoteCheck"]
            .map((name) => 'export * from "/src/features/desk/' + name + '"')
            .join("\n");
      },
    },
  ],
  build: {
    write: false,
    ssr: entry,
    minify: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const moduleCode = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  DeskQuoteCheck,
  verifiedQuoteCheck,
  verifiedReceipts,
  receiptStats,
  receiptLabel,
  receiptQuotes,
  slotNotes,
  taskProgress,
  ratio,
  pair,
  compared,
  datasetRange,
} = await import(
  "data:text/javascript;base64," + Buffer.from(moduleCode).toString("base64")
);
const day = "2026-05-08",
  snapshot = "daily-generation";
const listed = {
  name: "样例甲",
  instrument_id: "600001.SH",
  reason: "no_quote",
};
const outside = {
  name: "样例乙",
  instrument_id: "000002.SZ",
  reason: "outside",
};
const action = {
  name: "样例丙",
  instrument_id: "000003.SZ",
  reason: "corporate_action",
};
// An unmatched quote can lack a previous close. The two totals are independent.
const check = {
  expected: 3,
  matched: 2,
  missing: 1,
  outside: 1,
  unavailable: 2,
  omitted: 0,
  issues: [listed, outside, action, { ...outside, reason: "no_previous" }],
};
const breadth = {
  up: 1,
  flat: 0,
  down: 0,
  unknown: 2,
  total: 3,
  expected_current_universe: 3,
};
const summary = {
  version: "market-desk-summary-v1",
  date: day,
  snapshot_id: snapshot,
  breadth,
  quote_check: check,
};
const verify = (patch) =>
  verifiedQuoteCheck({ ...summary, ...patch }, day, snapshot);
assert.equal(verify({}), check);
for (const bad of [
  { snapshot_id: "old" },
  { date: "2026-05-07" },
  { version: "old" },
  { breadth: { ...breadth, unknown: 1 } },
  { breadth: { ...breadth, up: 2 } },
  { quote_check: null },
])
  assert.equal(verify(bad), null);
for (const bad of [
  { expected: 4 },
  { matched: "2" },
  { missing: 0 },
  { outside: 2 },
  { unavailable: 0 },
  { omitted: 1 },
  { issues: [listed, outside, action, action] },
  { issues: [listed, outside, action, { ...listed, reason: "no_previous" }] },
  {
    issues: [
      listed,
      { ...outside, instrument_id: listed.instrument_id },
      action,
      check.issues[3],
    ],
  },
  ...[
    { name: "" },
    { reason: "constructor" },
    { instrument_id: "000001" },
    { reason: "no_quote" },
  ].map((patch) => ({
    issues: [...check.issues.slice(0, 3), { ...check.issues[3], ...patch }],
  })),
])
  assert.equal(verify({ quote_check: { ...check, ...bad } }), null);
const bounded = {
  ...check,
  expected: 203,
  matched: 3,
  missing: 200,
  outside: 0,
  omitted: 2,
  issues: Array.from({ length: 200 }, (_, i) => ({
    ...listed,
    instrument_id: String(600100 + i) + ".SH",
  })),
};
assert.equal(
  verify({
    breadth: { ...breadth, expected_current_universe: 203 },
    quote_check: bounded,
  }),
  bounded,
);
const render = (result, quotes = false) =>
  renderToStaticMarkup(
    createElement(DeskQuoteCheck, { breadth, check: result, quotes }),
  );
assert.match(render(check), /公司行动 1/);
assert.match(render(check), /缺前日报价 1/);
assert.match(render(check, true), /当日缺报 1/);
assert.match(render(check, true), /名录外报价 1/);
assert.match(render(bounded), /另有 2 项没有逐股明细/);
assert.match(render(null), /名单和原因暂不展示/);
assert.equal((render(check).match(/aria-sort="none"/g) || []).length, 5);

const capture = {
  slot: "0935",
  label: "开盘观察",
  snapshot_id: "point",
  quality: "partial",
  collected_end_at: day + "T01:35:14Z",
  mainline: {
    available_at: day + "T09:35:15+08:00",
    topics_comparable: 1,
    topics_scanned: 2,
  },
  quotes: { scope: "observed", valid: 7, total: 8 },
  notes: ["有缺报", "有缺报"],
};
const membership = {
  snapshot_day: day,
  count: 2,
  dates: [{ date: "2026-05-01", count: 2 }],
};
const slots = ["auction", "0935", "noon", "close"].map((slot) =>
  slot === "0935"
    ? capture
    : {
        slot,
        snapshot_id: slot,
        label: slot,
        quality: "complete",
        collected_end_at: day + "T09:35:14+08:00",
      },
);
const data = {
  version: "desk-coverage-v1",
  snapshot_id: snapshot,
  date: day,
  membership,
  slots,
};
const receipt = (patch) =>
  verifiedReceipts({ ...data, ...patch }, day, snapshot);
assert.deepEqual(receipt({}), data);
assert.equal(receiptStats(slots).whole, true);
assert.equal(receiptStats(slots).partial, 1);
assert.equal(receiptStats([]).whole, false);
assert.equal(receiptStats([capture]).whole, false);
assert.equal(
  receiptStats([...slots, { slot: "1330", label: "午后", reason: "未留存" }])
    .whole,
  false,
);
assert.equal(receiptLabel(capture), "已留档 · 有缺项");
assert.equal(receiptLabel({ reason: "时间未通过核验" }), "回执待核");
assert.deepEqual(receiptQuotes(capture), {
  scope: "当档观察",
  valid: 7,
  total: 8,
});
assert.deepEqual(slotNotes(capture), [
  "有缺报",
  "当档观察中 1 只无可比涨跌",
  "主线扫描中 1 个题材不可比",
]);
assert.equal(receiptQuotes({ ...capture, slot: "auction" }), null);
assert.equal(
  receiptQuotes({
    ...capture,
    quotes: { scope: "observed", valid: 9, total: 8 },
  }),
  null,
);
assert.equal(
  receiptQuotes({
    ...capture,
    quotes: { scope: "observed", valid: 0, total: 0 },
  }),
  null,
);
assert.equal(
  compared({ mainline: { topics_comparable: 0, topics_scanned: 0 } }),
  "—",
);
assert.equal(
  receipt({
    membership: {
      ...membership,
      dates: [
        { date: day, count: 1 },
        { date: day, count: 1 },
      ],
    },
  }),
  null,
);
for (const bad of [
  { slot: "bogus" },
  { snapshot_id: " " },
  { snapshot_id: null },
  { collected_end_at: day + "T09:35:00" },
  { collected_end_at: "2026-05-07T09:35:14+08:00" },
  { mainline: { available_at: day + "T09:35:13+08:00" } },
  { mainline: { available_at: "2026-05-09T00:00:01+08:00" } },
])
  assert.equal(receipt({ slots: [{ ...capture, ...bad }] }), null);

for (const n of [-1, 101, NaN, "100", null]) assert.equal(taskProgress(n), "—");
assert.equal(taskProgress(99.9999), "<100%");
assert.equal(taskProgress(0.001), "<0.01%");
assert.equal(taskProgress(100), "100%");
assert.equal(taskProgress(0), "0%");
assert.equal(ratio(3, 2), null);
assert.equal(ratio(0, 2), 0);
assert.equal(pair(0, 0), "—");
const progress = {
  observed_count: 120,
  expected_count: 120,
  state: "known",
  scope_complete: true,
};
const measure = (patch) =>
  datasetRange({
    module: "calendar",
    row_count: 120,
    coverage_progress: { ...progress, ...patch },
  });
assert.equal(measure({}).label, "100%");
for (const bad of [
  { scope_complete: false },
  { coverage_status: "partial" },
  { expected_count: 0 },
  { expected_count: 119 },
  { observed_count: null },
  { state: "unknown" },
]) {
  assert.equal(measure(bad).rate, null);
  assert.notEqual(measure(bad).label, "100%");
}
assert.equal(
  measure({
    observed_count: 999999,
    expected_count: 1000000,
    scope_complete: false,
  }).label,
  "<100%",
);
const onDemand = datasetRange({
  module: "indicators",
  row_count: 120,
  coverage_progress: { state: "unknown", coverage_status: "on_demand" },
});
assert.equal(onDemand.label, "按需计算");
assert.equal(onDemand.unit, "条输入");
assert.equal(onDemand.rate, null);
assert.equal(
  datasetRange({ module: "daily_raw", row_count: 300 }, 3).note,
  "3 只上市日期待核实",
);
assert.equal(
  datasetRange({ module: "corporate_actions", row_count: 2 }).label,
  "已留存",
);
console.log(
  "Data center: dated receipts, independent quote scopes, honest percentages and sortable issues passed.",
);
