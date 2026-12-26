import { isCalendarDate } from "../../components/marketDate";

type Entry = Record<string, any>;
export type SectorChartSelection = {
  topicCode: string;
  name: string;
  proxy: boolean;
  notice: string;
};

const validCode = (value: unknown): value is string =>
  typeof value === "string" && /^\d{6}\.(TI|SH|SZ)$/.test(value);

function directCode(row: Entry) {
  for (const value of [
    row.topic_code,
    row.thscode,
    typeof row.topic_id === "string"
      ? row.topic_id.replace(/^fuyao-/, "")
      : null,
  ])
    if (validCode(value)) return value;
  return null;
}

export function sectorChartTarget(row: Entry, candidates: Entry[] = []) {
  const direct = directCode(row);
  if (direct)
    return {
      topicCode: direct,
      name: typeof row.name === "string" ? row.name : direct,
      proxy: false,
      notice: "同花顺板块指数历史日K；历史成分股覆盖另行判断",
      reason: "",
    };
  const matches = candidates.filter(
    (candidate) =>
      row.kind === "industry" &&
      candidate.kind === "industry" &&
      typeof row.name === "string" &&
      row.name.trim() !== "" &&
      typeof candidate.name === "string" &&
      candidate.name.trim() === row.name.trim() &&
      directCode(candidate),
  );
  const unique = [
    ...new Set(matches.map((candidate) => directCode(candidate))),
  ];
  if (unique.length === 1)
    return {
      topicCode: unique[0],
      name: row.name,
      proxy: true,
      notice: "同名同花顺行业指数；与东财资金分类分别计算，不代表相同成分",
      reason: "",
    };
  return {
    topicCode: null,
    name: typeof row.name === "string" ? row.name : "板块",
    proxy: false,
    notice: "",
    reason:
      unique.length > 1
        ? "同名行业对应多个同花顺指数，尚不能唯一定位板块K线"
        : "尚无可核验的同名同花顺指数标识，不能用资金分类代码猜测板块K线",
  };
}

/** A stock membership can have a local ID or an unrelated provider code.
 * Admit only an explicit source index from the published Fuyao category. */
export function membershipChartTarget(row: Entry): SectorChartSelection | null {
  if (
    row.source !== "fuyao" ||
    (row.kind !== "concept" && row.kind !== "industry") ||
    !validCode(row.source_code)
  )
    return null;
  const target = sectorChartTarget({
    topic_code: row.source_code,
    name: row.name,
  });
  return { ...target, topicCode: row.source_code };
}

export function sectorChartRequest(
  topicCode: string,
  date: string,
  period?: "D" | "W" | "M",
) {
  if (!validCode(topicCode) || !validDay(date)) return null;
  const query = new URLSearchParams({ topic_code: topicCode, date });
  if (period) query.set("period", period);
  return "/market/sector-chart?" + query;
}

function validDay(value: unknown): value is string {
  return typeof value === "string" && isCalendarDate(value);
}

/** An alert belongs to the event day even when the joined round is newer. */
export function sectorTrackingDay(row: Entry, businessDay: string) {
  const value = row.event_id
    ? row.business_date
    : row.end_business_date || row.valuation_date || businessDay;
  return validDay(value) ? value : "";
}

/** The worker requires a quote on the observation day. Interior gaps and
 * unavailable member archives do not invalidate a verified index series. */
export function sectorChartIssue(
  data: Entry | null,
  code: string,
  date: string,
  period: "D" | "W" | "M",
) {
  if (!validCode(code) || !validDay(date)) return "板块来源代码或观察日无效。";
  if (!data) return "";
  const instrument = data.instrument;
  const [numericCode, exchange] = code.split(".");
  if (
    instrument?.instrument_id !== code ||
    instrument.kind !== "index" ||
    (instrument.code != null && instrument.code !== numericCode) ||
    (instrument.exchange != null && instrument.exchange !== exchange) ||
    [
      instrument.topic_code,
      instrument.thscode,
      data.topic_code,
      data.cache_source_request?.topic_code,
      data.coverage?.source_request?.topic_code,
    ].some((value) => value != null && value !== code) ||
    data.as_of !== date ||
    data.period !== period ||
    data.price_basis !== "none" ||
    (data.requested_price_basis != null &&
      data.requested_price_basis !== "none") ||
    (data.price_unit != null && data.price_unit !== "点") ||
    (data.amount_unit != null && data.amount_unit !== "CNY") ||
    typeof data.snapshot_id !== "string" ||
    !data.snapshot_id.trim() ||
    !Array.isArray(data.bars)
  )
    return "板块、日期、周期、原始点位或行情版本未通过核验，请刷新缓存状态。";
  if (data.available === false && !data.bars.length) return "";
  const {
    requested_start: start,
    requested_end: end,
    start: observed,
  } = data.coverage || {};
  if (
    data.available !== true ||
    !data.bars.length ||
    (start != null && !validDay(start)) ||
    (end != null && end !== date) ||
    (observed != null &&
      (!validDay(observed) ||
        (start && observed < start) ||
        observed > data.bars[0]?.date ||
        (period === "D" && observed !== data.bars[0]?.date))) ||
    (data.coverage?.end != null &&
      data.coverage.end !== data.bars.at(-1)?.date) ||
    (data.cache_as_of != null &&
      (!validDay(data.cache_as_of) ||
        data.cache_as_of < date ||
        (data.cache_as_of > date &&
          data.projected_from_later_cache !== true))) ||
    data.bars.some(
      (bar: Entry, i: number) =>
        !validDay(bar?.date) ||
        bar.date > date ||
        (start && bar.date < start) ||
        (i > 0 && bar.date <= data.bars[i - 1].date) ||
        (bar.instrument_id != null && bar.instrument_id !== code) ||
        (bar.topic_code != null && bar.topic_code !== code) ||
        (bar.thscode != null && bar.thscode !== code) ||
        ![bar.open, bar.high, bar.low, bar.close].every(
          (value) => Number.isFinite(value) && value > 0,
        ) ||
        bar.low > Math.min(bar.open, bar.close) ||
        bar.high < Math.max(bar.open, bar.close) ||
        (bar.price_basis != null && bar.price_basis !== "none"),
    )
  )
    return "板块报价与所选窗口不符，已停止展示，请刷新缓存状态。";
  if (data.bars.at(-1).date !== date)
    return `${date} 缺少板块报价，不能用 ${data.bars.at(-1).date} 的点位代替。请刷新缓存状态。`;
  return "";
}

