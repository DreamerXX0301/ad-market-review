import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Run the actual selectors and table components in memory. No API or files of market data.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-mood-tests",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            "moodData",
            "moodCycle",
            "DeskMoodHistory",
            "DeskMoodBoard",
            "DeskMoodEvidence",
          ]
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
const code = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  moodReport,
  moodPromotion,
  moodMetric,
  coverageText,
  MoodOverview,
  MoodCycleEvidence,
  MoodHistory,
  MoodBoard,
  MoodCohorts,
  MoodGate,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const calendar = Array.from(
  { length: 31 },
  (_, i) => new Date(Date.UTC(2025, 2, 1 + i)),
)
  .filter((day) => ![0, 6].includes(day.getUTCDay()))
  .map((day) => day.toISOString().slice(0, 10));
const day = calendar.at(-1),
  previous = calendar.at(-2),
  future = "2025-04-01";
const snapshot = "fixture-mood",
  scope = "沪深已留存可比A股样本";
const metric = (key, value, unit = "%") => ({ key, value, unit, label: key });
const row = (date, share, n = 1000) => {
  const up = Math.round((n * share) / 100);
  return {
    date,
    source: "fuyao",
    scope,
    up,
    down: n - up,
    flat: 0,
    observed: n,
    unknown: 0,
  };
};
const read = (data, dates = calendar) => moodReport(data, day, dates);
const render = (component, report, props = {}) =>
  renderToStaticMarkup(createElement(component, { report, ...props }));
const strong = [40, 50, 60, 70, 75];
const improving = [30, 30, 30, 25, 25];
function fixture(
  values = strong,
  rates = improving,
  { n = 1000, upper = n, sign = 1 } = {},
) {
  const history = calendar.map((date, i) =>
    row(date, [...Array(calendar.length - 5).fill(50), ...values][i], n),
  );
  const breadth = { ...history.at(-1) };
  const readout = (r) => {
    const temperature = (r.up / n) * 100,
      coverage_pct = (n / upper) * 100;
    return {
      date: r.date,
      state: "known",
      temperature,
      coverage_pct,
      is_ice: r.up < 500 && temperature <= 15,
    };
  };
  const observations = history.slice(-6, -1).map(readout);
  const current = readout(breadth);
  const prev = observations.at(-1);
  const boardRows = calendar.slice(-6).map((date, i) => {
    const broken_count = [30, ...rates][i];
    return {
      date,
      snapshot_id: snapshot,
      state: "complete",
      source: "fuyao",
      scope_key: "fuyao-a-share-source-pools",
      limit_up_count: 100 - broken_count,
      broken_count,
      touch_count: 100,
      broken_rate_pct: broken_count,
    };
  });
  const state = sign === 1 ? "strong" : "weak";
  const indices = ["000001.SH", "399001.SZ", "399006.SZ", "000688.SH"].map(
    (instrument_id) => ({
      instrument_id,
      name: instrument_id,
      date: day,
      window_begin: calendar.at(-21),
      window_end: day,
      state,
      sample_count: 21,
      observed_count: 21,
      unknown_count: 0,
      missing_dates: [],
      duplicate_dates: [],
      metrics: [
        metric("index_daily_return_pct", sign),
        metric("index_20d_return_pct", 2 * sign),
        metric("index_ma20_distance_pct", sign),
        metric("index_20d_volatility_pct", 0.5),
      ],
    }),
  );
  const stock = {
    instrument_id: "600001.SH",
    price_basis: "none",
    name: "测试样本",
    evidence_date: day,
  };
  const sample = {
    observed_count: 10,
    sample_count: 9,
    unknown_count: 1,
    coverage_pct: 90,
  };
  const group = {
    ...sample,
    id: "ordinary_10",
    label: "普通组",
    previous_date: previous,
    cohort_source_complete: true,
    identity_complete: true,
    promoted_count: 2,
    failed_count: 5,
    promotion_unknown_count: 3,
    promotion_bounds_pct: { lower: 20, upper: 50 },
    metrics: [],
  };
  const feedback = {
    date: day,
    previous_board_date: previous,
    snapshot_id: snapshot,
    instrument_id: stock.instrument_id,
    change_pct: 0,
    previous_board_count: 2,
  };
  return {
    date: day,
    snapshot_id: snapshot,
    breadth,
    history,
    feedback: [feedback],
    first_board_feedback: [
      {
        ...feedback,
        instrument_id: "000001.SZ",
        previous_board_count: 1,
        change_pct: -2,
      },
    ],
    first_board_feedback_coverage: {
      source_available: true,
      confirmed_count: 1,
      previous_date: previous,
      state: "ready",
    },
    sentiment: {
      date: day,
      model: "dated-three-axis-context-v1",
      provenance: { trade_date: day, input_snapshot_ids: [snapshot] },
      index_environment: { indices },
      market: { ...sample, metrics: [metric("median_return_pct", 0)] },
      short_term: {
        ...sample,
        previous_date: previous,
        state,
        cohort_source_complete: true,
        groups: [group],
        metrics: [
          metric("previous_limit_up_median_return_pct", sign),
          metric("positive_ratio_pct", 60),
        ],
      },
    },
    market_outlook: {
      version: "dated-market-outlook-v1",
      date: day,
      snapshot_id: snapshot,
      temperature: {
        scope,
        value: current.temperature,
        coverage_pct: current.coverage_pct,
        evidence_consistent: true,
        comparable_count: n,
        coverage_denominator_count: upper,
        universe_upper_bound: upper,
        universe_bound_known: true,
        calendar_valid: true,
        previous_value: prev.temperature,
        delta: current.temperature - prev.temperature,
        previous_date: previous,
      },
      stage: {
        status: "observation",
        code: current.is_ice ? "ice" : "divergence",
        label: current.is_ice ? "冰点" : "分化",
        conflicts: [],
      },
      axes: [
        { id: "index", state },
        { id: "short_term", state },
      ],
      bottom_watch: { lookback_sessions: 5, observations },
      turnover: {
        unit: "CNY",
        amount: 112,
        previous_amount: 100,
        previous_date: previous,
        change_pct: 12,
        comparison_complete: true,
        previous_5d_mean: 112,
        vs_previous_5d_mean_pct: 0,
        previous_5d_mean_complete: true,
      },
      watchlist: {
        topics: [
          {
            id: "unit",
            name: "方向样本",
            membership_observed_date: previous,
            evidence_date: day,
            observed_limit_up_count: 4,
            confirmed_limit_up_count: null,
            complete: false,
            stocks: [stock],
          },
        ],
        stocks: [stock],
      },
      insights: {
        version: "market-opportunity-insights-v1",
        date: day,
        snapshot_id: snapshot,
      },
      plan: { trigger_state: "unobserved", actions: [] },
    },
    broken_board_analysis: {
      version: "broken-board-analysis-v1",
      date: day,
      snapshot_id: snapshot,
      history: boardRows,
      current: { ...boardRows.at(-1) },
    },
  };
}

