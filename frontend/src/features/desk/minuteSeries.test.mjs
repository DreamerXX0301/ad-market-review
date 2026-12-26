import { test } from "node:test";
import assert from "node:assert/strict";
import { loadStudio, render } from "./studioTestUtils.mjs";

const {
  minuteWindow,
  studyCoverage,
  minuteStudies,
  quickRows,
  busiest,
  chartSessions,
  validStudyHistory,
} = await loadStudio("./minuteSeries.ts");
const { MinutePlot } = await loadStudio("./MinutePlot.tsx");
const { clockSlots, completedMinutes } = await loadStudio(
  "./stockTapeModel.ts",
);
const dates = Array.from(
  { length: 20 },
  (_, i) => "2026-10-" + String(i + 1).padStart(2, "0"),
);
const day = dates.at(-1);
function feed(step, days, line = false) {
  return {
    available: true,
    price_basis: "none",
    step,
    sessions: days.map((date) => {
      const i = dates.indexOf(date),
        p = 100 + i;
      const times = clockSlots(step);
      if (line) times.unshift("09:30");
      return {
        date,
        ohlc_match: true,
        previous_close: p,
        line_only: line,
        volume_delta: 0,
        amount_delta: 0,
        bars: times.map((time, j) => ({
          time,
          open: line ? null : p,
          close: p + 1,
          low: p - 1,
          high: p + 2,
          volume: j + 1,
          amount: (j + 1) * p,
        })),
      };
    }),
  };
}
function tape() {
  return {
    instrument_id: "000818.SZ",
    snapshot_id: "snapshot",
    as_of: day,
    minute_dates: dates,
    m1: feed(1, [day]),
    m5: feed(5, dates),
    intraday: feed(1, dates.slice(-5), true),
  };
}

function preheated(primary) {
  const prefix = Array.from({ length: 9 }, (_, i) => "2026-09-" + (22 + i));
  const candles = feed(5, prefix).sessions.map((s) => ({
    ...s,
    previous_close: 100,
    sha256: "a".repeat(64),
  }));
  return {
    instrument_id: primary.instrument_id,
    as_of: day,
    snapshot_id: primary.snapshot_id,
    version: "stock-study-v1",
    dates: [...prefix, ...dates],
    sessions: candles,
    eligible: [],
    task: null,
    can_auto: false,
  };
}

function plotted(rows) {
  const html = render(MinutePlot, {
    line: false,
    focus: null,
    settings: { metric: "volume", kd: "KDJ", macd: true },
    rows,
    multi: true,
    total: rows.length,
    read: () => {},
  });
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
  const count = (k) =>
    [
      ...html.matchAll(
        new RegExp('<path [^>]*data-series="' + k + '"[^>]*>', "g"),
      ),
    ].reduce(
      (total, match) =>
        total +
        (
          match[0]
            .match(/ d="([^"]*)"/)[1]
            .match(k === "hist" ? /M/g : /[ML]/g) || []
        ).length,
      0,
    );
  assert.match(html, /KDJ · 9,3,3/);
  assert.equal(count("j"), 0);
  for (const key of ["k", "d", "dif", "dea", "hist"])
    assert.equal(count(key), rows.length, key);
}

test("the hidden nine days fill every visible KD, MACD line and histogram without changing prices", () => {
  const primary = tape(),
    h = preheated(primary);
  assert.ok(validStudyHistory(primary, h));
  for (const mode of [5, 15, 30, 60]) {
    const sessions = chartSessions(primary, mode, h);
    const before = minuteWindow(primary, mode, day, 20);
    const full = minuteWindow(primary, mode, day, 20, sessions, h);
    assert.equal(
      before.rows.filter((r) => r.studies).length,
      full.rows.length - 34,
    );
    assert.equal(full.rows.length, 4800 / mode);
    assert.equal(full.rows[0].date, dates[0]);
    assert.equal(full.rows.at(-1).date, day);
    assert.ok(full.rows.every((r) => r.studies && r.warmup === 0));
    assert.deepEqual(
      full.rows.map((r) => r.close),
      before.rows.map((r) => r.close),
    );
    for (const n of [1, 5, 10, 20]) {
      const { rows } = minuteWindow(primary, mode, day, n, sessions, h);
      assert.deepEqual(rows, full.rows.slice(-((240 / mode) * n)));
      plotted(rows);
    }
    const early = minuteWindow(primary, mode, dates[0], 20, sessions, h);
    assert.deepEqual(early.rows, full.rows.slice(0, 240 / mode));
    assert.equal(early.dates.length, 1);
    assert.equal(early.rows.at(-1).date, dates[0]);
  }
});

