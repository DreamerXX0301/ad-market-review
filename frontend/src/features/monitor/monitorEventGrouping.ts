import type { Row } from "../../lib/api";

export type MonitorEventGroup = Row & {
  instrument_id: string;
  events: Row[];
  event_count: number;
  unread_count: number;
  types: { type: string; title: string; count: number }[];
};
const stamp = (row: Row) =>
  typeof row.last_seen_at_ms === "number" &&
  Number.isFinite(row.last_seen_at_ms)
    ? row.last_seen_at_ms
    : 0;
const compare = (a: Row, b: Row) =>
  stamp(b) - stamp(a) || String(a.event_id).localeCompare(String(b.event_id));

/** Group only the supplied filtered event window; never imply all-day coverage. */
export function groupMonitorEvents(rows: Row[]): MonitorEventGroup[] {
  const events = new Map<string, Row>();
  for (const row of rows) {
    if (
      !row?.instrument_id ||
      typeof row.event_id !== "string" ||
      !row.event_id
    )
      continue;
    const previous = events.get(row.event_id);
    if (!previous || compare(row, previous) < 0) events.set(row.event_id, row);
  }
  const groups = new Map<string, Row[]>();
  for (const row of events.values()) {
    const items = groups.get(row.instrument_id) || [];
    items.push(row);
    groups.set(row.instrument_id, items);
  }
  return [...groups.values()]
    .map((items) => {
      const ordered = [...items].sort(compare);
      const types = new Map<
        string,
        { type: string; title: string; count: number }
      >();
      for (const item of ordered) {
        const type = typeof item.type === "string" ? item.type : "unknown";
        const entry = types.get(type) || {
          type,
          title: item.title || "类型待核验",
          count: 0,
        };
        entry.count++;
        types.set(type, entry);
      }
      return {
        ...ordered[0],
        instrument_id: String(ordered[0].instrument_id),
        monitor_origins: [
          ...new Set(
            ordered.flatMap((row) =>
              Array.isArray(row.monitor_origins) && row.monitor_origins.length
                ? row.monitor_origins
                : ["unknown"],
            ),
          ),
        ],
        events: ordered,
        event_count: ordered.length,
        unread_count: ordered.filter((row) => row.unread === true).length,
        types: [...types.values()],
      };
    })
    .sort(
      (a, b) => compare(a, b) || a.instrument_id.localeCompare(b.instrument_id),
    );
}
