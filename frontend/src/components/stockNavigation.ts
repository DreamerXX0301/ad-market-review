/** A browsing snapshot follows the visible result's order before local pagination. */
import type { ChartEventBaseline } from "./chartDisplay";

export type StockNavigationItem = {
  id: string;
  name?: string;
  code?: string;
  eventBaseline?: ChartEventBaseline;
  historicalChecks?: unknown;
};
export type StockNavigation = {
  source:
    "strategy" | "tracking" | "watchlist" | "market" | "members" | "zodiac";
  entry?: "profile" | "chart";
  scopeKey: string;
  label: string;
  asOf?: string;
  observationDate?: string;
  initialPriceBasis?: "none" | "forward";
  maxChartDate?: string;
  items: StockNavigationItem[];
};
export type StockSelection = {
  id: string;
  asOf?: string;
  navigation?: StockNavigation;
  initialChartTool?: StockChartTool;
};

export type StockChartTool = "annotations" | "automatic-alerts" | "profile";

type NavigationRow = {
  instrument_id?: unknown;
  name?: unknown;
  code?: unknown;
  eventBaseline?: ChartEventBaseline;
  checks?: unknown;
  entry_basis?: { entry_checks?: unknown };
  historicalChecks?: unknown;
};

export function trackingEventBaseline(
  round: Record<string, any>,
): ChartEventBaseline {
  return {
    date: round.entry_business_date || "",
    rawClose:
      typeof round.entry_price === "number" ? round.entry_price : Number.NaN,
    priceBasis: round.entry_basis?.price_basis || "unknown",
    label: "事件日收盘",
    roundId: round.round_id,
  };
}

export function trackingEntryEvidence(
  value: any,
  id: string,
  baseline: ChartEventBaseline,
  asOf: string,
): { checks: unknown; reason?: string } {
  if (
    !value ||
    value.source !== "frozen_tracking_entry" ||
    value.round_id !== baseline.roundId ||
    value.instrument_id !== id.toUpperCase() ||
    value.as_of !== asOf ||
    value.entry_business_date !== baseline.date ||
    value.entry_price !== baseline.rawClose ||
    value.price_basis !== baseline.priceBasis
  )
    return { checks: [], reason: "回执轮次、证券、日期或入池价口径未能核验" };
  if (
    value.state === "ready" &&
    value.entry_checks !== null &&
    typeof value.entry_checks === "object"
  )
    return { checks: value.entry_checks };
  return {
    checks: [],
    reason:
      typeof value.reason === "string" && value.reason
        ? value.reason
        : "原入池检查待核验",
  };
}

export function createStockNavigation(
  orderedRows: readonly NavigationRow[],
  scope: Omit<StockNavigation, "source" | "items"> & {
    source?: StockNavigation["source"];
  },
  preferredRow?: NavigationRow,
): StockNavigation {
  const seen = new Set<string>();
  const items: StockNavigationItem[] = [];
  for (const row of orderedRows) {
    const id =
      typeof row.instrument_id === "string"
        ? row.instrument_id.trim().toUpperCase()
        : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const preferred =
      typeof preferredRow?.instrument_id === "string" &&
      preferredRow.instrument_id.trim().toUpperCase() === id
        ? preferredRow
        : row;
    items.push({
      id,
      name: typeof row.name === "string" ? row.name : undefined,
      code: typeof row.code === "string" ? row.code : undefined,
      ...(["strategy", "tracking", "watchlist"].includes(
        scope.source || "strategy",
      ) &&
      (preferred.historicalChecks ||
        preferred.checks ||
        preferred.entry_basis?.entry_checks)
        ? {
            historicalChecks: JSON.parse(
              JSON.stringify(
                preferred.historicalChecks ||
                  preferred.checks ||
                  preferred.entry_basis?.entry_checks,
              ),
            ),
          }
        : {}),
      ...((scope.source === "tracking" || scope.source === "watchlist") &&
      preferred.eventBaseline
        ? { eventBaseline: { ...preferred.eventBaseline } }
        : {}),
    });
  }
  return { ...scope, source: scope.source || "strategy", items };
}

export function stockNavigationPosition(
  navigation: StockNavigation | undefined,
  id: string,
) {
  if (
    !navigation ||
    ![
      "strategy",
      "tracking",
      "watchlist",
      "market",
      "members",
      "zodiac",
    ].includes(navigation.source)
  )
    return null;
  const index = navigation.items.findIndex(
    (item) => item.id === id.toUpperCase(),
  );
  if (index < 0) return null;
  return {
    index,
    position: index + 1,
    total: navigation.items.length,
    current: navigation.items[index],
    previousId: navigation.items[index - 1]?.id,
    nextId: navigation.items[index + 1]?.id,
  };
}

/** Replay navigation may narrow the shared chart calendar to its frozen basis. */
export function stockChartDates(
  dates: readonly string[],
  navigation: StockNavigation | undefined,
  id: string,
  publishedThrough?: string,
  replayThrough?: string,
): string[] {
  const limit = stockNavigationPosition(navigation, id)
    ? navigation?.maxChartDate
    : undefined;
  return dates.filter(
    (day) =>
      (!limit || day <= limit) &&
      (!publishedThrough || day <= publishedThrough) &&
      (replayThrough === undefined || day <= replayThrough),
  );
}

export function stockSelectionForOpen(
  id: string,
  navigation?: StockNavigation,
  fallbackAsOf?: string,
): StockSelection {
  const valid = stockNavigationPosition(navigation, id)
    ? navigation
    : undefined;
  return { id, navigation: valid, asOf: valid ? valid.asOf : fallbackAsOf };
}

export function stepStockSelection(
  current: StockSelection,
  direction: -1 | 1,
): StockSelection {
  const position = stockNavigationPosition(current.navigation, current.id);
  const id = direction === -1 ? position?.previousId : position?.nextId;
  return id ? selectStockNavigationItem(current, id) : current;
}

export function selectStockNavigationItem(
  current: StockSelection,
  id: string,
): StockSelection {
  const target = stockNavigationPosition(current.navigation, id)?.current.id;
  if (!target || current.id.toUpperCase() === target) return current;
  // Build a new security selection: round-specific event baselines and other
  // data belonging to the previous stock must never follow it to the next one.
  return {
    id: target,
    asOf: current.navigation?.asOf,
    navigation: current.navigation,
  };
}

export function stockPayloadMatches(
  payload: unknown,
  id: string,
  asOf?: string,
): boolean {
  if (!payload || typeof payload !== "object") return false;
  const data = payload as Record<string, any>;
  const instrument = data.instrument || data;
  const actual = instrument.instrument_id || instrument.thscode;
  if (typeof actual !== "string" || actual.toUpperCase() !== id.toUpperCase())
    return false;
  if (
    (data.instrument_id != null &&
      (typeof data.instrument_id !== "string" ||
        data.instrument_id.toUpperCase() !== actual.toUpperCase())) ||
    (data.as_of && data.data_date && data.as_of !== data.data_date)
  )
    return false;
  const observed = data.as_of || data.data_date;
  return !asOf || observed === asOf;
}
