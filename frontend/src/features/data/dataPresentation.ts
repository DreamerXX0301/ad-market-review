import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { isCalendarDate } from "../../components/marketDate";
type DataRow = Record<string, any>;

export function dataTaskTitle(task: DataRow) {
  if (
    task.kind === "topic_refresh" &&
    task.parameters?.scope === "catalog-additions-v1"
  )
    return "新增题材同步";
  const operation = task.parameters?.operation || task.operation;
  if (task.kind === "source_check" && operation === "company_verification")
    return (
      "公司资料核对" +
      (task.parameters?.instrument_id
        ? " · " + task.parameters.instrument_id
        : "")
    );
  if (task.kind === "source_check" && operation === "stock_notices")
    return "个股近期公告";
  if (task.kind === "source_check" && operation === "stock_study")
    return "分钟指标预热";
  if (task.kind === "source_check" && operation === "stock_today")
    return (
      "今日分时" +
      (task.parameters?.instrument_id
        ? " · " + task.parameters.instrument_id
        : "")
    );
  if (task.kind === "source_check" && operation === "stock_turnover")
    return "沪深筹码 · 日换手";
  if (task.kind === "source_check" && operation === "stock_day_turnover")
    return "沪深换手 · 当日批量核对";
  if (task.kind === "source_check" && operation === "stock_market_turnover")
    return "沪深换手 · 批量补缺";
  if (task.kind === "source_check" && operation === "stock_close_turnover")
    return "重点股收盘换手";
  if (task.kind === "source_check" && operation === "stock_focus")
    return "重点股图表准备";
  if (task.kind === "source_check" && operation === "stock_tape")
    return (
      "个股图表" +
      (task.parameters?.instrument_id
        ? " · " + task.parameters.instrument_id
        : "与公告")
    );
  if (task.kind === "source_check" && operation === "noon_snapshot")
    return "午评快照采集";
  if (task.kind === "source_check" && operation === "local_coverage_check")
    return "本地数据核验";
  if (task.kind === "source_check" && operation === "quote_gap_source_check")
    return "向来源核验报价缺口";
  if (task.kind === "source_check" && operation === "listing_status_check")
    return "上市身份核验";
  if (task.kind === "source_check" && operation === "sector_charts")
    return task.parameters?.mode === "increment"
      ? "板块K线尾部增量"
      : "行业与概念全库K线";
  if (task.kind === "source_check" && operation === "sector_chart") {
    const name =
      task.parameters?.instrument?.name || task.parameters?.topic_code;
    return `单板块历史K线${name ? " · " + name : ""}`;
  }
  if (task.kind === "source_check" && operation === "market_supplement") {
    const {
      revalidate_only,
      year_history,
      recent_days,
      parent_sync_job_id,
      pool_history_version,
    } = task.parameters || task;
    if (revalidate_only === true) return "本地涨跌停证据核验";
    if (year_history === false)
      return parent_sync_job_id && recent_days === 1
        ? "当日盘面增量"
        : "盘面缺口修补";
    return pool_history_version
      ? "盘面细节与近一年涨跌停回补"
      : "盘面细节与年内涨跌停回补";
  }
  return (
    task.title ||
    (
      {
        initialise: "首次初始化",
        increment: "盘后增量同步",
        initial_sync: "首次初始化",
        increment_sync: "盘后增量同步",
        topic_refresh: "完整题材库同步",
        topic_init: "本地题材导入",
        research: "个股研究",
        backtest: "策略回测",
        selection: "策略选股",
        tracking_review: "跟踪条件核对",
        source_check: "来源能力检查",
      } as DataRow
    )[task.mode || task.kind] ||
    task.stage ||
    "后台任务"
  );
}

/** A noon day keeps its original task permanently; retries must never create another. */
export function dataNoonTaskControls(task: DataRow) {
  const noon =
    task.kind === "source_check" &&
    (task.parameters?.operation === "noon_snapshot" ||
      task.operation === "noon_snapshot");
  return {
    noon,
    canRetry: !noon,
    canResumeHere: !noon,
    notice: noon
      ? task.status === "paused"
        ? "午评只能在原交易日午休窗口继续原任务，请到午评页核对窗口；不会新建采集。"
        : "午评每天只提交一次，本日名额已占用，失败、取消或到期清理均不创建重试任务。"
      : null,
  };
}

