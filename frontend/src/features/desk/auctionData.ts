import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { noonRows } from "../market/noonPresentation";
import { auctionNumber } from "../market/auctionPresentation";
import { auctionPreviousHeight } from "../market/auctionHeightPresentation";
import { auctionStockEvent } from "../market/auctionStockBadgePresentation";

const previousEvents = { limit_up: "涨停", limit_break: "炸板" };
type EventKey = keyof typeof previousEvents;
export const openings = {
  up: "高开",
  flat: "平开",
  down: "低开",
  missing: "无价",
} as const;
export type Opening = keyof typeof openings;
export const openingKeys = Object.keys(openings) as Opening[];
export type AuctionFilter = {
  level?: string;
  opening?: Opening;
  topic?: string;
  group?: string;
  query?: string;
};
export const feedbackLabels: Record<string, string> = {
  limit_up_open: "涨停开参考",
  repair: "炸板后高开",
  weaken: "涨停后低开",
  continuation: "涨停后高开",
  weak_continuation: "炸板后低开",
  flat_limit_up: "涨停后平开",
  flat_limit_break: "炸板后平开",
  event_conflict: "事件冲突",
  unknown_quote: "未知报价",
  unknown_event: "前日事件未知",
};

function change(row: Row) {
  return row.state === "observed" && (auctionNumber(row.auction_price) ?? 0) > 0
    ? auctionNumber(row.auction_pct)
    : null;
}

/** Reconcile every feedback row, including stocks with no event or no price.
 * Keep price, amount and coverage on the original quote, never on a group copy. */
function feedbackIndex(payload: Row, rows: Row[], feedback: Row | null) {
  const day = payload.previous_date;
  if (
    !feedback ||
    !isCalendarDate(payload.date) ||
    !isCalendarDate(day) ||
    day >= payload.date ||
    payload.previous_review?.date !== day ||
    feedback.date !== payload.date ||
    feedback.previous_date !== day ||
    feedback.version !== "auction-feedback-v1" ||
    feedback.coverage?.requested !== rows.length ||
    !rows.length
  )
    return null;
  const byStock = new Map<string, Row>();
  const quotes = new Map(rows.map((r) => [r.instrument_id, r]));
  if (quotes.size !== rows.length) return null;
  for (const group of noonRows(feedback.groups)) {
    const items = noonRows(group.items);
    if (group.count != null && group.count !== items.length) return null;
    if (
      group.key === "limit_up_open" &&
      items.length &&
      !["reference", "observed"].includes(group.state)
    )
      return null;
    for (const item of items) {
      const id = item.instrument_id;
      const quote = quotes.get(id);
      if (!quote || byStock.has(id)) return null;
      const pct = change(quote);
      if (
        (item.auction_pct ?? null) !== pct ||
        (item.auction_price ?? null) !==
          (pct == null ? null : quote.auction_price)
      )
        return null;
      byStock.set(id, { ...item, feedback_key: group.key });
    }
  }
  return byStock.size === quotes.size ? byStock : null;
}

function withEvent(row: Row, item?: Row): Row {
  const state = item?.previous_state ?? "unknown";
  const candidate = {
    ...row,
    previous_state: state,
    previous_board_count: item?.previous_board_count,
  };
  const known =
    Object.hasOwn(previousEvents, state) &&
    auctionStockEvent(candidate) != null;
  const height =
    known && state === "limit_up" ? auctionPreviousHeight(candidate) : null;
  return {
    ...row,
    previous_state: known
      ? state
      : state === "conflict"
        ? "conflict"
        : "unknown",
    previous_board_count:
      row.previous_board_count != null && row.previous_board_count !== height
        ? null
        : height,
    event: known ? previousEvents[state as EventKey] : null,
    feedback_key: item?.feedback_key,
    opening_reference: item?.opening_reference,
  };
}

/** All groups must reconcile before the strict event subset can be selected. */
export function auctionEvents(
  payload: Row,
  rows: Row[],
  feedback: Row | null,
  scope: "events" | "frozen" = "events",
) {
  const index = feedbackIndex(payload, rows, feedback);
  if (!index) return null;
  const frozen = rows.map((row) =>
    withEvent(row, index.get(row.instrument_id)),
  );
  return scope === "events" ? frozen.filter((row) => row.event) : frozen;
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

export function auctionStats(rows: Row[]) {
  const values = rows
    .map(change)
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);
  const n = values.length;
  return {
    count: n,
    avg: n ? values.reduce((sum, x) => sum + x, 0) / n : null,
    median: n ? values[(n - 1) >> 1] / 2 + values[n >> 1] / 2 : null,
  };
}

export function auctionOpening(row: Row): Opening {
  const value = change(row);
  return value == null
    ? "missing"
    : value > 0
      ? "up"
      : value < 0
        ? "down"
        : "flat";
}

export function auctionDistribution(rows: Row[]) {
  const counts = { up: 0, flat: 0, down: 0, missing: 0 };
  for (const row of rows) counts[auctionOpening(row)]++;
  return { ...auctionStats(rows), ...counts, total: rows.length };
}
export type Distribution = ReturnType<typeof auctionDistribution>;

export function openingCount(stats: Distribution, key: Opening) {
  return key !== "missing" && !stats.count ? "—" : stats[key];
}

