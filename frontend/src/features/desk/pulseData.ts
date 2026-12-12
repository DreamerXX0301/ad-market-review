import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { finite, indexNames, type IndexQuote } from "./deskData";
import { stages, type Stage } from "./navigation";

export type Sample = { slot: string; time: string; point: Row | null };
export function sampleIndex(point: Row | null, id: string) {
  if (!Array.isArray(point?.indices)) return null;
  const matches = point.indices.filter((row: Row) => row?.instrument_id === id);
  return matches.length === 1 ? (matches[0] as Row) : null;
}
function observedAt(row: Row | undefined, day: string) {
  const stamp = row?.collected_end_at;
  return row?.id &&
    (row.date ?? row.trade_date) === day &&
    typeof stamp === "string" &&
    stamp.startsWith(day + "T") &&
    Number.isFinite(Date.parse(stamp))
    ? stamp
    : null;
}

/** Only the chosen observation and its earlier, already collected points.
 * A gap breaks the line, including when an older recording finished late. */
export function pulseAt(day: string, slot: string, samples: Map<string, Row>) {
  const current = samples.get(slot);
  const end = stages.indexOf(slot as Stage);
  const cutoff = observedAt(current, day);
  if (!current?.market_pulse || !cutoff || current.slot !== slot || end < 1)
    return null;
  const series: Sample[] = stages.slice(1, end + 1).map((key) => {
    const row = samples.get(key);
    const at = observedAt(row, day);
    const valid =
      row?.slot === key && at && Date.parse(at) <= Date.parse(cutoff);
    return {
      slot: key,
      time: valid ? at.slice(11, 19) : "",
      point: valid ? (row?.market_pulse ?? null) : null,
    };
  });
  const market = current.market_pulse;
  const quotes: IndexQuote[] = Object.entries(indexNames).map(([id, name]) => {
    const quote = sampleIndex(market, id);
    const price = (value: unknown) =>
      finite(value) && value > 0 ? value : null;
    const cmp = quote?.amount_comparison;
    const comparable =
      cmp?.comparable_count === 1 &&
      finite(quote?.amount) &&
      quote.amount >= 0 &&
      cmp.comparison_amount === quote.amount &&
      finite(cmp.previous_amount) &&
      cmp.previous_amount >= 0 &&
      finite(cmp.change_from_previous) &&
      Math.abs(quote.amount - cmp.previous_amount - cmp.change_from_previous) <
        0.01;
    return {
      instrument_id: id,
      name,
      date: day,
      close: price(quote?.latest_price),
      amount: quote?.amount,
      amount_change: comparable ? cmp.change_from_previous : null,
      amount_previous_date: comparable ? cmp.previous_date : null,
      amount_change_reason: comparable
        ? null
        : "缺少同一指数前一交易日同档的可比累计成交额",
      change_pct:
        price(quote?.latest_price) && finite(quote?.change_pct)
          ? quote.change_pct
          : null,
      reason:
        price(quote?.latest_price) === null
          ? "该档未留存可核验的指数点位"
          : null,
      trend: series.map((sample) => ({
        date: sample.slot,
        close: price(sampleIndex(sample.point, id)?.latest_price),
      })),
    };
  });
  const turnover = market.turnover;
  const cmp = turnover?.amount_comparison;
  const comparable =
    finite(cmp?.comparable_count) &&
    cmp.comparable_count > 0 &&
    typeof cmp?.previous_date === "string" &&
    cmp.previous_date < day &&
    finite(cmp?.comparison_amount) &&
    finite(cmp?.previous_amount) &&
    finite(cmp?.change_from_previous) &&
    Math.abs(
      cmp.comparison_amount - cmp.previous_amount - cmp.change_from_previous,
    ) < 0.01;
  return {
    series,
    quotes,
    market,
    cutoff,
    comparison: comparable ? cmp : null,
    overview: {
      total_amount: finite(turnover?.amount) ? turnover.amount : null,
      amount_change: comparable ? cmp.change_from_previous : null,
      amount_change_reason: comparable
        ? "按前一交易日同档、同一批可比证券计算"
        : "缺少前一交易日同档、同一批证券的可比金额",
    },
  };
}

