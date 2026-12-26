import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const entry = fileURLToPath(new URL("./StockPreparation.tsx", import.meta.url));
const bundle = await build({
  configFile: false,
  envFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "read-only-preparation",
      enforce: "pre",
      resolveId(id) {
        if (id === "../../lib/api" || id === "../../lib/deployment")
          return "\0" + id;
      },
      load(id) {
        if (id === "\0../../lib/deployment") return "export const hosted=false";
        if (id === "\0../../lib/api")
          return "export const usePageActive=()=>true,useApi=()=>({data:sample}),post=()=>{throw Error('unexpected job')},requestKey=post,api=post";
      },
    },
  ],
  build: { write: false, ssr: entry, minify: false },
});
const code = bundle.output
  .find((c) => c.isEntry)
  .code.replace(
    /(^import|\bfrom) "([^".][^"]*)"/gm,
    (_, prefix, id) => prefix + " " + JSON.stringify(import.meta.resolve(id)),
  );
const mod = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      "let sample; export const supply=x=>sample=x;\n" + code,
    ).toString("base64")
);
const denied = {
  code: "10001011",
  observed_at_ms: Date.parse("2026-12-22T22:21:46+08:00"),
  retry_at_ms: Date.parse("2026-12-23T04:21:46+08:00"),
};
function render(overrides) {
  mod.supply({
    as_of: "2026-12-22",
    covered: 419,
    total: 420,
    recent: 209,
    matched: null,
    focus_limit: 100,
    focus_total: 1,
    focus_progress: { planned: 1, checked: 0, complete: 0 },
    missing_days: ["2026-12-22"],
    jobs: {
      turnover: {
        job_id: "one",
        status: "partial",
        message: "沪深换手已留存 419/420 个交易日",
      },
    },
    ...overrides,
  });
  return renderToStaticMarkup(
    createElement(mod.StockPreparation, { selectJob() {} }),
  );
}
test("缺口卡片显示缺日、受限时段和历史记录，不再催促提交，重点股入口保留", () => {
  const html = render({ turnover_restriction: denied });
  for (const label of [
    "缺 2026-12-22",
    "BaoStock 访问受限",
    "10001011",
    "12/23 04:22",
    "最近记录",
    "准备重点股",
  ])
    assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /补齐缺少的|已备齐|沪深换手已留存 419/);
});
test("普通缺口仍可补齐，资料完整时不受其他请求的拒绝影响", () => {
  const open = render({ turnover_restriction: null });
  assert.match(open, /补齐缺少的 1 日/);
  assert.doesNotMatch(open, /访问受限/);
  const done = render({
    covered: 420,
    recent: 210,
    missing_days: [],
    turnover_restriction: denied,
  });
  assert.match(done, /已备齐/);
  assert.doesNotMatch(done, /访问受限|补齐缺少的|缺 2026-12-22/);
});
test("暂停时仍能管理原任务，不自动恢复", () => {
  const html = render({
    turnover_restriction: denied,
    jobs: { turnover: { job_id: "one", status: "paused", message: "暂停" } },
  });
  assert.match(html, /已暂停/);
  assert.match(html, /继续或取消/);
  assert.doesNotMatch(html, /补齐缺少的/);
});

test("跨日缺口列出日期，已解除确认仅允许先核一日，保留原有记录", () => {
  const html = render({
    covered: 416,
    recent: 206,
    as_of: "2026-12-25",
    missing_days: ["2026-12-25", "2026-12-24", "2026-12-23", "2026-12-22"],
    turnover_restriction: { ...denied, can_verify: true },
  });
  for (const s of [
    "缺 4 日",
    "12/22",
    "12/23",
    "12/24",
    "12/25",
    "已确认解除，先验 1 日再补缺",
    "最近记录",
  ])
    assert.ok(html.includes(s), s);
  assert.doesNotMatch(html, /补齐缺少的 4 日/);
});

