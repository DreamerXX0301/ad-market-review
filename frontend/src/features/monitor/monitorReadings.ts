import type { Row } from "../../lib/api";

const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const positive = (value: unknown) =>
  (number(value) ?? 0) > 0 ? Number(value) : null;

function onDay(value: unknown, day: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    return null;
  const start = Date.parse(day + "T00:00:00+08:00");
  return start <= value && value < start + 86400000 ? value : null;
}

/** The roster can have a published close without a sample, or vice versa.
 * A failed sample may have an attempt time but no usable quote. */
export function monitorStockReadings(row: Row, day: string) {
  const attempted =
    row.state === "pending" ? null : onDay(row.last_observed_at_ms, day);
  const price =
    attempted != null && (row.state === "ready" || row.state === "no_level")
      ? positive(row.latest_price)
      : null;
  const close = day && row.close?.date === day ? row.close : null;
  const closePrice = positive(close?.price);
  return {
    attempted,
    source: attempted != null ? onDay(row.source_time_ms, day) : null,
    received: price != null ? attempted : null,
    price,
    change: price != null ? number(row.change_pct) : null,
    closePrice,
    closeChange: closePrice != null ? number(close.change_pct) : null,
  };
}

/** A grouped row is the most recently triggered matching event. Its quote is
 * from the selected day's monitored sample, never a subsequently published close. */
export function monitorReadings(row: Row, day: string) {
  const first = onDay(row.first_seen_at_ms, day);
  const received = onDay(row.today_observed_at_ms, day);
  const usable =
    received != null &&
    first != null &&
    received >= first &&
    !row.today_quote_reason;
  const trigger = first != null ? positive(row.latest_price) : null;
  const price = usable ? positive(row.today_price) : null;
  const change = price != null ? number(row.today_change_pct) : null;
  const move =
    price != null && trigger != null
      ? number((price / trigger - 1) * 100)
      : null;
  return {
    trigger,
    price,
    change,
    move,
    first,
    received: price != null ? received : null,
  };
}