const baseline = fixture();
const saved = structuredClone(baseline);
const m = read(baseline);
assert.deepEqual(baseline, saved);
assert.equal(m.stage.label, "分化");
assert.equal(m.current.path.label, "高位延续");
assert.equal(m.current.boards.label, "封板改善");
assert.equal(m.evidence.status, "多项同向");
assert.equal(m.current.path.early, 50);
assert.equal(m.current.path.recent, 72.5);
assert.equal(m.current.boards.delta, -5);
assert.equal(m.previousWindow.rows.at(-1).date, previous);
assert.equal(m.previousWindow.path.label, "广度回升");
assert.equal(m.boardDelta, 0);
assert.equal(m.delta, 5);
assert.equal(m.feedback.known, 2);
assert.equal(m.feedback.flat, 1);
assert.equal(m.feedback.average, -1);
assert.equal(m.turnover.delta, 12);
assert.equal(m.turnover.versusFive, 0);
assert.equal(moodMetric(m.market, "median_return_pct"), 0);
assert.equal(m.directions[0].exact, false);
assert.equal(m.directions[0].observed, 4);
assert.equal(m.directions[0].members.length, 1);
assert.equal(moodPromotion(m.short.groups[0]), "20%—50%");
for (const [values, label] of [
  [[50, 20, 10, 11, 12], "连续冰点"],
  [[10, 50, 45, 40, 15], "再现冰点"],
  [[35, 60, 35, 60, 80], "宽幅震荡"],
  [[25, 40, 40, 35, 35], "低位延续"],
  [[60, 45, 40, 60, 60], "高位延续"],
  [[35, 35, 35, 50, 50], "低位修复"],
  [[40, 40, 40, 55, 55], "广度回升"],
  [[60, 60, 60, 45, 45], "高位降温"],
  [[50, 50, 50, 35, 35], "广度回落"],
  [[50, 50, 50, 50, 99], "方向未定"],
  [[50, 50, 50, 60, 69], "方向未定"],
  [[50, 50, 50, 50, 15], "方向未定"],
]) {
  const r = read(fixture(values));
  assert.equal(r.current.path?.label, label, values.join(","));
}
const swing = read(fixture([31, 92, 18, 89, 52]));
assert.equal(swing.evidence.status, "证据分歧");
assert.equal(swing.current.path.flips, 3);
assert.equal(swing.current.path.label, "宽幅震荡");
const falling = read(
  fixture([70, 70, 70, 50, 40], [20, 20, 20, 25, 25], { sign: -1 }),
);
assert.equal(falling.current.boards.label, "封板转弱");
assert.equal(falling.evidence.status, "多项同向");
assert.equal(
  read(fixture(strong, [30, 30, 30, 26, 26])).current.boards.label,
  "封板变化小",
);
const opposing = read(fixture(strong, [25, 25, 25, 30, 30]));
assert.equal(opposing.evidence.status, "证据分歧");
assert(
  opposing.evidence.conflicts.some((text) => text.includes("封板变化方向相反")),
);
const quiet = read(fixture([45, 48, 46, 48, 46]));
assert.equal(quiet.evidence.status, "方向未齐");

