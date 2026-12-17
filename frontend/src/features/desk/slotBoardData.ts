import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import type { Overview, Point } from "../market/IntradayMainline";
import { rotationCellChange } from "../market/intradayRotation";
import { finite } from "./deskData";
import { noonRows } from "../market/noonPresentation";
import { ownFrame } from "./timeEvidence";
import { samePoint } from "./mainlineEvidence";
import { previousPoint } from "./deskEvidenceData";
import { stages, type Stage } from "./navigation";
import { conceptLeaders } from "./pulseData";

export type MemberPool = "all" | "sealed" | "broken";
export type MemberFilter = {
  pool: MemberPool;
  query: string;
  board: string;
  page: number;
  sort: string;
  direction: "asc" | "desc";
};
export const memberLimit = 10;
const volume = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const validDate = (s: Row, day: string, slot: string) =>
  isCalendarDate(day) &&
  (s.date ?? s.trade_date) === day &&
  (s.trade_date == null || s.trade_date === day) &&
  s.slot === slot &&
  !!s.id &&
  typeof s.collected_end_at === "string" &&
  s.collected_end_at.startsWith(day + "T") &&
  Number.isFinite(Date.parse(s.collected_end_at));

// Ranking, rotation and a click into members must agree on which quote
// belongs to a frame. A retained empty set cannot fall back to another list.
function ownsQuote(r: Row, snapshot: Row) {
  return (
    /^\d{6}\.TI$/.test(r.instrument_id) &&
    ownFrame(r, snapshot) &&
    (!r.quote_source || r.quote_source === "fuyao") &&
    (!r.currency || r.currency === "CNY")
  );
}
export function checkedSectorRows(snapshot: Row) {
  const quotes = new Map<string, Row | null>();
  for (const r of noonRows(snapshot.rotation_sectors ?? snapshot.sectors)) {
    quotes.set(r.instrument_id, quotes.has(r.instrument_id) ? null : r);
  }
  return [...quotes.values()].filter(
    (r): r is Row => !!r && ownsQuote(r, snapshot),
  );
}

function uniqueSector(snapshot: Row, code: string) {
  const list = snapshot.rotation_sectors ?? snapshot.sectors;
  if (!Array.isArray(list)) return;
  const matches = list.filter((r: Row) => r?.instrument_id === code);
  if (matches.length === 1 && ownsQuote(matches[0], snapshot))
    return matches[0] as Row;
}

/** Identity of the member read. Membership may be missing even if the price is known. */
export function sectorAt(snapshot: Row | null | undefined, code: string) {
  const day = snapshot?.date ?? snapshot?.trade_date;
  const slot = snapshot?.slot;
  if (
    !snapshot ||
    !validDate(snapshot, day, slot) ||
    !/^\d{6}\.TI$/.test(code) ||
    !stages.includes(slot) ||
    slot === "auction" ||
    slot === "close" ||
    !(slot === "noon" ? /^noon_[a-f0-9]{32}$/ : /^intraday_[a-f0-9]{32}$/).test(
      snapshot.id,
    )
  )
    return;
  const q = uniqueSector(snapshot, code);
  if (
    !q ||
    !["industry", "concept"].includes(q.kind) ||
    q.quote_source !== "fuyao" ||
    q.quote_basis !== "provider_index" ||
    q.price_basis !== "none" ||
    q.currency !== "CNY"
  )
    return;
  return {
    date: day as string,
    slot: slot as string,
    snapshot_id: snapshot.id as string,
    topic_code: code,
    quote: q,
    observed_at: snapshot.collected_end_at as string,
  };
}
export type SectorAt = NonNullable<ReturnType<typeof sectorAt>>;

