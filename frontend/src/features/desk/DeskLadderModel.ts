import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { previousBoardHeight } from "../market/boardPresentation";
import {
  buildDailyMainlineDisplay,
  validManualOverride,
} from "../market/dailyMainlinePresentation";
import {
  ladderCardAttribution,
  ladderThemeGroups,
} from "../market/ladderBoardPresentation";
import {
  groupLadderRows,
  ladderTopics,
  type LadderTopic,
} from "../market/ladderPresentation";
import { sortMarketRows, type MarketSort } from "../market/marketPresentation";
import { orderRows, type TableOrder, type Accessor } from "./tableOrder";

const observed = (value: unknown, day: string) =>
  typeof value === "string" && isCalendarDate(value) && value <= day;
const origin = (row: Row, day: string, snapshot: string) =>
  (!row.date || row.date === day) &&
  (!row.snapshot_id || row.snapshot_id === snapshot);

export function datedLinks(row: Row, day: string, snapshot: string) {
  return ladderTopics(row).filter(
    (t) =>
      origin(t, day, snapshot) &&
      observed(t.observed_date ?? t.membership_observed_date, day),
  );
}
/** A published ladder carries the prior session in its classification receipts.
 * Never compute yesterday by subtraction or derive its height from today's streak. */
export function confirmedStocks(
  rows: Row[],
  day: string,
  snapshot: string,
  coverage?: Row,
) {
  const previousDays = new Set(
    Object.values(coverage ?? {})
      .filter(
        (r) =>
          r?.date === day &&
          origin(r, day, snapshot) &&
          observed(r.previous_date, day) &&
          r.previous_date < day,
      )
      .map((r) => r.previous_date),
  );
  const previous = previousDays.size === 1 ? [...previousDays][0] : null;
  const valid = rows.filter(
    (r) =>
      r.date === day &&
      r.snapshot_id === snapshot &&
      r.limit_up_state === true &&
      typeof r.instrument_id === "string" &&
      r.instrument_id,
  );
  const seen = new Set<string>(),
    repeated = new Set<string>();
  for (const r of valid) {
    if (seen.has(r.instrument_id)) repeated.add(r.instrument_id);
    seen.add(r.instrument_id);
  }
  return valid
    .filter((r) => !repeated.has(r.instrument_id))
    .map((row): Row => {
      const bound = {
        ...row,
        topics: datedLinks(row, day, snapshot),
        previous_board_date: row.previous_board_date ?? previous,
      };
      return {
        ...bound,
        manual_override: validManualOverride(row.manual_override, day)
          ? row.manual_override
          : undefined,
        previous_board_count: previousBoardHeight(bound, day, snapshot),
      };
    });
}

/** One row may belong to several directions. Never merge providers or membership dates by name. */
export function ladderDirections(
  rows: Row[],
  themes: Row[],
  day: string,
  snapshot: string,
) {
  const index = new Map<string, Row | null>();
  for (const theme of themes) {
    if (
      !theme?.topic_id ||
      !origin(theme, day, snapshot) ||
      !observed(theme.membership_observed_date, day)
    )
      continue;
    index.set(theme.topic_id, index.has(theme.topic_id) ? null : theme);
  }
  const valid = Array.from(index.values()).filter((t): t is Row => !!t);
  const bound = rows.map((row) => ({
    ...row,
    topics: ladderTopics(row).filter((t) => {
      const theme = t.topic_id && index.get(t.topic_id);
      return (
        theme &&
        theme.kind === t.kind &&
        theme.membership_observed_date ===
          (t.observed_date ?? t.membership_observed_date)
      );
    }),
  }));
  return ladderThemeGroups(bound, valid).map((group) => {
    const groups = groupLadderRows(group.items);
    const count = group.items.length;
    const exact =
      group.theme.complete === true && group.theme.limit_up_count === count;
    const high = groups[0]?.height ?? null;
    const heightExact = exact && !groups.some((g) => g.height === null);
    return { ...group, groups, count, high, exact, heightExact };
  });
}
export type LadderDirection = ReturnType<typeof ladderDirections>[number];