test("a sparse 7-day archive can display 20 days, but a genuine gap or action restarts the warm-up", () => {
  const primary = tape(),
    h = preheated(primary);
  const all = primary.m5.sessions;
  primary.m5.sessions = all.slice(0, 7);
  h.sessions.push(
    ...all.slice(7).map((s) => ({ ...s, sha256: "b".repeat(64) })),
  );
  for (const period of [15, 30, 60]) {
    const map = chartSessions(primary, period, h);
    assert.equal(map.get(day).step, 1);
    assert.equal(map.get(dates[0]).sha256, undefined);
    const { rows } = minuteWindow(primary, period, day, 20, map, h);
    assert.ok(rows.every((r) => r.studies));
    plotted(rows);
  }
  h.sessions.splice(-4, 1);
  const gaps = minuteWindow(
    primary,
    60,
    day,
    20,
    chartSessions(primary, 60, h),
    h,
  );
  assert.deepEqual(gaps.missing, [dates.at(-4)]);
  assert.equal(gaps.rows.at(-1).warmup, 23);
  primary.m1.sessions[0].previous_close = null;
  const action = minuteWindow(
    primary,
    60,
    day,
    1,
    chartSessions(primary, 60, h),
    h,
  );
  assert.equal(action.rows.at(-1).warmup, 31);
  for (const corrupt of [
    { dates: h.dates.slice(0, -1) },
    { instrument_id: "000001.SZ" },
    { as_of: dates[0] },
    { snapshot_id: "stale" },
    { sessions: [{ ...h.sessions[0], bars: [] }] },
    { sessions: [{ ...h.sessions[0], sha256: "wrong" }] },
    { sessions: [h.sessions[0], h.sessions[0]] },
  ]) {
    assert.equal(validStudyHistory(primary, { ...h, ...corrupt }), false);
    assert.equal(chartSessions(primary, 60, { ...h, ...corrupt }).size, 8);
  }
});

test("five independent native trading days keep 09:30 and restart VWAP every day", () => {
  const { rows, sessions, missing } = minuteWindow(tape(), "line", day, 5);
  assert.equal(rows.length, 1205);
  assert.deepEqual(missing, []);
  assert.equal(sessions.size, 5);
  for (let i = 0; i < 5; i++) {
    const first = rows[241 * i],
      last = rows[241 * i + 240];
    assert.equal(first.time, "09:30");
    assert.equal(first.date, dates[i + 15]);
    assert.equal(first.start, true);
    assert.equal(first.mean, 115 + i);
    assert.equal(first.totalAmount, 115 + i);
    assert.equal(first.traded, 1);
    assert.equal(last.time, "15:00");
    assert.equal(last.traded, (241 * 242) / 2);
    assert.equal(last.mean, 115 + i);
  }
  assert.equal(busiest(rows), 1204);
  assert.equal(completedMinutes(rows, dates[17] + " 09:45"), 241 * 2 + 16);
});

test("5/15/30/60 minute ranges preserve lunch, open, turnover and the selected historical end", () => {
  for (const mode of [5, 15, 30, 60]) {
    const { rows } = minuteWindow(tape(), mode, day, 20);
    const n = 240 / mode;
    assert.equal(rows.length, 20 * n);
    assert.equal(rows[0].time, clockSlots(mode)[0]);
    assert.equal(rows[n / 2 - 1].time, "11:30");
    assert.equal(rows[n / 2].time, clockSlots(mode)[n / 2]);
    assert.equal(rows[n - 1].time, "15:00");
    assert.equal(rows[n - 1].traded, (48 * 49) / 2);
    assert.equal(rows[n].open, 101);
    assert.equal(rows.at(-1).traded, (240 * 241) / 2);
    assert.equal(rows.at(-1).totalAmount, ((240 * 241) / 2) * 119);
    assert.ok(rows.at(-1).studies);
    assert.equal(
      completedMinutes(rows, dates[6] + " 09:45"),
      6 * n + Math.floor(15 / mode),
    );
    assert.equal(completedMinutes(rows, dates[6] + " 13:00"), 6 * n + n / 2);
    const sliced = minuteWindow(tape(), mode, dates[12], 5);
    assert.equal(sliced.rows.length, 5 * n);
    assert.deepEqual(sliced.rows.at(-1), rows[13 * n - 1]);
    assert.equal(sliced.rows.at(-1).date, dates[12]);
  }
});

