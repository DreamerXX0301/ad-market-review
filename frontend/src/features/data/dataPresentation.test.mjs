import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const source = await fs.readFile(
  new URL("./dataPresentation.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const {
  initializationView,
  initializationTaskBlocked,
  visibleWarnings,
  incrementWindowView,
  syncReceiptView,
  supplementCoverageView,
  initializationWindowView,
  dataTaskTitle,
  dataNoonTaskControls,
  sectorChartsTaskProgress,
  taskCommands,
  sectorChartsStatusView,
  sectorChartsInitializationView,
  sectorChartsTaskBlocked,
  isSectorChartsInitialTask,
  datasetCoverageView,
  listingIdentityView,
  listingConfirmationDraft,
  listingEvidence,
  listingEditScope,
  listingEvidenceLines,
  filterGapDiagnosisStocks,
  gapEpisodeView,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      compiled
        .replace(
          '"../../components/marketDate"',
          JSON.stringify(
            new URL("../../components/marketDate.ts", import.meta.url).href,
          ),
        )
        .replace(
          '"../../lib/fuzzySearch"',
          JSON.stringify(
            new URL("../../lib/fuzzySearch.ts", import.meta.url).href,
          ),
        ),
    ).toString("base64")
);
for (const status of [
  "failed",
  "cancelled",
  "partial",
  "no_change",
  "succeeded",
  "paused",
]) {
  const task = {
    kind: "source_check",
    status,
    parameters: { operation: "noon_snapshot" },
  };
  const controls = dataNoonTaskControls(task);
  assert.equal(
    controls.canRetry,
    false,
    `noon ${status} must never offer a new task`,
  );
  assert.equal(
    controls.canResumeHere,
    false,
    "noon resume belongs to its own window-aware page",
  );
  assert.equal(dataTaskTitle(task), "午评快照采集");
}
assert.equal(
  dataNoonTaskControls({
    kind: "source_check",
    parameters: { operation: "market_supplement" },
  }).canRetry,
  true,
);
assert.equal(
  listingIdentityView({
    catalog_count: 5580,
    listed_count: 5575,
    pending_listing_count: 5,
    unknown_count: 0,
  }).complete,
  true,
);
assert.equal(
  listingIdentityView({
    catalog_count: 5580,
    listed_count: 5575,
    pending_listing_count: 4,
    unknown_count: 1,
  }).expected,
  5576,
  "unknown remains in the denominator",
);
assert.equal(
  listingIdentityView({
    catalog_count: 5580,
    listed_count: 5575,
    pending_listing_count: 5,
  }).expected,
  null,
  "absent unknown count cannot mean zero",
);
assert.equal(
  listingIdentityView({
    catalog_count: 5580,
    listed_count: 5575,
    pending_listing_count: 6,
    unknown_count: 0,
  }).complete,
  false,
  "contradictory totals cannot show 100%",
);
const confirmation = listingConfirmationDraft(
  "000001.sz，000001.SZ\n600000.SH",
  "pending",
  " 人工核验说明 ",
  " 补充公告 ",
  "2026-10-21",
);
assert.deepEqual(confirmation.payload, {
  instrument_ids: ["000001.SZ", "600000.SH"],
  status: "pending",
  reason: "人工核验说明",
  evidence: "补充公告",
  observed_business_date: "2026-10-21",
});
for (const args of [
  ["000001", "pending", "有依据", "", "2026-10-21"],
  ["000001.SZ", "listed", "依据", "", "2026-10-21"],
  ["000001.SZ", "pending", "", "", "2026-10-21"],
  ["000001.SZ", "pending", "依据", "", ""],
  ["000001.SZ", "pending", "依据", "", "2026-02-30"],
  ["000001.SZ", "pending", "依据", "a".repeat(4001), "2026-10-21"],
])
  assert.ok(listingConfirmationDraft(...args).error);
