import type { Row } from "../../lib/api";

export function isReviewDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(value);
}

export function reviewLabel(row: Row) {
  if (row.policy_review_pending) {
    switch (row.review_pending_reason) {
      case "date_behind":
        return "待核对";
      case "policy_changed":
        return "规则已改";
      case "no_record":
        return "尚未核对";
      default:
        return "待核对";
    }
  }
  if (row.comparison_state === "unknown") return "行情待核";
  if (row.last_review_outcome === "unknown") return "依据不足";
  if (
    !isReviewDate(row.last_review_date) ||
    row.last_review_date !== row.valuation_date
  )
    return "核对日待核";
  return hasReviewOutcome(row) ? "跟踪中" : "结果待核";
}

function hasReviewOutcome(row: Row) {
  return ["satisfied", "not_satisfied", "unsatisfied"].includes(
    row.last_review_outcome,
  );
}

export function needsReviewAttention(row: Row) {
  return (
    !!row.policy_review_pending ||
    row.comparison_state === "unknown" ||
    !hasReviewOutcome(row)
  );
}

export function reviewReason(row: Row): string {
  if (row.policy_review_pending) {
    if (row.review_pending_reason === "policy_changed")
      return "规则已变更，需要重新核对。";
    return row.last_review_date
      ? "上次核对 " + row.last_review_date + "，尚未核对到当前行情日。"
      : "尚无核对记录。";
  }
  if (row.comparison_state === "unknown") {
    return row.comparison_reason || "当日行情或价格比较依据不足。";
  }
  return "已执行核对，条件结果待核。展开每日核对可查看具体依据。";
}

// The asset list can be narrower than the set a review would update.
// Only report complete counts for a consistent, unfiltered round projection.
export function reviewSummary(
  rows: Row[],
  total: unknown,
  day: string,
  strategyId: string,
) {
  if (
    !isReviewDate(day) ||
    !Number.isSafeInteger(total) ||
    rows.length !== total
  )
    return null;
  const seen = new Set<string>();
  let pending = 0,
    missing = 0,
    unknown = 0,
    behind = 0,
    changed = 0;
  let first = "",
    last = "";
  for (const row of rows) {
    const date = row.last_review_date;
    if (
      typeof row.round_id !== "string" ||
      !row.round_id.trim() ||
      seen.has(row.round_id) ||
      row.status !== "tracking" ||
      (strategyId && row.strategy_id !== strategyId) ||
      row.valuation_date !== day ||
      typeof row.policy_review_pending !== "boolean" ||
      (date != null &&
        (!isReviewDate(date) || date > day || date < row.entry_business_date))
    )
      return null;
    seen.add(row.round_id);
    if (date) {
      if (!first || date < first) first = date;
      if (!last || date > last) last = date;
    } else missing++;
    if (row.policy_review_pending) {
      pending++;
      if (date && date < day) behind++;
      if (row.review_pending_reason === "policy_changed") changed++;
    } else {
      if (date !== day) return null;
      if (needsReviewAttention(row)) unknown++;
    }
  }
  return {
    total: rows.length,
    pending,
    missing,
    unknown,
    behind,
    changed,
    first,
    last,
  };
}

export function validReceipt(value: Row | undefined | null, day: string) {
  return (
    isReviewDate(day) &&
    value?.business_date === day &&
    ["reviewed", "alerts", "ended", "expired", "unknown", "skipped"].every(
      (field) => Number.isSafeInteger(value[field]) && value[field] >= 0,
    )
  );
}