test("a missing session and an unknown prior close break preheating without inventing bars", () => {
  const t = tape();
  t.m5.sessions.splice(13, 1);
  const part = minuteWindow(t, 60, day, 20);
  assert.deepEqual(part.missing, [dates[13]]);
  assert.equal(part.rows.length, 76);
  assert.ok(part.rows[51].studies);
  assert.equal(part.rows[52].missing, 1);
  assert.equal(part.rows[52].warmup, 34);
  assert.equal(part.rows.at(-1).studies, null);
  const changed = tape();
  changed.m1.sessions[0].previous_close = null;
  assert.equal(minuteWindow(changed, 60, day, 1).rows[3].warmup, 31);
  const line = tape();
  line.intraday.sessions[2].bars.pop();
  const { rows, missing } = minuteWindow(line, "line", day, 5);
  assert.equal(rows.length, 4 * 241);
  assert.deepEqual(missing, [dates[17]]);
  assert.equal(rows[482].reset, true);
});

function oneMinuteInput() {
  const primary = tape();
  const prior = primary.intraday.sessions.at(-2);
  prior.sha256 = "d".repeat(64);
  prior.source = "东方财富";
  Object.assign(prior.bars[0], { low: 119, high: 119, close: 119 });
  for (const [i, bar] of prior.bars.entries()) {
    if (i && i < 240) bar.close = 118 + (i % 13) / 10;
  }
  return { primary, prior, current: primary.m1.sessions[0] };
}
const oneMinute = (t) => minuteWindow(t, 1, day, 1, undefined, undefined, true);

test("09:31 uses the prior day's verified minute HLC, without borrowing an open or volume", () => {
  const { primary, prior, current } = oneMinuteInput();
  const start = structuredClone(primary);
  const result = oneMinute(primary);
  assert.deepEqual(primary, start);
  assert.deepEqual(result.dates, [day]);
  assert.deepEqual([...result.sessions.keys()], [day]);
  assert.equal(result.rows.length, 240);
  const first = result.rows[0];
  assert.equal(first.date, day);
  assert.equal(first.time, "09:31");
  assert.equal(first.open, current.bars[0].open);
  assert.equal(first.traded, current.bars[0].volume);
  assert.equal(first.totalAmount, current.bars[0].amount);
  assert.equal(first.bollWarmup, 0);
  assert.equal(first.warmup, 0);
  assert.equal(prior.bars[12].open, null);
  const step = minuteStudies();
  for (const b of prior.bars.slice(1)) step(b);
  for (const [i, bar] of current.bars.entries()) {
    const ref = step(bar);
    assert.deepEqual(result.rows[i].studies, ref.studies);
    assert.deepEqual(result.rows[i].boll, ref.boll);
  }
  plotted(result.rows);
  current.bars[1].close = 119.4;
  prior.bars[0].volume *= 12;
  assert.deepEqual(oneMinute(primary).rows[0], first);
});

