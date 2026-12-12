import { list, type Row } from "../../lib/api";
import {
  stockExtraMetrics,
  stockMetricDate,
} from "../../components/stockExtraMetrics";
import { finite } from "./deskData";

export const gainScopeOpts = [
  ["100", "前 100"],
  ["200", "前 200"],
  ["300", "前 300"],
  ["500", "前 500"],
  ["1000", "前 1000"],
  ["all", "全市场"],
  ["none", "未排名"],
] as const;
export const byRankFields = [
  ["change_30d_pct", "30 日涨幅"],
  ["change_pct", "当日涨跌"],
  ["close", "收盘价"],
  ["amount", "成交额"],
  ["limit_up_ytd", "年内涨停"],
  ["last_limit_up_date", "最近确认"],
  ["volume_ratio", "量比读数"],
  ["name", "名称"],
  ["industries", "所属行业"],
  ["topics", "所属题材"],
  ["technical_observation", "技术观察"],
  ["risk_labels", "监管标签"],
  ["board_count", "板高"],
] as const;
export function rankMetrics(r: Row, date: string) {
  const id = r.instrument_id || "";
  const { annual, recent } = stockExtraMetrics(
    { ...r, data_date: date },
    id,
    date,
  );
  const start = stockMetricDate(r.return_30d_start);
  const end = stockMetricDate(r.return_30d_end);
  const inScope = end === date && !!start && start < date;
  const ranked =
    inScope &&
    Number.isSafeInteger(r.rank) &&
    r.rank > 0 &&
    finite(r.change_30d_pct);
  const carried = (["start", "end"] as const).flatMap((k) => {
    const time = stockMetricDate(r["return_30d_" + k + "_quote_date"]);
    const day = k === "start" ? start : end;
    return time && day && time < day
      ? [(k === "start" ? "起算" : "观察") + "日停牌，取 " + time + " 收盘"]
      : [];
  });
  const price = r.return_30d_price_basis;
  const evidence =
    price === "forward_event_affine"
      ? "已核验事件前复权"
      : price === "none"
        ? "原始端点"
        : "待核";
  return {
    annual,
    recent,
    ranked,
    carried,
    evidence,
    start,
    end,
    change: ranked ? r.change_30d_pct : null,
    reason:
      r.return_30d_reason ||
      (!inScope ? "区间端点与所选观察日不一致或尚未留存。" : ""),
  };
}
export function gainersBoardParam(board: string) {
  return board === "all" ? "" : "&gainers_board=" + encodeURIComponent(board);
}

export const expandedRankKeys = new Set([
  "amount",
  "board_count",
  "volume_ratio",
]);
export function rankColumns(full: boolean) {
  const fields = [
    ["name", "股票"],
    ["change_30d_pct", "近 30 日"],
    ["change_pct", "今日涨跌"],
    ["close", "收盘价"],
    ["limit_up_ytd", "年内涨停"],
    ["last_limit_up_date", "最近确认"],
    ["industries", "行业", "industry-col"],
    ["topics", "题材", "topic-col"],
    ["amount", "成交额"],
    ["board_count", "连板高度"],
    ["volume_ratio", "量比读数"],
    ["technical_observation", "技术观察", "technical-col"],
    ["risk_labels", "监管标签", "risk-col"],
  ] as const;
  return fields.filter(([key]) => full || !expandedRankKeys.has(key));
}

// “topics” 有时还包含已在 “industries” 中列出的同一条行业归属。
export function rankTags(row: Row) {
  const seen = new Set<string>();
  const industries: Row[] = [],
    topics: Row[] = [];
  for (const tag of [...list(row.industries), ...list(row.topics)]) {
    if (!tag?.name) continue;
    const key = [tag.source, tag.topic_id || tag.name].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    if (tag.kind === "industry" || row.industries?.includes(tag))
      industries.push(tag);
    else topics.push(tag);
  }
  return { industries, topics };
}
