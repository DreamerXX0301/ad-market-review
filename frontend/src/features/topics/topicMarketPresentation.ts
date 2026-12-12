import type { Row } from "../../lib/api";

export const topicMarketColumns = [
  { key: "daily_return_pct", label: "当日涨跌幅", unit: "%" },
  { key: "return_7d_pct", label: "近 7 交易日涨跌幅", unit: "%" },
  { key: "daily_limit_up_count", label: "当日收盘涨停", unit: "家" },
  { key: "return_30d_pct", label: "近 30 交易日涨跌幅", unit: "%" },
  { key: "range_return_pct", label: "区间涨跌幅", unit: "%" },
  { key: "range_limit_up_count", label: "区间涨停家数", unit: "家" },
] as const;

export const topicMemberCount = {
  key: "member_count",
  label: "当前成分",
  unit: "家",
} as const;
export type TopicMarketColumn =
  (typeof topicMarketColumns)[number] | typeof topicMemberCount;
export type TopicMarketField = TopicMarketColumn["key"];
export type TopicMarketStage = "empty" | "day" | "full";
export type TopicRangeDraft = Partial<
  Record<TopicMarketField, { min: string; max: string }>
>;
type TopicRanges = Partial<
  Record<TopicMarketField, { min?: number; max?: number }>
>;

export function topicMarketValue(
  value: unknown,
  unit: TopicMarketColumn["unit"],
) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    (unit === "%" || (Number.isSafeInteger(value) && value >= 0))
    ? value
    : null;
}

export function visibleTopicMarketColumns(rangeStart: string) {
  return topicMarketColumns.filter(
    ({ key }) => rangeStart || !key.startsWith("range_"),
  );
}

export function topicMarketFieldReady(
  field: TopicMarketField,
  stage: TopicMarketStage,
) {
  return (
    field === "member_count" ||
    stage === "full" ||
    (stage === "day" &&
      (field === "daily_return_pct" || field === "daily_limit_up_count"))
  );
}

export function parseTopicMarketRanges(
  draft: TopicRangeDraft,
  columns: readonly TopicMarketColumn[],
): { ranges: TopicRanges; error?: string } {
  const ranges: TopicRanges = {};
  for (const { key, label, unit } of columns) {
    const limit = draft[key];
    if (!limit) continue;
    const minText = limit.min.trim();
    const maxText = limit.max.trim();
    if (!minText && !maxText) continue;
    const parse = (text: string) =>
      (unit === "家" ? /^\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/).test(text)
        ? topicMarketValue(Number(text), unit)
        : null;
    const min = minText ? parse(minText) : undefined;
    const max = maxText ? parse(maxText) : undefined;
    if (min === null || max === null)
      return {
        ranges: {},
        error: `${label}须填写${unit === "家" ? "非负整数" : "百分数"}。`,
      };
    if (min !== undefined && max !== undefined && min > max)
      return { ranges: {}, error: `${label}的下限须小于或等于上限。` };
    ranges[key] = { min, max };
  }
  return { ranges };
}

export function topicPassesMarketRanges(
  row: Row | undefined,
  ranges: TopicRanges,
) {
  return [...topicMarketColumns, topicMemberCount].every(({ key, unit }) => {
    const range = ranges[key];
    if (!range) return true;
    const value = topicMarketValue(row?.[key], unit);
    return (
      value !== null &&
      (range.min === undefined || value >= range.min) &&
      (range.max === undefined || value <= range.max)
    );
  });
}

export function topicIntervalDays(
  dates: readonly string[],
  start: string,
  end: string,
) {
  const first = dates.indexOf(start);
  const last = dates.indexOf(end);
  return first >= 0 && last >= first ? last - first + 1 : 0;
}

export function topicMarketRequest(
  date: string,
  snapshot: string,
  rangeStart: string,
  options: { view?: "day" | "7d"; revision?: string } = {},
) {
  if (!date || !snapshot) return null;
  const params = new URLSearchParams({ as_of: date, snapshot_id: snapshot });
  if (options.view) params.set("view", options.view);
  else {
    if (rangeStart) params.set("range_start", rangeStart);
    if (options.revision) params.set("revision", options.revision);
  }
  return "/topics/market-metrics?" + params;
}

export function topicMarketRows(
  packet: Row | null,
  date: string,
  snapshot: string,
  rangeStart: string,
  revision?: string,
) {
  return packet &&
    packet.date === date &&
    packet.snapshot_id === snapshot &&
    (packet.range_start ?? "") === rangeStart &&
    (!revision || packet.revision === revision) &&
    Array.isArray(packet.items)
    ? (packet.items as Row[])
    : null;
}

export function topicMarketDay(
  packet: Row | null,
  date: string,
  snapshot: string,
) {
  const rows = topicMarketRows(packet, date, snapshot, "");
  const revision: unknown = packet?.revision;
  return rows &&
    typeof revision === "string" &&
    revision.length === 64 &&
    /^[a-f0-9]+$/.test(revision)
    ? { rows, revision }
    : null;
}

export function topicSourceCode(row: Row | undefined): string {
  return row?.source === "fuyao" && /^\d{6}\.(TI|SH|SZ)$/.test(row.topic_code)
    ? row.topic_code
    : "";
}
