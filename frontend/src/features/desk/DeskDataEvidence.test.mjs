import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Render the production components without a server, filesystem output or providers.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "data-evidence-tests",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            "DeskSync",
            "DeskPlans",
            "DeskJobs",
            "DeskDataAudit",
            "DeskProviders",
            "SupplementDetails",
            "centerData",
          ]
            .map((name) => 'export * from "/src/features/desk/' + name + '"')
            .join("\n");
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
const moduleCode = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /(^import|\bfrom) "([^".][^"]*)"/gm,
    (_, prefix, id) => prefix + " " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  blockedSync,
  DeskPlans,
  DeskJobs,
  DeskSync,
  DeskProviders,
  DeskProviderCard,
  DataAudit,
  SupplementDetails,
  gapType,
  historyRows,
  tools,
} = await import(
  "data:text/javascript;base64," + Buffer.from(moduleCode).toString("base64")
);
const render = (Component, props) =>
  renderToStaticMarkup(createElement(Component, props));
const fail = () =>
  assert.fail("reading or expanding evidence must never submit work");
const day = "2026-04-15";
const sync = {
  active: true,
  data: { business_date: day },
  summary: { first_date: "2026-01-05", last_date: day },
  result: {},
  history: { data: { items: [] } },
  syncWindow: {},
  initialization: { mainPublished: true, canInitialize: false },
  initializationWindow: { known: true, label: "近5年" },
  sectorInitialization: { known: true, canInitialize: true },
  sectorStatus: { targetDate: day, catalog: 9 },
  sectorCounts: {},
  incrementWindow: { allowed: true, label: "开始盘后增量" },
  supplementCoverage: {},
  start: fail,
};
const starts = [
  "initialise",
  "increment",
  "market_supplement",
  "sector_charts",
];
const unpublished = {
  ...sync,
  initialization: { mainPublished: false, canInitialize: true },
};
for (const key of starts) {
  assert.equal(blockedSync(sync, key), key === "initialise");
  assert.equal(blockedSync(unpublished, key), key !== "initialise");
  for (const patch of [
    { active: false },
    { busy: "request" },
    { result: { loading: true } },
    { result: { error: "read failed" } },
    { running: true },
    { needsSource: true },
    { history: { error: "unknown" } },
  ]) {
    assert.equal(blockedSync({ ...sync, ...patch }, key), true);
  }
}
assert.equal(
  blockedSync(
    { ...unpublished, initializationWindow: { known: false } },
    "initialise",
  ),
  true,
);
assert.equal(
  blockedSync({ ...sync, incrementComplete: { completed: true } }, "increment"),
  true,
);
assert.equal(
  blockedSync({ ...sync, syncWindow: { error: "timeout" } }, "increment"),
  true,
);
assert.equal(
  blockedSync({ ...sync, incrementWindow: { allowed: false } }, "increment"),
  true,
);
assert.equal(
  blockedSync(
    { ...sync, supplementComplete: { completed: true } },
    "market_supplement",
  ),
  true,
);
assert.equal(
  blockedSync(
    {
      ...sync,
      sectorInitialization: { initialized: true, canInitialize: false },
    },
    "sector_charts",
  ),
  true,
);
assert.equal(
  blockedSync({ ...sync, sectorStatus: { targetDate: day } }, "sector_charts"),
  true,
);
assert.deepEqual(
  tools.map(([key]) => key),
  ["init", "delta", "extra", "gaps", "identity", "history"],
);
const scene = (tool, model = sync) =>
  render(DeskSync, { tool, model, open: fail, selectJob: fail });
assert.match(scene("init"), /主行情已发布范围/);
assert.match(scene("delta"), /旧任务沿用原范围/);
const withBatch = (tool, counts = {}) =>
  scene(tool, {
    ...sync,
    data: {
      ...sync.data,
      sector_charts: {
        batch_enabled: { initial: false, increment: true },
        ...counts,
      },
    },
  });
