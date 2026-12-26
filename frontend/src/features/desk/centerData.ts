import { hosted } from "../../lib/deployment";
import type { Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import {
  dataTaskTitle,
  filterGapDiagnosisStocks,
} from "../data/dataPresentation";
import { isCalendarDate } from "../../components/marketDate";
import { stageLabel, stages } from "./navigation";

export const tools = [
  ["init", "首次初始化"],
  ["delta", "盘后更新"],
  ["extra", "独立补齐"],
  ["gaps", "缺口诊断"],
  ["identity", "上市身份"],
  ["history", "任务与历史"],
] as const;
export type DataTool = (typeof tools)[number][0];
export type DeskTab = "coverage" | "jobs" | "plans" | "stock-tape";
export type DataPanel =
  | DataTool
  | "plan"
  | "times"
  | "notes"
  | "breadth"
  | "quotes"
  | "membership"
  | "files"
  | "datasets"
  | "details"
  | "repair";
export const previewData = hosted || import.meta.env.VITE_DESK_PREVIEW === "1";
export const previewHint = hosted
  ? "公开站点仅供查阅数据覆盖和任务记录。采集与计划由站点管理。"
  : "独立联调副本不启动采集服务。可核对设置与历史记录，任务、外部请求和配置写入已停用。";

export function receiptTime(when: unknown) {
  if (
    typeof when !== "string" ||
    !isCalendarDate(when.slice(0, 10)) ||
    !/(?:Z|[+-]\d\d:\d\d)$/.test(when) ||
    !Number.isFinite(Date.parse(when))
  )
    return "—";
  return new Date(when).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}
export const slotName = (s: Row) =>
  /^[a-z]+$/.test(s.slot) ? s.label : stageLabel(s.slot);
export function archivedQuality(quality: unknown) {
  return quality === "complete"
    ? "已留档"
    : quality === "partial"
      ? "已留档 · 有缺项"
      : "已留档 · 范围待核";
}
export function receiptLabel(s: Row) {
  if (!s.snapshot_id) return s.reason?.includes("核验") ? "回执待核" : "未留存";
  return archivedQuality(s.quality);
}
function sameDay(when: unknown, day: string) {
  if (typeof when !== "string" || receiptTime(when) === "—") return false;
  return (
    new Date(Date.parse(when) + 8 * 3600000).toISOString().slice(0, 10) === day
  );
}
export function verifiedReceipts(
  d: Row | null,
  day: string,
  snapshot: string | undefined,
) {
  if (
    !snapshot ||
    !isCalendarDate(day) ||
    d?.version !== "desk-coverage-v1" ||
    d.snapshot_id !== snapshot ||
    d.date !== day ||
    !Array.isArray(d.slots)
  )
    return null;
  if (
    d.slots.some(
      (r: Row) =>
        !r ||
        (!stages.includes(r.slot) &&
          !["opening", "morning", "afternoon", "late"].includes(r.slot)) ||
        typeof r.label !== "string" ||
        !r.label.trim() ||
        (r.snapshot_id != null &&
          (typeof r.snapshot_id !== "string" ||
            !r.snapshot_id.trim() ||
            !sameDay(r.collected_end_at, day))) ||
        (!r.snapshot_id &&
          (r.mainline || r.quotes || r.collected_end_at || r.quality)) ||
        (r.mainline?.available_at &&
          (!sameDay(r.mainline.available_at, day) ||
            Date.parse(r.mainline.available_at) <
              Date.parse(r.collected_end_at))),
    )
  )
    return null;
  if (new Set(d.slots.map((r: Row) => r.slot)).size !== d.slots.length)
    return null;
  const m = d.membership;
  if (
    !m ||
    (m.count != null &&
      (m.snapshot_day !== day ||
        !Number.isSafeInteger(m.count) ||
        m.count < 0 ||
        !Array.isArray(m.dates) ||
        m.dates.some(
          (r: Row) =>
            !r ||
            !isCalendarDate(r.date) ||
            r.date > day ||
            !Number.isSafeInteger(r.count) ||
            r.count < 0,
        ) ||
        new Set(m.dates.map((r: Row) => r.date)).size !== m.dates.length ||
        m.dates.reduce((s: number, r: Row) => s + r.count, 0) !== m.count))
  )
    return null;
  return d;
}
export function compared(s?: Row) {
  const v = s?.mainline;
  return Number.isSafeInteger(v?.topics_comparable) &&
    Number.isSafeInteger(v?.topics_scanned) &&
    v.topics_scanned > 0 &&
    v.topics_comparable >= 0 &&
    v.topics_comparable <= v.topics_scanned
    ? v.topics_comparable + " / " + v.topics_scanned
    : "—";
}

export const phases = [
  ["all", "全部状态"],
  ["running", "运行中"],
  ["queued", "排队中"],
  ["paused", "暂停"],
  ["cancelled", "已取消"],
  ["failed", "失败"],
  ["partial", "部分完成"],
  ["awaiting", "等待确认"],
  ["done", "已完成"],
] as const;
export const taskTypes = [
  ["all", "全部类型"],
  ["increment", "增量"],
  ["initialise", "初始化"],
  ["auction_snapshot", "竞价"],
  ["intraday_snapshot", "盘中"],
  ["noon_snapshot", "午评"],
  ["market_supplement", "盘面补充"],
  ["sector_charts", "板块 K 线"],
  ["topics", "题材"],
  ["local", "本地核验"],
  ["quote_gap_source_check", "联网核验报价缺口"],
  ["monitor", "关注股监控"],
  ["core", "核心池"],
  ["alerts", "提醒核验"],
  ["selection", "策略"],
  ["tracking", "跟踪"],
  ["research", "研究"],
  ["backtest", "回测"],
  ["other", "其他任务"],
] as const;
export const jobId = (r: Row) => r.task_id || r.job_id;
export function taskType(r: Row) {
  const op = r.operation || r.parameters?.operation || r.kind;
  if (op?.startsWith("core_observation")) return "core";
  if (op?.startsWith("intraday_monitor")) return "monitor";
  if (op?.endsWith("alert_check")) return "alerts";
  if (op?.startsWith("topic_")) return "topics";
  if (op?.includes("tracking")) return "tracking";
  if (
    ["local_coverage_check", "listing_status_check"].includes(op) ||
    (op === "market_supplement" &&
      (r.parameters?.revalidate_only ?? r.revalidate_only) === true)
  )
    return "local";
  if (op === "sector_chart") return "sector_charts";
  if (op?.startsWith("auction_")) return "auction_snapshot";
  if (op === "initial_sync") return "initialise";
  if (op === "increment_sync") return "increment";
  return taskTypes.some(([id]) => id === op) ? op : "other";
}
export function jobPhase(row: Row) {
  const status = row.status;
  if (["succeeded", "completed", "no_change", "success"].includes(status))
    return "done";
  if (
    [
      "awaiting_confirmation",
      "pending_confirmation",
      "awaiting_confirm",
      "review_required",
      "unconfirmed",
    ].includes(status)
  )
    return "awaiting";
  if (status === "pending") return "queued";
  return status;
}
export function historyRows(
  items: Row[],
  stage: string,
  type: string,
  search: string,
) {
  const match = makeFuzzyMatcher(search);
  return items.filter(
    (r) =>
      (stage === "all" ||
        stage === jobPhase(r) ||
        (stage === "done" && r.display_status === "succeeded")) &&
      (type === "all" || taskType(r) === type) &&
      match(
        jobId(r),
        r.target_date,
        r.strategy_name,
        r.message,
        r.coverage_summary,
        dataTaskTitle(r),
      ),
  );
}

export const gapTypes = [
  ["all", "全部原因"],
  ["unknown", "待核验"],
  ["missing", "可补"],
  ["boundary", "本地包或来源无报价"],
  ["conflict", "重叠冲突"],
] as const;
export function gapType(episode: Row) {
  const status = episode.source_verification?.status;
  if (
    !status &&
    [
      "local_quote_conflict",
      "local_normalization_difference",
      "mixed_local_evidence",
    ].includes(episode.diagnosis_type)
  )
    return "conflict";
  if (status === "source_conflict" || status === "local_difference")
    return "conflict";
  if (
    status === "local_missing" ||
    (status === "partial" &&
      episode.source_verification?.returned_dates?.length > 0)
  )
    return "missing";
  if (
    status === "source_no_quote" ||
    (!status && episode.diagnosis_type === "source_unquoted_unknown")
  )
    return "boundary";
  return "unknown";
}
export function matchingGaps(
  d: Row,
  query: string,
  sort: string,
  kind: string,
) {
  const rows = filterGapDiagnosisStocks(d, query, sort);
  return kind === "all"
    ? rows
    : rows.filter((r) => r.episodes?.some((e: Row) => gapType(e) === kind));
}
