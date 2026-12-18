import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

// Compile the production selectors in memory, with no market service or writable database.
const result = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    minify: false,
    ssr: fileURLToPath(new URL("DeskLadderModel.ts", import.meta.url)),
  },
});
const code = result.output.find((chunk) => chunk.isEntry).code;
const {
  confirmedStocks,
  ladderDirections,
  ladderLabels,
  orderLadder,
  ladderHeads,
  ladderFields,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const date = "2026-05-12",
  snapshot = "unit-1",
  earlier = "2026-04-30";
const base = {
  date,
  snapshot_id: snapshot,
  limit_up_state: true,
  board_count: 1,
};
const topic = {
  topic_id: "source-a:1",
  name: "明示概念",
  kind: "concept",
  observed_date: earlier,
};
const alt = { ...topic, topic_id: "source-b:1" };
const sector = {
  ...topic,
  kind: "industry",
  topic_id: "source-a:2",
  name: "完整行业名称",
};
const other = { ...topic, topic_id: "source-a:3", name: "其他关联" };
const broad = { ...topic, topic_id: "source-a:4", name: "融资融券" };
const row = {
  ...base,
  instrument_id: "alpha",
  board_count: 3,
  name: "甲",
  topics: [broad, other, sector, topic, topic],
  reason: "明示概念＋未经归类的原文",
  limit_up_reason: "其他关联",
};
const next = {
  ...row,
  instrument_id: "beta",
  board_count: null,
  topics: [topic, sector],
  reason: "—",
};
const unknown = { ...row, instrument_id: "gamma", topics: [alt], reason: null };
const mixed = [
  row,
  next,
  unknown,
  { ...row, date: earlier },
  { ...row, snapshot_id: "other" },
  { ...row, limit_up_state: null },
  { ...row, instrument_id: "duplicate" },
  { ...row, instrument_id: "duplicate" },
  {
    ...row,
    instrument_id: "delta",
    topics: [
      { ...topic, observed_date: "2026-05-13" },
      { ...alt, snapshot_id: "other" },
      { ...other, date: earlier },
      { ...sector, observed_date: "2026-04-31" },
    ],
  },
];
const previous = {
  ...base,
  instrument_id: "000001.SZ",
  previous_board_count: 9,
  board_presentation: {
    version: "dated-stock-board-presentation-v1",
    date,
    snapshot_id: snapshot,
    instrument_id: "000001.SZ",
    previous_height: {
      value: 2,
      label: "2连板",
      state: "confirmed",
      source_date: "2026-05-11",
    },
  },
};
const coverage = { rebound: { date, previous_date: "2026-05-11" } };
assert.equal(
  confirmedStocks([previous], date, snapshot, coverage)[0].previous_board_count,
  2,
);
assert.equal(
  confirmedStocks([previous], date, snapshot)[0].previous_board_count,
  null,
);
assert.equal(
  confirmedStocks([previous], date, snapshot, {
    ...coverage,
    failed: { date, previous_date: earlier },
  })[0].previous_board_count,
  null,
);
assert.equal(
  confirmedStocks(
    [
      {
        ...previous,
        board_presentation: { ...previous.board_presentation, date: earlier },
      },
    ],
    date,
    snapshot,
    coverage,
  )[0].previous_board_count,
  null,
);
const original = structuredClone(mixed);
const stocks = confirmedStocks(mixed, date, snapshot);
assert.deepEqual(
  stocks.map((r) => r.instrument_id),
  ["alpha", "beta", "gamma", "delta"],
);
assert.deepEqual(stocks.at(-1).topics, []);
assert.deepEqual(
  ladderLabels(stocks[0]).shown.map((t) => t.name),
  ["完整行业名称", "明示概念"],
);
assert.deepEqual(
  ladderLabels(stocks[0], other).shown.map((t) => t.name),
  ["完整行业名称", "明示概念"],
);
assert.deepEqual(
  ladderLabels(stocks[0]).others.map((t) => t.name),
  ["其他关联", "融资融券"],
);
assert.equal(ladderLabels(stocks[0]).reason, row.reason);
assert.equal(ladderLabels(stocks[1]).reason, null);
assert.equal(
  ladderLabels(stocks[2]).reason,
  null,
  "a membership tag cannot be promoted to a cause",
);
const theme = (t) => ({
  ...t,
  membership_observed_date: earlier,
  complete: true,
  limit_up_count: 1,
});
const themes = [
  {
    ...theme(topic),
    limit_up_count: null,
    limit_up_observed_count: 2,
    complete: false,
  },
  theme(alt),
  { ...theme(other), kind: "industry" },
  { ...theme(sector), membership_observed_date: "2026-05-01" },
];
const directions = ladderDirections(stocks, themes, date, snapshot);
assert.equal(
  directions.length,
  2,
  "same name with another topic ID never merges",
);
assert.deepEqual(
  directions.map((d) => [d.count, d.high, d.exact, d.heightExact]),
  [
    [2, 3, false, false],
    [1, 3, true, true],
  ],
);
assert.deepEqual(
  directions[0].groups.map((g) => g.height),
  [3, null],
  "missing height is never a first board",
);
assert.equal(
  ladderDirections(stocks, [theme(topic), theme(topic)], date, snapshot).length,
  0,
);
assert.equal(
  ladderDirections(
    stocks,
    [{ ...theme(topic), snapshot_id: "other" }],
    date,
    snapshot,
  ).length,
  0,
);
assert.equal(
  ladderDirections(
    stocks,
    [{ ...theme(topic), limit_up_count: 2 }],
    date,
    snapshot,
  )[0].heightExact,
  false,
);
assert.deepEqual(
  mixed,
  original,
  "reading, grouping and sorting are immutable",
);
const pool = Array.from({ length: 42 }, (_, i) => ({
  ...base,
  board_count: i < 3 ? 4 : 1,
  amount: i === 6 ? null : i,
  change_pct: i === 41 ? 19.99 : i / 5,
  close: i === 3 ? null : 100 - i,
  first_limit_time: i === 8 ? null : "09:" + (i + 10) + ":00",
  instrument_id: String(i),
}));
const groupSort = { key: "amount", order: "desc" };
const ordered = (label, direction, level = "all") =>
  orderLadder(pool, level, groupSort, {
    column: ladderHeads.indexOf(label),
    direction,
  });
assert.equal(ladderFields().length, ladderHeads.length);
assert.equal(ladderFields().filter(Boolean).length, 9);
assert.equal(
  orderLadder(
    pool,
    "all",
    groupSort,
    { column: 8, direction: "desc" },
    ladderFields(new Set(["41"])),
  )[0].instrument_id,
  "41",
);
assert.equal(
  ladderFields()[8](pool[0]),
  null,
  "unread watchlist membership remains unknown",
);
assert.equal(
  orderLadder(pool, "all", groupSort)[0].amount,
  2,
  "group mode keeps heights separate",
);
assert.equal(
  ordered("成交额", "desc")[0].amount,
  41,
  "header compares the whole result before paging",
);
assert.equal(ordered("成交额", "desc", "4")[0].amount, 2);
assert.equal(ordered("涨跌幅", "desc")[0].change_pct, 19.99);
assert.equal(ordered("收盘价", "asc")[0].close, 59);
for (const direction of ["asc", "desc"]) {
  assert.equal(ordered("成交额", direction).at(-1).amount, null);
  assert.equal(ordered("收盘价", direction).at(-1).close, null);
  assert.equal(ordered("首次封板", direction).at(-1).first_limit_time, null);
}
assert.equal(pool[0].amount, 0);

// The sticky footer must use its own scrollport's gutter in both layers.
const ladder = await readFile(
  new URL("DeskLadder.tsx", import.meta.url),
  "utf8",
);
const css = (
  await readFile(new URL("DeskLadder.css", import.meta.url), "utf8")
).replaceAll(/\s/g, "");
assert.match(ladder, /ui-board-evidence">\s*<BoardEvidence/);
const dialogs = ".modal-body:is(.ui-dayclass,.ui-board-evidence)";
assert.ok(
  css.includes(
    dialogs + "{--ladder-gutter:22px;padding-inline:var(--ladder-gutter)",
  ),
);
assert.ok(css.includes(dialogs + "{--ladder-gutter:16px;"));
assert.ok(
  css.includes(
    dialogs + ">.ui-actions::after{inset-inline:calc(-1*var(--ladder-gutter))",
  ),
);
console.log(
  "DeskLadder dated directions, source attribution and whole-list header sorting passed",
);
