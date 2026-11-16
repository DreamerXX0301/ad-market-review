import type { Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";

export type HeatPeriod = "intraday" | "close" | "30d" | "ytd";
export type HeatKind = "industry" | "concept";
export type HeatStrength = "strong" | "weak" | "mixed" | "unknown";
export type HeatStrengthFilter = "all" | "strong" | "weak" | "mixed";
export type HeatLimit = 10 | 20 | "all";
export type HeatGroup = {
  topic_id: string;
  name: string;
  kind: HeatKind;
  topic_code: string | null;
  source_kinds: string[];
  stock_count: number;
  valid_count: number;
  unknown_count: number;
  up_count: number | null;
  up_ratio_pct: number | null;
  down_count: number | null;
  flat_count: number | null;
  down_ratio_pct: number | null;
  strong_count: number | null;
  median_pct: number | null;
  mean_pct: number | null;
  alert_stock_count: number;
  leaders: Row[];
  stocks: Row[];
};
export type MonitorHeat = {
  groups: HeatGroup[];
  allGroups: HeatGroup[];
  stock_count: number;
  valid_stock_count: number;
  unclassified_count: number;
  alert_scope: "complete" | "loaded_events";
};
export type MonitorHeatOptions = {
  topicDate?: string;
  tradeDate?: string;
  closeDate?: string;
  period: HeatPeriod;
  kind: HeatKind;
  minSamples: 1 | 3 | 5;
};

const fields: Record<HeatPeriod, string> = {
  intraday: "change_pct",
  close: "close_change_pct",
  "30d": "change_30d_pct",
  ytd: "return_ytd_pct",
};
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const compareText = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

function day(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const stamp = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(stamp) &&
    new Date(stamp).toISOString().slice(0, 10) === value
  );
}

function valueAt(
  row: Row,
  period: Exclude<HeatPeriod, "close">,
  options: MonitorHeatOptions,
): number | null {
  const value = row[fields[period]];
  if (!finite(value)) return null;
  if (period !== "intraday")
    return day(options.topicDate) && row.metrics_date === options.topicDate
      ? value
      : null;
  // The overview already scopes samples to its current trade date. An explicit
  // conflicting per-row day must not override that scope; levels/state do not
  // invalidate an otherwise known numeric quote.
  if (
    day(options.tradeDate) &&
    row.trade_date != null &&
    row.trade_date !== options.tradeDate
  )
    return null;
  return value;
}

function matchingValue<T>(rows: Row[], read: (row: Row) => T | null): T | null {
  const first = read(rows[0]);
  return first !== null && rows.every((row) => read(row) === first)
    ? first
    : null;
}

type TopicIdentity = {
  names: Set<string>;
  kinds: Set<string>;
  chartCodes: Set<string | null>;
};

function topicChartCode(topic: Row): string | null {
  return topic.source === "fuyao" &&
    (topic.kind === "concept" || topic.kind === "industry") &&
    typeof topic.source_code === "string" &&
    /^\d{6}\.TI$/.test(topic.source_code)
    ? topic.source_code
    : null;
}

const limitFields = ["limit_up_30d", "limit_up_1y", "limit_up_ytd"] as const;

function closingMetrics(rows: Row[], options: MonitorHeatOptions): Row | null {
  const date = options.closeDate;
  if (
    !day(date) ||
    date !== options.tradeDate ||
    !rows.every((row) => row.close?.date === date)
  )
    return null;

  const value = (key: string) =>
    matchingValue(rows, (row) => row.close[key] ?? null);
  const change = value("change_pct"),
    price = value("price"),
    boardType = value("board_type"),
    boardCount = value("board_count");
  return {
    date,
    change_pct: finite(change) ? change : null,
    price: finite(price) && price > 0 ? price : null,
    board_type: ["sealed", "broken", "limit_down", "none"].includes(boardType)
      ? boardType
      : null,
    board_count:
      Number.isSafeInteger(boardCount) && boardCount >= 0 ? boardCount : null,
    published_at: value("published_at"),
  };
}

function memberMetrics(rows: Row[], options: MonitorHeatOptions): Row {
  const topicDate = day(options.topicDate) ? options.topicDate : null;
  const dated = (row: Row) =>
    topicDate !== null && row.metrics_date === topicDate;
  const countAt = (row: Row, field: string) =>
    dated(row) && Number.isSafeInteger(row[field]) && row[field] >= 0
      ? (row[field] as number)
      : null;
  const close = closingMetrics(rows, options);
  return {
    change_pct: matchingValue(rows, (row) => valueAt(row, "intraday", options)),
    close,
    close_change_pct: close?.change_pct ?? null,
    change_30d_pct: matchingValue(rows, (row) => valueAt(row, "30d", options)),
    return_ytd_pct: matchingValue(rows, (row) => valueAt(row, "ytd", options)),
    ...Object.fromEntries(
      limitFields.flatMap((field) => [
        [
          field,
          matchingValue(rows, (row) =>
            row[field + "_complete"] === false ? null : countAt(row, field),
          ),
        ],
        [
          field + "_observed",
          matchingValue(rows, (row) => countAt(row, field + "_observed")),
        ],
      ]),
    ),
    last_limit_up_date: matchingValue(rows, (row) =>
      topicDate &&
      row.metrics_date === topicDate &&
      day(row.last_limit_up_date) &&
      row.last_limit_up_date <= topicDate
        ? row.last_limit_up_date
        : null,
    ),
  };
}

