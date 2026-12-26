import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "review-scope-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export {default as State} from "./DeskTrackingReview"',
            'export {default as Records, MobileRoundList} from "./DeskTrackingRecords"',
            'export * from "./trackingReview"',
            'export {trackingStatus,initialOrder, orderLabel} from "./trackData"',
            'export {statusText} from "../../lib/format"',
            'export {ApiPageActivity} from "../../lib/api"',
          ].join(";");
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
  .find((c) => c.isEntry)
  .code.replace(
    /\b(from|import) "([^".][^"]*)"/g,
    (_, keyword, id) => keyword + " " + JSON.stringify(import.meta.resolve(id)),
  );
const desk = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
test("明细只列出需要核对、当日缺依据或缺结果的轮次，不冒充未执行", () => {
  const price = {
    ...reviewed,
    comparison_state: "unknown",
    comparison_reason: "缺少可比价",
  };
  const noData = { ...reviewed, last_review_outcome: "unknown" };
  assert.deepEqual(
    [reviewed, price, noData, round].filter(desk.needsReviewAttention),
    [price, noData, round],
  );
  assert.equal(desk.reviewReason(price), "缺少可比价");
  assert.match(desk.reviewReason(noData), /已执行核对/);
  assert.match(desk.reviewReason(round), /上次核对 2026-11-13/);
  assert.match(state({ rounds: [price] }), /查看核对明细/);
  assert.doesNotMatch(state({ rounds: [reviewed] }), /查看核对明细/);
});

// A price snapshot, a review and a triggered alert are independent evidence.
const day = "2026-12-18";
const earlier = "2026-11-13";
const round = {
  round_id: "test-1",
  name: "合成板块",
  target_type: "sector",
  topic_code: "TEST.TI",
  strategy_id: "A",
  strategy_name: "合成策略",
  entry_business_date: earlier,
  valuation_date: day,
  entry_strategy_version: 1,
  entry_price: 1000,
  current_price: 1030,
  latest_price: 1030,
  comparison_state: "ready",
  policy_review_pending: true,
  review_pending_reason: "date_behind",
  last_review_date: earlier,
  last_review_outcome: "not_satisfied",
  duration_sessions: 60,
  remaining_sessions: 35,
  trading_age: 25,
  alerts: [],
  status: "tracking",
};
const reviewed = {
  ...round,
  policy_review_pending: false,
  review_pending_reason: null,
  last_review_date: day,
};
const state = (model = {}, props = {}, active = true) =>
  renderToStaticMarkup(
    createElement(
      desk.ApiPageActivity.Provider,
      { value: active },
      createElement(desk.State, {
        model: {
          strategyId: "",
          rounds: [round],
          result: { data: { business_date: day } },
          ...model,
        },
        day,
        ready: true,
        listing: true,
        total: 1,
        refresh: () => {},
        ...props,
      }),
    ),
  );
const records = (row, grid = "rounds") =>
  renderToStaticMarkup(
    createElement(desk.Records, {
      model: {
        canViewMembers: () => true,
        chartDay: (row) => row.valuation_date,
        fields: { data: { items: [] } },
      },
      grid,
      ordered: [row],
      tags: new Map(),
      priorities: desk.initialOrder(grid),
      promote: () => {},
    }),
  );

