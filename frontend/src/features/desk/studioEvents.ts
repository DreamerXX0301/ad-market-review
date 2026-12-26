import type { Row } from "../../lib/api";
import type { ChartPeriod } from "../../components/candleChange";
import {
  barBrokenMarker,
  barLimitDownPriceReference,
  barLimitMarker,
  confirmedBarLimits,
  confirmedBarPatterns,
  LIMIT_DOWN_REFERENCE_LABEL,
} from "../../components/CandleLimitEvents";

export type StudioEvent = {
  date: string;
  name: string;
  sourceDay: string;
  sourceReason?: string;
  detail: string;
  side: "up" | "down" | "broken";
};

/** The event date remains the verified daily date on weekly and monthly bars.
 * Use the larger candle's date only for chart positioning. */
export function studioEvents(
  bars: Row[],
  period: ChartPeriod,
  instrumentId?: string,
) {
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
      const limit = daily.limit_events.find((e) => e.kind === "limit_up");
      const reason = limit?.source_reason;
      const sourceReason =
        up &&
        !down &&
        instrumentId &&
        reason?.instrument_id === instrumentId &&
        reason.trade_date === day &&
        reason.source === "fuyao" &&
        Array.isArray(limit?.sources) &&
        limit.sources.includes("fuyao") &&
        typeof reason.text === "string" &&
        reason.text.length <= 2000
          ? reason.text.trim() || undefined
          : undefined;
      rows.push({
        date: bar.date,
        sourceDay: day,
        name: marker.name,
        sourceReason,
        side: up ? "up" : down ? "down" : "broken",
        detail:
          day +
          (period === "D"
            ? ""
            : " · 定位到 " + bar.date + (period === "W" ? " 周 K" : " 月 K")) +
          (sourceReason
            ? " · 扶摇当日归因 · " + sourceReason
            : " · 暂无可核验的当日归因"),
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

export type BoardText = {
  text: string;
  short: string;
  tiny: string;
  symbol:
    | StudioEvent["side"]
    | "resealed"
    | "one-price"
    | "reversal"
    | "mixed"
    | "reference";
};

/** A marker always belongs to the same daily event(s), even when its name
 * has to contract. No verified day means no confirmed marker. */
function boardLabel(
  group: StudioEvent[],
  period: ChartPeriod,
): BoardText | null {
  if (!group.length) return null;
  const first = group[0];
  const caption = boardCaption(group, period);
  if (period !== "D") {
    const resealed = group.filter((e) => e.name.includes("回封")).length;
    const broken = group.filter((e) => e.side === "broken").length;
    const ordinary = group.length - broken - resealed;
    const down = first.side === "down";
    const prefix = period === "W" ? "周内" : "月内";
    const counts = [
      [ordinary, down ? "跌停" : "涨停", down ? "跌" : "涨"],
      [resealed, "回封", "封"],
      [broken, "炸板", "炸"],
    ] as const;
    const kinds = counts.filter(([count]) => count);
    const text =
      caption +
      (resealed && group.length > 1 ? "（含" + resealed + "日回封）" : "");
    // Even a very short label must say that the events were *within* the bar.
    const short =
      group.length === 1
        ? caption
        : prefix + kinds.map(([n, name]) => n + "日" + name).join("·");
    const tiny = prefix + kinds.map(([n, , tag]) => n + tag).join("");
    return {
      text,
      short,
      tiny,
      symbol: kinds.length > 1 ? "mixed" : resealed ? "resealed" : first.side,
    };
  }
  const short = caption.replace(/^收盘/, "");
  const symbol = short.includes("回封")
    ? "resealed"
    : short.includes("一字")
      ? "one-price"
      : short.includes("地天")
        ? "reversal"
        : first.side;
  return {
    text: first.name,
    short,
    tiny: short === "回封" ? "封" : short.replace(/停$|板$/, ""),
    symbol,
  };
}

/** The ink and the crosshair must describe the same verified days. */
export function boardLabels(
  bar: Row,
  events: StudioEvent[] | undefined,
  period: ChartPeriod,
): (BoardText & { high: boolean })[] {
  if (period === "D" && barLimitDownPriceReference(bar))
    return [
      {
        high: false,
        text: "跌? · " + LIMIT_DOWN_REFERENCE_LABEL,
        short: "跌?",
        tiny: "跌?",
        symbol: "reference",
      },
    ];
  if (!events?.length) return [];
  return [true, false].flatMap((high) => {
    const group = events.filter((event) => (event.side !== "down") === high);
    const label = boardLabel(group, period);
    return label ? [{ ...label, high }] : [];
  });
}
