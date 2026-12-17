import type { Row } from "../lib/api";
import type { ChartPeriod } from "./candleChange";

const styles = {
  support: { role: "支撑线", stroke: "solid" },
  resistance: { role: "压力线", stroke: "dashed" },
} as const;

type LineType = keyof typeof styles;
type LineScope = "main" | "near";
type TrendLine = {
  id: string;
  scope: LineScope;
  kind: LineType;
  label: string;
  color: string;
  stroke: "solid" | "dashed";
  endPrice: number;
  endDate: string;
  confirmedOn: string;
  slope: number;
  anchors: { date: string; price: number }[];
  values: (number | null)[];
};

type Zone = {
  id: string;
  kind: LineType;
  label: string;
  color: string;
  startDate: string;
  endDate: string;
  low: number;
  high: number;
  touches: number;
  inside: boolean;
  anchorDates: string[];
  confirmedOn?: string;
};
type TrendEvent = {
  date: string;
  confirmedOn?: string;
  price: number;
  label: string;
  line: TrendLine;
};

const positivePrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const closeEnough = (value: number, expected: number) =>
  Number.isFinite(value) &&
  Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(expected));

/** Bind evidence to this chart and interpolate only between returned bar endpoints. */
export function chartAutomaticTrendlines(
  chart: Row | null | undefined,
  instrumentId: string,
  period: ChartPeriod,
  asOf?: string,
): {
  available: boolean;
  reason: string;
  lines: TrendLine[];
  zones: Zone[];
  events: TrendEvent[];
  reference?: {
    date: string;
    asOf: string;
    price: number;
    period: ChartPeriod;
    basis: string;
    unit: string;
    windowStart?: string;
    bars?: number;
  };
} {
  const source = chart?.automatic_trendlines;
  const lines: TrendLine[] = [];
  const zones: Zone[] = [];
  const events: TrendEvent[] = [];
  if (
    chart?.instrument?.instrument_id !== instrumentId ||
    chart?.period !== period ||
    typeof chart?.as_of !== "string" ||
    (asOf && asOf !== chart.as_of) ||
    source?.algorithm !== "confirmed-pivot-trendlines-v1" ||
    source.instrument_id !== instrumentId ||
    source.period !== period ||
    source.as_of !== chart.as_of ||
    typeof chart.snapshot_id !== "string" ||
    !chart.snapshot_id ||
    source.snapshot_id !== chart.snapshot_id ||
    !["none", "forward_event_affine"].includes(chart.price_basis) ||
    source.price_basis !== chart.price_basis ||
    (chart.price_basis === "forward_event_affine" &&
      (chart.adjustment?.usable !== true ||
        chart.adjustment.anchor !== chart.as_of ||
        (chart.adjustment.price_basis != null &&
          chart.adjustment.price_basis !== chart.price_basis) ||
        chart.adjustment.quarantined?.length ||
        (chart.adjustment.events != null &&
          (!Array.isArray(chart.adjustment.events) ||
            chart.adjustment.events.some(
              (event: Row) =>
                typeof event?.date !== "string" || event.date > chart.as_of,
            ))))) ||
    !Array.isArray(source.items) ||
    !Array.isArray(chart.bars)
  )
    return {
      available: false,
      reason: source
        ? "趋势图层与本图的证券、日期、周期、代际或价格口径不符，已隐藏。"
        : "",
      lines,
      zones,
      events,
    };

  const indices = new Map<string, number>();
  for (const [index, bar] of chart.bars.entries()) {
    if (
      typeof bar?.date !== "string" ||
      bar.date > chart.as_of ||
      (index > 0 && bar.date <= chart.bars[index - 1].date)
    )
      return { available: false, reason: "", lines, zones, events };
    indices.set(bar.date, index);
  }

  const tail = chart.bars.at(-1);
  const forming =
    (period === "W" && tail?.week_closed === false) ||
    (period === "M" && tail?.month_closed === false);
  const last = forming ? chart.bars.at(-2) : tail;
  const verified =
    last &&
    tail.date === chart.as_of &&
    !tail.noon_provisional &&
    !tail.intraday_provisional &&
    tail.weekly_quote_coverage_complete !== false &&
    tail.monthly_quote_coverage_complete !== false &&
    !(forming && chart.price_basis === "none" && tail.corporate_action) &&
    last.complete !== false &&
    positivePrice(last.close) &&
    (!("reference_date" in source) ||
      (source.reference_date === last.date &&
        closeEnough(source.reference_price, last.close)));
  const reference = verified
    ? {
        date: last.date,
        price: last.close,
        asOf: chart.as_of,
        period,
        basis: chart.price_basis,
        unit: chart.instrument.kind === "index" ? "点" : "元",
        windowStart: indices.has(source.window_start)
          ? source.window_start
          : undefined,
        bars: Number.isInteger(source.observed_bars)
          ? source.observed_bars
          : undefined,
      }
    : undefined;
  if (!reference)
    return {
      available: true,
      reason:
        typeof source.reason === "string" && source.reason
          ? source.reason
          : "观察日或末根可比收盘未核验，不沿用旧线。",
      lines,
      zones,
      events,
    };

  const comparable = (start: number, end: number) => {
    for (let index = start; index <= end; index++) {
      const bar = chart.bars[index];
      if (
        bar.complete === false ||
        bar.weekly_quote_coverage_complete === false ||
        bar.monthly_quote_coverage_complete === false ||
        bar.noon_provisional ||
        bar.intraday_provisional ||
        (bar.price_basis != null && bar.price_basis !== source.price_basis) ||
        (bar.adjustment_anchor != null &&
          (source.price_basis === "none" ||
            bar.adjustment_anchor !== source.as_of)) ||
        (bar.instrument_id && bar.instrument_id !== instrumentId) ||
        (bar.snapshot_id && bar.snapshot_id !== source.snapshot_id) ||
        (chart.instrument.kind === "stock" &&
          (bar.corporate_action_coverage_known === false ||
            (bar.volume != null && !positivePrice(bar.volume)))) ||
        (source.price_basis === "none" &&
          index > start &&
          bar.corporate_action) ||
        (index > start &&
          (bar.missing_market_sessions_before > 0 ||
            bar.weekly_missing_market_sessions > 0 ||
            bar.monthly_missing_market_sessions > 0))
      )
        return false;
    }
    return true;
  };

  const projectLine = (row: Row | null, scope: LineScope): TrendLine | null => {
    if (row?.line_type !== "support" && row?.line_type !== "resistance")
      return null;
    const kind: LineType = row.line_type;
    const start = indices.get(row.start_date);
    const end = indices.get(row.end_date);
    if (
      start == null ||
      end == null ||
      start >= end ||
      row.end_date > reference.date ||
      !comparable(start, end) ||
      !positivePrice(row.start_price) ||
      !positivePrice(row.end_price) ||
      row.start_price === row.end_price ||
      !indices.has(row.confirmed_on) ||
      row.confirmed_on < row.start_date ||
      row.confirmed_on > row.end_date
    )
      return null;

    const startPrice = row.start_price;
    const endPrice = row.end_price;
    const slope = (endPrice - startPrice) / (end - start);
    const anchors: TrendLine["anchors"] = [];
    if (row.anchors != null) {
      if (
        !Array.isArray(row.anchors) ||
        row.anchors.length !== 2 ||
        row.anchors[0]?.date !== row.start_date ||
        row.anchors[1]?.confirmed_on !== row.confirmed_on ||
        !closeEnough(row.slope_per_bar, slope)
      )
        return null;
      for (const point of row.anchors) {
        const index = indices.get(point?.date);
        if (
          index == null ||
          index < start ||
          index >= end ||
          (anchors.length && index === start) ||
          point.line_type !== kind ||
          point.confirmed_on !== chart.bars[index + 2]?.date ||
          !closeEnough(
            point.price,
            chart.bars[index][kind === "support" ? "low" : "high"],
          ) ||
          !closeEnough(point.price, startPrice + (index - start) * slope)
        )
          return null;
        anchors.push({ date: point.date, price: point.price });
      }
    }
    const { role, stroke } = styles[kind];
    const rising = slope > 0;
    return {
      id: `line:${scope}:${kind}`,
      kind,
      scope,
      label: `${scope === "near" ? "近端" : ""}${rising ? "上升" : "下降"}${role}`,
      color: rising ? "#5689e0" : "#d78336",
      stroke,
      endPrice,
      endDate: row.end_date,
      confirmedOn: row.confirmed_on,
      slope,
      anchors,
      values: chart.bars.map((_: Row, index: number) =>
        index < start || index > end
          ? null
          : index === end
            ? endPrice
            : startPrice + (index - start) * slope,
      ),
    };
  };

  for (const [scope, rows] of [
    ["main", source.items],
    ["near", source.near_items],
  ] as const) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const line = projectLine(row, scope);
      if (
        line &&
        line.endDate === reference.date &&
        !lines.some((item) => item.kind === line.kind && item.scope === scope)
      )
        lines.push(line);
    }
  }

  if (Array.isArray(source.zones))
    for (const row of source.zones) {
      if (
        (row?.line_type !== "support" && row?.line_type !== "resistance") ||
        !indices.has(row.start_date) ||
        row.end_date !== reference.date ||
        row.start_date > row.end_date ||
        !comparable(indices.get(row.start_date)!, indices.get(row.end_date)!) ||
        !positivePrice(row.lower_price) ||
        !positivePrice(row.upper_price) ||
        row.lower_price > row.upper_price ||
        !Number.isInteger(row.touches) ||
        row.touches < 2
      )
        continue;
      const anchorDates: string[] = row.anchor_dates ?? [];
      if (
        (row.confirmed_on != null || row.anchor_dates != null) &&
        (!Array.isArray(anchorDates) ||
          anchorDates.length !== row.touches ||
          anchorDates[0] !== row.start_date ||
          anchorDates.some((date, i) => {
            const index = indices.get(date);
            if (index == null || (i > 0 && date <= anchorDates[i - 1]))
              return true;
            const { low, high } = chart.bars[index];
            return ![low, high].some(
              (price) =>
                positivePrice(price) &&
                price >= row.lower_price &&
                price <= row.upper_price,
            );
          }) ||
          !indices.has(row.confirmed_on) ||
          row.confirmed_on > row.end_date ||
          indices.get(row.confirmed_on) !==
            indices.get(anchorDates.at(-1)!)! + 2)
      )
        continue;
      const close = chart.bars[indices.get(row.end_date)!]?.close;
      const inside =
        positivePrice(close) &&
        close >= row.lower_price &&
        close <= row.upper_price;
      zones.push({
        id: `zone:${row.line_type}:${row.start_date}:${row.lower_price}`,
        kind: row.line_type,
        label: inside
          ? "水平观察区"
          : row.line_type === "support"
            ? "水平支撑区"
            : "水平压力区",
        color: inside
          ? "#a786e8"
          : row.line_type === "support"
            ? "#27a795"
            : "#d78336",
        startDate: row.start_date,
        endDate: row.end_date,
        low: row.lower_price,
        high: row.upper_price,
        touches: row.touches,
        inside,
        anchorDates,
        confirmedOn: row.confirmed_on,
      });
    }

  if (Array.isArray(source.events))
    for (const row of source.events) {
      if (
        (row?.scope !== "main" && row?.scope !== "near") ||
        !indices.has(row.date) ||
        !positivePrice(row.price)
      )
        continue;
      const line = projectLine(row.line, row.scope);
      if (
        !line ||
        line.kind !== row.line_type ||
        line.endDate !== row.date ||
        !closeEnough(line.endPrice, row.price) ||
        (line.anchors.length && line.confirmedOn >= row.date) ||
        (row.state === "confirmed_cross" &&
          (indices.get(row.confirmed_on) !== indices.get(row.date)! + 1 ||
            row.confirmed_on > reference.date))
      )
        continue;
      const support = line.kind === "support";
      const label =
        row.state === "wick_cross"
          ? support
            ? "盘中跌破支撑，收盘收回"
            : "盘中越过压力，收盘回落"
          : row.state === "close_cross"
            ? support
              ? "收盘跌破支撑"
              : "收盘突破压力"
            : row.state === "confirmed_cross"
              ? support
                ? "连续两根收在支撑下方"
                : "连续两根收在压力上方"
              : "";
      if (label)
        events.push({
          date: row.date,
          confirmedOn:
            row.state === "confirmed_cross" ? row.confirmed_on : undefined,
          price: row.price,
          label,
          line,
        });
    }

  return {
    available: true,
    reason:
      typeof source.reason === "string" && source.reason
        ? source.reason
        : !lines.length &&
            !zones.length &&
            (source.items.length ||
              source.near_items?.length ||
              source.zones?.length)
          ? "返回的价位或确认依据与本图报价不符，已隐藏。"
          : "由当前周期已核验转折点计算，属于图表观察，不写入手动画线或提醒。",
    lines,
    zones,
    events,
    reference,
  };
}
