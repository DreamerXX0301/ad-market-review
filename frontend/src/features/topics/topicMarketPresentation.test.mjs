import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

async function load(path) {
  const source = await fs.readFile(new URL(path, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(
    "data:text/javascript;base64," + Buffer.from(output).toString("base64")
  );
}

const {
  parseTopicMarketRanges,
  topicMemberCount,
  topicIntervalDays,
  topicMarketDay,
  topicMarketFieldReady,
  topicMarketValue,
  topicMarketRequest,
  topicMarketRows,
  topicPassesMarketRanges,
  topicSourceCode,
  visibleTopicMarketColumns,
} = await load("./topicMarketPresentation.ts");
const { sortTableRows } = await load("../../components/tableSort.ts");
const date = "2026-12-11";
const start = "2026-12-09";
const snapshot = "market-generation";
const all = visibleTopicMarketColumns(start);
const daily = visibleTopicMarketColumns("");
assert.equal(all.length, 6);
assert.equal(daily.length, 4);

const { ranges, error } = parseTopicMarketRanges(
  {
    return_7d_pct: { min: "-1.2", max: "2.5" },
    daily_limit_up_count: { min: "", max: "0" },
  },
  all,
);
assert.equal(error, undefined);
assert.equal(
  topicPassesMarketRanges(
    { return_7d_pct: -1.2, daily_limit_up_count: 0 },
    ranges,
  ),
  true,
);
assert.equal(
  topicPassesMarketRanges(
    { return_7d_pct: 2.5, daily_limit_up_count: 0 },
    ranges,
  ),
  true,
);
assert.equal(
  topicPassesMarketRanges(
    { return_7d_pct: 2.5001, daily_limit_up_count: 0 },
    ranges,
  ),
  false,
);
assert.equal(
  topicPassesMarketRanges(
    { return_7d_pct: 1, daily_limit_up_count: 1 },
    ranges,
  ),
  false,
);
assert.equal(
  topicPassesMarketRanges(
    {
      return_7d_pct: 1,
      daily_limit_up_count: null,
      daily_limit_up_observed_count: 0,
    },
    ranges,
  ),
  false,
  "observed lower bounds cannot substitute for an exact zero",
);
assert.equal(topicPassesMarketRanges(undefined, {}), true);
assert.equal(topicPassesMarketRanges(undefined, ranges), false);
assert.deepEqual(
  parseTopicMarketRanges({ range_limit_up_count: { min: "5", max: "" } }, daily)
    .ranges,
  {},
);
assert.ok(
  parseTopicMarketRanges({ daily_limit_up_count: { min: "-1", max: "2" } }, all)
    .error,
);
assert.ok(
  parseTopicMarketRanges(
    { daily_limit_up_count: { min: "0", max: "1.5" } },
    all,
  ).error,
);
assert.ok(
  parseTopicMarketRanges({ range_return_pct: { min: "1%", max: "2" } }, all)
    .error,
);
assert.ok(
  parseTopicMarketRanges({ range_return_pct: { min: "2", max: "1" } }, all)
    .error,
);

const rows = [
  { id: 1, value: null },
  { id: 2, value: 0.0044 },
  { id: 3, value: 0 },
  { id: 4, value: 0.0045 },
];
for (const [order, expected] of [
  ["asc", [3, 2, 4, 1]],
  ["desc", [4, 2, 3, 1]],
]) {
  assert.deepEqual(
    sortTableRows(rows, { key: "value", order }, (row) =>
      topicMarketValue(row.value, "%"),
    ).map((row) => row.id),
    expected,
  );
}
assert.equal(topicMarketValue("0", "家"), null);
assert.equal(topicMarketValue(0.5, "家"), null);
assert.equal(topicMarketValue(Infinity, "%"), null);

const dates = ["2026-12-04", "2026-12-07", start, "2026-12-10", date];
assert.equal(topicIntervalDays(dates, start, date), 3);
assert.equal(topicIntervalDays(dates, date, date), 1);
assert.equal(topicIntervalDays(dates, "2026-12-05", date), 0);
assert.equal(topicIntervalDays(dates, date, start), 0);
assert.equal(topicMarketRequest(date, "", start), null);
assert.equal(
  topicMarketRequest(date, snapshot, start, { view: "7d" }),
  "/topics/market-metrics?as_of=2026-12-11&snapshot_id=market-generation&view=7d",
);
assert.equal(
  topicMarketRequest(date, snapshot, ""),
  "/topics/market-metrics?as_of=2026-12-11&snapshot_id=market-generation",
);
assert.equal(
  topicMarketRequest(date, snapshot, start),
  "/topics/market-metrics?as_of=2026-12-11&snapshot_id=market-generation&range_start=2026-12-09",
);
const packet = { date, snapshot_id: snapshot, range_start: start, items: rows };
assert.equal(topicMarketRows(packet, date, snapshot, start), rows);
assert.equal(topicMarketRows(packet, date, snapshot, ""), null);
assert.equal(topicMarketRows(packet, start, snapshot, start), null);
assert.equal(topicMarketRows(packet, date, snapshot + "2", start), null);
const revision = "ac".repeat(32);
const dayPacket = { ...packet, range_start: null, revision };
assert.deepEqual(topicMarketDay(dayPacket, date, snapshot), { rows, revision });
assert.equal(topicMarketDay(dayPacket, start, snapshot), null);
assert.equal(topicMarketDay(dayPacket, date, snapshot + "2"), null);
assert.equal(
  topicMarketDay({ ...dayPacket, revision: revision + "\n" }, date, snapshot),
  null,
);
assert.equal(
  topicMarketDay({ ...dayPacket, range_start: start }, date, snapshot),
  null,
);
assert.equal(
  topicMarketRequest(date, snapshot, "", { view: "day" }),
  topicMarketRequest(date, snapshot, start, { view: "day" }),
);
assert.equal(
  topicMarketRequest(date, snapshot, start, { view: "day" }),
  "/topics/market-metrics?as_of=2026-12-11&snapshot_id=market-generation&view=day",
);
assert.equal(
  new URLSearchParams(
    topicMarketRequest(date, snapshot, start, { revision }).split("?")[1],
  ).get("revision"),
  revision,
);
assert.equal(
  topicMarketRows({ ...packet, revision }, date, snapshot, start, revision),
  rows,
);
assert.equal(
  topicMarketRows(
    { ...packet, revision: "ef".repeat(32) },
    date,
    snapshot,
    start,
    revision,
  ),
  null,
);
assert.equal(topicMarketRows(packet, date, snapshot, start, revision), null);
const configured = {
  daily_return_pct: { min: "-2", max: "" },
  range_limit_up_count: { min: "1", max: "" },
};
const staged = (stage) =>
  parseTopicMarketRanges(
    configured,
    all.filter(({ key }) => topicMarketFieldReady(key, stage)),
  ).ranges;
assert.deepEqual(staged("empty"), {});
assert.deepEqual(Object.keys(staged("day")), ["daily_return_pct"]);
assert.equal(
  topicPassesMarketRanges({ daily_return_pct: 1 }, staged("day")),
  true,
);
assert.equal(
  topicPassesMarketRanges(
    { daily_return_pct: 1, range_limit_up_count: 0 },
    staged("full"),
  ),
  false,
);
assert.equal(
  topicPassesMarketRanges(
    { daily_return_pct: 1, range_limit_up_count: 1 },
    staged("full"),
  ),
  true,
);
assert.equal(
  topicSourceCode({ source: "fuyao", topic_code: "884277.TI" }),
  "884277.TI",
);
assert.equal(
  topicSourceCode({ source: "eastmoney", topic_code: "884277.TI" }),
  "",
);
assert.equal(
  topicSourceCode({
    source: "fuyao",
    topic_code: null,
    topic_id: "fuyao-884277.TI",
  }),
  "",
);

console.log(
  "Topic market projection: closed filters, exact zero, unknown-last raw sorting, strict dates and stale-response isolation passed",
);

const bounds = parseTopicMarketRanges(
  { member_count: { min: "2", max: "4" } },
  [topicMemberCount],
);
assert.equal(topicPassesMarketRanges({ member_count: 2 }, bounds.ranges), true);
assert.equal(
  topicPassesMarketRanges(
    { member_count: null, observed_member_count: 3 },
    bounds.ranges,
  ),
  false,
);
assert.equal(
  topicPassesMarketRanges({ member_count: 5 }, bounds.ranges),
  false,
);
assert.ok(
  parseTopicMarketRanges({ member_count: { min: "0.5", max: "" } }, [
    topicMemberCount,
  ]).error,
);
assert.equal(topicMarketFieldReady("member_count", "empty"), true);
