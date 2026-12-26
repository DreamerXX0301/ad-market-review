import { test } from "node:test";
import assert from "node:assert/strict";
import { loadStudio } from "./studioTestUtils.mjs";

const {
  CHIP_WINDOW,
  chipWindow,
  chipGaps,
  hasTurnoverGap,
  estimateChips,
  clockSlots,
  completedMinutes,
  sessionsFor,
  minuteArchive,
  minuteCoverage,
  rollupMinutes,
} = await loadStudio("./stockTapeModel.ts");
const near = (a, b, delta = 1e-10) =>
  assert.ok(Math.abs(a - b) < delta, [a, b].join(" != "));
const row = (i, value = 10, rate = 2) => ({
  date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
  low: value,
  high: value,
  vwap: value,
  close: value,
  turnover_pct: rate,
});
const history = (count = CHIP_WINDOW, price = 10, rate = 2) =>
  Array.from({ length: count }, (_, i) => row(i, price, rate));
const estimate = (rows, step) => estimateChips(rows, rows.at(-1).date, step);

const halt = (i, source = "BaoStock") => ({
  date: row(i).date,
  reason: "已核实全天停牌",
  needs_turnover: false,
  suspended: true,
  source,
});

test("两次全天停牌按历史光标独立跳过，210 日筹码权重、除权和两档分布与实际成交序列一致", () => {
  const days = history(260);
  days[17] = row(17, 12, 90);
  days[140].action = { offset: -0.25, divisor: 1.1 };
  days[214] = row(214, 8, 40);
  for (let i = 215; i < 225; i++) days[i] = halt(i);
  for (let i = 240; i < 243; i++) days[i] = halt(i, "exchange");
  days[254] = row(254, 7, 55);
  const before = JSON.stringify(days);
  for (const [i, skipped] of [
    [214, 0],
    [225, 10],
    [239, 10],
    [243, 13],
    [259, 13],
  ]) {
    const cursor = days[i].date;
    const { rows, halts } = chipWindow(days, cursor);
    const expected = days
      .slice(0, i + 1)
      .filter((r) => !r.suspended)
      .slice(-210);
    assert.deepEqual(rows, expected);
    assert.equal(
      halts.reduce((n, x) => n + x.count, 0),
      skipped,
    );
    assert.deepEqual(chipGaps(days, cursor), []);
    assert.equal(hasTurnoverGap(days, cursor), false);
    for (const step of [1, 5]) {
      const model = estimateChips(days, cursor, step);
      assert.equal(model.available, true);
      assert.equal(model.start, days[i - 209 - skipped].date);
      assert.deepEqual(model, estimate(expected, step));
    }
  }
  assert.deepEqual(chipWindow(days, days[243].date).halts, [
    {
      start: days[215].date,
      end: days[224].date,
      count: 10,
      source: "BaoStock",
    },
    {
      start: days[240].date,
      end: days[242].date,
      count: 3,
      source: "exchange",
    },
  ]);
  assert.equal(JSON.stringify(days), before);
});

test("停牌只让出自己的位置，向前多取的缺日仍需核验，窗口外缺口不参与", () => {
  const days = history(216);
  const cursor = days[215].date;
  days[212] = halt(212);
  days[213] = halt(213);
  days[3] = {
    date: days[3].date,
    reason: "无来源换手率",
    needs_turnover: true,
  };
  assert.equal(estimate(days).available, true);
  assert.equal(hasTurnoverGap(days, cursor), false);
  days[4] = {
    date: days[4].date,
    reason: "流通股本待核",
    needs_turnover: true,
  };
  assert.equal(estimate(days).valid, 209);
  assert.equal(hasTurnoverGap(days, cursor), true);
  assert.deepEqual(chipGaps(days, cursor), [
    { reason: "流通股本待核", dates: [days[4].date] },
  ]);
  days[4].needs_turnover = false;
  assert.equal(hasTurnoverGap(days, cursor), false);
  assert.equal(estimate(days).available, false);
  assert.equal(estimate(days.slice(5)).valid, 209);
  assert.match(estimateChips(days, days[213].date).reason, /选中日全天停牌/);
});