assert.equal(
  listingEvidenceLines({
    reference: { quote_presence: { valid_quote_count: 0 } },
  })[0],
  "本版有效报价 0 条",
);
const absence = {
  valid_quote_count: 0,
  analysis_observed_rows: 0,
  raw_observed_rows: 0,
  observed_quote_rows: 0,
  ambiguous_quote_keys: 0,
  absence_verified: true,
};
const candidate = {
  instrument_id: "600101.SH",
  listing_status: "unknown",
  can_edit: true,
  reference: { quote_presence: absence },
};
const quoted = {
  ...candidate,
  instrument_id: "920101.BJ",
  listing_status: "quoted_unknown_date",
  reference: {
    quote_presence: {
      ...absence,
      valid_quote_count: 1,
      analysis_observed_rows: 1,
      observed_quote_rows: 1,
      first_quote_date: "2026-01-09",
    },
  },
};
const snapshot = {
  summary_is_current: true,
  identities: { unknown: [candidate, quoted] },
};
assert.equal(listingEvidence(candidate, true).mayMarkPending, true);
for (const field of Object.keys(absence)) {
  const proof = { ...absence };
  delete proof[field];
  const result = listingEvidence(
    { ...candidate, reference: { quote_presence: proof } },
    true,
  );
  assert.equal(result.mayMarkPending, false, field);
  assert.equal(result.absent, false);
}
for (const edit of [
  { source_list_date: "2026-01-12" },
  { source_list_date: "2026-02-30" },
  { can_edit: false },
  { evidence_kind: "source_list_date" },
  { listing_status: "pending" },
  { reference: { quote_presence: { ...absence, raw_observed_rows: 1 } } },
  { reference: { quote_presence: { ...absence, ambiguous_quote_keys: 1 } } },
])
  assert.equal(
    listingEvidence({ ...candidate, ...edit }, true).mayMarkPending,
    false,
  );
assert.equal(listingEvidence(quoted, true).sourceDate, null);
assert.equal(listingEvidence(quoted, true).quoted, true);
assert.match(listingEvidenceLines(quoted)[0], /首条 2026-01-09/);
assert.deepEqual(listingEvidenceLines(quoted, false), []);
assert.equal(
  listingEditScope(snapshot, "600101.sh，600101.SH").mayMarkPending,
  true,
);
assert.deepEqual(listingEditScope(snapshot, "600101.SH 920101.BJ"), {
  editable: true,
  mayMarkPending: false,
});
assert.equal(listingEditScope(snapshot, "600101.SH 600990.SH").editable, false);
assert.equal(
  listingEditScope({ ...snapshot, summary_is_current: false }, "600101.SH")
    .mayMarkPending,
  false,
);
assert.equal(
  dataTaskTitle({ kind: "source_check", operation: "quote_gap_source_check" }),
  "向来源核验报价缺口",
);
assert.match(
  gapEpisodeView({ source_verification: { status: "local_difference" } }).label,
  /差异/,
);
assert.match(
  gapEpisodeView({ source_verification: { status: "matched" } }).label,
  /一致/,
);
const gapRows = [
  {
    instrument_id: "B",
    missing_sessions: 2,
    episode_count: 2,
    longest_episode_sessions: 1,
    episodes: [
      {
        reason: "来源也未返回",
        start_date: "2026-10-20",
        dates: ["2026-10-21"],
      },
    ],
  },
  {
    instrument_id: "A",
    missing_sessions: 9,
    episode_count: 1,
    longest_episode_sessions: 9,
    episodes: [],
  },
];
assert.deepEqual(
  filterGapDiagnosisStocks({ stocks: gapRows }, "", "missing_sessions").map(
    (x) => x.instrument_id,
  ),
  ["A", "B"],
);
assert.equal(
  filterGapDiagnosisStocks(
    { stocks: gapRows },
    "2026-10-21",
    "episode_count",
  )[0].instrument_id,
  "B",
);
assert.equal(
  filterGapDiagnosisStocks({ stocks: gapRows }, "来源也未返回", "episode_count")
    .length,
  1,
);
assert.deepEqual(
  gapRows.map((x) => x.instrument_id),
  ["B", "A"],
  "sorting does not mutate persisted diagnostic order",
);
assert.equal(
  gapEpisodeView({
    type_label: "本地缺口",
    source_verification: { status: "source_no_quote", reason: "源也无报价" },
  }).label,
  "来源同样无报价",
);
assert.equal(
  dataTaskTitle({
    kind: "source_check",
    parameters: { operation: "quote_gap_source_check" },
  }),
  "向来源核验报价缺口",
);
assert.equal(
  datasetCoverageView({ row_count: 6000000, expected_rows: 6000000 }).percent,
  null,
  "record share cannot become a coverage denominator",
);
assert.equal(
  datasetCoverageView({
    coverage_progress: {
      state: "known",
      observed_count: 80,
      expected_count: 100,
      dimension: "listing_dates",
      unit: "只",
    },
  }).percent,
  80,
);
for (const progress of [
  { state: "known", observed_count: 0, expected_count: 0 },
  { state: "known", observed_count: 101, expected_count: 100 },
  { state: "unknown", observed_count: 100, expected_count: 100 },
  { state: "known", observed_count: null, expected_count: 100 },
])
  assert.equal(
    datasetCoverageView({ coverage_progress: progress }).percent,
    null,
    "unknown/conflicting evidence does not show a percentage",
  );
