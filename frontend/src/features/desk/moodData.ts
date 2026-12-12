import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { summarizeLadderFeedback } from "../market/ladderFeedbackSummary";
import {
  outlookForDate,
  outlookInsightsForDate,
  outlookLines,
  outlookRows,
  outlookStocks,
} from "../market/marketOutlookPresentation";
import {
  sentimentMetricView,
  sentimentPromotionBounds,
} from "../market/sentimentPresentation";
import {
  brokenBoardContext,
  brokenBoardFeedback,
  brokenBoardPeriod,
} from "../market/brokenBoardPresentation";
import { finite, indexNames } from "./deskData";

export const count = (v: unknown): v is number =>
  finite(v) && Number.isSafeInteger(v) && v >= 0;
export const dated = (v: unknown): v is string =>
  typeof v === "string" && isCalendarDate(v);
export const near = (a: unknown, b: number) =>
  finite(a) && Math.abs(a - b) < 1e-7;

/** Coverage is defined by comparable closes, never the directory or total. */
export function comparableShare(row: Row | undefined) {
  if (!row || ![row.up, row.flat, row.down].every(count)) return null;
  const total = row.up + row.flat + row.down;
  return count(total) && total > 0 ? (row.up / total) * 100 : null;
}

/** Keep the original selector for consumers that only want unambiguous records. */
export function breadthWindow(source: unknown, day: string) {
  const rows = outlookRows(source).filter(
    (r) => dated(r.date) && r.date <= day,
  );
  const seen = new Set<string>(),
    duplicates = new Set<string>();
  for (const { date } of rows) {
    if (seen.has(date)) duplicates.add(date);
    seen.add(date);
  }
  return rows
    .filter((r) => !duplicates.has(r.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}
export function boundFeedback(source: unknown, date: string, snapshot: string) {
  return outlookRows(source).filter(
    (r) =>
      r.date === date &&
      r.snapshot_id === snapshot &&
      r.instrument_id &&
      (!r.previous_board_date || r.previous_board_date < date),
  );
}
export const shareText = (n: unknown, digits = 2) =>
  finite(n) ? n.toFixed(digits) + "%" : "—";
/** A rounded coverage must not turn a failed gate into a passing one. */
export function coverageText(n: unknown, digits = 2): string {
  if (!finite(n) || n < 0 || n > 100) return "—";
  const rounded = Number(n.toFixed(digits));
  if (n < 80 && rounded === 80) return "<80%";
  if (n < 100 && rounded === 100)
    return Number(n.toFixed(2)) < 100 ? shareText(n, 2) : "<100%";
  return shareText(n, digits);
}
export const signed = (n: unknown, digits = 1) =>
  finite(n) ? (n > 0 ? "+" : "") + n.toFixed(digits) : "—";

export function uniqueRow(
  input: unknown,
  key: string,
  value: string,
): Row | null {
  const matches = outlookRows(input).filter((r) => r[key] === value);
  return matches.length === 1 ? matches[0] : null;
}

export function moodMetric(
  group: Row | null | undefined,
  key: string,
): number | null {
  if (group?.sample_count === 0) return null;
  const metric = uniqueRow(group?.metrics, "key", key);
  const unit = key.endsWith("_pct")
    ? "%"
    : key === "highest_board_count"
      ? "板"
      : "家";
  return metric && metric.unit === unit && sentimentMetricView(metric).known
    ? metric.value
    : null;
}

function checkedSample(group: Row | null | undefined): Row | null {
  if (!group) return null;
  const {
    sample_count: n,
    observed_count: total,
    unknown_count: missing,
    coverage_pct: pct,
  } = group;
  if (![n, total, missing].every(count) || n + missing !== total) return null;
  return total && !near(pct, (n / total) * 100) ? null : group;
}

/** Range bounds include all unconfirmed outcomes, never just the successful subset. */
export function moodPromotion(group: Row | null) {
  if (
    !group ||
    group.identity_complete !== true ||
    group.cohort_source_complete !== true
  )
    return null;
  const {
    observed_count: total,
    promoted_count: yes,
    failed_count: no,
    promotion_unknown_count: unknown,
    promotion_bounds_pct: bounds,
  } = group;
  if (
    ![total, yes, no, unknown].every(count) ||
    !total ||
    yes + no + unknown !== total ||
    !near(bounds?.lower, (yes / total) * 100) ||
    !near(bounds?.upper, ((yes + unknown) / total) * 100)
  )
    return null;
  return sentimentPromotionBounds(bounds);
}

export function moodIndices(
  sentiment: Row | null,
  day: string,
  dates: string[],
) {
  const indices = outlookRows(sentiment?.index_environment?.indices).filter(
    (r) =>
      r.date === day &&
      r.window_end === day &&
      (r.window_begin == null ||
        (dated(r.window_begin) && r.window_begin <= day)),
  );
  return Object.entries(indexNames).map(([id, name]) => {
    const row = uniqueRow(indices, "instrument_id", id);
    const gaps = [
      ...outlookLines(row?.missing_dates),
      ...outlookLines(row?.duplicate_dates),
    ];
    const adjacent =
      row &&
      dates.length >= 2 &&
      row.sample_count >= 2 &&
      !gaps.some((d) => dates.slice(-2).includes(d));
    const full =
      row &&
      dates.length >= 21 &&
      row.window_begin === dates.at(-21) &&
      row.sample_count === 21 &&
      row.observed_count === 21 &&
      row.unknown_count === 0 &&
      !gaps.length;
    const change = full ? moodMetric(row, "index_20d_return_pct") : null;
    const distance = full ? moodMetric(row, "index_ma20_distance_pct") : null;
    const state =
      change == null || distance == null
        ? null
        : change > 0 && distance > 0
          ? "strong"
          : change < 0 && distance < 0
            ? "weak"
            : "mixed";
    return {
      id,
      name,
      row,
      change,
      distance,
      state: state === row?.state ? state : null,
      today: adjacent ? moodMetric(row, "index_daily_return_pct") : null,
      volatility: full ? moodMetric(row, "index_20d_volatility_pct") : null,
    };
  });
}

export function moodStocks(source: unknown, day: string, snapshot: string) {
  const stocks = outlookRows(source).filter(
    (r) =>
      r.evidence_date === day &&
      r.price_basis === "none" &&
      (r.snapshot_id == null || r.snapshot_id === snapshot),
  );
  return outlookStocks(stocks, day).filter((r) =>
    uniqueRow(stocks, "instrument_id", r.instrument_id),
  );
}

/** Evidence date and actual membership observation are independent. */
export function moodDirections(
  watchlist: Row | undefined,
  day: string,
  snapshot: string,
) {
  const groups = outlookRows(watchlist?.topics).filter(
    (r) =>
      r.evidence_date === day &&
      dated(r.membership_observed_date) &&
      r.membership_observed_date <= day &&
      (r.snapshot_id == null || r.snapshot_id === snapshot) &&
      typeof r.id === "string" &&
      r.id &&
      typeof r.name === "string" &&
      r.name.trim(),
  );
  return groups
    .filter((r) => uniqueRow(groups, "id", r.id))
    .map((r) => {
      const observed = count(r.observed_limit_up_count)
        ? r.observed_limit_up_count
        : null;
      const exact =
        r.complete === true &&
        count(r.confirmed_limit_up_count) &&
        r.confirmed_limit_up_count === observed;
      return {
        id: String(r.id),
        name: String(r.name),
        observed: observed === 0 && !exact ? null : observed,
        exact,
        evidence_date: day,
        membership_observed_date: String(r.membership_observed_date),
        reason: typeof r.reason === "string" ? r.reason : "方向依据待核验",
        members: moodStocks(r.stocks, day, snapshot),
      };
    });
}

export function moodTurnover(outlook: Row | null, previous?: string) {
  const t = outlook?.turnover;
  const amount =
    t?.unit === "CNY" && finite(t.amount) && t.amount >= 0 ? t.amount : null;
  const prior =
    previous &&
    t?.previous_date === previous &&
    t.unit === "CNY" &&
    finite(t.previous_amount) &&
    t.previous_amount >= 0
      ? t.previous_amount
      : null;
  function change(base: number | null, value: unknown) {
    return amount !== null &&
      finite(base) &&
      base > 0 &&
      finite(value) &&
      near(value, (amount / base - 1) * 100)
      ? value
      : null;
  }
  return {
    amount,
    prior,
    delta: t?.comparison_complete === true ? change(prior, t.change_pct) : null,
    versusFive:
      prior != null && t?.previous_5d_mean_complete === true
        ? change(t.previous_5d_mean, t.vs_previous_5d_mean_pct)
        : null,
  };
}

/** Only the dated calendar can establish an adjacent session. Never infer it from
 * the last available quote, a calendar weekday, or an entry in the board pool. */
export function moodInputs(data: Row, day: string, calendar: string[]) {
  const snapshot = data.snapshot_id;
  if (
    !dated(day) ||
    data.date !== day ||
    typeof snapshot !== "string" ||
    !snapshot.trim()
  )
    return null;
  const sessions = calendar.filter((d) => d <= day);
  const outlook = outlookForDate(data.market_outlook, day, snapshot);
  const watch = outlook?.bottom_watch;
  const preceding = sessions.slice(-6, -1);
  // A stale calendar may still be sorted. The server's strict preceding
  // sessions must not reveal an omitted date inside the local window.
  const aligned =
    watch?.lookback_sessions !== 5 ||
    outlookRows(watch.observations).every(
      (r) =>
        !dated(r.date) ||
        r.date < sessions[0] ||
        r.date >= day ||
        preceding.includes(r.date),
    );
  const valid =
    aligned &&
    sessions.at(-1) === day &&
    sessions.every((d, i) => dated(d) && (!i || d > sessions[i - 1]));
  const dates = valid ? sessions : [day];
  const previous = dates.at(-2);
  const insight = outlookInsightsForDate(outlook?.insights, day, snapshot);
  const s = data.sentiment;
  const sources = s?.provenance?.input_snapshot_ids;
  const sentiment: Row | null =
    s?.date === day &&
    s.model === "dated-three-axis-context-v1" &&
    s.provenance?.trade_date === day &&
    Array.isArray(sources) &&
    sources.length === 1 &&
    sources[0] === snapshot
      ? s
      : null;
  const market = checkedSample(sentiment?.market);
  const short: Row | null =
    previous && sentiment?.short_term?.previous_date === previous
      ? checkedSample(sentiment.short_term)
      : null;
  const multi = boundFeedback(data.feedback, day, snapshot);
  const first = boundFeedback(data.first_board_feedback, day, snapshot);
  const combined = [...multi, ...first];
  const feedback =
    previous &&
    combined.length &&
    combined.length ===
      outlookRows(data.feedback).length +
        outlookRows(data.first_board_feedback).length &&
    combined.every((r) => r.previous_board_date === previous) &&
    new Set(combined.map((r) => r.instrument_id)).size === combined.length
      ? summarizeLadderFeedback(combined, day, snapshot)
      : null;
  const coverage =
    previous && data.first_board_feedback_coverage?.previous_date === previous
      ? (data.first_board_feedback_coverage as Row)
      : undefined;
  const boards = brokenBoardContext(data.broken_board_analysis, day, snapshot);
  const broken = brokenBoardPeriod(boards?.current);
  const priorBroken = brokenBoardFeedback(
    boards?.previous_feedback,
    day,
    snapshot,
  );
  const indices = moodIndices(sentiment, day, dates);
  const state = indices.some((r) => r.state == null || r.today == null)
    ? null
    : indices.every((r) => r.state === "strong")
      ? "strong"
      : indices.every((r) => r.state === "weak")
        ? "weak"
        : "mixed";
  const indexAxis = uniqueRow(outlook?.axes, "id", "index");
  const shortAxis = uniqueRow(outlook?.axes, "id", "short_term");
  const median = moodMetric(short, "previous_limit_up_median_return_pct");
  const shortState =
    median == null
      ? null
      : median > 0
        ? "strong"
        : median < 0
          ? "weak"
          : "mixed";
  return {
    day,
    snapshot,
    dates,
    previous,
    outlook,
    insight,
    sentiment,
    market,
    short,
    boards,
    broken,
    priorBroken,
    indices,
    calendarValid: valid,
    breadth:
      data.breadth?.date === day &&
      (data.breadth.snapshot_id == null ||
        data.breadth.snapshot_id === snapshot)
        ? (data.breadth as Row)
        : null,
    legacy:
      data.emotion?.date === day &&
      (!data.emotion.previous_date || data.emotion.previous_date === previous)
        ? (data.emotion as Row)
        : null,
    directions: moodDirections(outlook?.watchlist, day, snapshot),
    direct: moodStocks(outlook?.watchlist?.stocks, day, snapshot),
    turnover: moodTurnover(outlook, previous),
    feedback,
    multi: feedback ? multi : [],
    first: feedback ? first : [],
    coverage,
    indexAxis: state && indexAxis?.state === state ? indexAxis : null,
    shortAxis:
      shortState &&
      shortState === shortAxis?.state &&
      shortState === short?.state &&
      short.cohort_source_complete === true &&
      short.sample_count > 0 &&
      short.coverage_pct >= 80
        ? shortAxis
        : null,
  };
}
export type MoodInputs = NonNullable<ReturnType<typeof moodInputs>>;