test("无标记、日期错乱和与价格冲突的停牌记录均不跳过，也不以空值当零换手", () => {
  for (const change of [
    { suspended: undefined },
    { source: undefined },
    { needs_turnover: true },
    { turnover_pct: 0 },
    { close: 10 },
    { date: row(149).date },
    { action: { offset: 0, divisor: 2 } },
  ]) {
    const days = history(225);
    days[150] = { ...halt(150), ...change };
    assert.equal(estimate(days).available, false);
  }
  const days = history(224);
  days[12] = halt(12);
  days[80].turnover_pct = 0;
  assert.equal(estimate(days).start, days[14].date);
  near(estimate(days).remaining, 0.98 ** 209);
  assert.deepEqual(chipWindow(days, days.at(-1).date).halts, []);
});

test("停牌过长时只查光标以内的 420 日，保留有效日不足的提示", () => {
  const days = history(450);
  for (let i = 205; i < 416; i++) days[i] = halt(i);
  const result = estimateChips(days, days[429].date);
  assert.equal(result.available, false);
  assert.equal(result.valid, 209);
  assert.match(result.reason, /不足 210/);
});

test("only list sources contributing to the selected 210 sessions", () => {
  const rows = history(212);
  rows[0].source = "已移出";
  rows[1].source = "BaoStock";
  rows[2].source = "BaoStock";
  rows[210].source = "新浪财经";
  rows[210].confirmed_by = "搜狐证券";
  rows[211].source = "腾讯证券";
  assert.deepEqual(estimateChips(rows, rows[210].date).sources, [
    "BaoStock",
    "新浪财经",
  ]);
  assert.deepEqual(estimateChips(rows, rows[211].date).sources, [
    "BaoStock",
    "新浪财经",
    "腾讯证券",
  ]);
});

test("210 sessions retain the exact unobserved residual and separate flat cost from profit", () => {
  const rows = history();
  const result = estimate(rows);
  assert.equal(result.available, true);
  assert.equal(result.start, rows[0].date);
  near(result.remaining, 0.98 ** 210);
  near(result.profit, 0);
  near(result.flat, 1);
  near(result.mean, 10);
  assert.deepEqual(
    [
      result.peak,
      result.median,
      result.p05,
      result.p15,
      result.p85,
      result.p95,
    ],
    [10, 10, 10, 10, 10, 10],
  );
  assert.equal(estimate(history(209)).available, false);
  assert.equal(estimate(history(210, 10, 0)).available, false);
});

test("weights decay in time, and 70% and 90% costs use the full distribution", () => {
  const q = history(210, 10, 0);
  q[207] = row(207, 8, 100);
  q[208] = row(208, 10, 80);
  q[209] = row(209, 12, 10);
  const m = estimate(q);
  near(m.remaining, 0);
  near(m.profit, 0.9);
  near(m.flat, 0.1);
  near(m.mean, 8 * 0.18 + 10 * 0.72 + 12 * 0.1);
  assert.deepEqual(
    [m.p05, m.p15, m.median, m.peak, m.p85, m.p95],
    [8, 8, 10, 10, 10, 12],
  );
  assert.equal(m.bins.length, 401);
  assert.equal(estimate(q, 5).bins.length, 81);
});

test("a triangular daily price range is integrated at tick boundaries, including one-sided modes", () => {
  const rows = history(210, 10, 0);
  Object.assign(rows[209], {
    low: 10,
    high: 10.02,
    vwap: 10.01,
    close: 10.01,
    turnover_pct: 100,
  });
  const mid = estimate(rows);
  assert.equal(mid.peak, 10.01);
  near(mid.bins[0], 0.125);
  near(mid.bins[1], 0.75);
  near(mid.bins[2], 0.125);
  near(mid.profit, 0.125);
  near(mid.flat, 0.75);
  rows[209].vwap = 10;
  const start = estimate(rows);
  near(start.bins[0], 0.4375);
  near(start.bins[2], 0.0625);
  rows[209].vwap = 10.02;
  const end = estimate(rows);
  near(end.bins[0], 0.0625);
  near(end.bins[2], 0.4375);
  assert.equal(estimate(rows, 5).bins.length, 1);
});

