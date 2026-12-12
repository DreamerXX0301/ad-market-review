/** Join only by verified A-share id and disclosure window. A hot-money row
 * represents one source label, not an additional stock or account. */
import type { Row } from "../../lib/api";
import {
  dragonTigerBoardAvailable,
  dragonTigerRows,
  uniqueDragonTigerStocks,
  sortDragonTigerRows,
  type DragonTigerBoard,
  type DragonTigerPeriod,
  type DragonTigerRow,
  type DragonTigerSearchMatch,
  type DragonTigerSort,
} from "../market/dragonTigerPresentation";
import { orderRows, type Accessor } from "./tableOrder";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";

export type DisclosureRow = DragonTigerRow & {
  tags: string[];
  associations: DragonTigerRow[];
};
type Match = Partial<Record<DragonTigerBoard, DragonTigerSearchMatch[]>>;
export type SearchResult = {
  date: string;
  query: string;
  snapshot_id: string;
  day_record_sha256: string;
  available: boolean;
  reason?: string;
  matches: Match;
};
const boards = ["all", "org", "hot_money"] as const;
export function dragonArchive(d: Row | null, day: string) {
  const available = (b: DragonTigerBoard) =>
    d?.date === day &&
    d.boards?.[b]?.date === day &&
    dragonTigerBoardAvailable(d, b);
  function read(b: DragonTigerBoard) {
    return available(b)
      ? dragonTigerRows(d, b).filter((r) => r.date === day)
      : [];
  }
  const byBoard = {
    all: read("all"),
    org: read("org"),
    hot_money: read("hot_money"),
  };
  const unverified: (DragonTigerRow & { board: DragonTigerBoard })[] =
    boards.flatMap((board) =>
      byBoard[board]
        .filter((r) => !r.instrument_id || r.range_days == null)
        .map((r) => ({ ...r, board })),
    );
  const tags = new Map<string, DragonTigerRow[]>();
  for (const row of byBoard.hot_money) {
    if (!row.instrument_id || !row.range_days || !row.label_name) continue;
    const key = row.instrument_id + "|" + row.range_days;
    const group = tags.get(key) || [];
    group.push(row);
    tags.set(key, group);
  }
  return { available, byBoard, tags, unverified };
}
export function disclosureRows(
  source: ReturnType<typeof dragonArchive>,
  board: DragonTigerBoard,
  period: DragonTigerPeriod,
  query: string,
  matches: Match | undefined,
) {
  const results = new Map<string, DragonTigerSearchMatch>();
  for (const key of [board, ...boards]) {
    for (const match of matches?.[key] || []) {
      if (
        !match.instrument_id ||
        period !== match.range_days ||
        results.has(match.instrument_id)
      )
        continue;
      results.set(match.instrument_id, match);
    }
  }
  const match = makeFuzzyMatcher(query);
  const rows: DisclosureRow[] = [];
  const groups = new Map<string, number>();
  for (const row of uniqueDragonTigerStocks(
    source.byBoard[board].filter((r) => r.range_days === period),
  )) {
    const id = row.instrument_id!;
    const associations = source.tags.get(id + "|" + period) || [];
    const tags = [
      ...new Set(
        associations.flatMap((r) => (r.label_name ? [r.label_name] : [])),
      ),
    ];
    const search_match = results.get(id);
    if (
      query &&
      (!matches ||
        (!search_match &&
          !match(...tags, ...row.source_concepts.map((c) => c.name))))
    )
      continue;
    rows.push({ ...row, tags, associations, search_match });
    for (const t of tags) groups.set(t, (groups.get(t) || 0) + 1);
  }
  return {
    rows,
    groups: [...groups].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"),
    ),
  };
}
export type DisclosureSort = {
  key: DragonTigerSort["key"] | "industry" | "tags";
  order: DragonTigerSort["order"];
};
export function disclosureSort(
  rows: DisclosureRow[],
  label: string,
  sort: DisclosureSort,
  related?: Accessor<DisclosureRow>,
) {
  const scoped = label
    ? rows
        .filter((r) => r.tags.includes(label))
        .map((row) => {
          const entries = row.associations.filter(
            (a) => a.label_name === label,
          );
          return {
            ...row,
            label_net_value:
              entries.length === 1 ? entries[0].label_net_value : null,
          };
        })
    : rows;
  // The four prototype amount controls always target stock-level amounts.
  if (sort.key === "tags")
    return [...orderRows(scoped, (r) => r.tags.join(" · "), sort.order)];
  if (sort.key === "industry")
    return [...orderRows(scoped, related, sort.order)];
  return sortDragonTigerRows(
    scoped,
    { key: sort.key, order: sort.order },
    label && sort.key === "net" ? "hot_money" : "all",
  ) as DisclosureRow[];
}
