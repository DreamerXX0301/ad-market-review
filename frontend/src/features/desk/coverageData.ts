import { isCalendarDate } from "../../components/marketDate";
import { integer } from "../../lib/format";
import type { Row } from "../../lib/api";
import { datasetCoverageView } from "../data/dataPresentation";

const count = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
export const ratio = (n: unknown, total: unknown) =>
  count(n) && count(total) && total > 0 && n <= total ? n / total : null;
export const pair = (n: unknown, total: unknown) =>
  ratio(n, total) == null ? "—" : integer(n) + " / " + integer(total);

const issueNames = {
  no_quote: "当日缺报",
  outside: "名录外报价",
  corporate_action: "公司行动",
  no_previous: "缺前日报价",
  calendar_start: "日历起点",
  not_comparable: "涨跌幅不可比",
};
const issueDetails = {
  no_quote: "已上市名录内未找到当日报价，不能据此认定停牌。",
  outside: "已留存报价，未匹配到当日已核实上市名录。",
  corporate_action: "当日有公司行动，原始报价不能直接跨日比较。",
  no_previous: "没有前一市场交易日的报价，无法计算涨跌幅。",
  calendar_start: "当前日历没有前一市场交易日。",
  not_comparable: "相邻交易日的涨跌幅计算依据不足。",
};
type IssueKey = keyof typeof issueNames;
type Issue = { name: string; instrument_id: string; reason: IssueKey };
export const issueName = (r: Issue) => issueNames[r.reason];
export const issueDetail = (r: Issue) => issueDetails[r.reason];
export const issueGroup = (r: Issue) =>
  r.reason === "no_quote" || r.reason === "outside" ? "行情对照" : "涨跌家数";

type Check = {
  expected: number;
  matched: number;
  missing: number;
  outside: number;
  unavailable: number;
  issues: Issue[];
  omitted: number;
};

/** A quote outside the dated master may also lack a comparable return.
 * The two checks are independent. The missing count cannot be inferred by
 * simply subtracting the total quote count from the size of the master. */
export function verifiedQuoteCheck(
  summary: Row | null,
  day: string,
  snapshot: string | undefined,
): Check | null {
  const v = summary?.quote_check,
    b = summary?.breadth;
  if (
    !snapshot ||
    !isCalendarDate(day) ||
    summary?.version !== "market-desk-summary-v1" ||
    summary.date !== day ||
    summary.snapshot_id !== snapshot ||
    !b ||
    !v ||
    !Array.isArray(v.issues)
  )
    return null;
  const { expected, matched, missing, outside, unavailable, issues, omitted } =
    v as Check;
  if (
    ![
      expected,
      matched,
      missing,
      outside,
      unavailable,
      omitted,
      b.up,
      b.down,
      b.flat,
      b.unknown,
      b.total,
    ].every(count) ||
    expected === 0 ||
    expected !== b.expected_current_universe ||
    matched + missing !== expected ||
    matched + outside !== b.total ||
    unavailable !== b.unknown ||
    b.up + b.down + b.flat + b.unknown !== b.total ||
    issues.length + omitted !== missing + outside + unavailable ||
    issues.length !== Math.min(200, missing + outside + unavailable)
  )
    return null;
  const missingIds = new Set<string>(),
    outsideIds = new Set<string>(),
    noChangeIds = new Set<string>();
  for (const issue of issues) {
    if (
      !issue ||
      typeof issue.name !== "string" ||
      !issue.name.trim() ||
      typeof issue.instrument_id !== "string" ||
      !/^\d{6}\.(SH|SZ|BJ)$/.test(issue.instrument_id) ||
      typeof issue.reason !== "string" ||
      !Object.hasOwn(issueNames, issue.reason)
    )
      return null;
    const id = issue.instrument_id;
    const set =
      issue.reason === "no_quote"
        ? missingIds
        : issue.reason === "outside"
          ? outsideIds
          : noChangeIds;
    if (
      set.has(id) ||
      missingIds.has(id) ||
      (set === missingIds && (outsideIds.has(id) || noChangeIds.has(id)))
    )
      return null;
    set.add(id);
  }
  if (
    missingIds.size > missing ||
    outsideIds.size > outside ||
    noChangeIds.size > unavailable
  )
    return null;
  return v as Check;
}
export type QuoteCheck = NonNullable<ReturnType<typeof verifiedQuoteCheck>>;