const coveredMeasure = datasetCoverageView({
  status: "partial",
  coverage_progress: {
    state: "known",
    observed_count: 5,
    expected_count: 5,
    coverage_status: "covered",
    coverage_label: "当前范围已覆盖",
  },
});
assert.equal(
  coveredMeasure.displayState,
  "covered",
  "snapshot quality cannot override the narrower coverage dimension",
);
assert.equal(coveredMeasure.displayLabel, "当前范围已覆盖");
assert.equal(coveredMeasure.percentText, "100%");
const partialMeasure = datasetCoverageView({
  status: "ready",
  coverage_progress: {
    state: "known",
    observed_count: 9999999,
    expected_count: 10000000,
  },
});
assert.equal(partialMeasure.displayState, "partial");
assert.equal(
  partialMeasure.percentText,
  "<100%",
  "rounding cannot paint an incomplete measure as 100%",
);
const contradictoryMeasure = datasetCoverageView({
  coverage_progress: {
    state: "unknown",
    observed_count: 100,
    expected_count: null,
    coverage_status: "covered",
    coverage_label: "当前范围已覆盖",
  },
});
assert.equal(contradictoryMeasure.displayState, "unknown");
assert.notEqual(contradictoryMeasure.displayLabel, "当前范围已覆盖");
const onDemandMeasure = datasetCoverageView({
  module: "indicators",
  row_count: 6000000,
  coverage_progress: {
    state: "unknown",
    observed_count: null,
    expected_count: null,
    coverage_status: "on_demand",
    coverage_label: "按需计算",
  },
});
assert.equal(onDemandMeasure.displayState, "on_demand");
assert.equal(onDemandMeasure.percent, null);
assert.equal(initializationView(undefined).canInitialize, false);
assert.equal(
  initializationView({ ready: true }).known,
  false,
  "market ready is not initialization proof",
);
assert.equal(
  initializationView({ main_published: false, can_initialize: true })
    .canInitialize,
  true,
);
const published = {
  main_published: true,
  can_initialize: false,
  reason: "已有主行情",
};
assert.equal(initializationView(published).canInitialize, false);
assert.equal(initializationView(published).label, "主行情已初始化");
assert.equal(
  initializationView({ ...published, can_initialize: true }).canInitialize,
  false,
  "contradictory metadata cannot reopen import",
);
assert.equal(
  initializationTaskBlocked(
    { kind: "initialise", status: "failed" },
    published,
  ),
  true,
);
assert.equal(
  initializationTaskBlocked(
    { mode: "initial_sync", status: "paused" },
    published,
  ),
  true,
);
for (const kind of ["topic_refresh", "source_check", "increment"])
  assert.equal(
    initializationTaskBlocked({ kind, status: "failed" }, published),
    false,
  );
assert.equal(
  initializationTaskBlocked(
    { kind: "initialise", status: "failed" },
    { main_published: false, can_initialize: true },
  ),
  false,
);

assert.equal(
  dataTaskTitle({
    kind: "source_check",
    mode: "initial",
    parameters: { operation: "sector_charts" },
  }),
  "行业与概念全库K线",
);
assert.equal(
  dataTaskTitle({
    kind: "source_check",
    parameters: { operation: "sector_chart", instrument: { name: "银行" } },
  }),
  "单板块历史K线 · 银行",
);
assert.equal(
  dataTaskTitle({
    kind: "source_check",
    parameters: { operation: "market_supplement" },
  }),
  "盘面细节与年内涨跌停回补",
);
for (const [scope, title] of [
  [
    { year_history: false, recent_days: 1, parent_sync_job_id: "job-daily" },
    "当日盘面增量",
  ],
  [
    { year_history: true, recent_days: 1, parent_sync_job_id: "job-first" },
    "盘面细节与年内涨跌停回补",
  ],
  [{ year_history: false, recent_days: 1 }, "盘面缺口修补"],
  [{ year_history: true, revalidate_only: true }, "本地涨跌停证据核验"],
])
  assert.equal(
    dataTaskTitle({
      kind: "source_check",
      parameters: { operation: "market_supplement", ...scope },
    }),
    title,
  );
