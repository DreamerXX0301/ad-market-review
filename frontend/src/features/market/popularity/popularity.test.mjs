import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "stock-popularity-tests",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return 'export * from "./popularity";export * from "./PopularityDetails";export * from "./NoonTrend"';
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
    /(^import|\bfrom) "([^".][^"]*)"/gm,
    (_, prefix, id) => prefix + " " + JSON.stringify(import.meta.resolve(id)),
  );
const h = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const date = "2026-10-20",
  close = "2026-10-19";
const at = (clock) => Date.parse(date + "T" + clock + "+08:00");
const rank = (position) => ({
  rank: position,
  previous_rank: null,
  moves: null,
  heat: null,
  score:
    position && position <= 30
      ? Number((((31 - position) * 100) / 30).toFixed(1))
      : null,
  state: null,
  delta: null,
});
function item(code, name, [ths, em, cls], score, delta) {
  return {
    instrument_id: code + ".SZ",
    name,
    chart_available: true,
    change_pct: null,
    close: null,
    count: [ths, em, cls].filter((x) => x && x <= 30).length,
    ranks: { ths: rank(ths), em: rank(em), cls: rank(cls) },
    score,
    delta,
    new: false,
    out: false,
    noon_history: [],
    events: [],
  };
}
const a = item("000001", "合成甲", [1, 2, 3], 96.7, 1.1);
const b = item("000002", "合成乙", [4, 1, 2], 95.6, -3.3);
const c = item("000003", "合成丙", [2, null, null], 32.2, null);
c.chart_available = false;
c.new = true;
const removed = item("000004", "合成丁", [null, null, null], null, null);
removed.out = true;
removed.ranks.ths = { ...rank(null), state: "out", previous_rank: 7 };
const board = (total) => ({
  total,
  complete: total >= 30,
  previous_complete: true,
  received_ms: at("10:00:12"),
});
const data = {
  date,
  quote_date: close,
  slot: "10:00",
  previous: "09:00",
  boards: { ths: board(30), em: board(30), cls: board(30) },
  items: [b, c, a, removed],
  coverage: [{ date: close, limit_up: true, broken: false }],
};
assert.deepEqual(
  h.sources.map((k) => h.labels[k]),
  ["同花顺", "东方财富", "财联社"],
);
assert.equal(h.primary(data), "ths");
assert.equal(
  h.primary({ ...data, boards: { ...data.boards, ths: board(0) } }),
  "em",
);
assert.equal(h.full(data), true);
assert.equal(
  h.full({ ...data, boards: { ...data.boards, cls: board(29) } }),
  false,
);
assert.equal(h.rankLabel(data, "em", null), "未进前 30");
assert.equal(h.score(null), "—");
assert.equal(h.signed(0), "0.0");
assert.equal(h.signed(3.3), "+3.3");
assert.equal(h.signed(-6.6), "-6.6");
assert.equal(h.time(at("09:00:00")), "09:00:00");
assert.equal(h.nextRefresh(at("08:59:55")), 15000);
assert.equal(h.nextRefresh(at("11:05:00")), 3310000);
assert.equal(h.nextRefresh(at("15:05:00")), 3310000);
assert.equal(h.nextRefresh(at("23:59:59.500")), 10500);
assert.equal(h.nextRefresh(at("00:00:00")), 10000);
assert.equal(h.nextRefresh(at("00:00:10")), 60000);
assert.equal(h.nextRefresh(at("00:01:00")), 10000);
assert.equal(h.nextRefresh(at("00:01:10")), 50000);
assert.equal(h.nextRefresh(at("00:02:00")), 180000);
assert.equal(h.nextRefresh(at("01:00:10")), 50000);
assert.equal(h.nextRefresh(at("01:01:00")), 240000);
assert.equal(h.upcomingHour("manual-23"), "明天 00:00");
assert.equal(h.upcomingHour("23:00"), "明天 00:00");
assert.equal(h.upcomingHour("manual-00"), "01:00");
for (let hour = 0; hour < 24; hour++) {
  const slot = String(hour).padStart(2, "0") + ":00";
  assert.equal(
    h.linkedSlot(
      "#stock-popularity?date=" + date + "&slot=" + encodeURIComponent(slot),
      date,
    ),
    slot,
  );
  assert.equal(h.nextRefresh(at(slot + ":04")), 6000);
  assert.equal(h.nextRefresh(at(slot + ":04") + 4 * 60 * 1000), 56000);
  assert.equal(h.nextRefresh(at(slot + ":04") + 5 * 60 * 1000), 3306000);
}
assert.equal(
  h.linkedSlot("#stock-popularity?date=" + date + "&slot=15%3A00", date),
  "15:00",
);
for (const hash of [
  "#market?date=" + date + "&slot=15:00",
  "#stock-popularity?date=" + close + "&slot=09:00",
  "#stock-popularity?date=" + date + "&slot=24:00",
  "#stock-popularity?date=" + date + "&slot=8:00",
  "#stock-popularity?date=" + date + "&slot=00:01",
  "#stock-popularity?date=" + date + "&slot=manual-09",
])
  assert.equal(h.linkedSlot(hash, date), null);
