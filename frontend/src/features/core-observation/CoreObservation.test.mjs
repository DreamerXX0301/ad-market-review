import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
async function load(file) {
  const result = await build({
    configFile: false,
    root: new URL("../../../", import.meta.url).pathname,
    logLevel: "silent",
    build: {
      write: false,
      ssr: new URL(file, import.meta.url).pathname,
      minify: false,
    },
  });
  const entry = result.output.find(
    (item) => item.type === "chunk" && item.isEntry,
  );
  const code = entry.code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) =>
      `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
  );
  return import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
}
const ui = await load("./CoreObservation.tsx");
const helper = await load("./coreObservationPresentation.ts");
const client = await load("./coreObservationApi.ts");
const navigationHelper = await load("./coreObservationNavigation.ts");
assert.equal(
  navigationHelper.coreServerDay("2026-11-19", "2026-11-20"),
  "2026-11-20",
);
assert.equal(
  navigationHelper.coreServerDay("2026-11-20", "2026-11-19"),
  "2026-11-20",
);
assert.equal(navigationHelper.coreServerDay(undefined, "not-a-date"), "");
const { default: DiscoverySuggestions } = await load(
  "./CoreDiscoverySuggestions.tsx",
);
const { CoreResearchForm } = await load("./CorePoolEditor.tsx");
const render = (Component, props) =>
  renderToStaticMarkup(createElement(Component, props));
const visibleText = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'");
const day = "2026-11-19";
// Synthetic identities exist only in this test, never in the product pool.
const candidate = {
  candidate_id: "test-core-1",
  instrument_id: "600001.SH",
  name: "测试主板样本",
  scope: "mainboard_core",
  revision: 3,
  first_observed_date: "2026-11-16",
  observed_date: day,
  effective_date: day,
  knowledge_date: day,
  recorded_at_ms: 1795046400000,
  direction: "测试方向",
  batch: "同股再修复研究",
  paths: ["trend"],
  lifecycle: "focus",
  reason: "突破保持需要独立证据，不以入池代替价格理由。",
  evidence: [
    {
      date: day,
      title: "当日结构",
      detail: "截至当日已知的真实字段样式",
      url: "https://example.com/evidence",
    },
    { date: "2026-11-20", title: "不应提前展示", detail: "未来资料" },
  ],
  falsification: ["跌回已列压力之下，取消突破保持分支。"],
  quote: {
    date: day,
    open: 10,
    high: 11,
    low: 9.8,
    close: 10.8,
    volume: 10000,
    change_pct: 8,
  },
  facts: {
    return_ytd_pct: null,
    change_30d_pct: 0,
    limit_up_ytd: null,
    limit_up_ytd_observed: 2,
  },
  board_status: { date: day, consecutive: null, reason: "连板来源缺档" },
  analysis: {
    selection: {
      thesis: "收盘收复已列压力，保持待确认。",
      why_now: ["收盘高于前日高点。"],
      role_evidence: ["仅限列出研究样本。"],
      not_established: ["不能据单股确认新市场周期。"],
    },
    retention: {
      why: "保留持续池，不依赖每天重新入选。",
      what_changed: ["今天出现新的日线修复事实。"],
    },
    falsification: [
      {
        scope: "突破",
        condition: "收盘跌回10.50以下，推翻突破保持分支。",
        reference_date: "2026-11-18",
        price: 10.5,
        consequence: "取消这一参与分支",
        confirmation: "分钟未接入，盘后可核验",
        status: "等待保持确认",
      },
    ],
  },
  plan: {
    generated_date: day,
    target_date: "2026-11-20",
    status: "条件研究",
    action: "等待确认",
    handling: "等待确认，不形成已触发买点。",
    scenarios: [
      {
        label: "超预期",
        condition: "高开仍须开盘后保持。",
        confirmation: ["关联样本同档响应。"],
        invalidation: ["跌回已列参照以下。"],
        handling: ["满足条件才重新评估。"],
      },
    ],
  },
};

const empty = {
  version: "core-observation-v1",
  date: day,
  snapshot: null,
  candidates: [],
  research_pool: [],
  market: {},
  directions: [],
  sampling: { state: "not_enabled", minute_signals_verified: false },
  close_result: null,
};
const emptyHtml = render(ui.CoreObservationContent, { view: empty, date: day });
assert.match(emptyHtml, /持续观察池尚为空/);
assert.match(emptyHtml, /不会预置历史案例/);
assert.doesNotMatch(emptyHtml, /九阳|上海电影|600001/);
assert.doesNotMatch(emptyHtml, /core-tactical-tabs|core-auction-matrix/);
assert.doesNotMatch(emptyHtml, /core-growth-group|core-session-notice/);

const details = render(ui.CoreCandidateDetails, { candidate, date: day });
assert.match(details, /证伪条件/);
assert.match(details, /10\.50/);
assert.match(details, /取消这一参与分支/);
assert.match(details, /2026-11-20/);
assert.match(details, /关联样本同档响应/);
assert.match(details, /跌回已列参照以下/);
assert.match(details, /满足条件才重新评估/);
assert.match(details, /年内涨幅/);
assert.match(details, /待核验/);
assert.match(details, /已确认≥2次/);
assert.match(details, /0\.00%/);
assert.doesNotMatch(details, /不应提前展示|未来资料/);
assert.match(details, /MA、MACD、KDJ、BOLL/);
// Compact first view must retain every original condition behind disclosure.
const fiveConditions = ["突破", "结构", "趋势", "修复", "原失败修复"].map(
  (scope, index) => ({
    scope,
    condition: `完整触发条件${index}`,
    price: index + 10,
    reference_date: day,
    consequence: `原始后果${index}`,
    confirmation: `确认依据${index}`,
    status: `状态${index}`,
  }),
);
const compactFalsification = render(ui.CoreFalsification, {
  candidate: { ...candidate, analysis: { falsification: fiveConditions } },
});
const firstView = compactFalsification.split(
  '<details class="core-falsification-details"',
)[0];
assert.equal((firstView.match(/<li>/g) || []).length, 3);
assert.match(firstView, /原失败修复/);
assert.match(firstView, /修复/);
assert.match(firstView, /结构/);
assert.match(compactFalsification, /查看全部 5 项依据 · 另 2 项/);
assert.doesNotMatch(compactFalsification, /<details[^>]* open/);
for (let index = 0; index < fiveConditions.length; index++) {
  assert.match(compactFalsification, new RegExp(`完整触发条件${index}`));
  assert.match(compactFalsification, new RegExp(`原始后果${index}`));
  assert.match(compactFalsification, new RegExp(`确认依据${index}`));
}
const sourceTextCandidate = {
  ...candidate,
  board_status: {
    date: day,
    consecutive: 2,
    state: "sealed",
    source_text: {
      state: "reported",
      label: "7天4板",
      source_date: day,
      reason: "同日已匹配来源描述",
    },
  },
};
const sourceTextHtml = render(ui.CoreCandidateDetails, {
  candidate: sourceTextCandidate,
  date: day,
});
assert.match(sourceTextHtml, /7天4板/);
assert.match(sourceTextHtml, /2连板/);
assert.doesNotMatch(
  render(ui.CoreCandidateDetails, {
    candidate: {
      ...sourceTextCandidate,
      board_status: {
        ...sourceTextCandidate.board_status,
        source_text: {
          ...sourceTextCandidate.board_status.source_text,
          source_date: "2026-11-20",
        },
      },
    },
    date: day,
  }),
  /7天4板/,
);

const archivedHtml = render(ui.CoreCandidateDetails, {
  candidate: { ...candidate, lifecycle: "archived" },
  date: day,
});
assert.match(archivedHtml, /原参与假设已经撤销/);
assert.match(archivedHtml, /不自动恢复原资格/);

assert.equal(helper.scopeOf("003001.SZ"), "mainboard_core");
assert.equal(helper.scopeOf("301001.SZ"), "growth_arbitrage");
assert.equal(helper.scopeOf("688001.SH"), null);
assert.equal(helper.safeSourceLink("javascript:alert(1)"), undefined);
assert.equal(
  helper.observationMetrics(
    { ...candidate, quote: { ...candidate.quote, date: "2026-11-18" } },
    day,
  ).daily.known,
  false,
);
assert.equal(
  helper.observationMetrics(
    {
      ...candidate,
      facts: { return_ytd_pct: 20, return_ytd_coverage: { end: "2026-11-20" } },
    },
    day,
  ).ytd.known,
  false,
);
assert.equal(
  helper.filterCandidates([{ ...candidate, lifecycle: "archived" }], {
    direction: "",
    path: "",
    archived: false,
    query: "",
  }).length,
  0,
);
const nav = helper.coreChartNavigation([candidate], day);
assert.equal(nav.asOf, day);
assert.equal(nav.source, "market");
assert.equal(
  nav.initialPriceBasis,
  "forward",
  "core navigation initializes only this chart scope to forward basis",
);
assert.equal(nav.items[0].id, candidate.instrument_id);
const replayChart = helper.coreChartNavigation([candidate], "2026-11-18", day);
assert.equal(replayChart.observationDate, day);
assert.equal(replayChart.asOf, "2026-11-18");
assert.equal(replayChart.maxChartDate, "2026-11-18");
assert.equal(
  navigationHelper.coreWorkspaceDate("", {
    data: null,
    loading: false,
    error: "今日日期读取失败",
  }).state,
  "error",
);
assert.match(
  navigationHelper.coreWorkspaceDate("", {
    data: null,
    loading: false,
    error: "今日日期读取失败",
  }).reason,
  /读取失败/,
);
assert.equal(
  navigationHelper.coreWorkspaceDate("", {
    data: null,
    loading: true,
    error: "",
  }).state,
  "loading",
);
assert.equal(
  navigationHelper.coreWorkspaceDate("", {
    data: { date: "2026-11-20" },
    loading: false,
    error: "",
  }).date,
  "2026-11-20",
);
assert.equal(
  navigationHelper.coreWorkspaceDate("2026-11-18", {
    data: null,
    loading: false,
    error: "失败",
  }).date,
  "2026-11-18",
);
const published = ["2026-11-17", "2026-11-18", "2026-11-19"];
const historicalSearch = navigationHelper.coreStockSelection(
  candidate.instrument_id,
  "2026-11-18",
  "2026-11-20",
  published,
);
assert.equal(
  historicalSearch.asOf,
  "2026-11-18",
  "historical global search cannot use a later close",
);
assert.equal(historicalSearch.navigation.initialPriceBasis, "forward");
assert.equal(historicalSearch.navigation.maxChartDate, "2026-11-18");
assert.equal(
  navigationHelper.coreStockSelection(
    candidate.instrument_id,
    "2026-11-20",
    "2026-11-20",
    published,
  ).asOf,
  day,
);
const rejectedFutureList = navigationHelper.coreStockSelection(
  candidate.instrument_id,
  "2026-11-20",
  "2026-11-20",
  published,
  { ...nav, asOf: "2026-11-21", items: [...nav.items, { id: "600002.SH" }] },
);
assert.equal(rejectedFutureList.asOf, day);
assert.equal(
  rejectedFutureList.navigation.items.length,
  1,
  "a rejected future list is not retained as historical navigation",
);
assert.equal(
  navigationHelper.coreStockSelection(
    candidate.instrument_id,
    "2026-11-20",
    "2026-11-20",
    ["2026-11-17"],
    nav,
  ).asOf,
  day,
  "verified snapshot basis takes precedence over stale bootstrap dates",
);
assert.equal(
  navigationHelper.coreStockSelection(
    candidate.instrument_id,
    "2026-11-20",
    "2026-11-20",
    [...published, "2026-11-21"],
    { ...nav, asOf: "2026-11-21" },
  ).asOf,
  day,
);
assert.equal(
  navigationHelper.coreStockSelection(
    candidate.instrument_id,
    "2026-11-16",
    "2026-11-20",
    published,
  ),
  null,
);
assert.equal(
  navigationHelper.coreStockSelection(
    candidate.instrument_id,
    "",
    undefined,
    published,
  ),
  null,
);

const growth = {
  ...candidate,
  candidate_id: "test-growth",
  instrument_id: "300001.SZ",
  name: "测试套利样本",
  scope: "growth_arbitrage",
  paths: ["emotion"],
};
const viewHtml = render(ui.CoreObservationContent, {
  view: {
    ...empty,
    snapshot: { snapshot_id: "test-only" },
    candidates: [candidate, growth],
  },
  date: day,
});
assert.match(viewHtml, /主板核心观察/);
assert.match(viewHtml, /创业板套利观察/);
assert.match(viewHtml, /core-growth-group/);
assert.match(viewHtml, /测试套利样本/);

const directionProps = {
  view: {
    ...empty,
    candidates: [candidate],
    next_session_plan: {
      action: "观察修复",
      target_date: "2026-11-20",
      basis: ["当日同口径环境支持仍待复核。"],
    },
    directions: [
      {
        name: "测试方向",
        scope: "mainboard_core",
        basis: ["仅限已列样本。"],
        watch: [{ name: "测试主板样本", role: "同组相对强弱观察" }],
        old_new_cycle: {
          old: "原批次出现结构反证。",
          new: "同股再修复另作候选。",
          boundary: "单股修复不认证市场新周期。",
        },
        confirm: ["开盘后保持参照并核对同档响应。"],
        deny: ["原参照未收复，不能写成未来再次失守。"],
      },
    ],
  },
};
const directionHtml =
  render(ui.CoreDirectionOverview, directionProps) +
  render(ui.CoreDirectionGroups, directionProps);
assert.match(directionHtml, /市场环境/);
assert.match(directionHtml, /测试方向.*1只.*1 涨.*0 平.*0 跌/);
assert.match(directionHtml, /观察与否定要点/);
assert.doesNotMatch(directionHtml, /人工批次标签不自动认证|原批次出现结构反证/);
assert.match(directionHtml, /原参照未收复/);

// Source zero and missing coverage must stay distinct in the new market card.
const completeCounts = {
  date: day,
  scope: "沪深留存来源，不是主板专属统计",
  up: { complete: true, confirmed_count: 76 },
  down: { complete: true, confirmed_count: 0 },
};
const marketCountsHtml = (event_counts) =>
  render(ui.CoreDirectionOverview, {
    view: { ...empty, market: { event_counts } },
  });
const completeMarket = marketCountsHtml(completeCounts);
assert.match(completeMarket, />76<\/strong>/);
assert.match(completeMarket, />0<\/strong>/);
assert.match(completeMarket, /不是主板专属统计/);
assert.match(completeMarket, /涨停与炸板须具备同日同范围核验结果/);
const missingMarket = marketCountsHtml({
  ...completeCounts,
  down: { complete: false, confirmed_count: 0 },
});
assert.doesNotMatch(missingMarket, />0<\/strong>/);
assert.match(missingMarket, />已核 0<\/strong>/);
const partialMarket = marketCountsHtml({
  ...completeCounts,
  up: {
    complete: false,
    confirmed_count: 88,
    candidate_count: 151,
    unknown_count: 63,
  },
});
assert.match(partialMarket, />已核 88<\/strong>/);
assert.match(partialMarket, /151个来源候选 · 63个未核/);
assert.doesNotMatch(partialMarket, />88<\/strong>/);
assert.doesNotMatch(
  marketCountsHtml({ ...completeCounts, date: "2026-11-20" }),
  />76<\/strong>/,
);

const sessionHtml = render(ui.CoreObservationContent, {
  view: {
    ...empty,
    date: "2026-11-20",
    kind: "session_plan",
    snapshot: {
      kind: "session_plan",
      session_date: "2026-11-20",
      basis_date: day,
    },
    candidates: [candidate],
    close_result: null,
  },
  date: "2026-11-20",
});
assert.match(sessionHtml, /依据 11-19 收盘/);
assert.doesNotMatch(sessionHtml, /core-session-notice/);
assert.match(sessionHtml, /2026-11-19 依据日收盘/);
assert.doesNotMatch(sessionHtml, /2026-11-20 收盘 · 元|所选日收盘事实/);
assert.match(
  sessionHtml,
  /不应提前展示/,
  "a note known on the selected session date is separate from yesterday's quote basis",
);
const oldWithCurrentPool = render(ui.CoreObservationContent, {
  view: {
    ...empty,
    date: "2026-11-18",
    today_pool_date: "2026-11-20",
    today_pool: [candidate],
  },
  date: "2026-11-18",
});
assert.match(oldWithCurrentPool, /今日维护档案/);
assert.match(oldWithCurrentPool, /不加入下方历史候选/);
assert.match(oldWithCurrentPool, /所选日尚无当时已知的候选/);
assert.doesNotMatch(oldWithCurrentPool, /测试主板样本研究详情/);
const noSnapshotPool = {
  ...empty,
  date: "2026-11-20",
  today: "2026-11-20",
  kind: "no_snapshot",
  today_pool_date: "2026-11-20",
  research_pool: [candidate],
};
assert.equal(
  navigationHelper.coreViewChartDate(noSnapshotPool, "2026-11-20", []),
  null,
);
const noBasisHtml = render(ui.CoreObservationContent, {
  view: noSnapshotPool,
  date: "2026-11-20",
  onStock() {},
});
assert.match(noBasisHtml, /另有 1 只缺依据日行情已折叠/);
assert.doesNotMatch(noBasisHtml, /core-candidate-button/);
const withBasis = {
  ...noSnapshotPool,
  basis_snapshot: {
    ...empty,
    date: day,
    snapshot: { kind: "daily_close", snapshot_id: "test-basis-only" },
  },
};
assert.equal(
  navigationHelper.coreViewChartDate(withBasis, "2026-11-20", []),
  day,
);
assert.equal(
  navigationHelper.coreViewChartDate(noSnapshotPool, "2026-11-20", published),
  day,
);
assert.equal(
  navigationHelper.coreViewChartDate(
    {
      ...withBasis,
      basis_snapshot: { ...withBasis.basis_snapshot, date: "2026-11-21" },
    },
    "2026-11-20",
    [],
  ),
  null,
);

const processHtml = render(ui.CoreProcessAndClose, {
  view: {
    ...empty,
    sampling: {
      settings: { enabled: true },
      acceptance: { minute_signals_verified: false },
      execution: {
        date: day,
        batch_count: 1,
        sample_count: 1,
        valid_sample_count: 1,
        succeeded_batch_count: 1,
      },
      samples: [
        {
          quote: {
            instrument_id: candidate.instrument_id,
            received_at_ms: 1795046400000,
            source_time_ms: 1795046340000,
            quote_time_ms: null,
          },
          state: {
            valid: true,
            continuity: "reseeded",
            reason: "有效批次重计样",
          },
        },
      ],
    },
    close_result: {
      date: day,
      state: "published_daily",
      reason: "收盘事实独立留存。",
    },
  },
});
assert.match(processHtml, /批次来源/);
assert.match(processHtml, /已执行采样/);
assert.match(processHtml, /信号未核验/);
assert.match(processHtml, /全池当日有效样本（按当时核验）1 \/ 1 条/);
assert.doesNotMatch(processHtml, /竞价 \/ 分钟信号未核验/);
assert.match(processHtml, /逐股报价时刻.*未核验/);
assert.match(processHtml, /已重新计样/);
assert.match(processHtml, /采样已开启/);
assert.match(processHtml, /收盘结果/);
assert.match(processHtml, /当前样本待核验/);
assert.match(processHtml, /当时批次通过/);
const staleProcessHtml = render(ui.CoreProcessAndClose, {
  view: {
    ...empty,
    sampling: {
      freshness: { state: "missed", label: "已过当前分钟，尚无新鲜样本" },
      samples: [
        {
          quote: { instrument_id: candidate.instrument_id },
          state: { valid: true, continuity: "continuous_batch_samples" },
          current_valid: false,
          current_reason: "已过分钟槽",
        },
      ],
    },
  },
});
assert.match(staleProcessHtml, /已过当前分钟，尚无新鲜样本/);
assert.match(staleProcessHtml, /当前样本待核验/);
assert.doesNotMatch(staleProcessHtml, /最近窗口内样本有效/);
assert.match(staleProcessHtml, /原留存连续性/);

const input = helper.researchInput(candidate);
assert.equal(
  helper.validateResearch(
    { ...input, evidence: [candidate.evidence[0]] },
    candidate.instrument_id,
  ),
  "",
);
assert.match(
  helper.validateResearch(input, candidate.instrument_id),
  /不晚于观察日/,
);
assert.match(
  helper.validateResearch(
    { ...input, evidence: [candidate.evidence[0]], falsification: [] },
    candidate.instrument_id,
  ),
  /证伪条件/,
);
assert.equal("instrument_id" in input, false);
assert.equal("revision" in input, false);
assert.equal(client.coreObservationPath(day), `/core-observation?date=${day}`);

const suggestion = {
  instrument_id: candidate.instrument_id,
  name: candidate.name,
  scope: candidate.scope,
  direction: candidate.direction,
  paths: ["trend"],
  selection_reason: "本地留存价格结构符合复核条件；尚未认证核心。",
  evidence: [candidate.evidence[0]],
  falsification: ["生成日压力未收复，不能采用突破保持假设。"],
  source_date: day,
  source_fingerprint: "test-only-source-fingerprint",
};
const suggestionBefore = structuredClone(suggestion);
const seed = helper.discoverySeed(suggestion, "2026-11-20");
assert.equal(seed.research.observed_date, "2026-11-20");
assert.equal(seed.source_date, day);
assert.equal(seed.research.lifecycle, "trial");
assert.deepEqual(seed.research.paths, ["trend"]);
assert.equal(seed.research.reason, suggestion.selection_reason);
assert.deepEqual(seed.research.evidence, suggestion.evidence);
assert.deepEqual(seed.research.falsification, suggestion.falsification);
seed.research.evidence[0].detail = "test mutation";
assert.deepEqual(
  suggestion,
  suggestionBefore,
  "editing an admission draft cannot mutate a published suggestion",
);
assert.equal(helper.discoverySeed(suggestion, "2026-11-18"), null);
assert.equal(helper.datedDiscoveries([suggestion], "2026-11-18").length, 0);

const discoveryView = {
  ...empty,
  date: "2026-11-20",
  today_pool_date: "2026-11-20",
  discovery: {
    state: "ready",
    suggestions: [suggestion],
    known_time_notice: "本次是回看发现，不回填历史计划。",
  },
};
const discoveredHtml = render(DiscoverySuggestions, {
  view: discoveryView,
  date: "2026-11-20",
  onAdopt() {},
});
assert.match(discoveredHtml, /自动发现来源记录/);
assert.match(discoveredHtml, /原始发现记录/);
assert.match(discoveredHtml, /原始发现依据日.*2026-11-19/);
assert.match(discoveredHtml, /补充观察（可选）/);
assert.doesNotMatch(discoveredHtml, /确认后才纳入|仍需明确保存/);
assert.match(discoveredHtml, /可预填 2026-11-20 补充记录/);
const oldDiscoveryHtml = render(DiscoverySuggestions, {
  view: discoveryView,
  date: "2026-11-18",
  onAdopt() {},
});
assert.doesNotMatch(oldDiscoveryHtml, /测试主板样本|补充观察（可选）/);
const maintainedHtml = render(DiscoverySuggestions, {
  view: {
    ...discoveryView,
    today_pool: [{ ...candidate, lifecycle: "archived" }],
  },
  date: "2026-11-20",
  onAdopt() {},
  onMaintain() {},
});
assert.match(maintainedHtml, /查看持续档案/);
assert.match(maintainedHtml, /退出重点/);
assert.doesNotMatch(maintainedHtml, /补充观察（可选）/);
let savedByRender = false;
const prefilledHtml = render(CoreResearchForm, {
  seed: helper.discoverySeed(suggestion, "2026-11-20"),
  date: "2026-11-18",
  onSaved() {
    savedByRender = true;
  },
  onReload() {},
});
assert.equal(savedByRender, false);
assert.match(prefilledHtml, /由复盘发现预填/);
assert.match(prefilledHtml, /服务端今日 2026-11-20/);
assert.match(prefilledHtml, /本地留存价格结构符合复核条件/);
assert.match(prefilledHtml, /生成日压力未收复/);
assert.match(prefilledHtml, /纳入研究候选/);

// Unknown current-day evidence must not masquerade as a saved focus stage.
const summaryCandidate = {
  ...candidate,
  summary_only: true,
  management: "automatic",
  quote: null,
  facts: {},
  plan: null,
  analysis: {
    stage: {
      code: "unknown",
      label: "待核验",
      reasons: ["缺当日行情"],
      source_basis_date: day,
    },
  },
};
assert.equal(helper.candidateStage(summaryCandidate).code, "unknown");
const summaryHtml = render(ui.CoreObservationContent, {
  view: {
    ...empty,
    observation_summary: [summaryCandidate],
    research_pool: [],
  },
  date: day,
});
assert.match(summaryHtml, /另有 1 只缺依据日行情已折叠/);
assert.match(summaryHtml, /未留存当日有效日线/);
assert.doesNotMatch(
  summaryHtml,
  /core-candidate-button|data-stage="focus"|报价未知/,
);

const queue = Array.from({ length: 10 }, (_, index) => ({
  ...candidate,
  candidate_id: `test-focus-${index}`,
  instrument_id: `6000${String(index).padStart(2, "0")}.SH`,
  observation_priority: index === 0 ? "retained" : "focus",
  lifecycle: index === 1 ? "archived" : "focus",
}));
assert.deepEqual(
  queue
    .filter((item) => helper.attentionMatches(item, "archived"))
    .map((item) => item.candidate_id),
  [queue[1].candidate_id],
);
const queueBefore = structuredClone(queue);
assert.deepEqual(
  helper.focusedCandidates(queue).map((item) => item.candidate_id),
  queue.slice(2, 7).map((item) => item.candidate_id),
);
assert.deepEqual(
  queue,
  queueBefore,
  "view filtering cannot modify the frozen pool",
);
const queueHtml = render(ui.CoreObservationContent, {
  view: {
    ...empty,
    candidates: queue,
    snapshot: { snapshot_id: "test-focus-only", kind: "daily_close" },
  },
  date: day,
});
assert.equal(
  (queueHtml.match(/class="core-candidate-button"/g) || []).length,
  5,
);
assert.match(queueHtml, /查看全部候选 \/ 风险/);
assert.equal((details.match(/role="tab"/g) || []).length, 6);
assert.equal((details.match(/role="tabpanel"/g) || []).length, 6);
assert.equal((details.match(/role="tabpanel"[^>]*hidden=""/g) || []).length, 5);
assert.match(details, /role="tab"[^>]*aria-selected="true"[^>]*>判断与证伪/);
const planTabHtml = render(ui.CoreCandidateDetails, {
  candidate,
  date: day,
  initialTab: "plan",
});
assert.match(planTabHtml, /role="tab"[^>]*aria-selected="true"[^>]*>次日计划/);
assert.match(
  planTabHtml,
  /role="tabpanel"[^>]*id="[^"]*-plan-panel"[^>]*aria-labelledby="[^"]*-plan-tab">/,
);
assert.doesNotMatch(planTabHtml, /echarts-for-react|chart-canvas/);

// Exercise the real pure backend reducer in memory. Test bars and identities
// never enter SQLite, the worker, a provider, or a product publication.
const engineFile = fileURLToPath(
  new URL(
    "../../../../backend/app/services/core_observation_engine.py",
    import.meta.url,
  ),
);
const calendar = [];
for (let offset = 0; offset < 50; offset += 1) {
  const stamp = new Date(Date.UTC(2026, 9, 1 + offset));
  if (stamp.getUTCDay() !== 0 && stamp.getUTCDay() !== 6)
    calendar.push(stamp.toISOString().slice(0, 10));
}
calendar.push("2026-11-20");
const basisHistory = calendar
  .filter((d) => d <= day)
  .map((d) => ({
    date: d,
    open: 11,
    high: 11.5,
    low: 10.5,
    close: 11,
    volume: 10000,
  }));
const failedQuote = {
  date: day,
  open: 11.4,
  high: 12,
  low: 9.9,
  close: 9.9,
  volume: 20000,
  change_pct: -10,
};
basisHistory[basisHistory.length - 1] = failedQuote;
const allLives = Object.keys(helper.lifecycleLabels);
const engineCandidates = allLives.map((lifecycle, i) => ({
  ...candidate,
  candidate_id: `test-actual-engine-${i}`,
  instrument_id: i === allLives.length - 1 ? "300001.SZ" : `60000${i + 1}.SH`,
  scope: i === allLives.length - 1 ? "growth_arbitrage" : "mainboard_core",
  lifecycle,
  evidence: [candidate.evidence[0]],
  quote: failedQuote,
  history: basisHistory,
  history_quality: {
    comparable: true,
    anchor: day,
    price_basis: "forward_event_affine",
  },
  facts: { ...candidate.facts, change_pct: -10 },
  board_status: { date: day, state: "limit_down", consecutive: null },
}));
const engineRun = JSON.parse(
  execFileSync(
    "python3",
    [
      "-B",
      "-c",
      `