for (const tool of ["init", "delta", "extra"]) {
  assert.doesNotMatch(scene(tool), /批量统计/);
  assert.match(withBatch(tool), /首次未开启，增量已开启。该观察日暂无批量统计/);
  assert.match(withBatch(tool, { grouped_request_count: 0 }), /未使用批量请求/);
  assert.match(
    withBatch(tool, { grouped_request_count: 2, grouped_code_count: 18 }),
    /2 次批量请求，涉及 18 个板块/,
  );
}
assert.doesNotMatch(
  scene("delta", {
    ...sync,
    incrementComplete: { completed: true, label: "已检查" },
    incrementWindow: { allowed: true, reason: "当前可提交" },
  }),
  /当前可提交/,
);
assert.match(scene("extra"), /当前业务日尚无可核验的补充档案/);
assert.match(
  scene("extra", { ...sync, supplementCoverage: { date: "2026-04-14" } }),
  /上次留档 · 不代表当前业务日/,
);
const plans = (saved) =>
  render(DeskPlans, {
    auto: { result: {}, saved },
    pulse: { slots: [], settings: {} },
    edit: fail,
    open: fail,
    selectJob: fail,
  });
assert.match(plans(), /未读取/);
assert.doesNotMatch(plans(), /已关闭/);
assert.match(
  plans({
    auction: { enabled: true, fixed_time: "09:25:30" },
    noon: { enabled: false },
    after_close: { enabled: false },
  }),
  /09:25:30/,
);
const historyPanel = (history) =>
  render(DeskJobs, {
    model: { recent: [], task: {}, history, displayedHistory: [] },
    taskOpen: false,
    expand: fail,
    selectJob: fail,
  });
const failedHistory = historyPanel({ error: "无法读取", reload: fail });
assert.match(failedHistory, /读取失败/);
assert.doesNotMatch(failedHistory, />0 条</);
assert.match(historyPanel({ loading: true }), /待读取/);
assert.match(historyPanel({ data: { items: [] } }), />0 条</);
const jobs = [
  "local_coverage_check",
  "listing_status_check",
  "quote_gap_source_check",
].map((operation) => ({
  kind: "source_check",
  operation,
  status: "succeeded",
}));
assert.deepEqual(historyRows(jobs, "done", "local", ""), jobs.slice(0, 2));
assert.deepEqual(
  historyRows(jobs, "done", "quote_gap_source_check", "报价缺口"),
  jobs.slice(2),
);
const recheck = {
  kind: "source_check",
  parameters: { operation: "market_supplement", revalidate_only: true },
};
assert.deepEqual(historyRows([recheck], "all", "local", ""), [recheck]);
assert.deepEqual(historyRows([recheck], "all", "market_supplement", ""), []);
assert.equal(gapType({ diagnosis_type: "local_quote_conflict" }), "conflict");
assert.equal(gapType({ source_verification: { status: "failed" } }), "unknown");
assert.equal(
  gapType({ source_verification: { status: "partial", returned_dates: [] } }),
  "unknown",
);
const repair = {
  target_date: day,
  missing_batches: [{ date: "2026-02-04", pool_kind: "limitdown" }],
  unverified_batches: [{ date: "2026-03-05", pool_kind: "limitup" }],
};
const audit = { available: true, plan_id: "plan" };
const report = (changes) =>
  render(DataAudit, {
    panel: "repair",
    open: fail,
    model: {
      audit,
      details: { data: audit },
      opened: { module: "repair" },
      currentPlan: true,
      repair,
      remoteConfigured: true,
      startRepair: fail,
      checkLocal: fail,
      ...changes,
    },
  });
assert.match(report(), /2026-02-04.*跌停池.*未取得/s);
assert.match(report(), /2026-03-05.*涨停池.*未验完整/s);
assert.doesNotMatch(
  report({ currentPlan: false }),
  /2026-02-04|按此范围联网修补/,
);
const brokenIndex = report({ repair: { evidence_error: "索引损坏" } });
assert.match(brokenIndex, /索引损坏。缺口数量与日期未知/);
assert.match(brokenIndex, /disabled=""[^>]*>按此范围联网修补/);
assert.doesNotMatch(report(), /disabled=""[^>]*>按此范围联网修补/);
assert.match(report({ loading: true }), /disabled=""[^>]*>按此范围联网修补/);
const supplement = render(SupplementDetails, {
  data: {
    target_date: day,
    annual_observed_days: 60,
    annual_expected_days: 65,
    annual_covered_days: 51,
    annual_down_observed_days: 59,
    annual_down_expected_days: 65,
    annual_down_covered_days: 42,
    rolling_year: {
      start: "2025-04-16",
      end: day,
      up: { observed_days: 227, expected_days: 241, covered_days: 214 },
      down: { observed_days: 212, expected_days: 241, covered_days: 195 },
    },
    fund_flow_retired: true,
  },
});
assert.match(supplement, /51 \/ 65.*>9<.*>5</s);
assert.match(supplement, /195 \/ 241.*>17<.*>29</s);
assert.match(supplement, /已核 \/ 应核/);
assert.match(
  supplement,
  /已核为通过完整性核验的交易日数.*两类缺口互斥.*请勿相加/,
);
assert.match(supplement, /当前未采集/);
assert.doesNotMatch(supplement, /0 条|href=|<button/);
assert.match(
  render(SupplementDetails, { data: { target_date: day } }),
  /无法确定分母/,
);

