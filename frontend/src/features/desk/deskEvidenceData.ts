import { isCalendarDate } from "../../components/marketDate";
import { integer } from "../../lib/format";
import type {
  Detail,
  DeskFrame,
  DirectionIdentity,
  EventLink,
  Overview,
  Point,
} from "../market/IntradayMainline";
import type { Position } from "../market/ReviewFocus";
import type { CloseStocks } from "../market/ReviewStock";
import { samePoint, within, type At } from "./mainlineEvidence";
import type { SortDirection } from "./tableOrder";

export type EvidenceContext = {
  data: Overview;
  point: Point;
  topic: DeskFrame["topic"];
  inspect: (id: string, quote?: CloseStocks[string]) => void;
};

export function sameDirection(
  r: DirectionIdentity,
  s?: DirectionIdentity | Position | null,
) {
  return (
    !!r.round_id &&
    !!r.topic?.key &&
    s?.round_id === r.round_id &&
    s.topic?.key === r.topic.key
  );
}

// A complete frame receipt includes the observation time. Unlike older event
// stamps, a returned frame cannot omit it when the caller supplied it.
export const sameReceipt = (a: Point, b: Point) =>
  samePoint(a, b) && a.observed_at === b.observed_at;

export const isCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export const stockCount = (n: unknown) =>
  isCount(n) ? integer(n) + " 只" : "待核";

type Observation = NonNullable<Detail["direction"]["observation"]> & {
  at?: At;
};
export function observationAt(r: Detail["direction"], point: Point) {
  // Some archives also carry the observation's own point. Never substitute
  // a carried or future signal for a missing observation at the evidence cutoff.
  const value: Observation | undefined = r.observation;
  return value &&
    (value.at === undefined || (value.at && samePoint(value.at, point)))
    ? value
    : undefined;
}

export function coverageText(o?: Observation) {
  const [known, total] = o?.coverage ?? [];
  return isCount(known) && isCount(total) && known <= total
    ? integer(known) + " / " + integer(total)
    : "待核";
}

export const roundDefaults = {
  q: "",
  only: "all",
  order: "native",
  direction: "desc" as SortDirection,
  mp: 0,
  ap: 0,
  events: "all",
  ep: 0,
};
export type RoundSettings = typeof roundDefaults;

export function roundLink(row: DirectionIdentity, at: Point): EventLink {
  return {
    date: at.date,
    slot: at.slot,
    snapshotId: at.snapshot_id,
    topic: row.topic.key,
    round: row.round_id,
    kind: "evidence",
  };
}

// Opening a card while its total is loading can share the same pending GET.
export function roundPath(link: EventLink, s = roundDefaults, page = 0) {
  const params = new URLSearchParams({
    date: link.date,
    slot: link.slot,
    snapshot_id: link.snapshotId,
    topic: link.topic,
    page: String(page + 1),
    event_page: String(s.ep + 1),
    q: s.q,
    member_filter: s.only,
    sort_by: s.order,
    sort_direction: s.direction,
    event_filter: s.events,
  });
  if (link.round) params.set("round_id", link.round);
  return "/market/intraday/mainline/direction?" + params;
}

export function validRounds(d: Detail) {
  const round: (Detail["round"] & { round_id?: string }) | undefined = d.round;
  return (
    Array.isArray(d.rounds) &&
    d.rounds.every(
      (r) =>
        !!r?.id && isCalendarDate(r.last_date) && r.last_date <= d.point.date,
    ) &&
    (round?.round_id === undefined ||
      round.round_id === d.direction.round_id) &&
    d.rounds.some((r) => r.id === d.direction.round_id) &&
    new Set(d.rounds.map((r) => r.id)).size === d.rounds.length
  );
}
export function archiveMatches(
  d: Detail | null,
  row: DirectionIdentity,
  at: Point,
): d is Detail {
  return (
    !!d?.point &&
    !!d.direction &&
    sameReceipt(d.point, at) &&
    within(d.evidence_point, at) &&
    sameDirection(row, d.direction) &&
    validRounds(d) &&
    isCount(d.member_total)
  );
}

export type ChangeRow = NonNullable<Overview["comparison"]>["rows"][number];
export function previousPoint(c: Overview["comparison"], point: Point) {
  const prior = c?.point;
  return c?.state === "available" &&
    Array.isArray(c.rows) &&
    prior?.date === point.date &&
    prior.snapshot_id !== point.snapshot_id &&
    within(prior, point) &&
    Date.parse(prior.available_at!) < Date.parse(point.available_at!) &&
    (!point.observed_at ||
      Date.parse(prior.available_at!) <= Date.parse(point.observed_at))
    ? prior
    : null;
}

export function responseDelta(r: ChangeRow) {
  const counts = r.change?.independent_count;
  return isCount(counts?.previous) && isCount(counts?.current)
    ? counts.current - counts.previous
    : null;
}

export const eventBound = (e: Detail["events"][number], cutoff: Point) => {
  const proof: (typeof e.evidence & { at?: At }) | undefined = e.evidence;
  return (
    within(e.at, cutoff) &&
    (proof?.at === undefined || (!!proof.at && samePoint(proof.at, e.at)))
  );
};