test("自动计划区分等待收盘核验、下一检查与本地核对，旧回执不推测封禁", () => {
  const html = render({
    after_close: true,
    evening: { state: "scheduled", next: { slot: "retry", time: "18:15" } },
    jobs: {
      turnover: {
        job_id: "earlier",
        date: "2026-12-22",
        message: "沪深换手已留存 0/1 个交易日",
        status: "partial",
      },
    },
  });
  for (const s of [
    "17:45",
    "18:15",
    "20:15",
    "21:00",
    "下一项",
    "旧记录未区分具体原因",
  ])
    assert.ok(html.includes(s), s);
  assert.doesNotMatch(html, /0\/1 个交易日|访问受限/);
  assert.match(
    render({ after_close: true, evening: { state: "waiting" } }),
    /等待当日/,
  );
  assert.match(
    render({ after_close: true, evening: { state: "closed" } }),
    /取数窗口已结束/,
  );
  assert.match(
    render({
      after_close: true,
      evening: {
        state: "scheduled",
        next: { slot: "retry", time: "18:29:59" },
      },
    }),
    /18:29:59/,
  );
  assert.match(
    render({
      after_close: true,
      evening: {
        state: "reviewed",
        review: {
          count: 100,
          missing: 3,
          turnover: true,
          fields: { chips: 2, m1: 1 },
        },
      },
    }),
    /日换手 2 只/,
  );
});

test("区分资料已齐、已核对有缺项与未核对，避免满进度被当成已备齐", () => {
  const html = render({
    focus_total: 1673,
    focus_progress: { planned: 100, checked: 100, complete: 0 },
  });
  assert.match(html, /本批核对结果/);
  assert.match(html, /资料齐全 <b>0<\/b> 只/);
  assert.match(html, /缺项 <b>100<\/b> 只/);
  assert.doesNotMatch(html, /已备齐|准备重点股|核对剩余|待核对 <b>/);
  const pending = render({
    focus_total: 9,
    focus_progress: { planned: 9, checked: 5, complete: 2 },
  });
  assert.match(pending, /待核对 <b>4<\/b> 只/);
  assert.match(pending, /核对剩余 4 只/);
});

test("整日与当日备用分开，备齐后不重复提交，原有整日缺口仍显示", () => {
  const base = {
    close_candidates: 100,
    turnover_restriction: denied,
    after_close: true,
    evening: { state: "scheduled", next: { slot: "backup", time: "18:45" } },
  };
  const available = render(base);
  assert.match(available, /18:45 重点股备用/);
  assert.match(available, /核对当日换手/);
  assert.match(available, /腾讯证券只补 100 只沪深重点股的当日缺项/);
  assert.match(available, /缺 2026-12-22/);
  const done = render({
    ...base,
    close_progress: { checked: 100, added: 93, reused: 7 },
    jobs: {
      close_turnover: {
        job_id: "qq",
        date: "2026-12-22",
        status: "succeeded",
        message: "核对完成",
      },
    },
  });
  assert.match(done, /已核验 100 \/ 100 只/);
  assert.match(done, /当日已齐/);
  assert.doesNotMatch(done, /核对当日换手|核对剩余换手/);
  assert.match(done, /缺 2026-12-22/);
  const historic = render({ ...base, missing_days: ["2026-12-21"] });
  assert.doesNotMatch(historic, /核对当日换手|核对剩余换手/);
});

