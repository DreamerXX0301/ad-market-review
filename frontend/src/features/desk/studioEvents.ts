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
    const limits = confirmedBarLimits(bar);
    const patterns = confirmedBarPatterns(bar);
    if (!limits.length && !patterns.length) continue;
    const dates = new Set(
      [...limits, ...patterns]
        .filter(
          (e) =>
            e.date <= bar.date &&
            (!e.bar_date || e.bar_date === bar.date) &&
            (period !== "D" || e.date === bar.date),
        )
        .map((e) => e.date as string),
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