export function slotMemberPath(selection: SectorAt, filters: MemberFilter) {
  const { date, slot, snapshot_id, topic_code } = selection;
  const { board, page, sort, direction, query, pool } = filters;
  const args = new URLSearchParams({
    date,
    slot,
    snapshot_id,
    topic_code,
    board,
    page: String(page),
    limit: String(memberLimit),
    sort,
    direction,
  });
  if (query) args.set("query", query);
  if (pool !== "all") args.set("pool", pool);
  return "/market/intraday/members?" + args;
}
export function confirmedMembers(
  selection: SectorAt,
  filters: MemberFilter,
  packet: Row | null,
) {
  if (
    !packet ||
    packet.date !== selection.date ||
    packet.slot !== selection.slot ||
    packet.snapshot_id !== selection.snapshot_id ||
    packet.topic_code !== selection.topic_code ||
    packet.board !== filters.board ||
    packet.sort !== filters.sort ||
    packet.direction !== filters.direction ||
    (packet.query ?? "") !== filters.query ||
    (packet.pool ?? "all") !== filters.pool ||
    packet.limit !== memberLimit ||
    packet.page !== filters.page ||
    !Array.isArray(packet.items)
  )
    return null;
  if (packet.state === "unknown" || packet.state === "missing") return packet;
  if (
    !["available", "partial"].includes(packet.state) ||
    (filters.pool !== "all" && packet.pool_state == null) ||
    (packet.pool_state != null &&
      (!["observed", "partial", "unknown"].includes(packet.pool_state) ||
        (packet.pool_state === "unknown" && packet.matched !== 0))) ||
    !volume(packet.quote_coverage?.valid) ||
    packet.quote_coverage.valid > packet.total ||
    packet.quote_coverage.total !== packet.total ||
    (packet.state === "available" &&
      (packet.members_complete !== true ||
        packet.quote_coverage.valid !== packet.total)) ||
    (packet.membership_as_of != null &&
      (!isCalendarDate(packet.membership_as_of) ||
        packet.membership_as_of > selection.date)) ||
    (packet.membership_source &&
      packet.membership_source !== selection.quote.quote_source) ||
    (selection.quote.member_reference_sha256 &&
      packet.member_reference_sha256 &&
      selection.quote.member_reference_sha256 !==
        packet.member_reference_sha256) ||
    (packet.members_complete === true &&
      selection.quote.member_list_complete === true &&
      volume(selection.quote.member_count) &&
      packet.total !== selection.quote.member_count) ||
    !volume(packet.total) ||
    !volume(packet.matched) ||
    packet.matched > packet.total ||
    packet.pages !== Math.max(1, Math.ceil(packet.matched / memberLimit)) ||
    packet.items.length !==
      Math.min(
        memberLimit,
        Math.max(0, packet.matched - (filters.page - 1) * memberLimit),
      ) ||
    packet.items.some(
      (r: Row) =>
        (filters.board !== "all" && r?.board !== filters.board) ||
        !/^\d{6}\.(SH|SZ|BJ)$/.test(r?.instrument_id) ||
        (filters.pool !== "all" &&
          (r.limit_up_state !== filters.pool || r.quote_available !== true)),
    ) ||
    new Set(packet.items.map((r: Row) => r.instrument_id)).size !==
      packet.items.length
  )
    return null;
  return packet;
}

export function sectorSeals(q: Row) {
  const n = q.limit_up_count;
  if (!volume(n) || (volume(q.member_count) && n > q.member_count)) return null;
  if (
    q.limit_up_count_state === "observed" &&
    q.member_list_complete === true &&
    volume(q.member_count) &&
    q.member_count > 0
  )
    return { n, partial: false };
  if (q.limit_up_count_state === "partial" && n > 0)
    return { n, partial: true };
  return null;
}

export function sectorRows(
  day: string,
  slot: string,
  samples: Map<string, Row>,
) {
  const current = samples.get(slot);
  const index = stages.indexOf(slot as Stage);
  if (!current || index < 1 || !validDate(current, day, slot)) return [];
  const priorKey =
    slot === "1000" &&
    current.summary?.comparison_slot === "0935" &&
    !samples.has("0945")
      ? "0935"
      : stages[index - 1];
  const previous = samples.get(priorKey);
  const usable =
    previous &&
    validDate(previous, day, priorKey) &&
    Date.parse(previous.collected_end_at) <=
      Date.parse(current.collected_end_at)
      ? previous
      : undefined;
  return conceptLeaders(
    { rotation_sectors: checkedSectorRows(current) },
    5,
  ).map((row, i) => {
    const prior = usable && uniqueSector(usable, row.instrument_id);
    const move = rotationCellChange({
      current: row,
      previous: prior,
      snapshot: current,
      previousSnapshot: usable,
      slot,
      previousSlot: priorKey,
    });
    return {
      row,
      rank: i + 1,
      move,
      seals: sectorSeals(row),
      priorKey,
      canOpen: !!sectorAt(current, row.instrument_id),
    };
  });
}