assert.equal(
  dataTaskTitle({ kind: "source_check", parameters: {} }),
  "来源能力检查",
);
assert.equal(
  sectorChartsTaskProgress({
    kind: "source_check",
    parameters: { operation: "sector_chart" },
  }),
  null,
);
const bulkTask = {
  kind: "source_check",
  parameters: { operation: "sector_charts" },
};
const initialBulkTask = {
  ...bulkTask,
  parameters: { operation: "sector_charts", mode: "initial" },
};
const tailTask = {
  ...bulkTask,
  parameters: { operation: "sector_charts", mode: "increment" },
};
const sectorInitialized = {
  initialized: true,
  can_initialize: false,
  initialized_date: "2026-10-20",
  available_count: 710,
  catalog_count: 710,
};
assert.equal(sectorChartsInitializationView(undefined).known, false);
assert.equal(sectorChartsInitializationView(undefined).canInitialize, false);
assert.equal(
  sectorChartsInitializationView({ collection_complete: true, complete: false })
    .canInitialize,
  false,
  "collection progress is not explicit once-state metadata",
);
assert.equal(
  sectorChartsInitializationView(sectorInitialized).initialized,
  true,
);
assert.equal(
  sectorChartsInitializationView(sectorInitialized).canInitialize,
  false,
);
assert.equal(
  sectorChartsInitializationView(sectorInitialized).label,
  "板块K线已初始化",
);
assert.equal(
  sectorChartsInitializationView({ ...sectorInitialized, can_initialize: true })
    .canInitialize,
  false,
  "contradictory flags cannot reopen full initialization",
);
assert.equal(
  sectorChartsInitializationView({
    ...sectorInitialized,
    initialized_date: "2026-10-20",
    catalog_count: 711,
  }).canInitialize,
  false,
  "a new catalog or observation day cannot reopen completed initialization",
);
assert.equal(
  sectorChartsInitializationView({ initialized: false, can_initialize: true })
    .canInitialize,
  true,
);
assert.equal(
  sectorChartsInitializationView({
    initialized: false,
    can_initialize: false,
    reason: "已有首次任务待运行",
  }).canInitialize,
  false,
);
assert.equal(
  sectorChartsInitializationView({
    initialized: false,
    can_initialize: false,
    reason: "已有首次任务待运行",
  }).reason,
  "已有首次任务待运行",
);
assert.equal(isSectorChartsInitialTask(initialBulkTask), true);
assert.equal(isSectorChartsInitialTask(tailTask), false);
assert.equal(sectorChartsTaskBlocked(initialBulkTask, sectorInitialized), true);
assert.equal(
  sectorChartsTaskBlocked(
    { ...initialBulkTask, status: "partial" },
    sectorInitialized,
  ),
  true,
  "all boards available with a leading historical gap is still once-successful",
);
assert.equal(
  sectorChartsTaskBlocked(
    { ...initialBulkTask, status: "failed" },
    { initialized: false, can_initialize: true },
  ),
  false,
);
for (const status of ["paused", "failed", "partial", "cancelled"])
  assert.equal(
    sectorChartsTaskBlocked({ ...tailTask, status }, sectorInitialized),
    false,
    "tail increment retries/resume remain available",
  );