/** Workbench buttons follow task_service.change_task and the job's protection
 * flag. In particular a time-bounded capture must not offer a dead retry. */
export function taskCommands(row: DataRow) {
  const op = row.operation || row.parameters?.operation;
  const marketRepair =
    op === "stock_market_turnover" || op === "stock_day_turnover";
  const scheduledChart =
    ["stock_turnover", "stock_focus", "stock_close_turnover"].includes(op) &&
    !!(row.parameters?.chart_slot || row.parameters?.grant?.schedule);
  const scheduledReview =
    op === "abnormal_review" &&
    !!(row.parameters?.scheduled_slot || row.parameters?.scheduled_review);
  const noReplay =
    scheduledReview ||
    [
      "auction_snapshot",
      "noon_snapshot",
      "intraday_snapshot",
      "intraday_monitor",
      "stock_today",
      "stock_notices",
      "company_verification",
      "core_observation_sample",
      "core_observation_calendar",
    ].includes(op);
  const child = ["strategy_batch_item", "strategy_batch_tracking"].includes(op);
  const local = ["selection", "tracking_review"].includes(row.kind);
  const purge = row.kind === "cleanup" && op === "workspace_purge";
  const maintenance = op === "local_storage_conversion";
  const canStop =
    row.interactive_stop_allowed !== false &&
    !child &&
    !purge &&
    !maintenance &&
    row.kind !== "increment" &&
    !["auction_snapshot", "noon_snapshot"].includes(op);
  const mayResume = !local && !noReplay && !maintenance && !child && !purge;
  const canRetry =
    mayResume &&
    !scheduledChart &&
    !marketRepair &&
    op !== "strategy_batch" &&
    [
      "initialise",
      "increment",
      "topic_init",
      "topic_refresh",
      "research",
      "source_check",
    ].includes(row.kind);
  return {
    pause: canStop && mayResume,
    cancel: canStop,
    resume: mayResume && !marketRepair,
    retry: canRetry,
    notice: scheduledReview
      ? "盘后异动按时段核对。需要补缺时，请在异动与监管页手动核对。"
      : marketRepair
        ? "已核对的个股会保留。继续补缺或重新查看范围，请到个股图表资料。"
        : scheduledChart
          ? "盘后图表按时段核对。需要补缺时，请到个股图表资料查看。"
          : op === "auction_snapshot"
            ? "竞价只在原窗口由自动计划按授权重试，不能手动复制或继续。"
            : op === "intraday_monitor" || op === "intraday_snapshot"
              ? "盘中每个时段只提交一次，未完成时请等待下一时段。"
              : op === "company_verification"
                ? "仅可取消，需要时回到个股资料核对缺项。"
                : op === "stock_notices"
                  ? "近期公告仅可取消，可回个股资料手动加载近 90 日公告。"
                  : op === "stock_today"
                    ? "今日分时仅支持取消。请在个股图表中重新查看当前分钟。"
                    : op === "core_observation_sample" ||
                        op === "core_observation_calendar"
                      ? "核心采样与日历准备不能手动重跑或继续。"
                      : local
                        ? "本地即时计算请回策略或跟踪页重新运行。"
                        : op === "strategy_batch" || child
                          ? "策略批次请在策略页核对，内部步骤不可单独重试。"
                          : maintenance
                            ? "请使用离线维护工具核对存储。"
                            : row.kind === "backtest"
                              ? "重新回测需在回测页确认新的参数和范围。"
                              : null,
  };
}

const countOrUnknown = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

