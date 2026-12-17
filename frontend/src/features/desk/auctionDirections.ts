import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { noonRows } from "../market/noonPresentation";
import {
  auctionGroupIdentity,
  isAuctionGeneralAttribute,
} from "../market/auctionExplorerPresentation";
import {
  auctionDistribution,
  highRatio,
  type Distribution,
} from "./auctionData";
import { byValue } from "./tableOrder";

export const responseLabels = {
  grouped: "成组高开",
  mixed: "高开未过半",
  single: "仅一只高开",
  none: "未见高开",
  missing: "报价待核",
} as const;
export type ResponseKey = keyof typeof responseLabels;

/** Describes breadth among known quotes only, independently of top-20 resonance. */
export function openingResponse(stats: Distribution): ResponseKey {
  if (!stats.count) return "missing";
  if (!stats.up) return "none";
  if (stats.up === 1) return "single";
  return stats.up * 2 > stats.count ? "grouped" : "mixed";
}

export type AuctionDirection = {
  key: string;
  group: Row;
  members: Set<string>;
  rows: Row[];
  stats: Distribution;
  response: ResponseKey;
  attribute: boolean;
};

const responseOrder = Object.keys(responseLabels);
export function compareDirections(a: AuctionDirection, b: AuctionDirection) {
  return (
    responseOrder.indexOf(a.response) - responseOrder.indexOf(b.response) ||
    b.stats.up - a.stats.up ||
    byValue(highRatio(a.stats), highRatio(b.stats), "desc") ||
    byValue(a.stats.median, b.stats.median, "desc") ||
    byValue(a.group.name, b.group.name, "asc") ||
    a.key.localeCompare(b.key)
  );
}

/** Legacy snapshots may pin the original generation in dated price facts only. */
function sameGeneration(payload: Row, packet: Row) {
  const previous = payload.previous_date;
  const context = payload.market_context;
  if (
    !isCalendarDate(payload.date) ||
    !isCalendarDate(previous) ||
    previous >= payload.date ||
    typeof packet.source_snapshot_id !== "string" ||
    !packet.source_snapshot_id.trim() ||
    !/^[0-9a-f]{64}$/.test(packet.source_sha256) ||
    (payload.previous_review?.date != null &&
      payload.previous_review.date !== previous)
  )
    return false;
  const review = payload.previous_review;
  const facts = [review?.payload, review?.background].filter(
    (item) => item?.mode === "previous_session_price_facts",
  );
  if (
    facts.some(
      (item) =>
        item.date !== previous ||
        item.source_snapshot_id !== packet.source_snapshot_id,
    )
  )
    return false;
  if (context == null) return facts.length > 0;
  return (
    context.source === "fuyao" &&
    context.source_snapshot_id === packet.source_snapshot_id &&
    isCalendarDate(context.data_end) &&
    context.data_end <= previous &&
    Number.isSafeInteger(context.known_at_ms) &&
    context.known_at_ms > 0 &&
    /(Z|[+-]\d\d:\d\d)$/.test(payload.collected_start_at) &&
    context.known_at_ms <= Date.parse(payload.collected_start_at)
  );
}

/** Build the preview, detail lists and the stock labels from the same dated
 * intersections. Never merge names, use current tags or count an ID twice. */
export function auctionDirections(
  payload: Row,
  rows: Row[],
  packet: Row | null,
) {
  if (
    !packet ||
    packet.version !== "auction-topic-summary-v1" ||
    packet.date !== payload.date ||
    !["observed_sample", "partial"].includes(packet.state) ||
    !sameGeneration(payload, packet) ||
    packet.coverage?.requested !== rows.length ||
    !Array.isArray(packet.groups) ||
    packet.groups.length > 1500
  )
    return null;
  const quotes = new Map(rows.map((r) => [r.instrument_id as string, r]));
  const groups = noonRows(packet.groups);
  const identity = (g: Row) => JSON.stringify([g.source, g.kind, g.topic_code]);
  const seen = new Set<string>(),
    duplicate = new Set<string>();
  for (const g of groups) {
    const key = identity(g);
    if (seen.has(key)) duplicate.add(key);
    seen.add(key);
  }
  const directions: AuctionDirection[] = [];
  const labels: Record<string, Row> = {};
  const focusIds = new Set<string>();
  for (const g of groups) {
    if (
      duplicate.has(identity(g)) ||
      g.source !== "fuyao" ||
      !["industry", "concept"].includes(g.kind) ||
      !/^\d{6}\.(TI|SH|SZ)$/.test(g.topic_code) ||
      typeof g.name !== "string" ||
      !g.name.trim() ||
      g.name.length > 256 ||
      g.source_snapshot_id !== packet.source_snapshot_id ||
      g.source_sha256 !== packet.source_sha256 ||
      !isCalendarDate(g.members_observed_date) ||
      g.members_observed_date > payload.previous_date ||
      !Array.isArray(g.instrument_ids) ||
      !g.instrument_ids.length ||
      g.instrument_ids.length > 100
    )
      continue;
    const members = new Set<string>(g.instrument_ids);
    if (
      members.size !== g.sample_count ||
      [...members].some((id) => !quotes.has(id))
    )
      continue;
    const selected = [...members].map((id) => quotes.get(id)!);
    const stats = auctionDistribution(selected);
    const group = {
      ...g,
      instrument_ids: [...members],
      members_complete: g.members_complete === true,
      valid_count: stats.count,
      missing_count: stats.missing,
      average_auction_pct: stats.avg,
    };
    const attribute = isAuctionGeneralAttribute(g);
    directions.push({
      key: auctionGroupIdentity(g),
      group,
      members,
      rows: selected,
      stats,
      response: openingResponse(stats),
      attribute,
    });
    const field = g.kind === "industry" ? "industries" : "topics";
    const tag = {
      source: g.source,
      topic_code: g.topic_code,
      kind: g.kind,
      name: g.name,
      members_observed_date: g.members_observed_date,
    };
    for (const id of members) {
      if (!attribute) focusIds.add(id);
      labels[id] ??= { industries: [], topics: [] };
      labels[id][field].push(tag);
    }
  }
  if (!directions.length) return null;
  directions.sort(compareDirections);
  for (const entry of Object.values(labels)) {
    entry.topics.sort(
      (a: Row, b: Row) =>
        Number(isAuctionGeneralAttribute(a)) -
        Number(isAuctionGeneralAttribute(b)),
    );
  }
  const rejected =
    packet.groups.length -
    directions.length +
    (packet.coverage?.rejected_groups || 0);
  const classified = Object.keys(labels).length;
  const view: Row = {
    ...packet,
    coverage: {
      ...packet.coverage,
      classified,
      unclassified: rows.length - classified,
      groups: directions.length,
      rejected_groups: rejected,
    },
    groups: directions.map((r) => r.group),
    stock_classifications: labels,
  };
  const focus = directions.filter((d) => !d.attribute);
  const hasQuotes = focus.some((d) => d.stats.count > 0);
  const count = (key: ResponseKey) =>
    hasQuotes ? focus.filter((d) => d.response === key).length : null;
  return {
    directions,
    classified,
    focusCount: focus.length,
    focusClassified: focusIds.size,
    focusDates: [
      ...new Set<string>(focus.map((d) => d.group.members_observed_date)),
    ].sort(),
    rejected,
    view,
    grouped: count("grouped"),
    single: count("single"),
  };
}