test("affine cash, bonus and rights events affect only older lots, in chronological order", () => {
  const days = history(210, 21, 0);
  days[207].turnover_pct = 100;
  days[208] = { ...row(208, 12, 50), action: { offset: -1, divisor: 2 } };
  days[209] = { ...row(209, 11, 20), action: { offset: 2, divisor: 1.2 } };
  const m = estimate(days);
  const earlier = ((21 - 1) / 2 + 2) / 1.2;
  const middle = Math.round(((12 + 2) / 1.2) * 100) / 100;
  assert.equal(m.actions, 2);
  near(m.mean, 0.4 * earlier + 0.4 * middle + 0.2 * 11);
  near(m.profit, 0.4);
  near(m.flat, 0.2);
  const later = [
    ...days,
    { ...row(210, 4, 100), action: { offset: -9, divisor: 2 } },
  ];
  assert.deepEqual(estimateChips(later, days.at(-1).date), m);
  const oldGap = [{ date: "2001-01-01", reason: "缺日" }, ...days];
  assert.deepEqual(estimate(oldGap), m);
});

test("unknowns, malformed rates, duplicated days, broken actions and unbounded grids fail closed", () => {
  for (const change of [
    { reason: "换手缺失" },
    { turnover_pct: null },
    { turnover_pct: 101 },
    { turnover_pct: -1 },
    { vwap: Infinity },
    { vwap: 11 },
    { close: 0 },
    { low: 0 },
    { high: 8 },
    { date: row(49).date },
    { action: { offset: 1, divisor: 0 } },
    { action: { offset: -99, divisor: 1 } },
    { high: 5000 },
  ]) {
    const q = history();
    Object.assign(q[50], change);
    assert.equal(estimate(q).available, false, JSON.stringify(change));
  }
  assert.equal(estimateChips(history(), "2020-01-01").valid, 0);
});

const day = "2026-01-09";
const session = (step, date = day) => ({
  step,
  date,
  ohlc_match: true,
  previous_close: 10,
  bars: clockSlots(step).map((time, i) => ({
    time,
    open: 10 + i,
    close: 11 + i,
    low: 9 + i,
    high: 12 + i,
    volume: 100,
    amount: (10 + i) * 100,
  })),
});
const feed = (step, dates = [day]) => ({
  step,
  price_basis: "none",
  available: true,
  sessions: dates.map((d) => session(step, d)),
});

function points(dates) {
  const source = feed(1, dates);
  for (const s of source.sessions) {
    s.line_only = true;
    s.bars.unshift({ ...s.bars[0], time: "09:30" });
    for (const b of s.bars) b.open = null;
  }
  return source;
}

test("a locally complete trading day stays complete with only 8/20 verified five-minute sessions", () => {
  const dates = Array.from({ length: 28 }, (_, i) => {
    const stamp = new Date(day + "T12:00:00Z");
    stamp.setUTCDate(stamp.getUTCDate() - i);
    return stamp;
  })
    .filter((d) => d.getUTCDay() > 0 && d.getUTCDay() < 6)
    .map((d) => d.toISOString().slice(0, 10));
  const tape = {
    as_of: day,
    intraday: { ...points(dates.slice(0, 5)), complete: true },
    m1: feed(1),
    m5: {
      ...feed(5, dates.slice(0, 8)),
      rejected: dates
        .slice(8)
        .map((date) => ({ date, reason: "价格与日线不符" })),
    },
  };
  const archive = minuteArchive(tape);
  assert.ok(archive.one && archive.canExtend);
  assert.equal(archive.line.bars.length, 241);
  assert.equal(archive.five.step, 1);
  assert.equal(archive.trend.count, 5);
  assert.equal(archive.trend.total, 5);
  assert.equal(archive.candles.count, 8);
  assert.equal(archive.candles.total, 20);
  assert.deepEqual(archive.candles.gaps, [
    { reason: "价格与日线不符", dates: dates.slice(8) },
  ]);
});

