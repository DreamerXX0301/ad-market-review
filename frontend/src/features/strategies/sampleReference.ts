/** A one-row reference copied from an explicit historical receipt. No network,
 * editor persistence, current quote, AI request, or leading rounded numbers. */
import { useSyncExternalStore } from "react";
import type { Row } from "../../lib/api";
import { rawRunEvidence } from "./strategyPriceBasis";
import { isReviewDate } from "../desk/trackingReview";
import { ruleOptions, type StrategyTarget } from "./strategyDraft";

const measures = ["volume_ratio", "change_pct", "amount", "close"];
export type Sample = {
  target: StrategyTarget;
  source: "运行" | "核对";
  receipt: string;
  code: string;
  name: string;
  date: string;
  basis: "none" | "forward";
  kind?: string;
  values: Readonly<Record<string, number>>;
};

function dailyValues(metrics: Row | undefined, day: string, checks?: Row) {
  const values: Record<string, number> = {};
  if (metrics?.observed_date === day) {
    for (const key of measures) {
      if (Number.isFinite(metrics[key])) values[key] = metrics[key];
    }
  }
  // Historical event predicates are not measurements on the run day.
  const conflicts = new Set<string>();
  function collect(check?: Row) {
    if (!check || check.type || check.history_event) return;
    if (Array.isArray(check.checks)) {
      check.checks.forEach(collect);
      return;
    }
    const key = check.field;
    if (
      !measures.includes(key) ||
      check.period !== "D" ||
      (check.observation_date || check.observed_date) !== day ||
      !Number.isFinite(check.actual) ||
      check.result == null
    )
      return;
    if (values[key] != null && check.actual !== values[key]) conflicts.add(key);
    values[key] = check.actual;
  }
  collect(checks);
  for (const key of conflicts) delete values[key];
  return Object.freeze(values);
}

export function runSample(run: Row, row: Row, sector: boolean): Sample | null {
  const date = run.business_date;
  const code = sector ? row.topic_code : row.instrument_id;
  if (!run.run_id || !code || !isReviewDate(date)) return null;
  const metrics = row.metrics || {};
  const basis = sector ? "none" : run.requested_price_basis;
  if (!sector) {
    if (
      (run.universe_definition?.requested_price_basis != null &&
        run.universe_definition.requested_price_basis !== basis) ||
      (metrics.requested_price_basis != null &&
        metrics.requested_price_basis !== basis)
    )
      return null;
    if (basis === "forward") {
      const anchor =
        metrics.anchor_date ||
        metrics.adjustment_anchor ||
        metrics.adjustment?.anchor;
      if (metrics.price_basis !== "forward_event_affine" || anchor !== date)
        return null;
    } else if (
      basis !== "none" ||
      (metrics.price_basis !== "none" && !rawRunEvidence(run, metrics))
    )
      return null;
  }
  const daily = sector
    ? row.metrics_by_period?.D
    : metrics._period_metrics?.D ||
      (metrics.indicator_period === "D" ? metrics : undefined);
  if (
    daily &&
    ((daily.price_basis != null &&
      daily.price_basis !==
        (basis === "forward" ? "forward_event_affine" : "none")) ||
      (daily.requested_price_basis != null &&
        daily.requested_price_basis !== basis) ||
      (daily.indicator_period != null && daily.indicator_period !== "D"))
  )
    return null;
  const values = dailyValues(daily, date, row.checks);
  return Object.keys(values).length
    ? {
        target: sector ? "sector" : "stock",
        code,
        name: row.name,
        date,
        basis,
        kind: row.sector_kind,
        source: "运行",
        receipt: run.run_id,
        values,
      }
    : null;
}

export function sectorReviewSample(round: Row, event: Row): Sample | null {
  const date = event.business_date;
  const proof = event.evidence;
  if (
    event.event_type !== "review" ||
    !event.event_id ||
    !round.round_id ||
    event.round_id !== round.round_id ||
    !round.topic_code ||
    event.data_state !== "ready" ||
    !isReviewDate(date) ||
    !isReviewDate(round.entry_business_date) ||
    !isReviewDate(round.valuation_date) ||
    date < round.entry_business_date ||
    date > round.valuation_date ||
    proof?.price_basis !== "none" ||
    proof.quote_as_of !== date
  )
    return null;
  const values = dailyValues(proof.metrics_by_period?.D, date);
  return Object.keys(values).length
    ? {
        target: "sector",
        code: round.topic_code,
        name: round.name,
        date,
        basis: "none",
        kind: round.sector_kind,
        source: "核对",
        receipt: event.event_id,
        values,
      }
    : null;
}

const compare: Record<string, (x: number, y: number) => boolean> = {
  ">": (x, y) => x > y,
  ">=": (x, y) => x >= y,
  "<": (x, y) => x < y,
  "<=": (x, y) => x <= y,
  "==": (x, y) => x === y,
  "!=": (x, y) => x !== y,
};

export function compareSample(sample: Sample, editor: Row) {
  const sector = !!editor.sector_kind;
  if (
    sector !== (sample.target === "sector") ||
    (sector ? sample.basis !== "none" : editor.price_basis !== sample.basis)
  )
    return { reason: "对象类型或价格口径不同，无法对照。" };
  if (
    sector &&
    editor.sector_kind !== "all" &&
    editor.sector_kind !== sample.kind
  )
    return { reason: "样本不属于当前板块分类，无法对照。" };
  const matches = ruleOptions(editor.definition).filter(
    ([, rule]) =>
      measures.includes(rule.field) &&
      Object.hasOwn(compare, rule.op) &&
      !rule.right_field &&
      Number.isFinite(rule.value),
  );
  if (!matches.length)
    return { reason: "可对照收盘、涨幅、成交额和成交量倍数的日线数值门槛。" };
  return {
    rows: matches.map(([path, rule]) => {
      const samePeriod = (rule.period || editor.period) === "D";
      const actual = samePeriod ? sample.values[rule.field] : undefined;
      return {
        path,
        rule,
        actual,
        result:
          actual !== undefined && Number.isFinite(actual)
            ? compare[rule.op](actual, rule.value)
            : null,
        reason: !samePeriod
          ? "周期不同"
          : actual == null
            ? "未留存当日原值"
            : "",
      };
    }),
  };
}

// The active tab may keep one reference for each target. It is intentionally
// separate from editor state and never included in capture() or draftBase().
const references: Partial<Record<StrategyTarget, Sample>> = {};
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useSample(target: StrategyTarget) {
  return useSyncExternalStore(
    subscribe,
    () => references[target],
    () => undefined,
  );
}
export function pinSample(target: StrategyTarget, value?: Sample) {
  if (value && value.target !== target) return;
  references[target] = value;
  listeners.forEach((fn) => fn());
}