const batch = {
  primary_covered: 419,
  primary_days: [],
  supplemented_count: 0,
  supplemented: [],
  limit: 10,
  days: ["2026-12-22"],
  counts: { "2026-12-22": 5220 },
  total: 5220,
  checked: 62,
  matched: { "2026-12-22": 60 },
  reviewed: { "2026-12-22": 62 },
  added: 52,
  reused: 8,
  missing: 2,
  retry_at_ms: null,
  job: null,
};
const repairJob = {
  job_id: "sweep",
  date: "2026-12-22",
  phase: "逐股核对",
  message: "",
};
test("未开始时只显示本机预览，受限的主源不妨碍单独核对新浪", () => {
  const html = render({ turnover_restriction: denied, market_turnover: batch });
  assert.match(html, /查看补缺范围/);
  assert.doesNotMatch(
    html,
    /开始后台补缺|继续补缺|沪深股票核对进度|补齐缺少的/,
  );
});
test("逐股进度与整日覆盖分别显示，来源保护和旧版行情不能继续", () => {
  const state = { ...batch, job: { ...repairJob, status: "queued" } };
  const html = render({ market_turnover: state });
  for (const text of [
    "后台核对中",
    "暂停补缺",
    "结束任务",
    "沪深股票核对进度",
    "待核 2 条",
    "5,220",
    "2 只待核",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /查看补缺范围|整日达标/);
  const paused = {
    ...batch,
    job: { ...repairJob, status: "paused", phase: "新浪访问受限" },
  };
  const waiting = render({
    market_turnover: { ...paused, retry_at_ms: denied.retry_at_ms },
  });
  assert.match(waiting, /来源保护中/);
  assert.match(
    waiting,
    /<button[^>]*disabled=""[^>]*><svg[^>]*lucide-play[^]*?已确认恢复，继续/,
  );
  const stale = render({ market_turnover: { ...paused, stale: true } });
  assert.match(stale, /收盘行情已更新/);
  assert.match(stale, /结束任务/);
  assert.doesNotMatch(stale, /继续补缺|已确认恢复|暂停补缺/);
});
test("自动重试只显示本次原因和北京时间，暂停后保留原停点，恢复再估时", () => {
  const state = {
    ...batch,
    checked: 144,
    pace_ms: 1500,
    job: { ...repairJob, status: "queued" },
  };
  const running = render({ market_turnover: state });
  assert.match(running, /每分钟约 40 只/);
  assert.match(running, /还需约 2 小时 7 分钟/);
  const retry = render({
    market_turnover: {
      ...state,
      recovery: {
        attempt: 1,
        reason: "新浪股本读取超时",
        symbol: "000070.SZ",
        retry_at_ms: Date.parse("2099-12-26T03:10:33+08:00"),
      },
    },
  });
  for (const text of [
    "等待重试",
    "新浪股本读取超时",
    "000070.SZ",
    "03:10:33",
    "（1/2）",
    "暂停补缺",
  ])
    assert.ok(retry.includes(text), text);
  assert.doesNotMatch(retry, /已确认恢复|来源保护中|还需约/);
  const old = render({
    market_turnover: {
      ...state,
      job: { ...repairJob, status: "paused", phase: "新浪连接或资料暂不可用" },
    },
  });
  assert.match(old, /旧记录未区分具体原因/);
  assert.match(old, /可从第 145 只继续/);
  assert.doesNotMatch(old, /还需约|访问受限|自动重试/);
  const held = render({
    market_turnover: {
      ...state,
      job: {
        ...repairJob,
        status: "paused",
        phase: "新浪股本访问受限（HTTP 429） · 000070.SZ",
      },
    },
  });
  assert.match(held, /新浪股本访问受限（HTTP 429） · 000070.SZ/);
  assert.match(held, /已确认恢复，继续/);
  const almost = render({ market_turnover: { ...state, checked: 5219 } });
  assert.match(almost, /还需约 1 分钟/);
  assert.doesNotMatch(
    render({ market_turnover: { ...state, pace_ms: null } }),
    /还需约/,
  );
});
test("整日达标仍保留未核个股的入口，完成后明细自动收起", () => {
  const html = render({
    covered: 420,
    recent: 210,
    missing_days: [],
    market_turnover: {
      ...batch,
      job: { ...repairJob, status: "partial" },
      checked: 5220,
      added: 5210,
      supplemented_count: 1,
      supplemented: [
        {
          day: "2026-12-22",
          matched: 5218,
          local_count: 5220,
          sources: { 新浪财经: 5218 },
        },
      ],
    },
  });
  for (const text of [
    "逐股核验 1 日",
    "5,218 / 5,220 只通过",
    "2 条待核",
    "查看明细",
    "核对 BaoStock 主源",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(
    html,
    /查看补缺范围|沪深股票核对进度|补齐缺少的|继续补缺/,
  );
  const cancelled = render({
    market_turnover: {
      ...batch,
      checked: 0,
      missing: 0,
      added: 0,
      reused: 0,
      job: { ...repairJob, status: "cancelled" },
    },
  });
  assert.match(cancelled, /已取消/);
  assert.doesNotMatch(cancelled, /查看明细|沪深股票核对进度/);
});

const daily = {
  mode: "fill",
  available: true,
  job: null,
  retry_at_ms: null,
};
const today = {
  job_id: "today",
  date: "2026-12-22",
  status: "queued",
  message: "",
  phase: "",
};

test("当日批量仅预览，已留存只提供对照，主源完整时没有重复入口", () => {
  const missing = render({ day_turnover: daily, after_close: true });
  assert.match(missing, /查看当日范围/);
  assert.doesNotMatch(missing, /开始当日核对/);
  assert.match(missing, /18:50/);
  const audit = render({
    covered: 420,
    day_turnover: { ...daily, mode: "audit" },
  });
  assert.match(audit, /查看对照范围/);
  assert.match(audit, /保留原有换手率/);
  assert.doesNotMatch(audit, /查看当日范围/);
  assert.doesNotMatch(
    render({ covered: 420, day_turnover: { ...daily, available: false } }),
    /查看当日范围|查看对照范围/,
  );
});
test("批量进度分开显示候选与一致，未通过不算成功，暂停后只能继续原任务", () => {
  const state = {
    ...daily,
    job: today,
    total: 5215,
    candidates: 5213,
    checked: 200,
    compared: 191,
    pending: 9,
  };
  const html = render({ day_turnover: state });
  for (const txt of [
    "已核对 200 / 5,215 只",
    "估值候选",
    "5,213",
    "核对一致",
    "191",
    "暂停核对",
    "结束核对",
  ])
    assert.ok(html.includes(txt), txt);
  assert.doesNotMatch(html, /查看当日范围|开始当日核对/);
  const paused = render({
    day_turnover: { ...state, job: { ...today, status: "paused" } },
  });
  assert.match(paused, /继续核对/);
  const stale = render({
    day_turnover: {
      ...state,
      stale: true,
      job: { ...today, status: "paused" },
    },
  });
  assert.doesNotMatch(stale, /继续核对|查看当日范围/);
  assert.match(stale, /结束核对/);
});
test("只读对照完成后收起，差异不会重开下载，历史任务互斥和来源保护生效", () => {
  const html = render({
    day_turnover: {
      ...daily,
      mode: "audit",
      job: { ...today, status: "partial" },
      complete: true,
      available: false,
      elapsed_ms: 65000,
      checked: 5215,
      compared: 5144,
      pending: 71,
    },
  });
  for (const txt of [
    "原留存不变",
    "5,144",
    "71 只待核",
    "1 分 5 秒",
    "查看明细",
  ])
    assert.ok(html.includes(txt), txt);
  assert.doesNotMatch(html, /查看对照范围|开始对照|暂停核对|本次待核/);
  const blocked = render({
    day_turnover: { ...daily, retry_at_ms: Date.now() + 90000 },
  });
  assert.match(blocked, /来源保护中/);
  assert.doesNotMatch(blocked, /查看当日范围/);
  const historical = render({
    day_turnover: daily,
    market_turnover: {
      primary_covered: 416,
      supplemented: [],
      supplemented_count: 0,
      job: { ...today, status: "paused" },
    },
  });
  assert.match(historical, /历史补缺正在进行或已暂停/);
  assert.doesNotMatch(historical, /查看当日范围/);
});