test("day rollups count once, native failures never hide valid charts or invent missing dates", () => {
  const prior = "2026-01-08";
  const tape = {
    as_of: day,
    intraday: {
      ...points([prior]),
      rejected: [{ date: day, reason: "无分时" }],
    },
    m1: feed(1),
    m5: {
      ...feed(5, [prior]),
      rejected: [
        { date: day, reason: "无原始柱" },
        { date: "2026-01-12", reason: "未来" },
      ],
    },
  };
  const a = minuteArchive(tape);
  assert.ok(a.one);
  assert.equal(a.canExtend, false);
  assert.equal(a.line.line_only, undefined);
  assert.equal(a.candles.count, 2);
  assert.equal(a.candles.total, 2);
  assert.deepEqual(a.candles.gaps, []);
  tape.m1.sessions[0].bars.pop();
  const b = minuteArchive(tape);
  assert.ok(!b.one && !b.five && !b.line && b.canExtend);
  assert.deepEqual(b.candles.gaps, [{ reason: "无原始柱", dates: [day] }]);
  const missing = { available: false, reason: "暂不可用" };
  const c = minuteArchive({ ...tape, m5: missing, intraday: missing });
  assert.equal(c.candles.total, null);
  assert.equal(c.trend.total, null);
  assert.equal(c.candles.unknown, "暂不可用");
});

test("only an aligned calendar supplies missing history when the whole raw feed is absent", () => {
  const dates = Array.from({ length: 20 }, (_, i) => {
    const stamp = new Date(day + "T12:00:00Z");
    stamp.setUTCDate(stamp.getUTCDate() - 19 + i);
    return { date: stamp.toISOString().slice(0, 10) };
  });
  const missing = { available: false, reason: "来源未返回" };
  const tape = {
    as_of: day,
    m1: feed(1),
    m5: missing,
    intraday: missing,
    chips: { days: dates },
  };
  const a = minuteArchive(tape);
  assert.ok(a.one && a.canExtend);
  assert.equal(a.candles.count, 1);
  assert.equal(a.candles.total, 20);
  assert.equal(a.trend.total, 5);
  assert.equal(a.trend.gaps[0].dates.length, 4);
  assert.equal(a.candles.gaps[0].dates.includes(day), false);
  assert.equal(a.candles.gaps[0].reason, missing.reason);
  const b = minuteArchive({ ...tape, chips: { days: dates.slice(0, -1) } });
  assert.equal(b.candles.total, null);
  assert.equal(b.trend.total, null);
  assert.equal(b.trend.gaps.length, 0);
});

test("a sparse 1-minute fallback reports the missing points in the trend view", () => {
  const all = session(1);
  const sparse = {
    ...all,
    bars: [all.bars[0], ...all.bars.slice(-80)],
    missing_times: all.bars.slice(1, -80).map((b) => b.time),
  };
  assert.equal(
    minuteCoverage(sparse, "line"),
    "81/240 个分钟收盘点 · 缺 159 点",
  );
  assert.equal(minuteCoverage(sparse, 1), "81/240 根 · 缺 159 根");
  const trend = {
    ...all,
    line_only: true,
    bars: [{ time: "09:30" }, ...all.bars],
  };
  assert.equal(minuteCoverage(trend, "line"), "241 个分时点");
});

test("regular sessions skip lunch and coarser candles do not mix morning and afternoon", () => {
  assert.equal(minuteCoverage(session(1), 5), "48 根 · 由 1 分钟合成");
  assert.equal(minuteCoverage(session(1), "line"), "240 个分钟收盘点");
  assert.equal(minuteCoverage(session(5), 15), "16 根 · 由 5 分钟合成");
  assert.equal(minuteCoverage(session(1), 60), "4 根 · 由 1 分钟合成");
  assert.deepEqual(clockSlots(0), []);
  assert.deepEqual(clockSlots(7), []);
  const regular = session(1);
  for (const [frame, n] of [
    ["line", 240],
    [1, 240],
    [5, 48],
    [15, 16],
    [30, 8],
    [60, 4],
  ]) {
    const bars = rollupMinutes(regular, frame);
    assert.equal(bars.length, n);
    assert.equal(bars[n / 2 - 1].time, "11:30");
    assert.equal(bars.at(-1).time, "15:00");
    assert.equal(bars.at(-1).traded, 24000);
    near(bars.at(-1).mean, 129.5);
    assert.equal(bars[n / 2].open, 130);
  }
  const five = rollupMinutes(regular, 5);
  assert.deepEqual(five[0], {
    time: "09:35",
    open: 10,
    high: 16,
    low: 9,
    close: 15,
    volume: 500,
    amount: 6000,
    traded: 500,
    totalAmount: 6000,
    mean: 12,
  });
  assert.equal(five[24].time, "13:05");
  assert.deepEqual(rollupMinutes(session(5), 1), []);
  assert.deepEqual(rollupMinutes(session(5), "line"), []);
  assert.equal(rollupMinutes(session(5), 60).length, 4);
  regular.bars[0].volume = regular.bars[0].amount = 0;
  assert.equal(rollupMinutes(regular, 1)[0].mean, null);
});