function recognizedKind(value: unknown): HeatKind | null {
  if (value === "industry") return "industry";
  // Current membership contracts distinguish provider concepts and local
  // manually maintained research topics. Unknown kinds are not concepts.
  if (value === "concept" || value === "manual") return "concept";
  return null;
}

function canonicalText(rows: Row[], key: string, fallback: string): string {
  return (
    rows
      .map((row) => text(row[key]))
      .filter(Boolean)
      .sort(compareText)[0] || fallback
  );
}

function compareStocks(left: Row, right: Row): number {
  const a = left.heat_change_pct,
    b = right.heat_change_pct;
  if (!finite(a) || !finite(b)) {
    if (finite(a)) return -1;
    if (finite(b)) return 1;
  } else if (a !== b) return a > b ? -1 : 1;
  return compareText(left.instrument_id, right.instrument_id);
}

function compareGroups(left: HeatGroup, right: HeatGroup): number {
  for (const key of ["median_pct", "up_ratio_pct", "valid_count"] as const) {
    const a = left[key],
      b = right[key];
    if (a == null || b == null) {
      if (a != null) return -1;
      if (b != null) return 1;
    } else if (a !== b) return a > b ? -1 : 1;
  }
  return compareText(left.topic_id, right.topic_id);
}

/** Strength describes only the dated, known samples in this monitored pool. */
export function monitorHeatStrength(group: HeatGroup): HeatStrength {
  if (
    group.valid_count <= 0 ||
    !finite(group.median_pct) ||
    !finite(group.up_ratio_pct) ||
    !finite(group.down_ratio_pct)
  )
    return "unknown";
  if (group.median_pct > 0 && group.up_ratio_pct > 50) return "strong";
  if (group.median_pct < 0 && group.down_ratio_pct > 50) return "weak";
  return "mixed";
}

/** Never call a partially covered group "all rising" without its sample qualifier. */
export function monitorHeatBreadth(group: HeatGroup): string {
  if (group.valid_count <= 0 || group.up_count == null) return "涨幅待核验";
  if (group.up_count === group.valid_count)
    return group.unknown_count === 0 && group.valid_count === group.stock_count
      ? "池内成员全涨"
      : "已知样本全涨";
  if (group.up_count > group.valid_count / 2) return "样本多数上涨";
  if (group.down_count != null && group.down_count > group.valid_count / 2)
    return "样本多数下跌";
  return "样本涨跌分化";
}

/** Search and classify all eligible groups before taking the displayed top N. */
export function selectMonitorHeatGroups(
  groups: HeatGroup[],
  options: { query: string; strength: HeatStrengthFilter; limit: HeatLimit },
) {
  const matches = makeFuzzyMatcher(options.query);
  const matching = groups.filter(
    (group) =>
      matches(group.name) &&
      (options.strength === "all" ||
        monitorHeatStrength(group) === options.strength),
  );
  // When explicitly looking for weakness, surface the lowest median first.
  const ordered = [...matching].sort((left, right) => {
    if (options.strength === "weak") {
      const median = (left.median_pct ?? 0) - (right.median_pct ?? 0);
      if (median) return median;
      const breadth = (right.down_ratio_pct ?? 0) - (left.down_ratio_pct ?? 0);
      if (breadth) return breadth;
    }
    return compareGroups(left, right);
  });
  const items =
    options.limit === "all" ? ordered : ordered.slice(0, options.limit);
  return {
    items,
    matching_count: matching.length,
    hidden_count: matching.length - items.length,
  };
}