export function sectorChartsInitializationView(
  initialization: DataRow | null | undefined,
) {
  const initialized = initialization?.initialized === true;
  const known =
    typeof initialization?.initialized === "boolean" &&
    typeof initialization?.can_initialize === "boolean";
  return {
    initialized,
    known,
    canInitialize:
      known && !initialized && initialization?.can_initialize === true,
    label: initialized
      ? "板块K线已初始化"
      : known
        ? "补齐全部板块K线"
        : "正在确认板块初始化状态",
    reason:
      initialization?.reason ||
      (initialized
        ? "板块历史K线已完成首次初始化，后续使用盘后增量追加尾部报价。"
        : known
          ? "仅首次补齐；真正失败或未完成时可继续补缺。"
          : "尚未取得板块初始化状态，请刷新后再操作。"),
    initializedDate: initialization?.initialized_date || null,
  };
}

export function isSectorChartsInitialTask(task: DataRow) {
  return (
    task.kind === "source_check" &&
    task.parameters?.operation === "sector_charts" &&
    task.parameters?.mode !== "increment"
  );
}

export function sectorChartsTaskBlocked(
  task: DataRow,
  initialization: DataRow | null | undefined,
) {
  return (
    isSectorChartsInitialTask(task) &&
    sectorChartsInitializationView(initialization).initialized
  );
}

/** Counts come from worker receipts, never from progress percentages. */
export function sectorChartsTaskProgress(task: DataRow) {
  if (
    task.kind !== "source_check" ||
    task.parameters?.operation !== "sector_charts"
  )
    return null;
  const counts: DataRow = {};
  let coverage: DataRow = {};
  const events = task.sector_progress_evidence
    ? [{ details: task.sector_progress_evidence }]
    : task.logs || [];
  for (const event of events) {
    const details = event.details || {};
    for (const key of [
      "completed_count",
      "total_count",
      "available_count",
      "request_count",
      "cache_hit_count",
      "failed_count",
      "unrequested_count",
    ])
      if (countOrUnknown(details[key]) !== null) counts[key] = details[key];
    if (details.coverage && typeof details.coverage === "object")
      coverage = details.coverage;
  }
  return {
    completed: countOrUnknown(counts.completed_count),
    total: countOrUnknown(counts.total_count ?? coverage.catalog_count),
    available: countOrUnknown(counts.available_count),
    requested: countOrUnknown(counts.request_count),
    cached: countOrUnknown(counts.cache_hit_count),
    failed: countOrUnknown(counts.failed_count),
    unrequested: countOrUnknown(counts.unrequested_count),
    complete: countOrUnknown(coverage.complete_count),
    partial: countOrUnknown(coverage.partial_count),
    collectionComplete:
      typeof coverage.collection_complete === "boolean"
        ? coverage.collection_complete
        : null,
    historyComplete:
      typeof coverage.complete === "boolean" ? coverage.complete : null,
  };
}

/** Absent batch receipts are unknown even when a few single-code charts exist. */
export function sectorChartsStatusView(
  configuration: DataRow | null | undefined,
) {
  return {
    targetDate: isCalendarDate(configuration?.target_date)
      ? configuration!.target_date
      : null,
    catalog: countOrUnknown(configuration?.catalog_count),
    available: countOrUnknown(configuration?.available_count),
    complete: countOrUnknown(configuration?.complete_count),
    partial: countOrUnknown(configuration?.partial_count),
    failed: countOrUnknown(configuration?.failed_count),
    unrequested: countOrUnknown(configuration?.unrequested_count),
    requested: countOrUnknown(configuration?.request_count),
    cached: countOrUnknown(configuration?.cache_hit_count),
    collectionComplete:
      typeof configuration?.collection_complete === "boolean"
        ? configuration.collection_complete
        : null,
    historyComplete:
      typeof configuration?.complete === "boolean"
        ? configuration.complete
        : null,
    lastJob: configuration?.last_job || null,
    verifiedAt: configuration?.verified_at ?? null,
  };
}

