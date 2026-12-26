import type { Row } from "../../lib/api";
import type { StockForm } from "./Strategies";
import type { SectorForm } from "../sector/SectorStrategies";
import { ruleGroup, describeRule } from "../desk/ruleData";
import { sectorKindLabel } from "../sector/sectorPresentation";
import { boards } from "./Universe";
import { levelPrunePayload } from "../tracking/LevelPruneFields";

export type StrategyForm = StockForm | SectorForm;
export type StrategyTarget = "stock" | "sector";
export type DraftChange = {
  source: string;
  slot: string;
  field: string;
  before: any;
  after: any;
  group: number;
};
export type Proposal = {
  origin: "local" | "model";
  status: "ready" | "needs_clarification" | "unsupported";
  target?: StrategyTarget;
  candidate?: Row;
  duration_specified?: boolean;
  changes?: DraftChange[];
  question?: string;
  recognized?: { slot: string; source: string }[];
  options?: string[];
  replace?: string;
  issues?: string[];
};

export function newWriterDraft(example?: string): Row {
  // Neither the stock editor's examples nor a default sector leaf belong here.
  return {
    writer_start: true,
    ...(example ? { writer_example: example } : {}),
    price_basis: "forward",
    definition: { all: [] },
  };
}

export const examples = {
  stock: [
    [
      "主板跨周期",
      "主板非 ST 个股，最近一个完整周收盘高于 20 周均线，同时日线 MACD 或 KDJ 金叉。",
    ],
    ["放量与均线", "排除ST，日线收盘高于MA30，成交量至少是前一周期的1.5倍。"],
    [
      "涨停与提醒",
      "昨日涨停，今日涨幅超过2%，跟踪30个交易日，收盘高于入池日最高价时提醒。",
    ],
  ],
  sector: [
    [
      "行业放量突破",
      "只看行业，收盘突破前60个交易日最高点，成交量明显放大。跟踪60个交易日，收盘高于入池日最高点提醒，低于入池日最低点结束。",
    ],
    ["概念与趋势", "只看概念，完整周收盘高于MA20，日线MACD金叉。"],
    ["量能与涨幅", "日线涨幅超过2%，成交量至少是前一周期的1.5倍。"],
  ],
};

export function policyProjection(
  policy: Row,
  duration: number,
  stock: boolean,
) {
  const logic = stock ? "OR" : "ANY";
  return {
    duration_sessions: duration,
    allow_entry_day_alerts: !!policy.allow_entry_day_alerts,
    allow_entry_day_exits: !!policy.allow_entry_day_exits,
    alert_logic: policy.alert_logic ?? logic,
    exit_logic: policy.exit_logic ?? logic,
    alerts: policy.alerts ?? [],
    exits: policy.exits ?? [],
  };
}

export function stockPolicyBody(
  strategy: Row | undefined,
  policy: Row,
  duration: number,
  levelPrune: Row,
  applyActive: boolean,
) {
  const base = strategy?.page_policy_base || strategy?.policy || {};
  const payload = {
    ...policyProjection(policy, duration, true),
    level_prune: levelPrunePayload(levelPrune),
  };
  const original = {
    ...policyProjection(base, base.duration_sessions ?? 30, true),
    level_prune: levelPrunePayload(base.level_prune || {}),
  };
  if (!strategy?.strategy_id) return { policy: payload };
  // The stock API appends a policy version whenever 'policy' is present.
  if (!applyActive && stable(original) === stable(payload)) return {};
  return { policy: payload, apply_to_active_tracking: applyActive };
}