// These are separate gates. A low share alone cannot pass the absolute-count rule.
for (const [value, n, upper, expected] of [
  [15, 1000, 1250, true],
  [15.1, 1000, 1000, false],
  [12.5, 4000, 4000, false],
  [12.475, 4000, 4000, true],
  [0, 1000, 1000, true],
  [15, 1000, 1251, null],
]) {
  const r = read(fixture([40, 40, 40, 40, value], improving, { n, upper }));
  assert.equal(r.today.ice, expected, [value, n, upper].join(","));
  if (expected === null) {
    assert.equal(r.stage, null);
    assert.equal(r.current.path, null);
    assert.equal(r.evidence.status, "待核验");
    assert.match(r.today.gap, /80%/);
  }
}
const zero = read(fixture([30, 30, 30, 30, 0], [25, 25, 25, 0, 0]));
assert.equal(zero.today.share, 0);
assert.equal(zero.today.up, 0);
assert.equal(zero.today.rate, 0);
assert.equal(zero.evidence.status, "证据分歧");
function changed(edit) {
  const d = fixture();
  edit(d, d.market_outlook, d.broken_board_analysis, d.sentiment);
  return read(d);
}
const empty = changed((d) => {
  const r = { ...d.breadth, up: 0, flat: 0, down: 0, unknown: 1000 };
  d.history[d.history.length - 1] = r;
  d.breadth = r;
});
assert.equal(empty.today.share, null);
assert.equal(empty.today.up, null);
assert.equal(empty.today.ice, null);
assert.equal(empty.current.path, null);
assert.match(render(MoodOverview, empty), /没有可比收盘/);
assert.equal(coverageText(79.999, 1), "<80%");
assert.equal(coverageText(99.98, 1), "99.98%");
assert.equal(coverageText(99.999), "<100%");
assert.equal(coverageText(100), "100.00%");
assert.equal(coverageText(null), "—");
assert.equal(
  moodMetric(
    { sample_count: 0, metrics: [metric("up_ratio_pct", 0)] },
    "up_ratio_pct",
  ),
  null,
);
const tooShort = read(baseline, calendar.slice(-4));
assert.equal(tooShort.current.path, null);
assert.equal(tooShort.evidence.status, "待核验");
assert.equal(tooShort.history.length, 4);
const hole = changed((d) => d.history.splice(-3, 1));
assert.equal(hole.history.length, calendar.length);
assert.equal(hole.current.rows[2].date, calendar.at(-3));
assert.equal(hole.current.rows[2].share, null);
assert.equal(hole.current.path, null);
assert.equal(hole.current.boards.label, "封板改善");
assert.equal(hole.delta, 5);
assert.equal(hole.stage.label, "分化");
const lead = changed((d) => d.history.splice(-6, 1));
assert.equal(lead.previousWindow.path, null);
assert.equal(lead.current.path.label, "高位延续");
const noPrior = changed((d, o) => {
  d.history.splice(-2, 1);
  o.stage.code = "repair";
});
assert.equal(noPrior.stage, null);
assert.equal(noPrior.delta, null);
assert.equal(noPrior.change, null);
assert.equal(noPrior.today.share, 75);
const duplicate = changed((d) => d.history.push(d.history.at(-2)));
assert.equal(duplicate.prior.ice, null);
assert.equal(duplicate.today.ice, null);
assert.equal(duplicate.current.path, null);
assert.equal(duplicate.delta, null);
assert.equal(
  changed((d) => d.history.push(d.history.at(-1))).today.share,
  null,
);
for (const edit of [
  (d) => (d.history.at(-3).scope = "沪深京"),
  (d) => (d.history.at(-3).source = "other"),
  (d) => (d.history.at(-2).snapshot_id = "wrong"),
  (d) => (d.history.at(-3).observed = -1),
  (d) => (d.history.at(-2).flat = null),
  (d) => (d.history.at(-3).unknown = 2),
  (d) => (d.history.at(-3).up = 2.5),
  (d) => d.breadth.up++,
  (d) => (d.breadth.snapshot_id = "old"),
  (d, o) => (o.bottom_watch.observations.at(-3).is_ice = true),
  (d, o) => (o.bottom_watch.observations.at(-3).coverage_pct = 50),
  (d, o) =>
    o.bottom_watch.observations.push(o.bottom_watch.observations.at(-3)),
  (d, o) => (o.temperature.evidence_consistent = false),
  (d, o) => (o.temperature.delta = 19),
  (d, o) => (o.temperature.previous_date = calendar.at(-3)),
  (d, o) => (o.temperature.universe_upper_bound = null),
  (d, o) => (o.temperature.coverage_denominator_count = 700),
  (d, o) => (o.temperature.calendar_valid = false),
  (d, o) => (o.temperature.comparable_count += 1),
  (d, o) => (o.stage.code = "ice"),
  (d, o) => (o.stage.status = "unknown"),
  (d, o) => (o.stage.code = "unrecognised"),
]) {
  const r = changed(edit);
  assert.equal(r.current.path, null, String(edit));
  assert.equal(r.evidence.status, "待核验", String(edit));
}
assert.equal(moodReport(baseline, future, calendar), null);
assert.equal(read({ ...baseline, snapshot_id: "" }), null);
assert.equal(read({ ...baseline, date: "2025-02-30" }), null);
for (const dates of [
  calendar.slice(0, -1),
  calendar.filter((d) => d !== calendar.at(-3)),
  [...calendar, day],
  [...calendar].reverse(),
  [],
]) {
  const r = read(baseline, dates);
  assert.equal(r.calendarValid, false);
  assert.equal(r.current.path, null);
  assert.equal(r.short, null);
  assert.equal(r.delta, null);
}
const wrong = changed((d, o) => (o.snapshot_id = "other"));
assert.equal(wrong.outlook, null);
assert.equal(wrong.current.path, null);
assert.equal(wrong.stage, null);
assert.equal(wrong.insight, null);
assert.equal(changed((d, o) => (o.insights.date = future)).insight, null);
const additional = structuredClone(baseline);
additional.history.unshift(row(future, 0));
additional.market_outlook.bottom_watch.observations.push({
  date: future,
  is_ice: true,
});
additional.broken_board_analysis.history.push({
  date: future,
  broken_rate_pct: 100,
});
additional.market_outlook.watchlist.stocks.push({
  instrument_id: "000009.SZ",
  evidence_date: future,
  price_basis: "none",
});
additional.sentiment.index_environment.indices.push({
  ...additional.sentiment.index_environment.indices[0],
  date: future,
  window_end: future,
});
const before = read(additional, [...calendar, future]);
for (const key of [
  "dates",
  "history",
  "current",
  "previousWindow",
  "evidence",
  "turnover",
  "direct",
  "indices",
  "stage",
  "change",
  "delta",
])
  assert.deepEqual(before[key], m[key], key);