test("1m rejects a bridged gap, action, inconsistent receipt and incomplete prior trend", () => {
  for (const change of [
    ({ primary }) => primary.intraday.sessions.splice(-2, 1),
    ({ primary, prior }) => primary.intraday.sessions.push(prior),
    ({ primary }) => (primary.intraday.price_basis = "forward"),
    ({ primary }) => (primary.intraday.available = false),
    ({ primary }) => (primary.minute_dates = undefined),
    ({ prior }) => (prior.sha256 = "bad"),
    ({ prior }) => (prior.date = day),
    ({ prior }) => (prior.bars[30].time = "09:59"),
    ({ prior }) => (prior.bars[120].low = 500),
    ({ prior }) => (prior.bars[0].high = 120),
    ({ prior }) => (prior.ohlc_match = false),
    ({ prior }) => prior.bars.splice(66, 1),
    ({ current }) => (current.previous_close = null),
    ({ current }) => (current.previous_close = "119"),
    ({ current }) => (current.previous_close = 119.02),
  ]) {
    const data = oneMinuteInput();
    change(data);
    const rows = oneMinute(data.primary).rows;
    assert.equal(rows[0].studies, null, String(change));
    assert.equal(rows[0].boll, null, String(change));
    assert.equal(rows[19].bollWarmup, 0);
    assert.ok(rows[34].studies);
  }
});

test("minute studies match Python enrich_bars initialization, seed and both histories", () => {
  const step = minuteStudies();
  const results = Array.from({ length: 80 }, (_, i) => {
    const p = 100 + Math.floor(i / 2) + (i % 7);
    return step({ open: p, high: p + 2, low: p - 1, close: p + 1 });
  });
  const check = (at, expected) =>
    Object.values(results[at].studies).forEach((actual, i) =>
      assert.ok(Math.abs(actual - expected[i]) < 1e-11),
    );
  assert.ok(results.slice(0, 34).every((v) => !v.studies));
  check(
    34,
    [
      84.98714334829039, 79.27010051594435, 3.6071966744040083,
      3.1936345185362445, 0.8271243117355276,
    ],
  );
  check(
    79,
    [
      65.52940664388787, 70.55554393531156, 3.29057759761713,
      3.4619753747359416, -0.34279555423762353,
    ],
  );
  const flat = { open: 5, high: 5, low: 5, close: 5 };
  assert.equal(step(flat, true).warmup, 34);
  for (let i = 0; i < 33; i++) step(flat);
  const value = step(flat).studies;
  assert.deepEqual([value.k, value.d, value.hist], [50, 50, 0]);
  assert.equal("j" in value, false);
});

test("a point-in-time read rejects later, malformed, missing and incorrectly labelled data", () => {
  const line = tape().intraday.sessions.at(-1).bars.slice(0, 16);
  const quick = (rows, series = "intraday", through = "09:45", max = "09:45") =>
    quickRows(day, rows, series, through, max);
  const first = quick(line);
  assert.equal(first.length, 16);
  assert.equal(first.at(-1).totalAmount, 136 * 119);
  assert.deepEqual(quick(line, "intraday", "09:45", "09:44"), []);
  assert.deepEqual(quick(line.slice(1)), []);
  assert.deepEqual(
    quick([...line.slice(0, 10), line[10], ...line.slice(10)]),
    [],
  );
  assert.deepEqual(quick([{ ...line[0], amount: -1 }, ...line.slice(1)]), []);
  assert.deepEqual(quick(line, "m1"), []);
  const fives = tape().m5.sessions.at(-1).bars.slice(0, 3);
  assert.equal(quick(fives, "m5").length, 3);
  assert.deepEqual(quick(fives, "m1"), []);
  assert.deepEqual(quick(fives), []);
});

test("BOLL uses each 20-close population, before the 35th oscillator bar and without future prices", () => {
  const step = minuteStudies(true);
  const prices = Array.from(
    { length: 61 },
    (_, i) => 10 + (i % 4) * 0.19 + i * 0.007,
  );
  const tick = (p, reset = false) =>
    step({ open: p, high: p + 1, low: p - 1, close: p }, reset);
  const rows = prices.map((p) => tick(p));
  for (const [i, row] of rows.entries()) {
    assert.equal(row.bollWarmup, Math.max(0, 19 - i));
    assert.equal(!!row.studies, i >= 34);
    if (i < 19) {
      assert.equal(row.boll, null);
      continue;
    }
    const sample = prices.slice(i - 19, i + 1);
    const mean = sample.reduce((sum, v) => sum + v) / 20;
    const width =
      2 * Math.sqrt(sample.reduce((sum, v) => sum + (v - mean) ** 2, 0) / 20);
    for (const [key, v] of Object.entries({
      upper: mean + width,
      middle: mean,
      lower: mean - width,
    }))
      assert.ok(Math.abs(row.boll[key] - v) < 1e-12);
  }
  assert.equal(tick(9, true).bollWarmup, 19);
  for (let i = 0; i < 18; i++) assert.equal(tick(9).boll, null);
  const flat = tick(9);
  assert.deepEqual(flat.boll, { upper: 9, middle: 9, lower: 9 });
  assert.equal(flat.studies, null);
  assert.equal(flat.warmup, 15);
});

