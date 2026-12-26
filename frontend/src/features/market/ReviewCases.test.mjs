import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
async function load(name) {
  const result = await build({
    configFile: false,
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    logLevel: "silent",
    build: {
      write: false,
      ssr: fileURLToPath(new URL("./Review" + name + ".tsx", import.meta.url)),
      minify: false,
    },
  });
  const code = result.output
    .find((o) => o.isEntry)
    .code.replace(
      /from "([^".][^"]*)"/g,
      (_, id) =>
        `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
    );
  const { default: View } = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
  return (data, quotes) =>
    renderToStaticMarkup(createElement(View, { data, quotes, onStock() {} }));
}

const ledger = await load("Ledger");
const rotation = await load("Rotation");
const record = {
  key: "fixture:concept:A",
  name: "测试方向",
  rank: 1,
  coverage: [7, 8],
  original_count: 4,
  next_count: 2,
  retained: 1,
  added: 1,
  lost: 3,
  shown_next: false,
  outcome: "met",
  reason: null,
  judgment: "原判断",
  counter: "原反证",
  median_excess: 0.2,
  breadth_excess: 0.05,
  cores: [{ code: "A", name: "样本甲" }],
  risk: true,
  risk_events: [{ code: "A", cause: "开板走弱", slot: "noon" }],
};
const quotes = {
  A: { state: "limit_up", board_count: 4, change_pct: 10 },
  B: { state: "limit_up", board_count: 1, change_pct: 9.95 },
};
const result = ledger({ items: [record] }, quotes);
assert.match(result, /同轮延续.*原核心负反馈.*午间 开板走弱/);
assert.match(result, /今日未进前三.*4连板.*原反证/);
assert.deepEqual(
  [...result.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1])),
  [25, 75, 25, 25],
);

const unknown = ledger({
  items: [
    {
      ...record,
      retained: null,
      added: null,
      lost: null,
      next_count: null,
      outcome: "unknown",
      change_reason: "归属有变化",
      risk: null,
      risk_reason: "事件缺档",
    },
  ],
});
assert.match(
  unknown,
  /证据不足.*今日独立响应.*待核.*归属有变化.*原核心负反馈未知.*事件缺档/,
);
assert.doesNotMatch(unknown, /style="width:|未达延续条件|未见新增负反馈/);
const chronology = {
  kind: "catch_up",
  label: "相对低位补涨候选",
  topic_name: "测试方向",
  topic_key: record.key,
  original: {
    name: "样本甲",
    instrument_id: "A",
    at: { date: "2026-11-09", slot: "close" },
  },
  stock: {
    name: "样本乙",
    instrument_id: "B",
    at: { date: "2026-11-10", slot: "close" },
  },
  metrics: { height: 3 },
  evidence: "前日三板",
  counter: "不保证续板",
};
const pair = rotation(
  { previous_date: "2026-11-09", items: [chronology] },
  quotes,
);
assert.match(
  pair,
  /前日高标 · 3 板.*11-09 收盘.*样本甲.*4连板.*当日首板.*11-10 收盘.*样本乙.*首板.*前日三板.*不保证续板/,
);
for (const render of [ledger, rotation]) {
  const gap = render({ items: [], reason: "严格前日缺档" });
  assert.match(gap, /role="status".*严格前日缺档/);
  assert.doesNotMatch(gap, /<li\b/);
}

// Optional private UI responses stay outside the repository.
for (const file of process.argv.slice(2)) {
  const data = JSON.parse(await readFile(file, "utf8"));
  for (const [key, render] of [
    ["ledger", ledger],
    ["rotation", rotation],
  ]) {
    const chapter = data[key];
    const html = render(chapter, data.close_stocks);
    assert.doesNotMatch(html, /undefined|NaN|Infinity|Invalid Date/);
    assert.equal(html.match(/<li\b/g)?.length ?? 0, chapter.items?.length ?? 0);
    for (const item of chapter.items ?? []) {
      for (const text of [
        item.label,
        item.evidence,
        item.counter,
        item.judgment,
        item.name,
        item.change_reason,
      ].filter(Boolean))
        assert.ok(html.includes(renderToStaticMarkup(text)), text);
    }
  }
}
console.log(
  "昨日复核的成员比例、缺证与原核心风险、轮动的时点与收盘行情核验通过",
);
