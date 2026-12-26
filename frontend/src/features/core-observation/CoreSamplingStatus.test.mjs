import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
const built = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  build: {
    write: false,
    ssr: fileURLToPath(new URL("./CoreSamplingStatus.tsx", import.meta.url)),
    minify: false,
  },
});
const code = built.output
  .find((item) => item.type === "chunk" && item.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) =>
      `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
  );
const { default: Status } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (view) => renderToStaticMarkup(createElement(Status, { view }));
const visible = (html) => html.replace(/<[^>]*>/g, "");
const day = "2026-11-23";
const sample = {
  quote: {
    instrument_id: "600001.SH",
    trade_date: day,
    latest_price: 20.35,
    change_pct: 1.25,
    source_time_ms: Date.parse(`${day}T06:59:00Z`),
    received_at_ms: Date.parse(`${day}T06:59:02Z`),
    quote_time_ms: null,
    source_id: "test-source",
  },
  state: { valid: false, reason: "逐股报价时间缺失" },
  current_valid: false,
  current_reason: "当前不在核心采样分钟，保留原样本",
};
const execution = {
  date: day,
  batch_count: 86,
  succeeded_batch_count: 0,
  partial_batch_count: 82,
  failed_batch_count: 1,
  skipped_batch_count: 2,
  pending_batch_count: 1,
  sample_count: 410,
  valid_sample_count: 3,
  elapsed_slot_count: 240,
  missing_slot_count: 154,
  last_received_at_ms: sample.quote.received_at_ms,
  last_source_time_ms: sample.quote.source_time_ms,
  last_reason: "最新批部分通过",
};
const base = {
  date: day,
  version: "core-observation-v1",
  intraday_5m: { date: day, latest_window_end: "15:00", items: [] },
  candidates: [
    {
      instrument_id: "600001.SH",
      name: "测试分钟对象",
      quote: { date: "2026-11-20", close: 998.87, change_pct: -9.99 },
    },
  ],
  sampling: {
    date: day,
    state: "validation_only",
    settings: { enabled: true, mode: "validation_only" },
    execution,
    last_batch: {
      slot_key: "14:59",
      status: "partial",
      requested_count: 5,
      valid_count: 0,
    },
    samples: [sample],
    freshness: {
      state: "outside_sampling_minute",
      label: sample.current_reason,
    },
  },
};
const before = structuredClone(base);
const html = render(base);
const text = visible(html);
assert.match(html, /aria-label="盘中采样执行"/);
assert.match(text, /盘中采样已执行采样最近收口 15:00/);
assert.match(
  text,
  /全日批次 86成功 0部分 82失败 1跳过 2等待 1有效样本（按当时核验）3 \/ 410 条/,
);
assert.match(text, /最近分钟 2026-11-23 14:59部分通过最近接收 /);
assert.match(text, /最新批部分通过/);
assert.match(
  html,
  /<details class="core-sampling-latest-samples"><summary>/,
  "minute evidence is expandable and starts collapsed",
);
assert.match(text, /测试分钟对象600001.SH分钟留存价 20.35\+1.25%/);
const alwaysVisible = html.split("<details")[0];
assert.match(alwaysVisible, /aria-label="最近分钟留存报价"/);
assert.match(
  visible(alwaysVisible),
  /分钟留存 · 14:59测试分钟对象20.35元\+1.25%/,
);
assert.match(alwaysVisible, /class="up">20.35元/);
assert.match(text, /当时未通过当前样本待核验逐股报价时间缺失/);
assert.match(text, /批次来源 .*应用接收 .*逐股报价时刻 未核验/);
assert.match(html, /data-tone="caution"[^>]*>.*?当时未通过/);
assert.doesNotMatch(text, /998.87|-9.99|最近窗口内样本有效/);
assert.match(text, /分钟留存独立于收盘依据/);
assert.deepEqual(
  base,
  before,
  "reading minute evidence preserves the daily candidate and saved sample",
);

const stale = render({
  ...base,
  sampling: {
    ...base.sampling,
    state: "historical",
    samples: [{ ...sample, state: { valid: true, reason: "原采样核验通过" } }],
  },
});
assert.match(visible(stale), /已执行采样最近收口 15:00历史留存/);
assert.match(visible(stale), /当时批次通过当前样本待核验/);
assert.doesNotMatch(stale, /最近窗口内样本有效/);
const disabled = visible(
  render({ ...base, sampling: { ...base.sampling, state: "disabled" } }),
);
assert.match(disabled, /已执行采样最近收口 15:00当前采样已关闭/);

for (const [sampling, expected] of [
  [undefined, "采样台账待核验"],
  [
    {
      date: day,
      state: "disabled",
      execution: {
        ...execution,
        batch_count: 0,
        sample_count: 0,
        succeeded_batch_count: 0,
        partial_batch_count: 0,
        failed_batch_count: 0,
      },
    },
    "采样未开启",
  ],
  [
    {
      date: day,
      state: "historical",
      execution: { date: day, batch_count: 0 },
    },
    "该日无留存批次",
  ],
  [
    {
      date: day,
      state: "validation_only",
      execution: { date: day, batch_count: 0 },
    },
    "尚无采样批次",
  ],
  [
    {
      date: day,
      state: "validation_only",
      execution: { date: day, batch_count: 1 },
      last_batch: { slot_key: "13:01", status: "queued" },
    },
    "等待采样接收",
  ],
]) {
  const empty = render({ ...base, sampling });
  assert.match(visible(empty), new RegExp(expected));
  assert.match(visible(empty), /最近收口 15:00/);
  assert.doesNotMatch(empty, /<details/);
}

const fallback = visible(
  render({ ...base, sampling: { ...base.sampling, execution: undefined } }),
);
assert.match(fallback, /已执行采样/);
assert.match(fallback, /全日批次 —/);
assert.doesNotMatch(
  fallback,
  /接收 —/,
  "legacy latest samples still supply their actual receipt time",
);
const crossed = render({
  ...base,
  sampling: { ...base.sampling, date: "2026-11-20" },
});
assert.match(visible(crossed), /采样台账待核验/);
assert.doesNotMatch(crossed, /20.35|14:59|86|测试分钟对象/);

const numericSamples = [
  { ...sample, quote: { ...sample.quote, latest_price: 10, change_pct: 0 } },
  {
    ...sample,
    quote: {
      ...sample.quote,
      instrument_id: "600002.SH",
      latest_price: null,
      change_pct: null,
    },
  },
  {
    ...sample,
    quote: {
      ...sample.quote,
      instrument_id: "600003.SH",
      latest_price: "88.88",
      change_pct: NaN,
    },
  },
  {
    ...sample,
    quote: {
      ...sample.quote,
      instrument_id: "600004.SH",
      latest_price: -1,
      change_pct: Infinity,
    },
    state: {},
  },
  {
    ...sample,
    quote: { ...sample.quote, instrument_id: "600005.SH" },
    current_valid: true,
    state: { valid: true },
  },
  { ...sample, quote: { ...sample.quote, instrument_id: "600006.SH" } },
];
const numericHtml = render({
  ...base,
  sampling: { ...base.sampling, samples: numericSamples },
});
assert.equal((numericHtml.match(/<article/g) || []).length, 5);
assert.match(visible(numericHtml), /留存时刻与核验依据 · 5只/);
assert.match(visible(numericHtml), /分钟留存价 10.000.00%/);
assert.match(visible(numericHtml), /600002.SH分钟留存价 ——/);
assert.match(visible(numericHtml), /600003.SH分钟留存价 ——/);
assert.match(visible(numericHtml), /原有效性待核验/);
assert.match(visible(numericHtml), /最近窗口内样本有效/);
assert.doesNotMatch(numericHtml, /600006.SH|88.88|Infinity|NaN/);
const wrongSampleDay = render({
  ...base,
  sampling: {
    ...base.sampling,
    samples: [
      { ...sample, quote: { ...sample.quote, trade_date: "2026-11-20" } },
    ],
  },
});
assert.doesNotMatch(wrongSampleDay, /20.35|最近分钟留存报价/);

for (const [reason, valid, expected] of [
  ["stale_or_future_source", false, "来源时间超出采样范围"],
  ["new_unknown_reason", false, "采样原因待核验"],
  [undefined, true, "已通过当时采样核验"],
]) {
  const evidence = render({
    ...base,
    sampling: {
      ...base.sampling,
      last_batch: { ...base.sampling.last_batch, reason },
      execution: { ...execution, last_reason: reason },
      samples: [
        { ...sample, state: { valid, reason }, current_reason: reason },
      ],
    },
  });
  assert.match(visible(evidence), new RegExp(expected));
  assert.doesNotMatch(
    visible(evidence),
    /stale_or_future_source|new_unknown_reason|原有效性原因未留存/,
  );
  if (reason)
    assert.ok(
      evidence.includes(`title="${reason}"`),
      "raw machine reason remains available as evidence",
    );
}
const falling = render({
  ...base,
  sampling: {
    ...base.sampling,
    samples: [{ ...sample, quote: { ...sample.quote, change_pct: -1.25 } }],
  },
}).split("<details")[0];
assert.match(falling, /class="down">20.35元/);
assert.match(falling, /class="down">-1.25%/);
assert.equal(
  (numericHtml.split("<details")[0].match(/<li /g) || []).length,
  5,
  "latest five prices stay visible without opening evidence",
);

console.log(
  "core sampling status: execution ledger, saved minute quotes, original/current validity, day isolation and empty states passed",
);
