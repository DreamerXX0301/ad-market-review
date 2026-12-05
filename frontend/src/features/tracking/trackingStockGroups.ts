import type { Row } from "../../lib/api";

export const trackingSubstates = [
  ["normal", "正常"],
  ["level_watch", "破位观察"],
  ["resistance_watch", "压力震荡"],
] as const;
export type TrackingSubstate = (typeof trackingSubstates)[number][0];

export function trackingSilentEmptyState(substate: TrackingSubstate) {
  if (substate === "normal") return undefined;
  return {
    title: `暂无${substate === "level_watch" ? "破位观察" : "压力震荡"}轮次`,
    description: "符合条件的跟踪轮次会在盘后增量或手动核对后显示。",
  };
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
const day = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
};
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function trackingSubstateStats(rows: Row[]) {
  const counts = { normal: 0, level_watch: 0, resistance_watch: 0 };
  const stocks = {
    normal: new Set<string>(),
    level_watch: new Set<string>(),
    resistance_watch: new Set<string>(),
  };
  const byStock = new Map<string, Partial<Record<TrackingSubstate, number>>>();
  for (const row of rows) {
    const state = (row.tracking_substate || "normal") as TrackingSubstate;
    if (!Object.hasOwn(counts, state)) continue;
    counts[state]++;
    const id = text(row.instrument_id);
    if (!id) continue;
    stocks[state].add(id);
    const stock = byStock.get(id) ?? {};
    stock[state] = (stock[state] ?? 0) + 1;
    byStock.set(id, stock);
  }
  return { counts, stocks, byStock };
}

function silentWatchRange(rounds: Row[]) {
  const zones = rounds.map((row) => row.silent_watch?.zone);
  const validZones = zones.filter(
    (zone) =>
      finite(zone?.lower) &&
      finite(zone?.upper) &&
      zone.lower > 0 &&
      zone.lower <= zone.upper,
  );
  const sessions = rounds
    .map((row) => row.silent_watch?.remaining_sessions)
    .filter((value) => finite(value) && Number.isInteger(value) && value >= 0);
  return {
    zone: validZones.length
      ? [
          Math.min(...validZones.map((zone) => zone.lower)),
          Math.max(...validZones.map((zone) => zone.upper)),
        ]
      : null,
    zone_partial: validZones.length < rounds.length,
    sessions: sessions.length
      ? [Math.min(...sessions), Math.max(...sessions)]
      : null,
    sessions_partial: sessions.length < rounds.length,
  };
}

function commonQuote(rounds: Row[], businessDate?: string) {
  if (
    !day(businessDate) ||
    rounds.some((row) => row.valuation_date !== businessDate)
  )
    return {
      valuation_date: null,
      latest_price: null,
      today_change_pct: null,
      quote_reason:
        "当前业务日或轮次行情日期未能一致核验，不合并不同日期的报价",
    };

  const reasons: string[] = [];
  const common = (field: string, positive: boolean, label: string) => {
    const values = rounds.map((row) => row[field]);
    if (values.some((value) => !finite(value) || (positive && value <= 0))) {
      reasons.push(`部分轮次缺少有效${label}`);
      return null;
    }
    if (values.some((value) => value !== values[0])) {
      reasons.push(`各轮次${label}不一致，保持待核验`);
      return null;
    }
    return values[0] as number;
  };
  const latest = common("latest_price", true, "收盘价");
  const change = common("today_change_pct", false, "当日涨幅");
  return {
    valuation_date: businessDate,
    latest_price: latest,
    today_change_pct: change,
    quote_reason: reasons.join("；"),
  };
}

/** Group only the already-matching rounds; each child keeps its own evidence. */
export function groupTrackingStocks(
  rows: Row[],
  businessDate?: string,
  substate: TrackingSubstate = "normal",
  byStock?: ReturnType<typeof trackingSubstateStats>["byStock"],
): Row[] {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const instrumentId = text(row?.instrument_id);
    // An absent identity cannot be merged with another unknown or valid stock.
    if (!instrumentId) continue;
    const group = grouped.get(instrumentId);
    if (group) group.push(row);
    else grouped.set(instrumentId, [row]);
  }
  return [...grouped].map(([instrumentId, rounds]) => {
    const strategies = new Map<string, string>();
    const triggeredRounds = new Set<string | Row>();
    for (const row of rounds) {
      const strategyId = text(row.strategy_id);
      const strategyName = text(row.strategy_name);
      if (
        strategyId &&
        (!strategies.has(strategyId) ||
          (strategies.get(strategyId) === strategyId && strategyName))
      )
        strategies.set(strategyId, strategyName || strategyId);
      if (
        day(businessDate) &&
        Array.isArray(row.alerts) &&
        row.alerts.some(
          (alert: Row) =>
            alert &&
            alert.business_date === businessDate &&
            (alert.event_type == null || alert.event_type === "alert") &&
            (alert.round_id == null || alert.round_id === row.round_id),
        )
      )
        triggeredRounds.add(text(row.round_id) || row);
    }
    const dates = rounds.map((row) => row.entry_business_date);
    const completeDates = dates.every(day);
    const sortedDates = completeDates ? [...dates].sort() : [];
    return {
      instrument_id: instrumentId,
      name: rounds.map((row) => text(row.name)).find(Boolean) || instrumentId,
      code:
        rounds.map((row) => text(row.code)).find(Boolean) ||
        instrumentId.split(".")[0],
      rounds,
      strategy_count: strategies.size,
      round_count: rounds.length,
      strategy_names: [...strategies.values()],
      triggered_round_count: triggeredRounds.size,
      earliest_entry_date: sortedDates[0] ?? null,
      last_entry_date: sortedDates.at(-1) ?? null,
      silent_range: substate === "normal" ? null : silentWatchRange(rounds),
      other_substates: trackingSubstates.flatMap(([kind, label]) => {
        const count = byStock?.get(instrumentId)?.[kind];
        return kind !== substate && count ? [{ label, count }] : [];
      }),
      ...commonQuote(rounds, businessDate),
    };
  });
}