test("only verified sessions at or before observation are admitted, 1m takes precedence over 5m", () => {
  const yesterday = "2026-01-08",
    tomorrow = "2026-01-12";
  const t = {
    as_of: day,
    m1: feed(1, [day, tomorrow]),
    m5: feed(5, [yesterday, day, tomorrow]),
  };
  assert.deepEqual([...sessionsFor(t, "line").keys()], [day]);
  assert.equal(sessionsFor(t, 5).get(day).step, 1);
  assert.equal(sessionsFor(t, 15).get(yesterday).step, 5);
  assert.equal(sessionsFor(t, 30).has(tomorrow), false);
  for (const alter of [
    (s) => s.bars.pop(),
    (s) => {
      s.bars[10].time = "12:59";
    },
    (s) => {
      s.bars[0].amount = -1;
    },
    (s) => {
      s.bars[0].low = 15;
    },
    (s) => {
      s.ohlc_match = false;
    },
    (s) => {
      s.bars[4].close = Infinity;
    },
  ]) {
    const bad = structuredClone(t);
    alter(bad.m1.sessions[0]);
    assert.equal(sessionsFor(bad, 1).size, 0);
    assert.equal(sessionsFor(bad, 5).get(day).step, 5);
  }
  t.m5.price_basis = "forward_event_affine";
  t.m1.available = false;
  assert.equal(sessionsFor(t, 15).size, 0);
});

test("separate minute details require the same verified source day and all opening prices", () => {
  const t = { as_of: day, m1: feed(1), m5: feed(5, []), intraday: feed(1) };
  const detail = t.m1.sessions[0],
    line = t.intraday.sessions[0];
  detail.format = t.m1.format = "eastmoney-minute-detail-v1";
  detail.sha256 = t.m1.sha256 = line.sha256 = "e".repeat(64);
  line.line_only = true;
  line.bars.unshift({ ...line.bars[0], time: "09:30" });
  for (const bar of line.bars) bar.open = null;
  assert.equal(sessionsFor(t, "line").get(day).line_only, true);
  assert.equal(sessionsFor(t, 1).get(day).bars.length, 240);
  assert.equal(rollupMinutes(sessionsFor(t, 5).get(day), 5).length, 48);
  for (const alter of [
    (b) => (b.intraday.sessions[0].sha256 = "a".repeat(64)),
    (b) => b.intraday.sessions[0].bars.pop(),
    (b) => (b.m1.sessions[0].bars[23].open = null),
    (b) => (b.m1.sessions[0].line_only = true),
    (b) => (b.m1.format = undefined),
    (b) => (b.m1.sha256 = "a".repeat(64)),
    (b) => (b.intraday.price_basis = "adjusted"),
  ]) {
    const bad = structuredClone(t);
    alter(bad);
    assert.equal(sessionsFor(bad, 1).size, 0);
    assert.equal(sessionsFor(bad, 5).size, 0);
  }
});

test("preserving the replay cutoff never reveals an unfinished candle when switching views", () => {
  const m1 = rollupMinutes(session(1), "line");
  const m5 = rollupMinutes(session(1), 5);
  const m60 = rollupMinutes(session(1), 60);
  for (const [clock, counts] of [
    ["09:31", [1, 0, 0]],
    ["09:35", [5, 1, 0]],
    ["11:30", [120, 24, 2]],
    ["13:01", [121, 24, 2]],
    ["14:59", [239, 47, 3]],
    [null, [240, 48, 4]],
  ]) {
    assert.deepEqual(
      [m1, m5, m60].map((rows) => completedMinutes(rows, clock)),
      counts,
    );
  }
});