const noonSlot = { id: "noon", label: "午评留档", mode: "noon" };
const morningSlot = { id: "09:00", label: "09:00", mode: "auto" };
const picker = (slots, slot, today = date) =>
  renderToStaticMarkup(
    createElement(h.SlotPicker, {
      data: { ...data, slots, slot, today },
      pick() {},
    }),
  );
assert.equal(picker([], null), "");
assert.match(picker([morningSlot], "09:00"), /最新 · 09:00/);
const onlyNoon = picker([noonSlot], "noon");
assert.equal((onlyNoon.match(/午评留档/g) || []).length, 1);
assert.doesNotMatch(onlyNoon, /最新|select/);
const many = picker([morningSlot, noonSlot], "noon");
assert.equal((many.match(/<option/g) || []).length, 2);
assert.equal((many.match(/最新 · 09:00/g) || []).length, 1);
assert.equal((many.match(/午评留档/g) || []).length, 1);
assert.doesNotMatch(
  picker([morningSlot, noonSlot], "09:00", "2026-10-21"),
  /最新/,
);
assert.match(picker([noonSlot], "08:00"), /08:00 · 暂无留档.*午评留档/);
const schedule = (extra = {}) =>
  renderToStaticMarkup(
    createElement(h.Settings, {
      data: {
        ...data,
        today: date,
        plan: { enabled: true },
        current_slot: "manual-23",
        hours: Array.from(
          { length: 24 },
          (_, i) => String(i).padStart(2, "0") + ":00",
        ),
        slots: [
          { id: "00:00", status: "succeeded" },
          { id: "03:00", status: "partial" },
          { id: "05:00", status: "failed" },
          { id: "manual-12", status: "succeeded" },
        ],
        ...extra,
      },
      controller: {},
      close() {},
    }),
  );
const hours = schedule();
assert.equal((hours.match(/<b>\d\d:00<\/b>/g) || []).length, 24);
assert.equal((hours.match(/class="saved"/g) || []).length, 2);
assert.match(hours, /下一档 明天 00:00/);
assert.match(hours, /零点档从 00:01 开始/);
assert.match(
  schedule({ current_slot: "00:00", slots: [] }),
  /00:00 档等待采集/,
);
assert.match(hours, /00:00 已留档/);
assert.match(hours, /03:00 部分留档/);
assert.match(hours, /disabled=""[^>]*05:00 未取到/);
assert.doesNotMatch(hours, /manual-12/);
assert.match(schedule({ current_slot: "00:00" }), /下一档 01:00/);
assert.doesNotMatch(schedule({ plan: { enabled: false } }), /下一档/);
assert.doesNotMatch(schedule({ date: close }), /下一档|采集当前热榜/);
const list = h.selection(data, "ths", "all", "", "ths", true);
assert.deepEqual(list, [a, c, b]);
assert.deepEqual(h.selection(data, "joint", "all", "", "delta", false), [
  a,
  b,
  c,
]);
assert.deepEqual(h.selection(data, "joint", "all", "", "delta", true), [
  b,
  a,
  c,
]);
assert.deepEqual(h.selection(data, "em", "all", "000002.sz", "em", true), [b]);
assert.deepEqual(h.selection(data, "em", "all", "合成丁", "em", true), []);
assert.deepEqual(h.selection(data, "em", "all", "", "em", true), [b, a]);
assert.deepEqual(h.selection(data, "ths", "out", "", "ths", true), [removed]);
for (const [filter, expected] of Object.entries({
  one: [c],
  three: [a, b],
  ten: [a, b],
  new: [c],
  out: [removed],
  up: [a],
  down: [b],
}))
  assert.deepEqual(
    h.selection(data, "joint", filter, "", "score", false),
    expected,
  );
