import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./StrategyZoneWatch.tsx", import.meta.url),
      "utf8",
    ),
    {
      fileName: "StrategyZoneWatch.tsx",
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  )
  .outputText.replace('import "./StrategyZoneWatch.css";', "")
  .replace(
    'from "react/jsx-runtime"',
    `from ${JSON.stringify(import.meta.resolve("react/jsx-runtime"))}`,
  );
const {
  default: ZoneWatch,
  defaultZoneWatchFilter,
  strategyZoneWatch,
  ZoneWatchAnnualLimitEvidence,
  ZoneWatchEvidence,
  zoneWatchTableRows,
} = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

const date = "2026-12-01";
const rows = [
  { instrument_id: "600410.SH", name: "华胜天成", code: "600410" },
  { instrument_id: "000002.SZ", name: "优先二" },
  { instrument_id: "000003.SZ", name: "优先三" },
  { instrument_id: "000004.SZ", name: "折叠标的" },
  { instrument_id: "000005.SZ", name: "原明细里保留的候选" },
];
const item = (index, reason = "日高触及事前价区后，收盘退回下沿下方") => ({
  instrument_id: rows[index].instrument_id,
  rank: index + 1,
  reason,
  observe: "关注 15.22–15.33 元的价区",
  confirm: "收盘重新站上 15.33 元",
  invalidate: "收盘跌破 15.22 元",
  zone: { lower_price: 15.22, upper_price: 15.33 },
});
const run = {
  business_date: date,
  zone_watch: {
    version: "horizontal-zone-watch-v1",
    priority_limit: 3,
    business_date: date,
    ranking_validation: "unverified",
    year_limit_up: {
      minimum_count: 3,
      start_date: "2026-01-05",
      end_date: date,
      items: [
        {
          instrument_id: rows[0].instrument_id,
          confirmed_count: 1,
          state: "below_threshold",
        },
        {
          instrument_id: rows[1].instrument_id,
          confirmed_count: 3,
          state: "qualified",
        },
        {
          instrument_id: rows[2].instrument_id,
          confirmed_count: 1,
          state: "unknown",
        },
        {
          instrument_id: rows[3].instrument_id,
          confirmed_count: 4,
          state: "qualified",
        },
        {
          instrument_id: rows[4].instrument_id,
          confirmed_count: 3,
          state: "qualified",
        },
      ],
    },
    branches: [
      {
        key: "resistance_rejection",
        label: "触压回落",
        items: [item(3), item(1), item(0), item(2)],
      },
      {
        key: "support_test",
        label: "缩量回踩",
        items: [item(0, "缩量回踩后收在支撑区上沿"), item(3)],
      },
      { key: "resistance_breakout", label: "站上压力区", items: [] },
    ],
  },
};

assert.equal(strategyZoneWatch({ business_date: date }, rows), null);
assert.equal(
  strategyZoneWatch({ ...run, business_date: "2026-11-30" }, rows),
  null,
);
const before = JSON.stringify(run);
const watch = strategyZoneWatch(run, rows);
assert.equal(JSON.stringify(run), before);
assert.equal(zoneWatchTableRows(rows, watch, defaultZoneWatchFilter), rows);
assert.equal(zoneWatchTableRows(rows, null, defaultZoneWatchFilter), rows);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, {
    ...defaultZoneWatchFilter,
    branch: "resistance_rejection",
  }),
  rows.slice(0, 4),
);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, {
    ...defaultZoneWatchFilter,
    branch: "resistance_rejection",
    priorityOnly: true,
  }),
  rows.slice(0, 3),
);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, {
    ...defaultZoneWatchFilter,
    priorityOnly: true,
  }),
  rows.slice(0, 4),
);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, {
    ...defaultZoneWatchFilter,
    branch: "resistance_breakout",
  }),
  [],
);
const annualFilter = { ...defaultZoneWatchFilter, annualLimitOnly: true };
assert.deepEqual(zoneWatchTableRows(rows, watch, annualFilter), [
  rows[1],
  rows[3],
  rows[4],
]);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, {
    ...annualFilter,
    branch: "resistance_rejection",
    priorityOnly: true,
  }),
  [rows[1], rows[3]],
  "the fourth-ranked eligible stock remains after filtering before taking the first three",
);
assert.deepEqual(
  zoneWatchTableRows(rows, watch, { ...annualFilter, priorityOnly: true }),
  [rows[1], rows[3]],
  "a stock eligible in two shapes is still one table row",
);
const withoutProof = strategyZoneWatch(
  {
    ...run,
    zone_watch: { ...run.zone_watch, year_limit_up: undefined },
  },
  rows,
);
assert.equal(zoneWatchTableRows(rows, withoutProof, annualFilter), rows);

const html = renderToStaticMarkup(
  createElement(ZoneWatch, {
    watch,
    filter: defaultZoneWatchFilter,
    onFilter() {
      throw new Error("render must not change the filters");
    },
  }),
);
assert.match(html, /selected="">全部形态/);
assert.match(html, /触压回落（4）/);
assert.match(html, /缩量回踩（2）/);
assert.match(html, /站上压力区（0）/);
assert.match(html, /只看各类前 3 只/);
assert.match(html, /只看年内收盘涨停至少 3 次/);
assert.match(html, /全部形态 3 只达标 · 1 只未达标 · 1 只待核验/);
assert.doesNotMatch(html, /checked=|华胜天成|观察 15/);

const annualHtml = renderToStaticMarkup(
  createElement(ZoneWatch, { watch, filter: annualFilter, onFilter() {} }),
);
assert.match(annualHtml, /触压回落（2）/);
assert.match(annualHtml, /缩量回踩（1）/);
assert.equal((annualHtml.match(/checked=/g) || []).length, 1);
assert.doesNotMatch(
  renderToStaticMarkup(
    createElement(ZoneWatch, {
      watch: withoutProof,
      filter: annualFilter,
      onFilter() {},
    }),
  ),
  /年内收盘涨停/,
);

function annualEvidence(index) {
  return renderToStaticMarkup(
    createElement(ZoneWatchAnnualLimitEvidence, {
      watch,
      instrumentId: rows[index].instrument_id,
    }),
  );
}
assert.match(annualEvidence(0), /已核验 1 次 · 未达到 3 次/);
assert.match(annualEvidence(1), /已核验 3 次 · 满足至少 3 次的条件/);
assert.match(annualEvidence(2), /已核验 1 次 · 是否达到 3 次待核验/);
assert.match(annualEvidence(2), /2026-01-05 至 2026-12-01/);

const evidence = renderToStaticMarkup(
  createElement(ZoneWatchEvidence, {
    notes: watch.notes.get(rows[0].instrument_id),
  }),
);
assert.match(evidence, /触压回落.*缩量回踩/);
assert.match(evidence, /价区 15\.22–15\.33 元/);
assert.match(evidence, /<dt>观察<\/dt><dd>关注 15.22–15.33 元的价区<\/dd>/);
assert.match(evidence, /<dt>确认<\/dt><dd>收盘重新站上 15\.33 元<\/dd>/);
assert.match(evidence, /<dt>失效<\/dt><dd>收盘跌破 15\.22 元<\/dd>/);
