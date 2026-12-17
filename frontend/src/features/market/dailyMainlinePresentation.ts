import type { Row } from "../../lib/api";
import type { ManualTopicOverride } from "./TopicAdjustmentDialog";

export type SystemMainlineMember = {
  instrument_id: string;
  source_reason: string | null;
  matched_tag: string | null;
  matched_tags: string[];
  manual_override?: ManualTopicOverride;
  source: string | null;
  source_ref: {
    snapshot_id: string;
    date: string;
    endpoint: string;
    field_path: string;
  };
  closing_pool_refs: {
    source?: string | null;
    path?: string | null;
    raw_sha256?: string;
    purpose: "closing_event_only";
  }[];
};
export type SystemMainlineGroup = {
  key: string;
  name: string;
  kind: "direction" | "catalyst";
  grouping_rule: string;
  labels: string[];
  count: number;
  manual_count?: number;
  state?: "candidate";
  max_known_height: number | null;
  high_stock_ids: string[];
  members: SystemMainlineMember[];
};
export type SystemMainlines = {
  algorithm_version: string;
  source_kind: "local_source_synthesis";
  state: "candidate" | "unavailable";
  date: string;
  snapshot_id: string;
  groups: SystemMainlineGroup[];
  other_groups: SystemMainlineGroup[];
  related_groups?: SystemMainlineGroup[];
  individual_cues: SystemMainlineMember[];
  missing_reason: SystemMainlineMember[];
  coverage: {
    scope: string;
    confirmed_sample_count: number;
    focus_count: number;
    other_count: number;
    individual_count: number;
    missing_reason_count: number;
    rejected_row_count: number;
    [key: string]: unknown;
  };
  reason: string | null;
  notice: string;
};
export type MainlineSourceItem = {
  stock: Row;
  sourceReason: string;
  height: number | null;
  evidence: SystemMainlineMember;
};
export type MainlineDirection = {
  key: string;
  name: string;
  kind: "direction" | "catalyst";
  items: MainlineSourceItem[];
  count: number;
  manualCount: number;
  maxKnownHeight: number | null;
};
export type DailyMainlineDisplay = {
  available: boolean;
  total: number;
  classifiedCount: number;
  sourceReasonCount: number;
  groups: MainlineDirection[];
  otherGroups: MainlineDirection[];
  relatedGroups: MainlineDirection[];
  individualCues: MainlineSourceItem[];
  missingReasonCount: number;
  sourceGapCount: number;
  globalHigh: { height: number | null; stocks: Row[]; unknownCount: number };
};
const object = (value: unknown): value is Row =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function validManualOverride(
  value: unknown,
  date: string,
): value is ManualTopicOverride {
  if (
    !object(value) ||
    typeof value.topic_id !== "string" ||
    !value.topic_id.trim() ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    (value.kind !== "concept" && value.kind !== "industry")
  )
    return false;
  const dated =
    value.effective_date === date &&
    typeof value.source_date === "string" &&
    day(value.source_date) &&
    (value.inherited === true
      ? value.source_date < date
      : value.inherited === false && value.source_date === date);
  if (value.read_only === true)
    return (
      dated &&
      value.revision === undefined &&
      value.recorded_at_ms === undefined
    );
  if (
    value.read_only !== undefined ||
    typeof value.revision !== "string" ||
    !value.revision.trim()
  )
    return false;
  return (
    (value.effective_date === undefined &&
      value.recorded_at_ms === undefined &&
      value.source_date === undefined &&
      value.inherited === undefined) ||
    (dated &&
      Number.isSafeInteger(value.recorded_at_ms) &&
      value.recorded_at_ms > 0)
  );
}

export function placementLabel(value: ManualTopicOverride) {
  return (value.inherited ? "连板沿用" : "手工归类") + " · " + value.name;
}

export function placementTime(value: ManualTopicOverride) {
  if (value.read_only)
    return (
      value.source_date +
      " 归类" +
      (value.inherited ? " · " + value.effective_date + " 沿用" : " · 当日展示")
    );
  if (!value.recorded_at_ms || !value.source_date || !value.effective_date)
    return "录入时间待核";
  const stamp = new Date(value.recorded_at_ms + 8 * 3_600_000);
  if (!Number.isFinite(stamp.getTime())) return "录入时间待核";
  return (
    stamp.toISOString().slice(0, 19).replace("T", " ") +
    "（北京时间）" +
    (stamp.toISOString().slice(0, 10) > value.source_date
      ? "事后补录"
      : "录入") +
    " · " +
    value.source_date +
    " 归类" +
    (value.inherited ? " · " + value.effective_date + " 沿用" : " · 当日展示")
  );
}

