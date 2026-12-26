import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

// Import the actual browser modules, including their TS/JSX and styles, without
// requiring a database or an example of a user's imported market records.
const entry = fileURLToPath(import.meta.url);
const modules = [
  "replayData",
  "relatedTopics",
  "RelatedTags",
  "useStockTopics",
  "centerData",
  "sourceData",
  "aiQuestions",
  "DeskAIContext",
  "topicData",
  "researchData",
  "backtestData",
  "deskData",
  "pulseData",
  "sectorData",
  "auctionData",
  "noonData",
  "moodData",
  "gainerData",
  "dragonData",
  "drawingSettings",
  "coreData",
  "watchData",
  "trackData",
  "DeskTrackingRecords",
  "ruleData",
  "DeskTimeDetails",
  "DeskRound",
  "DeskShifts",
  "DeskEvolution",
  "Prototype",
];
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-modules",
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
    /\b(from|import) "([^".][^"]*)"/g,
    (_, keyword, id) => keyword + " " + JSON.stringify(import.meta.resolve(id)),
  );
const desk = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const {
  deskData: home,
  pulseData: pulse,
  sectorData: sector,
  auctionData: auction,
  noonData: noon,
  moodData: mood,
  gainerData: gain,
  dragonData: dragon,
  drawingSettings: draw,
  coreData: core,
  watchData: watch,
  trackData: track,
  ruleData: rules,
  DeskTimeDetails: details,
  DeskRound: round,
  DeskShifts: shifts,
  DeskEvolution: evolution,
  Prototype: ui,
} = desk;
const render = (C, p) => renderToStaticMarkup(createElement(C, p));
const day = "2026-04-10",
  previous = "2026-04-09",
  snapshot = "frozen",
  id = "000001.SH",
  symbol = "600001.SH",
  board = "881001.TI";
const bt = desk.backtestData,
  dates = Array.from(
    { length: 10 },
    (_, i) => "2026-04-" + String(i + 1).padStart(2, "0"),
  );
const inputs = {
  availability: {
    available: true,
    min_date: dates[0],
    max_date: day,
    min_sessions: 10,
  },
  strategiesReady: true,
  chosenStrategy: { strategy_id: "a" },
  marketDates: dates,
  start: dates[0],
  end: day,
  config: Object.fromEntries(bt.parameters.map(([k, , min]) => [k, min])),
};
assert.equal(bt.backtestChecks(inputs).problems.length, 0);
assert.match(
  bt.backtestChecks({ ...inputs, start: dates[1] }).problems[0],
  /9 个交易日/,
);
assert.match(
  bt.backtestChecks({
    ...inputs,
    availability: {
      ...inputs.availability,
      available: false,
      reason: "预热不够",
    },
  }).problems[0],
  /预热不够/,
);
for (const values of [
  { hold_days: 1.5 },
  { max_positions: 21 },
  { initial_capital: 999 },
  { position_pct: 0 },
  { exit_ma: 17 },
  { slippage_bps: "" },
]) {
  assert.equal(
    bt.backtestChecks({ ...inputs, config: { ...inputs.config, ...values } })
      .problems.length,
    1,
  );
}
assert.deepEqual(
  bt.ledgerOf({ end_date: day, positions: [{ date: previous }, { date: day }] })
    .positions,
  [{ date: day }],
);
assert.deepEqual(bt.exitOptions, [0, 5, 10, 20, 30, 60, 250]);
const bar = { date: day, open: 8, close: 10, high: 11, low: 7 };
const head = {
  date: day,
  as_of: day,
  snapshot_id: snapshot,
  period: "D",
  price_basis: "none",
  amount_unit: "CNY",
  price_unit: "点",
  bars: [bar],
};
const data = {
  ...head,
  version: "market-desk-v1",
  instrument_id: id,
  indices: Object.keys(home.indexNames).map((instrument_id) => ({
    date: day,
    instrument_id,
    trend: [],
  })),
};
assert.equal(home.boundDesk(data, day, id, "D"), data);
const dayIndex = {
  date: day,
  close: 3629.1,
  trend: [
    { date: previous, close: 3652.71 },
    { date: day, close: 3629.1 },
  ],
  amount: 851878480000,
  amount_change: 48097110000,
  amount_previous_date: previous,
};
assert.equal(home.indexDelta(dayIndex).points.toFixed(2), "-23.61");
assert.equal(
  home.signedAmount(home.indexDelta(dayIndex).turnover),
  "+480.97亿",
);
assert.equal(home.indexDelta({ ...dayIndex, amount_change: 0 }).turnover, 0);
assert.equal(
  home.indexDelta({ ...dayIndex, amount_previous_date: day }).turnover,
  null,
);
assert.equal(
  home.indexDelta({ ...dayIndex, amount_change: 9e11 }).turnover,
  null,
);
assert.equal(home.indexDelta({ ...dayIndex, close: 3628 }).points, null);
assert.equal(
  home.indexDelta({
    ...dayIndex,
    trend: [{ date: previous, close: null }, dayIndex.trend[1]],
  }).points,
  null,
);
assert.equal(
  home.indexDelta({ ...dayIndex, trend: [dayIndex.trend[1]] }).points,
  null,
);
assert.equal(home.indexDelta(dayIndex, true).points, null);
assert.equal(home.indexDelta(dayIndex, true).turnover, 48097110000);
for (const patch of [
  { period: "W" },
  { date: previous },
  { price_basis: "forward" },
  { amount_unit: "万" },
  { bars: [bar, bar] },
  { bars: [{ ...bar, high: 9 }] },
  { indices: [...data.indices].reverse() },
]) {
  assert.equal(home.boundDesk({ ...data, ...patch }, day, id, "D"), null);
}
assert.equal(home.deskPath("2026-02-29", id, "D"), null);
assert.equal(home.deskPath(day, symbol, "D"), null);
assert.equal(home.closePath(day, ""), null);
assert.equal(
  home.pathFor(
    [1, null, 0, 2],
    (x) => x,
    (y) => y,
  ),
  "M0.00 1.00M2.00 0.00L3.00 2.00",
);
const rs = desk.researchData;
const study = {
  ...head,
  version: "instrument-window-v1",
  instrument_id: symbol,
  kind: "stock",
  price_unit: "元",
  quote: { date: day, close: 10, amount: 0 },
};
assert.equal(rs.studyPlot(study, symbol, day, "D"), study);
{
  const adjustment = { anchor: day, usable: true, events_count: 2 };
  const adjusted = {
    ...study,
    price_basis: "forward_event_affine",
    requested_price_basis: "forward",
    adjustment,
  };
  const raw = {
    ...adjusted,
    price_basis: "none",
    adjustment: { anchor: day, usable: false, reason: "公司行动待核" },
  };
  const read = (x) => rs.studyPlot(x, symbol, day, "D", "forward");
  assert.equal(read(adjusted), adjusted);
  assert.equal(read(raw), raw);
  for (const invalid of [
    study,
    { ...adjusted, price_basis: "none" },
    { ...adjusted, requested_price_basis: "none" },
    { ...adjusted, adjustment: { ...adjustment, anchor: previous } },
    { ...adjusted, adjustment: { ...adjustment, events_count: -1 } },
    { ...raw, adjustment: { anchor: day, usable: false } },
    { ...adjusted, kind: "index", price_unit: "点" },
  ])
    assert.equal(read(invalid), null);
  assert.equal(rs.studyPlot(raw, symbol, day, "D"), null);
}
for (const patch of [
  { as_of: previous },
  { quote: { date: previous, close: 10 } },
  { quote: { date: day, close: 12 } },
  { bars: [bar, bar] },
  { kind: "index" },
  { price_basis: "forward" },
])
  assert.equal(rs.studyPlot({ ...study, ...patch }, symbol, day, "D"), null);
