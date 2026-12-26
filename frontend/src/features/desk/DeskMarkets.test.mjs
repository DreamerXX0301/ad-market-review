import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";

// Bundle the actual data selectors in memory. These fixtures never enter market storage.
const entry = fileURLToPath(import.meta.url);
const modules = [
  "tableOrder",
  "DeskMarketsData",
  "DeskSectorsData",
  "sectorData",
  "DeskLadderMainlineData",
  "gainerData",
  "dragonData",
  "useStockTopics",
];
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-market-modules",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return modules
            .map(
              (k) =>
                "export * as " + k + ' from "/src/features/desk/' + k + '"',
            )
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
const code = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  tableOrder: { orderRows },
  DeskMarketsData: { completeMarketRows },
  DeskSectorsData: { sectorTableColumns, featuredColumns },
  sectorData: { bindSectorMetrics },
  DeskLadderMainlineData: { mainlineGroups, mainlineLevels },
  gainerData: { rankColumns, byRankFields, rankTags },
  dragonData: { disclosureSort },
  useStockTopics: {
    stockTopicBatches,
    stockTopicPage,
    stockTopicSortKey,
    mergeStockTopicPages,
  },
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const date = "2026-03-13",
  snapshot_id = "market-1",
  membership_snapshot_id = "catalog-1";
const ids = Array.from({ length: 201 }, (_, i) => String(i + 600001) + ".SH");
assert.deepEqual(stockTopicBatches(undefined, ids.join(",")), []);
assert.deepEqual(stockTopicBatches(date, ""), []);
assert.deepEqual(
  stockTopicPage(date, [ids[1], ids[0], ids[1], "000001.SH", "bad"]),
  stockTopicPage(date, ids.slice(0, 2)),
);
const pages = stockTopicBatches(date, ids.join(","));
assert.deepEqual(
  pages.map((p) => p.symbols.length),
  [100, 100, 1],
);
const industry = {
  source: "source",
  kind: "industry",
  topic_id: "1",
  name: "完整行业名称",
};
const concept = {
  ...industry,
  kind: "concept",
  topic_id: "2",
  name: "明确题材",
};
const makePage = (p) => ({
  date,
  snapshot_id,
  membership_day: date,
  membership_snapshot_id,
  version: "stock-topic-page-v1",
  state: "dated_partial",
  items: p.symbols.map((instrument_id) => ({
    instrument_id,
    industries: [industry],
    topics: [concept],
    topics_observed_date: date,
  })),
});
const next = new Map(pages.map((p) => [p.path, makePage(p)]));
const first = makePage(pages[0]);
const topicRows = await mergeStockTopicPages(
  pages,
  first,
  snapshot_id,
  async (path) => next.get(path),
);
assert.equal(topicRows.size, 201);
assert.equal(
  stockTopicSortKey(topicRows.get(ids[200]), date),
  "完整行业名称 · 明确题材",
);
assert.equal(stockTopicSortKey(topicRows.get(ids[0]), "2026-03-12"), null);
for (const patch of [
  { membership_snapshot_id: "changed" },
  { date: "2026-03-12" },
  { snapshot_id: "changed" },
  { state: "current_business_partial" },
  { items: [] },
]) {
  await assert.rejects(
    mergeStockTopicPages(pages, first, snapshot_id, async (path) => ({
      ...next.get(path),
      ...patch,
    })),
    /已更新/,
  );
}
assert.deepEqual(
  rankTags({
    industries: [industry],
    topics: [{ ...industry }, concept, concept],
  }),
  { industries: [industry], topics: [concept] },
);
assert.equal(rankColumns(false).length, 10);
assert.equal(rankColumns(true).length, 13);
assert.deepEqual(
  new Set(rankColumns(true).map(([key]) => key)),
  new Set(byRankFields.map(([key]) => key)),
);
const dragon = [
  { tags: ["T10"], industry: "方向2" },
  { tags: [], industry: null },
  { tags: ["T2"], industry: "方向10" },
];
for (const order of ["asc", "desc"]) {
  const expected =
    order === "asc" ? ["方向2", "方向10", null] : ["方向10", "方向2", null];
  assert.deepEqual(
    disclosureSort(
      dragon,
      "",
      { key: "industry", order },
      (r) => r.industry,
    ).map((r) => r.industry),
    expected,
  );
  assert.deepEqual(
    disclosureSort(dragon, "", { key: "tags", order }).map((r) => r.tags[0]),
    order === "asc" ? ["T2", "T10", undefined] : ["T10", "T2", undefined],
  );
}
const quoted = {
  source: "fuyao",
  topic_code: "880123.TI",
  quote_basis: "provider_index",
  quote_date: date,
  topic_id: "source-id",
  membership_snapshot_day: date,
  membership_observed_date: "2026-03-09",
  limit_up_count: 6,
};
const metric = {
  ...quoted,
  topic_id: "different-directory-id",
  return_7d_pct: -1.79,
  daily_limit_up_count: 0,
  daily_limit_up_observed_count: 0,
};
const projection = { date, snapshot_id, range_start: null, items: [metric] };
const bind = (stock = quoted, packet = projection) =>
  bindSectorMetrics([stock], packet, date, snapshot_id)[0];
