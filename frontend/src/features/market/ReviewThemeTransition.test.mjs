// Synthetic points and stocks only. Check the rendered evidence after binding to the selection.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
const built = await build({
  configFile: false,
  root: new URL("../../../", import.meta.url).pathname,
  logLevel: "silent",
  build: {
    write: false,
    ssr: new URL("./ReviewThemeTransition.tsx", import.meta.url).pathname,
    minify: false,
  },
});
const source = built.output
  .find((x) => x.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, name) =>
      "from " + JSON.stringify(pathToFileURL(require.resolve(name)).href),
  );
const { ThemeTransition, ThemeComparison } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const point = (n, slot = "close") => ({
  date: "2026-11-0" + n,
  snapshot_id: "test-" + n + "-" + slot,
  slot,
  available_at:
    "2026-11-0" +
    n +
    "T" +
    (slot === "close" ? "17:01" : "10:32") +
    ":00+08:00",
});
const points = [2, 3, 4, 5, 6].map((n) => point(n));
const stock = (name, height, branch = "甲") => ({
  instrument_id: "fixture-" + name,
  name,
  height,
  branch,
});
const day = (sealed, highest, leaders) => ({
  sealed,
  highest,
  partial: false,
  promoted: 1,
  top_count: leaders.length,
  leaders,
});
const left = day(4, 5, [stock("旧高", 5)]);
const at = day(3, 5, [stock("换高", 5)]);
const check = {
  date: points[3].date,
  state: "verified",
  high: 0,
  peers: 0,
  same: null,
  examples: [],
};
const event = {
  kind: "within",
  date: points[2].date,
  held: 0,
  prior: stock("换高", 4),
  checks: [check],
};
const after = day(3, 1, [stock("首板", 1)]);
const item = {
  key: "group",
  days: [left, left, at, after],
  transition: { key: "group", point: points[3], events: [event] },
};
const context = { points: points.slice(0, 4), items: [item] };
const review = (subject = item, history = context) =>
  renderToStaticMarkup(
    createElement(ThemeTransition, {
      item: subject,
      history,
      onStock: () => {},
    }),
  );
const change = (patch) =>
  review({
    ...item,
    transition: { ...item.transition, events: [{ ...event, ...patch }] },
  });
assert.match(
  review(),
  /分歧跟踪.*同支换高.*换高 5 板.*原名单全未续.*追平原高.*换高后未续/,
);
assert.doesNotMatch(review(), /核换高股能否续板|候补龙头|0\/0|已确认龙头/);
const recovery = {
  total: 1,
  first: 1,
  second: 0,
  missing: 0,
  outside: 0,
  examples: [{ ...stock("旧高", 1), break_pct: -6.12 }],
};
assert.match(
  change({ checks: [{ ...check, recovery }] }),
  /原名单全未续.*旧高 原高再封.*旧高.*首板.*-6.12%.*不接回原连板/,
);
for (const invalid of [
  { total: 2 },
  { first: 0, second: 1 },
  { missing: 1 },
  { examples: [{ ...stock("换高", 1), break_pct: 0 }] },
]) {
  assert.equal(
    change({ checks: [{ ...check, recovery: { ...recovery, ...invalid } }] }),
    "",
  );
}
for (const field of ["date", "slot", "available_at", "snapshot_id"]) {
  assert.equal(
    review({
      ...item,
      transition: {
        ...item.transition,
        point: { ...points[3], [field]: "wrong" },
      },
    }),
    "",
  );
}
for (const bad of [
  null,
  {},
  { ...check, peers: 3 },
  { ...check, high: 1 },
  { ...check, examples: [null] },
  { ...check, state: "pending" },
  { ...check, date: points[4].date },
]) {
  assert.equal(change({ checks: [bad] }), "");
}
assert.equal(change({ kind: "across" }), "");
assert.equal(change({ prior: stock("换高", 3) }), "");
assert.equal(change({ checks: [] }), "");
assert.equal(change({ kind: "hold", held: 1, prior: null }), "");
const partial = change({
  checks: [{ state: "unknown", date: points[3].date, reason: "报价待核" }],
});
assert.match(partial, /报价待核.*不能据此判定断板/);
assert.doesNotMatch(partial, /换高后未续/);
const live = point(5, "1030");
const liveContext = { ...context, points: [...points.slice(0, 3), live] };
const liveItem = { ...item, transition: { ...item.transition, point: live } };
assert.equal(review(liveItem, liveContext), "");
const pending = { ...event, checks: [{ date: live.date, state: "pending" }] };
const actual = review(
  { ...liveItem, transition: { ...liveItem.transition, events: [pending] } },
  liveContext,
);
assert.match(actual, /待本日收盘.*盘中暂封不计入收盘结果/);

const split = {
  ...event,
  kind: "split",
  prior: null,
  held: 1,
  checks: [{ ...check, high: 1, same: 0, examples: [stock("换高", 6)] }],
};
const prior = day(5, 4, [stock("换高", 4), stock("掉队", 4)]);
const divided = {
  ...item,
  days: [left, prior, at, day(1, 6, [stock("换高", 6)])],
  transition: { ...item.transition, events: [split] },
};
assert.match(
  review(divided),
  /并列分化.*只剩高标晋级.*掉队.*不算低位卡位.*穿越线索/,
);
assert.equal(
  review({
    ...divided,
    transition: {
      ...divided.transition,
      events: [
        {
          ...split,
          checks: [{ ...split.checks[0], examples: [stock("无关", 6)] }],
        },
      ],
    },
  }),
  "",
);

const level = (sealed, highest) => ({ sealed, highest });
const original = {
  key: "original",
  name: "原题材",
  before: level(6, 4),
  at: level(2, 2),
};
const rising = {
  key: "rise",
  name: "对照题材",
  before: level(2, 2),
  at: level(4, 3),
};
const first = {
  date: points[3].date,
  state: "verified",
  old: level(1, 1),
  rising: level(4, 4),
  excluded: 0,
  kept: 2,
  peers: 1,
  other: 1,
  supported: true,
  result: "new",
};
const second = {
  ...first,
  date: points[4].date,
  result: "shift",
  kept: 1,
  peers: 0,
  other: 1,
  rising: level(3, 5),
};
const pair = {
  date: points[2].date,
  old: original,
  rising,
  excluded: 0,
  earlier: false,
  checks: [first, second],
};
function compare(patch, root = {}) {
  const history = {
    points,
    items: [],
    comparison: { point: points[4], events: [{ ...pair, ...patch }], ...root },
  };
  return renderToStaticMarkup(
    createElement(ThemeComparison, { history, item, change: () => {} }),
  );
}
assert.match(
  compare({}),
  /新旧对照.*原题材 与 对照题材.*连续两日有切换旁证.*另有 1 只后来加入/,
);
assert.match(
  compare({ earlier: true, checks: [first, { ...second, result: "return" }] }),
  /回流有支撑/,
);
for (const patch of [
  { earlier: true },
  { earlier: null },
  { excluded: 2 },
  { old: rising },
  { old: null },
  { checks: [first] },
  { checks: [null, second] },
  { checks: [{ ...first, kept: 0 }, second] },
  { checks: [first, { ...second, other: 0 }] },
  { checks: [first, { ...second, supported: false }] },
  { checks: [{ ...first, result: "both", old: level(3, 3) }, second] },
  {
    checks: [
      { state: "unknown", date: first.date, reason: "归因变化" },
      second,
    ],
  },
]) {
  assert.equal(compare(patch), "");
}
assert.equal(compare({}, { point: points[3] }), "");
console.log("分歧与新旧对照的身份、连续性、反例和显示检查通过");
