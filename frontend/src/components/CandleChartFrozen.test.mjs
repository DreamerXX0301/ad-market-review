/** Render the actual CandleChart with an isolated hook/transport environment. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import React from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
async function helperUrl(name) {
  let text = await fs.readFile(new URL(name, import.meta.url), "utf8");
  if (name === "./chartBoll.ts")
    text = text.replace('"./chartProvisionalIndicators"', JSON.stringify(await helperUrl("./chartProvisionalIndicators.ts")));
  const compiled = ts.transpileModule(text, {
    fileName: name,
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  return encode(
    compiled.replace(
      'from "react/jsx-runtime"',
      "from " + JSON.stringify(import.meta.resolve("react/jsx-runtime")),
    ),
  );
}
const helper = async (name) => import(await helperUrl(name));
const preferences = await helper("./chartPreferences.ts");
const { LIMIT_DOWN_REFERENCE_LABEL } = await helper("./CandleLimitEvents.tsx");
const { chartAutomaticTrendlines } = await helper(
  "./chartAutomaticTrendlines.ts",
);
const maZoneHelpers = await helper("./chartMaZonePresentation.ts");
const { chartPriceVolume, priceVolumeLineLabels } = await helper(
  "./chartPriceVolumePresentation.ts",
);
const { chartBoll, bollCandleValues } = await helper("./chartBoll.ts");
const { chartProvisionalIndicators, displayIndicatorBars } = await helper("./chartProvisionalIndicators.ts");
const { chartIndicatorCrosses } = await helper("./chartIndicatorCrosses.ts");
const oscillatorHelpers = await helper("./chartDivergence.ts");
const { annotationColors, lineLabel, savedLineSettings, levelOriginLabel } =
  await helper("./chartAnnotations.ts");
const lineLabels = await helper("./chartLineLabelLayout.ts");
const { chartHoverSummaryHeight, chartPaneLayout, chartTextSizes } =
  await helper("./chartPaneLayout.ts");
const { candleChartEndpoint } = await helper("./chartEndpoint.ts");
const { candleExtremeChange } = await helper("./candleExtremeChange.ts");
const { chartSessionDistance } = await helper("./chartSessionDistance.ts");
const { chartPriceBasis } = await helper("./chartPriceBasis.ts");
const waveHelpers = await helper("./wavePresentation.ts");
const source = await fs.readFile(
  new URL("./Charts.tsx", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "Charts.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const candle = ast.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "CandleChart",
);
const compiled = ts
  .transpileModule(candle.getText(ast).replace("export function", "function"), {
    fileName: "candle.tsx",
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  .outputText.replace(/^import .+;\n/gm, "")
  .replace(/export \{\};?\n?/g, "");
const paths = [],
  annotations = [];
const overlayReads = { boll: 0, patterns: 0, turns: 0 };
let period = "D",
  option,
  allowLive = false,
  annotationViews = [];
let plotSize = { width: 0, wideViewport: false };
const settings = preferences.normalizeChartPreferences({
  version: 4,
  stockMas: [],
  indexMas: [],
  stockPanels: [],
  indexPanels: [],
  stockShowBoll: true,
});
const scopeValues = {
  React,
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: React.Fragment,
  ...React,
  useState: (initial) => {
    const value = typeof initial === "function" ? initial() : initial;
    if (value && typeof value === "object" && "wideViewport" in value)
      return [plotSize, () => {}];
    return [value === "D" ? period : value, () => {}];
  },
  useMemo: (fn) => fn(),
  useEffect: () => {},
  useRef: (current) => ({ current }),
  ...preferences,
  LIMIT_DOWN_REFERENCE_LABEL,
  ...(await helper("./noonChartPreview.ts")),
  chartAutomaticTrendlines,
  ...maZoneHelpers,
  chartIndicatorCrosses,
  chartProvisionalIndicators,
  displayIndicatorBars,
  ...oscillatorHelpers,
  chartPriceVolume,
  priceVolumeLineLabels,
  chartBoll: (data) => {
    overlayReads.boll++;
    return chartBoll(data);
  },
  bollCandleValues,
  annotationColors,
  lineLabel,
  savedLineSettings,
  levelOriginLabel,
  ...lineLabels,
  EMPTY_LINE_IDS: new Set(),
  chartHoverSummaryHeight,
  chartPaneLayout,
  chartTextSizes,
  candleChartEndpoint,
  candleExtremeChange,
  useChartPreferences: () => ({
    preferences: settings,
    persistent: true,
    update: () => {
      throw Error("render cannot update preferences");
    },
    reset: () => {},
  }),
  useStockFirstPaint(path, enabled) {
    assert.equal(enabled, false, "no additional first-paint requests in frozen and embedded charts");
    return { read: scopeValues.useApi(path) };
  },
  useStockTape(enabled) {
    assert.equal(enabled, false, "frozen and embedded charts never load minute evidence");
    return {};
  },
  useApi: (path) => {
    paths.push(path);
    if (allowLive) return { data: chartData, loading: false, error: "" };
    assert.equal(path, null, "frozen chart must disable chart GET");
    return {
      data: { bars: [{ date: "2099-01-01", close: 999 }] },
      loading: true,
      error: "LIVE_ERROR",
    };
  },
  useChartAnnotations: (_id, _data, enabled) => {
    annotations.push(enabled);
    return {
      enabled,
      visible: enabled ? annotationViews : [],
      views: enabled ? annotationViews : [],
      selectedCandidates: [],
      preview: null,
      show: true,
      result: { loading: false },
      drawing: false,
    };
  },
  chartPalette: () => ({
    movingAverages: ["#1", "#2", "#3", "#4", "#5", "#6"],
    text: "#fff",
    axisText: "#9aacc3",
    line: "#333",
    tooltip: "#111",
    tooltipText: "#dce6f5",
    provisional: "#efba55",
    up: "#f00",
    down: "#0f0",
    bollUpper: "#f66",
    bollMiddle: "#6ff",
    bollLower: "#6f6",
  }),
  maColors: ["#1", "#2", "#3", "#4", "#5", "#6"],
  defaultChartWindow: () => ({ start: 0, end: 100 }),
  useSinglePageEntry: () => ({ height: 620, activeSection: 1 }),
  singlePageDefaultWindow: (_period, bars) => ({
    start: 0,
    end: 100,
    firstDate: bars[0]?.date || null,
    sessions: 120,
    label: "测试冻结显示范围",
  }),
  projectEventBaseline: () => ({ price: null, reason: "" }),
  historicalChartEvents: () => [],
  projectHistoricalChartEvent: () => null,
  ...waveHelpers,
  wavePatterns: (...args) => {
    overlayReads.patterns++;
    return waveHelpers.wavePatterns(...args);
  },
  waveTurningPoints: (...args) => {
    overlayReads.turns++;
    return waveHelpers.waveTurningPoints(...args);
  },
  candleChange: () => ({ value: null, reason: "", label: "日涨跌幅" }),
  chartSinceReturn: () => ({ value: null, reason: "" }),
  chartSessionDistance,
  chartPriceBasis,
  chartIndicatorAvailability: () => ({ missing: [], reason: "", label: "" }),
  chartDataNotes: () => [],
  ChartToggle: ({ label, checked }) =>
    jsx("button", { "aria-pressed": checked, children: label }),
  confirmedBarLimits: () => [],
  num: (value) => (value == null ? "—" : String(value)),
  percent: (value) => (value == null ? "—" : String(value) + "%"),
  amount: (value) => String(value ?? "—"),
  textValue: (value) => String(value ?? "—"),
  EChart: ({ option: next }) => {
    option = next;
    return jsx("div", { "data-test-chart": true });
  },
  Empty: ({ title, description }) =>
    jsxs("div", { children: [title, description] }),
  ErrorBox: ({ message }) => jsx("div", { children: message }),
};
const scope = new Proxy(scopeValues, {
  has: () => true,
  get: (target, key) => {
    if (key === Symbol.unscopables) return undefined;
    if (key in target) return target[key];
    if (key in globalThis) return globalThis[key];
    if (typeof key === "string" && /^[A-Z]/.test(key)) return () => null;
    if (["post", "patch", "api"].includes(key))
      return () => {
        throw Error("render must not mutate or fetch");
      };
    return () => undefined;
  },
});
const Chart = new Function(
  "scope",
  `with(scope){return (${compiled.replace(/;\s*$/, "")});}`,
)(scope);
const chartData = {
  instrument: { instrument_id: "000001.SZ", kind: "stock" },
  period: "D",
  as_of: "2026-10-22",
  price_basis: "none",
  indicator_continuity: "market_sessions",
  bars: [
    {
      date: "2026-10-22",
      open: 10,
      high: 11,
      low: 9,
      close: 10,
      indicator_warmup_bars: 1,
    },
  ],
};
const html = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    frozenChartsByPeriod: { D: chartData },
    showDataNotes: false,
  }),
);
assert.ok(html.includes("报告冻结图"));
assert.match(html, /最高 .*待核验/);
assert.match(html, /最低 .*待核验/);
const frozenTooltip = option.tooltip.formatter([
  { axisValue: "2026-10-22", seriesName: "K线", dataIndex: 0 },
]);
assert.match(frozenTooltip, /当日最高涨幅.*待核验/);
assert.match(frozenTooltip, /当日最低涨幅.*待核验/);
assert.ok(html.includes("距行情截止日 2026-10-22 · 交易日距离待核验"));
assert.ok(!html.includes("LIVE_ERROR") && !html.includes("2099-01-01"));
assert.deepEqual(paths, [null]);
assert.deepEqual(annotations, [false]);
assert.equal(
  option.series.filter((row) => row.name.startsWith("BOLL ")).length,
  4,
);
assert.ok(
  option.series
    .filter((row) => row.name.startsWith("BOLL "))
    .every((row) => row.yAxisIndex === 1),
);
assert.deepEqual(option.series.find((row) => row.name === "BOLL K线").data, [
  [10, 10, 9, 11],
]);
assert.deepEqual(option.series.find((row) => row.name === "K线").data, [
  [10, 10, 9, 11],
]);
assert.ok(option.grid[1].height >= 140);
const trendChart = {
  ...chartData,
  snapshot_id: "test-chart-snapshot",
  bars: [
    ...["2026-10-20", "2026-10-21"].map((date) => ({
      ...chartData.bars[0],
      date,
    })),
    ...chartData.bars,
  ],
  automatic_trendlines: {
    algorithm: "confirmed-pivot-trendlines-v1",
    instrument_id: "000001.SZ",
    period: "D",
    as_of: "2026-10-22",
    snapshot_id: "test-chart-snapshot",
    price_basis: "none",
    items: [
      {
        line_type: "support",
        start_date: "2026-10-20",
        start_price: 8,
        end_date: "2026-10-22",
        end_price: 9,
        confirmed_on: "2026-10-21",
      },
      {
        line_type: "resistance",
        start_date: "2026-10-21",
        start_price: 12,
        end_date: "2026-10-22",
        end_price: 11,
        confirmed_on: "2026-10-22",
      },
    ],
  },
};
const trendHtml = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    frozenChartsByPeriod: { D: trendChart },
    showDataNotes: false,
  }),
);
assert.match(trendHtml, /aria-pressed="true">自动趋势线/);
assert.match(trendHtml, /上升支撑线/);
assert.match(trendHtml, /下降压力线/);
assert.match(trendHtml, /上升支撑线<strong>9<\/strong>/);
assert.match(trendHtml, /下降压力线<strong>11<\/strong>/);
const automatic = option.series.filter((row) =>
  ["上升支撑线", "下降压力线"].includes(row.name),
);
assert.deepEqual(
  automatic.map((row) => row.data),
  [
    [8, 8.5, 9],
    [null, 12, 11],
  ],
);
assert.deepEqual(
  automatic.map((row) => row.lineStyle.type),
  ["solid", "dashed"],
);
assert.notEqual(automatic[0].lineStyle.color, automatic[1].lineStyle.color);
const bothRising = structuredClone(trendChart);
bothRising.automatic_trendlines.items[1].end_price = 13;
const risingLines = chartAutomaticTrendlines(
  bothRising,
  "000001.SZ",
  "D",
).lines;
assert.deepEqual(
  risingLines.map((line) => line.label),
  ["上升支撑线", "上升压力线"],
);
assert.equal(risingLines[0].color, risingLines[1].color);
assert.notEqual(risingLines[0].stroke, risingLines[1].stroke);
assert.ok(
  automatic.every(
    (row) => row.xAxisIndex === 0 && row.yAxisIndex === 0 && row.silent,
  ),
);
assert.ok(!option.series.some((row) => row.name === "支撑压力与事件参照"));
const crossingChart = structuredClone(trendChart);
crossingChart.bars.forEach((bar, i) => {
  bar.kdj_k = [50, 55, 45][i];
  bar.kdj_d = 50;
  bar.macd_dif = [0, -1, 1][i];
  bar.macd_dea = 0;
});
const crossingInput = crossingChart.bars;
const crosses = (bars, period = "D", gaps = []) =>
  chartIndicatorCrosses(bars, new Set(gaps), period, "kdj");
assert.deepEqual(crosses(crossingInput).map((p) => p.rising), [true, false]);
assert.deepEqual(crosses(crossingInput, "D", [crossingInput[1].date]).map((p) => p.rising), [false]);
assert.deepEqual(crosses(crossingInput.map((bar, i) => ({ ...bar, kdj_k: i === 1 ? null : bar.kdj_k }))), []);
assert.deepEqual(crosses(crossingInput.map((bar, i) => ({ ...bar, intraday_provisional: i === 1 }))), []);
assert.deepEqual(crosses(crossingInput.map((bar, i) => ({ ...bar, complete: i < 2 })), "W").map((p) => p.rising), [true]);
assert.deepEqual(crosses(crossingInput.map((bar, i) => ({ ...bar, complete: true, monthly_quote_coverage_complete: i !== 1 })), "M"), []);
settings.stockPanels = ["kdj", "macd"];
renderToStaticMarkup(jsx(Chart, { instrumentId: "000001.SZ", frozenChartsByPeriod: { D: crossingChart } }));
const crossingSeries = option.series.filter((row) => row.id?.startsWith("indicator-cross:"));
assert.deepEqual(crossingSeries.map((row) => row.id), ["indicator-cross:kdj", "indicator-cross:macd"]);
assert.ok(crossingSeries.every((row) => row.symbol === "triangle" && row.symbolSize === 9 && !row.label.show));
assert.deepEqual(crossingSeries.map((row) => row.data.map((point) => point.symbolRotate)), [[0, 180], [180, 0]]);
paths.pop();
annotations.pop();
settings.stockPanels = [];
const layered = structuredClone(trendChart);
const overlay = layered.automatic_trendlines;
overlay.near_items = [
  {
    line_type: "support",
    start_date: "2026-10-21",
    start_price: 8.6,
    end_date: "2026-10-22",
    end_price: 9.2,
    confirmed_on: "2026-10-22",
  },
];
overlay.zones = [
  {
    line_type: "support",
    lower_price: 8.6,
    upper_price: 9.1,
    start_date: "2026-10-20",
    end_date: "2026-10-22",
    touches: 2,
  },
];
overlay.events = [
  {
    line_type: "resistance",
    scope: "main",
    state: "wick_cross",
    date: "2026-10-22",
    price: 11,
    line: overlay.items[1],
  },
];
assert.equal(chartAutomaticTrendlines(layered, "000001.SZ", "D").events.length, 1);
const layeredHtml = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    frozenChartsByPeriod: { D: layered },
    showDataNotes: false,
  }),
);
assert.match(layeredHtml, /近端上升支撑线/);
assert.match(layeredHtml, /水平支撑区/);
assert.match(layeredHtml, /盘中越过压力，收盘回落/);
assert.match(layeredHtml, /<div class="chart-view-bar">.*当前价位.*<details class="chart-trend-history"><summary[^>]*>穿线记录.*聚焦近期/);
assert.doesNotMatch(layeredHtml, /<details[^>]*class="chart-trend-history"[^>]*open/);
const zoneAreas = option.series.find((row) => row.name === "水平观察区")
  .markArea.data;
assert.equal(zoneAreas.length, 1);
assert.match(
  layeredHtml,
  new RegExp(
    `chart-auto-trend-zone-swatch" style="border-color:${zoneAreas[0][0].itemStyle.borderColor}`,
  ),
);
const neutralZoneChart = structuredClone(layered);
const neutralClose = neutralZoneChart.bars.at(-1).close;
neutralZoneChart.automatic_trendlines.zones[0].upper_price = neutralClose + 0.1;
const neutralZone = chartAutomaticTrendlines(neutralZoneChart, "000001.SZ", "D")
  .zones[0];
assert.equal(neutralZone.label, "水平观察区");
assert.notEqual(neutralZone.color, zoneAreas[0][0].itemStyle.borderColor);
const historyMarker = option.series.find(
  (row) => row.name === "盘中越过压力，收盘回落",
);
assert.deepEqual(historyMarker.markPoint.data[0].coord, ["2026-10-22", 11]);
assert.equal(historyMarker.id, "trend-event:0");
assert.deepEqual(historyMarker.data, []);
assert.match(layeredHtml, /<\/details><button aria-pressed="false">全部旧线/);
settings.stockShowAllTrendHistory = true;
const allHistoryHtml = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    frozenChartsByPeriod: { D: layered },
    showDataNotes: false,
  }),
);
assert.match(allHistoryHtml, /<\/details><button aria-pressed="true">全部旧线/);
assert.deepEqual(
  option.series.find((row) => row.name === "盘中越过压力，收盘回落").data,
  [null, 12, 11],
);
settings.stockShowAllTrendHistory = false;
paths.pop();
annotations.pop();
paths.pop();
annotations.pop();
for (const cycle of ["W", "M"]) {
  const values = chartAutomaticTrendlines(
    {
      ...trendChart,
      period: cycle,
      automatic_trendlines: {
        ...trendChart.automatic_trendlines,
        period: cycle,
      },
    },
    "000001.SZ",
    cycle,
  );
  assert.equal(values.lines.length, 2);
}
assert.equal(
  chartAutomaticTrendlines(trendChart, "600000.SH", "D").available,
  false,
);
assert.equal(
  chartAutomaticTrendlines(trendChart, "000001.SZ", "W").available,
  false,
);
assert.equal(
  chartAutomaticTrendlines(trendChart, "000001.SZ", "D", "2026-10-21")
    .available,
  false,
);
for (const [key, value] of [
  ["snapshot_id", "stale"],
  ["price_basis", "forward_event_affine"],
]) {
  const mismatch = {
    ...trendChart,
    automatic_trendlines: { ...trendChart.automatic_trendlines, [key]: value },
  };
  assert.equal(
    chartAutomaticTrendlines(mismatch, "000001.SZ", "D").available,
    false,
  );
}
const invalid = structuredClone(trendChart);
invalid.automatic_trendlines.items[0].confirmed_on = "2026-10-23";
invalid.automatic_trendlines.items[1].end_date = "2026-10-23";
assert.equal(
  chartAutomaticTrendlines(invalid, "000001.SZ", "D").lines.length,
  0,
);
paths.pop();
annotations.pop();
period = "M";
const missing = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    frozenChartsByPeriod: { D: chartData },
    showDataNotes: false,
  }),
);
assert.ok(missing.includes("报告中没有留存该周期K线"));
assert.ok(missing.includes("不回退到当前行情"));
assert.deepEqual(paths, [null, null]);
allowLive = true;
period = "D";
const liveMarkup = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    showDataNotes: false,
  }),
);
assert.doesNotMatch(liveMarkup, /图表价格：未复权/);
assert.match(liveMarkup, /未复权 · 1 根日K/);
assert.doesNotMatch(liveMarkup, /价托 \/ 价压/, "old chart responses stay compatible");
chartData.snapshot_id = "ma-zone-test";
chartData.ma_zones = {
  algorithm: "ma-cross-zones-v1",
  instrument_id: chartData.instrument.instrument_id,
  snapshot_id: chartData.snapshot_id,
  as_of: chartData.as_of,
  price_basis: "none",
  period: "D",
  state: "unknown",
  reason: "连续完整K线不足",
  zones: [], spiders: [], pending: [],
};
const withZones = renderToStaticMarkup(
  jsx(Chart, { instrumentId: "000001.SZ", instrumentKind: "stock", showDataNotes: false }),
);
assert.match(withZones, /aria-pressed="false">价托 \/ 价压/);
assert.ok(!option.series.some((series) => series.name === "均线形态"));
const frozenWithZones = renderToStaticMarkup(
  jsx(Chart, { instrumentId: "000001.SZ", frozenChartsByPeriod: { D: chartData } }),
);
assert.doesNotMatch(frozenWithZones, /价托 \/ 价压/);
delete chartData.ma_zones;
delete chartData.snapshot_id;
for (const stale of [
  { instrument: { instrument_id: "900011.SH" } },
  { period: "W" },
  { as_of: undefined },
  { as_of: "2026-10-21" },
  { requested_price_basis: "forward" },
  { requested_indicator_continuity: "market_sessions" },
]) {
  const original = { ...chartData };
  Object.assign(chartData, stale);
  const rejected = renderToStaticMarkup(
    jsx(Chart, {
      instrumentId: "000001.SZ",
      instrumentKind: "stock",
      asOf: "2026-10-22",
      initialPriceBasis: "none",
      showDataNotes: false,
    }),
  );
  assert.match(rejected, /不匹配，已隔离该响应/);
  assert.doesNotMatch(rejected, /data-test-chart|1 根日K/);
  for (const key of Object.keys(stale)) delete chartData[key];
  Object.assign(chartData, original);
}
const priorPreferences = JSON.stringify(settings);
renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    initialPriceBasis: "forward",
    showDataNotes: false,
  }),
);
assert.equal(new URL(paths.at(-1), "http://test.local").searchParams.get("price_basis"), "forward");
assert.equal(JSON.stringify(settings), priorPreferences, "core display override must not change the global preference");
renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SH",
    instrumentKind: "index",
    initialPriceBasis: "forward",
    showDataNotes: false,
  }),
);
assert.equal(new URL(paths.at(-1), "http://test.local").searchParams.get("price_basis"), "none", "index points never inherit stock adjustment");
chartData.price_basis = "forward_event_affine";
const forwardMarkup = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    showDataNotes: false,
  }),
);
assert.match(forwardMarkup, /图表价格：本地前复权/);
chartData.price_basis = "none";
Object.assign(chartData.bars[0], {
  chart_high_change_pct: 10,
  chart_low_change_pct: -10,
  chart_extreme_change_period: "D",
  chart_extreme_change_reference_date: "2026-10-21",
  chart_high_change_pct_reason: "同图价格口径与上一市场交易日前收",
  chart_low_change_pct_reason: "同图价格口径与上一市场交易日前收",
});
const extremeMarkup = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    showDataNotes: false,
  }),
);
assert.match(extremeMarkup, /高 <b>11<\/b>/);
assert.match(extremeMarkup, /最高 10%/);
assert.match(extremeMarkup, /低 <b>9<\/b>/);
assert.match(extremeMarkup, /最低 -10%/);
const liveTooltip = option.tooltip.formatter([
  { axisValue: "2026-10-22", seriesName: "K线", dataIndex: 0 },
]);
assert.match(liveTooltip, /高 11 .*当日最高涨幅 10%/);
assert.match(liveTooltip, /低 9 .*当日最低涨幅 -10%/);
assert.ok(paths.at(-1).startsWith("/instruments/000001.SZ/chart?"));
assert.equal(
  annotations.at(-1),
  true,
  "normal stock charts retain annotations",
);
const savedLine = {
  annotation_id: "saved-line",
  instrument_id: "000001.SZ",
  price: 12.5,
  color: "green",
  label: "支撑",
  line_type: "support",
  price_basis: "forward_event_affine",
  anchor_date: "2026-10-21",
};
annotationViews = [
  {
    line: savedLine,
    price: 9.84,
    anchor: "2026-10-22",
    converted: true,
    reason: "verified projection",
  },
];
renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    showDataNotes: false,
  }),
);
const plotted = option.series.find((row) => row.name === "支撑压力与事件参照")
  .markLine.data[0];
assert.equal(plotted.yAxis, 9.84);
assert.equal(
  plotted.label.show,
  false,
  "full descriptions belong in the independent label rail",
);
assert.match(plotted.name, /9\.84/);
assert.ok(
  option.grid[0].right >= 100,
  "right rail never covers the last candles",
);
assert.ok(option.grid.every((grid) => grid.right === option.grid[0].right));
assert.equal(
  savedLine.price,
  12.5,
  "plotting a projected price cannot rewrite the saved original",
);
assert.equal(savedLine.anchor_date, "2026-10-21");
annotationViews = [];
// A saved set may arrive in any order. Layout and the actual switches always
// follow volume → BOLL → KDJ → MACD, including when any pane is disabled.
const paneSeries = {
  volume: "成交量",
  boll: "BOLL K线",
  kdj: "K",
  macd: "MACD",
};
for (let mask = 0; mask < 16; mask++) {
  const enabled = ["volume", "boll", "kdj", "macd"].filter(
    (_key, index) => mask & (1 << index),
  );
  settings.stockPanels = enabled.filter((key) => key !== "boll").reverse();
  settings.stockShowBoll = enabled.includes("boll");
  const rendered = renderToStaticMarkup(
    jsx(Chart, {
      instrumentId: "000001.SZ",
      instrumentKind: "stock",
      frozenChartsByPeriod: { D: chartData },
      showDataNotes: false,
    }),
  );
  enabled.forEach((key, index) => {
    const series = option.series.find((row) => row.name === paneSeries[key]);
    assert.equal(series.xAxisIndex, index + 1, `${enabled}: ${key} x axis`);
    assert.equal(series.yAxisIndex, index + 1, `${enabled}: ${key} y axis`);
    if (key === "boll") assert.ok(option.grid[index + 1].height >= 140);
  });
  assert.ok(
    rendered.indexOf(">成交量</button>") < rendered.indexOf(">BOLL</button>"),
  );
  assert.ok(
    rendered.indexOf(">BOLL</button>") < rendered.indexOf(">KDJ</button>"),
  );
  assert.ok(
    rendered.indexOf(">KDJ</button>") < rendered.indexOf(">MACD</button>"),
  );
  assert.deepEqual(
    option.dataZoom[0].xAxisIndex,
    option.grid.map((_grid, index) => index),
  );
  assert.deepEqual(option.axisPointer.link, [{ xAxisIndex: "all" }]);
}
// The real chart skips disabled overlays and unused wave modes. Enabling one
// immediately uses the current frozen payload, without a GET or a cached quote.
const waveDates = Array.from(
  { length: 6 },
  (_, index) => `2026-10-${17 + index}`,
);
chartData.bars = waveDates.map((date, index) => ({
  ...chartData.bars[0],
  date,
  close: 10 + index / 10,
}));
const wavePoints = waveDates.map((date, index) => ({
  date,
  confirmed_at: "2026-10-22",
  price: 10 + index / 10,
  kind: index % 2 ? "high" : "low",
  label: index ? `${index}?` : "0",
  phase: "impulse",
  segment_id: "verified-segment",
}));
chartData.waves = {
  points: wavePoints,
  patterns: [
    {
      pattern_id: "verified-pattern",
      direction: "up",
      start_date: waveDates[0],
      end_date: waveDates.at(-1),
      confirmed_at: "2026-10-22",
      has_correction: false,
      points: wavePoints,
    },
  ],
};
function overlayRender({ boll = false, waves = false, mode = "turning" } = {}) {
  settings.stockShowBoll = boll;
  settings.stockShowWaves = waves;
  settings.stockWaveMode = mode;
  Object.keys(overlayReads).forEach((key) => {
    overlayReads[key] = 0;
  });
  const count = paths.length;
  renderToStaticMarkup(
    jsx(Chart, {
      instrumentId: "000001.SZ",
      instrumentKind: "stock",
      frozenChartsByPeriod: { D: chartData },
      showDataNotes: false,
    }),
  );
  assert.deepEqual(paths.slice(count), [null]);
  return { ...overlayReads };
}
assert.deepEqual(overlayRender(), { boll: 0, patterns: 0, turns: 0 });
assert.deepEqual(overlayRender({ boll: true, waves: true }), {
  boll: 1,
  patterns: 0,
  turns: 1,
});
assert.ok(option.series.some((series) => series.name === "高低点转折候选"));
assert.deepEqual(overlayRender({ waves: true, mode: "latest" }), {
  boll: 0,
  patterns: 1,
  turns: 0,
});
assert.ok(option.series.some((series) => series.name.includes("上涨五浪候选")));
assert.ok(!option.series.some((series) => series.name === "高低点转折候选"));
assert.deepEqual(overlayRender(), { boll: 0, patterns: 0, turns: 0 });
assert.ok(!option.series.some((series) => series.id?.startsWith("wave-")));
console.log(
  "actual frozen CandleChart disables live GET/annotations, preserves missing periods, and calculates only enabled BOLL/wave overlays",
);

const noonPreview = {
  snapshot_id: "noon-snapshot",
  trade_date: "2026-10-23",
  previous_trade_date: "2026-10-22",
  collected_end_at: "2026-10-23T03:31:02Z",
  quote: {
    instrument_id: "000001.SZ",
    open: 10.05,
    high: 11.2,
    low: 10,
    latest_price: 10.4,
    prev_close: chartData.bars.at(-1).close,
    change_pct: 4,
  },
};
settings.stockShowBoll = true;
const noonHtml = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    asOf: "2026-10-22",
    noonPreview,
  }),
);
assert.match(noonHtml, /午间未收盘/);
assert.match(noonHtml, /11:31:02/);
assert.deepEqual(
  option.series.find((row) => row.name === "K线").data.at(-1),
  [10.05, 10.4, 10, 11.2],
);
assert.equal(
  option.series.find((row) => row.name === "BOLL K线").data.length,
  chartData.bars.length,
);
assert.match(
  option.tooltip.formatter([{ axisValue: "2026-10-23" }]),
  /午间价 <strong>10.4<\/strong>/,
);
const noonTooltip = option.tooltip.formatter([{ axisValue: "2026-10-23" }]);
assert.match(noonTooltip, /午间涨跌幅 <strong style="color:#f00">4%/);
const intradayHtml = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    instrumentKind: "stock",
    asOf: "2026-10-22",
    noonPreview: {
      ...noonPreview,
      slot_label: "早盘跟踪",
      snapshot_id: "intraday_original",
    },
  }),
);
assert.match(intradayHtml, /盘中未收盘/);
assert.match(intradayHtml, /盘中涨跌幅/);
assert.match(intradayHtml, /临时柱不计指标/);
assert.doesNotMatch(intradayHtml, /午间涨跌幅|BOLL预热依据待核验/);
assert.match(intradayHtml, /1 根盘中临时柱/);
assert.doesNotMatch(intradayHtml, /1 根午间临时柱/);
assert.match(
  option.tooltip.formatter([{ axisValue: "2026-10-23" }]),
  /盘中价 <strong>10.4<\/strong>/,
);
assert.equal(
  option.series.find((row) => row.name === "BOLL K线").data.length,
  chartData.bars.length,
);
const { provisionalNoonBar } = await helper("./noonChartPreview.ts");
assert.equal(provisionalNoonBar(noonPreview, chartData, "W"), null);
assert.equal(
  provisionalNoonBar(
    { ...noonPreview, previous_trade_date: "2026-10-21" },
    chartData,
    "D",
  ),
  null,
);
assert.equal(
  provisionalNoonBar(
    { ...noonPreview, quote: { ...noonPreview.quote, prev_close: 9.95 } },
    chartData,
    "D",
  ),
  null,
);
assert.equal(
  provisionalNoonBar(
    noonPreview,
    { ...chartData, price_basis: "forward_event_affine" },
    "D",
  ),
  null,
);

assert.equal(
  provisionalNoonBar({ ...noonPreview, quote: { ...noonPreview.quote, prev_close: null } },chartData,"D"),
  null,
  "an unadjusted stock preview still needs a verified previous close",
);
const anchoredNoonChart = {
  ...chartData,
  price_basis: "forward_event_affine",
  adjustment: { usable: true, anchor: "2026-10-22" },
  bars: chartData.bars.map((bar) => ({ ...bar, raw_close: bar.close })),
};
assert.equal(
  provisionalNoonBar(noonPreview, anchoredNoonChart, "D").close,
  10.4,
);
assert.equal(
  provisionalNoonBar(
    { ...noonPreview, quote: { ...noonPreview.quote, prev_close: null } },
    anchoredNoonChart,
    "D",
  ),
  null,
);

const responsiveChart = (width, wideViewport) => {
  plotSize = { width, wideViewport };
  return renderToStaticMarkup(
    jsx(Chart, {
      instrumentId: "000001.SZ",
      instrumentKind: "stock",
      frozenChartsByPeriod: { D: chartData },
      showDataNotes: false,
    }),
  );
};
const compactChart = responsiveChart(1380, false);
const compactCandles = option.series.find((row) => row.name === "K线").data;
const compactGrids = option.grid;
assert.doesNotMatch(compactChart, /data-wide-plot/);
assert.match(compactChart, /height:82px/);
assert.ok(option.yAxis.every((axis) => axis.axisLabel.fontSize === 10));
assert.equal(option.tooltip.textStyle.fontSize, 11);
assert.doesNotMatch(responsiveChart(1000, true), /data-wide-plot/);

const wideChart = responsiveChart(1510, true);
assert.match(wideChart, /data-wide-plot="true"/);
assert.match(wideChart, /height:80px/);
assert.ok(option.xAxis.every((axis) => axis.axisLabel.fontSize === 12));
assert.ok(
  option.yAxis.every(
    (axis) =>
      axis.axisLabel.fontSize === 12 && axis.axisLabel.color === "#9aacc3",
  ),
);
assert.deepEqual(option.tooltip.textStyle, { color: "#dce6f5", fontSize: 13 });
assert.deepEqual(option.grid, compactGrids);
assert.deepEqual(
  option.series.find((row) => row.name === "K线").data,
  compactCandles,
);

const phoneChart = renderToStaticMarkup(
  jsx(Chart, {
    instrumentId: "000001.SZ",
    frozenChartsByPeriod: { D: chartData },
    mobileChartPanels: true,
  }),
);
assert.doesNotMatch(wideChart, /图表辅助面板/);
assert.match(phoneChart, /data-mobile-chart-panel="chart"/);
for (const panel of ["tools", "quote"]) {
  assert.ok(phoneChart.includes('aria-expanded="false" aria-controls="core-chart-000001.SZ-' + panel + '"'));
  assert.ok(phoneChart.includes('id="core-chart-000001.SZ-' + panel + '"'));
}

// Run the chart's actual annotations hook against a cold membership store.
// In particular an index still loads its lines while its quote is pending.
{
  async function load(file, imports) {
    const { outputText } = ts.transpileModule(
      await fs.readFile(new URL(file, import.meta.url), "utf8"),
      {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    );
    const exports = {};
    new Function("exports", "require", outputText)(
      exports,
      (id) => imports[id] ?? {},
    );
    return exports;
  }
  const reads = [],
    gates = [],
    lines = [];
  const store = await load("../features/watchlist/watchlistStore.ts", {
    react: {
      useEffect: (run) => run(),
      useSyncExternalStore: (_, snapshot) => snapshot(),
    },
    "../../lib/api": {
      api: async (path) => {
        reads.push(path);
        return { instrument_ids: ["900001.TS"] };
      },
    },
  });
  const settings = await helper("./chartAnnotations.ts");
  const drawing = await load("./ChartDrawingTools.tsx", {
    react: scopeValues,
    "./chartAnnotations": settings,
    "./UI": { useToast: () => () => {} },
    "../lib/api": {
      useApi(path) {
        lines.push(path);
        return { data: null, loading: false };
      },
    },
    "../features/watchlist/watchlistStore": {
      useWatchlistMembership(enabled) {
        gates.push(enabled);
        return store.useWatchlistMembership(enabled);
      },
    },
  });
  let state;
  scopeValues.useChartAnnotations = (...args) => {
    state = drawing.useChartAnnotations(...args);
    return state;
  };
  const asOf = "2026-10-22";
  function check(props, enabled, membership, kind) {
    const { instrumentId } = props;
    const data =
      kind === undefined
        ? null
        : {
            instrument: { instrument_id: instrumentId, kind },
            as_of: asOf,
            period: "D",
            price_basis: "none",
            bars: [],
          };
    scopeValues.useApi = () => ({ data, loading: !data });
    Chart({ asOf, ...props });
    assert.equal(state.enabled, enabled);
    assert.deepEqual(lines.splice(0), [
      enabled ? `/instruments/${instrumentId}/annotations` : null,
    ]);
    assert.deepEqual(gates.splice(0), [membership], instrumentId);
    return state;
  }
  const index = { instrumentId: "000001.SH" };
  const explicit = { instrumentId: "INDEX.TEST", instrumentKind: "index" };
  const stock = { instrumentId: "900001.TS", instrumentKind: "stock" };
  check(index, true, false);
  check(explicit, true, false);
  check(explicit, true, false, null);
  // The response itself still excludes membership before resolvedKind updates.
  check(stock, true, false, "index");
  const ready = check(index, true, false, "index");
  assert.deepEqual(ready.settings, settings.quietLineSettings());
  check(
    { ...stock, dataEndpoint: "/market/sector-chart?topic_code=test" },
    false,
    false,
  );
  check({ ...stock, frozenChartsByPeriod: {} }, false, false);
  check({ ...stock, deskTools: true, noonMode: true }, false, false);
  check({ instrumentId: stock.instrumentId }, false, false);
  assert.deepEqual(reads, []);
  assert.deepEqual(
    check(stock, true, true).settings,
    settings.newLineSettings(),
  );
  assert.deepEqual(reads, ["/watchlist/ids"]);
  await Promise.resolve();
  assert.equal(check(stock, true, true, "stock").isWatchlisted, true);
  check(index, true, false);
  assert.equal(
    check({ ...stock, instrumentId: "900002.TS" }, true, true).isWatchlisted,
    false,
  );
  assert.deepEqual(reads, ["/watchlist/ids"]);
}
console.log(
  "chart annotations: pending indices keep lines without a membership GET, stocks still read membership",
);
