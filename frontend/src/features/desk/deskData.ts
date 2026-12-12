import { isCalendarDate } from "../../components/marketDate";
import { chartProvisionalIndicators } from "../../components/chartProvisionalIndicators";
import type { Row } from "../../lib/api";
import type { Review } from "../market/MainlineReview";

export const indexNames: Record<string, string> = {
  "000001.SH": "上证指数",
  "399001.SZ": "深证成指",
  "399006.SZ": "创业板指",
  "000688.SH": "科创50",
};
export type Period = "D" | "W" | "M";
export const periods = { D: "日 K", W: "周 K", M: "月 K" };
export type Quote = Row & {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  amount: number | null;
  change_pct: number | null;
};
export type TrendPoint = { date: string; close: number | null };
export type IndexQuote = Row & {
  instrument_id: string;
  name: string;
  date: string;
  close: number | null;
  change_pct: number | null;
  trend: TrendPoint[];
};
export type PlotData = Row & {
  date: string;
  snapshot_id: string;
  period: Period;
  instrument_id: string;
  bars: Quote[];
};
export type Desk = PlotData & {
  indices: IndexQuote[];
  review_snapshot_id: string | null;
};
export const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function deskPath(day: string, instrument: string, period: Period) {
  if (
    !isCalendarDate(day) ||
    !Object.hasOwn(indexNames, instrument) ||
    !Object.hasOwn(periods, period)
  )
    return null;
  return (
    "/market/desk?" +
    new URLSearchParams({ date: day, instrument_id: instrument, period })
  );
}

export function closePath(day: string, id: unknown) {
  return isCalendarDate(day) &&
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 128
    ? "/market/intraday/mainline/review?" +
        new URLSearchParams({ date: day, snapshot_id: id, slot: "close" })
    : null;
}

function ordered(rows: TrendPoint[], day: string) {
  return rows.every(
    (r, i) =>
      r &&
      typeof r.date === "string" &&
      isCalendarDate(r.date) &&
      r.date <= day &&
      (!i || rows[i - 1].date < r.date),
  );
}
export function boundDesk(
  value: Desk | null,
  day: string,
  id: string,
  period: Period,
): Desk | null {
  if (
    !value ||
    value.version !== "market-desk-v1" ||
    value.date !== day ||
    value.as_of !== day ||
    !value.snapshot_id ||
    value.instrument_id !== id ||
    value.period !== period ||
    value.price_basis !== "none" ||
    value.amount_unit !== "CNY" ||
    value.price_unit !== "点" ||
    !Array.isArray(value.bars) ||
    value.bars.length > 250 ||
    !ordered(value.bars, day) ||
    !value.bars.every(
      (row) =>
        [row.open, row.high, row.low, row.close].every(
          (x) => finite(x) && x > 0,
        ) &&
        row.high >= Math.max(row.open, row.close) &&
        row.low <= Math.min(row.open, row.close),
    ) ||
    !Array.isArray(value.indices) ||
    value.indices.length !== 4 ||
    !value.indices.every(
      (row, i) =>
        row?.date === day &&
        row.instrument_id === Object.keys(indexNames)[i] &&
        Array.isArray(row.trend) &&
        row.trend.length <= 24 &&
        ordered(row.trend, day),
    )
  )
    return null;
  return value;
}
export function boundSummary(data: Row | null, date: string) {
  if (
    data?.version !== "market-desk-summary-v1" ||
    data.date !== date ||
    typeof data.snapshot_id !== "string" ||
    !data.snapshot_id ||
    data.price_basis !== "none" ||
    data.amount_unit !== "CNY"
  )
    return null;
  const breadth = data.breadth;
  const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
  if (
    !breadth ||
    ![
      breadth.up,
      breadth.flat,
      breadth.down,
      breadth.unknown,
      breadth.total,
    ].every(count) ||
    breadth.up + breadth.flat + breadth.down + breadth.unknown !== breadth.total
  )
    return null;
  for (const rows of [data.top_amount, data.top_gainers]) {
    if (
      !Array.isArray(rows) ||
      rows.length > 10 ||
      !rows.every(
        (row) =>
          row?.date === date &&
          typeof row.instrument_id === "string" &&
          row.instrument_id &&
          (row.close == null || (finite(row.close) && row.close > 0)) &&
          (row.change_pct == null || finite(row.change_pct)) &&
          (row.amount == null || (finite(row.amount) && row.amount >= 0)),
      ) ||
      new Set(rows.map((row) => row.instrument_id)).size !== rows.length
    )
      return null;
  }
  return data;
}
export function boundReview(
  value: Review | null,
  date: string,
  snapshotId: string | null,
): Review | null {
  if (
    !snapshotId ||
    value?.version !== "mainline-review-v1" ||
    value.date !== date ||
    value.slot !== "close" ||
    value.snapshot_id !== snapshotId
  )
    return null;
  const point = value.point;
  if (
    point &&
    (point.date !== date ||
      point.snapshot_id !== snapshotId ||
      point.slot !== "close" ||
      !Number.isFinite(Date.parse(point.available_at)))
  )
    return null;
  return value;
}

export function displayBars(data: PlotData | null) {
  const preview = chartProvisionalIndicators(data);
  if (!data) return [];
  return !preview
    ? data.bars
    : data.bars.map((bar) =>
        bar.date === preview.date
          ? { ...bar, ...preview.values, provisional: true }
          : bar,
      );
}

/** Stop each path at a gap instead of drawing a fictitious intermediate price. */
export function pathFor(
  values: Array<number | null | undefined>,
  x: (i: number) => number,
  y: (v: number) => number,
) {
  let start = true;
  return values
    .map((value, i) => {
      if (!finite(value)) {
        start = true;
        return "";
      }
      const command = start ? "M" : "L";
      start = false;
      return command + x(i).toFixed(2) + " " + y(value).toFixed(2);
    })
    .join("");
}
/** A desk trend has one slot per market session, including gaps. Never
 * take an earlier close or invert the rounded percentage to replace T−1. */
export function indexDelta(row?: IndexQuote, intraday = false) {
  const end = row?.trend.at(-1),
    prev = row?.trend.at(-2);
  const close = row?.close;
  const validClose = finite(close) && close > 0;
  const paired =
    !intraday &&
    row &&
    validClose &&
    end?.date === row.date &&
    end.close === close &&
    prev &&
    isCalendarDate(prev.date) &&
    prev.date < row.date;
  const points =
    paired && finite(prev.close) && prev.close > 0 ? close - prev.close : null;
  const previous = row?.amount_previous_date;
  const matched =
    typeof previous === "string" &&
    isCalendarDate(previous) &&
    row &&
    previous < row.date &&
    (intraday || (paired && previous === prev.date));
  const turnover =
    matched &&
    finite(row.amount) &&
    row.amount >= 0 &&
    finite(row.amount_change) &&
    row.amount - row.amount_change >= 0
      ? row.amount_change
      : null;
  return { points, turnover, previous: matched ? previous : null };
}

export function signedAmount(value: unknown) {
  if (!finite(value)) return "—";
  const abs = Math.abs(value);
  const scale = abs >= 1e12 ? 1e12 : abs >= 1e8 ? 1e8 : abs >= 1e4 ? 1e4 : 1;
  const suffix =
    scale === 1e12
      ? "万亿"
      : scale === 1e8
        ? "亿"
        : scale === 1e4
          ? "万"
          : "元";
  return (
    (value > 0 ? "+" : "") +
    (value / scale).toLocaleString("zh-CN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) +
    suffix
  );
}