export const highRatio = (stats: Distribution) =>
  stats.count ? stats.up / stats.count : null;

export function highShare(stats: Distribution) {
  const ratio = highRatio(stats);
  return ratio == null ? "—" : num(100 * ratio, 1) + "%";
}

export function levelKey(row: Row) {
  if (row.previous_state === "limit_up")
    return String(auctionPreviousHeight(row) ?? "unverified");
  if (row.previous_state === "limit_break") return "limit_break";
  return row.previous_state === "conflict" ? "conflict" : "unknown";
}

const levels: Record<string, string> = {
  events: "昨日事件股",
  limit_up: "昨日涨停",
  "5+": "五板及以上",
  other: "其他 / 未核验",
  "1": "首板",
  unverified: "涨停 · 板高待核",
  limit_break: "炸板",
  conflict: "事件冲突",
  unknown: "事件待核",
};
export const levelLabel = (key: string) => levels[key] ?? key + "板";

export function filterAuctionRows(
  rows: Row[],
  filter: AuctionFilter,
  members?: ReadonlySet<string>,
) {
  const match = makeFuzzyMatcher(filter.query || "");
  return rows.filter((row) => {
    if (filter.topic && !members?.has(row.instrument_id)) return false;
    if (filter.group && row.feedback_key !== filter.group) return false;
    if (filter.opening && auctionOpening(row) !== filter.opening) return false;
    if (!match(row.name, row.instrument_id)) return false;
    switch (filter.level) {
      case undefined:
      case "":
        return true;
      case "events":
        return !!row.event;
      case "limit_up":
        return row.previous_state === "limit_up";
      case "5+":
        return (auctionPreviousHeight(row) ?? 0) >= 5;
      case "other":
        return auctionPreviousHeight(row) == null;
      default:
        return levelKey(row) === filter.level;
    }
  });
}

function ladder(rows: Row[]) {
  const heights = [
    ...new Set(
      rows.map(auctionPreviousHeight).filter((n): n is number => n != null),
    ),
  ];
  const keys = [
    ...heights.sort((a, b) => b - a).map(String),
    "unverified",
    "limit_break",
    "conflict",
    "unknown",
  ];
  return keys.flatMap((key) => {
    const items = filterAuctionRows(rows, { level: key });
    return items.length
      ? [
          {
            key,
            label: levelLabel(key),
            rows: items,
            stats: auctionDistribution(items),
          },
        ]
      : [];
  });
}

// The shared review may also carry later suspension evidence. Only pass facts
// available to the auction, even to the nested member explorer.
function frozenQuote(row: Row): Row {
  const pct = change(row);
  const priced = pct != null;
  const measured =
    priced &&
    row.unit_check?.state === "verified" &&
    (auctionNumber(row.auction_amount) ?? -1) >= 0 &&
    (auctionNumber(row.auction_volume) ?? -1) >= 0;
  return {
    instrument_id: row.instrument_id,
    name: row.name,
    reasons: row.reasons,
    board: row.board,
    board_label: row.board_label,
    board_scope: row.board_scope,
    board_reason: row.board_reason,
    previous_state: row.previous_state,
    previous_board_count: row.previous_board_count,
    event: row.event,
    feedback_key: row.feedback_key,
    opening_reference: row.opening_reference,
    state: priced ? "observed" : "unknown",
    reason: row.reason,
    unit_check: row.unit_check,
    pre_close_price: row.pre_close_price,
    auction_price: priced ? row.auction_price : null,
    auction_pct: pct,
    auction_amount: measured ? row.auction_amount : null,
    auction_volume: measured ? row.auction_volume : null,
    auction_volume_ratio: priced ? row.auction_volume_ratio : null,
    auction_yesterday_ratio_pct: priced
      ? row.auction_yesterday_ratio_pct
      : null,
    auction_turnover_pct: priced ? row.auction_turnover_pct : null,
  };
}

/** The snapshot supplies every identity, even for unreported quotations.
 * An unusable feedback packet must not erase otherwise valid prices. */
export function auctionSample(payload: Row, rows: Row[], feedback: Row | null) {
  const universe = noonRows(payload.universe?.items);
  if (
    !rows.length ||
    rows.length > 100 ||
    rows.length !== universe.length ||
    new Set(rows.map((r) => r.instrument_id)).size !== rows.length ||
    rows.some(
      (r, i) =>
        !/^\d{6}\.(SH|SZ|BJ)$/.test(r.instrument_id) ||
        universe[i].instrument_id !== r.instrument_id,
    )
  )
    return null;
  const checked = auctionEvents(payload, rows, feedback, "frozen");
  const frozen = (checked ?? rows.map((row) => withEvent(row))).map(
    frozenQuote,
  );
  const stats = auctionDistribution(frozen);
  const amounts = frozen.flatMap((row) =>
    row.auction_amount == null ? [] : [row.auction_amount as number],
  );
  return {
    rows: frozen,
    stats,
    amount: amounts.length
      ? amounts.reduce((sum, value) => sum + value, 0)
      : null,
    amountCount: amounts.length,
    levels: checked ? ladder(frozen) : null,
    groups: checked ? noonRows(feedback?.groups) : [],
  };
}

export type AuctionSample = NonNullable<ReturnType<typeof auctionSample>>;