assert.equal(
  rs.studyStats(
    { data_date: day, snapshot_id: "old", instrument_id: symbol },
    study,
  ),
  null,
);
const choices = {
  version: "research-choices-v1",
  date: day,
  snapshot_id: "current",
  query: "q",
  items: [{ date: day, kind: "stock", instrument_id: symbol, change_pct: 0 }],
};
assert.equal(rs.studySymbols(choices, day, "q"), choices.items);
assert.equal(rs.studySymbols(choices, day, "abc"), null);
assert.equal(
  rs.studySymbols(
    { ...choices, items: [{ ...choices.items[0], kind: "industry" }] },
    day,
    "q",
  ),
  null,
);
const summary = {
  ...head,
  version: "market-desk-summary-v1",
  breadth: { up: 1, flat: 0, down: 2, unknown: 1, total: 4 },
  top_amount: [],
  top_gainers: [],
};
assert.equal(home.boundSummary(summary, day), summary);
assert.equal(
  home.boundSummary(
    { ...summary, breadth: { ...summary.breadth, unknown: 0 } },
    day,
  ),
  null,
);
const close = {
  version: "mainline-review-v1",
  date: day,
  slot: "close",
  snapshot_id: snapshot,
};
assert.equal(home.boundReview(close, day, "other"), null);
assert.equal(home.boundReview(close, day, snapshot), close);
const sectorSlice = {
  ...head,
  version: "sector-window-v1",
  window: 250,
  instrument_id: board,
};
assert.equal(
  sector.sectorPlot(sectorSlice, board, day, snapshot, "D"),
  sectorSlice,
);
assert.equal(sector.sectorPlot(sectorSlice, board, day, "other", "D"), null);
assert.equal(sector.sectorWindowPath(board, day, "W", 20), null);
assert.equal(sector.sectorWindowPath("同名板块", day, "D", 20), null);
const trend = {
  ...sectorSlice,
  window: 20,
  bars: Array.from({ length: 20 }, (_, i) => ({
    date: new Date(Date.parse(day) - (19 - i) * 86400000)
      .toISOString()
      .slice(0, 10),
    close: 10,
  })),
};
const topic = { topic_code: board, quote_date: day, close: 10 };
assert.equal(sector.sectorTrend(topic, trend, day, snapshot).length, 20);
assert.equal(
  sector.sectorTrend({ ...topic, close: 11 }, trend, day, snapshot),
  null,
);
assert.equal(
  sector.sectorTrend(
    topic,
    { ...trend, bars: trend.bars.slice(1) },
    day,
    snapshot,
  ),
  null,
);