/** Publication and source readiness are separate; partial follow-ups cannot reopen initialization. */
export function initializationWindowView(
  configuration: DataRow | null | undefined,
) {
  const window =
    typeof configuration?.default_window === "string" &&
    configuration.default_window.trim()
      ? configuration.default_window
      : null;
  const years =
    typeof configuration?.default_years === "number" &&
    Number.isFinite(configuration.default_years) &&
    configuration.default_years > 0
      ? configuration.default_years
      : null;
  return {
    window,
    years,
    known: !!window && years !== null,
    label:
      typeof configuration?.default_label === "string" &&
      configuration.default_label
        ? configuration.default_label
        : years
          ? `近${years}年`
          : "已配置历史窗口",
    notice:
      configuration?.notice ||
      "实际覆盖以发布后逐项核验为准，其他模块各有独立留存范围。",
  };
}
export function initializationView(
  initialization: DataRow | null | undefined,
  window?: DataRow | null,
) {
  const mainPublished = initialization?.main_published === true;
  const known =
    typeof initialization?.main_published === "boolean" &&
    typeof initialization?.can_initialize === "boolean";
  return {
    mainPublished,
    known,
    canInitialize:
      known && !mainPublished && initialization?.can_initialize === true,
    label: mainPublished
      ? "主行情已初始化"
      : known
        ? `开始${initializationWindowView(window).label}初始化`
        : "正在确认初始化状态",
    reason:
      initialization?.reason ||
      (known
        ? "仅在首次使用、尚未发布主行情时运行。"
        : "尚未取得后端初始化状态，请刷新后再操作。"),
  };
}

export function initializationTaskBlocked(
  task: DataRow,
  initialization: DataRow | null | undefined,
) {
  return (
    initializationView(initialization).mainPublished &&
    ["initialise", "initial_sync"].includes(task.kind || task.mode)
  );
}

export function visibleWarnings(items: unknown): unknown[] {
  return (Array.isArray(items) ? items : items ? [items] : []).filter(Boolean);
}

/** Coverage percentages need their own evidence and denominator, not row share. */
export function datasetCoverageView(dataset: DataRow) {
  const progress = dataset.coverage_progress || {};
  const observed = countOrUnknown(progress.observed_count);
  const expected = countOrUnknown(progress.expected_count);
  const valid =
    progress.state === "known" &&
    observed !== null &&
    expected !== null &&
    expected > 0 &&
    observed <= expected;
  const percent = valid ? (observed / expected) * 100 : null;
  const suppliedState =
    progress.coverage_status || progress.display_coverage_state;
  const displayState =
    suppliedState === "on_demand" && !valid
      ? "on_demand"
      : !valid
        ? "unknown"
        : observed === expected
          ? "covered"
          : "partial";
  const suppliedLabel =
    progress.coverage_label || progress.display_coverage_label;
  const displayLabel =
    suppliedState === displayState &&
    typeof suppliedLabel === "string" &&
    suppliedLabel
      ? suppliedLabel
      : (
          {
            covered: "本项已覆盖",
            partial: "存在缺口",
            unknown: "待核验",
            on_demand: "按需计算",
          } as const
        )[displayState];
  const percentText =
    percent === null
      ? null
      : percent === 100
        ? "100%"
        : percent > 99.99
          ? "<100%"
          : percent > 0 && percent < 0.01
            ? "<0.01%"
            : `${percent.toFixed(2)}%`;
  return {
    label: progress.label || "覆盖完整度",
    observed,
    expected,
    percent,
    unit: progress.unit || "条",
    basis: progress.basis || "应有总量尚未核验，记录条数不用于推算完整度",
    reason: progress.reason || (valid ? null : "覆盖比例待核验"),
    known: valid,
    displayState,
    displayLabel,
    percentText,
    catalogCount: countOrUnknown(progress.catalog_count),
    pendingListingCount: countOrUnknown(progress.pending_listing_count),
    unknownIdentityCount: countOrUnknown(progress.unknown_count),
  };
}

