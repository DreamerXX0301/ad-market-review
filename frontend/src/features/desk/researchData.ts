import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { stockSummaryMatches } from "../../components/stockExtraMetrics";
import { finite, type PlotData, type Period } from "./deskData";

export function studyReadError(
  section: "本地观察" | "研究历史",
  reason: string,
) {
  const disconnected =
    /^(?:TypeError: )?(?:Failed to fetch|Load failed|Network request failed|NetworkError(?: when attempting to fetch resource)?)\.?$/i.test(
      reason.trim(),
    );
  return (
    section +
    "未载入。" +
    (disconnected ? "无法连接本机服务，请稍后重试。" : reason)
  );
}

export type Security = {
  name: string;
  instrument_id: string;
  date: string;
  kind: "stock" | "index";
  change_pct: number | null;
  is_suggestion?: boolean;
  reason?: string;
};
export type StudyPlot = PlotData & {
  kind: "stock" | "index";
  name: string;
  quote: Row | null;
};
export function studySymbols(
  data: Row | null,
  day: string,
  query: string,
): Security[] | null {
  if (
    !data ||
    data.version !== "research-choices-v1" ||
    !isCalendarDate(day) ||
    data.date !== day ||
    !data.snapshot_id ||
    data.query !== query.trim() ||
    !Array.isArray(data.items) ||
    data.items.length > 9
  )
    return null;
  return data.items.every(
    (r: Row) =>
      r &&
      r.date === day &&
      ["stock", "index"].includes(r.kind) &&
      /^\d{6}\.(SH|SZ|BJ)$/.test(r.instrument_id) &&
      (r.change_pct == null || finite(r.change_pct)),
  ) &&
    new Set(data.items.map((r: Row) => r.instrument_id)).size ===
      data.items.length
    ? data.items
    : null;
}
export function studyPlot(
  r: StudyPlot | null,
  id: string,
  day: string,
  period: Period,
  basis: "none" | "forward" = "none",
) {
  if (
    !r ||
    r.version !== "instrument-window-v1" ||
    !r.snapshot_id ||
    r.date !== day ||
    r.as_of !== day ||
    r.instrument_id !== id ||
    r.period !== period ||
    !["stock", "index"].includes(r.kind) ||
    (r.requested_price_basis ?? "none") !== basis ||
    r.amount_unit !== "CNY" ||
    r.price_unit !== (r.kind === "stock" ? "元" : "点") ||
    !Array.isArray(r.bars) ||
    r.bars.length > 250 ||
    !r.bars.every(
      (b, i) =>
        b &&
        isCalendarDate(b.date) &&
        b.date <= day &&
        (!i || b.date > r.bars[i - 1].date) &&
        [b.open, b.close, b.high, b.low].every((v) => finite(v) && v > 0) &&
        b.high >= Math.max(b.open, b.close) &&
        b.low <= Math.min(b.open, b.close),
    )
  )
    return null;
  if (basis === "forward") {
    const a = r.adjustment;
    if (
      r.kind !== "stock" ||
      a?.anchor !== day ||
      typeof a.usable !== "boolean"
    )
      return null;
    if (
      a.usable
        ? r.price_basis !== "forward_event_affine" ||
          !Number.isSafeInteger(a.events_count) ||
          a.events_count < 0
        : r.price_basis !== "none" ||
          typeof a.reason !== "string" ||
          !a.reason.trim()
    )
      return null;
  } else if (r.price_basis !== "none" || r.adjustment != null) return null;
  const q = r.quote;
  if (
    q &&
    (q.date !== day ||
      !finite(q.close) ||
      q.close <= 0 ||
      (q.amount != null && (!finite(q.amount) || q.amount < 0)))
  )
    return null;
  const tail = r.bars.at(-1);
  if (
    period === "D" &&
    (q ? tail?.date !== day || tail.close !== q.close : tail?.date === day)
  )
    return null;
  return r;
}
export function studyStats(data: Row | null, chart: StudyPlot | null) {
  if (
    !data ||
    !chart ||
    chart.kind !== "stock" ||
    chart.snapshot_id !== data.snapshot_id ||
    !stockSummaryMatches(data, chart.instrument_id, chart.date)
  )
    return null;
  return chart.quote &&
    data.quote_available === true &&
    (data.quote_date !== chart.date || chart.quote.close !== data.close)
    ? null
    : data;
}

export const researchSections = [
  ["overview", "调研总览"],
  ["company", "公司与产业链"],
  ["valuation", "财务与估值"],
  ["news", "事件与风险"],
  ["technical", "趋势与位置"],
  ["evidence", "材料索引"],
] as const;

export const researchFields: Record<string, [string, string][]> = {
  overview: [
    ["调研摘要", "每条判断应能定位编号、披露时间和原始字段。"],
    ["其他线索", "分别列出已确认的事件和待核对的题材关联。"],
  ],
  company: [
    ["主营构成", "查看最近披露的业务、报告期、收入单位和占比。"],
    ["产业链关系", "仅按明确披露的上下游关系列示。题材成员只作线索。"],
  ],
  valuation: [
    ["市值与估值", "分别核对总市值、流通市值、报价日期和估值口径。"],
    ["利润与业绩", "单季、累计、同比基数与披露日分别核对。"],
    ["资产负债与现金流", "本期与前期值需同时核对单位和币种。"],
    ["股东人数", "标注与上一可比期的变化和披露日。"],
    ["机构判断", "按来源区分评级、预测期和目标价。"],
  ],
  news: [
    ["公告与披露", "区分公开日期与资料取得时间，可回查官方原文或 PDF。"],
    ["持股变动", "减持计划、执行进度、结果与回购公告分别核对。"],
    ["其余线索", "同类事件合并后仍可查看单条材料。"],
  ],
  evidence: [
    ["关键词与编号", "按引用查找材料标题、来源、报告期与发布时间。"],
    ["原始字段", "保留缺失的发布时间、比较期和来源说明。"],
    ["待核查问题", "补充研究会留存新报告，原报告的时间与证据保持不变。"],
  ],
};
