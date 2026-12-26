import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import React from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const transpile = (text, fileName = "part.tsx") =>
  ts.transpileModule(text, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
const module = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const { stockHeaderQuote } = await import(
  module(
    transpile(
      await fs.readFile(
        new URL("./stockQuotePresentation.ts", import.meta.url),
        "utf8",
      ),
    ),
  )
);
const id = "601900.SH",
  asOf = "2026-10-23";
const detail = {
  instrument: { instrument_id: id, name: "南方传媒", kind: "stock" },
  data_date: asOf,
  date: asOf,
  close: 12.87,
  change_pct: -1.6055,
  price_basis: "none",
  price_continuity: true,
  corporate_action: false,
};
assert.equal(stockHeaderQuote(detail, id, asOf).price, 12.87);
assert.equal(stockHeaderQuote(detail, id, asOf).change, -1.6055);
assert.match(stockHeaderQuote(detail, id, asOf).label, /2026-10-23 收盘/);
const previous = stockHeaderQuote({ ...detail, date: "2026-10-22" }, id, asOf);
assert.equal(previous.price, detail.close);
assert.equal(previous.stale, true);
assert.match(previous.label, /截至 2026-10-23 最近收盘.*报价 2026-10-22/);
for (const invalid of [
  null,
  { ...detail, close: null },
  { ...detail, close: 0 },
  { ...detail, close: "12.87" },
  { ...detail, close: Infinity },
  { ...detail, date: "2026-10-24" },
  { ...detail, date: "2026-02-30" },
  { ...detail, data_date: "2026-10-22" },
  { ...detail, price_basis: "forward_event_affine" },
  { ...detail, instrument: { instrument_id: "600519.SH" } },
]) {
  const result = stockHeaderQuote(invalid, id, asOf);
  assert.equal(result.price, null);
  assert.equal(result.change, null);
}
for (const invalidChange of [
  { change_pct: null },
  { change_pct: 0, corporate_action: true },
  { change_pct: 5, price_continuity: false },
]) {
  const result = stockHeaderQuote({ ...detail, ...invalidChange }, id, asOf);
  assert.equal(result.price, detail.close);
  assert.equal(result.change, null);
}
assert.equal(
  stockHeaderQuote({ ...detail, change_pct: 0 }, id, asOf).change,
  0,
);

function declaration(source, name) {
  const ast = ts.createSourceFile(
    "part.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const node = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  return transpile(node.getText(ast).replace(/^export (default )?/, ""))
    .replace(/^import .+;\n/gm, "")
    .replace(/export \{\};?\n?/g, "");
}
const quoteComponent = declaration(
  await fs.readFile(new URL("./StockHeaderQuote.tsx", import.meta.url), "utf8"),
  "StockHeaderQuote",
);
const num = (value) => (value == null ? "—" : Number(value).toFixed(2));
const percent = (value) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${num(value)}%`;
const tone = (value) => (value > 0 ? "up" : value < 0 ? "down" : "muted");
const StockHeaderQuote = new Function(
  "_jsx",
  "_jsxs",
  "stockHeaderQuote",
  "num",
  "percent",
  "tone",
  quoteComponent + ";return StockHeaderQuote;",
)(jsx, jsxs, stockHeaderQuote, num, percent, tone);
const chartSource = await fs.readFile(
  new URL("./Charts.tsx", import.meta.url),
  "utf8",
);
const drawerCode = declaration(chartSource, "StockDrawer");
const readTs = async (path) =>
  transpile(await fs.readFile(new URL(path, import.meta.url), "utf8"));
const jsxImports = (text) =>
  text.replaceAll(
    'from "react/jsx-runtime"',
    `from ${JSON.stringify(import.meta.resolve("react/jsx-runtime"))}`,
  );
const { stockPatternHeader } = await import(
  module(await readTs("./stockPatternHeader.ts"))
);
const { PatternStatus, PATTERN_BASIS } = await import(
  module(jsxImports(await readTs("./CandleLimitEvents.tsx")))
);
const ladderModule = module(
  await readTs("../features/market/ladderPresentation.ts"),
);
const boardModule = module(
  (await readTs("../features/market/boardPresentation.ts")).replaceAll(
    'from "./ladderPresentation"',
    `from ${JSON.stringify(ladderModule)}`,
  ),
);
const { default: BoardTags } = await import(
  module(
    jsxImports(await readTs("../features/market/BoardTags.tsx"))
      .replaceAll(
        'from "./boardPresentation"',
        `from ${JSON.stringify(boardModule)}`,
      )
      .replace(/^import ["'][^"']+\.css["'];?$/gm, ""),
  )
);
const { stockExtraMetrics } = await import(
  module(await readTs("./stockExtraMetrics.ts"))
);
const compactComponent = declaration(
  await fs.readFile(
    new URL("./StockCompactMetrics.tsx", import.meta.url),
    "utf8",
  ),
  "StockCompactMetrics",
);
const StockCompactMetrics = new Function(
  "_jsx",
  "_jsxs",
  "stockExtraMetrics",
  "stockHeaderQuote",
  "num",
  "percent",
  "tone",
  compactComponent + ";return StockCompactMetrics;",
)(jsx, jsxs, stockExtraMetrics, stockHeaderQuote, num, percent, tone);
const {
  stockChartDates,
  stockNavigationPosition,
  stockPayloadMatches,
  stepStockSelection,
  createStockNavigation,
} = await import(module(await readTs("./stockNavigation.ts")));
let response = null;
let loaded = null,
  headerBoard = null,
  periodSelection = null,
  stateIndex = 0,
  marketDates = [];
const requests = [];
const scopeValues = {
  React,
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: React.Fragment,
  ...React,
  // Provide saved chart and header-board state, then use defaults for controls.
  useState: (initial) => [
    [false, loaded, headerBoard, periodSelection][stateIndex++] ?? initial,
    () => {},
  ],
  useRef: (current) => ({ current }),
  useEffect: () => {},
  useContext: () => marketDates,
  useApi: (path) => {
    requests.push(path);
    return { data: path?.startsWith("/market/") ? response : detail };
  },
  stockPayloadMatches: (payload, symbol, observed) =>
    payload?.instrument?.instrument_id === symbol &&
    (payload.as_of || payload.data_date) === observed,
  stockNavigationPosition,
  stockChartDates,
  useStockEventBaseline: () => ({}),
  useChartPreferences: () => ({
    preferences: { stockPriceBasis: "none" },
    hasStockPriceBasis: false,
    update() {},
  }),
  StockHeaderQuote,
  CandleChart: ({
    controlledPeriod,
    asOf,
    initialPriceBasis,
    mobileChartPanels,
    noonPreview,
  }) =>
    jsx("div", {
      "data-test-chart-period": controlledPeriod,
      "data-core-mobile-panels": mobileChartPanels || undefined,
      "data-chart-cutoff": asOf,
      "data-price-basis": initialPriceBasis,
      "data-snapshot-id": noonPreview?.snapshot_id,
    }),
  MarketDatePicker: ({ dates }) => jsx("output", { children: dates.join(",") }),
  StockEventBaseline: () => jsx("div", { children: "事件参照" }),
  WatchlistButton: () => jsx("button", { children: "加入自选" }),
  StockCompactMetrics,
  CopyStockCode: ({ code }) =>
    jsx("button", { "data-copy-wired": true, children: code }),
  stockPatternHeader,
  PatternStatus,
  BoardTags,
  num,
  percent,
  tone,
};
const scope = new Proxy(scopeValues, {
  has: () => true,
  get: (target, key) => {
    if (key === Symbol.unscopables) return undefined;
    if (key in target) return target[key];
    if (key in globalThis) return globalThis[key];
    return () => null;
  },
});
const Drawer = new Function(
  "scope",
  `with(scope){${drawerCode};return StockDrawer;}`,
)(scope);
for (const period of ["D", "W", "M"]) {
  for (const price_basis of ["none", "forward_event_affine"]) {
    loaded = {
      id,
      asOf,
      data: {
        instrument: detail.instrument,
        as_of: asOf,
        period,
        price_basis,
        bars: [{ date: "2020-01-01", close: 9999, change_pct: 888 }],
      },
    };
    stateIndex = 0;
    const html = renderToStaticMarkup(
      jsx(Drawer, { id, asOf, onClose: () => {} }),
    );
    assert.match(html, /stock-title-row/);
    assert.match(html, /12\.87/);
    assert.match(html, /原始收盘报价/);
    assert.match(html, /-1\.61%/);
    assert.match(html, /2026-10-23 收盘.*未复权.*非实时/);
    assert.ok(
      !html.includes("9999") && !html.includes("888%"),
      "hover/aggregate chart prices never replace header quote",
    );
  }
}

// The fixed identity row receives dated height/source text and retains the
// independently verified daily shape, without repeating it through BoardTags.
const snapshotId = "synthetic-header-generation";
Object.assign(detail, {
  snapshot_id: snapshotId,
  pattern_as_of: asOf,
  pattern_date: asOf,
  pattern_events: [
    {
      date: asOf,
      bar_date: asOf,
      snapshot_id: snapshotId,
      kind: "earth_to_sky",
      basis: PATTERN_BASIS,
      raw_price_basis: "none",
      raw_volume: 100,
      raw_ohlc: { open: 9, high: 11, low: 9, close: 11 },
      source: "fuyao",
    },
  ],
});
const boardRow = {
  instrument_id: id,
  date: asOf,
  snapshot_id: snapshotId,
  board_presentation: {
    version: "dated-stock-board-presentation-v1",
    instrument_id: id,
    date: asOf,
    snapshot_id: snapshotId,
    height: { value: 1, label: "首板", state: "confirmed", source_date: asOf },
    board_text: {
      label: "5天3板",
      state: "reported",
      source: "fuyao",
      source_date: asOf,
    },
    types: [
      {
        code: "earth_to_sky",
        label: "地天板",
        state: "confirmed",
        source_date: asOf,
      },
    ],
  },
};
const renderHeader = (value) => {
  headerBoard = value;
  stateIndex = 0;
  const html = renderToStaticMarkup(
    jsx(Drawer, { id, asOf, onClose: () => {} }),
  );
  return html.slice(
    html.indexOf('class="entry-page-bar"'),
    html.indexOf('class="entry-page-scroll"'),
  );
};
const currentHeader = renderHeader({ row: boardRow, date: asOf });
assert.match(currentHeader, /首板/);
assert.match(currentHeader, /5天3板/);
assert.match(currentHeader, /data-copy-wired="true">601900/);
assert.match(currentHeader, /观察日行情摘要/);
assert.match(currentHeader, /aria-label="K线周期"/);
assert.match(currentHeader, /aria-pressed="true">日 K/);
assert.match(currentHeader, /aria-pressed="false">周 K/);
assert.match(currentHeader, /aria-pressed="false">月 K/);
periodSelection = { id, value: "W" };
assert.match(
  renderHeader({ row: boardRow, date: asOf }),
  /aria-pressed="true">周 K/,
);
stateIndex = 0;
assert.match(
  renderToStaticMarkup(jsx(Drawer, { id, asOf, onClose: () => {} })),
  /data-test-chart-period="W"/,
);
periodSelection = null;
assert.match(currentHeader, /今日涨幅/);
assert.match(currentHeader, /近30交易日/);
assert.match(currentHeader, /年内涨停/);
const navigation = {
  source: "members",
  scopeKey: "sample",
  label: "样本成员",
  asOf,
  items: [{ id: "600001.SH" }, { id }, { id: "600002.SH" }],
};
stateIndex = 0;
const navigable = renderToStaticMarkup(
  jsx(Drawer, { id, asOf, navigation, onStep: () => {}, onClose: () => {} }),
);
const fixedNav = navigable.slice(
  navigable.indexOf('class="entry-page-bar"'),
  navigable.indexOf('class="entry-page-scroll"'),
);
assert.match(fixedNav, /上一只股票/);
assert.match(fixedNav, /下一只股票/);
assert.match(fixedNav, /2 \/ 3/);
assert.equal(
  (navigable.match(/aria-label="上一只股票"/g) || []).length,
  1,
  "navigation stays in fixed bar without duplicate controls above",
);
let steps = [];
stateIndex = 0;
const tree = Drawer({
  id,
  asOf,
  navigation,
  onStep: (direction) => steps.push(direction),
  onClose: () => {},
});
const find = (node, label) => {
  if (!node || typeof node !== "object") return null;
  if (node.props?.["aria-label"] === label) return node;
  const children = Array.isArray(node.props?.children)
    ? node.props.children
    : [node.props?.children];
  for (const child of children) {
    const found = find(child, label);
    if (found) return found;
  }
  return null;
};
find(tree, "上一只股票").props.onClick();
find(tree, "下一只股票").props.onClick();
assert.deepEqual(steps, [-1, 1]);

stateIndex = 0;
marketDates = ["2026-10-22", asOf, "2026-10-26"];
const chartFirst = renderToStaticMarkup(
  jsx(Drawer, {
    id,
    asOf,
    embedded: "chart-first",
    navigation: {
      ...navigation,
      source: "market",
      scopeKey: "core-observation:manual:sample",
      maxChartDate: asOf,
      initialPriceBasis: "forward",
    },
    onStep() {},
    onClose() {},
  }),
);
marketDates = [];
assert.match(chartFirst, /data-chart-first=""/);
assert.match(chartFirst, /data-core-mobile-panels="true"/);
assert.doesNotMatch(navigable, /data-core-mobile-panels/);
assert.match(chartFirst, /2026-10-22,2026-10-23/);
assert.doesNotMatch(chartFirst, /2026-10-26|定位图表|查看顶部资料/);
assert.match(chartFirst, /上一只股票.*2 \/ 3.*下一只股票.*资料与自选/);
assert.match(
  chartFirst,
  /事件参照.*data-chart-cutoff="2026-10-23" data-price-basis="forward".*<summary>个股资料与自选<\/summary>.*加入自选/,
);
assert.match(navigable, /stock-title-row.*事件参照.*data-test-chart-period/);

assert.equal(
  (currentHeader.match(/>地天板</g) || []).length,
  1,
  "the original verified shape stays in the identity row and is not repeated by BoardTags",
);
assert.equal((currentHeader.match(/data-board-tag="height"/g) || []).length, 1);
for (const invalid of [
  null,
  { row: { ...boardRow, instrument_id: "600519.SH" }, date: asOf },
  { row: boardRow, date: "2026-10-22" },
  { row: { ...boardRow, snapshot_id: "stale-generation" }, date: asOf },
]) {
  const header = renderHeader(invalid);
  assert.ok(
    !header.includes("首板") && !header.includes("5天3板"),
    "switching instrument/date/generation never retains a stale summary height",
  );
  assert.match(
    header,
    />地天板</,
    "the daily-detail shape remains independently sourced",
  );
}

assert.deepEqual(
  [...new Set(requests.filter(Boolean))],
  [`/instruments/${id}?as_of=${asOf}`],
  "header uses existing daily detail request only",
);
stateIndex = 0;
periodSelection = null;
requests.length = 0;
const returned = renderToStaticMarkup(
  jsx(Drawer, {
    id,
    asOf,
    navigation,
    noonSnapshotId: "noon-on-original-date",
    initialView: { period: "W", date: "2026-10-22" },
    onStep() {},
    onClose() {},
  }),
);
assert.match(
  returned,
  /data-test-chart-period="W" data-chart-cutoff="2026-10-22"/,
);
assert.match(returned, /上一只股票.*2 \/ 3.*下一只股票/);
assert.deepEqual(requests.filter(Boolean), [
  `/instruments/${id}?as_of=2026-10-22`,
]);
const { intradayChartSelection } = await import(
  module(await readTs("./intradayChartNavigation.ts"))
);
marketDates = [asOf, "2026-10-26"];
for (const slot of ["0945", "noon"]) {
  const noon = slot === "noon",
    day = "2026-10-26",
    snapshotId = noon ? "noon_cut" : "intraday_cut";
  const observed = intradayChartSelection(day, marketDates, asOf, {
    slot,
    snapshotId,
    retainObservation: true,
  });
  const valid = {
    snapshot_id: snapshotId,
    trade_date: day,
    quote: { instrument_id: id, latest_price: 15.35, change_pct: 1.8 },
  };
  for (const data of [
    valid,
    null,
    { ...valid, trade_date: asOf },
    { ...valid, snapshot_id: "stale" },
    { ...valid, quote: { ...valid.quote, instrument_id: "000001.SZ" } },
  ]) {
    stateIndex = 0;
    headerBoard = { row: boardRow, date: asOf };
    response = data;
    requests.length = 0;
    const html = renderToStaticMarkup(
      jsx(Drawer, { id, ...observed, onClose() {} }),
    );
    assert.match(html, /回放时点/);
    assert.match(html, noon ? /10-26 午评/ : /10-26 09:45/);
    assert.match(html, /正式行情截至 2026-10-23/);
    assert.match(html, /data-chart-cutoff="2026-10-23"/);
    assert.doesNotMatch(html, /地天板|5天3板|>首板</);
    assert.equal(html.includes("15.35 元"), data === valid);
    assert.equal(html.includes("data-snapshot-id="), data === valid);
    assert.deepEqual(requests.filter(Boolean), [
      `/instruments/${id}?as_of=${asOf}`,
      noon
        ? `/market/noon/${snapshotId}/stocks/${id}/quote`
        : `/market/intraday/quotes/${snapshotId}/${id}`,
    ]);
  }
}
console.log(
  "stock header: fixed real daily detail, dated older quote, unknown guards, D/W/M and raw/forward chart independence passed",
);

// Exercise the actual summary buttons and their evidence dialog without a GET.
{
  let selected = null;
  const summaryCode = declaration(
    await fs.readFile(
      new URL("./StockLimitSummary.tsx", import.meta.url),
      "utf8",
    ),
    "StudioSummary",
  );
  const Summary = new Function(
    "_jsx",
    "_jsxs",
    "useState",
    "Modal",
    "num",
    summaryCode + ";return StudioSummary;",
  )(
    jsx,
    jsxs,
    () => [
      selected,
      (value) => {
        selected = value;
      },
    ],
    "section",
    num,
  );
  const row = {
    instrument_id: "900011.SH",
    data_date: asOf,
    snapshot_id: "summary-generation",
    last_limit_up_date: "2026-10-21",
  };
  const props = {
    row,
    instrumentId: row.instrument_id,
    view: stockExtraMetrics(row, row.instrument_id, asOf),
  };
  function buttons(node) {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (!node?.props) return [];
    return node.type === "button" ? [node.props] : buttons(node.props.children);
  }
  const metrics = buttons(Summary(props));
  assert.equal(metrics.length, 5);
  function activate(index) {
    let focused = false;
    metrics[index].onClick({
      currentTarget: {
        focus(options) {
          assert.deepEqual(options, { preventScroll: true });
          focused = true;
        },
      },
    });
    assert.ok(focused, "a click may arrive without native button focus");
  }
  activate(2);
  assert.equal(selected, "最近确认涨停");
  const missing = renderToStaticMarkup(Summary(props));
  assert.match(missing, /aria-current="true".*?最近确认涨停/);
  assert.match(missing, /暂不能定位/);
  let located = false;
  const evidence = Summary({
    ...props,
    resolveLimit(day, snapshot) {
      assert.equal(day, row.last_limit_up_date);
      assert.equal(snapshot, row.snapshot_id);
      return {
        label: "定位到对应周K",
        locate: () => {
          located = true;
        },
      };
    },
  });
  assert.equal(located, false, "opening evidence does not move the chart");
  buttons(evidence)
    .find((btn) => btn.children === "定位到对应周K")
    .onClick();
  assert.equal(located, true);
  assert.equal(selected, null, "close evidence and return to the chart");
  activate(1);
  assert.equal(selected, "近 30 交易日");
  assert.doesNotMatch(renderToStaticMarkup(Summary(props)), /暂不能定位/);
}

// Exercise the drawer's handlers on a reused instance. The parent updates the
// stock selection without remounting the drawer when stepping through a list.
{
  const { createChartPreferenceStore } = await import(
    module(await readTs("./chartPreferences.ts"))
  );
  let raw = null;
  const disk = {
    getItem: () => raw,
    setItem: (_, value) => {
      raw = value;
    },
  };
  let store = createChartPreferenceStore(disk);
  store.update({ stockSummaryCollapsed: true });
  const saved = raw;
  const days = ["2026-10-16", "2026-10-19", "2026-10-20"];
  const group = createStockNavigation(
    [{ instrument_id: "900011.SH" }, { instrument_id: "900012.SH" }],
    {
      source: "market",
      scopeKey: "close",
      label: "同一分支",
      asOf: days[1],
      maxChartDate: days[1],
    },
  );
  let selection = { id: group.items[0].id, asOf: days[1], navigation: group };
  let slots = [],
    cursor = 0,
    effects = [];
  const { modalLayers, ownsModalShortcut } = await import(
    module(await readTs("./modalLayers.ts"))
  );
  let drawerKey,
    closed = 0;
  Object.assign(scopeValues, {
    inDesk: () => true,
    ownsModalShortcut,
    document: {
      activeElement: null,
      addEventListener(type, handler) {
        if (type === "keydown") drawerKey = handler;
      },
    },
    window: { dispatchEvent() {} },
    HTMLElement: class {},
    useContext: () => days,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [
        slots[i],
        (v) => {
          slots[i] = typeof v === "function" ? v(slots[i]) : v;
        },
      ];
    },
    useRef(current) {
      return (slots[cursor++] ??= { current });
    },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((v, n) => v !== slots[i][n]))
        effects.push(effect);
      slots[i] = deps;
    },
    useChartPreferences: () => ({
      ...store.getSnapshot(),
      update: store.update,
    }),
    useStockEventBaseline: () => ({ items: [] }),
    DeskStockProfile: () => null,
    stockPayloadMatches,
    useApi: (path) => ({
      data: path
        ? {
            instrument: { kind: "stock", instrument_id: selection.id },
            data_date: new URL(path, "http://test.local").searchParams.get("as_of"),
          }
        : null,
    }),
  });
  function renderVisit() {
    cursor = 0;
    effects = [];
    const tree = Drawer({
      ...selection,
      latestMarketDate: days[2],
      onClose() {
        closed++;
      },
      onStep: (step) => {
        selection = stepStockSelection(selection, step);
      },
    });
    for (const effect of effects) effect();
    const controls = new Map();
    function collect(node) {
      if (Array.isArray(node)) return node.forEach(collect);
      if (!node?.props) return;
      if (node.props.className?.startsWith("stock-drawer "))
        node.props.ref.current = {
          closest: () => null,
          querySelector: () => null,
        };
      controls.set(node.props["aria-label"] ?? node.type, node.props);
      collect(node.props.children);
    }
    collect(tree);
    return {
      chart: controls.get(scopeValues.CandleChart),
      date: controls.get(scopeValues.MarketDatePicker),
      profile: controls.get(scopeValues.DeskStockProfile),
      button: (label) => controls.get(label),
    };
  }
  const first = renderVisit();
  const escape = {
    key: "Escape",
    preventDefault() {},
    stopImmediatePropagation() {},
  };
  const remove = modalLayers.register("evidence");
  drawerKey(escape);
  remove();
  drawerKey(escape);
  drawerKey({ ...escape, repeat: true });
  drawerKey({ ...escape, isComposing: true });
  drawerKey({ ...escape, keyCode: 229 });
  drawerKey({ ...escape, defaultPrevented: true });
  assert.equal(
    closed,
    0,
    "the drawer must yield to a child even before aria-modal",
  );
  drawerKey({ ...escape });
  assert.equal(closed, 1, "a new Escape can still leave the chart");
  assert.equal(first.chart.showStockSummary, false);
  assert.deepEqual(first.date.dates, days.slice(0, 2));
  assert(first.button("上一只股票").disabled);
  const { retainedMarketDates, adjacentMarketDate } = await import(
    module(await readTs("./marketDate.ts"))
  );
  const pickerCode = declaration(
    await fs.readFile(
      new URL("./MarketDatePicker.tsx", import.meta.url),
      "utf8",
    ),
    "MarketDatePicker",
  );
  const picker = new Function(
    "_jsx",
    "_jsxs",
    "useMemo",
    "retainedMarketDates",
    "adjacentMarketDate",
    "ChevronLeft",
    "ChevronRight",
    "RotateCcw",
    "DatePicker",
    pickerCode + ";return MarketDatePicker;",
  )(
    jsx,
    jsxs,
    (fn) => fn(),
    retainedMarketDates,
    adjacentMarketDate,
    "i",
    "i",
    "i",
    "input",
  );
  const dateKeys = (date, key, overrides = {}) => {
    let handled = false;
    picker(date).props.onKeyDown({
      key,
      nativeEvent: {},
      currentTarget: { contains: () => true, querySelector: () => null },
      preventDefault() {
        handled = true;
      },
      stopPropagation() {},
      ...overrides,
    });
    return handled;
  };
  // Weekends are skipped. Calendar popovers, modifiers and repeats must
  // neither step the date nor cause a stock change via the outer drawer.
  assert(picker(first.date).props.children[2].props.disabled);
  for (const overrides of [
    { repeat: true },
    { shiftKey: true },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { nativeEvent: { isComposing: true } },
    { currentTarget: { contains: () => false } },
    { currentTarget: { contains: () => true, querySelector: () => ({}) } },
  ]) {
    dateKeys(first.date, "ArrowLeft", overrides);
    assert.equal(renderVisit().chart.asOf, days[1]);
  }
  assert(!dateKeys({ ...first.date, stepKeys: false }, "ArrowLeft"));
  assert(dateKeys(first.date, "ArrowRight"));
  assert.equal(renderVisit().chart.asOf, days[1]);
  first.button("本次展开五项摘要").onClick();
  assert(dateKeys(first.date, "ArrowLeft"));
  first.chart.onPeriodChange("M");
  const prior = renderVisit();
  assert(picker(prior.date).props.children[0].props.disabled);
  assert.equal(prior.chart.asOf, days[0]);
  assert.equal(prior.chart.controlledPeriod, "M");
  assert.equal(prior.chart.showStockSummary, true);
  prior.date.onChange(days[2]);
  assert.equal(
    renderVisit().chart.asOf,
    days[0],
    "cannot step beyond the frozen close",
  );
  picker(prior.date).props.children[2].props.onClick();
  assert.equal(renderVisit().chart.asOf, days[1]);
  assert.equal(renderVisit().chart.instrumentId, group.items[0].id);
  const latePayload = {
    instrument: { instrument_id: group.items[0].id, kind: "index" },
    as_of: days[1],
  };
  first.chart.onLoad(latePayload);
  assert.equal(
    renderVisit().chart.instrumentKind,
    "stock",
    "an earlier callback cannot win after a date A → B → A round trip",
  );
  prior.chart.deskStockActions.profile();
  renderVisit().profile.full();
  assert.equal(renderVisit().chart.showStockSummary, false);
  renderVisit().button("本次展开五项摘要").onClick();
  const beforeStep = renderVisit();
  beforeStep.button("下一只股票").onClick();
  const next = renderVisit();
  assert.equal(next.chart.instrumentId, group.items[1].id);
  assert.equal(next.chart.asOf, group.asOf);
  assert.equal(next.chart.showStockSummary, false);
  assert(next.button("下一只股票").disabled);
  next.button("上一只股票").onClick();
  renderVisit();
  beforeStep.chart.onLoad(latePayload);
  assert.equal(
    renderVisit().chart.instrumentKind,
    "stock",
    "an earlier callback cannot win after a stock A → B → A round trip",
  );
  assert.equal(raw, saved, "temporary controls never write the default");
  slots = [];
  store = createChartPreferenceStore(disk);
  assert.equal(
    renderVisit().chart.showStockSummary,
    false,
    "a new visit reads the persisted default",
  );
  store.update({ stockSummaryCollapsed: false });
  renderVisit().button("本次收起五项摘要").onClick();
  assert.equal(renderVisit().chart.showStockSummary, false);
  slots = [];
  assert.equal(renderVisit().chart.showStockSummary, true);
  selection = { id: selection.id, asOf: group.asOf };
  assert(
    !renderVisit().button("下一只股票"),
    "no synthetic group on direct entry",
  );
  console.log(
    "stock drawer: default, one visit, profile, new stock, frozen calendar and remount passed",
  );
}