const nav = h.navigation(data, "ths", list);
assert.equal(nav.source, "market");
assert.equal(nav.entry, "profile");
assert.equal(nav.label, "同花顺小时榜");
assert.equal(nav.asOf, close);
assert.equal(nav.maxChartDate, close);
assert.equal(nav.observationDate, undefined);
assert.deepEqual(
  nav.items.map((r) => r.id),
  [a.instrument_id, b.instrument_id],
);
assert.equal(
  h.navigation({ ...data, quote_date: null }, "ths", list),
  undefined,
);
assert.deepEqual(
  h.navigation(data, "em", [b]).items.map((r) => r.id),
  [b.instrument_id],
);
const row = {
  ...a,
  events: [
    {
      date: close,
      kind: "limitup",
      boards: 1,
      limit_time: "09:51",
      close: 12.3,
      change_pct: 10,
    },
  ],
};
const markup = renderToStaticMarkup(
  createElement(h.StockPanel, { data, row, open() {}, close() {} }),
);
assert.match(markup, /同花顺.*东方财富.*财联社/);
assert.match(markup, /近期异动.*首板.*涨停时间 09:51/);
assert.doesNotMatch(markup, /最后封板|首封/);
assert.match(markup, /缺少.*10-19炸板池/);
assert.match(markup, /三榜分 96\.7，满分 100/);
assert.match(markup, /09:00 → 10:00/);
assert.equal((markup.match(/class="pop-venue pop-/g) || []).length, 3);
assert.equal(h.formatHeat(null), "—");
assert.equal(h.formatHeat("0"), "0");
assert.equal(h.formatHeat("77348.0"), "77,348");
assert.equal(h.formatHeat("560.008100"), "560.0081");
assert.equal(
  h.formatHeat("10000000000000000005.123456"),
  "10,000,000,000,000,000,005.123456",
);

const sessions = ["10-13", "10-14", "10-15", "10-16", "10-19"].map(
  (day, i) => ({
    date: "2026-" + day,
    total: [30, 30, null, 12, 30][i],
  }),
);
const atNoon = (i, rank, previous_rank, heat = null) => ({
  date: sessions[i].date,
  rank,
  previous_rank,
  heat,
  new: false,
});
const history = [
  atNoon(4, 16, 4, "0"),
  atNoon(3, 4, null, "500000"),
  atNoon(1, 1, 8, null),
  atNoon(0, 8, 2, "750000"),
];
const series = { history, sessions };
const rankPlot = h.noonPlot(series, "rank");
assert.deepEqual(
  rankPlot.map((p) => p.value),
  [8, 1, null, 4, 16],
);
assert.deepEqual(
  rankPlot.map((p) => p.linked),
  [false, true, false, false, true],
);
assert.deepEqual(
  rankPlot.map((p) => p.x),
  [10, 30, 50, 70, 90],
);
assert.ok(rankPlot[1].y < rankPlot[3].y && rankPlot[3].y < rankPlot[4].y);
assert.equal(rankPlot[2].y, null);
assert.equal(rankPlot[2].missing, "缺档");
const heatPlot = h.noonPlot(series, "heat");
assert.deepEqual(
  heatPlot.map((p) => p.linked),
  [false, false, false, false, true],
);
assert.equal(heatPlot[1].missing, "热度未提供");
assert.equal(heatPlot[4].value, 0);
assert.ok(heatPlot[4].y > heatPlot[3].y);
const absent = h.noonPlot({ history: [], sessions }, "rank");
assert.equal(absent[1].missing, "未进前 30");
assert.equal(absent[3].missing, "仅核实前 12 名");
const broken = h.noonPlot(
  { history: [atNoon(1, 9, null), atNoon(0, 3, 1)] },
  "rank",
);
assert.equal(broken[1].linked, false);
assert.equal(
  h.noonPlot({ history: [history[3]], sessions }, "rank", true)[0].y,
  h.noonPlot(series, "rank", true)[0].y,
);
const spark = renderToStaticMarkup(createElement(h.NoonSpark, series));
assert.equal((spark.match(/<i /g) || []).length, 5);
assert.match(spark, /10\/13 第 8 名.*10\/15 缺档.*10\/19 第 16 名/);
const plot = renderToStaticMarkup(createElement(h.NoonTrend, series));
assert.equal((plot.match(/class="pop-day"/g) || []).length, 5);
assert.equal((plot.match(/class="pop-sample-point"/g) || []).length, 4);
assert.match(plot, /午间走势指标.*排名.*热度/);
assert.match(plot, /4 → 16 名.*↓12.*热度 <b>0/);
assert.doesNotMatch(plot, /NaN|Infinity/);
const stroke = plot.match(/<path d="([^"]*)" stroke=/)[1];
assert.equal((stroke.match(/M/g) || []).length, 2);
assert.equal((stroke.match(/L/g) || []).length, 2);
const panel = (stock, extras = {}) =>
  renderToStaticMarkup(
    createElement(h.StockPanel, {
      row: stock,
      data: { ...data, ...extras },
      open() {},
      close() {},
    }),
  );
const partial = panel(
  { ...c, score: null },
  {
    slot: "manual-16",
    previous: null,
    slots: [{ id: "manual-16", label: "16:20 手动" }],
    boards: { ...data.boards, cls: { ...board(0), received_ms: null } },
  },
);
assert.match(partial, /16:20 手动.*未进前 30.*缺档/);
assert.doesNotMatch(partial, /pop-gauge|无可比档/);
assert.match(
  panel(b, { noon_sessions: sessions.map((s) => ({ ...s, total: 30 })) }),
  /均未进入午间榜前 30/,
);
const changing = panel({
  ...a,
  ranks: {
    ...a.ranks,
    em: { ...a.ranks.em, previous_rank: 4, moves: 2, delta: 6.7, state: "up" },
  },
});
assert.match(changing, /↑2.*涨分 \+6\.7/);
console.log("个股热榜的排名、涨分、午间走势、缺档、面板和标准个股导航已通过");
