import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";

export type Relationship = {
  name: string;
  kind: "industry" | "concept" | "manual" | "related";
  date: string;
  source: string;
};
export type RelationshipScope = "frozen" | "dated" | "current";

const array = (value: unknown): Row[] =>
  Array.isArray(value)
    ? value.filter((r) => r && typeof r === "object" && !Array.isArray(r))
    : [];
const validDay = (value: unknown): value is string =>
  typeof value === "string" && isCalendarDate(value);
const hasDate = (value: unknown) => value != null && value !== "";

/** Choose just one scope. A missing dated relationship must never fall through
 * to a current catalog or a name guessed from a price move. */
export function relatedTopics(
  row: Row | undefined | null,
  day: string,
  scope: RelationshipScope = "frozen",
) {
  const result: Relationship[] = [];
  if (!row || !validDay(day)) return result;
  const current = scope === "current";
  const stamp = current
    ? row.current_topics_observed_date
    : scope === "dated"
      ? (row.topics_date ?? row.topics_observed_date)
      : null;
  if (hasDate(stamp) && (!validDay(stamp) || stamp > day)) return result;
  const seen = new Set<string>();
  function add(values: unknown, assume?: Relationship["kind"]) {
    for (const raw of array(values)) {
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      const kind =
        raw.kind === "industry"
          ? "industry"
          : raw.kind === "concept"
            ? "concept"
            : raw.kind === "manual" || raw.origin === "manual"
              ? "manual"
              : assume || "related";
      if (
        !name ||
        (raw.kind && !["industry", "concept", "manual"].includes(raw.kind))
      )
        continue;
      const date =
        raw.effective_date ??
        raw.member_date ??
        raw.members_observed_date ??
        raw.source_observed_date ??
        raw.observed_date ??
        stamp;
      if (hasDate(date) && (!validDay(date) || date > day)) continue;
      if (kind === "manual" && (scope === "frozen" || !validDay(date)))
        continue;
      const key = kind + "|" + name;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        name,
        kind,
        date: validDay(date) ? date : "",
        source: typeof raw.source === "string" ? raw.source : "",
      });
    }
  }
  if (scope === "frozen") add(row.themes);
  else {
    add(current ? row.current_industries : row.industries, "industry");
    add(current ? row.current_topics : row.topics);
  }
  return result;
}

export function relationshipSample(items: Relationship[], max: number) {
  const industry = items.find((r) => r.kind === "industry");
  return [
    ...(industry ? [industry] : []),
    ...items.filter((r) => r.kind !== "industry"),
    ...items.filter((r) => r.kind === "industry" && r !== industry),
  ].slice(0, max);
}
/** An event explanation is independent of membership. Its clock is the
 * selected monitor date, which may precede the latest business close. */
export function sourceReason(
  row: Row | null | undefined,
  day: string | undefined,
  id: string | undefined,
) {
  if (
    !row ||
    !id ||
    row.instrument_id !== id ||
    !validDay(day) ||
    !validDay(row.date) ||
    row.date >= day ||
    row.source !== "limit_up_pool" ||
    typeof row.reason !== "string" ||
    !row.reason.trim()
  )
    return null;
  const reason = row.reason.trim();
  // Keep the complete leading source labels. Free-form analysis and negative
  // phrases must not be reclassified as a confirmed industry membership.
  const tags = reason
    .split(/[+＋]/)
    .map((t) => t.trim())
    .filter(Boolean);
  return {
    date: row.date,
    reason,
    head:
      tags.length >= 2 && tags[0].length + tags[1].length <= 17
        ? tags.slice(0, 2).join(" · ")
        : tags[0] || reason,
    height:
      Number.isSafeInteger(row.board_count) && row.board_count > 0
        ? row.board_count
        : null,
  };
}

/** Match the first visible industry, followed by the dated reason or first concept. */
export function relationshipKey(
  row: Row,
  day: string,
  scope: RelationshipScope,
  historyDay?: string,
) {
  const entries = relationshipSample(relatedTopics(row, day, scope), 2);
  const industry = entries[0]?.kind === "industry" ? entries[0] : null;
  const prior = sourceReason(
    row.previous_limit_reason,
    historyDay,
    row.instrument_id,
  );
  return (
    (prior ? [industry?.name, prior.head] : entries.map((item) => item.name))
      .filter(Boolean)
      .join(" ") || null
  );
}
