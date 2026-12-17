import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { finite, type Period } from "./deskData";
import type { StudyPlot } from "./researchData";

const periods = ["D", "W", "M"] as const;
const titles = { D: "日线", W: "周线", M: "月线" };
const config = { D: [20, 60, 5], W: [10, 20, 3], M: [5, 10, 2] };
const states = {
  strong: "条件偏强",
  weak: "条件偏弱",
  mixed: "条件分歧",
  unknown: "待核验",
};
type State = keyof typeof states;
export type Observation = {
  day: string;
  periods: Row[];
  conflict: boolean;
  warnings: string[];
};
const positive = (n: unknown): n is number => finite(n) && n > 0;
const dated = (value: unknown, day: string): value is string =>
  typeof value === "string" && isCalendarDate(value) && value <= day;
const messages = (items: unknown): string[] =>
  Array.isArray(items)
    ? items.filter((item) => typeof item === "string" && item.trim())
    : [];

// A weekly or monthly level is comparable to today's close only when the
// report's strict bridge check succeeded. Never infer a level from a chart MA.
function checkedLevels(row: Row, day: string, close: number | null) {
  const levels = row.levels;
  if (
    !close ||
    levels?.state !== "available" ||
    levels.confirmation_bars !== 2 ||
    levels.price_basis !== "none" ||
    levels.reference_date !== day ||
    levels.reference_close !== close
  )
    return { reason: levels?.reason || "未核验与当日收盘可比的转折。" };
  const check = (point: Row | undefined, kind: "high" | "low"): Row | null =>
    point?.kind === kind &&
    point.period === row.period &&
    positive(point.price) &&
    (kind === "high" ? point.price >= close : point.price <= close) &&
    dated(point.confirmed_at, row.observed_date) &&
    dated(point.formed_at, point.confirmed_at) &&
    point.formed_at < point.confirmed_at
      ? { ...point, distance_pct: (point.price / close - 1) * 100 }
      : null;
  const support = check(levels.support, "low");
  const resistance = check(levels.resistance, "high");
  return {
    ...levels,
    support,
    resistance,
    invalidation:
      support && support.price === levels.invalidation?.price
        ? levels.invalidation
        : null,
    reason:
      levels.reason || (!support || !resistance ? "部分参考位尚未核验。" : ""),
  };
}

function checkedPeriod(
  items: Row[],
  period: Period,
  day: string,
  dailyClose: number | null,
): Row {
  const [fast, slow, slope] = config[period];
  const matches = items.filter((p) => p?.period === period);
  const row = matches.length === 1 ? matches[0] : null;
  const expected = dated(row?.expected_date, day) ? row?.expected_date : null;
  const preview = row?.current_period;
  const current =
    period !== "D" &&
    dated(preview?.date, day) &&
    (!expected || preview.date >= expected)
      ? preview
      : null;
  const missing = {
    period,
    label: titles[period],
    state: "unknown",
    state_label: states.unknown,
    expected_date: expected,
    current_period: current,
    observed_date: null,
    observations: {},
    required_bars: slow,
    reason: "未核验应完成周期的唯一收盘，不沿用旧价。",
  };
  if (
    !row ||
    !expected ||
    (period === "D" && expected !== day) ||
    row.observed_date !== expected ||
    !positive(row.observations?.close) ||
    (current?.date === expected &&
      (current.forming === true ||
        current.complete !== true ||
        current.close !== row.observations.close))
  )
    return {
      ...missing,
      reason:
        row?.state === "unknown" && row.reason ? row.reason : missing.reason,
    };
  const o = row.observations;
  const warmup =
    Number.isSafeInteger(row.warmup_bars) && row.warmup_bars >= 0
      ? row.warmup_bars
      : null;
  const verified =
    warmup != null &&
    warmup >= slow &&
    !(preview?.date === expected && preview.comparable === false) &&
    row.required_bars === slow &&
    o.ma_fast_window === fast &&
    o.ma_slow_window === slow &&
    o.slope_periods === slope &&
    dated(o.slope_start_date, expected) &&
    o.slope_start_date < expected &&
    [o.ma_fast, o.ma_slow, o.ma_fast_previous].every(positive);
  const strong =
    o.close > o.ma_fast &&
    o.ma_fast > o.ma_slow &&
    o.ma_fast > o.ma_fast_previous;
  const weak =
    o.close < o.ma_fast &&
    o.ma_fast < o.ma_slow &&
    o.ma_fast < o.ma_fast_previous;
  const computed = strong ? "strong" : weak ? "weak" : "mixed";
  // Verify the reported state; never upgrade an unknown (e.g. missing action
  // coverage) just because the raw price series produced numeric averages.
  const state: State =
    verified && computed === row.state ? computed : "unknown";
  const volume = row.volume;
  return {
    ...missing,
    observed_date: expected,
    warmup_bars: warmup,
    state,
    state_label: states[state],
    observations: state === "unknown" ? { close: o.close } : o,
    reason:
      state === "unknown"
        ? row.reason || "预热、均线或条件状态未通过核对。"
        : "",
    rules: state !== "unknown" ? row.rules : [],
    levels: checkedLevels(row, day, dailyClose),
    volume:
      period === "D" &&
      volume?.end_date === day &&
      volume.window_sessions === 20 &&
      (volume.ratio_vs_previous20 == null ||
        (positive(volume.ratio_vs_previous20) &&
          dated(volume.start_date, day) &&
          volume.start_date < day))
        ? volume
        : null,
    warnings: messages(row.warnings),
  };
}

