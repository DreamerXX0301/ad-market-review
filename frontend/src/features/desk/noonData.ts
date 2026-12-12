import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { intradayTimelineSample } from "../market/intradayTimelineSample";
import { noonLadderCopy } from "../market/noonCopyPresentation";
import { noonNumber, noonRows } from "../market/noonPresentation";
import { noonConfirmedHeight } from "../market/noonWorkbenchPresentation";
import { stages, type Stage } from "./navigation";
import { sectorAt } from "./slotBoardData";

const noonIndex = stages.indexOf("noon");
const captureStages = stages.slice(0, noonIndex + 1);

function stamp(day: string, value: unknown) {
  return typeof value === "string" && value.startsWith(day + "T")
    ? Date.parse(value)
    : NaN;
}

/** The noon store and the session timeline can refresh independently. Only join
 * the same immutable noon recording, and never pick between duplicate slots. */
export function noonTimeline(date: string, snapshot: Row, view?: Row | null) {
  const samples = new Map<string, Row>();
  const cutoff = stamp(date, snapshot?.collected_end_at);
  if (
    !isCalendarDate(date) ||
    !snapshot?.snapshot_id ||
    snapshot.date !== date ||
    view?.date !== date ||
    !Number.isFinite(cutoff)
  )
    return samples;
  const seen = new Set<string>();
  for (const row of [...noonRows(view.snapshots), ...noonRows(view.anchors)]) {
    if ((row.date ?? row.trade_date) !== date || !stages.includes(row.slot))
      continue;
    if (seen.has(row.slot)) {
      samples.delete(row.slot);
      continue;
    }
    seen.add(row.slot);
    const at = stamp(date, row.collected_end_at);
    const onTime = captureStages.includes(row.slot)
      ? at <= cutoff
      : at > cutoff;
    if (
      !row.id ||
      (row.trade_date != null && row.trade_date !== date) ||
      !Number.isFinite(at) ||
      !onTime
    )
      continue;
    samples.set(row.slot, row);
  }
  const noon = samples.get("noon");
  if (
    noon?.id !== snapshot.snapshot_id ||
    noon?.collected_end_at !== snapshot.collected_end_at ||
    (noon?.content_sha256 && noon.content_sha256 !== snapshot.content_sha256)
  ) {
    samples.clear();
    return samples;
  }
  // The rotation view needs all actual predecessors, up to and including noon.
  for (const key of captureStages) {
    const row = samples.get(key);
    if (
      row &&
      Array.isArray(row.rotation_rows) &&
      row.rotation_rows.every(Array.isArray)
    )
      samples.set(key, intradayTimelineSample(view, row));
  }
  return samples;
}

export function noonCapture(samples: Map<string, Row>) {
  return new Map(
    [...samples].filter(([slot]) => captureStages.includes(slot as Stage)),
  );
}

export function afternoonSlots(samples: Map<string, Row>) {
  return stages.slice(noonIndex + 1, -1).filter((slot) => {
    const row = samples.get(slot);
    return row?.slot === slot && !!row.id && !!row.market_pulse;
  });
}

export function noonComparison(
  date: string,
  snapshot: Row,
  packet: Row | null,
) {
  const review = packet?.review;
  if (
    !isCalendarDate(date) ||
    !snapshot?.snapshot_id ||
    !snapshot.content_sha256 ||
    snapshot.date !== date ||
    packet?.date !== date ||
    packet.snapshot_id !== snapshot.snapshot_id ||
    (packet.state != null &&
      !["available", "partial"].includes(packet.state)) ||
    review?.snapshot_id !== snapshot.snapshot_id ||
    review.date !== date ||
    (review.state != null &&
      !["available", "partial"].includes(review.state)) ||
    review.noon_sha256 !== snapshot.content_sha256 ||
    (review.version != null && review.version !== "noon-close-v1") ||
    (review.noon_collected_end_at != null &&
      review.noon_collected_end_at !== snapshot.collected_end_at)
  )
    return null;
  return review as Row;
}
export const visibleNoonCodes = noonLadderCopy;

export function noonCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function noonPercentage(value: unknown) {
  const n = noonNumber(value);
  return n != null && n >= 0 && n <= 100 ? n : null;
}

export function noonScore(temp?: Row) {
  return temp?.version === "noon-temperature-v1" && temp.state === "available"
    ? noonPercentage(temp.score)
    : null;
}

/** The all-market proportion includes flat quotes. The separate temperature
 * component has its own frozen denominator and must not use this ratio. */
export function noonUpShare(b?: Row) {
  const up = noonCount(b?.up),
    flat = noonCount(b?.flat),
    down = noonCount(b?.down),
    valid = noonCount(b?.valid);
  return up != null &&
    flat != null &&
    down != null &&
    valid &&
    up + flat + down === valid
    ? (up / valid) * 100
    : null;
}

export function noonHeight(row: Row) {
  const { continue_day_cnt: days, board_count: boards } = row;
  if (days != null && boards != null && days !== boards) return null;
  return noonConfirmedHeight(days ?? boards);
}

export function ladderGroups(rows: Row[]) {
  const groups = new Map<number | null, Row[]>();
  for (const row of rows) {
    const height = noonHeight(row);
    if (!groups.has(height)) groups.set(height, []);
    groups.get(height)!.push(row);
  }
  return [...groups]
    .sort(([a], [b]) => (b ?? 0) - (a ?? 0))
    .map(([height, items]) => ({
      key: height == null ? "unknown" : String(height),
      label:
        height == null ? "高度待核" : height === 1 ? "首板" : height + " 板",
      items,
    }));
}