/** The scope of the rotation table is the selected point, not the whole file.
 * Selectable names come only from the top eight of each known point. */
export function conceptLeaders(row: Row | undefined | null, limit = 8) {
  const raw =
    Array.isArray(row?.rotation_sectors) && row.rotation_sectors.length
      ? row.rotation_sectors
      : row?.sectors;
  if (!Array.isArray(raw)) return [] as Row[];
  const byId = new Map<string, Row | null>();
  for (const item of raw) {
    if (
      item?.kind !== "concept" ||
      !item.instrument_id ||
      !finite(item.latest_price) ||
      item.latest_price <= 0 ||
      !finite(item.change_pct) ||
      (item.quote_basis && item.quote_basis !== "provider_index") ||
      (item.price_basis && item.price_basis !== "none")
    )
      continue;
    byId.set(item.instrument_id, byId.has(item.instrument_id) ? null : item);
  }
  return Array.from(byId.values())
    .filter((r): r is Row => !!r)
    .sort(
      (a, b) =>
        b.change_pct - a.change_pct ||
        a.instrument_id.localeCompare(b.instrument_id),
    )
    .slice(0, limit);
}
export function rotationAt(
  date: string,
  slot: string,
  samples: Map<string, Row>,
) {
  const current = samples.get(slot),
    end = stages.indexOf(slot as Stage);
  const cutoff = observedAt(current, date);
  if (!cutoff || end < 1 || current?.slot !== slot) return [];
  return stages.slice(1, end + 1).map((key) => {
    const s = samples.get(key);
    const time = observedAt(s, date);
    const known = !!(
      s?.slot === key &&
      time &&
      Date.parse(time) <= Date.parse(cutoff)
    );
    return { slot: key, known, leaders: known ? conceptLeaders(s) : [] };
  });
}
export function pointRows(quoted: Row[], evidence: Row[]) {
  const unique = new Map<string, Row | null>();
  for (const r of quoted)
    if (r.instrument_id)
      unique.set(r.instrument_id, unique.has(r.instrument_id) ? null : r);
  return evidence.map((row) => {
    const quote = unique.get(row.instrument_id);
    const agrees =
      quote &&
      (!finite(row.latest_price) ||
        !finite(quote.latest_price) ||
        Math.abs(row.latest_price - quote.latest_price) < 0.0001) &&
      (!finite(row.change_pct) ||
        !finite(quote.change_pct) ||
        Math.abs(row.change_pct - quote.change_pct) < 0.0001);
    return agrees
      ? {
          ...row,
          amount: row.amount ?? quote.amount,
          latest_price: row.latest_price ?? quote.latest_price,
          ...(!row.themes?.length && quote.themes?.length
            ? { themes: quote.themes }
            : {}),
        }
      : row;
  });
}

/** The ladder omits prior heights on some archives. Use only the matching
 * security in this same frame's confirmed previous-close cohort. */
export function timeStockRows(snapshot: Row, rows: Row[]) {
  const prior = snapshot.relay_feedback?.prior_session;
  const map = new Map<string, Row | null>();
  if (!snapshot.id || !isCalendarDate(snapshot.date) || !snapshot.slot)
    return rows;
  function sameFrame(r: Row) {
    const q = r.quote_context;
    return (
      !q ||
      (q.date === snapshot.date &&
        q.slot === snapshot.slot &&
        q.snapshot_id === snapshot.id)
    );
  }
  if (
    prior?.date &&
    isCalendarDate(prior.date) &&
    prior.date < snapshot.date &&
    ["observed", "partial"].includes(prior.state) &&
    Array.isArray(prior.items)
  ) {
    for (const row of prior.items)
      if (row?.instrument_id)
        map.set(row.instrument_id, map.has(row.instrument_id) ? null : row);
  }
  const quoted = [
    snapshot.sealed_stocks,
    snapshot.broken_stocks,
    snapshot.stocks,
    snapshot.candidates,
  ];
  const enriched = quoted.reduce<Row[]>(
    (out, source) =>
      Array.isArray(source)
        ? pointRows(
            source.filter((r) => r && sameFrame(r)),
            out,
          )
        : out,
    rows,
  );
  return enriched.map((row, i) => {
    if (!sameFrame(row)) return rows[i];
    const match = map.get(row.instrument_id);
    const height = match?.previous_board_count;
    if (
      !match ||
      !Number.isSafeInteger(height) ||
      height < 1 ||
      !sameFrame(match) ||
      (finite(row.latest_price) &&
        finite(match.latest_price) &&
        Math.abs(row.latest_price - match.latest_price) > 0.0001) ||
      (row.board_count != null &&
        match.board_count != null &&
        row.board_count !== match.board_count) ||
      (finite(row.change_pct) &&
        finite(match.change_pct) &&
        Math.abs(row.change_pct - match.change_pct) > 0.0001)
    )
      return row;
    if (row.previous_board_count != null && row.previous_board_count !== height)
      return { ...row, previous_board_count: null, prior_conflict: true };
    return { ...row, previous_board_count: height, prior_day: prior.date };
  });
}