/** A change belongs to a single retained round. The same label or code alone
 * does not establish that two frames used the same observation. */
export function directionReadings(data: Overview, point: Point) {
  if (!data.point || !samePoint(data.point, point) || data.date !== point.date)
    return [];
  const comparison = data.comparison;
  const earlier = previousPoint(comparison, point);
  return data.items.map((item) => {
    const o = item.observation;
    const stamp = o?.at ?? item.last_evidence;
    const sampled = o && stamp && samePoint(stamp, point) ? o : undefined;
    const n =
      Array.isArray(sampled?.independent) &&
      new Set(sampled.independent).size === sampled.independent.length
        ? sampled.independent.length
        : null;
    const matches =
      comparison && earlier
        ? comparison.rows.filter(
            (r) =>
              r.round_id === item.round_id &&
              r.topic.key === item.topic.key &&
              r.topic.code === item.topic.code &&
              r.topic.source === item.topic.source &&
              r.topic.kind === item.topic.kind &&
              r.is_priority,
          )
        : [];
    const movement =
      matches.length === 1 ? matches[0].change?.independent_count : null;
    const delta =
      movement &&
      volume(movement.previous) &&
      movement.current === n &&
      n !== null
        ? n - movement.previous
        : null;
    const excess = finite(sampled?.median_excess)
      ? sampled.median_excess
      : null;
    const sealed =
      volume(sampled?.sealed_count) && n !== null && sampled.sealed_count <= n
        ? sampled.sealed_count
        : null;
    const isRole = (
      position?: { round_id: string; topic: { key: string } } | null,
    ) =>
      position?.round_id === item.round_id &&
      position.topic.key === item.topic.key;
    const role = isRole(data.focus?.primary)
      ? "主观察"
      : isRole(data.focus?.challenger)
        ? "挑战者"
        : "原榜方向";
    const coverage = sampled?.coverage;
    return {
      item,
      role,
      n,
      delta,
      excess,
      sealed,
      coverage:
        coverage &&
        volume(coverage[0]) &&
        volume(coverage[1]) &&
        coverage[0] <= coverage[1]
          ? coverage
          : null,
    };
  });
}

export type ResponseReading = ReturnType<typeof directionReadings>[number];

/** A mainline response is a separate event. Mark the intersection by exact symbol
 * only when the frame, source, topic and membership date agree. */
export function memberResponses(
  selection: SectorAt,
  packet: Row | null,
  direction?: ResponseReading,
) {
  if (!direction || direction.n === null || !packet || !packet.membership_as_of)
    return;
  const { item } = direction;
  const { topic, observation } = item;
  const stamp = observation?.at ?? item.last_evidence;
  if (
    !observation ||
    !stamp ||
    stamp.snapshot_id !== selection.snapshot_id ||
    stamp.date !== selection.date ||
    stamp.slot !== selection.slot ||
    stamp.observed_at !== selection.observed_at ||
    topic.source !== selection.quote.quote_source ||
    topic.source !== packet.membership_source ||
    topic.key !== [topic.source, topic.kind, topic.code].join(":") ||
    topic.kind !== selection.quote.kind ||
    topic.code !== selection.topic_code ||
    topic.membership_date !== packet.membership_as_of ||
    !Array.isArray(observation.independent) ||
    observation.independent.some((id) => !/^\d{6}\.(SH|SZ|BJ)$/.test(id)) ||
    observation.coverage?.[1] !== packet.total ||
    direction.n > packet.total
  )
    return;
  return new Set(observation.independent);
}
