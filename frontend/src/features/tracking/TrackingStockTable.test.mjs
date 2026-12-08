import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import React from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const compile = (source, fileName = "test.ts") =>
  ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
async function helper(path) {
  return import(
    encode(compile(await fs.readFile(new URL(path, import.meta.url), "utf8")))
  );
}
async function functionSource(path, name) {
  const source = await fs.readFile(new URL(path, import.meta.url), "utf8");
  const ast = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const node = ast.statements.find(
    (n) => ts.isFunctionDeclaration(n) && n.name?.text === name,
  );
  assert.ok(node, `actual ${name} component exists`);
  return compile(
    node.getText(ast).replace(/^export (?:default )?/, ""),
    "component.tsx",
  )
    .replace(/^import .+;\n/gm, "")
    .replace(/export \{\};?\n?/g, "");
}
const tableCode = await functionSource("../../components/UI.tsx", "Table");
const stockCode =
  (await functionSource("./TrackingStockTable.tsx", "formatRange")) +
  (await functionSource("./TrackingStockTable.tsx", "TrackingStockTable"));
const singleSort = await helper("../../components/tableSort.ts");
const multipleSort = await helper("../../components/multiTableSort.ts");
const number = (value, digits = 2) =>
  value == null ? "—" : Number(value).toFixed(digits);