function alternateMinute(extraGaps = []) {
  const { primary, current, prior } = oneMinuteInput();
  const missing = [...extraGaps, "14:58", "14:59"];
  const sha = "9".repeat(64);
  primary.m1.sha256 = sha;
  Object.assign(current, {
    format: "sina-stock-one-v1",
    line_only: false,
    source: "新浪财经",
    missing_times: missing,
    sha256: sha,
    bars: current.bars.filter((b) => !missing.includes(b.time)),
    seed: {
      date: prior.date,
      bars: prior.bars
        .slice(1)
        .filter((b) => !["14:58", "14:59"].includes(b.time))
        .map(({ time, high, low, close }) => ({ time, high, low, close })),
    },
  });
  return { primary, current };
}

test("native one-minute recovery keeps the auction clock, seeds exactly once and never replaces independent five-minute bars", () => {
  const { primary, current } = alternateMinute();
  const rows = oneMinute(primary).rows;
  assert.equal(rows.length, 238);
  assert.equal(rows[0].time, "09:31");
  assert.ok(rows.every((r) => r.studies && r.boll));
  assert.equal(rows.at(-2).slot, 236);
  assert.equal(rows.at(-1).slot, 239);
  assert.equal(rows.at(-1).time, "15:00");
  assert.ok(rows.at(-1).gapBefore);
  assert.equal(completedMinutes(rows, "14:59"), 237);
  const step = minuteStudies();
  for (const p of current.seed.bars) step(p);
  for (const [i, r] of rows.entries()) {
    const values = step(current.bars[i]);
    assert.deepEqual(r.studies, values.studies);
    assert.deepEqual(r.boll, values.boll);
  }
  for (const mode of [5, 15, 30, 60]) {
    const view = minuteWindow(primary, mode, day, 1);
    assert.equal(view.sessions.get(day).step, 5);
    assert.equal(view.rows.length, 240 / mode);
  }
  const html = render(MinutePlot, {
    line: false,
    multi: false,
    rows,
    total: 240,
    focus: null,
    read: () => {},
    settings: { metric: "volume", kd: "KDJ", macd: true, boll: true },
  });
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
  for (const s of ["upper", "middle", "lower", "k", "d", "dif", "dea", "hist"])
    assert.ok(html.includes('data-series="' + s + '"'));
  const q = quickRows(
    day,
    current.bars,
    "m1",
    "15:00",
    null,
    119,
    current.format,
  );
  assert.equal(q.at(-1).slot, 239);
  assert.equal(
    quickRows(day, current.bars, "m1", "15:00", "14:59", 119, current.format)
      .length,
    0,
  );
  assert.equal(quickRows(day, current.bars, "m1", "15:00").length, 0);
});

test("foreign, partial or malformed native bars and seeds cannot stand in for full clocks", () => {
  for (const change of [
    (s) => (s.source = "东方财富"),
    (s) => (s.sha256 = "1".repeat(64)),
    (s) => (s.missing_times = []),
    (s) => s.missing_times.reverse(),
    (s) => s.bars.splice(2, 1),
    (s) => (s.bars.at(-1).time = "14:59"),
    (s) => (s.bars[0].volume = 0.5),
    (s) => delete s.format,
    (s) => (s.line_only = true),
  ]) {
    const { primary, current } = alternateMinute();
    change(current);
    assert.deepEqual(oneMinute(primary).rows, []);
  }
  for (const change of [
    (s) => (s.seed.date = day),
    (s) => (s.seed.bars[2].high = null),
    (s) => (s.seed.bars[3].time = "09:33"),
    (s) => s.seed.bars.pop(),
    (s) => (s.previous_close = null),
  ]) {
    const { primary, current } = alternateMinute();
    change(current);
    const rows = oneMinute(primary).rows;
    assert.equal(rows.length, 238);
    assert.ok(rows[0].reset && !rows[0].boll && !rows[0].studies);
  }
  const { primary } = alternateMinute(["09:57"]);
  const bars = oneMinute(primary).rows;
  const next = bars.find((b) => b.time === "09:58");
  assert.ok(next.gapBefore && next.reset && next.warmup === 34 && !next.boll);
  assert.equal(next.slot, 27);
  assert.equal(bars.at(-1).slot, 239);
});