const capabilityLabels = {
  authentication: "账号与模型目录",
  model_request: "所选模型调用",
  structured_output: "结构化输出",
};
const receipt = {
  state: "passed",
  task_id: "pass",
  checked_at_ms: 1770000000000,
  items: Object.keys(capabilityLabels).map((capability) => ({
    capability,
    state: "passed",
  })),
};
const provider = {
  provider_id: "deepseek",
  name: "样例服务",
  model: "sample-model",
  enabled: true,
  configured: true,
  capabilities: { images: false, pdf: true, text_files: true },
  verification: receipt,
};
const controls = {
  capabilityLabels,
  stateLabels: {
    passed: "通过",
    failed: "未通过",
    unknown: "待核验",
    unverified: "尚未验证",
  },
  providers: { data: { items: [provider] } },
  task: { pending: false },
  toggle: fail,
  verify: fail,
  setEditing: fail,
  setClearing: fail,
};
const card = (patch = {}, model = {}) =>
  render(DeskProviderCard, {
    provider: { ...provider, ...patch },
    model: { ...controls, ...model },
    expanded: true,
    toggleDetails: fail,
  });
assert.match(card(), /当前配置已验证/);
assert.match(card(), /仅说明当次验证请求通过/);
assert.match(card(), /验证请求不测试附件/);
assert.match(card(), /仅提取正文/);
assert.match(card(), /aria-expanded="true"/);
assert.match(card({ capabilities: undefined }), /文字附件.*未知/s);
const stale = card({ verification: { ...receipt, state: "stale" } });
assert.match(stale, /历史验证记录.*历史 · 通过/s);
assert.doesNotMatch(stale, /ui-cap verified|>已启用<|当前配置已验证/);
assert.match(stale, /开关已开，暂不可用/);
assert.doesNotMatch(stale, /disabled=""[^>]*>关闭 AI/);
for (const state of [
  "stale",
  "unverified",
  "failed",
  "temporary_error",
  "verifying",
  "unknown",
]) {
  const markup = card({ enabled: false, verification: { ...receipt, state } });
  assert.match(markup, /disabled=""[^>]*>启用 AI/);
  assert.doesNotMatch(markup, /ui-cap verified|当前配置已验证/);
}
assert.doesNotMatch(card({ configured: false }), /ui-cap verified|>已启用</);
assert.doesNotMatch(
  card({}, { providers: { error: "旧记录" } }),
  /ui-cap verified|>已启用</,
);
assert.match(
  card({ verification: { state: "unverified", reason_code: "cancelled" } }),
  /验证已取消/,
);
assert.match(
  card(
    {},
    {
      taskId: "new",
      task: {
        pending: true,
        data: { task_id: "new", provider_id: provider.provider_id },
      },
    },
  ),
  /验证中/,
);
const task = {
  task_id: "old",
  provider_id: provider.provider_id,
  model: provider.model,
  state: "completed",
  cost: { state: "not_sent" },
};
const banner = (taskId) =>
  render(DeskProviders, {
    model: { ...controls, taskId, task: { pending: false, data: task } },
  });
assert.match(
  banner("old"),
  /当前配置的验证状态请以模型卡片为准.*未发送付费请求/s,
);
assert.doesNotMatch(banner("new"), /已完成|未发送付费请求/);
assert.doesNotMatch(banner("old"), /历史验证记录|当前模型的本地附件规则/);
console.log(
  "data task gates, plan, gap receipts, coverage and provider evidence passed",
);