export function directionOrigin(key: string, kind?: string) {
  if (key.startsWith("archive:"))
    return "原档 " + key.split(":").slice(2).join(":");
  if (key.startsWith("source-industry:")) return "来源行业";
  if (key.startsWith("manual:"))
    return kind === "industry" ? "手工行业" : "手工概念";
  return "来源方向";
}
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const stockId = (value: unknown): value is string =>
  typeof value === "string" && /^\d{6}\.(SH|SZ|BJ)$/.test(value);
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const differs = (row: Row, key: string, expected: unknown) =>
  Object.hasOwn(row, key) && row[key] !== expected;
const hasRawQuote = (stock: Row) =>
  positive(stock.close) &&
  positive(stock.volume) &&
  !differs(stock, "price_basis", "none");
const emptyReasons = new Set([
  "未知",
  "暂无",
  "暂无数据",
  "未提供",
  "未归因",
  "待核验",
  "无",
  "其他",
  "n/a",
  "na",
  "none",
  "null",
  "unknown",
  "--",
  "-",
  "—",
  "–",
]);
// This is the backend's missing-text predicate, not a direction classifier.
const hasSourceReason = (text: string) =>
  text.split(/[+＋]/).some((part) => {
    const tag = part.trim();
    return !emptyReasons.has(tag.toLowerCase()) && /[\p{L}\p{N}_]/u.test(tag);
  });
const day = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !value.startsWith("0000-") &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** Only dated display facts can nominate a high observation; raw counts do not. */
export function confirmedMainlineHeight(
  stock: Row,
  date: string,
  snapshotId: unknown,
): number | null {
  const facts = stock.board_presentation;
  const height = object(facts) && object(facts.height) ? facts.height : null;
  return typeof snapshotId === "string" &&
    !!snapshotId &&
    stock.date === date &&
    stock.snapshot_id === snapshotId &&
    hasRawQuote(stock) &&
    !differs(stock, "trade_date", date) &&
    !differs(stock, "evidence_date", date) &&
    !differs(stock, "kind", "stock") &&
    object(facts) &&
    facts.version === "dated-stock-board-presentation-v1" &&
    facts.date === date &&
    facts.snapshot_id === snapshotId &&
    facts.instrument_id === stock.instrument_id &&
    height?.state === "confirmed" &&
    height.source_date === date &&
    typeof height.label === "string" &&
    !!height.label.trim() &&
    count(height.value) &&
    height.value > 0
    ? height.value
    : null;
}