const percentage = (value) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${number(value)}%`;
const StubIcon = () => jsx("span", { "data-icon": true });
let workspacePageVisible = true;
const common = {
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: React.Fragment,
  Fragment: React.Fragment,
  isHiddenIndicatorField: () => false,
  useWorkspacePageVisible: () => workspacePageVisible,
  useWorkspaceTableScroll: () => ({}),
  ...singleSort,
  ...multipleSort,
  label: {},
  num: number,
  percent: percentage,
  tone: (value) => (value > 0 ? "up" : value < 0 ? "down" : "muted"),
  Cell: ({ value }) =>
    jsx("span", { children: value == null ? "—" : String(value) }),
  Empty: ({ title }) => jsx("p", { children: title }),
  Badge: ({ children }) => jsx("span", { className: "badge", children }),
  CopyStockCode: ({ code }) =>
    jsx("span", { className: "copy-stock-code", children: code }),
  MultiSortControls: () => jsx("div", { "data-multi-sort": true }),
  ArrowDown: StubIcon,
  ArrowUp: StubIcon,
  ArrowUpDown: StubIcon,
  ChevronLeft: StubIcon,
  ChevronRight: StubIcon,
  ChevronDown: StubIcon,
  ChevronUp: StubIcon,
};
function harness(code, name, extra = {}) {
  let states = [],
    cursor = 0,
    pendingEffects = [];
  const scope = {
    ...common,
    ...extra,
    useState(initial) {
      const index = cursor++;
      if (!(index in states))
        states[index] = typeof initial === "function" ? initial() : initial;
      return [
        states[index],
        (value) => {
          states[index] =
            typeof value === "function" ? value(states[index]) : value;
        },
      ];
    },
    useMemo(calculate, deps) {
      const index = cursor++;
      const previous = states[index];
      if (
        !previous ||
        deps.some((value, i) => !Object.is(value, previous.deps[i]))
      )
        states[index] = { value: calculate(), deps };
      return states[index].value;
    },
    useRef(initial) {
      const index = cursor++;
      return (states[index] ??= { current: initial });
    },
    useEffect(callback, deps) {
      const index = cursor++;
      const previous = states[index];
      if (
        !previous ||
        deps.some((value, i) => !Object.is(value, previous[i]))
      ) {
        states[index] = deps;
        pendingEffects.push(callback);
      }
    },
  };
  const component = Function(
    ...Object.keys(scope),
    `${code}\nreturn ${name};`,
  )(...Object.values(scope));
  return {
    render(props) {
      cursor = 0;
      pendingEffects = [];
      return component(props);
    },
    flushEffects() {
      const effects = pendingEffects;
      pendingEffects = [];
      for (const run of effects) run();
    },
    reset() {
      states = [];
    },
  };
}
function walk(node, predicate) {
  if (Array.isArray(node))
    return node.flatMap((child) => walk(child, predicate));
  if (!React.isValidElement(node)) return [];
  return [
    ...(predicate(node) ? [node] : []),
    ...walk(node.props.children, predicate),
  ];
}
const find = (node, predicate) => walk(node, predicate)[0];
const html = (node) => renderToStaticMarkup(node);

// Exercise the actual shared Table, with hook state isolated from any browser.
const table = harness(tableCode, "Table");
const parents = Array.from({ length: 5 }, (_, i) => ({
  instrument_id: `60000${i}.SH`,
  name: `股票${i}`,
  strategy_count: i + 1,
}));
const props = {
  rows: parents,
  rowKey: "instrument_id",
  columns: [{ key: "name" }, { key: "strategy_count" }],
  pageSize: 2,
  multiSort: true,
  multiDefaultSort: [{ key: "strategy_count", order: "desc" }],
};
let tree = table.render(props);
assert.equal(
  walk(tree, (n) => n.type === "tr").length,
  3,
  "legacy parent rows and header are unchanged",
);
assert.ok(
  walk(tree, (n) => n.type === "tr").every(
    (row) =>
      row.props.onClick === undefined && row.props.tabIndex === undefined,
  ),
  "legacy tables do not acquire clickable or focusable rows",
);
assert.doesNotMatch(html(tree), /table-expanded-row/);
const expandedCalls = [];
const withExpansion = {
  ...props,
  renderExpandedRow(row, ordered) {
    expandedCalls.push({ row, ordered });
    return row.strategy_count === 5
      ? jsx("div", { children: "五个独立轮次" })
      : null;
  },
};
tree = table.render(withExpansion);
assert.deepEqual(
  expandedCalls.map((v) => v.row.strategy_count),
  [5, 4],
  "only current-page parents ask for child content",
);
assert.deepEqual(
  expandedCalls[0].ordered.map((v) => v.strategy_count),
  [5, 4, 3, 2, 1],
  "child navigation receives the full parent sort before paging",
);
assert.equal(walk(tree, (n) => n.type === "tr").length, 4);
assert.equal(
  find(
    tree,
    (n) => n.type === "tr" && n.props.className === "table-expanded-row",
  ).props.children.props.colSpan,
  2,
);
assert.match(html(tree), /共 5 条/);
assert.match(html(tree), /1–2/);
find(tree, (n) => n.props["aria-label"] === "下一页").props.onClick();
expandedCalls.length = 0;
tree = table.render(withExpansion);
assert.deepEqual(
  expandedCalls.map((v) => v.row.strategy_count),
  [3, 2],
);
assert.doesNotMatch(
  html(tree),
  /五个独立轮次/,
  "expanded content cannot leak onto another parent's page",
);
assert.match(html(tree), /3–4/);
table.reset();
tree = table.render({ ...withExpansion, onSelect() {}, selection: new Set() });
assert.equal(
  find(
    tree,
    (n) => n.type === "tr" && n.props.className === "table-expanded-row",
  ).props.children.props.colSpan,
  3,
  "selection column is included in the full-width child row",
);

const jumping = harness(tableCode, "Table");
const selectedStock = parents[2].instrument_id;
const jump = { instrumentId: selectedStock };
const reminders = [
  ...parents.map((row, index) => ({ ...row, event_id: "event-" + index })),
  { ...parents[2], strategy_count: 1, event_id: "older-event" },
];
const jumpProps = {
  ...props,
  rows: reminders,
  rowKey: "event_id",
  rowProps: (row) => ({ className: row.event_id }),
};
jumping.render(jumpProps);
jumping.flushEffects();
const jumped = jumping.render({ ...jumpProps, rowJump: jump });
assert.match(
  html(jumped),
  /3–4/,
  "locates the stock after sorting and before paging",
);
const matchingRow = find(jumped, (row) => row.props["data-table-jump-target"]);
assert.equal(
  matchingRow.props.className,
  "event-2",
  "locates the first event under the active sort",
);
assert.equal(matchingRow.props.tabIndex, -1);
const jumpCalls = [];
matchingRow.props.ref.current = {
  focus: (options) => jumpCalls.push(["focus", options]),
  scrollIntoView: (options) => jumpCalls.push(["scroll", options]),
};
jumping.flushEffects();
assert.deepEqual(jumpCalls, [
  ["focus", { preventScroll: true }],
  ["scroll", { block: "center", inline: "nearest" }],
]);
find(jumped, (node) => node.props["aria-label"] === "上一页").props.onClick();
assert.match(html(jumping.render({ ...jumpProps, rowJump: jump })), /1–2/);
assert.match(
  html(
    jumping.render({ ...jumpProps, rowJump: { instrumentId: selectedStock } }),
  ),
  /3–4/,
  "a fresh click for the same stock returns to it",
);

const retained = harness(tableCode, "Table");
const rowKeys = (view) =>
  walk(view, (node) => node.type === React.Fragment && node.key != null).map(
    (node) => node.key,
  );
const everyRow = { ...props, pageSize: parents.length };
let beforeSort = retained.render(everyRow);
const beforeKeys = rowKeys(beforeSort);
const changeOrder = find(
  beforeSort,
  (node) =>
    node.type === "button" &&
    node.props["aria-label"] === "按strategy_count升序排列",
);
changeOrder.props.onClick();
assert.deepEqual(
  rowKeys(retained.render(everyRow)),
  [...beforeKeys].reverse(),
  "sorting explicitly keyed records moves their existing row controls",
);
const duplicateKeys = rowKeys(
  retained.render({
    ...everyRow,
    rows: [{ ...parents[0] }, { ...parents[0] }, { name: "缺少标识" }],
  }),
);
assert.equal(new Set(duplicateKeys).size, 3);
assert.ok(duplicateKeys.every((key) => key.startsWith("fallback:")));

const pageTwo = retained.render(props);
find(pageTwo, (node) => node.props["aria-label"] === "下一页").props.onClick();
const beforePause = html(retained.render(props));
assert.match(beforePause, /3–4/);
workspacePageVisible = false;
assert.equal(
  retained.render(props),
  null,
  "a plain table releases hidden markup",
);
assert.notEqual(
  table.render(withExpansion),
  null,
  "table renderers with expandable child controls stay mounted",
);
const nativeDetails = {
  ...props,
  columns: [
    {
      key: "activity",
      render: () =>
        jsx("details", {
          open: true,
          children: jsx("summary", { children: "上榜日期或板型明细" }),
        }),
    },
  ],
};
assert.match(
  html(retained.render(nativeDetails)),
  /<details open="">/,
  "custom cells retain native board-tag and activity disclosures on hidden pages",
);
workspacePageVisible = true;
assert.equal(
  html(retained.render(props)),
  beforePause,
  "plain table restores the same sorting and page after hiding",
);

// The grouping component keeps chart navigation separate from expansion and
// never invents a shared entry price or strategy-specific action.
const TableMarker = () => null;
const { groupTrackingStocks, trackingSilentEmptyState, trackingSubstateStats } =
  await helper("./trackingStockGroups.ts");
const panel = harness(stockCode, "TrackingStockTable", {
  Table: TableMarker,
  trackingSilentEmptyState,
});
const roundsA = [
  {
    round_id: "a-one",
    strategy_id: "one",
    entry_price: 10,
    tracking_change_pct: 20,
  },
  {
    round_id: "a-two",
    strategy_id: "two",
    entry_price: 14,
    tracking_change_pct: -10,
  },
];
const roundsB = [{ round_id: "b-one", strategy_id: "three", entry_price: 30 }];
const groups = [
  {
    instrument_id: "600001.SH",
    code: "600001",
    name: "甲股票",
    rounds: roundsA,
    strategy_count: 2,
    round_count: 2,
    strategy_names: ["策略一", "策略二"],
    latest_price: 12,
    today_change_pct: 2,
    valuation_date: "2026-11-13",
    earliest_entry_date: "2026-11-02",
    last_entry_date: "2026-11-11",
    triggered_round_count: 1,
  },
  {
    instrument_id: "600002.SH",
    code: "600002",
    name: "乙股票",
    rounds: roundsB,
    strategy_count: 1,
    round_count: 1,
    strategy_names: ["策略三"],
    latest_price: null,
    today_change_pct: null,
    valuation_date: null,
    quote_reason: "共同报价待核验",
    earliest_entry_date: "2026-11-05",
    last_entry_date: "2026-11-05",
    triggered_round_count: 0,
  },
];
const before = structuredClone(groups),
  roundCalls = [],
  chartCalls = [];
let panelProps = {
  groups,
  businessDate: "2026-11-13",
  hasFilters: false,
  onStockNavigate(id, orderedGroups, clickedGroup) {
    chartCalls.push({ id, orderedGroups, clickedGroup });
  },
  renderRoundTable(rounds, orderedGroups) {
    roundCalls.push({ rounds, orderedGroups });
    return jsx("div", {
      "data-child-rounds": true,
      children: rounds.map((r) => r.round_id).join(","),
    });
  },
};
function parentProps() {
  return find(panel.render(panelProps), (n) => n.type === TableMarker).props;
}
let actualTableProps = parentProps();
assert.equal(actualTableProps.rowKey, "instrument_id");
assert.equal(actualTableProps.pageSize, 20);
assert.equal(actualTableProps.rows, groups);
assert.equal(actualTableProps.onStockNavigate, panelProps.onStockNavigate);
assert.equal(
  actualTableProps.onStock,
  undefined,
  "parent stock navigation supplies the full group rather than an arbitrary strategy round",
);
assert.equal(
  actualTableProps.columns.find((c) => c.key === "name").render,
  undefined,
  "the stock name uses the shared chart-navigation and copy controls",
);
assert.equal(roundCalls.length, 0);
assert.ok(
  !actualTableProps.columns.some((c) =>
    ["tracking_change_pct", "entry_price", "policy", "trading_age"].includes(
      c.key,
    ),
  ),
);
const renderedParents = harness(tableCode, "Table");
tree = renderedParents.render({
  ...actualTableProps,
  rows: [...groups].reverse(),
});
assert.match(html(tree), /当前匹配 2 个策略/);
assert.match(html(tree), /各策略基准与跟踪涨幅见展开明细/);
assert.match(html(tree), /共同报价待核验/);
assert.doesNotMatch(html(tree), /a-one|a-two/);
const chartButton = find(
  stockRow(tree),
  (n) => n.type === "button" && n.props.className === "stock-link",
);
assert.ok(chartButton, "a stock name still opens its chart");
assert.equal(chartButton.props["aria-expanded"], undefined);
chartButton.props.onClick();
stockRow(tree).props.onClick(controlEvent(/\bbutton\b/));
assert.equal(chartCalls.length, 1);
assert.equal(chartCalls[0].id, groups[0].instrument_id);
assert.deepEqual(
  chartCalls[0].orderedGroups,
  groups,
  "stock charts receive all matching groups in the current table sort",
);
assert.equal(chartCalls[0].clickedGroup, groups[0]);
assert.equal(chartCalls[0].clickedGroup.rounds, roundsA);
tree = renderedParents.render(parentProps());
assert.equal(
  stockRow(tree).props["aria-expanded"],
  false,
  "chart navigation and its bubbled click do not expand the stock row",
);
assert.doesNotMatch(html(tree), /data-child-rounds/);
stockRow(tree).props.onClick(plainCellEvent());
actualTableProps = parentProps();
tree = renderedParents.render(actualTableProps);
assert.equal(roundCalls.length, 1);
assert.equal(roundCalls[0].rounds, roundsA);
assert.deepEqual(
  roundCalls[0].orderedGroups.map((g) => g.instrument_id),
  ["600001.SH", "600002.SH"],
);
assert.match(html(tree), /a-one,a-two/);
assert.match(html(tree), /当前匹配 2 个轮次/);
assert.match(html(tree), /入池基准、收益、政策和移出操作分别属于每个策略轮次/);
assert.equal(stockRow(tree).props["aria-expanded"], true);

// A search/strategy filter supplies the matching subset. An already expanded
// parent must show only that subset, never stale children from the last scope.
panelProps = {
  ...panelProps,
  groups: [
    {
      ...groups[0],
      rounds: [roundsA[1]],
      strategy_count: 1,
      round_count: 1,
      strategy_names: ["策略二"],
    },
  ],
  hasFilters: true,
};
tree = renderedParents.render(parentProps());
assert.match(html(tree), /a-two/);
assert.doesNotMatch(html(tree), /a-one/);
assert.equal(roundCalls.at(-1).rounds.length, 1);
stockRow(tree).props.onClick(plainCellEvent());
tree = renderedParents.render(parentProps());
assert.doesNotMatch(html(tree), /data-child-rounds/);
assert.deepEqual(
  groups,
  before,
  "view toggles never mutate round data or policy",
);

// Whole-row expansion keeps controls independent and never applies to the
// sibling detail row. Exercise the row props on the real shared Table so this
// also catches accidentally attaching the handlers to a surrounding tbody.
panel.reset();
renderedParents.reset();
panelProps = { ...panelProps, groups, hasFilters: false };
function renderGroupRows() {
  actualTableProps = parentProps();
  return renderedParents.render(actualTableProps);
}
function stockRow(rendered, id = "600001-SH") {
  const row = find(
    rendered,
    (n) =>
      n.type === "tr" &&
      n.props["aria-controls"] === `tracking-stock-rounds-${id}`,
  );
  assert.ok(row, "the actual parent tr receives stock-specific row props");
  return row;
}
function plainCellEvent() {
  return { target: { closest: () => null } };
}
function controlEvent(selectorPattern) {
  const control = {
    closest(selector) {
      assert.match(selector, selectorPattern);
      return control;
    },
  };
  return { target: control };
}

tree = renderGroupRows();
let row = stockRow(tree);
assert.equal(row.props.className, "tracking-stock-group-row");
assert.equal(row.props.tabIndex, 0);
assert.equal(row.props["aria-expanded"], false);
row.props.onClick(plainCellEvent());
tree = renderGroupRows();
row = stockRow(tree);
assert.equal(row.props["aria-expanded"], true);
assert.match(html(tree), /a-one,a-two/);
const detailRow = find(
  tree,
  (n) => n.type === "tr" && n.props.className === "table-expanded-row",
);
assert.equal(detailRow.props.onClick, undefined);
assert.equal(detailRow.props.onKeyDown, undefined);
assert.equal(detailRow.props.tabIndex, undefined);
row.props.onClick(plainCellEvent());
tree = renderGroupRows();
assert.equal(stockRow(tree).props["aria-expanded"], false);
assert.doesNotMatch(html(tree), /data-child-rounds/);

for (const [control, selectorPattern] of [
  ["chart, copy and expansion buttons", /\bbutton\b/],
  ["links", /(?:^|,\s*)a(?:,|$)/],
  ["inputs", /\binput\b/],
  ["selects", /\bselect\b/],
  ["textareas", /\btextarea\b/],
  ["labels", /\blabel\b/],
  ["custom buttons", /\[role=["']button["']\]/],
  ["custom checkboxes", /\[role=["']checkbox["']\]/],
  ["editable elements", /\[contenteditable\]/],
]) {
  stockRow(tree).props.onClick(controlEvent(selectorPattern));
  tree = renderGroupRows();
  assert.equal(
    stockRow(tree).props["aria-expanded"],
    false,
    `${control} keep their independent action instead of toggling the row`,
  );
}

// An explicit expand button still toggles once even when its click bubbles.
row = stockRow(tree);
const expandButton = find(
  row,
  (n) =>
    n.type === "button" && n.props.className?.includes("tracking-stock-expand"),
);
expandButton.props.onClick();
row.props.onClick(controlEvent(/\bbutton\b/));
tree = renderGroupRows();
assert.equal(stockRow(tree).props["aria-expanded"], true);
row = stockRow(tree);
find(
  row,
  (n) => n.type === "button" && n.props.className === "stock-link",
).props.onClick();
row.props.onClick(controlEvent(/\bbutton\b/));
tree = renderGroupRows();
assert.equal(chartCalls.length, 2);
assert.equal(chartCalls.at(-1).clickedGroup, groups[0]);
assert.equal(
  stockRow(tree).props["aria-expanded"],
  true,
  "opening a chart while expanded does not collapse the details",
);
stockRow(tree).props.onClick(controlEvent(/\bbutton\b/));
tree = renderGroupRows();
assert.equal(
  stockRow(tree).props["aria-expanded"],
  true,
  "copying while expanded does not collapse the details",
);

// Keyboard expansion belongs only to a focused parent row, not its controls.
function keyEvent(key, focusedRow = true) {
  const currentTarget = {};
  const event = {
    key,
    currentTarget,
    target: focusedRow ? currentTarget : {},
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  return event;
}
let keyboardEvent = keyEvent("Enter");
stockRow(tree).props.onKeyDown(keyboardEvent);
tree = renderGroupRows();
assert.equal(stockRow(tree).props["aria-expanded"], false);
assert.equal(keyboardEvent.prevented, true);
keyboardEvent = keyEvent(" ");
stockRow(tree).props.onKeyDown(keyboardEvent);
tree = renderGroupRows();
assert.equal(stockRow(tree).props["aria-expanded"], true);
assert.equal(keyboardEvent.prevented, true);
for (const event of [
  keyEvent("ArrowDown"),
  keyEvent("Enter", false),
  keyEvent(" ", false),
]) {
  stockRow(tree).props.onKeyDown(event);
  tree = renderGroupRows();
  assert.equal(stockRow(tree).props["aria-expanded"], true);
  assert.equal(event.prevented, false);
}
assert.deepEqual(
  groups,
  before,
  "row interactions keep the strategy round data intact",
);

const bulkButton = (caption) =>
  find(
    panel.render(panelProps),
    (node) => node.type === "button" && html(node).includes(caption),
  );
assert.equal(bulkButton("全部收起").props.disabled, false);
bulkButton("全部展开").props.onClick();
assert.equal(bulkButton("全部展开").props.disabled, true);
tree = renderGroupRows();
assert.match(html(tree), /a-one,a-two/);
assert.match(html(tree), /b-one/);

const pagedGroups = harness(tableCode, "Table");
const renderPagedGroups = () =>
  pagedGroups.render({ ...parentProps(), pageSize: 1 });
tree = renderPagedGroups();
assert.doesNotMatch(html(tree), /b-one/);
find(tree, (node) => node.props["aria-label"] === "下一页").props.onClick();
assert.match(html(renderPagedGroups()), /b-one/);

panelProps = { ...panelProps, groups: [groups[1]], hasFilters: true };
tree = renderGroupRows();
stockRow(tree, "600002-SH").props.onClick(plainCellEvent());
assert.doesNotMatch(html(renderGroupRows()), /b-one/);
assert.equal(bulkButton("全部收起").props.disabled, false);
bulkButton("全部收起").props.onClick();
assert.equal(bulkButton("全部收起").props.disabled, true);
panelProps = { ...panelProps, groups, hasFilters: false };
assert.doesNotMatch(html(renderGroupRows()), /data-child-rounds/);

panelProps = { ...panelProps, groups: [groups[1]], hasFilters: true };
bulkButton("全部展开").props.onClick();
panelProps = { ...panelProps, groups, hasFilters: false };
tree = renderGroupRows();
assert.doesNotMatch(html(tree), /a-one,a-two/);
assert.match(html(tree), /b-one/);

const normalRound = { ...roundsA[0], instrument_id: "600001.SH" };
for (const [substate, lower, upper, priceText, emptyTitle] of [
  ["level_watch", 10.9, 10.93, /冻结支撑 10\.90–10\.93 元/, "暂无破位观察轮次"],
  ["resistance_watch", 10.93, 10.93, /冻结压力 10\.93 元/, "暂无压力震荡轮次"],
]) {
  const silent = roundsA.map((item, index) => ({
    ...item,
    instrument_id: "600001.SH",
    tracking_substate: substate,
    silent_watch: {
      zone: { lower, upper },
      remaining_sessions: 15 + index * 2,
    },
  }));
  const stats = trackingSubstateStats([normalRound, ...silent]);
  const grouped = groupTrackingStocks(
    silent,
    undefined,
    substate,
    stats.byStock,
  );
  const tableProps = {
    groups: grouped,
    substate,
    renderRoundTable: (rounds) =>
      rounds.map((round) => round.round_id).join(","),
    onStockNavigate() {},
  };
  const emptyProps = (hasFilters) =>
    find(
      panel.render({ ...tableProps, groups: [], hasFilters }),
      (node) => node.type === TableMarker,
    ).props;
  const empty = emptyProps(false);
  assert.equal(empty.emptyTitle, emptyTitle);
  assert.match(empty.emptyDescription, /盘后增量或手动核对/);
  assert.equal(emptyProps(true).emptyTitle, "没有匹配的跟踪股票");
  panel.reset();
  const silentTable = () =>
    table.render(
      find(panel.render(tableProps), (n) => n.type === TableMarker).props,
    );
  const collapsed = silentTable();
  assert.equal(
    walk(collapsed, (n) => n.props.className === "tracking-stock-group-row")
      .length,
    1,
  );
  assert.match(html(collapsed), /冻结价区 \/ 剩余期限/);
  assert.match(html(collapsed), priceText);
  assert.match(html(collapsed), /剩余 15–17 日.*展开 2 轮/);
  assert.match(html(collapsed), /另有 1 轮正常/);
  assert.doesNotMatch(html(collapsed), /今日提醒轮次|a-one,a-two/);
  stockRow(collapsed).props.onClick(plainCellEvent());
  assert.match(html(silentTable()), /a-one,a-two/);
}
console.log(
  "tracking stock table: parent sorting/pagination, row and keyboard expansion, independent controls, matching-round scope and strategy baseline isolation passed",
);
