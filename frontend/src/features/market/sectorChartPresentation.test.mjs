import assert from "node:assert/strict";
import { loadStudio } from "../desk/studioTestUtils.mjs";
const {
  membershipChartTarget: memberChart,
  sectorChartTarget: target,
  sectorChartRequest: request,
  sectorChartIssue: issue,
  sectorTrackingDay: dayFor,
  sectorCoverage: coverage,
  sectorTaskMatches: matches,
  sectorTaskProgress: progress,
} = await loadStudio("../market/sectorChartPresentation.ts");
const date = "2026-10-20",
  code = "881101.TI";
const industry = { topic_code: code, name: "半导体", kind: "industry" };
const membership = { ...industry, source: "fuyao", source_code: code };
assert.equal(memberChart(membership).topicCode, code);
assert.equal(memberChart({ ...membership, source: "local-manual" }), null);
assert.equal(memberChart({ ...membership, source_code: undefined }), null);
assert.equal(memberChart({ ...membership, source_code: "bad" }), null);
assert.equal(memberChart({ ...membership, kind: "stock" }), null);
const direct = target({
  ...industry,
  members_available: false,
  membership_match_type: "unavailable",
});
assert.equal(
  direct.topicCode,
  code,
  "missing historical members must not gate the index chart",
);
assert.equal(direct.proxy, false);
assert.equal(
  target({ topic_id: "fuyao-885431.TI", kind: "concept", name: "概念" })
    .topicCode,
  "885431.TI",
);
const flow = { topic_code: "BK0001", name: " 半导体 ", kind: "industry" };
const proxy = target(flow, [industry, { ...industry }]);
assert.equal(proxy.topicCode, code);
assert.equal(proxy.proxy, true);
assert.match(proxy.notice, /同名同花顺行业指数/);
assert.match(proxy.notice, /分别计算/);
assert.equal(
  target(flow, [industry, { ...industry, topic_code: "884001.TI" }]).topicCode,
  null,
  "ambiguous names must not guess an index",
);
assert.equal(
  target({ ...flow, kind: "concept" }, [industry]).topicCode,
  null,
  "industry proxy is not a concept map",
);
assert.equal(
  target(flow, [{ ...industry, name: "半导体及元件" }]).topicCode,
  null,
  "partial name match is not evidence",
);
assert.equal(target(flow, []).topicCode, null);
assert.equal(target({ topic_id: 123, name: null }).topicCode, null);
assert.equal(
  target(flow, [{ name: 10, kind: "industry", topic_code: code }]).topicCode,
  null,
);
assert.equal(
  request(code, date),
  "/market/sector-chart?topic_code=881101.TI&date=2026-10-20",
);
assert.equal(request("BK0001", date), null);
assert.equal(request(code, "yesterday"), null);
assert.equal(request(code, "2026-02-31"), null);
const prior = "2026-10-19";
const round = { valuation_date: date, end_business_date: prior };
assert.equal(dayFor({}, date), date);
assert.equal(dayFor({ valuation_date: prior }, date), prior);
assert.equal(dayFor(round, date), prior);
assert.equal(
  dayFor({ ...round, event_id: "notice", business_date: "2026-10-15" }, date),
  "2026-10-15",
);
assert.equal(
  dayFor({ ...round, event_id: "notice" }, date),
  "",
  "an unverified trigger must not use the current day",
);
assert.equal(dayFor({ valuation_date: "2026-13-02" }, date), "");
const bar = {
  date,
  open: 105,
  low: 100,
  high: 110,
  close: 103,
  volume: null,
  amount: null,
};
const plot = {
  instrument: { kind: "index", instrument_id: code, thscode: code },
  topic_code: code,
  as_of: date,
  period: "D",
  snapshot_id: "one",
  price_basis: "none",
  price_unit: "点",
  available: true,
  bars: [{ ...bar, date: "2026-10-16" }, bar],
  coverage: {
    requested_start: "2026-10-15",
    requested_end: date,
    start: "2026-10-16",
    end: date,
    missing_count: 2,
    missing_dates: ["2026-10-15", prior],
    amount_unknown_count: 2,
    volume_unknown_count: 2,
  },
  members_available: false,
};
const check = (changes) => issue({ ...plot, ...changes }, code, date, "D");
assert.equal(check({}), "");
assert.equal(
  issue(
    {
      ...plot,
      period: "W",
      coverage: { ...plot.coverage, start: "2026-10-15" },
    },
    code,
    date,
    "W",
  ),
  "",
  "daily coverage may start before the first weekly close",
);
assert.equal(check({ available: false, bars: [], coverage: {} }), "");
assert.equal(
  check({ cache_as_of: "2026-10-22", projected_from_later_cache: true }),
  "",
);
for (const changes of [
  { instrument: { ...plot.instrument, kind: "stock" } },
  { instrument: { ...plot.instrument, thscode: "881102.TI" } },
  { instrument: { ...plot.instrument, instrument_id: "881102.TI" } },
  { instrument: { ...plot.instrument, code: "881102" } },
  { instrument: { ...plot.instrument, exchange: "SH" } },
  { topic_code: "881102.TI" },
  { cache_source_request: { topic_code: "881102.TI" } },
  {
    coverage: { ...plot.coverage, source_request: { topic_code: "881102.TI" } },
  },
  { as_of: prior },
  { period: "W" },
  { snapshot_id: " " },
  { snapshot_id: null },
  { price_basis: "forward_event_affine" },
  { requested_price_basis: "forward" },
  { price_unit: "元" },
  { amount_unit: "shares" },
  { coverage: { ...plot.coverage, requested_start: prior } },
  { coverage: { ...plot.coverage, requested_end: prior } },
  { coverage: { ...plot.coverage, start: prior } },
  { coverage: { ...plot.coverage, start: "2026-10-14" } },
  { coverage: { ...plot.coverage, end: prior } },
  { cache_as_of: prior },
  { cache_as_of: "2026-10-21" },
  { bars: [] },
  { bars: [bar, bar] },
  { bars: [bar, { ...bar, date: "2026-10-21" }] },
  { bars: [{ ...bar, date: prior }, { ...bar, date: "2026-10-16" }, bar] },
  { bars: [{ ...bar, price_basis: "forward_event_affine" }] },
  { bars: [{ ...bar, thscode: "881102.TI" }] },
  { bars: [{ ...bar, instrument_id: "881102.TI" }] },
  { bars: [{ ...bar, close: 0 }] },
  { bars: [{ ...bar, low: 106 }] },
  { bars: [null] },
  { available: false },
])
  assert.ok(check(changes), JSON.stringify(changes));