test("native 09:30 trend points keep their own calendar, turnover and missing opens", () => {
  const previous = "2026-01-08";
  const trend = feed(1, [previous, day, "2026-01-12"]);
  for (const s of trend.sessions) {
    s.line_only = true;
    s.bars.unshift({
      ...s.bars[0],
      time: "09:30",
      volume: 2500,
      amount: 25000,
    });
    for (const bar of s.bars) bar.open = null;
  }
  const t = {
    as_of: day,
    intraday: trend,
    m1: feed(1),
    m5: feed(5, [previous, day]),
  };
  const points = sessionsFor(t, "line");
  assert.deepEqual([...points.keys()].sort(), [previous, day]);
  assert.equal(sessionsFor(t, 1).get(day).bars.length, 240);
  assert.equal(sessionsFor(t, 1).has(previous), false);
  const q = rollupMinutes(points.get(day), "line");
  assert.equal(q.length, 241);
  assert.equal(q[0].open, null);
  assert.equal(q[0].time, "09:30");
  assert.equal(q[1].traded, 2600);
  assert.equal(q[120].time, "11:30");
  assert.equal(q[121].time, "13:01");
  assert.deepEqual(rollupMinutes(points.get(day), 1), []);
  assert.deepEqual(rollupMinutes(points.get(day), 5), []);
  trend.sessions[1].bars[0].open = 0;
  assert.equal(sessionsFor(t, "line").get(day).bars.length, 240);
  t.m1.available = false;
  assert.equal(sessionsFor(t, "line").has(day), false);
});

test("today's prefix has a cumulative mean but is never a completed replay or a minute candle", async () => {
  const { todayLine } = await loadStudio("./stockTapeModel.ts");
  const points = ["09:30", "09:31", "09:32"].map((time, i) => ({
    time,
    open: null,
    low: 10,
    high: 11,
    close: 10 + i / 2,
    volume: 100 * i,
    amount: 1000 * i + i * i * 50,
  }));
  const line = todayLine(points, "09:32", "09:33");
  assert.equal(line.length, 3);
  assert.equal(line[0].mean, null);
  assert.equal(line.at(-1).traded, 300);
  near(line.at(-1).mean, 3250 / 300);
  assert.deepEqual(todayLine(points, "09:32", "09:31"), []);
  assert.deepEqual(todayLine(points, "09:31", "09:32"), []);
  assert.deepEqual(todayLine(points.slice(1), "09:32", "09:32"), []);
  assert.deepEqual(
    todayLine([points[0], { ...points[1], volume: -1 }], "09:31", "09:32"),
    [],
  );
  assert.deepEqual(
    rollupMinutes({ bars: points, step: 1, line_only: true }, "line"),
    [],
  );
});

test("筹码缺口跟随光标，区分未取得换手与日线核验问题，不泄露后日", () => {
  const days = history(215);
  const missing = "无来源换手率",
    mismatch = "本地未复权报价、量额或证券身份不足";
  for (const i of [0, 211, 212, 214]) days[i].reason = missing;
  days[213].reason = mismatch;
  assert.deepEqual(chipGaps(days, days[210].date), []);
  assert.deepEqual(chipGaps(days, days[211].date), [
    { reason: missing, dates: [days[211].date] },
  ]);
  assert.deepEqual(chipGaps(days, days[213].date), [
    { reason: mismatch, dates: [days[213].date] },
    { reason: missing, dates: [days[212].date, days[211].date] },
  ]);
  assert.equal(estimateChips(days, days[213].date).valid, 207);
  assert.deepEqual(chipGaps(days, "2026-12-31"), []);
  assert.deepEqual(chipGaps(undefined, days[213].date), []);
});

test("换手补缺取决于来源缺口标记和光标窗口，旧版回执仍可读", () => {
  const days = Array.from({ length: CHIP_WINDOW + 2 }, (_, i) => row(i));
  days[0] = { ...days[0], reason: "未返回当日股本", needs_turnover: true };
  days[1] = { ...days[1], reason: "换手计算所需的除权事件待核", needs_turnover: false };
  assert.equal(hasTurnoverGap(days), true);
  assert.equal(hasTurnoverGap(days, days[CHIP_WINDOW - 1].date), true);
  assert.equal(hasTurnoverGap(days, days[CHIP_WINDOW].date), false);
  assert.equal(hasTurnoverGap(days, "2024-01-01"), false);
  assert.equal(hasTurnoverGap([{ reason: "无来源换手率" }]), true);
  assert.equal(hasTurnoverGap(undefined), false);
});
