import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
const entry = fileURLToPath(import.meta.url);
const result = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  plugins: [
    {
      name: "review-evaluation",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return 'export {default as Learning} from "./ReviewLearning.tsx"; export {default as Forecast} from "./ReviewForecast.tsx";';
      },
    },
  ],
  build: { write: false, ssr: entry, minify: false },
});
const code = result.output
  .find((o) => o.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) =>
      `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
  );
const { Learning, Forecast } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const date = "2026-11-09";
const render = (view, data) =>
  renderToStaticMarkup(createElement(view, { data, date }));
const score = (correct, true_positive, false_positive, false_negative) => ({
  correct,
  true_positive,
  false_positive,
  false_negative,
});
const checks = Object.fromEntries(
  ["dropped_met", "risk", "team_loss", "early_switch"].map((k) => [
    k,
    { count: 0, known: 0 },
  ]),
);
const stats = {
  days: 2,
  empty_days: 0,
  unknown_days: 0,
  total: 4,
  scored: 4,
  met: 1,
  scored_days: 2,
  pending: 0,
  unknown: 0,
  unpredicted: 0,
  changed: 3,
  insufficient: true,
  checks,
  switch_unverified: 0,
  baseline: score(1, 1, 3, 0),
  candidate: score(2, 0, 1, 1),
  always_negative: score(3, 0, 0, 1),
};
const learning = (changes) =>
  render(Learning, {
    as_of: date,
    min_days: 20,
    min_prior: 5,
    lookback: 20,
    daily: [],
    windows: [
      {
        size: 20,
        start: "2026-11-06",
        days: 2,
        live: { days: 0 },
        replay: { ...stats, ...changes },
      },
    ],
  });
const summary = learning({});
assert.match(summary, /候选比原判断多对 1 条，仍未超过「全部判不延续」/);
assert.match(summary, /无可评样本/);
assert.match(
  summary,
  /候选判对 2 \/ 4 条.*实际延续 1 条，候选找回 0 条.*漏掉 1 条/,
);
assert.match(summary, /总体正确率.*延续找回率/);
assert.match(summary, /至少 5 条记录.*超过一半/);
assert.match(summary, /事后回放只能复核历史，不能证明规则有提升/);
assert.match(summary, /滚动候选.*50.0%.*2 \/ 4.*0.0%.*0 \/ 1/);
assert.equal((summary.match(/class="desk-sort-head"/g) || []).length, 5);
assert.deepEqual(
  [...summary.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1])),
  [25, 100, 50, 0, 75, 0],
);
const noContinuation = learning({
  met: 0,
  baseline: score(0, 0, 4, 0),
  candidate: score(3, 0, 1, 0),
  always_negative: score(4, 0, 0, 0),
});
assert.match(noContinuation, /没有真实延续样本/);
assert.doesNotMatch(noContinuation, /NaN|Infinity|候选找回/);
const pending = learning({ scored: 0, scored_days: 0, pending: 4, met: 0 });
assert.match(pending, /暂无可计分.*未到期 4 条/);
assert.doesNotMatch(pending, /<table|review-learning-meter/);

const empty = { state: "empty", as_of: date, start: date, days: 1, models: [] };
const forecast = render(Forecast, empty);
assert.match(forecast, /暂无可评价的 AI 预测/);
assert.match(forecast, /ai_day=2026-11-09/);
assert.match(forecast, /ai_scope=full_review/);
assert.match(forecast, /仅打开预填问题/);
assert.doesNotMatch(forecast, /ai_chat=|<table|<form/);
assert.doesNotMatch(
  render(Forecast, { ...empty, as_of: "2026-11-10" }),
  /ai_scope=|<table/,
);
console.log("规则对照、无延续样本、预测空态和复盘日期绑定核验通过");
