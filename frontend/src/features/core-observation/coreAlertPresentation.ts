/** Current-day arrival decisions are separate from saved historical records. */
export type CoreAlert = {
  event_id: string;
  sequence: number;
  trade_date: string;
  instrument_id: string | null;
  name: string;
  type: string;
  severity: "info" | "watch" | "risk" | "data";
  title: string;
  detail: string;
  watch_next: string[];
  evidence: Record<string, unknown>;
  evidence_strength?: "batch_time_only" | "security_time" | null;
  created_at_ms: number;
  read_at_ms: number | null;
  unread: boolean;
  superseded_by?: {
    event_id: string;
    title: string;
    detail: string;
    date?: string;
    observed_at_ms?: number;
  } | null;
};
export type CoreAlertNavigationTarget = Pick<
  CoreAlert,
  "event_id" | "trade_date" | "instrument_id"
>;
export type CoreAlertSummary = {
  date: string;
  today: string;
  server_now_ms: number;
  stream_id: string | null;
  latest_sequence: number;
  total: number;
  unread_count: number;
  items: CoreAlert[];
  health?: {
    state: string;
    label: string;
    attention: boolean;
    worker_alive: boolean;
    enabled: boolean;
  };
};
const number = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const nonempty = (v: unknown): v is string =>
  typeof v === "string" && !!v.trim();