function observation(
  data: Row,
  day: string,
  close: number | null,
): Observation {
  const items: Row[] = Array.isArray(data.periods) ? data.periods : [];
  const daily = checkedPeriod(items, "D", day, close);
  // Every distance uses the same verified daily close, even for W/M. An
  // absent or ambiguous D receipt must not leave actionable levels behind.
  const reference = daily.observations.close === close ? close : null;
  const rows = [
    daily,
    checkedPeriod(items, "W", day, reference),
    checkedPeriod(items, "M", day, reference),
  ];
  const states = rows.map((row) => row.state);
  return {
    day,
    periods: rows,
    warnings: messages(data.warnings),
    conflict: states.includes("strong") && states.includes("weak"),
  };
}

export function studyObservation(data: Row | null, chart: StudyPlot | null) {
  if (
    !chart ||
    chart.kind !== "stock" ||
    !chart.snapshot_id ||
    !isCalendarDate(chart.date) ||
    (chart.quote && chart.quote.date !== chart.date) ||
    data?.version !== "research-observation-v1" ||
    data.technical_version !== "research-technical-v1" ||
    data.snapshot_id !== chart.snapshot_id ||
    data.as_of !== chart.date ||
    data.instrument_id !== chart.instrument_id ||
    data.price_unit !== "元" ||
    data.price_basis !== "none" ||
    data.indicator_continuity !== "market_sessions" ||
    chart.price_basis !== "none"
  )
    return null;
  const close = chart.quote?.close ?? null;
  const result = observation(data, chart.date, close);
  const daily = result.periods[0].observations.close;
  return daily != null && daily !== close ? null : result;
}

export function frozenObservation(report: Row) {
  const plan = report.frozen_plan;
  const technical = report.technical_assessment;
  const contract = technical?.analysis_contract;
  const day = plan?.target_date;
  if (
    report.schema_version !== 2 ||
    !isCalendarDate(day) ||
    !dated(report.data_cutoff, day) ||
    !plan?.market_snapshot_id ||
    !/^\d{6}\.(SH|SZ|BJ)$/.test(plan.instrument_id) ||
    report.instrument?.kind === "index" ||
    plan.instrument_id !== report.instrument?.instrument_id ||
    plan.price_basis !== "none" ||
    plan.indicator_continuity !== "market_sessions" ||
    technical?.version !== "research-technical-v1" ||
    technical.as_of !== day ||
    technical.price_basis !== "none" ||
    technical.indicator_continuity !== "market_sessions" ||
    contract?.snapshot_id !== plan.market_snapshot_id ||
    contract.requested_as_of !== day ||
    contract.data_cutoff !== report.data_cutoff ||
    contract.period_policy !== "complete_comparable_periods" ||
    contract.price_basis !== "none" ||
    contract.indicator_continuity !== "market_sessions"
  )
    return null;
  const rows: Row[] = Array.isArray(technical.periods) ? technical.periods : [];
  const daily = rows.find((p) => p?.period === "D");
  const close =
    daily &&
    daily.observed_date === day &&
    report.data_cutoff === day &&
    positive(daily.observations?.close)
      ? daily.observations.close
      : null;
  const result = observation(technical, day, close);
  if (result.periods.some((p) => p.observed_date > report.data_cutoff))
    return null;
  return result;
}

/** Only pass verified, immutable report payloads to the chart. An empty map
 * keeps the chart in frozen mode if all three series are unavailable. */
export function frozenTechnical(report: Row, observed: Observation | null) {
  if (!observed) return {};
  const technical = report.technical_assessment;
  const contract = technical.analysis_contract;
  const charts: Partial<Record<Period, Row>> = {};
  for (const period of periods) {
    const chart = technical.frozen_charts_by_period?.[period];
    const row = observed.periods.find((p) => p.period === period);
    if (
      chart?.frozen_research_chart !== true ||
      chart.period !== period ||
      chart.instrument?.instrument_id !== report.instrument.instrument_id ||
      chart.snapshot_id !== contract.snapshot_id ||
      chart.as_of !== report.data_cutoff ||
      chart.price_basis !== "none" ||
      chart.indicator_continuity !== "market_sessions" ||
      !Array.isArray(chart.bars) ||
      !chart.bars.every(
        (bar: Row, i: number) =>
          dated(bar?.date, report.data_cutoff) &&
          (!i || bar.date > chart.bars[i - 1].date) &&
          positive(bar.close) &&
          (!bar.price_basis || bar.price_basis === "none") &&
          (period === "D" || bar.complete === true),
      )
    )
      continue;
    const last = chart.bars.at(-1);
    if (
      row?.observed_date &&
      (last?.date !== row.observed_date ||
        last.close !== row.observations.close)
    )
      continue;
    charts[period] = chart;
  }
  const relative = technical.relative_strength;
  const windows =
    relative?.price_basis === "none" &&
    relative.benchmark?.instrument_id === contract.benchmark_instrument_id &&
    Array.isArray(relative.windows)
      ? relative.windows.filter(
          (row: Row) =>
            row?.end_date === observed.day &&
            (row.start_date == null
              ? row.state === "unknown"
              : dated(row.start_date, row.end_date) &&
                row.start_date < row.end_date),
        )
      : [];
  return {
    ...technical,
    periods: observed.periods,
    summary: null,
    frozen_charts_by_period: charts,
    relative_strength: { ...relative, windows },
  };
}
