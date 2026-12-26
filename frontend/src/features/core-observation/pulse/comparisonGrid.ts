import type { Stamp } from "./model";
import type { Session } from "../../desk/stockTapeModel";

export type ClockKind = "tape" | "samples" | "snapshots";
export type Quote = {
  time: string;
  p: number;
  price: number;
  observed: string | null;
  step?: 1 | 5;
  continuous?: boolean;
  // Exchange bars carry per-bar values. Receipts carry day-to-date counters.
  open?: number | null;
  high?: number | null;
  low?: number | null;
  volume?: number | null;
  amount?: number | null;
  totalVolume?: number | null;
  totalAmount?: number | null;
};
export type TodayRequest = {
  allowed: boolean;
  minute: string;
  asOf: string;
  snapshot: string;
  last: string | null;
  status: string | null;
};
export type Seal = {
  first: string | null;
  last: string | null;
  reported: string | null;
  observed: string | null;
  available: string | null;
  origin: string | null;
  conflict: boolean;
};
export type Tape = {
  points: Quote[];
  step?: number;
  provider?: string;
  received?: string;
  issue: string;
  receipt?: Omit<Session, "bars" | "seed">;
};
export type Line = {
  seal?: Seal | null;
  hit?: boolean | null;
  id: string;
  name: string;
  base: number | null;
  venue: string;
  tape: Tape & {
    five?: Tape;
    request?: TodayRequest;
  };
  snapshots: Quote[];
  samples: Quote[];
};
export type Comparison = Stamp & {
  rows: Line[];
  order?: {
    by: "first" | "observed" | "reported" | null;
    time: string | null;
    ids: string[];
    verified: number;
    total: number;
    source: string | null;
    available: string | null;
  };
  following: boolean;
  through: string | null;
};
export const palette = [
  "var(--studio-blue)",
  "var(--teal)",
  "var(--studio-amber)",
  "var(--studio-violet)",
];
export const clocks = {
  tape: "分时",
  samples: "分钟留样",
  snapshots: "分档快照",
} as const;
export const slots = [
  "09:35",
  "09:45",
  "10:00",
  "10:30",
  "11:00",
  "11:30",
  "13:30",
  "14:00",
  "14:30",
  "15:00",
];
export const sessionClock = Array.from({ length: 242 }, (_, n) => {
  const m = n + (n > 120 ? 659 : 570);
  return (
    String(Math.floor(m / 60)).padStart(2, "0") +
    ":" +
    String(m % 60).padStart(2, "0")
  );
});
const positions = new Map(sessionClock.map((v, i) => [v, i]));
export function minuteAt(time: string) {
  return positions.get(time) ?? -1;
}

export function points(row: Line, clock: ClockKind) {
  return clock === "tape" ? row.tape.points : row[clock];
}

export function chooseClock(rows: Line[]): ClockKind {
  // Prefer the finest clock on which *every* selected stock can be compared.
  // Never splice an end-of-bar series with a quote taken within that minute.
  const priority = (Object.keys(clocks) as ClockKind[]).map((clock) => {
    const counts = new Map<string, number>();
    for (const row of rows)
      for (const t of new Set(points(row, clock).map((p) => p.time)))
        counts.set(t, (counts.get(t) ?? 0) + 1);
    const coverage = Math.max(0, ...counts.values());
    // A single intersection can show prices, but not a path or a drawdown.
    const path = [...counts.values()].filter((n) => n === coverage).length > 1;
    return { clock, coverage, path };
  });
  return priority.sort(
    (a, b) => b.coverage - a.coverage || Number(b.path) - Number(a.path),
  )[0].clock;
}

