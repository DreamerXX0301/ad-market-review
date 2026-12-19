// In-memory synthetic snapshot. Render the actual sheets, tables and stock controls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "rank-sheet-fixture",
      enforce: "pre",
      load(id) {
        // The live watchlist store subscribes to browser state and has no SSR snapshot.
        if (id.endsWith("/watchlist/watchlistStore.ts"))
          return `
            export const useWatchlistMembership = () => ({ ids: new Set(), loaded: true });
            export const addWatchlistItem = () => { throw new Error("read only"); };
            export const removeWatchlistItem = addWatchlistItem;
          `;
        if (id === entry)
          return [
            'export * from "./DeskRankSheets"',
            'export { CloseFeedback, CloseFive } from "./DeskCloseFeedback"',
            'export * from "../../components/stockNavigation"',
          ].join("\n");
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
  .find((piece) => piece.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const ui = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const date = "2025-03-27",
  previous = "2025-03-26",
  snapshot = "fixture-only";
const base = { date, snapshot_id: snapshot };
const rows = Array.from({ length: 23 }, (_, i) => ({
  ...base,
  instrument_id: String(900101 + i) + ".SH",
  name: "合成股" + (i + 1),
  previous_board_date: previous,
  previous_board_count: i === 22 ? 1 : 2,
  change_pct: i ? i : null,
  close: 10,
  amount: 1000000 - i,
  open_times: i + 1,
  seal_money: (i + 1) * 10000,
}));
const stale = [
  { ...rows[0], date: previous },
  { ...rows[1], snapshot_id: "other" },
  { ...rows[2], previous_board_date: date },
];
const data = {
  ...base,
  feedback: [...stale, ...rows.slice(0, 22)],
  first_board_feedback: [rows[22]],
  divergence: rows.slice(0, 5).reverse(),
  seal_funds_top5: rows.slice(5, 10).reverse(),
  top_amount: rows.slice(0, 10),
  top_amount_activity: { window_end: date, expected_days: 7 },
};
const noop = () => {};
const props = {
  date,
  data,
  onStock: noop,
  open: noop,
  close: noop,
  retry: noop,
  set: noop,
  error: "",
  mode: "amount",
};
const render = (C, p) => renderToStaticMarkup(createElement(C, p));
const sheet = (key, input = data) =>
  render(ui.RankSheet, { ...props, sheet: key, data: input });
const charts = (html) =>
  [...html.matchAll(/aria-label="(合成股\d+) 完整 K 线"/g)].map(
    ([, name]) => name,
  );

test("贴卡边的反馈按钮将整条公共焦点线留在按钮内", () => {
  const css = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const width = css("./Prototype.css").match(
    /\.ui-view button:focus-visible[^{]*\{[^}]*?outline:\s*(\d+)px/,
  );
  const offset = css("./DeskRanks.css").match(
    /\.ui-ranks \.ebeam:focus-visible\s*\{[^}]*?outline-offset:\s*(-?\d+)px/,
  );
  assert(width && offset);
  assert(Number(width[1]) > 0 && Number(width[1]) + Number(offset[1]) <= 0);
});

test("键盘定位表头时避开固定股票列和底栏，鼠标聚焦不移位", () => {
  const { onFocus } = ui.RankSheet({ ...props, sheet: "brokenFive" }).props
    .children.props;
  const box = (rect) => ({ getBoundingClientRect: () => rect });
  const body = {
    ...box({ top: 30 }),
    querySelector: () => box({ top: 300 }),
    scrollTop: 50,
  };
  const table = {
    ...box({ left: 20 }),
    clientWidth: 320,
    scrollWidth: 600,
    scrollLeft: 100,
  };
  const cell = {
    parentElement: { firstElementChild: box({ right: 140 }) },
    closest: () => table,
  };
  function focus(left, top, keyboard = true) {
    onFocus({
      currentTarget: body,
      target: {
        ...box({ left, right: left + 80, top, bottom: top + 30, height: 30 }),
        closest: (selector) => (selector === "th, td" ? cell : null),
        matches: () => keyboard,
      },
    });
    return [table.scrollLeft, body.scrollTop];
  }
  assert.deepEqual(focus(120, 280, false), [100, 50]);
  const [left, down] = focus(120, 280);
  assert(left <= 75 && down >= 65);
  assert.deepEqual(focus(170, 80), [left, down]);
  const [right, up] = focus(270, 20);
  assert(right >= left + 15 && up <= down - 15);
});

test("反馈卡和活跃入口分别打开对应面板，前五摘要不展示错日或异代际的首行", () => {
  const opened = [];
  const tree = ui.LimitStrip({ data, date, open: (key) => opened.push(key) });
  function visit(nodes) {
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      if (node.type === "button") node.props.onClick();
      visit(node.props.children);
    });
  }
  visit(tree);
  assert.deepEqual(opened, [
    "active",
    "feedback",
    "broken",
    "brokenFive",
    "sealFive",
  ]);
  assert.match(render(ui.LimitStrip, props), /昨首板与连板 23 只 · 已知 22 只/);
  const wrong = render(ui.LimitStrip, {
    ...props,
    data: { ...data, divergence: stale, seal_funds_top5: stale },
  });
  assert.doesNotMatch(wrong, /合成股/);
  assert.match(wrong, /未核 · 单次快照/);
});

test("只有已绑定的明细提供完整图，昨日首板只参与概览，缺档不补股票", () => {
  const feedback = sheet("feedback");
  assert.match(feedback, /昨日二板及以上 · 22 只/);
  assert.equal(charts(feedback).length, 20);
  assert.doesNotMatch(feedback, /合成股23/);
  assert.match(feedback, /class="s-name"/);
  assert.deepEqual(
    charts(sheet("brokenFive")),
    data.divergence.map((r) => r.name),
  );
  assert.deepEqual(
    charts(sheet("sealFive")),
    data.seal_funds_top5.map((r) => r.name),
  );
  const broken = sheet("broken");
  assert.match(broken, /所选日没有可核对的炸板档案/);
  assert.match(broken, /炸板池前五/);
  assert.deepEqual(charts(broken), []);
  for (const key of ["feedback", "brokenFive", "sealFive"]) {
    assert.deepEqual(
      charts(
        sheet(key, {
          ...data,
          feedback: stale,
          divergence: stale,
          seal_funds_top5: stale,
        }),
      ),
      [],
    );
  }
});

test("成交额前十可从折叠行看图，原名次、个股入口与待核仍在，错窗不出入口", () => {
  const active = sheet("active");
  assert.deepEqual(
    charts(active),
    data.top_amount.map((r) => r.name),
  );
  assert.match(active, /查看名次/);
  assert.match(active, /待核/);
  assert.match(active, /看个股/);
  const summaries = [...active.matchAll(/<summary>(.*?)<\/summary>/gs)];
  assert.equal(summaries.length, 10);
  for (const [, contents] of summaries)
    assert.doesNotMatch(contents, /rank-chart/);
  assert.deepEqual(
    charts(sheet("ranking")),
    data.top_amount.map((r) => r.name),
  );
  const wrong = sheet("active", {
    ...data,
    top_amount_activity: { window_end: previous, expected_days: 7 },
  });
  assert.match(wrong, /当前窗口与所选收盘日不匹配/);
  assert.deepEqual(charts(wrong), []);
});

test("股名资料和完整图都跳过无法核验的代码与指数，保留原行说明", () => {
  const items = [
    rows[0],
    { ...rows[1], instrument_id: "待核" },
    { ...rows[2], instrument_id: "000001.SH" },
    { ...rows[3], kind: "index" },
    rows[4],
  ];
  const html = sheet("brokenFive", { ...data, divergence: items });
  assert.equal((html.match(/class="s-name"/g) || []).length, 2);
  assert.match(html, /合成股2/);
  assert.deepEqual(charts(html).sort(), [rows[0].name, rows[4].name]);
  const dialog = ui.RankSheet({ ...props, sheet: "brokenFive" });
  const [body] = Children.toArray(dialog.props.children.props.children);
  const { StockCell } = body.props.children.props;
  const controls = StockCell({
    date,
    label: "炸板池前五",
    row: rows[0],
    rows: items,
    onStock: noop,
  });
  const [name] = Children.toArray(controls.props.children);
  assert.deepEqual(name.props.rows, [rows[0], rows[4]]);
});

test("开图按当前顺序去重，跨页换股回到来源收盘日，首尾不循环", () => {
  const calls = [];
  const ordered = rows.slice(0, 22).reverse();
  const input = {
    date,
    label: "昨日连板反馈",
    row: ordered[19],
    rows: [
      ...stale,
      { ...rows[0], instrument_id: "000001.SH" },
      ...ordered,
      ordered[3],
    ],
    onStock: (...args) => calls.push(args),
  };
  const action = ui.RankChart(input);
  assert.equal(calls.length, 0);
  action.props.onClick();
  assert.equal(calls.length, 1);
  const [id, nav] = calls[0];
  assert.equal(id, ordered[19].instrument_id);
  assert.equal(nav.entry, "chart");
  assert.equal(nav.source, "market");
  assert.equal(nav.asOf, date);
  assert.equal(nav.maxChartDate, date);
  assert.deepEqual(
    nav.items.map((r) => r.id),
    ordered.map((r) => r.instrument_id),
  );
  assert.deepEqual(
    ui.stockChartDates([previous, date, "2025-03-28"], nav, id),
    [previous, date],
  );
  const open = ui.stockSelectionForOpen(id, nav);
  const next = ui.stepStockSelection({ ...open, asOf: previous }, 1);
  assert.equal(next.id, ordered[20].instrument_id);
  assert.equal(next.asOf, date);
  const last = ui.stepStockSelection(next, 1);
  assert.equal(ui.stepStockSelection(last, 1), last);
  const first = ui.selectStockNavigationItem(last, ordered[0].instrument_id);
  assert.equal(ui.stepStockSelection(first, -1), first);
  for (const change of [
    { instrument_id: "" },
    { instrument_id: "000001.SH" },
    { instrument_id: "待核" },
    { date: previous },
    { snapshot_id: null },
  ])
    assert.equal(
      ui.RankChart({ ...input, row: { ...input.row, ...change } }),
      null,
    );
});

test("市场情绪不传单元格插槽时，保持原名称与查看路径", () => {
  for (const html of [
    render(ui.CloseFeedback, props),
    render(ui.CloseFive, { ...props, which: "seal" }),
    render(ui.CloseFive, { ...props, which: "broken" }),
  ]) {
    assert.match(html, /class="s-name"/);
    assert.deepEqual(charts(html), []);
  }
});