assert.equal(dataTaskTitle(tailTask), "板块K线尾部增量");
const queued = sectorChartsTaskProgress({
  ...bulkTask,
  progress: 99,
  logs: [],
});
assert.equal(queued.total, null);
assert.equal(queued.available, null, "progress percent is not a board count");
const progress = sectorChartsTaskProgress({
  ...bulkTask,
  logs: [
    {
      details: {
        completed_count: 1,
        total_count: 710,
        available_count: 1,
        request_count: 1,
        cache_hit_count: 0,
        failed_count: 0,
        unrequested_count: 709,
      },
    },
    {
      details: {
        completed_count: 2,
        total_count: 710,
        available_count: 2,
        request_count: 1,
        cache_hit_count: 1,
        failed_count: 0,
        unrequested_count: 708,
      },
    },
  ],
});
assert.equal(progress.completed, 2);
assert.equal(progress.total, 710);
assert.equal(progress.available, 2);
assert.equal(progress.cached, 1);
assert.equal(progress.failed, 0);
assert.equal(progress.unrequested, 708);
const full = sectorChartsTaskProgress({
  ...bulkTask,
  logs: [
    {
      details: {
        completed_count: 710,
        total_count: 710,
        available_count: 710,
        failed_count: 0,
        coverage: {
          catalog_count: 710,
          complete_count: 0,
          partial_count: 710,
          collection_complete: true,
          complete: false,
        },
      },
    },
  ],
});
assert.equal(full.collectionComplete, true);
assert.equal(full.historyComplete, false);
assert.equal(full.complete, 0);
assert.equal(full.partial, 710);
assert.equal(
  full.failed,
  0,
  "leading-boundary partial coverage is not a failed board",
);
const unverified = sectorChartsStatusView({
  target_date: "2026-10-20",
  catalog_count: 710,
  available_count: null,
  failed_count: null,
  last_job: null,
});
assert.equal(unverified.catalog, 710);
assert.equal(unverified.available, null);
assert.equal(unverified.failed, null);
assert.equal(unverified.collectionComplete, null);
const invalid = sectorChartsStatusView({
  catalog_count: -1,
  available_count: "710",
  complete_count: false,
  partial_count: NaN,
  failed_count: 0,
  complete: false,
});
assert.equal(invalid.catalog, null);
assert.equal(invalid.available, null);
assert.equal(invalid.complete, null);
assert.equal(invalid.partial, null);
assert.equal(invalid.failed, 0);
assert.equal(invalid.historyComplete, false);
const completeStatus = sectorChartsStatusView({
  target_date: "2026-10-20",
  catalog_count: 710,
  available_count: 710,
  complete_count: 0,
  partial_count: 710,
  failed_count: 0,
  unrequested_count: 0,
  request_count: 708,
  cache_hit_count: 2,
  collection_complete: true,
  complete: false,
  last_job: { task_id: "bulk-fixture", status: "partial" },
});
assert.equal(completeStatus.available, 710);
assert.equal(completeStatus.partial, 710);
assert.equal(completeStatus.complete, 0);
assert.equal(completeStatus.failed, 0);
assert.equal(completeStatus.collectionComplete, true);
assert.equal(completeStatus.historyComplete, false);
assert.equal(completeStatus.lastJob.task_id, "bulk-fixture");
const gap = { reason: "来源日期不完整" };
assert.deepEqual(visibleWarnings([null, "缺日报价", gap]), ["缺日报价", gap]);
assert.deepEqual(visibleWarnings(null), []);
console.log(
  "data controls: publication guard, failed retry, independent supplements and retained warning details passed",
);