export function schedule(rows: Line[], clock: ClockKind) {
  if (clock === "snapshots") return slots;
  if (clock === "samples") {
    const sampled = rows.flatMap((r) => r.samples);
    const five = sampled.length > 0 && sampled.every((p) => p.step === 5);
    return sessionClock.filter(
      (t) =>
        t !== "11:30" &&
        t !== "15:00" &&
        (!five || Number(t.slice(3)) % 5 === 0),
    );
  }
  const dense = rows.some((r) => r.tape.points.length && r.tape.step === 1);
  if (!dense)
    return sessionClock.filter(
      (t, i) => i > 0 && i !== 121 && Number(t.slice(3)) % 5 === 0,
    );
  return sessionClock.filter((t) => t !== "13:00");
}

export function aligned(rows: Line[], clock: ClockKind) {
  const times = schedule(rows, clock);
  const lines = rows.map((r, i) => ({
    ...r,
    color: palette[i],
    quotes: new Map(points(r, clock).map((p) => [p.time, p])),
    trades: tradeBars(points(r, clock), clock, r.base),
    step: clock === "tape" ? r.tape.step : undefined,
  }));
  const available = lines.filter((l) => l.quotes.size > 0);
  const shared = available.length
    ? times.filter((t) => available.every((l) => l.quotes.has(t)))
    : [];
  const any = times.filter((t) => available.some((l) => l.quotes.has(t)));
  return {
    lines,
    times,
    shared,
    any,
    latest: shared.at(-1) ?? any.at(-1) ?? "",
    used: available.length,
  };
}
export type Timeline = ReturnType<typeof aligned>;
type Mapped = Timeline["lines"][number];

export function change(q: Quote | undefined, base?: Quote) {
  return q ? (base ? (q.price / base.price - 1) * 100 : q.p) : null;
}
export function readout(model: Timeline, time: string, since = "") {
  // Drawdowns, recoveries and time of the high use only the same sample grid.
  const grid = model.shared.filter((t) => t <= time && (!since || t >= since));
  const result = model.lines.map((line) => {
    const current = line.quotes.get(time);
    const start = since ? line.quotes.get(since) : undefined;
    const comparable = (!since || (start && since <= time)) && !!current;
    let high: Quote | undefined, low: Quote | undefined;
    if (comparable) {
      for (const t of grid) {
        const q = line.quotes.get(t);
        if (q && (!high || high.price < q.price)) high = q;
        if (q && (!low || low.price > q.price)) low = q;
      }
    }
    const value = comparable ? change(current, start) : null;
    const common =
      comparable &&
      model.shared.includes(time) &&
      (!since || model.shared.includes(since));
    return {
      line,
      current,
      value,
      common,
      peak: common && grid.length > 1 ? high?.time : null,
      pullback:
        common && grid.length > 1 && high ? change(current, high) : null,
      rebound: common && grid.length > 1 && low ? change(current, low) : null,
    };
  });
  const primary = result[0]?.value;
  const rows = result.map((r, i) => ({
    ...r,
    gap: i > 0 && r.value != null && primary != null ? r.value - primary : null,
  }));
  const rank = rows
    .filter((r) => r.common && r.value != null)
    .sort((a, b) => b.value! - a.value!);
  return { rows, rank, grid };
}

export function adjacent(a: string, b: string, clock: ClockKind, step = 1) {
  if (clock === "snapshots") return slots.indexOf(b) === slots.indexOf(a) + 1;
  const start = minuteAt(a),
    end = minuteAt(b);
  return (
    start >= 0 && end - start - (start <= 120 && end > 120 ? 1 : 0) === step
  );
}
export type Metric = "volume" | "amount";
export type TradeBar = {
  time: string;
  volume: number | null;
  amount: number | null;
  totalVolume: number | null;
  totalAmount: number | null;
  rise: boolean;
  from?: string;
};

function valid(v: number | null | undefined, shares = false) {
  return v != null &&
    Number.isFinite(v) &&
    v >= 0 &&
    (!shares || Number.isSafeInteger(v))
    ? v
    : null;
}

function sum(a: number | null, b: number | null, shares = false) {
  return a == null || b == null ? null : valid(a + b, shares);
}