export function receiptStats(slots: Row[]) {
  const kept = slots.filter((s) => s.snapshot_id);
  const partial = kept.filter((s) => s.quality === "partial").length;
  const uncertain = kept.filter(
    (s) => s.quality !== "partial" && s.quality !== "complete",
  ).length;
  const missing = slots.length - kept.length;
  const anchors = ["auction", "noon", "close"].every((key) =>
    slots.some((s) => s.slot === key),
  );
  const whole = anchors && missing === 0;
  const notes = [
    !anchors ? "时段清单待核对" : "",
    missing ? missing + " 档无可核记录" : "",
    partial ? partial + " 档有缺项" : "",
    uncertain ? uncertain + " 档需核对" : "",
  ].filter(Boolean);
  return {
    total: slots.length,
    kept: kept.length,
    whole,
    partial,
    uncertain,
    missing,
    detail: !slots.length ? "暂无回执" : notes.join(" · ") || "各档留存完整",
  };
}

const quoteScope = {
  requested: "竞价请求",
  observed: "当档观察",
  total: "收盘留存",
};
export function receiptQuotes(row: Row) {
  const q = row.quotes;
  const scope =
    row.slot === "auction"
      ? "requested"
      : row.slot === "close"
        ? "total"
        : "observed";
  if (
    !row.snapshot_id ||
    !q ||
    q.scope !== scope ||
    ratio(q.valid, q.total) == null
  )
    return null;
  return {
    valid: q.valid as number,
    total: q.total as number,
    scope: quoteScope[scope],
  };
}

export function slotNotes(row: Row) {
  const q = receiptQuotes(row);
  const notes: string[] = Array.isArray(row.notes)
    ? row.notes.filter((s: unknown) => typeof s === "string" && s.trim())
    : [];
  if (row.reason) notes.push(row.reason);
  if (q && q.valid !== q.total)
    notes.push(q.scope + "中 " + integer(q.total - q.valid) + " 只无可比涨跌");
  if (row.slot !== "auction" && row.mainline?.reason)
    notes.push(row.mainline.reason);
  if (
    row.slot !== "auction" &&
    ratio(row.mainline?.topics_comparable, row.mainline?.topics_scanned) !=
      null &&
    row.mainline.topics_comparable !== row.mainline.topics_scanned
  ) {
    notes.push(
      "主线扫描中 " +
        integer(row.mainline.topics_scanned - row.mainline.topics_comparable) +
        " 个题材不可比",
    );
  }
  if (!notes.length && row.quality === "partial")
    notes.push("该档留存标有缺项，来源未单列原因");
  return [...new Set(notes)];
}

/** Progress and coverage have different denominators. Never let near-complete
 * progress round up to 100 or use a count of stored bars as an indicator count. */
export function taskProgress(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 100
  )
    return "—";
  if (value === 100 || value === 0) return value + "%";
  if (value > 99.99) return "<100%";
  if (value < 0.01) return "<0.01%";
  return Number(value.toFixed(2)) + "%";
}

export function datasetRange(row: Row, unknownListing?: number | null) {
  const v = datasetCoverageView(row);
  const base = row.coverage_progress;
  const quantity =
    row.module === "security_identity"
      ? (v.catalogCount ?? row.row_count)
      : row.row_count;
  const observed = v.observed,
    expected = v.expected;
  const complete =
    v.known &&
    observed === expected &&
    (!Object.hasOwn(base, "scope_complete") || base.scope_complete === true) &&
    (!base.coverage_status || base.coverage_status === "covered");
  const rate =
    v.known && (observed !== expected || complete) ? v.percent : null;
  const onDemand = v.displayState === "on_demand";
  const state = complete
    ? "complete"
    : rate !== null
      ? "gap"
      : onDemand
        ? "on_demand"
        : "unbounded";
  let note = v.reason || "未返回可核对的总量";
  if (rate !== null) note = pair(observed, expected) + " " + v.unit;
  else if (onDemand) note = "依各周期报价预热";
  else if (row.module === "corporate_actions") note = "来源未声明事件总量";
  else if (row.module === "analysis_bars" || row.module === "daily_raw") {
    note =
      count(unknownListing) && unknownListing > 0
        ? integer(unknownListing) + " 只上市日期待核实"
        : "应有交易日数待核实";
  }
  const label =
    rate !== null
      ? complete
        ? "100%"
        : rate > 99.99
          ? "<100%"
          : v.percentText
      : onDemand
        ? "按需计算"
        : count(quantity) && quantity > 0
          ? "已留存"
          : "暂无可核比例";
  return {
    quantity: count(quantity) ? quantity : null,
    unit:
      row.module === "security_identity" ? "只" : onDemand ? "条输入" : "条",
    state,
    label,
    rate,
    note,
    scope: v.label,
  };
}
