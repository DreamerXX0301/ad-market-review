import type { Row } from "../../lib/api";

const isMap = (value: unknown): value is Row =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function trackingBrowseRows(payload: Row | null | undefined): {
  rows: Row[];
  invalid: boolean;
  gaps: number;
} {
  if (!payload) return { rows: [], invalid: false, gaps: 0 };
  if (
    payload.view !== "browse" ||
    payload.projection_version !== "tracking-browse-v1" ||
    !Array.isArray(payload.items) ||
    payload.items.some(
      (row: unknown) => !isMap(row) || typeof row.instrument_id !== "string",
    ) ||
    !isMap(payload.current_topic_catalog) ||
    !isMap(payload.current_topic_ids_by_instrument) ||
    typeof payload.business_date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(payload.business_date) ||
    payload.current_topics_observed_date !== payload.business_date
  )
    return { rows: [], invalid: true, gaps: 0 };

  const catalog = payload.current_topic_catalog;
  const memberships = payload.current_topic_ids_by_instrument;
  const hydrated = new Map<string, Row[] | undefined>();
  let gaps = 0;
  const rows = payload.items.map((row: Row) => {
    const symbol = row.instrument_id;
    if (!hydrated.has(symbol)) {
      const ids =
        typeof symbol === "string" && Object.hasOwn(memberships, symbol)
          ? memberships[symbol]
          : undefined;
      const complete =
        Array.isArray(ids) &&
        new Set(ids).size === ids.length &&
        ids.every(
          (id: unknown) =>
            typeof id === "string" &&
            Object.hasOwn(catalog, id) &&
            typeof catalog[id] === "string",
        );
      const topics = complete
        ? ids.map((id: string) => ({ topic_id: id, name: catalog[id] }))
        : undefined;
      hydrated.set(symbol, topics);
      if (!complete) gaps++;
    }
    const topics = hydrated.get(symbol);
    return {
      ...row,
      current_topics: topics,
      current_topics_observed_date:
        topics === undefined ? undefined : payload.business_date,
    };
  });
  return { rows, invalid: false, gaps };
}