test("核对日、事件日、当日行情与规则修改分别显示，排序沿用列表文本", () => {
  for (const [changes, label] of [
    [{}, "待核对"],
    [
      { review_pending_reason: "no_record", last_review_date: null },
      "尚未核对",
    ],
    [
      { review_pending_reason: "policy_changed", last_review_date: day },
      "规则已改",
    ],
    [reviewed, "跟踪中"],
    [{ ...reviewed, comparison_state: "unknown" }, "行情待核"],
    [{ ...reviewed, last_review_outcome: "unknown" }, "依据不足"],
    [{ ...reviewed, last_review_outcome: undefined }, "结果待核"],
    [{ ...reviewed, last_review_date: "2026-12-21" }, "核对日待核"],
  ]) {
    const item = { ...round, latest_event: { business_date: day }, ...changes };
    assert.equal(desk.reviewLabel(item), label);
    assert.equal(desk.trackingStatus(item), label);
    assert.ok(records(item).includes(label));
  }
  const table = records({ ...round, alerts: [{}] });
  assert.match(table, /上次 2026-11-13/);
  assert.match(table, /触发 1/);
  assert.match(table, /待核对/);
  assert.match(table, /progress[^>]*value="25"[^>]*max="60"/);
  assert.doesNotMatch(records({ ...round, trading_age: null }), /<progress/);
  assert.doesNotMatch(
    records({ ...round, status: "expired" }, "history"),
    /待核对|手动移出/,
  );
  assert.equal(desk.statusText["not_satisfied"], "未满足");
});

test("窄屏单轮保留触发日、结束日和前复权的独立价格依据", () => {
  const item = {
    ...reviewed,
    target_type: "stock",
    name: "合成标的",
    topic_code: undefined,
    instrument_id: "000001.SZ",
    entry_price: 12.71,
    latest_price: 10.21,
    business_date: "2026-12-01",
    recorded_at_ms: 1796126400000,
    observed_close: 9.35,
    tracking_change_pct: 12.34,
  };
  const card = (grid, fields = {}) =>
    renderToStaticMarkup(
      createElement(desk.MobileRoundList, {
        model: { substate: "normal", eventCondition: () => "已冻结条件" },
        ordered: [{ ...item, ...fields }],
        priorities: desk.initialOrder(grid),
        grid,
        related: () => null,
        tools: () => "轮次入口",
      }),
    );
  const alert = card("alerts");
  assert.match(alert, /触发 2026-12-01/);
  assert.match(alert, /触发日收盘<\/dt><dd>9\.35/);
  assert.match(alert, /事件日收盘<\/dt><dd>12\.71/);
  assert.match(alert, /已冻结条件/);
  assert.doesNotMatch(alert, /10\.21|剩余|<progress/);
  const quiet = card("rounds", { tracking_substate: "level_watch" });
  assert.match(quiet, /class="tag amber">破位观察/);
  assert.doesNotMatch(quiet, /跟踪中/);
  assert.equal(desk.orderLabel("pct", "history", false), "结束日涨幅");
  assert.equal(desk.orderLabel("pct", "history", true), "结束日涨幅");
  assert.equal(desk.orderLabel("pct", "alerts", false), "触发日涨幅");
  assert.match(card("rounds", { duration_reached: true }), /已到期限 · 待核对/);
  const history = card("history", {
    status: "expired",
    end_business_date: day,
    end_reason: "到期",
  });
  assert.match(history, /结束时收盘<\/dt><dd>10\.21/);
  assert.match(history, /到期/);
  assert.doesNotMatch(history, /9\.35|<progress/);
  const aligned = {
    tracking_reference_price_basis: "forward_event_affine",
    tracking_comparison_anchor: day,
    tracking_reference_evidence: { state: "ready" },
    tracking_reference_price: 8.55,
  };
  const ready = card("rounds", aligned);
  assert.match(ready, /同口径价格变化/);
  assert.match(ready, /前复权对齐 8\.55/);
  assert.match(ready, /12\.34%/);
  assert.match(ready, /余 35 日/);
  assert.match(ready, /轮次入口/);
  const stale = card("rounds", {
    ...aligned,
    tracking_comparison_anchor: earlier,
  });
  assert.doesNotMatch(stale, /8\.55|12\.34%/);
  assert.match(stale, /参照价尚未完成/);
});