export type AuctionDirections = NonNullable<
  ReturnType<typeof auctionDirections>
>;

/** Keep the selected membership visible in a compact stock row. The shared
 * tag renderer groups labels by name, so disambiguate actual name collisions. */
export function auctionTags(entry?: Row, preferred?: Row) {
  if (!entry) return;
  const display = (tags: Row[]) => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const tag of tags) {
      if (seen.has(tag.name)) duplicates.add(tag.name);
      seen.add(tag.name);
    }
    const items: Row[] = tags.map((tag) =>
      duplicates.has(tag.name)
        ? { ...tag, name: tag.name + " · " + tag.topic_code }
        : tag,
    );
    if (preferred) {
      const index = items.findIndex(
        (tag) =>
          tag.source === preferred.source &&
          tag.kind === preferred.kind &&
          tag.topic_code === preferred.topic_code,
      );
      if (index > 0) items.unshift(...items.splice(index, 1));
    }
    return items;
  };
  return {
    industries: display(entry.industries),
    topics: display(entry.topics),
  };
}

export function directionHint(topics: AuctionDirections | null) {
  if (!topics) return "成员待核";
  if (!topics.focusClassified) return "仅有通用属性";
  return topics.grouped == null
    ? "方向报价待核"
    : "成组高开 " + topics.grouped + " 组";
}

/** The existing top-20 result is auxiliary. Reject a different or ambiguous
 * cohort without taking the independent distribution off the page. */
export function directionResonance(
  topics: AuctionDirections,
  packet: Row | null,
  previous: string,
) {
  const evidence = new Map<string, Row>();
  if (
    !packet ||
    packet.version !== "auction-resonance-v1" ||
    packet.date !== topics.view.date ||
    packet.previous_date !== previous ||
    !["observed_sample", "partial"].includes(packet.state) ||
    packet.source_snapshot_id !== topics.view.source_snapshot_id ||
    packet.source_sha256 !== topics.view.source_sha256 ||
    packet.coverage?.requested !== topics.view.coverage.requested ||
    !Array.isArray(packet.groups) ||
    packet.groups.length > 1500
  )
    return evidence;
  const directions = new Map(topics.directions.map((d) => [d.key, d]));
  const seen = new Set<string>();
  for (const group of noonRows(packet.groups)) {
    const key = auctionGroupIdentity(group);
    const direction = directions.get(key);
    if (!direction) continue;
    if (seen.has(key)) {
      evidence.delete(key);
      continue;
    }
    seen.add(key);
    const { members, stats } = direction;
    const ids = group.instrument_ids;
    if (
      members.size < 3 ||
      !stats.count ||
      group.sample_count !== members.size ||
      group.valid_count !== stats.count ||
      !Array.isArray(ids) ||
      ids.length !== members.size ||
      new Set(ids).size !== members.size ||
      ids.some((id) => !members.has(id))
    )
      continue;
    evidence.set(key, group);
  }
  return evidence;
}

/** Show both types and reserve a place for an isolated high open, if any. */
export function directionPreview(
  directions: AuctionDirection[],
  quick: boolean,
) {
  const focus = directions.filter((d) => !d.attribute);
  const selected = new Set<AuctionDirection>();
  for (const kind of ["industry", "concept"]) {
    for (const d of focus
      .filter((d) => d.group.kind === kind)
      .slice(0, quick ? 1 : 2))
      selected.add(d);
  }
  const single = focus.find((d) => d.response === "single");
  if (single) selected.add(single);
  for (const d of focus) {
    if (selected.size >= (quick ? 3 : 5)) break;
    selected.add(d);
  }
  return focus.filter((d) => selected.has(d));
}
