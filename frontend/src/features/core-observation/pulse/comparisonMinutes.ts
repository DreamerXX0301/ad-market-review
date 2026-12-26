import {
  quickRows,
  type MinuteWindow,
  type PlotRow,
} from "../../desk/minuteSeries";
import {
  NATIVE_ONE,
  PRICE_TREND,
  verifiedSession,
  type MinuteBar,
} from "../../desk/stockTapeModel";
import type { Line } from "./comparisonGrid";

/** A five-minute comparison may not split bars or borrow another feed's points. */
export function fiveMinuteRows(rows: Line[]): Line[] {
  return rows.map((r) => ({
    ...r,
    tape:
      r.tape.step === 5
        ? r.tape
        : (r.tape.five ?? {
            points: [],
            issue: "本日没有通过核验的 5 分钟原始柱",
          }),
  }));
}

export type StrengthWindow =
  { kind: "close"; data: MinuteWindow } | { kind: "live"; rows: PlotRow[] };

/** Bind one verified comparison receipt to the full chart's plot and replay.
 * Sparse samples and snapshot totals are never minute candles. */
export function strengthWindow(
  row: Line,
  day: string,
  slot: string,
  following: boolean,
): StrengthWindow | null {
  const { tape, base } = row;
  const { points, receipt, request, step } = tape;
  if (
    !points.length ||
    !base ||
    !Number.isFinite(base) ||
    base <= 0 ||
    (step !== 1 && step !== 5)
  )
    return null;
  const bars: MinuteBar[] = [];
  for (const p of points) {
    if (p.volume == null || p.amount == null) return null;
    bars.push({
      time: p.time,
      open: p.open ?? null,
      high: p.high ?? null,
      low: p.low ?? null,
      close: p.price,
      volume: p.volume,
      amount: p.amount,
    });
  }
  const last = bars[bars.length - 1].time;
  if (following) {
    if (slot === "close" || receipt || !request?.minute || step !== 1)
      return null;
    const rows = quickRows(day, bars, "intraday", last, request.minute, base);
    return rows.length ? { kind: "live", rows } : null;
  }
  if (
    slot !== "close" ||
    request ||
    !receipt ||
    receipt.date !== day ||
    !receipt.previous_close ||
    !Number.isFinite(receipt.previous_close) ||
    Math.abs(receipt.previous_close - base) > 0.0001 ||
    !receipt.source ||
    receipt.source !== tape.provider ||
    !/^[a-f0-9]{64}$/.test(receipt.sha256 ?? "") ||
    !Number.isFinite(receipt.volume_delta) ||
    !Number.isFinite(receipt.amount_delta)
  )
    return null;
  const session = { ...receipt, bars, step } as const;
  if (!verifiedSession(session, step)) return null;
  const rows = quickRows(
    day,
    bars,
    step === 5 ? "m5" : receipt.line_only ? "intraday" : "m1",
    last,
    null,
    receipt.previous_close,
    receipt.format === PRICE_TREND || receipt.format === NATIVE_ONE
      ? receipt.format
      : undefined,
  );
  return rows.length
    ? {
        kind: "close",
        data: {
          rows,
          dates: [day],
          missing: [],
          sessions: new Map([[day, session]]),
        },
      }
    : null;
}