function difference(now: number | null, prior: number | null | undefined) {
  return now == null || prior == null || now < prior
    ? null
    : Math.round((now - prior) * 100) / 100;
}

export function tradeBars(
  points: Quote[],
  clock: ClockKind,
  base: number | null,
) {
  const trades = new Map<string, TradeBar>();
  let totalVolume: number | null = 0,
    totalAmount: number | null = 0;
  for (const [i, q] of points.entries()) {
    const prev = points[i - 1];
    if (clock === "tape") {
      const volume = valid(q.volume, true),
        amount = valid(q.amount);
      // read_minutes only accepts a verified prefix starting at the first bar.
      totalVolume = sum(totalVolume, volume, true);
      totalAmount = sum(totalAmount, amount);
      trades.set(q.time, {
        time: q.time,
        volume,
        amount,
        totalVolume,
        totalAmount,
        rise: q.price >= (q.open ?? prev?.price ?? base ?? q.price),
      });
      continue;
    }
    const v = valid(q.totalVolume, true),
      a = valid(q.totalAmount);
    const last = prev && trades.get(prev.time);
    // A cumulative counter is never a one-minute trade. Both endpoints must
    // be consecutive comparable receipts, even after an explicit rebase.
    const pair =
      last &&
      prev.time < q.time &&
      !(prev.time < "13:00" && q.time >= "13:00") &&
      (clock === "snapshots" ||
        (q.continuous === true && q.step === prev.step)) &&
      adjacent(prev.time, q.time, clock, q.step) &&
      !(v != null && last.totalVolume != null && v < last.totalVolume) &&
      !(a != null && last.totalAmount != null && a < last.totalAmount);
    trades.set(q.time, {
      time: q.time,
      volume: pair ? difference(v, last.totalVolume) : null,
      amount: pair ? difference(a, last.totalAmount) : null,
      totalVolume: v,
      totalAmount: a,
      rise: !prev || q.price >= prev.price,
      from: pair ? prev.time : undefined,
    });
  }
  return trades;
}

export function volumeRange(
  trades: Map<string, TradeBar>,
  metric: Metric,
  since: string,
) {
  const bars: TradeBar[] = [];
  let peak: TradeBar | undefined;
  for (const bar of trades.values()) {
    const v = bar[metric];
    // Rebasing the price chart does not recalculate the original bar.
    if (bar.time < since || v == null) continue;
    bars.push(bar);
    if (v > (peak?.[metric] ?? 0)) peak = bar;
  }
  return { bars, peak };
}

export function curve(line: Mapped, clock: ClockKind, from: string) {
  const base = from ? line.quotes.get(from) : undefined;
  if (from && !base) return [];
  return Array.from(line.quotes.values())
    .filter((q) => q.time >= from)
    .map((q, i, arr) => ({
      time: q.time,
      value: change(q, base)!,
      start:
        !i ||
        (clock === "samples" &&
          (q.continuous === false ||
            q.step !== arr[i - 1].step ||
            (arr[i - 1].time < "13:00" && q.time >= "13:00"))) ||
        !adjacent(arr[i - 1].time, q.time, clock, q.step ?? line.step),
    }));
}
export function stopped(r?: TodayRequest) {
  return !!r?.status && !["queued", "running", "succeeded"].includes(r.status);
}
export function taskKey(row: Line) {
  const r = row.tape.request;
  return [row.id, r?.asOf, r?.snapshot, r?.last, r?.status].join("|");
}
export function requestFor(row: Line, date: string, retry?: Set<string>) {
  const r = row.tape.request;
  if (
    !r?.allowed ||
    r.asOf >= date ||
    r.status === "queued" ||
    r.status === "running" ||
    r.minute === r.last ||
    (stopped(r) && !retry?.has(taskKey(row)))
  )
    return null;
  return {
    instrument_id: row.id,
    date: r.asOf,
    trade_date: date,
    minute: r.minute,
    snapshot_id: r.snapshot,
  };
}