assert(!render(MoodOverview, before).includes(future));
assert.equal(
  changed((d, o) => (o.watchlist.topics[0].membership_observed_date = future))
    .directions.length,
  0,
);
assert.equal(
  changed((d, o) => (o.watchlist.topics[0].evidence_date = previous)).directions
    .length,
  0,
);
assert.equal(
  changed((d, o) => (o.watchlist.topics[0].stocks[0].price_basis = "qfq"))
    .directions[0].members.length,
  0,
);
assert.equal(
  changed((d, o) => o.watchlist.topics.push(o.watchlist.topics[0])).directions
    .length,
  0,
);
assert.equal(
  changed((d, o) =>
    Object.assign(o.watchlist.topics[0], {
      complete: true,
      confirmed_limit_up_count: 4,
    }),
  ).directions[0].exact,
  true,
);
assert.equal(
  changed((d, o) =>
    Object.assign(o.watchlist.topics[0], {
      complete: true,
      confirmed_limit_up_count: 5,
    }),
  ).directions[0].exact,
  false,
);
assert.equal(
  changed((d, o) => (o.watchlist.topics[0].observed_limit_up_count = 0))
    .directions[0].observed,
  null,
);
assert.equal(
  changed((d) => (d.feedback[0].previous_board_date = calendar.at(-3)))
    .feedback,
  null,
);
assert.equal(
  changed((d) => (d.feedback[0].snapshot_id = "other")).feedback,
  null,
);
assert.equal(changed((d) => d.feedback.push(d.feedback[0])).feedback, null);
assert.equal(
  changed((d) => (d.first_board_feedback_coverage.previous_date = future))
    .coverage,
  undefined,
);
assert.equal(
  changed((d, o) => (o.turnover.unit = "万元")).turnover.amount,
  null,
);
assert.equal(
  changed((d, o) => (o.turnover.change_pct = 1.12)).turnover.delta,
  null,
);
assert.equal(
  changed((d, o) => (o.turnover.previous_amount = 0)).turnover.delta,
  null,
);
assert.equal(
  changed((d, o) => (o.turnover.previous_date = calendar.at(-3))).turnover
    .versusFive,
  null,
);
assert.equal(
  changed((d, o) => (o.turnover.previous_5d_mean_complete = false)).turnover
    .versusFive,
  null,
);
assert.equal(
  changed((d, o) => (o.turnover.comparison_complete = false)).evidence.status,
  "证据有限",
);

