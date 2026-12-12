import {
  ladderSearch,
  type LadderSearchNames,
} from "../market/ladderPresentation";
import type {
  DailyMainlineDisplay,
  MainlineSourceItem,
} from "../market/dailyMainlinePresentation";

export type MainlineScope = "primary" | "related";
export type MainlineLevel = "all" | "first" | "streak" | "unknown";
type Direction = {
  key: string;
  name: string;
  type: "重点" | "其他" | "事件催化" | "来源关联" | "个股线索";
  items: MainlineSourceItem[];
};

export function mainlineLevels(items: MainlineSourceItem[]) {
  const first = items.filter((item) => item.height === 1);
  const streak = items.filter((item) => item.height != null && item.height > 1);
  const unknown = items.filter((item) => item.height == null);
  return { all: items, first, streak, unknown };
}

// 主归类每股只计一次。来源关联允许同日原文命中多个方向，不能重复计入主归类。
export function mainlineGroups(
  plan: DailyMainlineDisplay,
  scope: MainlineScope,
  query: string,
  names?: LadderSearchNames,
) {
  if (!plan.available) return [];
  const groups: Direction[] =
    scope === "related"
      ? plan.relatedGroups.map((g) => ({ ...g, type: "来源关联" }))
      : [
          ...plan.groups.map((g) => ({ ...g, type: "重点" as const })),
          ...plan.otherGroups.map((g) => ({
            ...g,
            type:
              g.kind === "catalyst" ? ("事件催化" as const) : ("其他" as const),
          })),
          {
            key: "individual",
            name: "个股线索",
            type: "个股线索",
            items: plan.individualCues,
          },
        ];
  const search = ladderSearch(query, names);
  // 精确结果优先，只在整个范围没有直接命中时才启用近似匹配。
  const hits = search.results(
    groups.flatMap((group) => group.items.map((item) => ({ group, item }))),
    ({ group, item: { stock, sourceReason } }, typo) =>
      search.label(group.name, typo) ||
      search.label(stock.name, typo) ||
      search.contains(stock.instrument_id) ||
      search.contains(sourceReason),
  );
  // 同一只股票在不同来源关联内的命中相互独立。
  const included = new Map<Direction, MainlineSourceItem[]>();
  for (const { group, item } of hits) {
    const entries = included.get(group);
    if (entries) entries.push(item);
    else included.set(group, [item]);
  }
  return groups.flatMap((group) => {
    const items = included.get(group) ?? [];
    if (!items.length) return [];
    const high =
      items.reduce((n, item) => Math.max(n, item.height ?? 0), 0) || null;
    const leaders = high
      ? items.filter((item) => item.height === high).map((item) => item.stock)
      : [];
    const manual = items.filter(
      (item) => !!item.evidence.manual_override,
    ).length;
    return [{ ...group, items, high, leaders, manual }];
  });
}
