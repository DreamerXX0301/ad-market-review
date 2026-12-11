import type { Row } from "../../lib/api";
import type { MarketSort } from "./marketPresentation";

export function sharedGainersFirstPage(
  page: number,
  topN: number | null,
  unranked: boolean,
  query: string,
  sort: MarketSort,
) {
  // All positive scopes start with the same 25 rows in original rank order.
  // The full market can include unranked rows even on page one.
  return (
    page === 1 &&
    topN !== null &&
    !unranked &&
    !query &&
    sort.key === "change_30d_pct" &&
    sort.order === "desc"
  );
}

export function applyGainersFirstPageScope(data: Row | null, topN: number) {
  if (!data || topN === 100) return data;
  const ranked = data.summary?.available_ranked_total;
  if (!Number.isSafeInteger(ranked) || ranked < 0) return null;

  const total = Math.min(topN, ranked);
  return {
    ...data,
    total,
    pages: Math.max(1, Math.ceil(total / data.page_size)),
    summary: { ...data.summary, top_n: topN, rank_scope_total: total },
  };
}
