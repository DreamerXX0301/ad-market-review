// Render the desk stock roster using only local synthetic rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "monitor-roster-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return 'export { MonitorRoster } from "./DeskMonitorPool"';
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
const source = bundle.output
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const desk = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const day = "2026-12-11";
const stamp = Date.parse(day + "T09:40:28+08:00");
const pending = {
  name: "合成甲",
  instrument_id: "000001.SZ",
  state: "pending",
  origins: ["watchlist"],
  strategy_count: 0,
  reason: "本日尚无采样",
};
const sampled = {
  name: "合成乙",
  instrument_id: "000002.SZ",
  state: "no_level",
  origins: ["watchlist"],
  strategy_count: 2,
  last_observed_at_ms: stamp,
  latest_price: 10.3,
  change_pct: 0,
  level_count: 0,
};
const ready = {
  ...sampled,
  name: "合成丙",
  instrument_id: "000003.SZ",
  state: "ready",
  setup_stage: "breakout_pullback",
  setup_label: "突破回踩",
  level_count: 1,
  change_pct: 5,
  close: { date: day, price: 10.78, change_pct: 4.66 },
};

function roster(rows, settings = {}, overrides = {}) {
  const counts = { stocks: rows.length, eligible: rows.length, excluded: 0 };
  const stockData = {
    date: day,
    counts,
    status: { state: "waiting", worker_alive: true },
    ...settings,
  };
  const stockStateCounts = {};
  for (const r of rows)
    stockStateCounts[r.state] = (stockStateCounts[r.state] || 0) + 1;
  const model = {
    view: "stocks",
    chartAsOf: "2026-12-10",
    stockDay: day,
    stocksReady: true,
    stockData,
    stocks: rows,
    matchingStocks: rows,
    scopedStocks: rows,
    visibleStocks: rows,
    stockStateCounts,
    stockState: "default",
    pickedStockState: "all",
    pickedStockSetup: "all",
    query: "",
    poolOrigin: "all",
    filters: { board: "main", unknown: "range" },
    overview: {},
    events: {},
    boardLabels: { main: "主板" },
    statusLabels: {
      disabled: "未开启",
      waiting: "等待采样",
      blocked: "暂不可采样",
      ready: "监控就绪",
    },
    batchLabels: { succeeded: "已完成", failed: "未完成", skipped: "已跳过" },
    eventOriginLabels: { watchlist: "自选" },
    currentMonitorTopics: () => [],
    monitorTime: () => day + " 09:40:28",
    ...overrides,
  };
  return render(desk.MonitorRoster, { model });
}
const text = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
const table = (html) =>
  text(html.match(/<table\b[\s\S]*?<\/table>/)?.[0] || "");

test("pending coverage keeps a compact, actionable roster without placeholder quote columns", () => {
  const html = roster([pending], {
    status: { state: "disabled", reason: "采集开关关闭", worker_alive: false },
    last_batch: {
      trade_date: "2026-12-10",
      slot_key: "14:50",
      status: "succeeded",
    },
  });
  assert.match(
    text(html),
    /全池去重 1 只.*未开启.*当日暂无批次.*当日收盘待核验.*日 K 与历史指标 2026-12-10.*采集开关关闭/,
  );
  assert.doesNotMatch(html, /14:50|采集进程离线|全部形态|返回默认/);
  assert.match(text(html), /匹配 1 只.*均待采样/);
  assert.match(
    table(html),
    /股票.*行业 \/ 题材.*策略数.*采样依据.*合成甲.*自选.*0.*查看依据/,
  );
  assert.doesNotMatch(
    table(html),
    /采样价|采样涨幅|接收时间|正式收盘|收盘涨幅|关键位数|形态与量能|待采样|—/,
  );
  for (const label of ["监控板别", "名单来源", "采样状态", "筛选监控股票"]) {
    assert.equal(html.split('aria-label="' + label + '"').length, 2);
  }
  for (const label of [
    "指标与行业概念",
    "行业概念速览",
    "刷新记录",
    "我的自选",
    "重置",
  ])
    assert.ok(html.includes(label));
});

test("a failed newer batch does not date an earlier quote or stand in for a close", () => {
  const html = roster(
    [pending, sampled, ready],
    {
      close_date: day,
      last_batch: {
        trade_date: day,
        slot_key: "10:10",
        status: "failed",
        reason: "本档采集失败",
      },
    },
    { hasStockSetups: true },
  );
  assert.match(
    text(html),
    /最近档 10:10 采集失败.*正式收盘 2026-12-11.*本档采集失败/,
  );
  assert.match(
    text(html),
    /有报价及关键位 1.*有报价缺关键位 1.*待采样 1.*单股成交时间未知/,
  );
  assert.match(html, /aria-label="战术形态"/);
  assert.match(table(html), /采样价.*采样涨幅.*接收时间.*正式收盘.*收盘涨幅/);
  assert.match(
    table(html),
    /合成乙.*10.30.*0.00%.*09:40:28.*缺收盘价.*合成丙.*10.78.*4.66%.*突破回踩/,
  );
  assert.doesNotMatch(table(html), /10:10/);
  const alone = table(roster([sampled]));
  assert.match(alone, /采样价.*10.30/);
  assert.doesNotMatch(alone, /收盘涨幅|正式收盘/);
  const closeOnly = table(
    roster([{ ...pending, close: ready.close }], { close_date: day }),
  );
  assert.match(closeOnly, /正式收盘.*10.78/);
  assert.doesNotMatch(closeOnly, /采样价|接收时间|形态与量能/);
});

test("coverage precedes state and setup filters, and a stale read stays marked", () => {
  const html = roster(
    [pending, ready],
    { status: { state: "ready", worker_alive: false } },
    {
      showingLastStockRead: true,
      stockReadError: "读取超时",
      visibleStocks: [pending],
      pickedStockState: "pending",
      stockState: "pending",
      pausedStockSetup: { label: "临近突破" },
    },
  );
  assert.match(
    text(html),
    /重新读取.*本次未更新.*同日上次读取.*读取超时.*采集进程离线/,
  );
  assert.match(
    text(html),
    /暂停“临近突破”筛选.*清除形态筛选.*匹配 2 只.*有报价及关键位 1.*待采样 1.*当前显示 1 只/,
  );
  assert.doesNotMatch(table(html), /合成丙|采样价|正式收盘/);
  const waiting = roster(
    [],
    {},
    {
      stocksReady: false,
      stockData: null,
      stockNotice: { title: "等待当日监控数据", reason: "服务日期不一致" },
    },
  );
  assert.match(text(waiting), /等待当日监控数据.*服务日期不一致/);
  assert.doesNotMatch(waiting, /全池去重|匹配 0|<table|待采样 0|当日暂无批次/);
});