const weekly = featuredColumns.find((c) => c.key === "return_7d_pct").read;
const limit = featuredColumns.find((c) => c.key === "_sector_limit_sort").read;
for (const key of ["return_7d_pct", "_sector_limit_sort"]) {
  assert.equal(
    featuredColumns.find((c) => c.key === key).read,
    sectorTableColumns(false).find((c) => c.key === key).read,
  );
}
assert.equal(weekly(bind()), -1.79);
assert.equal(limit(bind()), 0);
for (const change of [
  { snapshot_id: "other" },
  { date: "2026-03-12" },
  { items: [metric, metric] },
  { range_start: date },
]) {
  const row = bind(quoted, { ...projection, ...change });
  assert.equal(weekly(row), null);
  assert.equal(limit(row), null);
}
for (const change of [
  { source: "other" },
  { quote_source: "other" },
  { date: "2026-03-12" },
  { topic_code: "880124.TI" },
]) {
  const row = bind({ ...quoted, ...change });
  assert.equal(weekly(row), null);
  assert.equal(limit(row), null);
}
const unavailable = bind({ ...quoted, membership_observed_date: "2026-03-07" });
assert.equal(weekly(unavailable), -1.79);
assert.equal(limit(unavailable), null);
const partial = bind(quoted, {
  ...projection,
  items: [
    {
      ...metric,
      daily_limit_up_count: null,
      daily_limit_up_observed_count: 5,
      daily_limit_up_reason: "报价不全",
    },
  ],
});
assert.equal(weekly(partial), -1.79);
assert.equal(limit(partial), null);
assert.equal(partial._sector_metrics.daily_limit_up_observed_count, 5);
assert.equal(orderRows([partial, bind()], limit, "asc").at(-1), partial);
assert.equal(orderRows([partial, bind()], limit, "desc").at(-1), partial);
const noIndex = bind(quoted, {
  ...projection,
  items: [{ ...metric, return_7d_pct: null }],
});
assert.equal(weekly(noIndex), null);
assert.equal(limit(noIndex), 0);
const counts = [2, 10, 0, null].map((count) => ({
  sector_activity_10d: {
    amount: {
      expected_days: 10,
      observed_days: 10,
      state: count == null ? "unknown" : "complete",
      count,
    },
  },
}));
assert.equal(sectorTableColumns(true).length, 8);
const volume = sectorTableColumns(false).find(
  (c) => c.key === "activity_amount",
).read;
assert.deepEqual(orderRows(counts, volume, "desc").map(volume), [
  10,
  2,
  0,
  null,
]);
assert.deepEqual(orderRows(counts, volume, "asc").map(volume), [
  0,
  2,
  10,
  null,
]);

const catalog = {
  membership_coverage: {
    source_snapshot_id: membership_snapshot_id,
    source_snapshot_day: date,
  },
  date,
  snapshot_id,
  total: 1202,
};
const rows = Array.from({ length: catalog.total }, (_, i) => ({
  id: i,
  amount: i + 1,
}));
const page1 = { ...catalog, items: rows.slice(0, 1000) };
const calls = [];
async function fetchPage(path) {
  const params = new URL(path, "https://test.invalid").searchParams;
  const page = Number(params.get("page")),
    page_size = Number(params.get("page_size"));
  calls.push([page, page_size]);
  return {
    ...catalog,
    page,
    page_size,
    items: rows.slice((page - 1) * page_size, page * page_size),
  };
}
const path = "/market/sectors?date=" + date + "&limit=1000";
const full = await completeMarketRows(path, page1, fetchPage);
assert.deepEqual(calls, [
  [6, 200],
  [7, 200],
]);
assert.deepEqual(full.items, rows);
assert.equal(page1.items.length, 1000);
assert.equal(orderRows(full.items, (r) => r.amount, "desc")[0].id, 1201);
for (const patch of [
  { date: "2026-03-12" },
  { snapshot_id: "v2" },
  { total: 1201 },
  { membership_coverage: {} },
  { page: 5 },
  { items: [] },
  { quote_as_of: "new" },
  { review_revision: "different-public-records" },
]) {
  await assert.rejects(
    completeMarketRows(path, page1, async (path) => ({
      ...(await fetchPage(path)),
      ...patch,
    })),
    /已变化/,
  );
}

const item = (i, height, sourceReason) => ({
  stock: { name: "测试股" + i, instrument_id: ids[i] },
  height,
  sourceReason,
  evidence: {},
});
const [a, b, c] = [
  item(0, 3, "测试题材+原文"),
  item(1, 1, "示例"),
  item(2, null, "无板高"),
];
const group = { name: "测试题材", key: "base", items: [a, b, c] };
const plan = {
  available: true,
  groups: [group],
  otherGroups: [],
  individualCues: [],
  relatedGroups: [group, { name: "另一方向", key: "other", items: [a] }],
};
assert.equal(
  mainlineGroups({ ...plan, available: false }, "primary", "").length,
  0,
);
const [normal] = mainlineGroups(plan, "primary", "");
assert.equal(normal.high, 3);
assert.deepEqual(normal.leaders, [a.stock]);
assert.deepEqual(mainlineLevels(normal.items), {
  all: [a, b, c],
  first: [b],
  streak: [a],
  unknown: [c],
});
assert.deepEqual(mainlineGroups(plan, "primary", ids[1])[0].items, [b]);
assert.deepEqual(
  mainlineGroups(plan, "related", "另一方向").map((g) => g.key),
  ["other"],
);
assert.deepEqual(
  mainlineGroups(plan, "related", "原文").map((g) => g.key),
  ["base", "other"],
);
assert.equal(mainlineGroups(plan, "primary", "示例")[0].high, 1);
assert.equal(mainlineGroups(plan, "primary", "无板高")[0].high, null);
assert.equal(mainlineGroups(plan, "primary", "未收录的方向").length, 0);
console.log(
  "Desk markets · ranking, seat tags, sector order, snapshots, pagination and mainline selection passed.",
);
