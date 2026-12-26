import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { loadStudio } from "../features/desk/studioTestUtils.mjs";

const { candleChartEndpoint } = await loadStudio(
  "../../components/chartEndpoint.ts",
);
const sector = await loadStudio("../market/sectorChartPresentation.ts");
const code = "881001.TI",
  day = "2026-10-27";
const response = (period, asOf = day, symbol = code, close = 101) => ({
  instrument: { instrument_id: symbol, kind: "index" },
  topic_code: symbol,
  period,
  as_of: asOf,
  snapshot_id: "market-one",
  price_basis: "none",
  price_unit: "点",
  available: true,
  bars: [{ date: asOf, open: close, high: close, low: close, close }],
});

// Exercise the dialog and the chart's actual read statements without mounting
// ECharts. A controlled read must never initiate its own fallback request.
async function component(file, name) {
  const source = await fs.readFile(new URL(file, import.meta.url), "utf8");
  return ts
    .createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    )
    .statements.find(
      (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
}
const dialog = await component(
  "../features/market/SectorChartDialog.tsx",
  "SectorChartDialog",
);
const view = await component(
  "../features/market/SectorChartDialog.tsx",
  "SectorChartView",
);
const candle = await component("Charts.tsx", "CandleChart");
const statements = [...candle.body.statements];
const start = statements.findIndex((node) =>
  node.getText().startsWith("const tapeEnabled ="),
);
const end = statements.findIndex(
  (node, i) => i > start && node.getText().startsWith("const data ="),
);
assert.ok(start > 0 && end > start);
const compile = (source) =>
  ts
    .transpileModule(source, {
      fileName: "test.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replace(/^import .*jsx-runtime.*$/gm, "");
const dialogCode = compile(
  dialog.getText().replace("export default ", "") + "\n" + view.getText(),
);
const chartCode = compile(
  statements
    .slice(start, end + 1)
    .map((node) => node.getText())
    .join("\n"),
);
const run = (body, scope) =>
  Function(...Object.keys(scope), body)(...Object.values(scope));
function find(node, type) {
  if (Array.isArray(node)) return node.map((v) => find(v, type)).find(Boolean);
  if (!node?.props) return;
  return node.type === type
    ? node.props
    : find(node.props.children, type) || find(node.props.actions, type);
}
const requests = [],
  state = [];
let cursor,
  previous,
  payload,
  reading = false,
  failure = "",
  refreshed = false;
const reload = () => {
  refreshed = true;
};
const context = {
  ...sector,
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: Fragment,
  createPortal: (node) => node,
  document: { body: {} },
  inDesk: () => true,
  usePageActive: () => true,
  useContext: () => [day],
  ChartMarketDatesContext: {},
  hosted: false,
  useEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (current) => ({ current }),
  useState(value) {
    const i = cursor++;
    if (!(i in state)) state[i] = value;
    return [
      state[i],
      (next) => {
        state[i] = next;
      },
    ];
  },
  useApi(path) {
    if (!path) return { data: null };
    if (path !== previous || refreshed) requests.push(path);
    previous = path;
    refreshed = false;
    return { data: payload, loading: reading, error: failure, reload };
  },
};
for (const key of [
  "Modal",
  "CandleChart",
  "MarketDatePicker",
  "Fullscreen",
  "Shrink",
  "RefreshCw",
  "Badge",
  "ErrorBox",
  "Empty",
  "Loading",
  "Warning",
  "Spinner",
])
  context[key] = key;
const renderDialog = run(dialogCode + "\nreturn SectorChartDialog;", context);
let entryKey;
function render(data, symbol = code, date = day) {
  cursor = 0;
  payload = data;
  const entry = renderDialog({
    topic: { name: "测试板块", topicCode: symbol },
    date,
    onClose: () => {},
  });
  if (entryKey !== entry.key) state.length = 0;
  entryKey = entry.key;
  return entry.type(entry.props);
}
const ownReads = [];
const ordinaryChart = {
  instrument: { instrument_id: "STOCK-TEST", kind: "stock" },
  period: "D",
  as_of: day,
  requested_price_basis: "none",
  requested_indicator_continuity: "quotes",
};
function read(props, frozenChartsByPeriod, ownResponse = ordinaryChart) {
  const request = {
    instrumentId: props.instrumentId,
    dataEndpoint: props.dataEndpoint,
    asOf: props.asOf,
    period: props.controlledPeriod || "D",
    priceBasis: "none",
    indicatorContinuity: "quotes",
  };
  const frozenMode = frozenChartsByPeriod !== undefined;
  return run(chartCode + "\nreturn data;", {
    ...request,
    sectorRead: props.sectorRead,
    chartRequestPath: frozenMode ? null : candleChartEndpoint(request),
    frozenMode,
    frozenChartsByPeriod,
    deskTools: !!props.deskTools,
    deskDetail: props.deskDetail,
    isIndex: false,
    noonMode: false,
    initialChartTool: null,
    useStockFirstPaint(path, enabled) {
      assert.equal(enabled, false, "sector and controlled reads must skip stock price previews");
      if (path) ownReads.push(path);
      return { read: { data: path ? ownResponse : null } };
    },
  });
}
let chart = find(render(response("D")), "CandleChart");
assert.equal(read(chart), payload);
assert.deepEqual(requests, [sector.sectorChartRequest(code, day, "D")]);
for (const p of ["W", "M", "D"]) {
  chart.onPeriodChange(p);
  const stale = render(payload);
  assert.equal(
    find(stale, "CandleChart"),
    undefined,
    "a prior period cannot satisfy the current period",
  );
  assert.ok(find(stale, "ErrorBox"));
  chart = find(render(response(p)), "CandleChart");
  assert.equal(read(chart), payload);
  assert.equal(requests.at(-1), sector.sectorChartRequest(code, day, p));
}
assert.equal(requests.length, 4);
chart.sectorRead.reload();
reading = true;
assert.equal(
  read(find(render(payload), "CandleChart")),
  null,
  "a refresh cannot keep old prices in the inspector",
);
reading = false;
chart = find(render(response("D", day, code, 102)), "CandleChart");
assert.equal(read(chart).bars[0].close, 102);
assert.equal(requests.length, 5);
failure = "缓存读取失败";
const error = render(payload);
assert.equal(find(error, "CandleChart"), undefined);
assert.equal(find(error, "ErrorBox").retry, reload);
failure = "";
const other = "881002.TI";
assert.equal(find(render(payload, other), "CandleChart"), undefined);
const replacement = render(response("D", day, other), other);
assert.equal(read(find(replacement, "CandleChart")).topic_code, other);
const prior = "2026-10-26";
find(replacement, "MarketDatePicker").onChange(prior);
assert.equal(find(render(payload, other), "CandleChart"), undefined);
assert.equal(
  read(find(render(response("D", prior, other), other), "CandleChart")).as_of,
  prior,
);
assert.equal(requests.at(-1), sector.sectorChartRequest(other, prior, "D"));
assert.equal(
  find(
    render({ ...payload, available: false, bars: [] }, other),
    "CandleChart",
  ),
  undefined,
);
const priorChart = find(
  render(response("D", prior, other), other),
  "CandleChart",
);
priorChart.onPeriodChange("M");
const reopened = find(render(response("D"), code), "CandleChart");
assert.equal(reopened.asOf, day);
assert.equal(reopened.controlledPeriod, "D");
assert.equal(read(reopened), payload);
assert.equal(find(render(payload, code, prior), "CandleChart"), undefined);
assert.equal(
  find(render(response("D", prior), code, prior), "CandleChart").asOf,
  prior,
);
const frozen = { immutable: true };
assert.equal(read({ instrumentId: code }, { D: frozen }), frozen);
assert.equal(read(reopened, { D: frozen }), frozen);
assert.equal(read(reopened, {}), null);
assert.deepEqual(
  ownReads,
  [],
  "no duplicate chart GET, stock fallback, or frozen network read",
);
assert.equal(read({ instrumentId: "stock-test", asOf: day }), ordinaryChart);
assert.match(ownReads[0], /^\/instruments\/stock-test\/chart\?/);
assert.ok(ownReads[0].includes("indicator_continuity=quotes"));
const sectorUrl = candleChartEndpoint({
  instrumentId: code,
  dataEndpoint: sector.sectorChartRequest(code, day),
  period: "M",
  priceBasis: "forward",
  indicatorContinuity: "quotes",
});
assert.equal(sectorUrl, sector.sectorChartRequest(code, day, "M"));
const monthly = response("M");
assert.equal(
  read(
    {
      instrumentId: code,
      dataEndpoint: sector.sectorChartRequest(code, day),
      controlledPeriod: "M",
    },
    undefined,
    monthly,
  ),
  monthly,
);
assert.deepEqual(ownReads.slice(1), [sectorUrl]);
// The announced as_of alone cannot make a later close or temporary replay
// bar safe to use for the full chart's formal indicators.
for (const invalid of [
  { date: "2026-10-28" },
  { date: prior, noon_provisional: true },
]) {
  assert.equal(
    read({ instrumentId: "stock-test", asOf: day }, undefined, {
      ...ordinaryChart,
      bars: [invalid, { date: day }],
    }),
    null,
  );
}
console.log(
  "sector read ownership, refresh, period, symbol, day and frozen isolation passed",
);
