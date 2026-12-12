import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { noonRows } from "../market/noonPresentation";
import { auctionNumber } from "../market/auctionPresentation";

const previousEvents = { limit_up: "涨停", limit_break: "炸板" };
type EventKey = keyof typeof previousEvents;

/** The headline uses the whole frozen sample. The event list is a separate,
 * strictly dated intersection with the two previous-session pools. */
export function auctionEvents(payload: Row, rows: Row[], feedback: Row | null) {
  const day = payload.previous_date;
  if (
    !feedback ||
    !isCalendarDate(day) ||
    day >= payload.date ||
    payload.previous_review?.date !== day ||
    feedback?.date !== payload.date ||
    feedback?.previous_date !== day ||
    feedback.version !== "auction-feedback-v1" ||
    feedback.coverage?.requested !== rows.length ||
    !rows.length
  )
    return null;
  const byStock = new Map<string, Row>();
  const allowed = new Set(rows.map((r) => r.instrument_id));
  if (allowed.size !== rows.length) return null;
  for (const group of noonRows(feedback.groups)) {
    for (const item of noonRows(group.items)) {
      const id = item.instrument_id;
      if (byStock.has(id) || !allowed.has(id)) return null;
      byStock.set(id, item);
    }
  }
  if (byStock.size !== allowed.size) return null;
  const result: Row[] = [];
  for (const row of rows) {
    const item = byStock.get(row.instrument_id)!;
    if (!Object.hasOwn(previousEvents, item.previous_state)) continue;
    if (
      item.auction_pct != null &&
      (item.auction_pct !== row.auction_pct ||
        item.auction_price !== row.auction_price)
    )
      return null;
    result.push({
      ...row,
      ...item,
      event: previousEvents[item.previous_state as EventKey],
    });
  }
  return result;
}

export function auctionCloseFor(snapshot: Row, packet: Row | null) {
  if (
    !packet ||
    packet.date !== snapshot.date ||
    packet.version !== "auction-close-review-v1"
  )
    return null;
  if (!["available", "partial"].includes(packet.state)) return packet;
  return snapshot.snapshot_id &&
    snapshot.content_sha256 &&
    packet.snapshot_id === snapshot.snapshot_id &&
    packet.auction_content_sha256 === snapshot.content_sha256
    ? packet
    : null;
}

export function auctionFeedbackRows(group: Row | undefined, rows: Row[]) {
  if (!group) return rows;
  if (
    group.key === "limit_up_open" &&
    !["reference", "observed"].includes(group.state)
  )
    return [];
  const ids = new Set(noonRows(group.items).map((x) => x.instrument_id));
  return rows.filter((row) => ids.has(row.instrument_id));
}

export function auctionStats(rows: Row[]) {
  const values = rows
    .flatMap((row) =>
      row.state === "observed" && auctionNumber(row.auction_pct) != null
        ? [row.auction_pct as number]
        : [],
    )
    .sort((a, b) => a - b);
  const n = values.length;
  return {
    count: n,
    avg: n ? values.reduce((sum, x) => sum + x, 0) / n : null,
    median: n ? (values[(n - 1) >> 1] + values[n >> 1]) / 2 : null,
  };
}