/** Primary close groups have no catalogue identity, even if their titles coincide. */
export function placementDirections(
  rows: Row[],
  data: Row,
  day: string,
): LadderDirection[] {
  const plan = buildDailyMainlineDisplay(
    day,
    rows,
    data.system_mainlines,
    data.snapshot_id,
  );
  if (!plan.available) return [];
  return [...plan.groups, ...plan.otherGroups].flatMap((group) => {
    if (group.kind !== "direction") return [];
    const items = group.items.map((item): Row => ({
      ...item.stock,
      board_count: item.height,
      manual_override: item.evidence.manual_override,
      display_direction: group.name,
    }));
    const groups = groupLadderRows(items);
    const exact = data.main_coverage?.complete === true;
    const topicKind =
      group.items.find((item) => item.evidence.manual_override)?.evidence
        .manual_override?.kind ?? "concept";
    return [
      {
        topic: {
          key: "placement:" + group.key,
          name: group.name,
          kind: "placement",
          placement_kind: topicKind,
        },
        theme: { manual_count: group.manualCount },
        items,
        groups,
        count: items.length,
        countLabel: items.length + " 只",
        exact,
        high: group.maxKnownHeight,
        heightExact: exact && !groups.some((g) => g.height === null),
      },
    ];
  });
}

/** Keep attribution verbatim. Matching terms only change the order of existing membership chips. */
export function ladderLabels(row: Row, active?: LadderTopic) {
  const {
    sourceIndustry,
    industryTopics,
    conceptTopics,
    otherTopics,
    sourceReason,
  } = ladderCardAttribution(row, active);
  const reason =
    sourceReason &&
    !/^(暂无|未知|无|未披露|未提供|暂无原因)$/.test(sourceReason)
      ? sourceReason
      : null;
  const tokens = reason?.split(/[+＋]/u).map((v) => v.trim()) ?? [];
  const priority = (t: LadderTopic) =>
    tokens.includes(t.name) ? tokens.indexOf(t.name) : tokens.length;
  const prioritize = (a: LadderTopic, b: LadderTopic) =>
    priority(a) - priority(b);
  const industry = industryTopics.sort(prioritize)[0];
  const concepts = conceptTopics.sort(prioritize);
  const shown = [...(industry ? [industry] : []), ...concepts.slice(0, 1)];
  const others = [
    ...concepts.slice(1),
    ...industryTopics.slice(1),
    ...otherTopics,
  ];
  return { industry: industry?.name || sourceIndustry, shown, others, reason };
}

export const ladderHeads = [
  "股票",
  "板高",
  "收盘价",
  "涨跌幅",
  "首次封板",
  "末次封板",
  "成交额",
  "行业 / 题材",
  "自选",
];
export const ladderFields = (watch?: ReadonlySet<string>): Accessor<Row>[] => [
  (r: Row) => r.name,
  (r: Row) =>
    Number.isSafeInteger(r.board_count) && r.board_count > 0
      ? r.board_count
      : null,
  (r: Row) => r.close,
  (r: Row) => r.change_pct,
  (r: Row) => r.first_limit_time,
  (r: Row) => r.last_limit_time,
  (r: Row) => r.amount,
  (r: Row) => {
    const labels = ladderLabels(r);
    return r.manual_override?.name ?? labels.industry ?? labels.shown[0]?.name;
  },
  (r: Row) => (watch ? Number(watch.has(r.instrument_id)) : null),
];
export function orderLadder(
  rows: Row[],
  level: string,
  groupSort: MarketSort,
  header?: TableOrder,
  fields = ladderFields(),
) {
  const groups = groupLadderRows(rows).filter(
    (g) => level === "all" || String(g.height) === level,
  );
  if (!header) return groups.flatMap((g) => sortMarketRows(g.items, groupSort));
  // A header click compares all filtered rows, including every page and board height.
  return [
    ...orderRows(
      groups.flatMap((g) => g.items),
      fields[header.column],
      header.direction,
    ),
  ];
}
