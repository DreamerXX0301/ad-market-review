/** Read-only joins for the intraday detail sheet. A timeline header, the
 * expanded slot and a security's own quote context must agree. */
import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { noonRows } from "../market/noonPresentation";
import { finite } from "./deskData";
import { boardCount, boardWindow, timeStockRows } from "./pulseData";
import { relatedTopics } from "./relatedTopics";

export function ownFrame(row: Row, point: Row) {
  const context = row.quote_context;
  const day = point.date ?? point.trade_date;
  return (
    (row.date == null || row.date === day) &&
    (row.trade_date == null || row.trade_date === day) &&
    (row.slot == null || row.slot === point.slot) &&
    (row.snapshot_id == null || row.snapshot_id === point.id) &&
    (!context ||
      (context.date === day &&
        context.slot === point.slot &&
        context.snapshot_id === point.id))
  );
}

function eligibleStock(row: Row, snapshot: Row) {
  return (
    typeof row.instrument_id === "string" &&
    !!row.instrument_id &&
    ownFrame(row, snapshot) &&
    (!row.price_basis || row.price_basis === "none") &&
    (!row.currency || row.currency === "CNY")
  );
}

function retainedStocks(snapshot: Row, value: unknown) {
  return noonRows(value)
    .filter((r) => eligibleStock(r, snapshot))
    .map((r) =>
      r.prior_day &&
      (!isCalendarDate(r.prior_day) || r.prior_day >= snapshot.date)
        ? {
            ...r,
            prior_day: null,
            previous_board_count: null,
            prior_state: null,
          }
        : r,
    );
}

export function boundSnapshot(
  raw: Row | undefined | null,
  date: string,
  slot: string,
  header?: Row,
) {
  if (
    !raw?.id ||
    !isCalendarDate(date) ||
    (raw.date ?? raw.trade_date) !== date ||
    !ownFrame(raw, { date, slot, id: raw.id }) ||
    raw.slot !== slot ||
    typeof raw.collected_end_at !== "string" ||
    !raw.collected_end_at.startsWith(date + "T") ||
    !Number.isFinite(Date.parse(raw.collected_end_at)) ||
    (header &&
      (header.id !== raw.id ||
        header.slot !== slot ||
        (header.date ?? header.trade_date) !== date ||
        header.collected_end_at !== raw.collected_end_at ||
        (header.content_sha256 &&
          raw.content_sha256 &&
          header.content_sha256 !== raw.content_sha256)))
  )
    return null;
  // The shared ladder and quote enrichment read these lists directly.
  // Apply the same identity guard as the filtered table before either path.
  const s: Row = { ...raw, date };
  for (const key of ["stocks", "sealed_stocks", "broken_stocks", "candidates"])
    if (Array.isArray(s[key])) s[key] = retainedStocks(s, s[key]);
  if (s.ladder)
    s.ladder = {
      ...s.ladder,
      groups: noonRows(s.ladder.groups).map((g) => ({
        ...g,
        items: retainedStocks(s, g.items),
      })),
    };
  if (s.relay_feedback) {
    s.relay_feedback = { ...s.relay_feedback };
    for (const key of ["prior_session", "prior_broken_session"]) {
      const g = priorGroup(s, key);
      s.relay_feedback[key] = g && { ...g, items: retainedStocks(s, g.items) };
    }
  }
  return s;
}

export function adjacentBinding(
  snapshot: Row | null,
  samples: Map<string, Row>,
) {
  const change = boardWindow(snapshot, samples);
  if (!change) return null;
  const { previous, current } = change.source_bindings;
  if (
    (previous.source_id &&
      current.source_id &&
      previous.source_id !== current.source_id) ||
    (current.collected_start_at &&
      !(
        Date.parse(previous.collected_end_at) <=
        Date.parse(current.collected_start_at)
      )) ||
    (snapshot?.content_sha256 &&
      current.content_sha256 !== snapshot.content_sha256)
  )
    return null;
  return previous as Row;
}

export function boundPrevious(detail: Row | null, binding: Row | null) {
  if (
    !binding ||
    !detail ||
    detail.date !== binding.date ||
    detail.slot !== binding.slot ||
    detail.snapshot_id !== binding.snapshot_id
  )
    return null;
  const previous = boundSnapshot(detail.snapshot, binding.date, binding.slot, {
    ...binding,
    id: binding.snapshot_id,
  });
  if (!previous) return null;
  const receipt = previous.board_changes?.source_bindings?.current;
  if (
    receipt &&
    (receipt.snapshot_id !== binding.snapshot_id ||
      (binding.content_sha256 &&
        receipt.content_sha256 !== binding.content_sha256))
  )
    return null;
  return previous;
}

export function evidenceCount(value: unknown, state: unknown) {
  const label = boardCount({ count: value, state });
  return label === "—" ? "未核" : label + " 只";
}

export function priorGroup(s: Row | null, key: string): Row | null {
  const group = s?.relay_feedback?.[key];
  return group &&
    isCalendarDate(group.date) &&
    group.date < s?.date &&
    ["partial", "observed"].includes(group.state)
    ? group
    : null;
}

export function stockRows(snapshot: Row, value: unknown) {
  return timeStockRows(snapshot, retainedStocks(snapshot, value));
}

export function searchStocks(rows: Row[], day: string, query: string) {
  if (!query.trim()) return rows;
  const match = makeFuzzyMatcher(query);
  return rows.filter((r) =>
    match(
      r.instrument_id,
      r.name,
      relatedTopics(r, day).map((topic) => topic.name),
    ),
  );
}

/** Only retained prices, never a difference inferred from a rounded move.
 * The adjacent change group has a direct price comparison even when the
 * earlier short list did not include this security. Conflicts stay unknown. */
export function earlierChanges(
  previous: Row | null,
  snapshot: Row,
  paired: boolean,
) {
  const byCode = new Map<string, number | null>();
  function add(code: string, pct: unknown) {
    if (!code || !finite(pct)) return;
    byCode.set(
      code,
      !byCode.has(code) || byCode.get(code) === pct ? pct : null,
    );
  }
  if (!paired) return byCode;
  for (const group of Object.values<Row>(snapshot.board_changes?.groups ?? {}))
    for (const row of noonRows(group?.items))
      if (eligibleStock(row, snapshot))
        add(row.instrument_id, row.previous_change_pct);
  if (previous) {
    const sources = [
      previous.stocks,
      previous.candidates,
      previous.sealed_stocks,
      previous.broken_stocks,
      ...noonRows(previous.ladder?.groups).map((g) => g.items),
      previous.ladder?.broken_board?.items,
      priorGroup(previous, "prior_session")?.items,
      priorGroup(previous, "prior_broken_session")?.items,
    ];
    for (const source of sources)
      for (const row of noonRows(source))
        if (eligibleStock(row, previous))
          add(row.instrument_id, row.change_pct);
  }
  return byCode;
}