assert.equal(incrementWindowView(undefined).allowed, false);
assert.equal(
  incrementWindowView({ increment_allowed: false, reason: "18点后" }).reason,
  "18点后",
);
assert.equal(incrementWindowView({ increment_allowed: true }).allowed, false);
assert.equal(
  incrementWindowView({
    increment_allowed: true,
    timezone: "Asia/Shanghai",
    cutoff: "17:00",
  }).allowed,
  true,
);
assert.equal(incrementWindowView({ increment_allowed: "true" }).allowed, false);
assert.equal(
  incrementWindowView({ timezone: "Asia/Shanghai", cutoff: "17:00" }).label,
  "17:00 后可运行",
);
const before = {
  timezone: "Asia/Shanghai",
  cutoff: "17:00",
  increment_allowed: false,
  now: "2026-05-08T16:59:00+08:00",
  completion_safe_date: "2026-05-07",
};
const after = {
  ...before,
  increment_allowed: true,
  now: "2026-05-08T17:00:00+08:00",
  completion_safe_date: "2026-05-08",
};
const yesterday = {
  sync_window: before,
  sync_operations: { increment: { completed: true } },
};
assert.equal(syncReceiptView(yesterday, before).incrementComplete, null);
const crossing = syncReceiptView(yesterday, after);
assert.ok(
  crossing.changedWindow &&
    !crossing.incrementWindow.allowed &&
    !crossing.incrementComplete,
);
const fresh = {
  sync_window: after,
  sync_operations: {
    increment: { completed: false },
    supplement: { completed: true, rolling_year_completed: false },
  },
};
assert.equal(syncReceiptView(fresh, before).incrementWindow.allowed, true);
assert.equal(
  syncReceiptView(fresh, after, "timeout").incrementWindow.allowed,
  false,
);
assert.equal(syncReceiptView(fresh, after).supplementComplete.completed, false);
assert.equal(
  syncReceiptView({ sync_window: after }, after).incrementWindow.allowed,
  false,
);
for (const [status, label] of [
  ["no_change", "无需追加"],
  ["partial", "仍有缺项"],
  ["succeeded", "本日主行情已更新"],
]) {
  const receipt = syncReceiptView(
    {
      sync_window: after,
      sync_operations: { increment: { completed: true, task: { status } } },
    },
    after,
  );
  assert.ok(receipt.incrementComplete.label.includes(label));
}
const supplement = supplementCoverageView({
  target_date: "2026-11-06",
  seal_complete: true,
  sector_index_rows: 710,
  sector_index_catalog_count: 710,
  annual_covered_days: 121,
  annual_observed_days: 203,
  annual_expected_days: 203,
  annual_down_covered_days: 91,
  annual_down_observed_days: 198,
  annual_down_expected_days: 203,
  rolling_year: {
    start: "2025-11-07",
    end: "2026-11-06",
    up: { covered_days: 121, observed_days: 203, expected_days: 242 },
    down: { covered_days: 91, observed_days: 198, expected_days: 242 },
  },
});
assert.equal(supplement.up.gapLabel, "82 日未验完整");
assert.equal(supplement.down.gapLabel, "107 日未验完整 · 5 日未取得");
assert.equal(
  supplement.rolling.pools[1].gapLabel,
  "107 日未验完整 · 44 日未取得",
);
for (const pool of [
  supplement.up,
  supplement.down,
  ...supplement.rolling.pools,
]) {
  assert.equal(pool.covered + pool.unverified + pool.unreceived, pool.total);
}
assert.match(supplement.missing, /近一年跌停 107 日未验完整 · 44 日未取得/);
const baseWindow = {
  target_date: "2024-02-29",
  annual_observed_days: 7,
  annual_covered_days: 4,
  annual_expected_days: 8,
  rolling_year: {
    start: "2023-03-01",
    end: "2024-02-29",
    up: { covered_days: 15, observed_days: 19, expected_days: 20 },
    down: { covered_days: 13, observed_days: 13, expected_days: 20 },
  },
};
const project = (patch) => supplementCoverageView({ ...baseWindow, ...patch });
assert.equal(project({}).rolling.start, "2023-03-01");
assert.equal(project({ target_date: "2024-02-30" }).date, null);
assert.equal(
  project({ rolling_year: { ...baseWindow.rolling_year, start: "2023-02-28" } })
    .rolling,
  null,
);
assert.equal(
  project({ rolling_year: { ...baseWindow.rolling_year, end: "2024-02-28" } })
    .rolling,
  null,
);
assert.match(project({ rolling_year: null }).missing, /近一年范围待核验/);
for (const change of [
  { annual_observed_days: 3 },
  { annual_observed_days: 9 },
  { annual_observed_days: "7" },
  { annual_covered_days: null },
  { annual_expected_days: 0 },
  { annual_start_known: false },
  { annual_complete: true },
  { annual_down_expected_days: 9 },
]) {
  const pool = project(change).up;
  assert.equal(pool.total, null);
  assert.equal(pool.unverified, null);
  assert.equal(pool.unreceived, null);
  assert.equal(pool.complete, false);
}
assert.equal(project({ annual_start_known: false }).up.retained, 4);
assert.equal(project({ annual_observed_days: 2 }).up.retained, null);
assert.equal(project({ sector_index_rows: 37 }).sector.retained, 37);
const partial = project({ annual_observed_days: null }).up;
assert.equal(partial.missing, 4);
assert.equal(partial.unverified, null);
assert.equal(partial.unreceived, null);
assert.match(partial.gapLabel, /4 日待核验/);
const counted = { annual_observed_days: 8, annual_covered_days: 8 };
assert.equal(
  project({ ...counted, annual_complete: false }).up.complete,
  false,
);
assert.equal(project({ ...counted, annual_complete: true }).up.complete, true);
assert.equal(project({ seal_complete: true }).sealKnown, false);
assert.equal(project({ seal_complete: true, seal_rows: 0 }).sealKnown, true);
assert.equal(project({ fund_flow_complete: true }).fundLabel, "待核验");
assert.equal(project({ fund_flow_retired: true }).fundLabel, "当前未采集");
assert.equal(
  incrementWindowView({
    increment_allowed: true,
    timezone: "UTC",
    cutoff: "17:00",
  }).allowed,
  false,
);
assert.equal(
  incrementWindowView({
    increment_allowed: true,
    timezone: "Asia/Shanghai",
    cutoff: "24:00",
  }).allowed,
  false,
);
for (const years of [5, 10]) {
  const config = {
    default_window: `near-${years}-years`,
    default_years: years,
    default_label: `近${years}年`,
  };
  assert.equal(initializationWindowView(config).window, `near-${years}-years`);
  assert.equal(
    initializationView({ main_published: false, can_initialize: true }, config)
      .label,
    `开始近${years}年初始化`,
  );
}
assert.equal(initializationWindowView(undefined).known, false);
assert.equal(
  initializationWindowView({
    default_window: "near-ten-years",
    default_years: null,
  }).known,
  false,
);