/** Pool-relative breadth; percentages remain in the API's percent units. */
export function buildMonitorHeat(
  stocks: Row[],
  events: Row[],
  options: MonitorHeatOptions,
): MonitorHeat {
  if (!Object.hasOwn(fields, options.period))
    throw new RangeError("池内热点周期无效");
  if (!["industry", "concept"].includes(options.kind))
    throw new RangeError("池内热点分类无效");
  if (![1, 3, 5].includes(options.minSamples))
    throw new RangeError("池内热点最少有效样本只能为1、3或5");

  const byStock = new Map<string, Row[]>();
  for (const row of stocks) {
    const id = text(row?.instrument_id).toUpperCase();
    if (!id) continue;
    const duplicates = byStock.get(id);
    if (duplicates) duplicates.push(row);
    else byStock.set(id, [row]);
  }
  const alertIds = new Set(
    events
      .filter(
        (event) =>
          day(options.tradeDate) && event?.trade_date === options.tradeDate,
      )
      .map((event) => text(event.instrument_id).toUpperCase())
      .filter(Boolean),
  );
  const grouped = new Map<
    string,
    TopicIdentity & { rows: Row[]; alerts: Set<string> }
  >();
  let validStocks = 0,
    unclassified = 0,
    alertScope: MonitorHeat["alert_scope"] = "complete";
  for (const [id, rows] of byStock) {
    const metrics = memberMetrics(rows, options);
    // Conflicting duplicate source rows stay unknown, regardless of order.
    const value = metrics[fields[options.period]];
    if (value != null) validStocks += 1;
    const copy = {
      ...rows[0],
      instrument_id: id,
      name: canonicalText(rows, "name", id),
      code: canonicalText(rows, "code", id.split(".")[0]),
      ...metrics,
      heat_change_pct: value,
    };
    const counts = rows.map((row) => row.today_alert_count);
    const exactCount = counts.every(
      (count) =>
        Number.isSafeInteger(count) && count >= 0 && count === counts[0],
    );
    if (!exactCount) alertScope = "loaded_events";
    const alerted = exactCount ? counts[0] > 0 : alertIds.has(id);
    const topics = new Map<string, TopicIdentity>();
    for (const row of rows) {
      if (
        !day(options.topicDate) ||
        row.topic_date !== options.topicDate ||
        !Array.isArray(row.current_topics)
      )
        continue;
      for (const topic of row.current_topics) {
        const topicId = text(topic?.topic_id),
          name = text(topic?.name);
        if (!topicId || !name || recognizedKind(topic.kind) !== options.kind)
          continue;
        const current = topics.get(topicId) || {
          names: new Set<string>(),
          kinds: new Set<string>(),
          chartCodes: new Set<string | null>(),
        };
        current.names.add(name);
        current.kinds.add(topic.kind);
        current.chartCodes.add(topicChartCode(topic));
        topics.set(topicId, current);
      }
    }
    if (!topics.size) unclassified += 1;
    for (const [topicId, topic] of topics) {
      const group = grouped.get(topicId) || {
        names: new Set<string>(),
        kinds: new Set<string>(),
        chartCodes: new Set<string | null>(),
        rows: [],
        alerts: new Set<string>(),
      };
      topic.names.forEach((name) => group.names.add(name));
      topic.kinds.forEach((kind) => group.kinds.add(kind));
      topic.chartCodes.forEach((code) => group.chartCodes.add(code));
      group.rows.push(copy);
      if (alerted) group.alerts.add(id);
      grouped.set(topicId, group);
    }
  }
  const allGroups: HeatGroup[] = [...grouped]
    .map(([topicId, input]) => {
      const ordered = [...input.rows].sort(compareStocks);
      const values = ordered
        .map((row) => row.heat_change_pct)
        .filter(finite)
        .sort((a, b) => a - b);
      const valid = values.length,
        middle = Math.floor(valid / 2);
      const up = valid ? values.filter((value) => value > 0).length : null;
      const down = valid ? values.filter((value) => value < 0).length : null;
      const mean = valid
        ? values.reduce((sum, value) => sum + value / valid, 0)
        : null;
      return {
        topic_id: topicId,
        name: [...input.names].sort(compareText)[0],
        kind: options.kind,
        topic_code:
          input.chartCodes.size === 1 ? [...input.chartCodes][0] : null,
        source_kinds: [...input.kinds].sort(compareText),
        stock_count: ordered.length,
        valid_count: valid,
        unknown_count: ordered.length - valid,
        up_count: up,
        up_ratio_pct: valid ? (up! / valid) * 100 : null,
        down_count: down,
        flat_count: valid ? valid - up! - down! : null,
        down_ratio_pct: valid ? (down! / valid) * 100 : null,
        strong_count: valid
          ? values.filter((value) => value >= 3).length
          : null,
        median_pct: valid
          ? valid % 2
            ? values[middle]
            : values[middle - 1] / 2 + values[middle] / 2
          : null,
        mean_pct: finite(mean) ? mean : null,
        alert_stock_count: input.alerts.size,
        leaders: ordered
          .filter((row) => finite(row.heat_change_pct))
          .slice(0, 3),
        stocks: ordered,
      };
    })
    .sort(compareGroups);
  return {
    groups: allGroups.filter(
      (group) => group.valid_count >= options.minSamples,
    ),
    allGroups,
    stock_count: byStock.size,
    valid_stock_count: validStocks,
    unclassified_count: unclassified,
    alert_scope: alertScope,
  };
}