export function listingIdentityView(identities: DataRow | undefined | null) {
  const catalog = countOrUnknown(
    identities?.catalog_count ?? identities?.stock_count,
  );
  const listed = countOrUnknown(
    identities?.listed_count ?? identities?.known_count,
  );
  const pending = countOrUnknown(identities?.pending_listing_count);
  const unknown = countOrUnknown(identities?.unknown_count);
  const consistent =
    catalog !== null &&
    listed !== null &&
    pending !== null &&
    unknown !== null &&
    listed + pending + unknown === catalog;
  const expected = consistent ? listed + unknown : null;
  return {
    catalog,
    listed,
    pending,
    unknown,
    expected,
    complete: consistent && unknown === 0 && expected !== null && expected > 0,
  };
}

function listingCodes(text: string) {
  return [
    ...new Set(
      text
        .toUpperCase()
        .split(/[\s,，;；、]+/)
        .filter(Boolean),
    ),
  ];
}

export function listingConfirmationDraft(
  text: string,
  status: string,
  reason: string,
  evidence: string,
  businessDate?: string,
) {
  const identifiers = listingCodes(text);
  if (!identifiers.length || identifiers.length > 128)
    return { error: "每次请选择1至128只股票。" };
  if (identifiers.some((id) => !/^\d{6}\.(SH|SZ|BJ)$/.test(id)))
    return {
      error: "请填写完整股票代码，例如000001.SZ；不能仅凭六位代码猜测交易所。",
    };
  if (!["pending", "unknown"].includes(status))
    return { error: "请选择人工确认的身份状态。" };
  if (!reason.trim() || reason.trim().length > 1000)
    return { error: "请填写1至1000字的核验说明。" };
  if (evidence.trim().length > 4000) return { error: "补充依据最多4000字。" };
  if (!businessDate || !isCalendarDate(businessDate))
    return { error: "当前业务日尚未读取，请刷新后再确认。" };
  return {
    error: null,
    payload: {
      instrument_ids: identifiers,
      status,
      reason: reason.trim(),
      evidence: evidence.trim(),
      observed_business_date: businessDate,
    },
  };
}

export function listingEvidence(row: DataRow, current: boolean) {
  const proof = current ? row.reference?.quote_presence : null;
  const count = countOrUnknown(proof?.valid_quote_count);
  const sourceDate = isCalendarDate(row.source_list_date)
    ? row.source_list_date
    : null;
  const absent =
    proof?.absence_verified === true &&
    count === 0 &&
    proof.analysis_observed_rows === 0 &&
    proof.raw_observed_rows === 0 &&
    proof.observed_quote_rows === 0 &&
    proof.ambiguous_quote_keys === 0;
  const quoted = count !== null && count > 0;
  const pending = row.listing_status === "pending" && absent;
  function guidance() {
    if (row.source_list_date && !sourceDate)
      return ["名录日期无效", "请先核对来源日期和上市公告。"];
    if (!proof)
      return ["尚无本版报价核验", "先核验本地数据，再对照名录与公告。"];
    if (quoted)
      return [
        sourceDate ? "报价与名录日期冲突" : "已有报价，上市日待核",
        "请核对交易所公告。首条报价不能代替上市日。",
      ];
    if (!absent)
      return ["无报价证据不足", "请检查原始文件、异常记录和重复报价。"];
    if (pending)
      return [
        row.evidence_kind === "source_list_date"
          ? "来源提供了后续上市日"
          : "人工确认尚未上市",
        "本次单列，下次盘后更新将重新核对。",
      ];
    return [
      "未见报价，上市安排待核",
      "请核对上市公告。没有明确安排时保留待核验。",
    ];
  }
  const [title, next] = guidance();
  const editable =
    row.can_edit === true && row.evidence_kind !== "source_list_date";
  return {
    title,
    next,
    sourceDate,
    absent,
    quoted,
    count,
    editable,
    mayMarkPending:
      editable &&
      absent &&
      !row.source_list_date &&
      row.listing_status === "unknown",
  };
}