/** Validate the backend partition rather than recreating a Chinese classifier. */
export function buildDailyMainlineDisplay(
  date: string,
  rows: Row[],
  system: unknown,
  snapshotId: unknown,
): DailyMainlineDisplay {
  const identities = new Map<string, Row>();
  const conflicting = new Set<string>();
  const bound =
    day(date) && typeof snapshotId === "string" && !!snapshotId.trim();
  for (const stock of rows) {
    if (
      !bound ||
      !object(stock) ||
      !stockId(stock.instrument_id) ||
      stock.date !== date ||
      stock.snapshot_id !== snapshotId ||
      stock.limit_up_state !== true ||
      !hasRawQuote(stock) ||
      differs(stock, "trade_date", date) ||
      differs(stock, "evidence_date", date) ||
      differs(stock, "kind", "stock")
    )
      continue;
    const previous = identities.get(stock.instrument_id);
    if (
      previous &&
      ((previous.reason ?? null) !== (stock.reason ?? null) ||
        confirmedMainlineHeight(previous, date, snapshotId) !==
          confirmedMainlineHeight(stock, date, snapshotId))
    )
      conflicting.add(stock.instrument_id);
    else if (!previous) identities.set(stock.instrument_id, stock);
  }
  for (const id of conflicting) identities.delete(id);
  const known = [...identities.values()].map((stock) => ({
    stock,
    height: confirmedMainlineHeight(stock, date, snapshotId),
  }));
  const maximum =
    known.reduce((value, item) => Math.max(value, item.height || 0), 0) || null;
  const empty: DailyMainlineDisplay = {
    available: false,
    total: identities.size,
    classifiedCount: 0,
    sourceReasonCount: 0,
    groups: [],
    otherGroups: [],
    relatedGroups: [],
    individualCues: [],
    missingReasonCount: 0,
    sourceGapCount: 0,
    globalHigh: {
      height: maximum,
      stocks:
        maximum == null
          ? []
          : known
              .filter((item) => item.height === maximum)
              .map((item) => item.stock),
      unknownCount: known.filter((item) => item.height == null).length,
    },
  };
  if (
    !bound ||
    conflicting.size ||
    !object(system) ||
    ![
      "source-reason-directions-v2",
      "source-reason-directions-v3",
      "source-reason-directions-v4",
      "source-reason-directions-v5",
    ].includes(system.algorithm_version) ||
    system.source_kind !== "local_source_synthesis" ||
    system.state !== "candidate" ||
    system.date !== date ||
    system.snapshot_id !== snapshotId ||
    !Array.isArray(system.groups) ||
    system.groups.length > 3 ||
    !Array.isArray(system.other_groups) ||
    !Array.isArray(system.individual_cues) ||
    !Array.isArray(system.missing_reason) ||
    !object(system.coverage) ||
    system.coverage.scope !== "local_confirmed_sample_only"
  )
    return empty;
  const seen = new Set<string>();
  const manuallyPlaced = new Map<
    string,
    { key: string; placement: ManualTopicOverride }
  >();
  const groupKeys = new Set<string>();
  const member = (
    value: unknown,
    category: "group" | "individual" | "missing",
    seenIds = seen,
  ): MainlineSourceItem | null => {
    if (
      !object(value) ||
      !stockId(value.instrument_id) ||
      seenIds.has(value.instrument_id)
    )
      return null;
    const stock = identities.get(value.instrument_id);
    const reference = value.source_ref;
    if (
      !stock ||
      !object(reference) ||
      reference.date !== date ||
      reference.snapshot_id !== snapshotId ||
      reference.endpoint !== "/api/v1/market/ladder" ||
      reference.field_path !==
        `items[instrument_id="${value.instrument_id}"].reason`
    )
      return null;
    const rawReason = value.source_reason;
    if (rawReason != null && typeof rawReason !== "string") return null;
    const manual = value.manual_override;
    if (
      manual != null &&
      (!validManualOverride(manual, date) || category !== "group")
    )
      return null;
    const text = rawReason ?? "";
    if (
      text !== (stock.reason ?? "") ||
      (!manual &&
        (category === "missing"
          ? hasSourceReason(text)
          : !hasSourceReason(text))) ||
      !Array.isArray(value.matched_tags) ||
      !value.matched_tags.every(
        (tag: unknown) => typeof tag === "string" && !!tag.trim(),
      ) ||
      new Set(value.matched_tags).size !== value.matched_tags.length ||
      (value.matched_tag !== null && typeof value.matched_tag !== "string") ||
      (value.matched_tag ?? "") !== (value.matched_tags[0] || "") ||
      (category === "group" && !manual && !value.matched_tags.length) ||
      ((category === "missing" || manual) && value.matched_tags.length) ||
      (manual && value.matched_tag !== null)
    )
      return null;
    const tags = text.split(/[+＋]/).map((tag: string) => tag.trim());
    if (!value.matched_tags.every((tag: string) => tags.includes(tag)))
      return null;
    const evidence: SystemMainlineMember = {
      instrument_id: value.instrument_id,
      source_reason: rawReason ?? null,
      matched_tag: value.matched_tag,
      matched_tags: [...value.matched_tags],
      ...(manual ? { manual_override: manual } : {}),
      source: typeof value.source === "string" ? value.source : null,
      source_ref: {
        snapshot_id: reference.snapshot_id,
        date: reference.date,
        endpoint: reference.endpoint,
        field_path: reference.field_path,
      },
      closing_pool_refs: Array.isArray(value.closing_pool_refs)
        ? value.closing_pool_refs
            .filter(
              (ref: unknown) =>
                object(ref) && ref.purpose === "closing_event_only",
            )
            .map((ref: Row) => ({
              purpose: "closing_event_only" as const,
              ...(typeof ref.source === "string" ? { source: ref.source } : {}),
              ...(typeof ref.path === "string" ? { path: ref.path } : {}),
              ...(typeof ref.raw_sha256 === "string" &&
              /^[a-fA-F0-9]{64}$/.test(ref.raw_sha256)
                ? { raw_sha256: ref.raw_sha256 }
                : {}),
            }))
        : [],
    };
    seenIds.add(value.instrument_id);
    return {
      stock,
      sourceReason: text,
      height: confirmedMainlineHeight(stock, date, snapshotId),
      evidence,
    };
  };
  const direction = (
    value: unknown,
    scope: "focus" | "other" | "related",
    keys = groupKeys,
  ): MainlineDirection | null => {
    if (
      !object(value) ||
      typeof value.key !== "string" ||
      !value.key ||
      keys.has(value.key) ||
      typeof value.name !== "string" ||
      !value.name.trim() ||
      !["direction", "catalyst"].includes(value.kind) ||
      (scope !== "other" && value.kind !== "direction") ||
      typeof value.grouping_rule !== "string" ||
      !value.grouping_rule ||
      !Array.isArray(value.members) ||
      !count(value.count) ||
      value.count !== value.members.length ||
      value.count < (scope === "focus" ? 3 : scope === "other" ? 1 : 2) ||
      !Array.isArray(value.labels) ||
      !value.labels.every(
        (label: unknown) => typeof label === "string" && !!label.trim(),
      ) ||
      new Set(value.labels).size !== value.labels.length
    )
      return null;
    const items: MainlineSourceItem[] = [];
    const groupMembers = scope === "related" ? new Set<string>() : seen;
    for (const entry of value.members) {
      const item = member(entry, "group", groupMembers);
      const manual = item?.evidence.manual_override;
      const primary = item && manuallyPlaced.get(item.stock.instrument_id);
      if (
        !item ||
        (scope === "related" &&
          ((manual
            ? system.algorithm_version !== "source-reason-directions-v5" ||
              !primary ||
              primary.key !== value.key ||
              primary.placement.topic_id !== manual.topic_id ||
              primary.placement.kind !== manual.kind ||
              primary.placement.revision !== manual.revision ||
              primary.placement.source_date !== manual.source_date ||
              primary.placement.recorded_at_ms !== manual.recorded_at_ms
            : !!primary) ||
            !seen.has(item.stock.instrument_id))) ||
        (manual && (value.kind !== "direction" || manual.name !== value.name))
      )
        return null;
      if (manual && scope !== "related")
        manuallyPlaced.set(item.stock.instrument_id, {
          key: value.key,
          placement: manual,
        });
      items.push(item);
    }
    const manualCount = items.filter(
      (item) => item.evidence.manual_override,
    ).length;
    const labels = new Set(items.flatMap((item) => item.evidence.matched_tags));
    if (
      (value.count === 1 && !manualCount) ||
      (value.manual_count !== undefined &&
        value.manual_count !== manualCount) ||
      labels.size !== value.labels.length ||
      !value.labels.every((label: string) => labels.has(label))
    )
      return null;
    keys.add(value.key);
    return {
      key: value.key,
      name: value.name,
      kind: value.kind,
      items,
      count: items.length,
      manualCount,
      maxKnownHeight: items.reduce<number | null>(
        (maximum, item) =>
          item.height == null ? maximum : Math.max(maximum || 0, item.height),
        null,
      ),
    };
  };
  const groups: MainlineDirection[] = [],
    otherGroups: MainlineDirection[] = [],
    individuals: MainlineSourceItem[] = [];
  for (const value of system.groups) {
    const item = direction(value, "focus");
    if (!item) return empty;
    groups.push(item);
  }
  for (const value of system.other_groups) {
    const item = direction(value, "other");
    if (!item) return empty;
    otherGroups.push(item);
  }
  for (const value of system.individual_cues) {
    const item = member(value, "individual");
    if (!item) return empty;
    individuals.push(item);
  }
  for (const value of system.missing_reason)
    if (!member(value, "missing")) return empty;
  const expected = {
    focus_count: groups.reduce((n, group) => n + group.count, 0),
    other_count: otherGroups.reduce((n, group) => n + group.count, 0),
    individual_count: individuals.length,
    missing_reason_count: system.missing_reason.length,
  };
  const coverage = system.coverage;
  if (
    !Object.entries(expected).every(
      ([key, value]) => count(coverage[key]) && coverage[key] === value,
    ) ||
    !count(coverage.confirmed_sample_count) ||
    coverage.confirmed_sample_count !== seen.size ||
    !count(coverage.rejected_row_count) ||
    seen.size > identities.size
  )
    return empty;
  const relatedGroups: MainlineDirection[] = [];
  if (
    system.algorithm_version !== "source-reason-directions-v2" &&
    system.related_groups !== undefined
  ) {
    if (!Array.isArray(system.related_groups)) return empty;
    const relatedKeys = new Set<string>();
    for (const value of system.related_groups) {
      const item = direction(value, "related", relatedKeys);
      if (!item) return empty;
      relatedGroups.push(item);
    }
  }
  const eligibleKnown = known.filter((item) =>
    seen.has(item.stock.instrument_id),
  );
  const eligibleMaximum =
    eligibleKnown.reduce(
      (value, item) => Math.max(value, item.height || 0),
      0,
    ) || null;
  return {
    ...empty,
    available: true,
    total: seen.size,
    classifiedCount: seen.size,
    sourceReasonCount: eligibleKnown.filter(
      ({ stock }) =>
        typeof stock.reason === "string" && hasSourceReason(stock.reason),
    ).length,
    groups,
    otherGroups,
    relatedGroups,
    individualCues: individuals,
    missingReasonCount: system.missing_reason.length,
    sourceGapCount: Math.max(
      identities.size - seen.size,
      coverage.rejected_row_count,
    ),
    globalHigh: {
      height: eligibleMaximum,
      stocks:
        eligibleMaximum == null
          ? []
          : eligibleKnown
              .filter((item) => item.height === eligibleMaximum)
              .map((item) => item.stock),
      unknownCount: eligibleKnown.filter((item) => item.height == null).length,
    },
  };
}
