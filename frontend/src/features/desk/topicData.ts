import type { Row } from "../../lib/api";
import type { SortControl, SortField } from "./tableOrder";
import type { MarketSort } from "../market/marketPresentation";
import {
  topicMarketValue,
  topicMemberCount,
  visibleTopicMarketColumns,
  type TopicMarketColumn,
  type TopicRangeDraft,
} from "../topics/topicMarketPresentation";

export const topicLabels: Record<TopicMarketColumn["key"], string> = {
  daily_return_pct: "当日涨跌幅",
  return_7d_pct: "近 7 日",
  daily_limit_up_count: "收盘涨停",
  return_30d_pct: "近 30 日",
  range_return_pct: "区间涨跌幅",
  range_limit_up_count: "区间涨停家数",
  member_count: "当前成分",
};
export function topicColumns(start: string): TopicMarketColumn[] {
  return [...visibleTopicMarketColumns(start), topicMemberCount];
}
export function withoutPeriod(draft: TopicRangeDraft) {
  const next = { ...draft };
  delete next.range_return_pct;
  delete next.range_limit_up_count;
  return next;
}
const collate = new Intl.Collator("zh-CN", { numeric: true });
export function sortTopics(
  rows: Row[],
  sort: MarketSort,
  metrics: Map<string, Row>,
) {
  const column = topicColumns("range").find((v) => v.key === sort.key);
  const value = (r: Row) =>
    column
      ? topicMarketValue(
          column.key === "member_count"
            ? r.member_count
            : metrics.get(r.topic_id)?.[column.key],
          column.unit,
        )
      : null;
  return [...rows].sort((a, b) => {
    const names =
      collate.compare(a.name, b.name) || a.topic_id.localeCompare(b.topic_id);
    const dir = sort.order === "asc" ? 1 : -1;
    if (!column) return dir * names;
    const x = value(a),
      y = value(b);
    if (x === null || y === null) return x === y ? names : x === null ? 1 : -1;
    return (x - y) * dir || names;
  });
}

export type TopicHeader = readonly [string | null, string];
export const memberHeaders: readonly TopicHeader[] = [
  [null, "选择"],
  ["name", "股票"],
  ["change_pct", "涨跌"],
  ["change_30d_pct", "近 30 日"],
  ["return_ytd_pct", "年内"],
  ["limit_up_30d", "近 30 日涨停"],
  ["limit_up_ytd", "年内涨停"],
  ["last_limit_up_date", "最近确认"],
  ["matched_topics", "当前分类"],
  ["watchlist", "自选"],
];
export const allMemberHeaders: readonly TopicHeader[] = [
  ...memberHeaders,
  ["code", "代码"],
  ["board_label", "板别"],
  ["close", "收盘价"],
  ["amount", "成交额"],
  ["turnover_rate", "换手率"],
  ["sessions_since_limit_up", "距涨停交易日"],
  ["industries", "行业"],
  ["topics", "全部归属"],
  ["events", "事件"],
];

// DataRows renders sort buttons for the supported fields. Ranking happens
// upstream, before the server page or directory interval has been sliced.
export function topicHeaders(
  columns: readonly TopicHeader[],
  sort: MarketSort,
  change: (v: MarketSort) => void,
) {
  const sortControl: SortControl = {
    column: columns.findIndex(([key]) => key === sort.key),
    direction: sort.order,
    onChange: (column, order) => {
      const key = columns[column]?.[0];
      if (key) change({ key, order });
    },
  };
  const sortBy: SortField<Row>[] = columns.map(([key]) =>
    key ? (r) => r[key] : null,
  );
  return { heads: columns.map(([, label]) => label), sortBy, sortControl };
}

export function topicMembersPath(
  ids: string[],
  match: string,
  boards: string[],
  query: string,
  sort: MarketSort,
  page: number,
) {
  if (!ids.length) return null;
  const p = new URLSearchParams({
    match,
    sort_by: sort.key,
    sort_order: sort.order,
    limit: "25",
    offset: String(page * 25),
  });
  if (query) p.set("query", query);
  for (const id of ids) p.append("topic_ids", id);
  for (const board of boards) p.append("boards", board);
  return "/topic-members?" + p;
}

// Preserve the public free-text field, including definitions saved before the
// separate note input existed. An edit never removes pre-existing text.
const marker = "\n\n分类依据：";
export function topicDefinition(text: string) {
  const i = text.lastIndexOf(marker);
  return i === -1
    ? { definition: text, note: "" }
    : { definition: text.slice(0, i), note: text.slice(i + marker.length) };
}
export function topicDescription(definition: string, note: string) {
  return definition + (note.trim() ? marker + note.trim() : "");
}
export function countText(r: Row) {
  return Number.isSafeInteger(r.member_count)
    ? r.member_count + " 家"
    : r.observed_member_count > 0
      ? "至少 " + r.observed_member_count + " 家"
      : "待核验";
}
export const topicKinds = [
  ["all", "全部分类"],
  ["concept", "概念题材"],
  ["industry", "行业"],
  ["manual", "人工研究"],
] as const;
export const matchItems = [
  ["all", "交集"],
  ["any", "并集"],
] as const;