test("只有完整、同日、同策略、不重复的在跟轮次才能汇总", () => {
  const rows = [
    round,
    { ...reviewed, round_id: "other", last_review_outcome: "unknown" },
  ];
  assert.deepEqual(desk.reviewSummary(rows, 2, day, "A"), {
    total: 2,
    pending: 1,
    unknown: 1,
    missing: 0,
    behind: 1,
    changed: 0,
    first: earlier,
    last: day,
  });
  for (const [items, total, asOf, scope] of [
    [rows, 1, day, "A"],
    [rows, "2", day, "A"],
    [rows, 2, day, "B"],
    [[round, round], 2, day, ""],
    [rows, 2, "2026-12-17", "A"],
    [rows, 2, "2026-02-30", ""],
    ...[
      { round_id: " " },
      { status: "expired" },
      { last_review_date: "2026-10-01" },
      { last_review_date: "2026-12-19" },
      { policy_review_pending: undefined },
      { policy_review_pending: false },
    ].map((change) => [[{ ...round, ...change }], 1, day, ""]),
  ])
    assert.equal(desk.reviewSummary(items, total, asOf, scope), null);
  assert.equal(desk.isReviewDate("2024-02-29"), true);
  assert.equal(desk.isReviewDate("2026-12-18T01:00:00Z"), false);
});

test("股票汇总和空筛选仍从关联轮次读取策略名称，只取本次选择", () => {
  const strategyId = "strategy_internal_only";
  const record = {
    ...reviewed,
    strategy_id: strategyId,
    strategy_name: "涨停 · 副本",
  };
  const html = state({
    strategyId,
    substate: "normal",
    scopedRecords: [record],
    browseResult: { data: { business_date: day } },
  });
  assert.match(html, /涨停 · 副本/);
  assert.doesNotMatch(html, /strategy_internal_only/);
  assert.match(state({ strategyId, rounds: [record] }), /涨停 · 副本/);
  assert.doesNotMatch(
    state({ strategyId, rounds: [round] }),
    /合成策略|strategy_internal_only/,
  );
  assert.match(state({ strategyId, rounds: [round] }), /当前所选策略/);
});

test("核对数量取全策略范围，不能把已搜索的少数行当成全部", () => {
  assert.match(state({ rows: [] }), /待核对 1 轮/);
  assert.match(
    state({ strategyId: "A" }, { strategyName: "选中策略" }),
    /选中策略/,
  );
  assert.match(state({ rounds: [reviewed] }), /已核对 1 轮/);
  assert.match(
    state({
      substate: "",
      scopedRecords: [{ ...reviewed, last_review_outcome: "unknown" }],
      browseResult: { data: { business_date: day } },
    }),
    /依据不足 1 轮/,
  );
  assert.doesNotMatch(state({ rounds: [] }), /已核对 \d|待核对 \d/);
  assert.doesNotMatch(state({}, { listing: false }), /已核对 \d|待核对 \d/);
  for (const args of [
    [{ result: { data: { business_date: earlier } } }],
    [{ result: { error: "失败" } }],
    [{ result: { data: { business_date: day }, loading: true } }],
    [{ busy: "policy" }],
    [{}, { total: 0 }],
    [{}, { total: undefined }],
    [{}, { ready: false }],
    [{}, {}, false],
  ])
    assert.match(
      state(...args),
      /<button[^>]*disabled=""[^>]*>核对至当前行情日/,
    );
  assert.doesNotMatch(state(), /<button[^>]*disabled=""[^>]*>核对至当前行情日/);
});

test("回执允许零次新增，不把漏项、旧日、负数或无效数值当作成功", () => {
  const ack = {
    business_date: day,
    reviewed: 0,
    alerts: 0,
    ended: 0,
    expired: 0,
    unknown: 0,
    skipped: 7,
  };
  assert.equal(desk.validReceipt(ack, day), true);
  assert.equal(desk.validReceipt(null, day), false);
  for (const patch of [
    { business_date: earlier },
    { reviewed: "0" },
    { alerts: -1 },
    { ended: 1.2 },
    { unknown: undefined },
    { expired: Infinity },
    { skipped: NaN },
  ])
    assert.equal(desk.validReceipt({ ...ack, ...patch }, day), false);
});