const obs = { date: day, snapshot_id: snapshot, content_sha256: "abc" };
const ac = {
  date: day,
  snapshot_id: snapshot,
  state: "available",
  version: "auction-close-review-v1",
  auction_content_sha256: "abc",
};
assert.equal(auction.auctionCloseFor(obs, ac), ac);
assert.equal(
  auction.auctionCloseFor(obs, { ...ac, auction_content_sha256: "changed" }),
  null,
);
const sample = {
  instrument_id: symbol,
  auction_pct: 0,
  auction_price: 10,
  state: "observed",
};
assert.deepEqual(
  auction.auctionStats([
    sample,
    { ...sample, auction_pct: 2 },
    { state: "missing", auction_pct: -2 },
  ]),
  { count: 2, avg: 1, median: 1 },
);
const receipt = {
  ...obs,
  previous_date: previous,
  previous_review: { date: previous },
};
const item = { ...sample, previous_state: "limit_up" };
const feedback = {
  ...receipt,
  version: "auction-feedback-v1",
  coverage: { requested: 1 },
  groups: [{ items: [item] }],
};
assert.equal(
  auction.auctionEvents(receipt, [sample], feedback)[0].event,
  "涨停",
);
assert.equal(
  auction.auctionEvents(receipt, [sample], {
    ...feedback,
    groups: [{ items: [item, item] }],
  }),
  null,
);
const packet = { ...obs, review: { ...obs, noon_sha256: "abc" } };
assert.equal(noon.noonComparison(day, obs, packet), packet.review);
assert.equal(
  noon.noonComparison(day, obs, { ...packet, snapshot_id: "different" }),
  null,
);
assert.equal(
  noon.visibleNoonCodes([
    { instrument_id: symbol },
    { instrument_id: symbol },
    { instrument_id: board },
  ]),
  "600001",
);
const noonAt = {
  slot: "noon",
  id: snapshot,
  date: day,
  collected_end_at: day + "T11:31:10+08:00",
};
assert.equal(
  noon.noonTimeline(
    day,
    { ...obs, collected_end_at: noonAt.collected_end_at },
    { date: day, anchors: [noonAt, noonAt] },
  ).size,
  0,
);

const point = (slot, time, sectorName) => ({
  slot,
  id: slot,
  date: day,
  collected_end_at: day + "T" + time + "+08:00",
  market_pulse: {
    indices: [{ instrument_id: id, latest_price: 10, change_pct: 0 }],
  },
  rotation_sectors: [
    {
      name: sectorName,
      kind: "concept",
      instrument_id: board,
      price_basis: "none",
      latest_price: 10,
      change_pct: 2,
    },
  ],
});
const samples = new Map([
  ["0935", point("0935", "09:35:11", "已知方向")],
  ["0945", point("0945", "09:45:10", "后续方向")],
]);
assert.equal(pulse.pulseAt(day, "0935", samples).series.length, 1);
const amountSample = point("0935", "09:35:08", "本档");
const compared = amountSample.market_pulse.indices[0];
compared.amount = 90;
compared.amount_comparison = {
  comparable_count: 1,
  previous_date: previous,
  previous_amount: 110,
  comparison_amount: 90,
  change_from_previous: -20,
};
const amountDelta = () =>
  home.indexDelta(
    pulse.pulseAt(day, "0935", new Map([["0935", amountSample]])).quotes[0],
    true,
  );
assert.equal(amountDelta().turnover, -20);
compared.amount_comparison.comparison_amount = 99;
assert.equal(amountDelta().turnover, null);
compared.amount_comparison.comparison_amount = 90;
compared.amount_comparison.previous_date = day;
assert.equal(amountDelta().turnover, null);
assert.equal(
  pulse.sampleIndex(
    { indices: [{ instrument_id: id }, { instrument_id: id }] },
    id,
  ),
  null,
);
assert.equal(pulse.pulseAt(previous, "0935", samples), null);
const later = new Map(samples);
later.set("0935", point("0935", "09:46:00", "迟到"));
assert.equal(pulse.pulseAt(day, "0945", later).series[0].point, null);
assert.equal(pulse.rotationAt(day, "0945", later)[0].known, false);
const rotation = render(details.RotationTable, {
  date: day,
  slot: "0935",
  samples,
});
assert.match(rotation, /已知方向/);
assert.match(rotation, /第 1 名/);
assert.doesNotMatch(rotation, /后续方向/);
assert.deepEqual(
  details.dayViews.map((pair) => pair[1]),
  [
    "累计简报",
    "本段板况",
    "封板梯队",
    "炸板观察",
    "昨日反馈",
    "方向档案",
    "轮动回放",
  ],
);
const brief = {
  slot: "0935",
  sections: [
    {
      slot: "0935",
      label: "09:35 开盘观察",
      summary: "上证指数-1.25%，上涨564只，下跌4898只。",
      status: "partial",
      highlights: [
        {
          id: "one",
          kind: "leading",
          sector_id: board,
          sector_name: "方向甲",
          text: "方向甲 +2.99%，<script>不可作为HTML</script>",
        },
      ],
    },
    { slot: "0945", label: "未来档", summary: "后续结果", status: "complete" },
  ],
};
const markup = render(details.Brief, { slot: "0935", brief, visit: () => {} });
assert.match(markup, /intraday-brief-value down[^>]*>-1\.25%/);
assert.match(markup, /intraday-brief-value up[^>]*>\+2\.99%/);
assert.match(markup, /desk-evidence-link/);
assert.doesNotMatch(markup, /后续结果|<script>/);
assert.doesNotMatch(render(details.Brief, { slot: "0945", brief }), /开盘观察/);
const css = await readFile(
  new URL("./PrototypeLive.css", import.meta.url),
  "utf-8",
);
for (const [name, color] of [
  ["up", "up"],
  ["down", "dn"],
  ["intraday-brief-warning", "alert"],
]) {
  assert(
    css
      .replaceAll(/\s/g, "")
      .includes(
        ".intraday-brief-value." + name + "{color:var(--" + color + ")",
      ),
  );
}
assert.equal(render(ui.Change, { value: null }), "—");
assert.match(render(ui.Change, { value: 0 }), /flat/);

