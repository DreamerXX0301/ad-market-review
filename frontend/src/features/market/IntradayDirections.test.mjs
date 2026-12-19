import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// 用真实双表的点击回调和图表选路。替身只负责组件状态和已冻结的合成响应。
const entry = fileURLToPath(import.meta.url);
const result = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  plugins: [
    {
      name: "direction-evidence",
      enforce: "pre",
      resolveId(source, importer) {
        if (
          !/\/Intraday(?:Observation|DirectionHistory)\.tsx$/.test(
            importer || "",
          )
        )
          return;
        if (source === "react") return "\0direction-hooks";
        if (source === "../../lib/api") return "\0direction-api";
      },
      load(id) {
        if (id === entry)
          return 'export { StrengthView, Ranking, directionStockSelection } from "./IntradayObservation"; export {intradayChartSelection} from "../../components/intradayChartNavigation";';
        if (id === "\0direction-hooks")
          return `export * from "react";
            export const useState = value => globalThis.directionFixture.state(value);
            export const useRef = value => globalThis.directionFixture.ref?.(value) ?? {current:value};
            export const useLayoutEffect = (setup, deps) => globalThis.directionFixture.layout?.(setup, deps);`;
        if (id === "\0direction-api")
          return 'export const useApi = path => globalThis.directionFixture.read(path); export const usePageActive = () => true; export function post() { throw Error("unexpected write"); } export function requestKey() { throw Error("unexpected task"); }';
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
const bundle = result.output
  .find((item) => item.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  StrengthView,
  Ranking,
  directionStockSelection,
  intradayChartSelection,
} = await import(
  "data:text/javascript;base64," + Buffer.from(bundle).toString("base64")
);

const date = "2026-01-07",
  previous = "2026-01-06",
  slot = "0935";
const scope = { date, slot };
const id = "intraday_" + "b".repeat(32);
const stock = {
  name: "合成样本",
  instrument_id: "600001.SH",
  change_pct: 2.2,
  latest_price: 10.22,
  amount: 50000,
};
const sample = {
  ...stock,
  open_change_pct: 0.31,
  change_pp: 1,
  amount_delta: 300,
  open_times: 2,
};
const board = {
  name: "合成行业",
  instrument_id: "881001.TI",
  kind: "industry",
  change_pct: 1,
  limit_up_count: 1,
  broken_count: 1,
  stocks: [
    sample,
    {
      ...sample,
      name: "合成变化较大",
      instrument_id: "600002.SH",
      change_pct: 1,
      change_pp: 3,
    },
  ],
  candidates: [sample],
  sealed_stocks: [sample],
  broken: [sample],
};
const snapshot = {
  ...scope,
  id,
  strength_coverage: {},
  limit_up_sectors: [board],
  candidates: [sample],
};
const selection = { ...scope, snapshotId: id, retainObservation: true };
assert.deepEqual(directionStockSelection(snapshot, scope), selection);
for (const mismatch of [
  { date: previous },
  { snapshot_id: "intraday_" + "c".repeat(32) },
  { trade_date: previous },
  { slot: "1400" },
  { id: undefined },
  { id: "intraday_" },
  { id: "noon_" + "b".repeat(32) },
])
  assert.equal(
    directionStockSelection({ ...snapshot, ...mismatch }, scope),
    null,
  );
for (const unbound of [
  { date: "2026-02-30" },
  { slot: "close" },
  { slot: "auction" },
  { slot: "2500" },
])
  assert.equal(
    directionStockSelection(
      { ...snapshot, ...unbound },
      { ...scope, ...unbound },
    ),
    null,
  );
const noon = { date, slot: "noon" };
assert.deepEqual(
  directionStockSelection({ ...noon, id: "noon_" + "a".repeat(32) }, noon),
  { ...noon, snapshotId: "noon_" + "a".repeat(32), retainObservation: true },
);

const calls = [],
  opened = [],
  states = [];
let lastRankingKey,
  stalePage,
  cursor = 0,
  closed = true,
  retained = false,
  wrongPage = false;
const history = () => ({
  ...scope,
  as_of: previous,
  ...(closed && { closing_date: date, closing_snapshot_id: "test-close" }),
  items: {
    [stock.instrument_id]: {
      closing_snapshot_id: "test-close",
      closing_quote_date: date,
      closing_change_pct: -2.8,
      change_30d_pct: 4,
      return_ytd_pct: 6,
      limit_up_1y_observed: 3,
    },
  },
});
globalThis.directionFixture = {
  state(initial) {
    const pos = cursor++;
    if (!(pos in states))
      states[pos] = typeof initial === "function" ? initial() : initial;
    return [
      states[pos],
      (next) => {
        states[pos] = typeof next === "function" ? next(states[pos]) : next;
      },
    ];
  },
  read(path) {
    if (!path) return { data: null };
    const url = new URL(path, "https://fixture.invalid");
    const params = Object.fromEntries(url.searchParams);
    calls.push([url.pathname, params]);
    switch (url.pathname) {
      case "/market/intraday/direction-limit-history":
        return { data: null };
      case "/market/intraday/members":
        assert.ok(
          [
            "rank",
            "name",
            "change_pct",
            "amount",
            "closing_change_pct",
            "change_30d_pct",
            "return_ytd_pct",
            "last_limit_up_date",
            "limit_up_1y",
          ].includes(params.sort),
          "422，成分分页不能按 " + params.sort + " 排序",
        );
        if (stalePage) return { data: stalePage };
        return {
          data: {
            ...params,
            snapshot_id: wrongPage ? "other" : params.snapshot_id,
            limit: Number(params.limit),
            page: Number(params.page),
            matched: 1,
            items: [stock],
            history: history(),
            state: retained ? "unknown" : "available",
          },
        };
      case "/market/intraday/history":
        return { data: history() };
      default:
        throw Error("额外读取 " + path);
    }
  },
};
function elements(value) {
  if (Array.isArray(value)) return value.flatMap(elements);
  return value?.props ? [value, ...elements(value.props.children)] : [];
}
const first = (tree, match) => elements(tree).find(match);
const text = (el) =>
  Array.isArray(el)
    ? el.map(text).join("")
    : el?.props
      ? text(el.props.children)
      : typeof el === "boolean"
        ? ""
        : String(el ?? "");
const click = (tree, label) => {
  const node = first(tree, (e) => e.type === "button" && text(e) === label);
  assert.ok(node, label);
  node.props.onClick();
};
let workspace, ranking;
function render(current = snapshot, historyScope = scope) {
  cursor = 0;
  calls.length = 0;
  workspace = StrengthView({
    snapshot: current,
    historyScope,
    onStock: (...args) => opened.push(args),
  });
  const child = first(workspace, (el) => el.type === Ranking);
  if (lastRankingKey !== child.key) {
    lastRankingKey = child.key;
    states.length = cursor;
  }
  ranking = Ranking(child.props);
  return renderToStaticMarkup(ranking);
}
const sortOn = (field) => {
  const header = first(ranking, (node) => node.props.field === field);
  assert.ok(header, field);
  header.props.onSort(field);
};
const stockButton = () =>
  first(
    ranking,
    (el) => el.type === "button" && el.props.className === "stock-link",
  );
// 驱动双表自身的按钮、滚动事件和尺寸监听。历史回执会在原列间补入收盘列。
function checkLastColumn() {
  const wrapper = first(
    ranking,
    (el) => el.props.className === "intraday-table-scroll",
  );
  const fixture = globalThis.directionFixture;
  const originalObserver = globalThis.ResizeObserver;
  let resize,
    left = 0;
  const viewport = {
    clientWidth: 344,
    scrollWidth: 864,
    get scrollLeft() {
      return left;
    },
    set scrollLeft(x) {
      left = Math.min(x, this.scrollWidth - this.clientWidth);
    },
    scrollTo({ left }) {
      this.scrollLeft = left;
    },
    querySelector() {
      return {};
    },
  };
  const start = cursor,
    deps = [];
  const mount = (props = wrapper.props) => {
    cursor = start;
    const effects = [];
    let i = 0;
    fixture.layout = (setup, next) => {
      if (!deps[i] || next.some((key, j) => key !== deps[i][j]))
        effects.push(setup);
      deps[i++] = next;
    };
    const tree = wrapper.type(props);
    const region = first(tree, (el) => el.props.role === "region");
    region.props.ref.current = viewport;
    for (const effect of effects) effect();
    return {
      tree,
      scroll: () => region.props.onScroll?.({ currentTarget: viewport }),
    };
  };
  try {
    fixture.ref = (value) => fixture.state({ current: value })[0];
    globalThis.ResizeObserver = class {
      constructor(callback) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    };
    mount();
    const { tree, scroll } = mount();
    click(tree, "末列 →");
    assert.equal(left, 520);
    viewport.scrollTop = 71;
    scroll();
    viewport.scrollWidth += 94;
    resize();
    assert.equal(left, 614, "点击末列后补入同日收盘列，应保持末列完整可见");
    assert.equal(viewport.scrollTop, 71);
    viewport.scrollLeft = 301;
    viewport.scrollWidth += 94;
    resize();
    assert.equal(left, 301, "横滚事件尚未派发时也不能把表格拖回末列");
    click(tree, "末列 →");
    const previousEnd = left;
    viewport.scrollLeft = 301;
    scroll();
    viewport.scrollLeft = previousEnd;
    scroll();
    viewport.scrollWidth += 94;
    resize();
    assert.equal(left, previousEnd, "手动滚回旧末端也不重新开启跟随");
    click(tree, "末列 →");
    click(tree, "← 首列");
    viewport.scrollWidth += 94;
    resize();
    assert.equal(left, 0);
    let props = wrapper.props;
    for (const change of [{ rowsKey: "下一页" }, { metrics: "history" }]) {
      click(tree, "末列 →");
      props = { ...props, ...change };
      mount(props);
      const position = left;
      viewport.scrollWidth += 94;
      resize();
      assert.equal(left, position, "切页或切指标组后不沿用旧视图的末列意图");
    }
  } finally {
    if (originalObserver) globalThis.ResizeObserver = originalObserver;
    else delete globalThis.ResizeObserver;
    delete fixture.ref;
    delete fixture.layout;
  }
}
try {
  let html = render();
  assert.match(html, /盘中涨跌幅/);
  assert.match(html, /10\.22 元/);
  assert.doesNotMatch(
    html,
    /按收盘涨跌幅|按较开盘|按近30交易日涨幅|按较上次涨幅/,
  );
  assert.match(html, /打开本档完整 K 线/);
  const original = structuredClone(calls);
  assert.deepEqual(
    calls.map(([path]) => path),
    [
      "/market/intraday/direction-limit-history",
      "/market/intraday/members",
      "/market/intraday/history",
    ],
  );
  assert.equal(calls[1][1].limit, "10");
  assert.equal(calls[2][1].symbols, stock.instrument_id);
  stockButton().props.onClick();
  assert.deepEqual(opened.pop(), [stock.instrument_id, selection]);
  for (const dates of [[previous], [previous, date, "2026-01-08"]]) {
    const replay = intradayChartSelection(date, dates, previous, selection);
    assert.deepEqual(replay, {
      asOf: previous,
      intradaySnapshotId: id,
      replayPoint: { date, time: "09:35" },
    });
    assert.equal(intradayChartSelection(date, dates, null, selection), null);
  }
  click(ranking, "历史表现");
  html = render();
  assert.match(
    html,
    /近30交易日涨幅.*年内涨幅.*最近一次涨停日期.*近一年涨停次数/,
  );
  assert.match(html, /≥3/);
  assert.match(html, /按盘中涨跌幅降序/);
  assert.deepEqual(calls, original, "切换列组不扩大名单或历史请求");
  click(ranking, "收盘对照");
  html = render();
  assert.match(html, /盘中涨跌幅.*收盘涨跌幅.*2.20%.*-2.80%/);
  click(ranking, "全部指标");
  html = render();
  assert.match(html, /盘中涨跌幅.*收盘涨跌幅.*近30交易日涨幅.*累计成交额/);
  assert.doesNotMatch(html, /按较开盘|按较上次涨幅|按区间新增成交额/);
  assert.deepEqual(calls, original);
  sortOn("change_30d_pct");
  render();
  assert.equal(calls[1][1].sort, "change_30d_pct");
  assert.equal(calls.length, 2);
  click(ranking, "本档行情");
  html = render();
  assert.match(html, /按近30交易日涨幅降序/);
  assert.equal(calls[1][1].sort, "change_30d_pct");
  wrongPage = true;
  html = render();
  assert.doesNotMatch(html, /合成样本|打开本档完整 K 线/);
  wrongPage = false;
  states.length = 0;
  closed = false;
  html = render();
  assert.doesNotMatch(html, /收盘对照/);
  click(ranking, "全部指标");
  html = render();
  assert.doesNotMatch(html, /收盘涨跌幅/);
  retained = true;
  html = render();
  assert.match(html, /仅留存 2 只个股样本/);
  assert.match(html, /较开盘.*较上次涨幅.*区间新增成交额/);
  click(ranking, "档间变化");
  html = render();
  assert.match(html, /较上次涨幅.*区间新增成交额/);
  assert.doesNotMatch(html, /近30交易日涨幅/);
  assert.ok(html.indexOf("合成样本") < html.indexOf("合成变化较大"));
  const originalMemberRead = calls[1];
  sortOn("change_pp");
  html = render();
  assert.match(html, /aria-sort="descending"[^>]*>.*按较上次涨幅升序排列/);
  assert.deepEqual(calls[1], originalMemberRead);
  assert.ok(html.indexOf("合成变化较大") < html.indexOf("合成样本"));
  sortOn("change_pp");
  html = render();
  assert.ok(html.indexOf("合成样本") < html.indexOf("合成变化较大"));
  assert.deepEqual(calls[1], originalMemberRead);
  click(ranking, "主板");
  retained = false;
  html = render();
  assert.equal(calls[1][1].sort, "change_pct");
  assert.equal(calls[1][1].board, "main");
  assert.match(html, /按累计成交额降序排列/);
  assert.doesNotMatch(html, /按较上次涨幅/);
  sortOn("amount");
  render();
  assert.equal(calls[1][1].sort, "amount");
  for (const label of ["走强", "封板", "炸板1", "全部方向"]) {
    click(workspace, label);
    render();
    stockButton().props.onClick();
    assert.deepEqual(opened.pop(), [stock.instrument_id, selection]);
    assert.ok(calls.every(([path]) => !path.endsWith("/members")));
  }
  render({ ...snapshot, slot: "1400" });
  assert.equal(stockButton(), undefined);

  // 无论迟到的是旧名单还是旧档缺证回执，都不能把原板块的样本带到新作用域。
  for (const change of ["板块", "市场", "日期", "时点"]) {
    states.length = 0;
    retained = true;
    render();
    sortOn("open_change_pct");
    render();
    const oldQuery = calls[1][1];
    assert.equal(oldQuery.sort, "change_pct");
    const next = { ...snapshot };
    if (change === "板块") {
      next.limit_up_sectors = [
        board,
        {
          ...board,
          name: "合成概念乙",
          kind: "concept",
          instrument_id: "885002.TI",
        },
      ];
      render(next);
      first(
        workspace,
        (el) => el.type === "tr" && text(el).includes("合成概念乙"),
      ).props.onClick();
    } else if (change === "市场") {
      click(ranking, "主板");
    } else if (change === "日期") {
      next.date = previous;
      next.id = "intraday_" + "d".repeat(32);
    } else {
      next.slot = "1400";
      next.id = "intraday_" + "e".repeat(32);
    }
    const nextScope = { date: next.date, slot: next.slot };
    retained = false;
    for (const state of ["unknown", "available"]) {
      stalePage = { ...oldQuery, page: 1, limit: 10, state, items: [stock] };
      html = render(next, nextScope);
      assert.doesNotMatch(
        html,
        /合成样本|合成变化较大|打开本档完整 K 线/,
        change,
      );
      assert.equal(stockButton(), undefined);
    }
    stalePage = undefined;
    html = render(next, nextScope);
    assert.match(html, /合成样本/);
    assert.doesNotMatch(html, /按较开盘|合成变化较大/);
    sortOn("amount");
    render(next, nextScope);
    assert.equal(calls[1][1].sort, "amount", change);
    assert.equal(calls[1][1].date, next.date);
    assert.equal(calls[1][1].snapshot_id, next.id);
    stockButton().props.onClick();
    assert.deepEqual(opened.pop(), [
      stock.instrument_id,
      { ...nextScope, snapshotId: next.id, retainObservation: true },
    ]);
  }
  checkLastColumn();
  console.log("方向名单迟到补列、手动横滚和翻页切组回归通过");
} finally {
  delete globalThis.directionFixture;
}
console.log("方向双表指标、按页名单、回看原档、收盘隔离及旧档降级通过");
