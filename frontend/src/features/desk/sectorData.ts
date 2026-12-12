import { useMemo } from "react";
import { useApi, type Row } from "../../lib/api";
import {
  topicMarketRequest,
  topicMarketRows,
  topicMarketValue,
} from "../topics/topicMarketPresentation";
import { isCalendarDate } from "../../components/marketDate";
import { finite, type Period, type PlotData } from "./deskData";
import {
  sectorExplorerId,
  sectorExplorerGroups,
} from "../market/sectorExplorerPresentation";

export const sectorCode = (r: Row) =>
  String(r.topic_code || r.thscode || r.source_code || r.topic_id || "");
export const validSectorCode = (code: string) =>
  /^\d{6}\.(TI|SH|SZ)$/.test(code);
export function sectorWindowPath(
  code: string,
  date: string,
  period: Period,
  window: 20 | 250,
) {
  if (
    !validSectorCode(code) ||
    !isCalendarDate(date) ||
    (window === 20 && period !== "D")
  )
    return null;
  return (
    "/market/desk/sector-chart?" +
    new URLSearchParams({
      date,
      topic_code: code,
      period,
      window: String(window),
    })
  );
}

function bounded(
  p: Row | null,
  id: string,
  date: string,
  head: string,
  period: Period,
  window: 20 | 250,
) {
  if (
    !head ||
    !p ||
    p.version !== "sector-window-v1" ||
    p.date !== date ||
    p.as_of !== date ||
    p.instrument_id !== id ||
    !validSectorCode(id) ||
    p.window !== window ||
    p.period !== period ||
    p.snapshot_id !== head ||
    p.price_basis !== "none" ||
    p.price_unit !== "点" ||
    p.amount_unit !== "CNY" ||
    !Array.isArray(p.bars) ||
    p.bars.length > window
  )
    return false;
  return p.bars.every(
    (r: Row, i: number) =>
      r &&
      isCalendarDate(r.date) &&
      r.date <= date &&
      (!i || p.bars[i - 1].date < r.date) &&
      finite(r.close) &&
      r.close > 0,
  );
}

export function sectorPlot(
  p: PlotData | null,
  id: string,
  date: string,
  head: string,
  period: Period,
) {
  if (
    !p ||
    !bounded(p, id, date, head, period, 250) ||
    p.bars.some(
      (r) =>
        ![r.open, r.high, r.low].every((v) => finite(v) && v > 0) ||
        r.low > Math.min(r.open, r.close) ||
        r.high < Math.max(r.open, r.close),
    )
  )
    return null;
  return p;
}

export function sectorTrend(
  row: Row,
  packet: Row | null,
  date: string,
  head: string,
) {
  if (
    !packet ||
    !bounded(packet, sectorCode(row), date, head, "D", 20) ||
    packet.bars.length !== 20 ||
    row.quote_date !== date ||
    !finite(row.close)
  )
    return null;
  const bars: { date: string; close: number }[] = packet.bars;
  return bars[19].date === date &&
    Math.abs(row.close - bars[19].close) < 0.00001
    ? bars
    : null;
}

/** A list change, market refresh or unmatched date invalidates the entire comparison. */
export function sameSectorSeries(
  rows: Row[],
  packets: (Row | null)[],
  date: string,
  head: string,
) {
  if (
    rows.length < 2 ||
    rows.length > 3 ||
    packets.length !== rows.length ||
    new Set(rows.map(sectorExplorerId)).size !== rows.length
  )
    return null;
  const groups = sectorExplorerGroups(rows, rows[0].kind);
  if (
    groups.length !== 1 ||
    !groups[0].verified ||
    groups[0].count !== rows.length
  )
    return null;
  const series: number[][] = [];
  let dates: string[] = [];
  for (const [i, row] of rows.entries()) {
    const packet = packets[i];
    if (
      !packet ||
      row.quote_date !== date ||
      !bounded(packet, sectorCode(row), date, head, "D", 20) ||
      packet.bars.length !== 20
    )
      return null;
    const bars: Row[] = packet.bars;
    if (!i) dates = bars.map((r) => r.date);
    if (
      dates[19] !== date ||
      bars.some((r, j) => r.date !== dates[j]) ||
      !finite(row.close) ||
      Math.abs(row.close - bars[19].close) > 0.00001
    )
      return null;
    series.push(bars.map((r) => (r.close / bars[0].close - 1) * 100));
  }
  return { dates, series };
}

