import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Exercise the live TypeScript helpers and result UI without a database or browser.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "strategy-workspace-test",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return 'export * from "./DeskStrategyWorkflow";export {default as StrategyLibrary} from "./DeskStrategyLibrary";';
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
const code = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  strategyPages,
  strategyLocation,
  strategyAddress,
  usesZoneWatch,
  priceBand,
  directoryColumns,
  resultColumns,
  strategyOrdering,
  StrategyLibrary,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

for (const view of Object.keys(strategyPages)) {
  const hash = "#strategy?target_type=stock&view=" + view;
  assert.deepEqual(strategyLocation(hash), { target: "stock", view });
  assert.equal(
    strategyLocation(strategyAddress(hash, "sector", "results")).target,
    "sector",
  );
}
assert.deepEqual(strategyLocation("#strategy?view=zone"), {
  target: "stock",
  view: "zone",
});
assert.equal(
  strategyAddress("#strategy?x=keep&target_type=stock&view=drafts", "sector"),
  "#strategy?x=keep&target_type=sector",
);
assert.equal(
  strategyAddress("#market?date=2026-04-03", "stock", "results"),
  "#market?date=2026-04-03",
);
for (const invalid of [
  "view=__proto__",
  "view=constructor",
  "view=results&view=results",
  "view=&view=batch",
  "view=zone&target_type=sector",
  "target_type=stock&target_type=sector",
  "target_type=other",
  "view=editor?view=results",
]) {
  assert.equal(strategyLocation("#strategy?" + invalid), null);
}

const touch = { field: "horizontal_support_test", op: "==", value: true };
assert(usesZoneWatch({ any: [{ all: [touch] }] }));
assert(
  usesZoneWatch({
    history_event: {
      where: { all: [{ field: "horizontal_resistance_rejection" }] },
    },
  }),
);
assert(
  !usesZoneWatch({ name: "horizontal_support_test", field: "volume_ratio" }),
);
assert(!usesZoneWatch({ field: "horizontal_resistance_breakout" }));

const day = "2026-04-03",
  band = { lower_price: 8.106523, upper_price: 8.2, basis_date: "2026-04-02" };
assert.equal(priceBand(band, day), "8.106523–8.20");
for (const patch of [
  { basis_date: day },
  { basis_date: "2026-04-07" },
  { basis_date: "2026-02-29" },
  { basis_date: null },
  { lower_price: 0 },
  { lower_price: 9 },
  { lower_price: NaN },
  { upper_price: Infinity },
]) {
  assert.equal(priceBand({ ...band, ...patch }, day), "待核验");
}
assert.equal(priceBand(undefined, day), "待核验");

const data = [
  {
    name: "甲",
    version: 10,
    tracking_count: 0,
    close_price: 9,
    metrics: { change_pct: 0 },
    metrics_by_period: { D: { change_pct: 7 } },
  },
  {
    name: "乙",
    version: 2,
    tracking_count: 3,
    close_price: 10,
    metrics: { change_pct: 1 },
    metrics_by_period: { D: { change_pct: -1 } },
  },
  { name: "丙" },
];
const names = (rows) => rows.map((r) => r.name);
for (const stock of [true, false])
  for (const matched of [true, false]) {
    const columns = resultColumns(stock, false, matched);
    let changed;
    const { table } = strategyOrdering(
      columns,
      data,
      "pct-desc",
      (key) => (changed = key),
    );
    assert.deepEqual(
      names(table.rows),
      stock ? ["乙", "甲", "丙"] : ["甲", "乙", "丙"],
    );
    assert.equal(
      table.heads[table.sortControl.column],
      stock ? "默认周期涨幅" : "日涨幅",
    );
    assert.equal(table.heads.includes("选择"), matched);
    table.sortControl.onChange(
      table.heads.indexOf(stock ? "收盘" : "收盘点位"),
      "asc",
    );
    assert.equal(changed, "price-asc");
    const directory = directoryColumns(stock, matched);
    assert.deepEqual(
      names(strategyOrdering(directory, data, "version-asc").table.rows),
      ["乙", "甲", "丙"],
    );
    assert.equal(
      directory.some((c) => c.head === "跟踪"),
      stock,
    );
  }
assert.deepEqual(names(data), ["甲", "乙", "丙"]);
assert.deepEqual(
  names(
    strategyOrdering(resultColumns(true, true, true), data, "price-desc").table
      .rows,
  ),
  ["乙", "甲", "丙"],
);