assert.equal(
  mood.comparableShare({ up: 2, flat: 1, down: 1, unknown: 30 }),
  50,
);
assert.equal(mood.comparableShare({ up: 0, flat: 0, down: 0 }), null);
assert.equal(mood.comparableShare({ up: 1, flat: null, down: 0 }), null);
assert.deepEqual(
  mood.breadthWindow(
    [
      { date: previous },
      { date: previous },
      { date: "2026-02-30" },
      { date: day },
      { date: "2026-04-12" },
    ],
    day,
  ),
  [{ date: day }],
);
assert.equal(
  mood.boundFeedback(
    [{ date: day, snapshot_id: "other", instrument_id: symbol }],
    day,
    snapshot,
  ).length,
  0,
);
const rank = {
  instrument_id: symbol,
  return_30d_start: "2026-03-02",
  return_30d_end: day,
  rank: 1,
  change_30d_pct: 0,
};
assert.equal(gain.rankMetrics(rank, day).change, 0);
assert.equal(gain.rankMetrics(rank, previous).change, null);
assert.equal(gain.gainersBoardParam("star"), "&gainers_board=star");
assert.equal(
  dragon
    .dragonArchive({ date: previous, boards: { all: { date: day } } }, day)
    .available("all"),
  false,
);
const row = {
  instrument_id: symbol,
  name: "样本",
  range_days: 1,
  source_concepts: [],
};
const disclosure = dragon.disclosureRows(
  {
    byBoard: { all: [row] },
    tags: new Map([
      [symbol + "|1", [{ label_name: "甲" }, { label_name: "甲" }]],
      [symbol + "|3", [{ label_name: "乙" }]],
    ]),
  },
  "all",
  1,
  "",
  undefined,
);
assert.deepEqual(disclosure.groups, [["甲", 1]]);
assert.deepEqual(disclosure.rows[0].tags, ["甲"]);

for (const [v, ok] of [
  ["0", false],
  ["12.4500", true],
  ["-2", false],
  ["1e3", false],
  ["12.45001", false],
  ["0.0001", true],
]) {
  assert.equal(draw.validLineInput(v), ok);
}
const support = {
  line_type: "support",
  auto_watchlist: true,
  alert_modes: ["support_reclaim", "support_breakdown"],
};
assert.equal(
  draw.setRule(support, "support_reclaim", false).auto_watchlist,
  false,
);
assert.deepEqual(
  draw.setRule(support, "pressure_touch", true).alert_modes,
  support.alert_modes,
);
assert.equal(draw.canWatch(["support_breakdown"]), false);
const ws = {
  slot: "close",
  date: day,
  as_of: day,
  closing_date: day,
  closing_snapshot_id: snapshot,
  items: { [symbol]: { history_as_of: day, closing_snapshot_id: snapshot } },
};
assert.equal(watch.watchHistoryAt(ws, day, snapshot, symbol), ws.items[symbol]);
assert.equal(watch.watchHistoryAt(ws, previous, snapshot, symbol), null);
assert.equal(
  watch.watchRows(
    [
      {
        instrument_id: symbol,
        quote_date: previous,
        latest_price: 5,
        today_change_pct: 0,
      },
    ],
    day,
  )[0].daily,
  null,
);
assert.equal(watch.watchHistory(day, [board]), null);
{
  const universe = Array.from(
    { length: 65 },
    (_, i) => String(600001 + i) + ".SH",
  );
  const batches = watch.watchHistoryBatches(
    day,
    [...universe].reverse().concat(symbol),
  );
  assert.deepEqual(
    batches.map((b) => b.ids.length),
    [32, 32, 1],
  );
  assert.equal(watch.watchHistoryBatches(day, universe.slice(0, 32)).length, 1);
  assert.equal(watch.watchHistoryBatches(day, universe.slice(0, 33)).length, 2);
  assert.deepEqual(watch.watchHistoryBatches(day, [...universe, board]), []);
  const last = universe.at(-1),
    later = {
      ...ws,
      items: { [last]: { ...ws.items[symbol], change_30d_pct: 39.45 } },
    };
  let requested = [];
  const merged = await watch.mergeWatchHistory(
    day,
    snapshot,
    batches,
    ws,
    async (path) => {
      requested.push(path);
      return later;
    },
  );
  assert.deepEqual(
    requested,
    batches.slice(1).map((p) => p.path),
  );
  assert.deepEqual(Object.keys(merged.items), [symbol, last]);
  assert.equal(merged.items[last].change_30d_pct, 39.45);
  assert.deepEqual(Object.keys(ws.items), [symbol]);
  for (const invalid of [
    { ...later, closing_snapshot_id: "new" },
    { ...later, as_of: previous },
    {
      ...later,
      items: { [last]: { ...later.items[last], history_as_of: "2026-04-11" } },
    },
  ]) {
    await assert.rejects(
      watch.mergeWatchHistory(day, snapshot, batches, ws, async () => invalid),
      /刷新名单/,
    );
  }
}
const member = {
  name: "观察对象",
  close: { date: day, price: 9, change_pct: 0 },
  close_observation: { state: "official", high: 10 },
};
assert(Math.abs(core.dropFromHigh(member, day) + 10) < 1e-8);
assert.equal(
  core.dropFromHigh(
    { ...member, close_observation: { state: "sample", high: 11 } },
    day,
  ),
  null,
);
assert.equal(core.dropFromHigh(member, previous), null);
assert.equal(core.coreSnapshot([member, { close: null }], day).flat, 1);
assert.equal(core.slotStatus({ status: "partial" }), "saved");
assert.equal(core.slotStatus({ status: "market_closed" }), "off");
assert.equal(core.slotStatus({ status: "missing_quote" }), "missing");