export function sectorCoverage(data: Entry) {
  const c = data.coverage || {};
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;
  const span = (start: unknown, end: unknown) =>
    validDay(start) && validDay(end) && start <= end && end <= data.as_of
      ? start + " 至 " + end
      : "待核验";
  const dates: string[] = Array.isArray(c.missing_dates)
    ? c.missing_dates.filter(
        (day: unknown) =>
          validDay(day) && day >= c.requested_start && day <= data.as_of,
      )
    : [];
  return {
    window: span(c.requested_start, c.requested_end),
    observed: span(c.start, c.end),
    expectedCount: count(c.expected_count),
    observedCount: count(c.observed_count),
    cacheDay: validDay(data.cache_as_of) ? data.cache_as_of : "待核验",
    projected: data.projected_from_later_cache === true,
    missing: count(c.missing_count),
    dates,
    volumeUnknown: count(c.volume_unknown_count),
    amountUnknown: count(c.amount_unknown_count),
  };
}

export function sectorTaskMatches(
  task: Entry | null | undefined,
  topicCode: string,
  date: string,
  expectedId?: string,
) {
  const id = task?.task_id || task?.job_id;
  return (
    !!task &&
    task.parameters?.operation === "sector_chart" &&
    task.parameters?.topic_code === topicCode &&
    task.parameters?.as_of === date &&
    task.target_date === date &&
    typeof id === "string" &&
    id.trim().length > 0 &&
    (expectedId === undefined || id === expectedId)
  );
}

const success = new Set([
  "completed",
  "succeeded",
  "success",
  "no_change",
  "partial",
]);
const active = new Set(["submitting", "queued", "pending", "running"]);
const captions: Record<string, string> = {
  submitting: "正在提交",
  queued: "排队等待",
  pending: "排队等待",
  running: "加载进行中",
  completed: "加载已完成",
  succeeded: "加载已完成",
  success: "加载已完成",
  no_change: "缓存已可用",
  partial: "已完成 · 数据有缺口",
  failed: "加载失败",
  paused: "已暂停",
  cancelled: "已取消",
  canceled: "已取消",
};
const stages: Record<string, string> = {
  submitting: "提交单板块历史任务",
  queued: "等待工作进程",
  pending: "等待工作进程",
  running: "读取并核验板块历史",
  starting: "准备板块历史",
  recovery: "恢复已授权的板块历史任务",
  fetching: "读取板块历史",
  saving: "保存已核验板块历史",
  succeeded: "板块历史已留存",
  completed: "板块历史已留存",
  success: "板块历史已留存",
  no_change: "已核验缓存可用",
  partial: "板块历史已留存，缺口见说明",
  failed: "板块历史未能完成",
  paused: "等待手动继续",
  cancelled: "任务已停止",
  canceled: "任务已停止",
};

export function sectorTaskProgress(task: Entry) {
  const status = typeof task.status === "string" ? task.status : "unknown";
  const reported = task.progress;
  const numeric =
    typeof reported === "number" &&
    Number.isFinite(reported) &&
    reported >= 0 &&
    reported <= 100;
  const complete = success.has(status);
  const progress = complete
    ? 100
    : status === "queued" || status === "pending"
      ? 0
      : numeric
        ? reported
        : null;
  const stage =
    typeof (task.stage || task.phase) === "string"
      ? task.stage || task.phase
      : status;
  const message = task.error_summary || task.message;
  return {
    status,
    statusLabel: captions[status] || "任务状态待确认",
    active: active.has(status),
    complete,
    progress,
    progressLabel:
      progress === null ? "进度待确认" : `${Number(progress.toFixed(1))}%`,
    stage:
      stages[stage] ||
      (/[\u3400-\u9fff]/.test(stage) ? stage : "读取并核验板块历史"),
    message:
      typeof message === "string" && message.trim()
        ? message
        : status === "paused"
          ? "任务已暂停，可到数据中心手动继续。"
          : complete
            ? "实际历史范围和缺口以图表说明为准。"
            : "进度来自后台任务回报，不按等待时间估算。",
    tone:
      status === "failed"
        ? "danger"
        : ["partial", "paused", "cancelled", "canceled"].includes(status)
          ? "warn"
          : complete
            ? "good"
            : "neutral",
  };
}
