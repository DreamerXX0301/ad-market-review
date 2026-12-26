/** These are sparse, time-stamped receipts. They are never minute candles. */
export type Lane = "core" | "monitor";
export type QuoteSample = {
  slot: string;
  interval: 1 | 5 | 10;
  received_at_ms: number;
  source_time_ms: number;
  queued_at_ms?: number;
  started_at_ms?: number;
  completed_at_ms?: number | null;
  price: number;
  previous_close: number;
  change_pct: number;
  volume: number;
  turnover: number;
  connected: boolean;
};
export type SampleRow = Record<Lane, QuoteSample[]> & { instrument_id: string };
export type SampleResponse = {
  version: string;
  snapshot_id: string;
  as_of: string;
  today: string;
  date: string;
  through: string | null;
  until_ms: number | null;
  detail: boolean;
  read_at_ms: number;
  refresh_ms: number | null;
  issues: Lane[];
  items: SampleRow[];
};
export type SampleRequest = {
  symbols: string[];
  day?: string;
  through?: string;
  until?: number;
  detail?: boolean;
};

export function samplePath(req: SampleRequest) {
  const query = new URLSearchParams({ instrument_ids: req.symbols.join(",") });
  if (req.day) query.set("date", req.day);
  if (req.through) query.set("through", req.through);
  if (req.until != null) query.set("until_ms", String(req.until));
  if (req.detail) query.set("detail", "true");
  return "/market/stock-tape/samples?" + query;
}
export function timeCN(ms: number) {
  return new Date(ms + 8 * 3600000).toISOString().slice(11, 19);
}
export function tradingMinute(slot: string) {
  const n = Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3));
  if (!/^\d{2}:[0-5]\d$/.test(slot)) return NaN;
  return n >= 570 && n <= 690 ? n - 570 : n >= 780 && n <= 900 ? n - 660 : NaN;
}
export function sampleAxis(through?: string) {
  // Count only trading minutes. Keep the cutoff fixed while the user replays.
  const end = through ? tradingMinute(through) : 240;
  const span = Number.isFinite(end)
    ? end
    : through && through > "11:30" && through < "13:00"
      ? 120
      : 240;
  const middle = Math.floor(span / 2);
  const minuteOfDay = 570 + middle;
  const fmt = (v: number) => String(v).padStart(2, "0");
  return {
    span: Math.max(1, span),
    middle:
      span < 2
        ? ""
        : middle === 120
          ? "11:30 / 13:00"
          : fmt(Math.floor(minuteOfDay / 60)) + ":" + fmt(minuteOfDay % 60),
    right:
      span === 0
        ? ""
        : !Number.isFinite(end) && span === 120
          ? "11:30"
          : through || "15:00",
  };
}
const dayOK = (d: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
export function validSamples(r: SampleResponse, req: SampleRequest) {
  if (
    !r ||
    r.version !== "stock-samples-v1" ||
    !r.snapshot_id ||
    !dayOK(r.date) ||
    !dayOK(r.today) ||
    !dayOK(r.as_of) ||
    r.date > r.today ||
    r.as_of > r.today ||
    (req.day && req.day !== r.date) ||
    r.through !== (req.through ?? null) ||
    r.until_ms !== (req.until ?? null) ||
    r.detail !== !!req.detail ||
    !Array.isArray(r.issues) ||
    !r.issues.every((k) => k === "core" || k === "monitor") ||
    !Array.isArray(r.items) ||
    r.items.length !== req.symbols.length ||
    !Number.isSafeInteger(r.read_at_ms) ||
    (r.refresh_ms !== null &&
      (r.refresh_ms !== 20000 || !!r.through || r.date !== r.today))
  )
    return false;
  const midnight = Date.parse(r.date + "T00:00:00+08:00");
  const ceiling = Math.min(
    r.read_at_ms,
    midnight + 86400000 - 1,
    req.until ??
      (req.through
        ? Date.parse(r.date + "T" + req.through + ":00+08:00")
        : Infinity),
  );
  if (
    !Number.isFinite(ceiling) ||
    r.read_at_ms < Date.parse(r.today + "T00:00:00+08:00") ||
    r.read_at_ms >= Date.parse(r.today + "T00:00:00+08:00") + 86400000
  )
    return false;
  return r.items.every(
    (row, i) =>
      row?.instrument_id === req.symbols[i] &&
      (["core", "monitor"] as const).every((lane) => {
        const series = row[lane];
        if (
          !Array.isArray(series) ||
          series.length >
            (lane === "core" ? (r.detail ? 240 : 6) : r.detail ? 25 : 2)
        )
          return false;
        return series.every((p, j) => {
          const prev = series[j - 1];
          if (
            !p ||
            typeof p.slot !== "string" ||
            !Number.isFinite(tradingMinute(p.slot)) ||
            (lane === "monitor"
              ? p.interval !== 10
              : ![1, 5].includes(p.interval)) ||
            ![p.price, p.previous_close, p.volume, p.turnover].every(
              (x) => Number.isFinite(x) && x > 0,
            ) ||
            !Number.isFinite(p.change_pct) ||
            Math.abs((p.price / p.previous_close - 1) * 100 - p.change_pct) >
              0.001 ||
            ![p.received_at_ms, p.source_time_ms].every(
              (t) => Number.isSafeInteger(t) && t >= midnight && t <= ceiling,
            ) ||
            ((p.queued_at_ms != null ||
              p.started_at_ms != null ||
              p.completed_at_ms != null) &&
              !(
                req.detail &&
                Number.isSafeInteger(p.queued_at_ms) &&
                Number.isSafeInteger(p.started_at_ms) &&
                midnight <= p.queued_at_ms! &&
                p.queued_at_ms! <= p.started_at_ms! &&
                p.started_at_ms! <= p.received_at_ms &&
                (p.completed_at_ms == null ||
                  (Number.isSafeInteger(p.completed_at_ms) &&
                    p.received_at_ms <= p.completed_at_ms &&
                    p.completed_at_ms <= ceiling))
              )) ||
            (req.through && p.slot > req.through) ||
            (prev &&
              (p.slot <= prev.slot ||
                p.received_at_ms <= prev.received_at_ms)) ||
            typeof p.connected !== "boolean"
          )
            return false;
          if (!p.connected) return true;
          return (
            !!prev &&
            prev.interval === p.interval &&
            prev.previous_close === p.previous_close &&
            prev.source_time_ms < p.source_time_ms &&
            prev.turnover <= p.turnover &&
            prev.volume <= p.volume &&
            prev.slot < "13:00" === p.slot < "13:00" &&
            tradingMinute(p.slot) - tradingMinute(prev.slot) === p.interval
          );
        });
      }),
  );
}

export function latestLane(row: SampleRow): Lane {
  const core = row.core.at(-1),
    monitor = row.monitor.at(-1);
  if (!core) return "monitor";
  if (!monitor) return "core";
  if (core.source_time_ms === monitor.source_time_ms)
    return core.received_at_ms >= monitor.received_at_ms ? "core" : "monitor";
  return core.source_time_ms > monitor.source_time_ms ? "core" : "monitor";
}
export function sampleAge(p: QuoteSample, readAt?: number) {
  if (readAt == null) return "";
  const minutes = Math.floor((readAt - p.source_time_ms) / 60000);
  return minutes >= p.interval + (p.interval === 10 ? 2 : 1)
    ? "距批次 " + minutes + " 分钟"
    : "";
}
export function sampleStep(points: QuoteSample[], index = points.length - 1) {
  const p = points[index],
    before = points[index - 1];
  if (!p?.connected || !before) return null;
  return {
    change: (p.price / before.price - 1) * 100,
    turnover: p.turnover - before.turnover,
    volume: p.volume - before.volume,
  };
}
export function stepExplanation(points: QuoteSample[], index: number) {
  const prev = points[index - 1],
    p = points[index];
  if (!prev || !p) return "首个可用点";
  if (p.connected) return "";
  const gap = tradingMinute(p.slot) - tradingMinute(prev.slot);
  const reason =
    prev.slot < "13:00" && p.slot >= "13:00"
      ? "跨午休"
      : p.interval === prev.interval && gap > p.interval
        ? "中间缺档"
        : "两档不可比";
  return "上次 " + prev.slot + " · " + reason;
}
export function triggerIndex<T>(
  items: T[],
  until: number,
  isBefore: (item: T) => number,
) {
  for (let i = items.length - 1; i >= 0; i--)
    if (isBefore(items[i]) <= until) return i;
  return -1;
}