/** A small comparison is only useful when both ends are the retained frames.
 * Six/Seven-slot archives can have 09:35 as the direct predecessor of 10:00. */
export function boardWindow(
  snapshot: Row | null | undefined,
  samples: Map<string, Row>,
) {
  const change = snapshot?.board_changes;
  if (!snapshot || !change || !isCalendarDate(snapshot.date)) return null;
  const { current, previous } = change.source_bindings || {};
  const { slot, date } = snapshot,
    baseline = change.baseline_slot;
  const currentRow = samples.get(slot),
    prior = samples.get(baseline);
  const idx = stages.indexOf(slot);
  if (
    idx <= 1 ||
    idx >= stages.length - 1 ||
    slot === "noon" ||
    (baseline !== stages[idx - 1] &&
      !(slot === "1000" && baseline === "0935" && !samples.has("0945")))
  )
    return null;
  const end = observedAt(currentRow, date),
    start = observedAt(prior, date);
  if (
    !start ||
    !end ||
    !prior ||
    !currentRow ||
    prior.slot !== baseline ||
    currentRow.slot !== slot ||
    snapshot.id !== currentRow.id ||
    end !== snapshot.collected_end_at ||
    Date.parse(start) > Date.parse(end)
  )
    return null;
  for (const [binding, row] of [
    [current, currentRow],
    [previous, prior],
  ] as const) {
    if (
      !binding ||
      binding.snapshot_id !== row.id ||
      binding.date !== date ||
      binding.slot !== row.slot ||
      binding.collected_end_at !== row.collected_end_at ||
      (row.content_sha256 && binding.content_sha256 !== row.content_sha256)
    )
      return null;
  }
  return change as Row;
}

export function boardCount(row: Row | undefined | null): string {
  if (!row || !Number.isSafeInteger(row.count) || row.count < 0) return "—";
  if (row.state === "observed") return String(row.count);
  return row.state === "partial" && row.count > 0 ? "≥" + row.count : "—";
}

export function boardName(n: unknown) {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return "—";
  return (
    [
      "",
      "首板",
      "二板",
      "三板",
      "四板",
      "五板",
      "六板",
      "七板",
      "八板",
      "九板",
      "十板",
    ][n] || n + " 板"
  );
}
export function priorLabel(row: Row, withPrefix = false) {
  const prefix = withPrefix ? "昨日" : "";
  if (row.prior_conflict) return "记录不一致";
  if (row.prior_day && row.prior_state === "broken") return prefix + "炸板";
  if (row.prior_day && row.prior_state === "outside") return prefix + "未涨停";
  const height = boardName(row.previous_board_count);
  return height !== "—"
    ? prefix + height
    : row.prior_state === "limit_up"
      ? prefix + "涨停 · 板高缺报"
      : "缺少昨档";
}
export function priorRank(row: Row) {
  if (row.prior_conflict) return null;
  if (row.prior_day && row.prior_state === "broken") return 0;
  if (row.prior_day && row.prior_state === "outside") return -1;
  return boardName(row.previous_board_count) !== "—"
    ? row.previous_board_count
    : null;
}