export function coreAlertDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === value
    ? value
    : null;
}
export function shanghaiAlertDay(stamp: unknown): string | null {
  if (!number(stamp) || stamp <= 0) return null;
  const date = new Date(stamp);
  return Number.isFinite(date.valueOf())
    ? date.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })
    : null;
}
export function verifiedCoreAlert(
  value: unknown,
  date: string,
  now: number,
): CoreAlert | null {
  if (
    !record(value) ||
    !nonempty(value.event_id) ||
    !number(value.sequence) ||
    value.sequence < 1 ||
    value.trade_date !== date ||
    !["info", "watch", "risk", "data"].includes(String(value.severity)) ||
    !(
      value.instrument_id === null ||
      (typeof value.instrument_id === "string" &&
        /^\d{6}\.(SH|SZ)$/.test(value.instrument_id))
    ) ||
    typeof value.name !== "string" ||
    !nonempty(value.type) ||
    !nonempty(value.title) ||
    typeof value.detail !== "string" ||
    !Array.isArray(value.watch_next) ||
    value.watch_next.length > 16 ||
    value.watch_next.some((line) => typeof line !== "string") ||
    !record(value.evidence) ||
    !number(value.created_at_ms) ||
    value.created_at_ms <= 0 ||
    value.created_at_ms > now + 5_000 ||
    shanghaiAlertDay(value.created_at_ms) !== date ||
    !(value.read_at_ms === null || number(value.read_at_ms)) ||
    typeof value.unread !== "boolean" ||
    value.unread !== (value.read_at_ms === null || value.read_at_ms === 0) ||
    (value.superseded_by !== undefined &&
      value.superseded_by !== null &&
      (!record(value.superseded_by) ||
        !nonempty(value.superseded_by.event_id) ||
        value.superseded_by.event_id === value.event_id ||
        !nonempty(value.superseded_by.title) ||
        !nonempty(value.superseded_by.detail) ||
        (value.superseded_by.date !== undefined &&
          (!coreAlertDay(value.superseded_by.date) ||
            (value.superseded_by.date as string) < date ||
            (value.superseded_by.date as string) >
              (shanghaiAlertDay(now) || ""))) ||
        (value.superseded_by.observed_at_ms !== undefined &&
          (!number(value.superseded_by.observed_at_ms) ||
            value.superseded_by.observed_at_ms < value.created_at_ms ||
            value.superseded_by.observed_at_ms > now + 5_000 ||
            (value.superseded_by.date !== undefined &&
              shanghaiAlertDay(value.superseded_by.observed_at_ms) !==
                value.superseded_by.date)))))
  )
    return null;
  return value as CoreAlert;
}
export function verifiedCoreAlertResponse(
  value: unknown,
  selected?: string,
  current = false,
): CoreAlertSummary | null {
  if (!record(value)) return null;
  const serverDay = shanghaiAlertDay(value.server_now_ms),
    date = coreAlertDay(value.date);
  if (
    !date ||
    !serverDay ||
    value.today !== serverDay ||
    date > serverDay ||
    (selected && (current ? serverDay < selected : date !== selected)) ||
    (current && date !== serverDay) ||
    !number(value.total) ||
    !number(value.unread_count) ||
    value.unread_count > value.total ||
    !number(value.latest_sequence) ||
    !Array.isArray(value.items) ||
    value.items.length > (current ? 5 : 500) ||
    value.items.length > value.total ||
    !(value.stream_id === null || nonempty(value.stream_id)) ||
    (current &&
      value.stream_id === null &&
      (value.total !== 0 || value.latest_sequence !== 0))
  )
    return null;
  const items = value.items.map((item) =>
    verifiedCoreAlert(item, date, value.server_now_ms as number),
  );
  if (
    current &&
    (items.length !== Math.min(5, value.total) ||
      (items.length > 0 && items[0]?.sequence !== value.latest_sequence))
  )
    return null;
  if (
    items.some((item) => !item) ||
    items.filter((item) => item?.unread).length > value.unread_count ||
    items.filter((item) => item && !item.unread).length >
      value.total - value.unread_count ||
    new Set(items.map((item) => item!.event_id)).size !== items.length ||
    new Set(items.map((item) => item!.sequence)).size !== items.length ||
    items.some(
      (item, i) =>
        item!.sequence > (value.latest_sequence as number) ||
        (i > 0 && item!.sequence >= items[i - 1]!.sequence),
    )
  )
    return null;
  if (
    value.health !== undefined &&
    (!record(value.health) ||
      !nonempty(value.health.state) ||
      typeof value.health.label !== "string" ||
      typeof value.health.attention !== "boolean" ||
      typeof value.health.worker_alive !== "boolean" ||
      typeof value.health.enabled !== "boolean")
  )
    return null;
  return value as CoreAlertSummary;
}
export type CoreAlertCursor = {
  stream: string;
  date: string;
  sequence: number;
};
export function coreAlertArrivals(
  previous: CoreAlertCursor | null,
  summary: CoreAlertSummary,
  baseline = false,
) {
  const cursor = {
    stream: summary.stream_id || "",
    date: summary.date,
    sequence: summary.latest_sequence,
  };
  if (
    !summary.stream_id ||
    !previous ||
    baseline ||
    previous.stream !== cursor.stream ||
    previous.date !== cursor.date ||
    cursor.sequence < previous.sequence
  )
    return { cursor, fresh: [] as CoreAlert[] };
  return {
    cursor,
    fresh: summary.items.filter(
      (item) =>
        item.sequence > previous.sequence && item.unread && !item.superseded_by,
    ),
  };
}
export function coreAlertHash(event: CoreAlertNavigationTarget) {
  const query = new URLSearchParams({
    date: event.trade_date,
    alert: event.event_id,
  });
  if (event.instrument_id) query.set("instrument_id", event.instrument_id);
  return "#core-observation?" + query;
}
/** Later audit corrections open their actual date, preserving the old event's date. */
export function coreAlertCorrectionTarget(
  event: CoreAlert,
): CoreAlertNavigationTarget | null {
  const correction = event.superseded_by;
  return correction
    ? {
        event_id: correction.event_id,
        trade_date:
          correction.date ||
          shanghaiAlertDay(correction.observed_at_ms) ||
          event.trade_date,
        instrument_id: null,
      }
    : null;
}
export function coreAlertTarget(hash: string) {
  if (!hash.startsWith("#core-observation?")) return null;
  const q = new URLSearchParams(hash.split("?")[1]),
    date = coreAlertDay(q.get("date"));
  const id = q.get("instrument_id"),
    event = q.get("alert");
  if (!date || !event || (id && !/^\d{6}\.(SH|SZ)$/.test(id))) return null;
  return { date, instrument_id: id, event_id: event };
}
export const CORE_ALERTS_CHANGED = "core-observation-alerts-changed";