{
  const picks = [
    { name: "甲", score: 3, bottom: 7, topic: "新能源" },
    { name: "乙", score: 1, bottom: 12, topic: "半导体" },
    { name: "丙" },
  ];
  const columns = resultColumns(true, true, false, null, {
    rank: (r) => r.score,
    lower: (r) => r.bottom,
  });
  let change;
  const sorted = (key) =>
    strategyOrdering(
      columns,
      picks,
      key,
      (k) => {
        change = k;
      },
      (r) => r.topic,
    ).table;
  assert.deepEqual(names(sorted("rank-asc").rows), ["乙", "甲", "丙"]);
  assert.deepEqual(names(sorted("lower-asc").rows), ["甲", "乙", "丙"]);
  assert.deepEqual(names(sorted("topics-desc").rows), ["甲", "乙", "丙"]);
  assert.deepEqual(names(sorted("topics-asc").rows), ["乙", "甲", "丙"]);
  assert.equal(sorted("topics-desc").sortControl.column, -1);
  assert.equal(sorted("default").sortControl.column, -2);
  assert.equal(
    sorted("basis-desc").sortControl.column,
    columns.findIndex((c) => c.head === "实际价格口径"),
  );
  sorted("default").sortControl.onChange(-1, "asc");
  assert.equal(change, "topics-asc");
}
const chosen = {
  strategy_id: "a",
  definition: { all: [touch] },
  name: "测试价区",
  period: "D",
  version: 2,
};
const run = {
  strategy_id: "a",
  strategy_version: 1,
  run_id: "sample",
  business_date: day,
  matched_count: 1,
  unknown_count: 1,
  unmatched_count: 0,
};
const row = { name: "样例", instrument_id: "600001.SH", close_price: 8.1 };
const note = { label: "回踩", key: "support", zone: band };
const model = {
  chosen,
  strategies: [chosen],
  result: { data: {} },
  batchSelection: { ids: ["a"] },
  run,
  runGate: { completed: true, runId: run.run_id },
  trackingGate: { canAdd: false, reason: "历史版本" },
  showResults: true,
  saved: { candidatesReady: true },
  history: { data: { items: [run] } },
  selected: new Set([row.instrument_id]),
  decision: "matched",
  candidates: [row],
  tableCandidates: [row],
  zoneFilter: { branch: "", priorityOnly: false, annualLimitOnly: false },
  zoneWatch: {
    notes: new Map([[row.instrument_id, [note]]]),
    branches: [
      { key: note.key, label: note.label, entries: [{ rank: 1, row }] },
    ],
  },
};
const render = (page, patch = {}) =>
  renderToStaticMarkup(
    createElement(StrategyLibrary, {
      page,
      model: { ...model, ...patch },
      versions: [],
    }),
  );
assert.match(render("saved"), /查看价区/);
assert.match(render("drafts"), /刷新后清空/);
const normal = render("results");
assert.match(normal, /运行 V1/);
assert.match(normal, /当前策略 V2/);
const changedBasis = render("results", {
  chosen: { ...chosen, price_basis: "forward" },
  run: { ...run, requested_price_basis: "none" },
});
assert.match(changedBasis, /运行 V1 · 未复权/);
assert.match(changedBasis, /当前策略 V2 · 本地前复权/);
assert.doesNotMatch(changedBasis, /按本地前复权编辑/);
assert.match(
  render("results", { chosen: { ...chosen, price_basis: "none" } }),
  /按本地前复权编辑/,
);
assert.doesNotMatch(normal, /筛选水平价区形态|价区（元）/);
assert.match(normal, /<button[^>]+disabled=""[^>]*>加入跟踪 1<\/button>/);
const zone = render("zone");
assert.match(zone, /价区（元）/);
assert.match(zone, /8\.106523–8\.20/);
assert.match(zone, /回踩 · 第 1 名/);
assert.doesNotMatch(
  render("zone", { zoneWatch: null }),
  /价区（元）|8\.106523/,
);
assert.doesNotMatch(
  render("results", { run: { ...run, strategy_id: "b" } }),
  /样例|加入跟踪/,
);
assert.doesNotMatch(
  render("results", { decision: "unknown" }),
  /加入跟踪|全选筛选命中/,
);
assert.doesNotMatch(
  render("results", { saved: { candidatesReady: false, restoring: true } }),
  /样例|加入跟踪/,
);
console.log(
  "Strategy workspace navigation, sorting, evidence and tracking guards passed.",
);