assert.match(
  check({ bars: [{ ...bar, date: prior }], coverage: { end: prior } }),
  /不能用 2026-10-19 的点位代替/,
);
assert.deepEqual(coverage(plot).dates, ["2026-10-15", prior]);
assert.equal(coverage({ coverage: { missing_count: -1 } }).missing, null);
const task = {
  job_id: "fixture-task",
  status: "queued",
  target_date: date,
  parameters: { operation: "sector_chart", topic_code: code, as_of: date },
};
assert.equal(matches(task, code, date), true);
assert.equal(matches(task, code, date, task.job_id), true);
assert.equal(matches(task, code, date, "another-task"), false);
for (const invalid of [
  null,
  { ...task, job_id: " " },
  { ...task, target_date: "2026-10-19" },
  { ...task, parameters: { ...task.parameters, topic_code: "885431.TI" } },
  { ...task, parameters: { ...task.parameters, as_of: "2026-10-19" } },
  {
    ...task,
    parameters: { ...task.parameters, operation: "market_supplement" },
  },
  { ...task, parameters: { topic_code: code, date } },
])
  assert.equal(
    matches(invalid, code, date),
    false,
    "other board/date/task scope must not be adopted",
  );
assert.equal(progress(task).progress, 0);
assert.equal(progress(task).statusLabel, "排队等待");
assert.equal(
  progress({ status: "running", progress: 42, stage: "核验日线" }).progress,
  42,
);
assert.equal(
  progress({ status: "running", progress: 42, stage: "核验日线" }).stage,
  "核验日线",
);
for (const value of [null, undefined, NaN, Infinity, -1, 101, "20", true])
  assert.equal(
    progress({ status: "running", progress: value }).progress,
    null,
    "unknown progress must never increase on its own",
  );
assert.equal(progress({ status: "running" }).progressLabel, "进度待确认");
assert.equal(progress({ status: "partial", progress: 99 }).progress, 100);
assert.equal(progress({ status: "partial" }).complete, true);
for (const status of ["failed", "paused", "cancelled", "canceled"]) {
  assert.equal(progress({ status }).active, false);
  assert.equal(progress({ status }).complete, false);
}
assert.equal(
  progress({ status: "failed", error_summary: "来源限流" }).message,
  "来源限流",
);
assert.match(progress({ status: "paused" }).message, /手动继续/);
console.log(
  "sector charts: independent price/member capability, strict unique industry proxy, task/date isolation, real progress and manual interrupted states passed",
);