test("price-only alternate is allowed for archived lines and clips, never for a high/low, a candle or a seed", () => {
  const { primary, prior } = oneMinuteInput();
  const current = primary.intraday.sessions.at(-1);
  for (const s of [prior, current]) {
    Object.assign(s, {
      format: "tencent-stock-trend-v1",
      sha256: "e".repeat(64),
      source: "腾讯证券",
      ohlc_match: false,
    });
    s.bars = s.bars.map((p) => ({ ...p, high: null, low: null }));
  }
  const lineRows = minuteWindow(primary, "line", day, 5).rows;
  assert.equal(lineRows.length, 1205);
  assert.equal(lineRows.at(-1).high, null);
  assert.equal(lineRows.at(-1).low, null);
  assert.equal(lineRows.at(-1).time, "15:00");
  assert.equal(oneMinute(primary).rows[0].warmup, 34);
  const sliced = current.bars.slice(0, 16);
  assert.equal(
    quickRows(day, sliced, "intraday", "09:45", "09:45", 119, current.format)
      .length,
    16,
  );
  assert.deepEqual(quickRows(day, sliced, "intraday", "09:45"), []);
  assert.deepEqual(
    quickRows(day, sliced, "m1", "09:45", null, 119, current.format),
    [],
  );
  primary.m1.available = false;
  assert.deepEqual(oneMinute(primary).rows, []);
  current.bars[1].low = 1;
  assert.equal(minuteWindow(primary, "line", day, 1).rows.length, 0);
});

test("minute BOLL is a separate candle panel alongside KDJ's two lines, volume and MACD", () => {
  const primary = tape(),
    h = preheated(primary);
  const renderPlot = (rows, overrides = {}) =>
    render(MinutePlot, {
      line: false,
      focus: null,
      multi: true,
      total: rows.length,
      read: () => {},
      rows,
      settings: {
        metric: "amount",
        kd: "KDJ",
        macd: true,
        boll: true,
        ...overrides,
      },
    });
  for (const period of [1, 5, 15, 30, 60]) {
    const map = chartSessions(primary, period, h);
    const get = (n) => minuteWindow(primary, period, day, n, map, h, true).rows;
    const full = get(20);
    assert.equal(
      full.filter((r) => !!r.boll).length,
      period === 1 ? 221 : 4800 / period,
    );
    for (const span of period === 1 ? [1] : [1, 5, 10, 20]) {
      const view = get(span);
      assert.deepEqual(view, full.slice(-((240 / period) * span)));
      const svg = renderPlot(view);
      assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
      for (const key of [
        "upper",
        "middle",
        "lower",
        "k",
        "d",
        "dif",
        "dea",
        "hist",
      ])
        assert.match(svg, new RegExp('data-series="' + key + '"'));
      assert.match(svg, /成交额/);
      assert.match(svg, /data-study="boll"/);
      assert.match(svg, /data-boll-candles/);
      assert.match(svg, /BOLL · 20,2/);
      assert.match(svg, /KDJ · 9,3,3/);
      assert.doesNotMatch(svg, /data-series="j"/);
      assert.ok(svg.indexOf("成交额") < svg.indexOf('data-study="boll"'));
      assert.ok(
        svg.indexOf('data-study="boll"') < svg.indexOf('data-study="kd"'),
      );
      assert.doesNotMatch(
        renderPlot(view, { boll: false }),
        /data-study="boll"/,
      );
      const onlyKD = renderPlot(view, { kd: "KDJ", macd: false });
      assert.doesNotMatch(onlyKD, /data-series="(?:dif|dea|j)"/);
      assert.match(onlyKD, /data-study="boll"/);
    }
    if (period === 1) {
      const warming = renderPlot(full.slice(0, 19));
      assert.match(warming, /data-boll-candles/);
      assert.match(warming, /预热还需 1 根/);
      assert.doesNotMatch(warming, /data-series="upper"/);
      const first = renderPlot(full.slice(0, 20));
      assert.equal((first.match(/<circle/g) || []).length, 3);
      assert.doesNotMatch(first, /data-series="dif"/);
    }
  }
  primary.m5.sessions.splice(-7, 1);
  let rows = minuteWindow(
    primary,
    60,
    day,
    20,
    chartSessions(primary, 60, h),
    h,
    true,
  ).rows;
  assert.equal(rows.at(-6).bollWarmup, 1);
  assert.equal(rows.at(-5).bollWarmup, 0);
  assert.ok(rows.at(-1).boll && !rows.at(-1).studies);
  const upper = renderPlot(rows).match(/data-series="upper" d="([^"]+)"/)[1];
  assert.equal(upper.match(/M/g).length, 2);
  primary.m1.sessions[0].previous_close = null;
  rows = minuteWindow(
    primary,
    60,
    day,
    1,
    chartSessions(primary, 60, h),
    h,
    true,
  ).rows;
  assert.equal(rows.at(-1).bollWarmup, 16);
  assert.equal(rows.at(-1).boll, null);
  assert.ok(
    minuteWindow(primary, "line", day, 5, undefined, h, true).rows.every(
      (r) => !r.boll,
    ),
  );
});

