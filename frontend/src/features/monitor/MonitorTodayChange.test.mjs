import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const compile = async (path) =>
  ts.transpileModule(
    await fs.readFile(new URL(path, import.meta.url), "utf8"),
    {
      fileName: path,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;

// Exercise the real formatting and sorting implementations, not replacements
// that could hide a red/green reversal, coercion to zero, or rounded sorting.
const visibility = encode(await compile("../../lib/indicatorVisibility.ts"));
const format = encode(
  (await compile("../../lib/format.ts")).replace(
    'from "./indicatorVisibility"',
    `from ${JSON.stringify(visibility)}`,
  ),
);
const source = (await compile("./MonitorTodayChange.tsx"))
  .replace(/^import ["'][^"']+\.css["'];?$/gm, "")
  .replace('from "./MonitorCloseFacts"', `from ${JSON.stringify(encode('export const MonitorCloseBoard = () => null;'))}`)
  .replace('from "../../lib/format"', `from ${JSON.stringify(format)}`)
  .replace(
    'from "react/jsx-runtime"',
    `from ${JSON.stringify(import.meta.resolve("react/jsx-runtime"))}`,
  );
const { MonitorSignalPrice, MonitorTodayChange, monitorTodayChangeColumn: column } = await import(
  encode(source)
);
const { sortTableRows } = await import(
  encode(await compile("../../components/tableSort.ts"))
);
const at = Date.parse("2026-11-16T02:10:04Z");
const render = (row) => renderToStaticMarkup(jsx(MonitorTodayChange, { row }));
const base = {
  instrument_id: "600001.SH",
  today_observed_at_ms: at,
  today_price: 12.5,
  today_quote_reason: null,
  // Historical evidence intentionally disagrees with every current quote.
  latest_price: 99.99,
  change_pct: 88.88,
  last_seen_at_ms: Date.parse("2026-11-16T01:40:00Z"),
};
const publishedClose = { date: "2026-11-16", price: 12.25, change_pct: -4 };
const afterClose = { ...base, today_change_pct: 6.79, close: publishedClose };
assert.match(render(afterClose), /<strong class="down">-4\.00%<\/strong>/);
assert.match(render(afterClose), /10:10:04 盘中 \+6\.79%/);
assert.equal(column.sortValue(afterClose), -4);
const signal = (row) => renderToStaticMarkup(jsx(MonitorSignalPrice, { row, historical: true }));
assert.match(signal({ ...afterClose, today_quote_source: "archived_final_sample", signal_status: "pending" }), /15:00 末档采样.*12\.50.*正式收盘.*12\.25.*后续待核验/);
assert.match(signal(afterClose), /触发报价.*99\.99.*\+88\.88%.*留存采样.*12\.50.*\+6\.79%.*10:10:04.*正式收盘.*12\.25.*-4\.00%/);
const missingClose = signal({ ...afterClose, close: undefined });
assert.equal((missingClose.match(/class="monitor-event-price"/g) || []).length, 3);
assert.match(missingClose, /正式收盘<\/small><strong>—<\/strong><b class="muted">—<\/b>.*待核验/);
const wideQuote = signal({ ...afterClose, latest_price: 239.85, change_pct: 12.13,
  today_price: 196.7, today_change_pct: -8.04 });
assert.match(wideQuote, /触发报价<\/small><strong>239\.85<\/strong><b class="up">\+12\.13%<\/b>/);
assert.match(wideQuote, /留存采样<\/small><strong>196\.70<\/strong><b class="down">-8\.04%<\/b>/);
const missingCloseChange = { ...afterClose, close: { ...publishedClose, change_pct: null } };
assert.match(render(missingCloseChange), /<strong class="muted">—<\/strong>/);
assert.match(signal(missingCloseChange), /正式收盘.*12\.25.*<b class="muted">—<\/b>/);
assert.equal(column.sortValue(missingCloseChange), null, "missing close cannot backfill a stale intraday return");

for (const [value, className, label] of [
  [2.5, "up", "+2.50%"],
  [-3.25, "down", "-3.25%"],
  [0, "muted", "0.00%"],
]) {
  const row = { ...base, today_change_pct: value };
  const original = structuredClone(row);
  const html = render(row);
  assert.ok(
    html.includes(`<strong class="${className}">${label}</strong>`),
    `real format preserves ${value} and its A-share direction class`,
  );
  assert.match(html, /10:10:04 采样/);
  assert.match(html, /采样时间不等于成交时间/);
  assert.doesNotMatch(html, /88\.88|99\.99|09:40:00/);
  assert.deepEqual(row, original, "rendering never rewrites event evidence");
  assert.equal(column.sortValue(row), value);
  assert.equal(renderToStaticMarkup(column.render(88.88, row)), html);
}

const invalidChanges = [
  undefined,
  null,
  "",
  "2.5",
  NaN,
  Infinity,
  -Infinity,
  true,
  false,
  [],
  {},
];
for (const value of invalidChanges) {
  const row = { ...base, today_change_pct: value };
  const html = render(row);
  assert.match(html, /<strong class="muted">—<\/strong>/);
  assert.match(html, /10:10:04 采样待核验/);
  assert.doesNotMatch(html, /88\.88|0\.00%|NaN|Infinity/);
  assert.equal(
    column.sortValue(row),
    null,
    "invalid values cannot sort as text or zero",
  );
}

const reason = "所选日期没有留存的最新盘中采样；不以提醒时点旧值代替";
const restored = {
  ...base,
  today_change_pct: null,
  today_price: null,
  today_observed_at_ms: null,
  today_quote_reason: reason,
};
const restoredHtml = render(restored);
assert.ok(restoredHtml.includes(`title="${reason}"`));
assert.match(restoredHtml, /<strong class="muted">—<\/strong>/);
assert.match(restoredHtml, /暂无当日采样/);
assert.doesNotMatch(restoredHtml, /88\.88|09:40:00|0\.00%/);
const legacyHtml = render({ change_pct: 9.99, latest_price: 100 });
assert.match(legacyHtml, /<strong class="muted">—<\/strong>/);
assert.match(legacyHtml, /暂无当日采样/);
assert.doesNotMatch(legacyHtml, /9\.99%/);

for (const stamp of [
  undefined,
  null,
  0,
  -1,
  String(at),
  NaN,
  Infinity,
  -Infinity,
  at + 0.5,
  Number.MAX_SAFE_INTEGER + 1,
  Number.MAX_SAFE_INTEGER,
  8_640_000_000_000_001,
  true,
  {},
]) {
  const html = render({ ...restored, today_observed_at_ms: stamp });
  assert.match(html, /暂无当日采样/);
  assert.doesNotMatch(html, /Invalid Date|NaN|Infinity|\d{2}:\d{2}:\d{2}/);
}

assert.equal(column.key, "today_change_pct");
assert.equal(column.title, "今日涨幅");
assert.equal(
  column.sortable,
  true,
  "the header remains sortable when every restored quote is unknown",
);
const rows = [
  { id: "missing", change_pct: 100 },
  { id: "small", today_change_pct: 1.001, change_pct: -99 },
  { id: "large", today_change_pct: 1.002, change_pct: -100 },
  { id: "negative", today_change_pct: -2, change_pct: 99 },
  { id: "zero", today_change_pct: 0, change_pct: 88 },
  { id: "equal", today_change_pct: 1.002, change_pct: 0 },
  { id: "nan", today_change_pct: NaN },
  { id: "string", today_change_pct: "10" },
  { id: "infinite", today_change_pct: Infinity },
  { id: "null", today_change_pct: null },
];
const originalRows = structuredClone(rows);
const unknownIds = ["missing", "nan", "string", "infinite", "null"];
const sorted = (order) =>
  sortTableRows(rows, { key: column.key, order }, column.sortValue);
assert.deepEqual(
  sorted("asc").map((row) => row.id),
  ["negative", "zero", "small", "large", "equal", ...unknownIds],
);
assert.deepEqual(
  sorted("desc").map((row) => row.id),
  ["large", "equal", "small", "zero", "negative", ...unknownIds],
);
assert.match(render({ ...base, today_change_pct: 1.001 }), /\+1\.00%/);
assert.match(render({ ...base, today_change_pct: 1.002 }), /\+1\.00%/);
assert.deepEqual(
  rows,
  originalRows,
  "sorting preserves event values and source order",
);

const pageRows = Array.from({ length: 45 }, (_, index) => ({
  id: index,
  today_change_pct: index === 4 ? null : index - 20,
  change_pct: 100 - index,
}));
const page = sortTableRows(
  pageRows,
  { key: column.key, order: "desc" },
  column.sortValue,
).slice(0, 20);
assert.equal(
  page[0].id,
  44,
  "today's full result is sorted before a page is selected",
);
assert.equal(page.at(-1).id, 25);

console.log(
  "Monitor today change: real positive/red, negative/green and zero formatting, unknown and invalid quote/time handling, restored/legacy evidence separation, finite raw sorting with unknown-last both ways and pagination passed",
);
