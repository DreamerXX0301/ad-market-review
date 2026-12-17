import type { Row } from "../../lib/api";
import type { ChartPeriod } from "../../components/candleChange";
import {
  barBrokenMarker,
  barLimitMarker,
  confirmedBarLimits,
  confirmedBarPatterns,
} from "../../components/CandleLimitEvents";

export type StudioEvent = {
  date: string;
  name: string;
  sourceDay: string;
  detail: string;
  side: "up" | "down" | "broken";
};

/** The event date remains the verified daily date on weekly and monthly bars.
 * Use the larger candle's date only for chart positioning. */
export function studioEvents(bars: Row[], period: ChartPeriod) {
  const byBar = new Map<string, StudioEvent[]>();
  for (const bar of bars) {
    if (bar.noon_provisional || bar.intraday_provisional) continue;
    const limits = confirmedBarLimits(bar, period);
    const patterns = confirmedBarPatterns(bar, period);
    if (!limits.length && !patterns.length) continue;
    const dates = new Set(
      [...limits, ...patterns].map((e) => e.date as string),
    );
    const rows: StudioEvent[] = [];
    for (const day of [...dates].sort()) {
      const daily = {
        ...bar,
        limit_events: limits.filter((e) => e.date === day),
        pattern_events: patterns.filter((e) => e.date === day),
      };
      const up = barLimitMarker(daily, "limit_up"),
        down = barLimitMarker(daily, "limit_down");
      const marker = up || down || barBrokenMarker(daily);
      if (!marker) continue;
      rows.push({
        date: bar.date,
        sourceDay: day,
        name: marker.name,
        side: up ? "up" : down ? "down" : "broken",
        detail:
          day +
          (period === "D"
            ? ""
            : " · 定位到 " + bar.date + (period === "W" ? " 周 K" : " 月 K")),
      });
    }
    if (rows.length) byBar.set(bar.date, rows);
  }
  return byBar;
}

/** Aggregate candles summarize verified event days, never the aggregate close. */
export function boardCaption(group: StudioEvent[], period: ChartPeriod) {
  const first = group[0];
  if (!first) return "";
  const short = first.name.includes("回封")
    ? "回封"
    : first.name.split(" · ")[0].replace("收盘炸板", "炸板");
  if (period === "D") return short;
  const prefix = period === "W" ? "周内" : "月内";
  if (group.length === 1) return prefix + "1日" + short.replace(/^收盘/, "");
  const broken = group.filter((event) => event.side === "broken").length;
  const sealed = group.length - broken;
  const side = first.side === "down" ? "跌停" : "涨停";
  return (
    prefix +
    [sealed && sealed + "日" + side, broken && broken + "日炸板"]
      .filter(Boolean)
      .join("·")
  );
}