/** Re-evaluate pasted codes as a batch. Never infer eligibility from the row that opened the form. */
export function listingEditScope(data: DataRow | null, text: string) {
  const ids = data?.identities;
  const codes = listingCodes(text);
  if (!ids || !codes.length || codes.length > 128)
    return { editable: false, mayMarkPending: false };
  const rows = new Map<string, DataRow>();
  for (const list of [ids.unknown, ids.pending_listing]) {
    if (!Array.isArray(list)) continue;
    for (const row of list) rows.set(row.instrument_id, row);
  }
  const selected = codes.map((id) => {
    const row = rows.get(id);
    return row && listingEvidence(row, data?.summary_is_current === true);
  });
  return {
    editable: selected.every((entry) => entry?.editable),
    mayMarkPending: selected.every((entry) => entry?.mayMarkPending),
  };
}

export function listingEvidenceLines(row: DataRow, current = true) {
  const reference = row.reference;
  if (typeof reference === "string") return reference.trim() ? [reference] : [];
  if (!reference || typeof reference !== "object") return [];
  const values: string[] = [];
  const quote = current ? reference.quote_presence : null;
  if (countOrUnknown(quote?.valid_quote_count) !== null)
    values.push(
      `本版有效报价 ${quote.valid_quote_count} 条${isCalendarDate(quote.first_quote_date) ? `，首条 ${quote.first_quote_date}` : ""}${isCalendarDate(quote.last_quote_date) ? `，最近 ${quote.last_quote_date}` : ""}`,
    );
  if (quote) {
    values.push(
      `原始包 ${countOrUnknown(quote.raw_observed_rows) ?? "未核"} · 分析行情 ${countOrUnknown(quote.analysis_observed_rows) ?? "未核"} · 异常或重复键 ${countOrUnknown(quote.ambiguous_quote_keys) ?? "未核"}`,
    );
  }
  const manual = reference.manual_confirmation;
  if (manual?.reason)
    values.push(
      `人工说明（${manual.observed_business_date || "观察日未知"}）· ${manual.reason}`,
    );
  if (typeof manual?.evidence === "string" && manual.evidence.trim())
    values.push(manual.evidence.trim());
  if (manual?.confirmation_id)
    values.push(
      `人工确认记录 ${manual.confirmation_id}${manual.observed_business_date ? ` · 观察业务日 ${manual.observed_business_date}` : ""}`,
    );
  return values;
}

export function gapEpisodeView(episode: DataRow) {
  const source = episode.source_verification;
  const labels: Record<string, string> = {
    local_missing: "来源有可补报价",
    partial: "来源部分返回报价",
    source_no_quote: "来源同样无报价",
    source_conflict: "重叠价量冲突 · 待核验",
    local_difference: "本地与来源报价存在差异",
    matched: "重叠报价一致",
    failed: "来源核验未完成",
  };
  const verified =
    source && typeof source === "object" && typeof source.status === "string";
  return {
    label: verified
      ? labels[source.status] || episode.type_label || "来源证据待核验"
      : episode.type_label || "原因待核验",
    reason:
      verified && source.reason
        ? source.reason
        : episode.reason || "尚无能够确定原因的证据。",
    impact: episode.impact || "该范围的严格日线信号和可比收益需要保留缺口。",
    nextAction:
      verified && source.next_action
        ? source.next_action
        : episode.next_action || "需明确来源或身份依据后再处理，不补造报价。",
    source: verified ? source : null,
  };
}

/** Only local report classifications are shown; a long blank interval never proves suspension. */
export function filterGapDiagnosisStocks(
  diagnosis: DataRow | null | undefined,
  query: string,
  sort: string,
) {
  const matches = makeFuzzyMatcher(query);
  const rows: DataRow[] = Array.isArray(diagnosis?.stocks)
    ? diagnosis.stocks
    : [];
  const value = (row: DataRow) => countOrUnknown(row[sort]);
  return rows
    .filter((row) =>
      matches(
        row.name,
        row.code,
        row.instrument_id,
        (row.episodes || []).flatMap((episode: DataRow) => {
          const view = gapEpisodeView(episode);
          return [
            episode.start_date,
            episode.end_date,
            view.label,
            view.reason,
            episode.dates,
          ];
        }),
      ),
    )
    .slice()
    .sort((a, b) => {
      const av = value(a),
        bv = value(b);
      return av === null
        ? bv === null
          ? String(a.instrument_id).localeCompare(String(b.instrument_id))
          : 1
        : bv === null
          ? -1
          : bv - av ||
            String(a.instrument_id).localeCompare(String(b.instrument_id));
    });
}

