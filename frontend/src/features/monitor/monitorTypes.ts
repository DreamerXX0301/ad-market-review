export type MonitorTypeDomain = "event" | "core" | "board" | "stock" | "topic";

export type MonitorType = {
  key: string;
  label: string;
  tone: "up" | "down" | "good" | "warn" | "info" | "neutral";
};

export type MonitorTypeOption = MonitorType & { count: number };

export const MONITOR_EVENTS_OPEN = "workbench-open-monitor-events";
export const MONITOR_BELL_READ = "workbench-monitor-bell-read";
export const MONITOR_STRENGTH_TYPES = [
  "support_reclaim",
  "pressure_breakout",
  "breakout_pullback",
];
export const MONITOR_SIGNAL_FILTERS: readonly MonitorType[] = [
  { key: "active_strength", label: "有效机会", tone: "up" },
  { key: "breakout_only", label: "突破 / 守前高", tone: "up" },
  { key: "support_only", label: "支撑企稳", tone: "up" },
  { key: "faded_or_weak", label: "冲高回落 / 走弱", tone: "down" },
];
export const MONITOR_SETUPS: readonly MonitorType[] = [
  { key: "approaching_breakout", label: "临近突破", tone: "info" },
  { key: "breakout_pullback", label: "突破回踩", tone: "up" },
  { key: "range_oscillation", label: "区间震荡", tone: "neutral" },
];
export const MONITOR_SETUP_MODES = MONITOR_SETUPS.map(({ key }) => key);

export function monitorVolumePace(value: unknown) {
  switch (value) {
    case "pace_matched":
      return "量能达近5日均量节奏";
    case "pace_below":
      return "缩量待察";
    case "unknown":
      return "近5日均量待核验";
    default:
      return null;
  }
}

export function matchesMonitorEventType(
  value: unknown,
  filter: string,
  status?: unknown,
) {
  const opportunity =
    typeof value === "string" && MONITOR_STRENGTH_TYPES.includes(value);
  const active = opportunity && (status === "active" || status == null);
  if (filter === "active_strength") return active;
  if (filter === "breakout_only") return active && value !== "support_reclaim";
  if (filter === "support_only") return active && value === "support_reclaim";
  if (filter === "faded_or_weak")
    return status === "faded" || status === "weak" || !opportunity;
  return (
    filter === "all" ||
    (filter === "strength"
      ? opportunity
      : monitorTypeKey("event", value) === filter)
  );
}

export function monitorEventFilter(value: unknown): string {
  return typeof value === "string" &&
    (value === "all" ||
      MONITOR_SIGNAL_FILTERS.some(({ key }) => key === value) ||
      types.event.some((item) => item.key === value))
    ? value
    : "active_strength";
}

// Market-direction colors use A-share up/red and down/green consistently.
// These labels describe saved observations. They do not evaluate signals or
// turn a sampling state into a confirmed trade recommendation.
const types: Record<MonitorTypeDomain, readonly MonitorType[]> = {
  event: [
    { key: "risk_breakdown", label: "风险线失守", tone: "down" },
    { key: "support_breakdown", label: "支撑失守", tone: "down" },
    { key: "touch_support", label: "触及支撑", tone: "warn" },
    { key: "support_reclaim", label: "回踩企稳", tone: "up" },
    { key: "pressure_breakout", label: "突破压力", tone: "up" },
    { key: "breakout_pullback", label: "突破回踩企稳", tone: "up" },
    { key: "pressure_fallback", label: "回落压力区", tone: "warn" },
    { key: "unknown", label: "类型待核验", tone: "neutral" },
  ],
  core: [
    { key: "ready_for_review", label: "满足条件，待复核", tone: "up" },
    { key: "waiting_topic", label: "等题材确认", tone: "info" },
    { key: "waiting_price", label: "等个股到位", tone: "info" },
    { key: "waiting_market", label: "等待市场复核", tone: "info" },
    { key: "over_maximum", label: "超过计划价", tone: "warn" },
    { key: "invalidated", label: "计划失效", tone: "down" },
    { key: "unknown", label: "待核验", tone: "neutral" },
  ],
  board: [
    // Board observations retain the existing A-share price-direction colors.
    { key: "sealed", label: "涨停封板", tone: "up" },
    { key: "broken", label: "炸板", tone: "warn" },
    { key: "resealed", label: "较上一档回封", tone: "up" },
    { key: "limit_down", label: "跌停", tone: "down" },
    { key: "unknown", label: "板况待核验", tone: "neutral" },
  ],
  stock: [
    { key: "ready", label: "可监控", tone: "good" },
    { key: "no_level", label: "无近期水平区", tone: "info" },
    { key: "pending", label: "等待采样", tone: "info" },
    { key: "unknown", label: "缺报待核验", tone: "neutral" },
  ],
  topic: [
    { key: "strong", label: "题材偏强", tone: "up" },
    { key: "weak", label: "题材偏弱", tone: "down" },
    { key: "neutral", label: "题材中性", tone: "info" },
    { key: "unknown", label: "题材待核验", tone: "neutral" },
  ],
};

export function monitorTypeKey(
  domain: MonitorTypeDomain,
  value: unknown,
): string {
  return typeof value === "string" &&
    types[domain].some((item) => item.key === value)
    ? value
    : "unknown";
}

export function monitorType(
  domain: MonitorTypeDomain,
  value: unknown,
  fallbackLabel?: string,
): MonitorType {
  const key = monitorTypeKey(domain, value);
  const item = types[domain].find((item) => item.key === key)!;
  return {
    ...item,
    label: fallbackLabel?.trim() || item.label,
  };
}

export function monitorTypeOptions(
  domain: MonitorTypeDomain,
  values: unknown[],
): MonitorTypeOption[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = monitorTypeKey(domain, value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return types[domain].map((item) => ({
    ...item,
    count: counts.get(item.key) ?? 0,
  }));
}