export function stable(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

export function draftBase(m: StrategyForm): Row {
  const stock = "universe" in m;
  return {
    period: m.period,
    definition: ruleGroup(stock ? m.definitionTree : m.definition),
    policy: policyProjection(m.policy, Number(m.duration), stock),
    ...(stock
      ? { universe: m.universe, price_basis: m.priceBasis }
      : { sector_kind: m.kind }),
  };
}

// Additional settings participate in stale-response checks, never in the model input.
export function capture(m: StrategyForm) {
  return {
    base: draftBase(m),
    name: m.name,
    applyActive: "universe" in m ? m.applyActive : false,
    original: "universe" in m ? m.definitionTree : m.definition,
    privateSettings:
      "universe" in m
        ? [
            m.hotUniverse,
            m.tradeRules,
            m.levelPrune,
            m.advanced,
            m.advanced ? m.json : "",
          ]
        : [],
    editToken: m.strategy?.edit_token,
  };
}

export type EditorState = ReturnType<typeof capture>;
export function applyState(m: StrategyForm, state: EditorState) {
  const { base } = state;
  if ("universe" in m) {
    m.setUniverse(base.universe);
    m.setDefinitionTree(state.original);
    m.setApplyActive(state.applyActive);
  } else {
    m.setKind(base.sector_kind);
    m.setDefinition(state.original);
  }
  m.setName(state.name);
  m.setDuration(base.policy.duration_sessions);
  m.setPolicy({ ...m.policy, ...base.policy });
  m.setError("");
}

export function afterProposal(
  state: EditorState,
  proposal: Proposal,
): EditorState {
  const base = proposal.candidate!;
  return {
    ...state,
    base,
    original: base.definition,
    applyActive: false,
    name: state.name.trim() ? state.name : suggestedName(base),
  };
}

export function ruleOptions(tree: Row, parent = "rule"): [string, Row][] {
  const children = tree.all || tree.any;
  return Array.isArray(children)
    ? children.flatMap((node: Row, i: number) =>
        ruleOptions(node, parent + "." + (i + 1)),
      )
    : [[parent, tree]];
}

export function scopeText(editor: Row) {
  if (editor.sector_kind) return sectorKindLabel(editor.sector_kind) + "指数";
  const u = editor.universe;
  const board =
    u.mode === "all"
      ? "全部上市板块"
      : (u.mode === "in" ? "仅" : "剔除") +
        u.boards.map((k: keyof typeof boards) => boards[k]).join("、");
  return (
    board +
    (u.st === "exclude" ? " · 剔除 ST" : u.st === "only" ? " · 仅 ST" : "")
  );
}

export function suggestedName(base: Row) {
  const rules = ruleOptions(base.definition).map(([, rule]) => rule);
  const first = rules[0];
  const cross = rules.some(
    (r) => ["kd_cross", "macd_cross"].includes(r.field) && r.value === true,
  );
  const cycle = ({ D: "日线", W: "周线", M: "月线" } as Record<string, string>)[
    first?.period || base.period
  ];
  const moving = first?.field === "close" && /^ma\d+$/.test(first.right_field);
  const prefix = base.sector_kind
    ? sectorKindLabel(base.sector_kind)
    : base.universe?.mode === "in" && base.universe.boards.length === 1
      ? boards[base.universe.boards[0] as keyof typeof boards]
      : "个股";
  const title: Record<string, string> = {
    close_breakout_high:
      String(first?.value) +
      "日新高" +
      (rules.some(
        (r) =>
          r.field === "volume_ratio" &&
          [">", ">="].includes(r.op) &&
          r.value > 1,
      )
        ? "放量"
        : ""),
    volume_ratio: "成交量筛选",
    macd_cross: "MACD 信号",
    kd_cross: "KDJ 信号",
    change_pct: "涨幅筛选",
    prev_limit_up: "昨日涨停",
    limit_up: "收盘涨停",
    close: moving
      ? cycle + " " + first.right_field.toUpperCase() + (cross ? " 与金叉" : "")
      : "收盘趋势",
  };
  return prefix + " · " + (title[first?.field] || "条件筛选");
}

export function describeDraftRule(rule: Row, fields: Row[], base: Row): string {
  const sector = !!base.sector_kind;
  const period = (
    { D: "日线", W: "完整周", M: "完整月" } as Record<string, string>
  )[rule.period || base.period];
  const op =
    ({ ">=": "≥", "<=": "≤", "==": "=", "!=": "≠" } as Record<string, string>)[
      rule.op
    ] || rule.op;
  if (rule.all || rule.any)
    return (
      "（" +
      (rule.all || rule.any)
        .map((r: Row) => describeDraftRule(r, fields, base))
        .join(rule.any ? " 或 " : " 且 ") +
      "）"
    );
  if (rule.field === "close_breakout_high")
    return (
      "日线收盘 > 此前 " +
      rule.value +
      " 个交易日最高" +
      (sector ? "点" : "价") +
      "（不含当天）"
    );
  if (rule.field === "volume_ratio" && !rule.right_field)
    return period + "成交量 " + op + " 前一可比周期的 " + rule.value + " 倍";
  if (rule.field === "close" && /^ma\d+$/.test(rule.right_field))
    return period + "收盘 " + op + " " + rule.right_field.toUpperCase();
  if (
    rule.field === "close_above_entry_high" &&
    rule.op === "==" &&
    rule.value === true
  )
    return "日线收盘 > 入池日最高" + (sector ? "点" : "价");
  if (
    rule.field === "close_below_entry_low" &&
    rule.op === "==" &&
    rule.value === true
  )
    return "日线收盘 < 入池日最低" + (sector ? "点" : "价");
  const signal: Record<string, string> = {
    macd_cross: "MACD 金叉",
    macd_dead_cross: "MACD 死叉",
    kd_cross: "KDJ 金叉",
    kd_dead_cross: "KDJ 死叉",
    prev_limit_up: "昨日涨停",
    limit_up: "收盘涨停",
    limit_up_1y: "截至昨日近一年曾涨停",
    bullish_ma_alignment: "均线多头排列",
    close_below_entry: "收盘低于入池日收盘" + (sector ? "点位" : "价"),
  };
  if (
    signal[rule.field] &&
    rule.op === "==" &&
    typeof rule.value === "boolean"
  ) {
    const daily = [
      "prev_limit_up",
      "limit_up",
      "limit_up_1y",
      "close_below_entry",
    ].includes(rule.field);
    return (
      (daily ? "" : period + " ") +
      signal[rule.field] +
      (rule.value ? "" : "不成立")
    );
  }
  if (rule.field === "change_pct" && !rule.right_field)
    return period + "涨跌幅 " + op + " " + rule.value + "%";
  if (rule.field === "amount" && !rule.right_field)
    return period + "成交额 " + op + " " + amountText(rule.value);
  if (rule.field === "trading_age" && !rule.right_field)
    return "跟踪天数 " + op + " " + rule.value + " 个交易日";
  if (rule.field === "tracking_change_pct" && !rule.right_field)
    return "跟踪涨幅 " + op + " " + rule.value + "%";
  return describeRule(rule, fields, base.period, sector);
}

export function describeChange(
  c: DraftChange,
  value: any,
  fields: Row[],
  base: Row,
) {
  if (value == null) return "";
  if (c.slot === "duration") return value + " 个交易日";
  if (c.slot === "scope") {
    if (c.field === "sector_kind") return sectorKindLabel(value);
    if (c.field === "is_st")
      return value.st === "exclude"
        ? "剔除 ST"
        : value.st === "only"
          ? "仅 ST"
          : "不限 ST";
    return scopeText({ universe: { ...value, st: "all" } });
  }
  return describeDraftRule(value, fields, base);
}

function amountText(value: number) {
  if (value >= 1e8 && Number.isInteger(value / 1e4))
    return value / 1e8 + " 亿元";
  if (value >= 1e4 && Number.isInteger(value)) return value / 1e4 + " 万元";
  return String(value) + " 元";
}

/** Only abbreviate the change when the rest of the rule really is identical. */
export function changeView(c: DraftChange, fields: Row[], base: Row) {
  const { before, after } = c;
  const labels: Record<string, string> = {
    select: "入选",
    scope: "范围",
    duration: "跟踪期限",
    alert: "提醒",
    exit: "提前结束",
  };
  const label = labels[c.slot] || "条件 " + c.slot.slice(5);
  if (before && after && c.slot.startsWith("rule.")) {
    const sameExcept = (key: string) =>
      stable({ ...before, [key]: null }) === stable({ ...after, [key]: null });
    if (sameExcept("value")) {
      const spec: Record<string, [string, string]> = {
        close_breakout_high: ["新高窗口", " 个交易日"],
        volume_ratio: ["量能门槛", " 倍"],
        change_pct: ["涨幅门槛", "%"],
        turnover_ratio_pct: ["换手门槛", "%"],
        amount: ["成交额", " 元"],
      };
      if (spec[c.field]) {
        const [title, unit] = spec[c.field];
        return {
          label: title,
          before: String(before.value) + unit,
          after: String(after.value) + unit,
        };
      }
    }
    if (
      sameExcept("right_field") &&
      /^ma\d+$/.test(before.right_field) &&
      /^ma\d+$/.test(after.right_field)
    )
      return {
        label: "对照均线",
        before: before.right_field.toUpperCase(),
        after: after.right_field.toUpperCase(),
      };
  }
  return {
    label,
    before: describeChange(c, before, fields, base),
    after: describeChange(c, after, fields, base),
  };
}

export function canEditRule(rule: Row, fields: Row[]) {
  const spec = fields.find((item) => item.field === rule.field);
  return (
    spec?.draft_editable === true &&
    (!rule.right_field || spec.draft_right_fields?.includes(rule.right_field))
  );
}
