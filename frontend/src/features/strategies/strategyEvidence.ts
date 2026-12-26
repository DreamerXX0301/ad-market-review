/** Describe only facts recorded with this decision. No live quote or editor fallback. */
import type { Row } from "../../lib/api";
import { isReviewDate } from "../desk/trackingReview";
import { fieldLabel } from "./Conditions";
import { boards } from "./Universe";
import {
  conditionReasonText,
  HIDDEN_CONDITION_TEXT,
  isHiddenConditionRule,
} from "./historicalRules";

const operators: Record<string, string> = {
  "==": "=",
  "!=": "≠",
  ">=": "≥",
  "<=": "≤",
  "<": "<",
  ">": ">",
  in: "属于",
  not_in: "不属于",
  contains: "包含",
  not_contains: "不包含",
};
const validNumber = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x);
const price = (field: string) => /^(?:open|close|high|low|ma\d+)$/.test(field);
const valueText = (v: any, field: string, sector: boolean): string => {
  if (v == null || v === "unknown") return "未留存";
  if (Array.isArray(v))
    return v.map((item) => valueText(item, field, sector)).join("、") || "空";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (field === "board") return boards[v as keyof typeof boards] || "未知";
  if (!validNumber(v)) return typeof v === "string" ? v : "见详细依据";
  const unit =
    field === "volume_ratio"
      ? " 倍"
      : field.endsWith("_pct")
        ? "%"
        : field === "trading_age"
          ? " 个交易日"
          : field === "amount"
            ? " 元"
            : price(field)
              ? sector
                ? " 点"
                : " 元"
              : "";
  return v.toLocaleString("zh-CN", { maximumSignificantDigits: 17 }) + unit;
};

export const decisionLabel = (value: unknown) =>
  value === true ? "满足" : value === false ? "未满足" : "待核验";

export function checkLabel(node: Row, fields: Row[], sector: boolean) {
  if (isHiddenConditionRule(node)) return HIDDEN_CONDITION_TEXT;
  const key = String(node.field || "");
  const label = (name: string) => {
    const provided = fields.find((x) => x.field === name)?.label;
    if (name === "volume_ratio") return "较前一可比周期成交量倍数";
    if (name === "change_pct") return "涨跌幅";
    if (/^ma\d+$/.test(name)) return name.toUpperCase();
    return sector && provided ? provided : fieldLabel(name, provided);
  };
  if (node.type === "history_event" || node.history_event)
    return "历史事件匹配";
  if (node.type === "hot_universe") return "近期热点范围";
  if (key === "close_breakout_high")
    return (
      "收盘严格高于此前 " +
      (node.lookback_sessions ?? node.value ?? "N") +
      " 个交易日最高" +
      (sector ? "点" : "价")
    );
  if (!key) return "已留存条件";
  const op = operators[node.op];
  if (!op || node.right_event_field || node.type === "event_price")
    return label(key);
  const right = node.right_field
    ? label(node.right_field)
    : valueText(node.value, key, sector);
  return label(key) + " " + op + " " + right;
}

export function checkDetails(node: Row, sector: boolean, eventClose?: number) {
  if (isHiddenConditionRule(node)) return [];
  const key = String(node.field || "");
  const result: string[] = [];
  const reason = conditionReasonText(node.reason);
  if (key === "close_breakout_high") {
    if (validNumber(node.current_close))
      result.push("收盘 " + valueText(node.current_close, "close", sector));
    if (validNumber(node.covered_sessions))
      result.push("此前连续覆盖 " + node.covered_sessions + " 日");
    if (node.result === false && validNumber(node.blocking_distance))
      result.push(
        "前 " + node.blocking_distance + " 个交易日已有不低于本次收盘的高点",
      );
  } else if (key && node.actual != null && typeof node.actual !== "object") {
    result.push("实际 " + valueText(node.actual, key, sector));
    if (node.right_field && validNumber(node.right_actual))
      result.push(
        "对照值 " + valueText(node.right_actual, node.right_field, sector),
      );
  }
  if (["close_above_entry_high", "close_below_entry_low"].includes(key)) {
    const proof = node.evidence || {};
    const kind = key.endsWith("_high") ? "high" : "low";
    if (
      sector &&
      validNumber(eventClose) &&
      validNumber(proof["entry_" + kind])
    ) {
      result.push(
        "当日收盘 " + valueText(eventClose, "close", true),
        "入池日" +
          (kind === "high" ? "最高点 " : "最低点 ") +
          valueText(proof["entry_" + kind], "close", true),
      );
    } else if (!sector) {
      const forward =
        proof.adjusted_reference_price_basis === "forward_event_affine";
      const reference = forward
        ? proof.adjusted_reference_e8
        : proof["entry_" + kind]?.["raw_" + kind + "_e8"];
      const close = forward
        ? proof.provider_observed_close_e8
        : proof.normalized_observed_close_e8;
      if (Number.isSafeInteger(reference) && Number.isSafeInteger(close)) {
        result.push(
          "可比收盘 " + valueText(close / 1e8, "close", false),
          (forward ? "前复权参照 " : "入池日参照 ") +
            valueText(reference / 1e8, "close", false),
        );
      }
    }
  }
  if (reason) result.push(reason);
  else if (!result.length && node.result == null)
    result.push("缺少逐项证据，无法核验。");
  return result;
}