for (const edit of [
  (b) => (b.snapshot_id = "wrong"),
  (b) => (b.current.broken_rate_pct = 10),
  (b) => (b.history.at(-1).limit_up_count = 0),
  (b) => (b.history.at(-3).scope_key = "other"),
  (b) => (b.history.at(-2).snapshot_id = "wrong"),
  (b) => b.history.push(b.history.at(-3)),
  (b) => (b.history.at(-2).source = "other"),
  (b) => (b.history.at(-2).state = "partial"),
  (b) =>
    Object.assign(b.history.at(-4), {
      limit_up_count: 0,
      touch_count: 0,
      broken_count: 0,
      broken_rate_pct: 0,
    }),
]) {
  const r = changed((d, o, b) => edit(b));
  assert.equal(r.current.boards, null, String(edit));
  assert.equal(r.current.path.label, "高位延续");
  assert.equal(r.evidence.status, "证据有限");
  assert(r.evidence.gaps.some((x) => x.includes("炸板率")));
}
const indexGap = changed(
  (d, o, b, s) =>
    (s.index_environment.indices[0].missing_dates = [calendar.at(-10)]),
);
assert.equal(indexGap.indices[0].distance, null);
assert.equal(indexGap.indices[0].today, 1);
assert.equal(indexGap.indexAxis, null);
assert.equal(indexGap.evidence.status, "证据有限");
assert.equal(
  changed(
    (d, o, b, s) =>
      (s.index_environment.indices[0].duplicate_dates = [previous]),
  ).indices[0].today,
  null,
);
assert.equal(
  changed(
    (d, o, b, s) => (s.index_environment.indices[0].window_begin = previous),
  ).indices[0].change,
  null,
);
assert.equal(
  changed((d, o, b, s) =>
    s.index_environment.indices.push(s.index_environment.indices[1]),
  ).indices[1].today,
  null,
);
assert.equal(
  changed((d, o, b, s) => (s.index_environment.indices[0].state = "weak"))
    .indexAxis,
  null,
);
assert.equal(changed((d, o) => (o.axes[0].state = "weak")).indexAxis, null);
assert.equal(
  changed((d, o, b, s) => s.provenance.input_snapshot_ids.push("other"))
    .sentiment,
  null,
);
assert.equal(
  changed((d, o, b, s) => (s.short_term.previous_date = calendar.at(-3))).short,
  null,
);
assert.equal(
  changed((d, o, b, s) => (s.short_term.coverage_pct = 99)).short,
  null,
);
assert.equal(changed((d, o, b, s) => s.short_term.unknown_count++).short, null);
assert.equal(
  changed((d, o, b, s) => (s.short_term.cohort_source_complete = false))
    .shortAxis,
  null,
);
assert.equal(
  changed((d, o, b, s) => (s.short_term.metrics[0].value = -1)).shortAxis,
  null,
);
assert.equal(
  changed((d, o, b, s) => (s.market.observed_count = 0)).market,
  null,
);
for (const metrics of [
  [metric("positive_ratio_pct", 101)],
  [metric("positive_ratio_pct", 12, "家")],
  [metric("positive_ratio_pct", 0), metric("positive_ratio_pct", 1)],
])
  assert.equal(moodMetric({ metrics }, "positive_ratio_pct"), null);