import importlib.util,json,sys,pathlib
sys.path.insert(0,str(pathlib.Path(sys.argv[1]).parents[2]))
spec=importlib.util.spec_from_file_location('core_observation_ssr_test',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
v=json.load(sys.stdin)
daily=m.build_observation_snapshot(v['day'],v['candidates'],v['market'],v['calendar'],source={'kind':'daily_close','basis_date':v['day']})
session=m.build_observation_snapshot('2026-11-20',v['candidates'],v['market'],v['calendar'],source={'kind':'session_plan','basis_date':v['day']})
print(json.dumps({'daily':daily,'session':session,'labels':m.LIFECYCLE_LABELS},ensure_ascii=False))
`,
      engineFile,
    ],
    {
      input: JSON.stringify({
        day,
        candidates: engineCandidates,
        calendar,
        market: {
          scope: "retained_shsz_market",
          scope_notice: "沿用沪深留存背景，不是主板专属统计。",
          stage: {
            code: "divergence",
            label: "分化",
            summary: "同口径样本分化。",
            reasons: ["原背景事实。"],
            limitations: ["不是完整情绪周期。"],
          },
          entry_gate: {
            status: "wait",
            label: "等待确认",
            reasons: ["原规则门槛待确认。"],
          },
        },
      }),
      encoding: "utf8",
    },
  ),
);
assert.deepEqual(
  engineRun.labels,
  helper.lifecycleLabels,
  "backend lifecycle enum labels must match pool controls and stock badges",
);
for (const actual of engineRun.daily.candidates) {
  const html = render(ui.CoreCandidateDetails, {
    candidate: actual,
    date: day,
  });
  assert.match(html, /曾走高，最终收盘跌停/);
  assert.match(html, /完整收盘与分钟确认分别核验/);
  assert.match(html, /暂不参与原计划/);
  assert.match(html, /偏强候选|分歧待确认/);
  assert.doesNotMatch(html, /\[object Object\]|undefined|NaN/);
}
const dailyDirectionView = {
  ...engineRun.daily,
  kind: "daily_close",
  snapshot: { kind: "daily_close", snapshot_id: "test-engine-only" },
};
const actualDailyHtml =
  render(ui.CoreDirectionOverview, { view: dailyDirectionView }) +
  render(ui.CoreDirectionGroups, {
    view: dailyDirectionView,
    candidates: dailyDirectionView.candidates,
    factDate: day,
  });
assert.match(actualDailyHtml, /市场环境/);
assert.match(actualDailyHtml, /不是主板专属统计/);
assert.match(actualDailyHtml, /观察与否定要点/);
const actualSessionHtml = render(ui.CoreObservationContent, {
  view: {
    ...engineRun.session,
    kind: "session_plan",
    snapshot: {
      kind: "session_plan",
      basis_date: day,
      session_date: "2026-11-20",
      snapshot_id: "test-session-only",
    },
  },
  date: "2026-11-20",
  initialPoolStatus: "all",
});
assert.match(actualSessionHtml, /2026-11-19 依据日收盘/);
assert.match(actualSessionHtml, /依据 11-19 收盘/);
assert.doesNotMatch(actualSessionHtml, /2026-11-20 收盘 · 元/);
// Render the system-written three-period briefing from the real reducer.
const briefs = await load("./CoreObservationBriefs.tsx");
const primaryHelper = await load("./corePrimaryJudgment.ts");
assert.ok(engineRun.daily.briefing, "the frozen reducer supplies the briefing");
for (const period of ["intraday", "after_close", "next_session"]) {
  const briefingHtml = render(briefs.default, {
    view: engineRun.daily,
    initialPeriod: period,
  });
  assert.match(briefingHtml, /系统观察与预案/);
  assert.match(briefingHtml, /core-brief-matrix/);
  assert.match(
    briefingHtml,
    /股票.*方向.*定性结论.*走强 \/ 保持条件.*走弱 \/ 放弃条件/,
  );
  assert.match(briefingHtml, /测试主板样本/);
  assert.match(briefingHtml, /展开依据/);
  assert.match(briefingHtml, /core-brief-evidence-row" hidden=""/);
  assert.doesNotMatch(briefingHtml, /\[object Object\]|undefined|NaN/);
}
const nextSystemItem = engineRun.daily.briefing.sections.next_session.items[0];
assert.equal(
  briefs.systemObservationFor(engineRun.daily, nextSystemItem.instrument_id)
    .why_watch,
  nextSystemItem.why_watch,
);
const futureBrief = {
  ...engineRun.daily,
  briefing: { ...engineRun.daily.briefing, date: "2026-11-20" },
};
assert.deepEqual(
  briefs.systemObservationFor(futureBrief, nextSystemItem.instrument_id),
  {},
);
assert.doesNotMatch(
  render(briefs.default, { view: futureBrief }),
  /测试主板样本/,
  "a later or stale-date briefing must not contaminate the selected day",
);
const futureEntry = structuredClone(engineRun.daily);
futureEntry.briefing.sections.next_session.items.unshift({
  ...nextSystemItem,
  name: "未来不应展示的研究判断",
  evidence_date: "2026-11-20",
});
assert.doesNotMatch(
  render(briefs.default, { view: futureEntry, initialPeriod: "next_session" }),
  /未来不应展示/,
);
const boundedBrief = structuredClone(engineRun.daily);
boundedBrief.briefing.sections.next_session.items = Array.from(
  { length: 5 },
  (_, index) => ({
    ...nextSystemItem,
    instrument_id: `60001${index}.SH`,
    name: `测试重点${index}`,
    scope: "mainboard_core",
  }),
);
boundedBrief.briefing.retained_risks = [
  {
    ...nextSystemItem,
    instrument_id: "600099.SH",
    name: "需复核的旧核心",
    priority: "retained",
    observation_role: "retained_risk",
    evidence_date: day,
    summary: "原失败参照仍未收复，继续下跌风险待核验。",
    primary_judgment: {
      ...nextSystemItem.primary_judgment,
      scenario: "risk_defense",
      label: "风险防守",
      summary: "原失败参照仍未收复，继续下跌风险待核验。",
      key_condition: {
        ...nextSystemItem.primary_judgment.key_condition,
        text: "核对原失败参照与最新低点，未收复前保留风险。",
      },
    },
    watch_next: ["核对原失败参照与最新低点，未收复前保留风险。"],
  },
];
const boundedBriefHtml = render(briefs.default, {
  view: boundedBrief,
  initialPeriod: "next_session",
});
const normalPrefix = boundedBriefHtml.split('class="core-brief-retained"')[0];
assert.equal((normalPrefix.match(/>测试重点\d<\/strong>/g) || []).length, 5);
assert.match(
  boundedBriefHtml,
  /<details class="core-brief-retained"><summary>已降级核心 · 风险复核 · 1只/,
);
assert.match(boundedBriefHtml, /需复核的旧核心/);
assert.match(boundedBriefHtml, /核对原失败参照与最新低点/);
const riskOnly = structuredClone(boundedBrief);
riskOnly.briefing.sections.next_session.items = [];
assert.match(
  render(briefs.default, { view: riskOnly, initialPeriod: "next_session" }),
  /需复核的旧核心/,
  "retained downside evidence remains visible even when the current focus pool is empty",
);
const disclosedContent = render(ui.CoreSessionArchive, {
  view: dailyDirectionView,
  dates: [],
});
assert.match(disclosedContent, /当日正式收盘投影/);
assert.match(disclosedContent, /core-brief-matrix/);
assert.doesNotMatch(disclosedContent, /core-tactical-tabs|盘中自动观察设置/);

// Every selected stock uses the correct system period and its own next conditions.
const periodNames = {
  intraday: "本次盘中独有结论",
  after_close: "本次盘后独有结论",
  next_session: "本次次日独有结论",
};
const selectedPeriods = structuredClone(engineRun.daily);
for (const [period, assessment] of Object.entries(periodNames)) {
  selectedPeriods.briefing.sections[period].items[0].assessment = assessment;
  selectedPeriods.briefing.sections[period].items[0].primary_judgment.summary =
    assessment;
}
for (const [period, assessment] of Object.entries(periodNames)) {
  const selectedHtml = render(briefs.CoreCandidateBrief, {
    view: selectedPeriods,
    instrumentId: nextSystemItem.instrument_id,
    period,
  });
  assert.match(selectedHtml, /失效条件/);
  assert.match(selectedHtml, /展开判断依据与原始观察记录/);
  assert.ok(selectedHtml.includes(assessment));
  for (const other of Object.values(periodNames).filter(
    (value) => value !== assessment,
  ))
    assert.ok(!selectedHtml.includes(other));
  const selectedSummary = selectedHtml.split(
    '<details class="core-selected-evidence">',
  )[0];
  assert.doesNotMatch(selectedSummary, /修复预期|下跌风险|止跌迹象/);
  assert.match(selectedSummary, /core-primary-conditions/);
}
assert.equal(
  render(briefs.CoreCandidateBrief, {
    view: futureBrief,
    instrumentId: nextSystemItem.instrument_id,
    period: "next_session",
  }),
  "",
  "a future briefing must not populate current stock details",
);
assert.match(
  render(briefs.CoreCandidateBrief, {
    view: boundedBrief,
    instrumentId: "600099.SH",
    period: "after_close",
  }),
  /风险防守.*核对原失败参照/,
  "opening a retained stock keeps its system risk review available",
);
assert.match(
  render(briefs.default, {
    view: engineRun.session,
    initialPeriod: "after_close",
  }),
  /所选日收盘尚未形成/,
  "a primary overview must not hide that the selected day's close is still unavailable",
);
const selectedSession = render(briefs.CoreCandidateBrief, {
  view: engineRun.session,
  instrumentId: nextSystemItem.instrument_id,
  period: "after_close",
});
assert.doesNotMatch(selectedSession, /所选日依据<\/span>/);
assert.match(selectedSession, /原始依据 2026-11-19/);

// A newly known current pool can use dated real-close background without a historical admission.
const backgroundDay = "2026-11-20";
const backgroundCandidate = {
  ...engineRun.daily.candidates[0],
  effective_date: backgroundDay,
  knowledge_date: backgroundDay,
  observed_date: backgroundDay,
  background_only: true,
  facts: {
    ...engineRun.daily.candidates[0].facts,
    basis_date: day,
    return_ytd_pct: 12.34,
    return_ytd_coverage: { end: day },
    change_30d_pct: 34.56,
    change_30d_coverage: { end: day },
  },
  basis_analysis: engineRun.daily.candidates[0].analysis,
  analysis: {
    stage: {
      code: "unknown",
      label: "当日强弱待核验",
      basis_date: backgroundDay,
      source_basis_date: day,
    },
  },
};
const backgroundView = {
  ...empty,
  date: backgroundDay,
  today: backgroundDay,
  kind: "no_snapshot",
  candidates: [],
  observation_summary: [backgroundCandidate],
  briefing: engineRun.session.briefing,
  research_background: {
    date: backgroundDay,
    basis_date: day,
    candidates: [backgroundCandidate],
    market: { ...engineRun.daily.market, event_counts: completeCounts },
  },
};
assert.equal(helper.coreResearchBackground(backgroundView).basis_date, day);
const backgroundHtml =
  render(ui.CoreDirectionOverview, { view: backgroundView }) +
  render(ui.CoreObservationContent, {
    view: backgroundView,
    date: backgroundDay,
    initialPoolStatus: "all",
  });
assert.match(backgroundHtml, /2026-11-19 收盘依据/);
assert.match(backgroundHtml, /2026-11-19收盘依据 · 2026-11-20观察/);
assert.match(backgroundHtml, />9\.90<\/strong>/);
assert.match(backgroundHtml, /\+12\.34%/);
assert.match(backgroundHtml, /\+34\.56%/);
assert.match(backgroundHtml, /当日强弱待核验/);
assert.match(backgroundHtml, /11\/19依据/);
assert.match(backgroundHtml, />76<\/strong>/);
assert.match(backgroundHtml, />0<\/strong>/);
assert.doesNotMatch(backgroundHtml, /2026-11-20 收盘 · 元/);
assert.deepEqual(
  backgroundView.candidates,
  [],
  "the background does not manufacture a current frozen candidate projection",
);
assert.equal(
  navigationHelper.coreViewChartDate(backgroundView, backgroundDay, [
    "2026-11-17",
  ]),
  day,
);
const backgroundHistorical = {
  ...backgroundView,
  date: day,
  observation_summary: [backgroundCandidate],
};
assert.equal(helper.coreResearchBackground(backgroundHistorical), null);
const backgroundHistoryHtml = render(ui.CoreObservationContent, {
  view: backgroundHistorical,
  date: day,
});
assert.doesNotMatch(
  backgroundHistoryHtml,
  /9\.90|\+12\.34%|\+34\.56%|最新收盘研究背景/,
);
const futureBackground = structuredClone(backgroundView);
futureBackground.research_background.basis_date = "2026-11-21";
assert.equal(helper.coreResearchBackground(futureBackground), null);
assert.doesNotMatch(
  render(ui.CoreObservationContent, {
    view: futureBackground,
    date: backgroundDay,
  }),
  /9\.90|\+12\.34%|\+34\.56%|最新收盘研究背景/,
);
assert.doesNotMatch(
  render(ui.CoreCandidateDetails, {
    view: futureBackground,
    candidate: backgroundCandidate,
    date: backgroundDay,
  }),
  /9\.90|\+12\.34%|\+34\.56%/,
);
assert.doesNotMatch(
  render(ui.CoreObservationContent, { view: backgroundView, date: day }),
  /9\.90|\+12\.34%|\+34\.56%/,
);
const unanchoredMetrics = structuredClone(backgroundView);
unanchoredMetrics.research_background.candidates[0].facts.basis_date =
  "2026-11-18";
assert.doesNotMatch(
  render(ui.CoreObservationContent, {
    view: unanchoredMetrics,
    date: backgroundDay,
  }),
  /\+12\.34%|\+34\.56%/,
);
const conflictingQuote = structuredClone(backgroundView);
conflictingQuote.research_background.candidates[0].quote.date = backgroundDay;
assert.equal(
  helper.coreBackgroundCandidate(conflictingQuote, backgroundCandidate),
  null,
);

const sessionBrief = render(briefs.default, {
  view: engineRun.session,
  initialPeriod: "intraday",
});
assert.match(sessionBrief, /行情依据 2026-11-19.*依据 2026-11-19/);

// Qualification, homepage length, and minute collection have distinct scopes.
const assessment = (state, label = state) => ({
  version: "core-observation-attention-v1",
  state,
  label,
  basis_date: day,
  reasons: [`系统依据：${state}`],
  core_status: "unverified",
});
const evaluated = Array.from({ length: 9 }, (_, index) => ({
  ...candidate,
  candidate_id: `test-evaluated-${index}`,
  instrument_id: `6001${String(index).padStart(2, "0")}.SH`,
  name: `评估样本${index}`,
  observation_priority: "retained",
  system_observation_priority: index < 7 ? "focus" : "retained",
  attention_order: [index < 7 ? 0 : 4, 8 - index],
  attention_assessment: assessment(
    index < 7 ? "focus" : index === 7 ? "candidate" : "risk",
  ),
}));
const evaluatedView = {
  ...empty,
  snapshot: { snapshot_id: "test-evaluated", kind: "daily_close" },
  candidates: evaluated,
  sampling: {
    selection_date: day,
    effective_instrument_ids: evaluated
      .slice(0, 5)
      .map((item) => item.instrument_id),
    selection_exclusions: [
      {
        instrument_id: evaluated[6].instrument_id,
        reason: "本档分钟上限5只；仍保留完整评估。",
      },
    ],
  },
};
assert.equal(helper.focusedCandidates(evaluated, Infinity).length, 7);
assert.equal(
  helper.focusedCandidates(evaluated, Infinity)[0].name,
  "评估样本6",
);
const compactEvaluated = render(ui.CoreObservationContent, {
  view: evaluatedView,
  date: day,
});
assert.equal(
  (compactEvaluated.match(/class="core-candidate-button"/g) || []).length,
  5,
);
assert.ok(compactEvaluated.includes("展开全部7只重点"));
const expandedEvaluated = render(ui.CoreObservationContent, {
  view: evaluatedView,
  date: day,
  initialExpandedFocus: true,
});
assert.equal(
  (expandedEvaluated.match(/class="core-candidate-button"/g) || []).length,
  7,
);
const fullEvaluated = render(ui.CoreObservationContent, {
  view: evaluatedView,
  date: day,
  initialPoolStatus: "all",
});
assert.equal(
  (fullEvaluated.match(/class="core-candidate-button"/g) || []).length,
  9,
);
assert.ok(fullEvaluated.includes("本档分钟上限5只；仍保留完整评估。"));
assert.equal(
  (
    render(ui.CoreObservationContent, {
      view: evaluatedView,
      date: day,
      initialPoolStatus: "risk",
    }).match(/class="core-candidate-button"/g) || []
  ).length,
  1,
);
assert.ok(fullEvaluated.includes("搜索持续池"));
const { CoreEvaluationProgress } = await load("./CorePoolEditor.tsx");
const manualPending = {
  ...candidate,
  management: "manual",
  observation_priority: undefined,
  system_observation_priority: undefined,
  attention_assessment: undefined,
  analysis: undefined,
};
assert.equal(helper.observationPriority(manualPending), "retained");
assert.equal(helper.candidateStage(manualPending).code, "unknown");
const pendingProgress = render(CoreEvaluationProgress, { item: manualPending });
assert.ok(
  pendingProgress.includes("待系统评估") &&
    pendingProgress.includes("准备来源 → 核验结构 → 更新观察层级"),
);

// Real membership provenance is distinct from a research direction and quote date.
const membership = (kind, name, code, source = "fuyao") => ({
  topic_id: `fuyao-${code}`,
  kind,
  name,
  source,
  source_code: code,
  source_observed_date: "2026-11-18",
  members_complete: true,
  historical_membership: false,
});
const classified = {
  ...candidate,
  classification: {
    version: "core-observation-classification-v1",
    date: day,
    quote_date: day,
    state: "known",
    source_snapshot_id: "test-membership-only",
    source_snapshot_day: day,
    items: [
      membership("industry", "测试行业", "881001.TI"),
      membership("concept", "融资融券", "885000.TI"),
      membership("concept", "测试概念甲", "885001.TI"),
      membership("concept", "测试概念乙", "885002.TI"),
      membership("concept", "测试概念丙", "885003.TI"),
    ],
  },
};
const classificationUi = await load("./CoreClassification.tsx");
const shortClassification = render(classificationUi.CoreClassificationTags, {
  candidate: classified,
  basis: day,
});
assert.ok(
  shortClassification.includes("测试行业") &&
    shortClassification.includes("测试概念甲") &&
    shortClassification.includes("测试概念乙"),
);
assert.ok(
  !shortClassification.includes("融资融券") &&
    !shortClassification.includes("测试概念丙"),
);
const fullClassification = render(classificationUi.CoreClassificationDetails, {
  candidate: classified,
  basis: day,
});
assert.ok(
  fullClassification.includes("融资融券") &&
    fullClassification.includes("测试概念丙") &&
    fullClassification.includes("成员采集 2026-11-18") &&
    fullClassification.includes(`归属依据 ${day} · 行情依据 ${day}`),
);
const futureClassification = structuredClone(classified);
futureClassification.classification.source_snapshot_day = "2026-11-20";
assert.deepEqual(helper.classificationItems(futureClassification, day), []);
assert.ok(
  !render(classificationUi.CoreClassificationTags, {
    candidate: futureClassification,
    basis: day,
  }).includes("测试行业"),
);
assert.equal(
  helper.candidateQuote(
    { ...candidate, quote: { ...candidate.quote, date: "2026-11-20" } },
    day,
  ),
  null,
);
assert.ok(
  fullEvaluated.includes("10.80") &&
    fullEvaluated.includes("+8.00%") &&
    fullEvaluated.includes("2026-11-19 收盘价"),
);
assert.ok(backgroundHtml.includes("2026-11-19 依据价"));
assert.equal(helper.signalTone("repair", "daily_observed"), "positive");
assert.equal(helper.signalTone("stabilization", "not_observed"), "negative");
assert.equal(helper.signalTone("repair", "unconfirmed"), "caution");
assert.equal(helper.signalTone("downside", "unknown"), "unknown");
assert.equal(
  helper.samplingStatus(
    candidate,
    {
      state: "historical",
      selection_date: day,
      effective_instrument_ids: [candidate.instrument_id],
    },
    day,
  ).label,
  "历史分钟未留存",
);

// Frozen auction conditions and results must retain their original pairing.
const auctionUi = await load("./CoreAuctionPanel.tsx");
const typedCondition = (id, description, status = "pending") => ({
  id,
  description,
  status,
  evidence: [],
});
const auctionPlan = {
  plan_id: "test-auction-plan",
  instrument_id: candidate.instrument_id,
  name: candidate.name,
  basis_date: day,
  target_date: "2026-11-20",
  generated_date: day,
  sampling_state: "not_in_frozen_universe",
  close_summary: {
    basis_date: day,
    state: "observed",
    stage: "focus",
    label: "强势结构保持",
    summary: "真实样式收10.80元，+8.00%",
    facts: ["来源收盘"],
    gaps: ["分钟未留存"],
    next_session_bias: "看原结构保持",
  },
  opening_reference: { state: "insufficient", reason: "同类真实样本不足5份" },
  comparison_rule: "先核对真实终态",
  thresholds: [
    { label: "结构", price: 10.2, relative_pct: -5.56, reference_date: day },
  ],
  scenarios: [
    {
      label: "修复观察",
      thesis: "收复后看保持",
      trigger_operator: "all",
      status: "pending",
      trigger_conditions: [
        typedCondition("data", "原始竞价与前收已核验"),
        typedCondition("reclaim", "收复10.20元"),
      ],
      confirmation_conditions: [typedCondition("hold", "开盘后保持另验")],
      invalidation_conditions: [
        typedCondition("lose", "跌回10.20元及以下，分支失效"),
      ],
    },
  ],
};
const auctionView = {
  ...empty,
  date: day,
  auction: {
    version: "core-observation-auction-v1",
    date: day,
    settings: {
      version: "core-observation-auction-v1",
      enabled: false,
      revision: 0,
      auction_revision: 2,
      auction_enabled: false,
      max_stocks: 5,
      instrument_ids: [],
    },
    plans: [],
    next_plans: [auctionPlan],
    next_target_date: "2026-11-20",
    results: [],
  },
};
const auctionPlanHtml = render(auctionUi.CoreCandidateAuction, {
  view: auctionView,
  instrumentId: candidate.instrument_id,
});
assert.ok(
  auctionPlanHtml.includes("2026-11-20 竞价预案与对照") &&
    auctionPlanHtml.includes("原竞价范围未覆盖"),
);
assert.ok(
  auctionPlanHtml.includes("触发 · 全部满足") &&
    auctionPlanHtml.includes("后续确认") &&
    auctionPlanHtml.includes("分支失效"),
);
assert.ok(
  auctionPlanHtml.includes("原始竞价与前收已核验") &&
    auctionPlanHtml.includes("跌回") &&
    auctionPlanHtml.includes("10.20") &&
    auctionPlanHtml.includes('data-tone="negative"'),
);
assert.ok(
  auctionPlanHtml.includes("真实样本不足") &&
    !auctionPlanHtml.includes("undefined"),
);
const futureAuction = structuredClone(auctionView);
futureAuction.auction.next_plans[0].generated_date = "2026-11-20";
assert.ok(
  !render(auctionUi.CoreCandidateAuction, {
    view: futureAuction,
    instrumentId: candidate.instrument_id,
  }).includes("收复后看保持"),
);
const settingsHtml = render(auctionUi.CoreAuctionSettingsForm, {
  settings: auctionView.auction.settings,
});
assert.ok(
  settingsHtml.includes("保存核心竞价设置") &&
    !settingsHtml.includes('checked=""'),
);
assert.ok(
  render(auctionUi.CoreCloseSummary, {
    value: auctionPlan.close_summary,
    basis: day,
  }).includes("盘后事实与次日观察"),
);
assert.equal(
  render(auctionUi.CoreCloseSummary, {
    value: auctionPlan.close_summary,
    basis: "2026-11-20",
  }),
  "",
);
console.log(
  "核心观察展示检查通过：真实pure engine日线/当日计划适配、生命周期枚举、空池、未知、未来证据、主板/套利、证伪、采样时刻、自动阶段未知、五只重点与详情分栏。",
);

const boardHtml = render(ui.CoreIntradayBoard, {
  data: {
    date: day,
    latest_window_end: "09:45",
    items: [
      {
        candidate_id: candidate.candidate_id,
        instrument_id: candidate.instrument_id,
        name: candidate.name,
        primary_judgment: "修复保持",
        mode: "breakout",
        key_level: { price: 12.35, source: "日线主判断", reference_date: day },
        defense_level: { price: 11.45, source: "结构", reference_date: day },
        latest_sample: {
          latest_price: 12.6,
          previous_close: 12,
          slot_key: "09:44",
        },
        action_verification: "company_action_coverage",
        distance_pct: 2.0243,
        state: "triggered",
      },
      {
        candidate_id: "pending-action",
        instrument_id: "600002.SH",
        name: "待核验股",
        state: "unverified",
        reason: "除权或公司行动待核验",
      },
    ],
  },
  selectedId: candidate.candidate_id,
  onSelect: () => {},
});
assert.match(boardHtml, /今日重点 5 分钟看板/);
assert.match(boardHtml, /09:45 窗口已收口/);
assert.match(boardHtml, /aria-pressed="true"/);
assert.match(
  visibleText(boardHtml),
  /已触发.*12\.60\+5(?:\.00)?%修复保持突破 12\.35防守 11\.45/,
);
assert.match(boardHtml, /距关键位 \+2\.02%/);
assert.match(boardHtml, /除权或公司行动待核验/);

const level = (price) => ({
  price,
  source: "冻结日线依据",
  reference_date: day,
});
const holding = {
  candidate_id: candidate.candidate_id,
  instrument_id: candidate.instrument_id,
  name: candidate.name,
  primary_judgment: "修复保持",
  mode: "holding",
  prior_high: level(17.35),
  key_level: level(16.8),
  defense_level: level(16.8),
  latest_sample: { latest_price: 16.91, slot_key: "09:44" },
  state: "triggered",
};
const intraday = { date: day, latest_window_end: "09:45", items: [holding] };
const held = render(ui.CoreIntradayBoard, { data: intraday, onSelect() {} });
assert.match(visibleText(held), /保持 16\.80前高 17\.35/);
assert.doesNotMatch(visibleText(held), /防守 16\.80/);
const distinct = render(ui.CoreIntradayBoard, {
  data: { ...intraday, items: [{ ...holding, defense_level: level(16.3) }] },
  onSelect() {},
});
assert.match(visibleText(distinct), /保持 16\.80防守 16\.30/);
const layoutCandidate = {
  ...classified,
  direction: "测试方向（题材归属待核验）",
  board_status: { date: day, state: "none" },
  primary_judgment: {
    ...nextSystemItem.primary_judgment,
    basis_date: day,
    label: "修复保持",
    scenario: "repair_holding",
    key_condition: {
      text: "观察收盘是否守住保持位",
      state: "conditional",
      price: 16.8,
      reference_date: day,
      confirmation: "daily_close",
    },
    invalidation: {
      text: "失守后重新评估",
      state: "conditional",
      price: 16.3,
      reference_date: day,
      confirmation: "daily_close",
    },
  },
};
const layoutView = {
  ...empty,
  snapshot: { snapshot_id: "test-layout", basis_date: day },
  candidates: [layoutCandidate],
  today: day,
  intraday_5m: intraday,
};
const liveLayout = render(ui.CoreObservationContent, {
  view: { ...layoutView, kind: "session_plan" },
  date: day,
});
assert.match(liveLayout, /^<section class="core-intraday-board"/);
assert.doesNotMatch(liveLayout, /class="core-intraday-recap"/);
const closedLayout = render(ui.CoreObservationContent, {
  view: { ...layoutView, kind: "daily_close", today: "2026-11-20" },
  date: day,
  onMaintain() {},
});
assert.match(
  closedLayout,
  /^<details class="core-intraday-recap"><summary>.*当日盘中 5 分钟采样复盘.*采样 1 只 · 曾触发 1 只/,
);
assert.match(
  closedLayout,
  /<select aria-label="筛选研究方向">.*>测试方向 \(1\)<\/option>/,
);
const sidebar = closedLayout.split("</aside>")[0];
assert.match(
  sidebar,
  /core-candidate-card.*core-candidate-identity.*core-candidate-quote.*修复保持/,
);
assert.doesNotMatch(
  sidebar,
  /core-classification-details|core-candidate-evaluation|完整行业 \/ 概念/,
);
assert.doesNotMatch(closedLayout, /未确认特殊板况|core-participation/);
assert.match(
  closedLayout,
  /core-detail-classification.*class="core-classification-details"[^]*?>\+2<\/summary>/,
);
assert.match(
  closedLayout,
  /<details class="core-extra-metrics core-metric-summary"><summary>收益与年内板况.*近30交易日.*年内收盘涨停.*年内涨幅.*主判断与关键价位.*修复保持.*关键保持位.*16\.80 元.*观察收盘是否守住保持位.*失效 \/ 防守位.*16\.30 元/,
);
assert.doesNotMatch(closedLayout, /core-tactical-tabs|核心竞价设置/);
const sessionsLayout = render(ui.CoreSessionArchive, {
  view: { ...layoutView, kind: "session_plan" },
  dates: [],
});
assert.match(sessionsLayout, /当日观察计划.*重点股 09:25 竞价对照.*16\.80/);
assert.match(sessionsLayout, /留存执行回执/);
const differentDirections = {
  ...evaluatedView,
  candidates: [
    { ...evaluated[0], direction: "机器人（题材归属待核验）" },
    { ...evaluated[1], direction: "机器人" },
    { ...evaluated[7], direction: "百货零售" },
    {
      ...evaluated[8],
      direction: "停牌行业",
      quote: null,
      facts: { change_pct_reason: "测试数据：依据日停牌" },
    },
  ],
};
const focusOnly = render(ui.CoreObservationContent, {
  view: differentDirections,
  date: day,
});
assert.match(focusOnly, /机器人 \(2\)<\/option>/);
assert.doesNotMatch(focusOnly, />百货零售 \(1\)<\/option>|core-growth-group/);
const allCandidates = render(ui.CoreObservationContent, {
  view: differentDirections,
  date: day,
  initialPoolStatus: "all",
});
assert.match(allCandidates, /百货零售 \(1\)<\/option>/);
assert.equal(
  (allCandidates.match(/class="core-candidate-button"/g) || []).length,
  3,
);
assert.match(
  allCandidates,
  /另有 1 只缺依据日行情已折叠.*测试数据：依据日停牌/,
);

const { CoreFrozenEvidence, CoreJudgmentConditions, coreMinuteReading } =
  await load("./CoreObservationOverview.tsx");
const basisDay = "2026-11-18";
const sharedJudgment = {
  ...nextSystemItem.primary_judgment,
  basis_date: basisDay,
  scenario: "repair_holding",
  key_condition: {
    ...nextSystemItem.primary_judgment.key_condition,
    price: 18.45,
    reference_date: "2026-11-17",
    text: "后续完整收盘继续高于18.45元，保留本轮修复保持观察。",
  },
  invalidation: {
    ...nextSystemItem.primary_judgment.invalidation,
    price: 18.45,
    reference_date: "2026-11-17",
    text: "后续完整收盘回到18.45元及以下，取消本轮修复保持判断；旧失败仍留档。",
  },
};
const merged = visibleText(
  render(CoreJudgmentConditions, { judgment: sharedJudgment, compact: true }),
);
assert.equal(merged.match(/18\.45/g).length, 1);
assert.match(merged, /完整收盘 > 此价.*≤ 此价/);
const differentScale = {
  ...sharedJudgment,
  invalidation: {
    ...sharedJudgment.invalidation,
    confirmation: "evidence_required",
  },
};
assert.match(
  visibleText(
    render(CoreJudgmentConditions, { judgment: differentScale, compact: true }),
  ),
  /关键保持位.*失效 \/ 防守位/,
);

const rosterStock = {
  ...candidate,
  instrument_id: "000101.SZ",
  name: "前日冻结样本",
  quote: { date: basisDay, price: 18.68, change_pct: 1.1 },
  basis_candidate: { ...candidate, primary_judgment: sharedJudgment },
  label: "修复保持",
  reason: "收盘收复严格前日高点，转入日线修复观察；分钟保持仍待核验。",
  auction: { state: "no_plan", label: "缺冻结竞价参考" },
  intraday: {
    state: "review",
    label: "有报价 · 结构待核",
    reason: "公司行动留存不足",
    price: 18.32,
    slot: "11:29",
    clock_quality: "batch_time_only",
  },
  next: { state: "waiting_close", conditional: sharedJudgment },
};
const roster = [
  rosterStock,
  ...Array.from({ length: 5 }, (_, index) => ({
    ...rosterStock,
    candidate_id: `fixture-frozen-${index}`,
    name: `名单样本${index}`,
    instrument_id: `00010${index + 2}.SZ`,
  })),
];
const overview = {
  version: "core-observation-overview-v1",
  date: day,
  basis_date: basisDay,
  next_trade_date: null,
  state: "ready",
  items: roster,
};
const renderWorkspace = (view) =>
  render(ui.CoreObservationPage, {
    view,
    date: day,
    reload() {},
    onStock() {},
  });
const initial = renderWorkspace({ ...layoutView, overview });
const rendered = visibleText(initial);
assert.equal((initial.match(/class="core-watch-label"/g) || []).length, 5);
assert.equal((initial.match(/class="core-watch-detail"/g) || []).length, 1);
assert.match(rendered, /前日冻结样本.*名单样本0.*名单样本3/);
assert.doesNotMatch(rendered, /名单样本4|测试主板样本|竞价与自动设置/);
assert.equal(rendered.match(/18\.45/g).length, 1);
assert.match(
  rendered,
  /正式收盘暂缺.*11:29 采样档.*18\.32 元.*结构待核.*11-18 冻结参照.*18\.45 元.*18\.68 元.*下次核验.*待本日正式收盘发布/,
);
assert.match(rendered, /收复前高.*\+1\.10%/);
assert.doesNotMatch(rendered, /转入日线修复观察/);
assert.match(rendered, /缺冻结竞价参考 · 当日正式收盘暂缺 · 下一交易日待核/);
assert.doesNotMatch(
  initial,
  /core-workbench|core-brief-matrix|core-auction-matrix/,
);

const afterClose = structuredClone(overview);
const missingCondition = {
  state: "unavailable",
  price: null,
  reference_date: null,
  confirmation: "evidence_required",
  text: "补齐同日完整日线后重评。",
};
afterClose.items[0].next = {
  state: "calendar_unknown",
  close: { date: day, price: 18.18, change_pct: -2.68 },
  judgment: {
    ...sharedJudgment,
    basis_date: day,
    scenario: "unverified",
    label: "待核验",
    reason: "当日收盘走弱，承接待核。",
    key_condition: missingCondition,
    invalidation: missingCondition,
  },
  conditional: null,
};
const closed = visibleText(
  renderWorkspace({
    ...layoutView,
    kind: "daily_close",
    today_pool_date: "2026-11-20",
    overview: afterClose,
  }),
);
assert.match(
  closed,
  /历史回看.*冻结依据 2026-11-18.*前日冻结样本.*名单样本0.*名单样本3.*回看 11-19.*11-19 正式收盘.*18\.18 元.*-2\.68%.*公司行动留存不足.*11-18 冻结参照.*18\.45 元.*原条件.*完整收盘 > 此价.*≤ 此价.*下次核验.*补齐同日完整日线后重评/,
);
assert.equal(closed.match(/18\.45/g).length, 1);
assert.doesNotMatch(closed, /待本日正式收盘发布|18\.32 元.*失守/);

const conditionalAfterClose = structuredClone(afterClose);
conditionalAfterClose.next_trade_date = "2026-11-20";
conditionalAfterClose.items[0].next.judgment = {
  ...sharedJudgment,
  basis_date: day,
  key_condition: {
    ...sharedJudgment.key_condition,
    price: 18.25,
  },
  invalidation: {
    ...sharedJudgment.invalidation,
    price: 18.25,
  },
};
assert.match(
  visibleText(
    renderWorkspace({ ...layoutView, overview: conditionalAfterClose }),
  ),
  /18\.45 元.*下次核验 · 11-20.*18\.25 元/,
);

const wrongCloseDate = structuredClone(afterClose);
wrongCloseDate.items[0].next.close.date = basisDay;
wrongCloseDate.items[0].next.state = "missing_quote";
wrongCloseDate.items[0].intraday = { state: "missing" };
const unknown = visibleText(
  renderWorkspace({ ...layoutView, overview: wrongCloseDate }),
);
assert.match(
  unknown,
  /本股正式收盘报价缺档.*未见匹配采样.*18\.45 元.*缺本股本日正式报价/,
);
assert.doesNotMatch(unknown, /18\.18 元|18\.32 元/);

const evidenceSections = (item) =>
  Array.from(
    render(CoreFrozenEvidence, { item, date: day }).matchAll(
      /<section>(.*?)<\/section>/gs,
    ),
    ([, body]) => visibleText(body),
  );
const [frozenBasis, , , formalClose] = evidenceSections(afterClose.items[0]);
assert.match(
  frozenBasis,
  /2026-11-18 冻结名单依据.*完整收盘参照 · 18\.45 元.*2026-11-17 形成/,
);
assert.equal(frozenBasis.match(/18\.45/g).length, 1);
assert.match(
  frozenBasis,
  /后续完整收盘继续高于此价，保留本轮修复保持观察。.*后续完整收盘回到此价及以下，取消本轮修复保持判断；旧失败仍留档。/,
);
assert.doesNotMatch(frozenBasis, /18\.18/);
assert.match(
  formalClose,
  /2026-11-19 当日正式收盘结果.*18\.18 元.*当日收盘走弱，承接待核。/,
);
assert.doesNotMatch(formalClose, /18\.45|取消本轮修复保持判断/);
const [priorToClose] = evidenceSections(rosterStock);
assert.match(priorToClose, /18\.45 元.*保留本轮修复保持观察/);
const [missingFrozenBasis] = evidenceSections({
  ...afterClose.items[0],
  basis_candidate: candidate,
});
assert.doesNotMatch(missingFrozenBasis, /18\.45|18\.18|完整收盘参照/);

const absent = visibleText(
  renderWorkspace({
    ...layoutView,
    overview: { ...overview, items: [], reason: "未核相邻日历" },
  }),
);
assert.match(absent, /未核相邻日历.*研究池与档案.*时段资料与快照/);
assert.doesNotMatch(absent, /18\.45|测试主板样本/);

const missingMinute = { ...rosterStock, intraday: { state: "missing" } };
assert.match(coreMinuteReading(missingMinute).label, /未见匹配采样/);
assert.match(
  coreMinuteReading(
    missingMinute,
    {
      samples: [
        {
          quote: { instrument_id: rosterStock.instrument_id, trade_date: day },
        },
      ],
    },
    day,
  ).label,
  /匹配证据不足/,
);
assert.match(
  coreMinuteReading(missingMinute, {
    execution: {
      succeeded_batch_count: 0,
      partial_batch_count: 0,
      failed_batch_count: 2,
    },
  }).label,
  /采样失败回执/,
);
assert.match(
  coreMinuteReading({ ...missingMinute, next: { state: "suspended" } }).label,
  /全天停牌/,
);
assert.match(
  coreMinuteReading({ ...rosterStock, intraday: { state: "watching" } }).label,
  /尚无确认/,
);
assert.deepEqual(
  coreMinuteReading({
    ...rosterStock,
    intraday: {
      state: "watching",
      label: "两档站上",
      confirmation: { windows: [] },
    },
  }),
  { label: "两档站上", tone: "info" },
);