export function checkDate(node: Row) {
  const period =
    node.observation_period || node.period || node.indicator_period;
  const label = (
    { D: "日线", W: "完整周", M: "完整月" } as Record<string, string>
  )[period];
  const date =
    node.observation_date || node.observed_date || node.evidence?.observed_date;
  return [label, isReviewDate(date) ? date : undefined]
    .filter(Boolean)
    .join(" · ");
}

export function emptyDecisionReason(
  decision: string,
  counts: Record<string, number | null>,
  query: string,
  total: number,
) {
  if (query.trim() && total > 0)
    return "检索后没有匹配项。清空搜索可查看当前分类的 " + total + " 条记录。";
  if (decision !== "matched")
    return "本次运行没有这类记录。可切换到其他分类查看。";
  if (counts.matched !== 0)
    return "当前没有可读取的满足记录，请核对运行与分类。";
  if (counts.unknown == null || counts.unmatched == null)
    return "本次未记录满足项，其他分类数量未留存。";
  if (counts.unknown > 0)
    return (
      "没有确认满足的对象。另有 " +
      counts.unknown +
      " 项待核验，请在“待核验”查看缺失依据。"
    );
  if (counts.unmatched > 0)
    return (
      "本次 " +
      counts.unmatched +
      " 项均未满足。切到“未满足”可查看各条件的判断。"
    );
  return "本次运行没有可核对的候选记录，请核对筛选范围和数据覆盖。";
}

function skippedOnEntry(event: Row) {
  if (event.trading_age !== 0) return [];
  const evidence = event.evidence || {};
  return ["alerts", "exits"].filter((k) => {
    const rule = evidence[k];
    const reason = k === "alerts" ? "D0提醒未启用" : "D0结束未启用";
    return (
      rule?.result !== true &&
      !rule?.checks?.length &&
      (rule?.reason === reason || rule?.reason === "事件日" + reason)
    );
  });
}

export function reviewEventStatus(event: Row) {
  if (event.event_type !== "review") return "";
  if (event.outcome === "unknown") return "待核验";
  if (!["not_satisfied", "unsatisfied"].includes(event.outcome)) return "";
  if (event.data_state === "unknown") return "依据不足";
  return skippedOnEntry(event).length === 2 ? "入池日跳过判断" : "未触发";
}

export function reviewText(event: Row) {
  const evidence = event.evidence || {};
  const skipped = skippedOnEntry(event);
  const incomplete =
    event.outcome === "unknown" || event.data_state === "unknown";
  const parts: string[] = [];
  if (skipped.length) {
    const target =
      skipped.length === 2
        ? "提醒和提前结束"
        : skipped[0] === "alerts"
          ? "提醒"
          : "提前结束";
    parts.push("入池日按设置跳过" + target + "判断。");
  }
  if (incomplete) parts.push("本次核对依据不足，请检查该日行情和逐条规则。");
  if (skipped.length < 2) {
    if (evidence.alerts?.result === true) parts.push("提醒条件已满足。");
    if (evidence.exits?.result === true) parts.push("提前结束条件已满足。");
    if (!incomplete && ["unsatisfied", "not_satisfied"].includes(event.outcome))
      parts.push("本次核对未触发提醒或提前结束。");
    else if (!incomplete && !parts.length)
      parts.push(
        event.outcome === "satisfied"
          ? "本次核对有条件满足，未留存具体分支。"
          : "未留存可核对的条件结论。",
      );
  }
  return parts.join("");
}

export function lastReview(round: Row) {
  // One day can contain more than one revision. Prefer the exact receipt
  // selected by the backend and preserve the server's chronological order.
  if (
    !isReviewDate(round.last_review_date) ||
    !isReviewDate(round.valuation_date) ||
    round.last_review_date > round.valuation_date ||
    (round.entry_business_date != null &&
      (!isReviewDate(round.entry_business_date) ||
        round.last_review_date < round.entry_business_date))
  )
    return undefined;
  return (round.events as Row[] | undefined)
    ?.slice()
    .reverse()
    .find(
      (e) =>
        e.event_type === "review" &&
        e.business_date === round.last_review_date &&
        e.outcome === round.last_review_outcome &&
        (!round.last_review_event_id ||
          round.last_review_event_id === e.event_id),
    );
}