test("full 20-day price window distinguishes missing leading history from verified warm-up", () => {
  const primary = tape(),
    h = preheated(primary);
  for (const period of [5, 15, 30, 60]) {
    const n = (20 * 240) / period;
    for (const history of [undefined, h]) {
      const map = chartSessions(primary, period, history);
      const { rows, dates: shown } = minuteWindow(
        primary,
        period,
        day,
        20,
        map,
        history,
        true,
      );
      assert.deepEqual(shown, dates);
      assert.equal(rows.length, n);
      assert.deepEqual(studyCoverage(rows, n, true, true), {
        studied: history ? n : n - 34,
        bandCount: history ? n : n - 19,
        reason: history ? "" : "图前历史不足",
      });
      assert.equal(studyCoverage(rows, n, false, false).reason, "");
      assert.equal(studyCoverage(rows, 0, true, true).reason, "");
    }
  }
});

test("replay cannot reveal later missing dates or a reference break", () => {
  const primary = tape(),
    h = preheated(primary);
  primary.m5.sessions[6].previous_close = 124;
  primary.m5.sessions.splice(12, 1);
  const map = chartSessions(primary, 60, h);
  const { rows } = minuteWindow(primary, 60, day, 20, map, h, true);
  const at = (i) => studyCoverage(rows, i, true, true).reason;
  assert.equal(at(24), "");
  assert.equal(at(25), "前收不可比");
  assert.equal(at(48), "前收不可比");
  assert.equal(at(49), "前收不可比 · 缺档后重算");
  const short = minuteWindow(primary, 60, dates[6], 1, map, h, true);
  assert.equal(studyCoverage(short.rows, 1, false, true).reason, "前收不可比");
});

test("only enabled studies explain missing values and a lost trading day restarts both", () => {
  const primary = tape();
  const map = chartSessions(primary, 60);
  // Five earlier sessions give BOLL 20 observations, fewer than the 34 needed for the other lines.
  const { rows } = minuteWindow(primary, 60, dates[5], 1, map, undefined, true);
  assert.equal(studyCoverage(rows, 4, true, false).reason, "");
  assert.equal(studyCoverage(rows, 4, false, true).reason, "图前历史不足");
  map.delete(dates[16]);
  const partial = minuteWindow(primary, 60, day, 5, map, undefined, true);
  assert.equal(studyCoverage(partial.rows, 4, true, true).reason, "");
  assert.equal(studyCoverage(partial.rows, 5, true, true).reason, "缺档后重算");
});