/** The archive records three nested sets. Never derive the two gap types
 * from a single total, or infer completeness from a truncated calendar. */
export function supplementCoverageView(value: DataRow | null | undefined) {
  const date = isCalendarDate(value?.target_date)
    ? (value!.target_date as string)
    : null;
  const range = (
    label: string,
    covered: unknown,
    expected: unknown,
    observedCount?: unknown,
    options: {
      unit?: string;
      complete?: boolean;
      startKnown?: boolean;
      conflict?: boolean;
    } = {},
  ) => {
    const total = countOrUnknown(expected);
    const verified = countOrUnknown(covered);
    const seen = countOrUnknown(observedCount);
    // With a partial calendar, retain attested counts but suppress the denominator.
    const consistent =
      !!date &&
      !options.conflict &&
      verified !== null &&
      (total === null || verified <= total) &&
      (observedCount == null ||
        (seen !== null &&
          seen >= verified &&
          (total === null || seen <= total)));
    const known =
      consistent &&
      total !== null &&
      total > 0 &&
      options.startKnown !== false &&
      !(options.complete === true && verified !== total);
    const missing = known ? total - verified : null;
    const unverified = known && seen !== null ? seen - verified : null;
    const unreceived = known && seen !== null ? total - seen : null;
    const notes = [
      unverified ? `${unverified} 日未验完整` : null,
      unreceived ? `${unreceived} 日未取得` : null,
    ].filter(Boolean);
    const complete = missing === 0 && (options.complete ?? seen === total);
    return {
      label,
      covered: known ? verified : null,
      retained: consistent ? verified : null,
      total: known ? total : null,
      observed: known ? seen : null,
      unverified,
      unreceived,
      missing,
      complete,
      gapLabel: !date
        ? "暂无可核验日期"
        : options.startKnown === false
          ? "年初日历不足，分母待核验"
          : missing === null
            ? "覆盖待核验"
            : complete
              ? "已验收"
              : missing === 0
                ? "数量相符，完整性待核验"
                : notes.join(" · ") ||
                  `${missing} ${options.unit || "日"}待核验`,
    };
  };
  const inconsistent = (a: unknown, b: unknown) =>
    countOrUnknown(a) !== null && countOrUnknown(b) !== null && a !== b;
  const conflict = inconsistent(
    value?.annual_expected_days,
    value?.annual_down_expected_days,
  );
  const up = range(
    "年内涨停",
    value?.annual_covered_days,
    value?.annual_expected_days,
    value?.annual_observed_days,
    {
      complete: value?.annual_complete === true,
      startKnown: value?.annual_start_known,
      conflict,
    },
  );
  const down = range(
    "年内跌停",
    value?.annual_down_covered_days,
    value?.annual_down_expected_days,
    value?.annual_down_observed_days,
    {
      complete: value?.annual_down_complete === true,
      startKnown: value?.annual_down_start_known,
      conflict,
    },
  );
  const sector = range(
    "板块日行情",
    value?.sector_index_rows,
    value?.sector_index_catalog_count,
    undefined,
    { unit: "组", complete: value?.sector_index_complete === true },
  );
  const year = value?.rolling_year;
  const rollingConflict = inconsistent(
    year?.up?.expected_days,
    year?.down?.expected_days,
  );
  const rolling =
    date &&
    year?.end === date &&
    isCalendarDate(year.start) &&
    year.start === rollingYearStart(date)
      ? {
          start: year.start,
          end: date,
          pools: [
            range(
              "涨停",
              year.up?.covered_days,
              year.up?.expected_days,
              year.up?.observed_days,
              { conflict: rollingConflict },
            ),
            range(
              "跌停",
              year.down?.covered_days,
              year.down?.expected_days,
              year.down?.observed_days,
              { conflict: rollingConflict },
            ),
          ],
        }
      : null;
  const sealKnown =
    !!date &&
    value?.seal_complete === true &&
    countOrUnknown(value?.seal_rows) !== null;
  const missing: string[] = [];
  if (date) {
    if (!sealKnown) missing.push("封板明细待核验");
    if (!sector.complete) missing.push(`板块日行情 ${sector.gapLabel}`);
    for (const pool of [up, down])
      if (!pool.complete) missing.push(`${pool.label} ${pool.gapLabel}`);
    if (!rolling) missing.push("近一年范围待核验");
    else
      for (const pool of rolling.pools)
        if (!pool.complete)
          missing.push(`近一年${pool.label} ${pool.gapLabel}`);
  }
  return {
    date,
    up,
    down,
    sector,
    sealKnown,
    rolling,
    missing: missing.join(" · "),
    fundLabel: !date
      ? "暂无档案"
      : value?.fund_flow_complete === true &&
          countOrUnknown(value?.fund_flow_rows) !== null
        ? "已核验"
        : value?.fund_flow_retired === true
          ? "当前未采集"
          : "待核验",
  };
}

