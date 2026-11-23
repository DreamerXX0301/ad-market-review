import { isCalendarDate } from "../../components/marketDate";
import type {
  CorePrimaryCondition,
  CorePrimaryJudgment,
  CoreRecord,
} from "./coreObservationApi";
import {
  finite,
  record,
  text,
  type CoreTone,
} from "./coreObservationPresentation";

const scenarios = new Set([
  "repair_holding",
  "strength_continuation",
  "risk_defense",
  "stabilization_watch",
  "unverified",
]);

/** Read the dated server explanation; never infer a scenario from legacy prose. */
export function primaryJudgmentFor(
  item: CoreRecord,
  date: string,
): CorePrimaryJudgment | null {
  const value = record(item.primary_judgment);
  const basis = text(value.basis_date);
  if (
    !isCalendarDate(date) ||
    value.version !== "core-primary-judgment-v1" ||
    !scenarios.has(text(value.scenario)) ||
    !text(value.label) ||
    !text(value.summary) ||
    !["verified_daily", "background_only", "unknown"].includes(
      text(value.evidence_state),
    ) ||
    !["frozen_evidence", "retained_evidence"].includes(
      text(value.interpretation),
    ) ||
    (value.basis_date !== null && (!isCalendarDate(basis) || basis > date)) ||
    (value.evidence_state === "verified_daily" && !basis) ||
    (text(item.evidence_date) && basis && basis !== item.evidence_date)
  )
    return null;
  for (const key of ["key_condition", "invalidation"]) {
    const condition = record(value[key]);
    const reference = text(condition.reference_date);
    if (
      !["conditional", "unavailable"].includes(text(condition.state)) ||
      !["daily_close", "evidence_required"].includes(
        text(condition.confirmation),
      ) ||
      !text(condition.text) ||
      (condition.price !== null &&
        (!finite(condition.price) || condition.price <= 0)) ||
      (condition.reference_date !== null &&
        (!isCalendarDate(reference) || !basis || reference > basis)) ||
      (condition.price !== null && !condition.reference_date) ||
      (condition.state === "unavailable" && condition.price !== null)
    )
      return null;
  }
  return value as CorePrimaryJudgment;
}

export function primaryJudgmentTone(value: CorePrimaryJudgment): CoreTone {
  if (value.evidence_state !== "verified_daily") return "unknown";
  if (value.scenario === "risk_defense") return "negative";
  if (value.scenario === "stabilization_watch") return "caution";
  if (value.scenario === "unverified") return "unknown";
  return "positive";
}

export function conditionTone(
  value: CorePrimaryJudgment,
  condition: CorePrimaryCondition,
  invalidation: boolean,
): CoreTone {
  if (condition.state === "unavailable") return "unknown";
  if (value.scenario === "risk_defense")
    return invalidation ? "caution" : "negative";
  return invalidation ? "negative" : "info";
}

/** Group only explicit server judgments; old three-way headings are not votes. */
export function primaryOverview(items: CoreRecord[], date: string) {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    if (text(item.evidence_date) && text(item.evidence_date) > date) continue;
    const primary = primaryJudgmentFor(item, date);
    if (!primary || item.scope === "growth_arbitrage") continue;
    const names = groups.get(primary.label) || [];
    names.push(text(item.name) || text(item.instrument_id));
    groups.set(primary.label, names);
  }
  return [...groups]
    .map(([label, names]) => `${label}：${names.join("、")}`)
    .join("；");
}