for(const operation of ["auction_snapshot","noon_snapshot","intraday_monitor","intraday_snapshot","stock_today","core_observation_sample","core_observation_calendar"]){
 const commands=taskCommands({operation,kind:"source_check"});
 assert.equal(commands.pause,false);
 assert.equal(commands.resume,false);
 assert.equal(commands.retry,false);
 assert.equal(commands.cancel,!["auction_snapshot","noon_snapshot"].includes(operation));
}
for(const kind of ["selection","tracking_review","backtest"])assert.equal(taskCommands({kind}).retry,false);
for(const operation of ["strategy_batch_tracking","strategy_batch_item","local_storage_conversion"]){
 const controls=taskCommands({parameters:{operation},kind:"source_check"});
 for(const action of ["pause","cancel","resume","retry"])assert.equal(controls[action],false);
}
assert.equal(taskCommands({kind:"source_check",interactive_stop_allowed:false}).cancel,false);
assert.equal(taskCommands({kind:"source_check",parameters:{operation:"line_alert_check"}}).retry,true);

for (const [operation, description] of [["stock_notices","个股近期公告"],["company_verification","公司资料核对"]]) {
  const job={kind:"source_check",parameters:{operation}};
  assert.equal(dataTaskTitle(job),description);
  const controls=taskCommands(job);
  assert.ok(controls.cancel && !controls.retry && !controls.pause && !controls.resume);
}

assert.equal(dataTaskTitle({kind:"source_check",parameters:{operation:"stock_close_turnover"}}),"重点股收盘换手");
for (const operation of ["stock_turnover","stock_focus","stock_close_turnover"]) {
  for (const grant of [{chart_slot:"daily"},{grant:{schedule:"stock-evening-v1"}}]) {
    const c=taskCommands({kind:"source_check",parameters:{operation,...grant}});
    assert.equal(c.retry,false);
    assert.equal(c.pause,true);
    assert.equal(c.cancel,true);
    assert.match(c.notice,/个股图表资料/);
  }
  assert.equal(taskCommands({kind:"source_check",parameters:{operation}}).retry,true);
}

{
  const repair = {
    kind: "source_check",
    parameters: { operation: "stock_market_turnover" },
  };
  assert.equal(dataTaskTitle(repair), "沪深换手 · 批量补缺");
  const controls = taskCommands(repair);
  assert.equal(controls.retry, false);
  assert.equal(controls.resume, false);
  assert.equal(controls.pause, true);
  assert.equal(controls.cancel, true);
  assert.match(controls.notice, /个股图表资料/);
}

for (const source of [
  { scheduled_slot: "20:30" },
  { scheduled_slot: "fixed" },
  { scheduled_review: { slot: "21:00" } },
]) {
  const actions = taskCommands({
    kind: "source_check",
    parameters: { operation: "abnormal_review", ...source },
  });
  assert.equal(actions.cancel, true);
  assert.equal(actions.pause || actions.retry || actions.resume, false);
  assert.match(actions.notice, /异动与监管页手动核对/);
}
assert.equal(
  taskCommands({
    kind: "source_check",
    parameters: { operation: "abnormal_review" },
  }).retry,
  true,
);