// Mirrors limit_pool_scope.rolling_start, including a Feb 29 observation.
function rollingYearStart(day: string) {
  const start = new Date(day + "T00:00:00Z");
  if (day.endsWith("-02-29")) start.setUTCDate(28);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  start.setUTCDate(start.getUTCDate() + 1);
  return start.toISOString().slice(0, 10);
}

/** Server Beijing time is authoritative; missing clock metadata never opens sync. */
export function incrementWindowView(window: DataRow | null | undefined) {
  const cutoff =
    window?.timezone === "Asia/Shanghai" &&
    typeof window.cutoff === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window.cutoff)
      ? window.cutoff
      : null;
  const allowed = !!cutoff && window?.increment_allowed === true;
  return {
    allowed,
    cutoff,
    reason: allowed
      ? "已到盘后安全时间，可提交手动增量。"
      : window?.reason || "正在确认北京时间盘后更新窗口，请稍后重试。",
    label: allowed
      ? "开始盘后增量"
      : cutoff
        ? cutoff + " 后可运行"
        : "等待盘后窗口",
  };
}

/** A minute clock refresh can cross the cutoff before the heavier receipt refresh. */
export function syncReceiptView(
  data: DataRow | null | undefined,
  liveWindow?: DataRow | null,
  clockError?: string,
) {
  const status = data?.sync_window;
  const clock =
    !status || (liveWindow?.now && liveWindow.now >= status.now)
      ? liveWindow
      : status;
  const windowView = incrementWindowView(clock);
  const receipt = data?.sync_operations?.increment;
  const day = receipt?.completion_safe_date ?? status?.completion_safe_date;
  const changedWindow =
    !!clock?.completion_safe_date &&
    !!day &&
    clock.completion_safe_date !== day;
  const known =
    typeof receipt?.completed === "boolean" &&
    isCalendarDate(day) &&
    day === clock?.completion_safe_date;
  const incrementWindow =
    clockError || (windowView.allowed && !known)
      ? {
          ...windowView,
          allowed: false,
          label: "等待核对窗口",
          reason: "请重新读取盘后窗口和本日任务回执。",
        }
      : windowView;
  const supplement = data?.sync_operations?.supplement;
  const supplementComplete =
    supplement?.completed && supplement.rolling_year_completed === false
      ? {
          ...supplement,
          completed: false,
          reason: "原任务已完成年内范围，近一年需单独核对。",
        }
      : supplement;
  const incrementComplete =
    incrementWindow.allowed && receipt?.completed === true
      ? {
          ...receipt,
          label:
            receipt.task?.status === "no_change"
              ? "本日已检查，无需追加"
              : receipt.task?.status === "partial"
                ? "主行情已更新，仍有缺项"
                : "本日主行情已更新",
        }
      : null;
  return {
    changedWindow,
    incrementWindow,
    incrementComplete,
    supplementComplete,
  };
}
