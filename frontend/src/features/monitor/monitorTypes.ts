export type MonitorTypeDomain = "event" | "core" | "board" | "stock" | "topic";

export type MonitorType = {
  key: string;
  label: string;
  tone: "danger" | "good" | "warn" | "info" | "neutral";
};

export type MonitorTypeOption = MonitorType & { count: number };

// These labels describe saved observations. They do not evaluate signals or
// turn a sampling state into a confirmed trade recommendation.
const types: Record<MonitorTypeDomain, readonly MonitorType[]> = {
  event: [
    { key: "risk_breakdown", label: "风险线失守", tone: "danger" },
    { key: "support_breakdown", label: "支撑失守", tone: "danger" },
    { key: "touch_support", label: "触及支撑", tone: "warn" },
    { key: "support_reclaim", label: "站回支撑上方", tone: "good" },
    { key: "pressure_breakout", label: "越过压力", tone: "good" },
    { key: "pressure_fallback", label: "回落压力区", tone: "warn" },
    { key: "unknown", label: "类型待核验", tone: "neutral" },
  ],
  core: [
    { key: "ready_for_review", label: "满足条件，待复核", tone: "good" },
    { key: "waiting_topic", label: "等题材确认", tone: "info" },
    { key: "waiting_price", label: "等个股到位", tone: "info" },
    { key: "waiting_market", label: "等待市场复核", tone: "info" },
    { key: "over_maximum", label: "超过计划价", tone: "warn" },
    { key: "invalidated", label: "计划失效", tone: "danger" },
    { key: "unknown", label: "待核验", tone: "neutral" },
  ],
  board: [
    // Board observations retain the existing A-share price-direction colors.
    { key: "sealed", label: "涨停封板", tone: "danger" },
    { key: "broken", label: "炸板", tone: "warn" },
    { key: "resealed", label: "较上一档回封", tone: "danger" },
    { key: "limit_down", label: "跌停", tone: "good" },
    { key: "unknown", label: "板况待核验", tone: "neutral" },
  ],
  stock: [
    { key: "ready", label: "报价已核验", tone: "good" },
    { key: "pending", label: "等待采样", tone: "info" },
    { key: "unknown", label: "待核验", tone: "neutral" },
  ],
  topic: [
    { key: "strong", label: "题材偏强", tone: "good" },
    { key: "weak", label: "题材偏弱", tone: "danger" },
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
