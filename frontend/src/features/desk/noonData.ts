import type { Row } from "../../lib/api";
import { intradayTimelineSample } from "../market/intradayTimelineSample";
import { noonRows } from "../market/noonPresentation";

/** The noon store and the session timeline can refresh independently. Only join
 * the same immutable noon recording, and never pick between duplicate slots. */
export function noonTimeline(date: string, snapshot: Row, view?: Row | null) {
  const samples = new Map<string, Row>();
  if (!snapshot?.snapshot_id || snapshot.date !== date || view?.date !== date)
    return samples;
  const seen = new Set<string>();
  for (const row of [...noonRows(view.snapshots), ...noonRows(view.anchors)]) {
    if (
      (row.date ?? row.trade_date) !== date ||
      !row.id ||
      typeof row.slot !== "string"
    )
      continue;
    if (seen.has(row.slot)) {
      samples.delete(row.slot);
      continue;
    }
    seen.add(row.slot);
    // Rotation detail is used only on the noon side of this page.
    samples.set(
      row.slot,
      row.slot === "noon" ? intradayTimelineSample(view, row) : row,
    );
  }
  const noon = samples.get("noon");
  if (
    noon?.id !== snapshot.snapshot_id ||
    noon?.collected_end_at !== snapshot.collected_end_at
  )
    samples.clear();
  return samples;
}

export function noonComparison(
  date: string,
  snapshot: Row,
  packet: Row | null,
) {
  const review = packet?.review;
  if (
    !snapshot?.snapshot_id ||
    !snapshot.content_sha256 ||
    snapshot.date !== date ||
    packet?.date !== date ||
    packet.snapshot_id !== snapshot.snapshot_id ||
    review?.snapshot_id !== snapshot.snapshot_id ||
    review.date !== date ||
    review.noon_sha256 !== snapshot.content_sha256
  )
    return null;
  return review as Row;
}
export function visibleNoonCodes(rows: Row[]) {
  return [
    ...new Set(
      rows.flatMap(({ instrument_id }) =>
        typeof instrument_id === "string" &&
        /^\d{6}\.(SH|SZ|BJ)$/.test(instrument_id)
          ? [instrument_id.slice(0, 6)]
          : [],
      ),
    ),
  ].join("\n");
}
