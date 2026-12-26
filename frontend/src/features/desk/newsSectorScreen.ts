type Stock = { instrument_id: string; name: string };
type Move = Stock & {
  date: string;
  change_pct: number | null;
  limit_up: boolean;
};
export type StockStats = Stock & {
  change_pct: number | null;
  change_30d_pct: number | null;
  change_30d_reason: string | null;
  last_limit_up_date: string | null;
  last_limit_up_complete: boolean | null;
  limit_up_30d: number | null;
  limit_up_30d_observed: number | null;
  limit_up_30d_complete: boolean | null;
  limit_up_1y: number | null;
  limit_up_1y_observed: number | null;
  limit_up_1y_complete: boolean | null;
};
export type Movers = {
  version: "news-sector-moves-v1";
  snapshot_id: string;
  topic_code: string;
  date: string;
  dates: string[];
  threshold_pct: number;
  members: number | null;
  members_complete: boolean;
  membership_observed_date: string | null;
  reason: string | null;
  coverage: { date: string; known: number }[];
  stocks: StockStats[];
  items: Move[];
  change_30d_start?: string | null;
  limit_up_30d_start?: string | null;
  limit_up_1y_start?: string;
  monitor_date: string | null;
  monitor: (Stock & { event_type: string })[];
};
export type Scope = "all" | "month" | "year" | "recent" | "day";
export type Order =
  "change_pct" | "change_30d_pct" | "month" | "year" | "last" | "move";
export type Sort = { key: Order; asc: boolean };
type Count = { value: number | null; partial: boolean };

// An unverified zero cannot rule out a limit-up. Keep confirmed lower
// bounds sortable, but never include an unverified zero in numeric order.
function count(
  exact: number | null,
  observed: number | null,
  complete: boolean | null,
): Count {
  if (complete && exact != null && Number.isInteger(exact) && exact >= 0)
    return { value: exact, partial: false };
  return {
    value:
      observed && Number.isInteger(observed) && observed > 0 ? observed : null,
    partial: true,
  };
}

export function stockRows(data: Movers) {
  const movements = new Map(data.items.map((r) => [r.instrument_id, r]));
  return data.stocks.map((r) => ({
    ...r,
    month: count(
      r.limit_up_30d,
      r.limit_up_30d_observed,
      r.limit_up_30d_complete,
    ),
    year: count(r.limit_up_1y, r.limit_up_1y_observed, r.limit_up_1y_complete),
    move: movements.get(r.instrument_id),
  }));
}

export type StockRow = ReturnType<typeof stockRows>[number];

export function inScope(row: StockRow, scope: Scope, date: string) {
  switch (scope) {
    case "month":
    case "year":
      return (row[scope].value ?? 0) > 0;
    case "recent":
      return !!row.move;
    case "day":
      return row.move?.date === date;
    default:
      return true;
  }
}

export function defaultOrder(scope: Scope): Order {
  return scope === "recent" || scope === "day"
    ? "move"
    : scope === "year"
      ? "year"
      : "month";
}

function sortValue(r: StockRow, key: Order) {
  switch (key) {
    case "last":
      return r.last_limit_up_date;
    case "move":
      return r.move?.date ?? null;
    case "month":
    case "year":
      return r[key].value;
    default:
      return Number.isFinite(r[key]) ? r[key] : null;
  }
}

export function screenStocks(
  rows: StockRow[],
  date: string,
  scope: Scope,
  query: string,
  sort: Sort,
) {
  const needle = query.trim().toUpperCase();
  return rows
    .filter(
      (r) =>
        inScope(r, scope, date) &&
        (!needle ||
          r.instrument_id.includes(needle) ||
          r.name.toUpperCase().includes(needle)),
    )
    .sort((a, b) => {
      const left = sortValue(a, sort.key);
      const right = sortValue(b, sort.key);
      if (left == null || right == null) {
        if (left !== right) return left == null ? 1 : -1;
      } else if (left !== right) {
        return (left < right ? -1 : 1) * (sort.asc ? 1 : -1);
      }
      if (sort.key === "move") {
        const delta =
          Math.abs(b.move?.change_pct ?? 0) - Math.abs(a.move?.change_pct ?? 0);
        if (delta) return delta;
      } else if (sort.key === "month" || sort.key === "year") {
        const latest = (b.last_limit_up_date || "").localeCompare(
          a.last_limit_up_date || "",
        );
        if (latest) return latest;
      }
      return a.instrument_id.localeCompare(b.instrument_id);
    });
}