const here = {
  date: day,
  snapshot_id: snapshot,
  slot: "0935",
  available_at: day + "T09:35:08+08:00",
};
const link = {
  date: day,
  slot: "0935",
  snapshotId: snapshot,
  topic: "t",
  round: "cycle",
};
const settings = { ep: 0, q: "", only: "all", events: "all", order: "native" };
const d = {
  point: here,
  direction: { topic: { key: "t" }, round_id: "cycle" },
  page: 1,
  event_page: 1,
  q: "",
  member_filter: "all",
  event_filter: "all",
  sort_by: "native",
  evidence_point: here,
  members: [{ last_at: here }],
  events: [{ at: here }],
};
assert.equal(round.roundMatches(d, link, settings, 0), true);
for (const changed of [
  { event_page: 2 },
  { member_filter: "board" },
  { q: "other" },
  { events: [{ at: { ...here, available_at: day + "T09:35:09+08:00" } }] },
  { members: [{ last_at: { ...here, date: "2026-04-11" } }] },
]) {
  assert.equal(
    round.roundMatches({ ...d, ...changed }, link, settings, 0),
    false,
  );
}
assert.equal(shifts.shiftOutcome({ state: "pending" }, {}), "等收盘");
assert.equal(
  shifts.shiftOutcome({ state: "verified", high: 1, same: 0, peers: 1 }, {}),
  "高标晋级，只有异支跟上",
);
const session = {
  branches: [{ sealed: 3, prior: 1, pct: 12, prior_pct: 14 }],
  sample: { basis: "成交额", count: 3 },
};
assert.equal(evolution.turnoverCheck(session, true), null);
assert.equal(evolution.turnoverCheck(session, false).counter, true);
assert.equal(
  evolution.turnoverCheck({ ...session, partial: true }, false),
  null,
);
const ordered = [
  { strategy_count: 2, today_change_pct: null },
  { strategy_count: 2, today_change_pct: -1 },
  { strategy_count: 1, today_change_pct: 5 },
  { strategy_count: 2, today_change_pct: 1 },
];
assert.deepEqual(track.orderedTracking(ordered, track.initialOrder("stocks")), [
  ordered[3],
  ordered[1],
  ordered[0],
  ordered[2],
]);
assert.deepEqual(
  track.orderedTracking(ordered, [{ field: "pct", dir: "asc" }]),
  [ordered[1], ordered[3], ordered[2], ordered[0]],
);
const sectorTable = render(desk.DeskTrackingRecords.default, {
  grid: "rounds",
  model: { chartDay: () => day, canViewMembers: () => true, fields: {} },
  priorities: track.initialOrder("rounds"),
  ordered: [
    {
      round_id: "test-round",
      topic_code: board,
      name: "测试板块",
      entry_business_date: previous,
      entry_price: 123456789.126,
      entry_high: 123456800,
      entry_low: null,
      tracking_change_pct: -0.12,
    },
  ],
});
assert.match(sectorTable, /sector-compact-entry" aria-hidden="true"/);
assert.equal(sectorTable.match(/123,456,789\.13/g)?.length, 2);
assert.match(sectorTable, /高 123,456,800\.00/);
assert.match(sectorTable, /低 —/);
assert.match(sectorTable, /-0\.12%/);
assert.doesNotMatch(sectorTable, /前复权|事件日收盘/);
assert.deepEqual(
  track.countsFor([
    {
      instrument_id: symbol,
      level_unknown_reason: "缺口",
      tracking_substate: "level_watch",
    },
    { instrument_id: symbol, level_unknown_reason: "缺口" },
    { instrument_id: board },
  ]),
  { pending: 2, stocks: 1 },
);
const leaf = { field: "change_pct", op: ">=", value: 0 };
assert.equal(rules.safeStructure(JSON.stringify(leaf)).error, "");
assert(rules.safeStructure(JSON.stringify({ ...leaf, all: [] })).error);
assert(
  rules.safeStructure(
    JSON.stringify({ any: [{ field: "limit_up", op: "==", value: true }] }),
    true,
  ).error,
);
assert(
  rules.safeStructure(JSON.stringify({ field: "kdj_j", op: ">", value: 0 }))
    .error,
);
assert(rules.safeStructure("{").error);
assert.deepEqual(rules.ruleGroup(leaf), { all: [leaf] });
console.log(
  "Desk: dated reads, replay controls and color roles, source identity, strategy evidence, tracking order, watch and chart alerts passed.",
);

const library = desk.topicData;
const catalogue = [
  { topic_id: "one", member_count: null, name: "甲" },
  { topic_id: "two", member_count: 0, name: "乙" },
  { topic_id: "three", member_count: 20, name: "丙" },
];
const tm = new Map([
  ["one", { daily_return_pct: -3 }],
  ["three", { daily_return_pct: 1 }],
]);
for (const order of ["asc", "desc"]) {
  assert.equal(
    library.sortTopics(catalogue, { key: "member_count", order }, tm).at(-1)
      .topic_id,
    "one",
  );
  assert.equal(
    library.sortTopics(catalogue, { key: "daily_return_pct", order }, tm).at(-1)
      .topic_id,
    "two",
  );
}
assert.equal(
  library.countText({ member_count: null, observed_member_count: 4 }),
  "至少 4 家",
);
assert.equal(
  library.countText({ member_count: null, observed_member_count: 0 }),
  "待核验",
);
assert.deepEqual(
  library.withoutPeriod({
    range_return_pct: { min: "0" },
    member_count: { min: "26" },
  }),
  { member_count: { min: "26" } },
);
assert.equal(library.topicMembersPath([], "all", [], "", {}), null);
const linkParams = new URLSearchParams(
  library
    .topicMembersPath(
      ["a", "b"],
      "any",
      ["main", "star"],
      "行业 + A",
      { key: "name", order: "asc" },
      3,
    )
    .split("?")[1],
);
assert.deepEqual(linkParams.getAll("topic_ids"), ["a", "b"]);
assert.deepEqual(linkParams.getAll("boards"), ["main", "star"]);
assert.equal(linkParams.get("offset"), "75");
assert.equal(linkParams.get("query"), "行业 + A");
assert.deepEqual(
  library.topicDefinition(library.topicDescription("定义", "依据")),
  { definition: "定义", note: "依据" },
);
assert.equal(
  library.topicDefinition("原有第一行\n分类依据：原文").definition,
  "原有第一行\n分类依据：原文",
);

const { aiQuestions: questions, DeskAIContext: facts } = desk;
const q0935 = { kind: "market", asOf: day, marketStage: "0935" };
const q0945 = { ...q0935, marketStage: "0945" };
const snapshot0935 = {
  date: day,
  slot: "0935",
  id: "frame",
  market_pulse: { breadth: { up: 100, down: 40, flat: 10, valid: 150 } },
};
const qRead = { date: day, snapshots: [snapshot0935] };
assert.equal(
  questions.sameQuestion(
    { text: "检查", context: q0935 },
    { text: "检查", context: q0945 },
  ),
  false,
);
assert.equal(
  questions.questionSource(q0935),
  "#intraday?date=" + day + "&slot=0935",
);
assert.equal(
  questions.questionSource({ kind: "stock", instrumentId: symbol, asOf: day }),
  "#research?instrument_id=" + symbol + "&as_of=" + day,
);
assert.equal(facts.aiFacts(q0935, qRead).length, 1);
assert.equal(facts.aiFacts(q0945, qRead).length, 0);
assert.equal(facts.aiFacts(q0935, { ...qRead, date: previous }).length, 0);
assert.equal(
  facts.aiFacts(q0935, { ...qRead, snapshots: [snapshot0935, snapshot0935] })
    .length,
  0,
);
const factHtml = renderToStaticMarkup(facts.aiFacts(q0935, qRead)[0]);
assert.match(factHtml, /class="up">100/);
assert.match(factHtml, /class="dn">40/);

const center = desk.centerData,
  feeds = desk.sourceData;
const headers = {
  version: "desk-coverage-v1",
  date: day,
  snapshot_id: snapshot,
  membership: {
    snapshot_day: day,
    count: 2,
    dates: [{ date: previous, count: 2 }],
  },
  slots: [
    {
      slot: "0935",
      label: "开盘",
      snapshot_id: "point",
      collected_end_at: day + "T09:35:25+08:00",
    },
  ],
};
assert.equal(center.verifiedReceipts(headers, day, snapshot), headers);
assert.equal(center.receiptTime(headers.slots[0].collected_end_at), "09:35:25");
for (const bad of [
  { snapshot_id: "other" },
  { date: previous },
  { slots: [...headers.slots, ...headers.slots] },
  { membership: { ...headers.membership, count: 3 } },
  {
    membership: {
      ...headers.membership,
      dates: [{ date: "2099-01-01", count: 2 }],
    },
  },
]) {
  assert.equal(
    center.verifiedReceipts({ ...headers, ...bad }, day, snapshot),
    null,
  );
}
assert.equal(
  center.compared({ mainline: { topics_comparable: 13, topics_scanned: 16 } }),
  "13 / 16",
);
assert.equal(
  center.compared({ mainline: { topics_comparable: 14, topics_scanned: 11 } }),
  "—",
);
assert.equal(
  center.gapType({
    source_verification: { status: "partial", returned_dates: [day] },
  }),
  "missing",
);
assert.equal(
  center.gapType({
    source_verification: { status: "source_conflict", returned_dates: [day] },
  }),
  "conflict",
);
assert.equal(
  center.gapType({ source_verification: { status: "failed" } }),
  "unknown",
);
assert.equal(
  center.gapType({ diagnosis_type: "source_unquoted_unknown" }),
  "boundary",
);
const jobs = [
  {
    task_id: "a",
    status: "partial",
    display_status: "succeeded",
    target_date: day,
    operation: "sector_charts",
    kind: "source_check",
  },
  { task_id: "b", kind: "selection", status: "failed", target_date: previous },
];
for (const filter of ["done", "partial"])
  assert.equal(
    center.historyRows(jobs, filter, "sector_charts", day)[0].task_id,
    "a",
  );
assert.equal(center.historyRows(jobs, "failed", "selection", day).length, 0);
assert.equal(feeds.feedLabels.length, 9);
const src = {
  source_id: "tickflow-public",
  capabilities: [
    { key: "daily", status: "denied", available: true },
    { key: "index", status: "available" },
    { key: "index", status: "available" },
    { key: "level2", status: "unsupported" },
  ],
};
assert.equal(feeds.matchedFeeds(src, "verified").length, 0);
assert.equal(feeds.matchedFeeds(src, "unknown").length, 7);
assert.equal(feeds.matchedFeeds(src, "unsupported").length, 1);
assert.equal(feeds.matchedFeeds(src, "denied")[0][0], "daily");

// Stock tags must be tied to the selected frame, list or market generation.
{
  const tag = {
    kind: "industry",
    name: "行业甲",
    members_observed_date: previous,
  };
  const concept = {
    kind: "concept",
    name: "题材甲",
    source_observed_date: previous,
  };
  const props = {
    instrument_id: symbol,
    themes: [tag, tag, concept],
    current_industries: [tag],
    current_topics: [concept],
    current_topics_observed_date: day,
  };
  const relation = desk.relatedTopics.relatedTopics;
  const prev = {
    date: previous,
    instrument_id: symbol,
    source: "limit_up_pool",
    reason: "低空经济＋无人机+卫星",
    board_count: 2,
  };
  const why = desk.relatedTopics.sourceReason;
  assert.equal(why(prev, day, symbol).head, "低空经济 · 无人机");
  for (const patch of [
    { date: day },
    { date: "2026-04-11" },
    { date: "2026-02-30" },
    { source: "catalog" },
    { instrument_id: id },
    { reason: "  " },
  ]) {
    assert.equal(why({ ...prev, ...patch }, day, symbol), null);
  }
  const key = desk.relatedTopics.relationshipKey;
  assert.equal(
    key({ ...props, previous_limit_reason: prev }, day, "frozen", day),
    "行业甲 低空经济 · 无人机",
  );
  assert.equal(
    key({ ...props, previous_limit_reason: prev }, day, "frozen", previous),
    "行业甲 题材甲",
  );
  assert.equal(
    key(
      { instrument_id: symbol, previous_limit_reason: prev },
      day,
      "dated",
      day,
    ),
    "低空经济 · 无人机",
  );
  assert.equal(key({}, day, "current", day), null);
  assert.deepEqual(
    relation(props, day).map((x) => x.name),
    ["行业甲", "题材甲"],
  );
  assert.deepEqual(relation(props, day, "dated"), []);
  assert.deepEqual(relation(props, previous, "current"), []);
  assert.deepEqual(
    relation(
      {
        themes: [
          { ...tag, members_observed_date: "2026-02-30" },
          null,
          { kind: "manual", name: "不可回填" },
          { ...tag, kind: "other" },
        ],
      },
      day,
    ),
    [],
  );
  assert.deepEqual(relation({ ...props, themes: [] }, day), []);
  assert.equal(relation(props, day, "current").length, 2);
  assert.equal(
    relation(
      {
        industries: [tag],
        topics: [concept],
        topics_observed_date: "2026-04-11",
      },
      day,
      "dated",
    ).length,
    0,
  );
  assert.match(
    render(desk.RelatedTags.default, { row: props, date: day }),
    /data-relation="industry">行业甲/,
  );
  assert.match(
    render(desk.RelatedTags.default, {
      row: props,
      date: previous,
      scope: "current",
    }),
    /归属待核/,
  );
  const { stockTopicPage, bindStockTopics } = desk.useStockTopics;
  const ids = stockTopicPage(day, [
    symbol,
    symbol,
    board,
    id,
    null,
    "undefined",
  ]);
  assert.deepEqual(ids.symbols, [symbol]);
  assert.equal(
    stockTopicPage(
      day,
      Array.from({ length: 101 }, (_, i) => String(i + 600001) + ".SH"),
    ),
    null,
  );
  const row = {
    instrument_id: symbol,
    industries: [tag],
    topics: [concept],
    topics_observed_date: day,
  };
  const response = {
    version: "stock-topic-page-v1",
    date: day,
    snapshot_id: snapshot,
    membership_day: day,
    membership_snapshot_id: "source",
    items: [row],
    state: "dated_partial",
  };
  assert.equal(bindStockTopics(response, ids, snapshot).get(symbol), row);
  assert.equal(bindStockTopics(response, ids, "stale"), null);
  for (const patch of [
    { date: previous },
    { membership_day: previous },
    { state: "unavailable" },
    { items: [] },
    { items: [row, row] },
    { items: [{ ...row, instrument_id: id }] },
    { items: [{ ...row, topics: [{ name: "人工", kind: "manual" }] }] },
  ])
    assert.equal(
      bindStockTopics({ ...response, ...patch }, ids, snapshot),
      null,
    );
  const match = {
    instrument_id: symbol,
    change_pct: 9.99,
    latest_price: 10,
    board_count: 5,
    quote_context: { date: day, slot: "1030", snapshot_id: snapshot },
  };
  assert.deepEqual([1, 2, 3, 5, 10, 11, 0, null].map(pulse.boardName), [
    "首板",
    "二板",
    "三板",
    "五板",
    "十板",
    "11 板",
    "—",
    "—",
  ]);
  for (const [props, label, rank] of [
    [{ prior_day: previous, prior_state: "outside" }, "昨日未涨停", -1],
    [{ prior_day: previous, prior_state: "broken" }, "昨日炸板", 0],
    [{ prior_state: "limit_up", previous_board_count: 1 }, "昨日首板", 1],
    [{ prior_state: "limit_up" }, "昨日涨停 · 板高缺报", null],
    [{ prior_state: "outside" }, "缺少昨档", null],
    [{ previous_board_count: 1, prior_conflict: true }, "记录不一致", null],
    [{}, "缺少昨档", null],
  ]) {
    assert.equal(pulse.priorLabel(props, true), label);
    assert.equal(pulse.priorRank(props), rank);
  }
  const fromPrior = { ...match, previous_board_count: 4 };
  const prior = { date: previous, state: "observed", items: [fromPrior] };
  const frame = {
    date: day,
    id: snapshot,
    slot: "1030",
    relay_feedback: { prior_session: prior },
    sealed_stocks: [{ ...match, themes: [tag], amount: 300 }],
  };
  const result = pulse.timeStockRows(frame, [match])[0];
  assert.equal(result.previous_board_count, 4);
  assert.equal(result.prior_day, previous);
  assert.equal(result.themes[0].name, "行业甲");
  assert.equal(result.amount, 300);
  for (const patch of [
    { state: "unknown" },
    { date: day },
    { date: "2026-02-30" },
    { items: [fromPrior, fromPrior] },
    ...[
      { board_count: 4 },
      { latest_price: 9 },
      { change_pct: -9.99 },
      { previous_board_count: 0 },
      { instrument_id: id },
      { quote_context: { ...match.quote_context, slot: "1000" } },
      { quote_context: { ...match.quote_context, snapshot_id: "old" } },
    ].map((v) => ({ items: [{ ...fromPrior, ...v }] })),
  ]) {
    assert.equal(
      pulse.timeStockRows(
        { ...frame, relay_feedback: { prior_session: { ...prior, ...patch } } },
        [match],
      )[0].previous_board_count,
      undefined,
    );
  }
  assert.equal(
    pulse.timeStockRows(frame, [{ ...match, previous_board_count: 3 }])[0]
      .previous_board_count,
    null,
  );
  assert.equal(
    pulse.timeStockRows(frame, [{ ...match, latest_price: 11 }])[0].themes,
    undefined,
  );
  assert.equal(
    pulse.timeStockRows(frame, [
      { ...match, quote_context: { ...match.quote_context, date: previous } },
    ])[0].amount,
    undefined,
  );
}

for (const slot of ["0935","0945","1000","1030","1100","noon","1330","1400","1430","close"]) {
  const origin={page:"intraday",surface:"page",slot,date:day,scroll:129};
  assert.equal(questions.questionSource({kind:"market",asOf:day,marketStage:slot,origin}),
    "#intraday?date="+day+"&slot="+slot+"&ai_scroll=129");
  const context={as_of:day,market_stage:slot,origin};
  assert.equal(questions.questionSource(questions.questionAnchor(q0935,{kind:"market",context})),
    "#intraday?date="+day+"&slot="+slot+"&ai_scroll=129");
}
for (const panel of ["focus","compare","ledger","rotation","forecast"]) {
  for (const page of ["market","noon","intraday"]) {
    const origin={page,surface:panel==="forecast"?"forecast":"page",date:day,panel,slot:page==="intraday"?"close":undefined};
    const launch=panel==="forecast"?{marketScope:"full_review"}:{marketStage:"close"};
    assert.equal(questions.questionSource({kind:"market",asOf:day,origin,...launch}),
      "#"+page+"?date="+day+(page==="intraday"?"&slot=close":"")+"&panel="+panel);
  }
}
assert.equal(questions.questionSource({kind:"market",asOf:day,origin:{page:"news-events",surface:"page",scroll:141},
  newsContext:{kind:"event",id:"sample",source:"S",days:30}}),
  "#news-events?date="+day+"&ai_news=event&ai_source=S&ai_item=sample&ai_days=30&ai_scroll=141");
assert.equal(questions.questionSource({kind:"market",asOf:day,indexId:"000001.SH",indexPeriod:"M"}),
  "#research?instrument_id=000001.SH&as_of="+day+"&index=1&period=M");
