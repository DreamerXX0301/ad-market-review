import type { Row } from "../../lib/api";
import { fieldLabel } from "../strategies/Conditions";
import {
  conditionPeriodView,
  periodLabel,
} from "../strategies/conditionPeriod";
import {
  BOLL_DEFAULTS,
  historyRuleSummary,
  isHiddenConditionField,
  hasHiddenConditionRule,
  normalizeRuleTree,
} from "../strategies/historicalRules";
import { sectorRuleText } from "../sector/sectorPresentation";

export const periods = [
  ["D", "日 K"],
  ["W", "完整周 K"],
  ["M", "完整月 K"],
] as const;
export const logicChoices = [
  ["all", "全部满足"],
  ["any", "任意满足"],
] as const;
export function ruleGroup(value: Row) {
  if (Array.isArray(value?.all) || Array.isArray(value?.any)) return value;
  return { all: value && Object.keys(value).length ? [value] : [] };
}
export function safeStructure(
  text: string,
  sector = false,
): { value?: Row; error: string } {
  try {
    const parsed = JSON.parse(text);
    let count = 0;
    function visit(node: Row, level = 0) {
      if (
        !node ||
        typeof node !== "object" ||
        Array.isArray(node) ||
        level > 8 ||
        ++count > 100
      )
        throw new Error("请检查规则节点、层数和数量。");
      if (
        ["all", "any", "conditions", "field", "history_event"].filter((k) =>
          Object.hasOwn(node, k),
        ).length !== 1
      )
        throw new Error("请保留一类条件或一种组逻辑。");
      if (node.field !== undefined) {
        if (
          typeof node.field !== "string" ||
          !node.field ||
          typeof node.op !== "string"
        )
          throw new Error("字段或操作符不完整。");
        if (
          sector &&
          ["is_st", "limit_up", "prev_limit_up", "board", "topic_ids"].includes(
            node.field,
          )
        )
          throw new Error("板块策略不支持个股专属条件。");
        return;
      }
      if (Object.hasOwn(node, "history_event")) {
        if (sector) throw new Error("板块策略不支持个股历史事件。");
        if (!node.history_event?.window)
          throw new Error("请填写历史事件窗口。");
        visit(node.history_event.where, level + 1);
        visit(node.history_event.then, level + 1);
        return;
      }
      const group = node.all ?? node.any ?? node.conditions;
      if (!Array.isArray(group)) throw new Error("条件组必须使用数组。");
      group.forEach((child) => visit(child, level + 1));
    }
    visit(parsed);
    if (hasHiddenConditionRule(parsed))
      throw new Error("已隐藏的指标不能通过结构化规则添加。");
    return { error: "", value: normalizeRuleTree(parsed) };
  } catch (e) {
    return {
      error:
        e instanceof SyntaxError
          ? "JSON 格式有误，请检查引号、括号和逗号。"
          : e instanceof Error
            ? e.message
            : "条件结构无法读取。",
    };
  }
}
export function selectable(fields: Row[], sector: boolean) {
  return fields.filter(
    (f) =>
      !isHiddenConditionField(f.field) &&
      !f.alerts_only &&
      !f.tracking_only &&
      ![
        "trading_age",
        "tracking_change_pct",
        "close_below_entry",
        "close_below_entry_low",
        "close_above_entry_high",
      ].includes(f.field) &&
      (sector ||
        !f.hidden_in_builder ||
        ["is_st", "board", "volume_expand", "volume_shrink"].includes(f.field)),
  );
}
export function titleOf(f: Row, sector = false) {
  const named: Record<string, string> = {
    change_pct: "涨跌幅",
    volume_ratio: "成交量倍数",
    close_breakout_high: sector
      ? "收盘突破前 N 日最高点"
      : "收盘突破前 N 日最高价",
    is_st: "ST 标记",
    topic_ids: "题材或行业",
    board: "上市板块",
    higher_lows: "底部抬高",
    boll_signal: "BOLL 收口与方向",
    limit_up: "收盘涨停",
  };
  return (
    named[f.field] ||
    (sector ? f.label : fieldLabel(f.field, f.label)) ||
    f.field
  );
}
export function defaultRule(f: Row, previous?: Row, sector = false) {
  const allowed = f.periods || f.supported_periods || ["D", "W", "M"];
  const period = f.fixed_period || previous?.period;
  const typical: Record<string, unknown> = {
    change_pct: 2,
    volume_ratio: 1.5,
    is_st: false,
    board: ["main"],
    boll_signal: { ...BOLL_DEFAULTS },
  };
  const value =
    typical[f.field] ??
    f.default ??
    (f.type === "boolean" ? true : f.type === "topic" ? "" : 0);
  const operators = f.operators || [];
  return {
    field: f.field,
    op: operators.includes(">=") ? ">=" : operators[0] || "==",
    value,
    ...(period &&
    allowed.includes(period) &&
    (sector || !["board", "is_st", "topic_ids"].includes(f.field))
      ? { period }
      : {}),
  };
}
export function periodView(node: Row, f: Row, period: string, sector: boolean) {
  if (!sector) return conditionPeriodView(node, f, period);
  return {
    fixed: f.fixed_period,
    identity: false,
    effective: f.fixed_period || node.period || period,
    explicit: !!node.period,
  };
}
export function describeRule(
  node: Row,
  fields: Row[],
  period: string,
  sector: boolean,
): string {
  if (Array.isArray(node.all) || Array.isArray(node.any)) {
    return (
      "（" +
      (node.all || node.any)
        .map((r: Row) => describeRule(r, fields, period, sector))
        .join(node.any ? " 或 " : " 且 ") +
      "）"
    );
  }
  if (sector) return sectorRuleText(node, fields, period);
  if (node.history_event || hasHiddenConditionRule(node))
    return historyRuleSummary(node, fieldLabel);
  const f = fields.find((f) => f.field === node.field) || { field: node.field };
  const pv = periodView(node, f, period, false);
  const prefix = pv.identity ? "身份条件" : periodLabel(pv.effective);
  if (typeof node.value === "boolean" && ["==", "!="].includes(node.op)) {
    return (
      prefix +
      " · " +
      titleOf(f) +
      " " +
      (node.value === (node.op === "==") ? "成立" : "不成立")
    );
  }
  if (
    !f.constant_only &&
    f.type === "number" &&
    node.value != null &&
    typeof node.value !== "object"
  ) {
    return (
      prefix +
      " · " +
      titleOf(f) +
      " " +
      String(node.op).replace(">=", "≥").replace("<=", "≤") +
      " " +
      (node.value === "" ? "未填" : String(node.value)) +
      unitOf(f)
    );
  }
  if (!node.field) return "未识别的条件，请通过结构化规则核对。";
  return historyRuleSummary(
    { ...node, ...(!pv.identity ? { period: pv.effective } : {}) },
    fieldLabel,
  );
}
export function unitOf(field: Row) {
  const k = field.field || "";
  return k === "volume_ratio"
    ? " 倍"
    : k === "higher_lows"
      ? " 期"
      : k === "close_breakout_high"
        ? " 日"
        : k === "limit_up_count_1y"
          ? " 次"
          : k.endsWith("_pct") || field.selection_only
            ? "%"
            : "";
}
export function eligibleRights(
  fields: Row[],
  effective: string,
  sector: boolean,
) {
  return fields.filter(
    (f) =>
      f.type === "number" &&
      !f.constant_only &&
      !f.selection_only &&
      !isHiddenConditionField(f.field) &&
      !["tracking_change_pct", "trading_age", "limit_up_count_1y"].includes(
        f.field,
      ) &&
      (!periodView({ field: f.field }, f, effective, sector).fixed ||
        periodView({ field: f.field }, f, effective, sector).fixed ===
          effective) &&
      (f.periods || f.supported_periods || ["D", "W", "M"]).includes(effective),
  );
}