const group = m.short.groups[0];
for (const overrides of [
  { identity_complete: false },
  { cohort_source_complete: false },
  { promotion_unknown_count: null },
  { observed_count: 0 },
  { promotion_bounds_pct: { lower: 100, upper: 100 } },
  { promoted_count: 4 },
]) {
  assert.equal(moodPromotion({ ...group, ...overrides }), null);
}
assert.equal(
  moodPromotion({
    ...group,
    failed_count: 8,
    promotion_unknown_count: 0,
    promotion_bounds_pct: { lower: 20, upper: 20 },
  }),
  "20%",
);

const overview = render(MoodOverview, m);
assert.match(overview, /沪深温度/);
assert.match(overview, /高位延续/);
assert.match(overview, /多项同向/);
assert.equal((overview.match(/class="heatitem/g) || []).length, 20);
const board = render(MoodBoard, m);
assert.match(board, /普通 10% 晋级待核 3 只/);
assert(!board.includes("100%"));
assert.match(board, /≥4 只/);
assert.match(board, /测试样本/);
const strict = render(MoodCohorts, m, { date: day, short: m.short });
assert.match(strict, /20%—50%/);
assert.match(strict, /无法确认实际晋级率/);
const unavailable = changed((d, o, b) =>
  Object.assign(b.current, {
    state: "unknown",
    reason: "来源缺档",
    observed_broken_count: 0,
    observed_limit_up_count: 0,
  }),
);
assert.match(render(MoodBoard, unavailable), /来源缺档/);
assert.doesNotMatch(render(MoodBoard, unavailable), /已核涨停/);
const pending = read(fixture([40, 40, 40, 40, 40], [20, 20, 20, 26, 26]));
assert.equal(pending.evidence.status, "证据分歧");
assert(
  pending.evidence.conflicts.some((text) =>
    text.includes("封板变化与昨板反馈"),
  ),
);
const ref = {
  instrument_id: "000001.SH",
  name: "同日参照",
  date: day,
  price_basis: "none",
  low: 10,
  close: 11,
};
const refs = [
  ref,
  { ...ref, date: future, name: "未来指数" },
  { ...ref, instrument_id: "000688.SH", name: "无效价格", low: 12 },
];
const gate = render(MoodGate, m, {
  date: day,
  previous,
  outlook: {
    ...m.outlook,
    entry_gate: { label: "待核验" },
    bottom_watch: {
      ...m.outlook.bottom_watch,
      candidate_date: day,
      confirmed: false,
      index_references: refs,
      recent_ice_count: 1,
      recent_ice_count_complete: false,
    },
  },
  insight: {
    candidate_tracking: {
      as_of: day,
      confirmed: false,
      status: "candidate",
      lookback_sessions: 20,
      candidate_date: day,
      index_references: refs,
      observations: [
        { date: day, label: "可见记录" },
        { date: future, label: "未来记录" },
      ],
    },
  },
});
assert.equal((gate.match(/aria-sort=/g) || []).length, 12);
assert.match(gate, /至少 1 次/);
assert.match(gate, /同日参照/);
assert.match(gate, /可见记录/);
assert.doesNotMatch(gate, /未来指数|未来记录|无效价格/);
for (const [component, headers] of [
  [MoodBoard, 4],
  [MoodCycleEvidence, 8],
  [MoodHistory, 9],
]) {
  const html = render(component, m);
  assert.equal((html.match(/aria-sort=/g) || []).length, headers);
  assert.equal((html.match(/desk-sort-head/g) || []).length, headers);
  assert(html.includes("cell-left"));
}
console.log(
  "市场情绪通过五日窗口、日期与版本、沪深冰点、样本、分歧、缺档和排序检查",
);