export function featuredSectors(all: Row[], focus?: Row | null) {
  const rows = all
    .filter((r) => finite(r.change_pct))
    .sort((a, b) => b.change_pct - a.change_pct)
    .slice(0, 8);
  if (focus?.state === "available")
    for (const key of ["primary", "challenger"]) {
      const t = focus[key]?.topic;
      if (!t?.code || !t.source) continue;
      const found = all.find(
        (r) =>
          r.kind === t.kind &&
          sectorCode(r) === t.code &&
          (r.quote_source || r.source) === t.source,
      );
      if (found && !rows.includes(found)) rows.push(found);
    }
  return rows.length ? rows : all.slice(0, 8);
}

// 题材库的目录 ID 与行情的来源 ID 不同。只绑定同日、同版本、同源且唯一的指数代码。
export function bindSectorMetrics(
  rows: Row[],
  packet: Row | null,
  date: string,
  head: string,
  pending = false,
) {
  const metrics = topicMarketRows(packet, date, head, "");
  const byCode = new Map<string, Row | null>();
  if (metrics && head && isCalendarDate(date))
    for (const metric of metrics) {
      if (!metric?.source || !metric.topic_code || metric.identity_reason)
        continue;
      const key = metric.source + "|" + metric.topic_code;
      byCode.set(key, byCode.has(key) ? null : metric);
    }
  return rows.map((row) => {
    const code = sectorCode(row),
      source = row.quote_source || row.source;
    const raw = byCode.get(source + "|" + code);
    const identity =
      validSectorCode(code) &&
      source &&
      (!row.source || row.source === source) &&
      (!row.date || row.date === date) &&
      (!row.thscode || row.thscode === code) &&
      (!row.source_code || row.source_code === code);
    const metric = identity ? raw : null;
    const priced =
      metric &&
      row.quote_basis === "provider_index" &&
      (!row.quote_date || row.quote_date === date);
    // 指数端点与成员名单是两种证据。名单缺档时不能清空近七日涨幅。
    const archived =
      metric &&
      metric.membership_snapshot_day === date &&
      row.membership_snapshot_day === date &&
      isCalendarDate(metric.membership_observed_date) &&
      metric.membership_observed_date <= date &&
      metric.membership_observed_date === row.membership_observed_date;
    const count =
      archived && !metric.daily_limit_up_reason
        ? topicMarketValue(metric.daily_limit_up_count, "家")
        : null;
    const lower = archived
      ? topicMarketValue(metric.daily_limit_up_observed_count, "家")
      : null;
    return {
      ...row,
      _sector_metrics: {
        pending,
        return_7d_pct: priced
          ? topicMarketValue(metric.return_7d_pct, "%")
          : null,
        daily_limit_up_count: count,
        daily_limit_up_observed_count: lower,
        daily_limit_up_reason:
          metric?.daily_limit_up_reason ||
          (!archived ? "未匹配同日同源成员归档。" : ""),
        price_reason:
          metric?.price_reasons?.return_7d_pct ||
          (!priced ? "没有唯一匹配的同源板块指数。" : ""),
      },
    };
  });
}

// 在切换概念/行业的外层统一读取一次，同一批数值用于精选、目录、详情及对比。
export function useSectorPeriodRows(rows: Row[], date: string, head: string) {
  const request = topicMarketRequest(date, head, "", { view: "7d" });
  const result = useApi<Row>(request);
  const matched = topicMarketRows(result.data, date, head, "");
  const error =
    request && (result.error || (result.data && !matched))
      ? "未能核验题材库的近七日涨幅和收盘涨停家数。"
      : "";
  const packet = error ? null : result.data;
  const data = useMemo(
    () =>
      request
        ? bindSectorMetrics(rows, packet, date, head, !packet && !error)
        : rows,
    [request, rows, packet, date, head, error],
  );
  return { rows: data, error, reload: result.reload };
}