export function priorGroups(feedback?: Row) {
  return noonRows(feedback?.groups)
    .filter(
      (g) =>
        g.key !== "height_unknown" || g.count !== 0 || noonRows(g.items).length,
    )
    .sort(
      (a, b) =>
        (noonConfirmedHeight(b.board_count) ?? 0) -
        (noonConfirmedHeight(a.board_count) ?? 0),
    );
}

export function priorTheme(row: Row, day: string, prior?: string) {
  if (typeof row.theme_text !== "string" || !row.theme_text.trim()) return null;
  const date = row.theme_date;
  if (date && (!isCalendarDate(date) || date > day)) return null;
  const label =
    date && date === prior && date < day
      ? row.theme_source === "previous_session_pool"
        ? "昨日来源"
        : row.theme_source === "previous_manual"
          ? "昨日人工"
          : null
      : date === day && row.theme_source === "current_noon_pool"
        ? "午间来源"
        : null;
  return { text: row.theme_text as string, label: label || "来源待核", date };
}

const stockKinds = new Set([
  "negative_feedback",
  "prior_ladder",
  "prior_watch",
]);

/** A rule observation names an object by source code. Its prose is evidence,
 * never a lookup key for another security or a missing price. */
export function noonSubject(line: Row, workbench: Row, day: string) {
  const code = line.object;
  if (typeof code !== "string") return null;
  const directions = workbench.directions;
  if (line.kind === "sector") {
    if (!/^\d{6}\.(TI|SH|SZ)$/.test(code)) return null;
    const found = [
      ...noonRows(directions?.current_leaders),
      ...noonRows(directions?.current_laggards),
    ].filter((r) => r.instrument_id === code);
    const row = found[0];
    return found.length === 1 &&
      (!row.topic_code || row.topic_code === code) &&
      ["industry", "concept"].includes(row.kind)
      ? row
      : null;
  }
  if (!stockKinds.has(line.kind) || !/^\d{6}\.(SH|SZ|BJ)$/.test(code))
    return null;
  const watched = line.kind === "prior_watch";
  const prior = watched
    ? directions?.previous_date
    : workbench.previous_feedback?.date;
  if (!isCalendarDate(prior) || prior >= day) return null;
  const rows = watched
    ? noonRows(directions?.watched).flatMap((group) => noonRows(group.items))
    : noonRows(workbench.previous_feedback?.items);
  const found = rows.filter((r) => r.instrument_id === code);
  return found.length === 1 ? found[0] : null;
}

export function noonSectorCode(sample: Row | undefined, sector: Row | null) {
  if (!sector || sample?.slot !== "noon" || !sample.id) return null;
  const code = sector.instrument_id;
  const at = sectorAt(sample, code);
  return at &&
    at.quote.kind === sector.kind &&
    (!sector.source || at.quote.quote_source === sector.source) &&
    (!sector.topic_code || sector.topic_code === code)
    ? at.topic_code
    : null;
}

/** Keep the original rule, object, and both texts together. A manual note,
 * another rule revision, or a same-name sector cannot supply the outcome. */
export function noonObjective(
  line: Row,
  subject: Row | null,
  workbench: Row,
  review?: Row | null,
) {
  if (
    !subject ||
    !workbench.version ||
    !review ||
    !line.condition ||
    !line.evidence
  )
    return null;
  const sector = line.kind === "sector";
  const code = subject.instrument_id;
  if (!code || code !== line.object) return null;
  const records = noonRows(review.observations).filter(
    (r) =>
      r.rule_version === workbench.version &&
      r.text === line.condition &&
      r.evidence === line.evidence &&
      (sector
        ? r.kind === "sector" && r.sector_code === code
        : r.kind === "stock" &&
          r.instrument_ids?.length === 1 &&
          r.instrument_ids[0] === code),
  );
  if (records.length !== 1) return null;
  const rows = noonRows(records[0].objective);
  const result: Row | undefined = sector
    ? records[0].sector_objective
    : rows.length === 1
      ? rows[0]
      : undefined;
  if (
    !result ||
    (result.noon_price != null &&
      subject.latest_price != null &&
      result.noon_price !== subject.latest_price)
  )
    return null;
  if (!sector) return result.instrument_id === code ? result : null;
  return result.topic_code === code &&
    result.kind === subject.kind &&
    result.source === "fuyao" &&
    (!subject.source || subject.source === result.source)
    ? result
    : null;
}

export function noonClosePage(
  packet: Row | null,
  reviewId: string,
  transition: string,
  sort: string,
  direction: string,
) {
  if (
    !reviewId ||
    packet?.review_id !== reviewId ||
    packet.sort !== sort ||
    packet.direction !== direction ||
    (packet.available_fields != null &&
      !Array.isArray(packet.available_fields)) ||
    (packet.next_cursor != null && typeof packet.next_cursor !== "string") ||
    !Array.isArray(packet.items) ||
    noonCount(packet.total) == null ||
    packet.items.length > packet.total ||
    new Set(packet.items.map((r: Row) => r?.instrument_id)).size !==
      packet.items.length ||
    packet.items.some(
      (row: Row) =>
        !row ||
        !/^\d{6}\.(SH|SZ|BJ)$/.test(row.instrument_id) ||
        !(
          row.transition === transition ||
          (Array.isArray(row.transition_flags) &&
            row.transition_flags.includes(transition))
        ),
    )
  )
    return null;
  return packet;
}
