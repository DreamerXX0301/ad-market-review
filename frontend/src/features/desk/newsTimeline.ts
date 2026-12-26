import type { Stage, TimelineEntry, timeLabel } from "../market/NewsEvents";
import { classifyNews, selectFeaturedNews } from "../market/newsPresentation";
import type { NewsRow } from "./DeskNewsData";

export const phaseNames = {
  before: "盘前",
  during: "盘中",
  noon: "午间",
  after: "盘后",
  closed: "休市",
  unknown: "交易日待核验",
} as const;
export type Phase = keyof typeof phaseNames;
export type Scope = "day" | "overnight" | "recovery";
export type NewsMode = Scope | "brief";
export type SelectedBatch = { recovery: string; id: number };

export function recoveryQuery(
  group: string | null,
  selection: SelectedBatch | null,
) {
  const batch = selection?.recovery === group ? selection.id : null;
  return {
    batch,
    suffix: group
      ? "&recovery_id=" +
        encodeURIComponent(group) +
        (batch !== null ? "&batch_id=" + batch : "")
      : "",
  };
}
export type Range = { start: string; end: string };
type Overnight = (Range & { kind: "weekend" | "holiday" | "overnight" }) | null;
export type NewsSettings = {
  enabled: boolean;
  revision: number;
  worker_online: boolean;
  worker_busy: boolean;
  source_authorized: boolean | null;
};
export type NewsStatus = {
  date: string;
  today: string;
  now: string;
  settings: NewsSettings;
  recent_brief: string | null;
  trading_day: boolean | null;
  overnight: Overnight;
  content_revision: string;
  phase: Phase;
  interval_minutes: number;
  reason: string | null;
  last_attempt_at: string | null;
  last_result: string | null;
  last_reason: string | null;
  next_at: string | null;
  verified_until: string | null;
  continuous_until: string | null;
  verified: Range[];
  pending: Range[];
  expired: Range[];
  exhausted: Range[];
  recovery:
    | (Range & {
        id: string;
        count: number;
        batch_id: number | null;
        batch_count: number;
      })
    | null;
};
export type Capture = {
  item: TimelineEntry["item"];
  archived_at: string;
  recovered: boolean;
  late: boolean;
  batch_id: number | null;
  brief_date: string | null;
  brief_stage: Stage["stage"] | null;
  phase: Phase;
};
export type TimelinePage = Range & {
  date: string;
  today: string;
  scope: Scope;
  recovery_id: string | null;
  revision: string;
  content_revision: string;
  as_of: string;
  trading_day: boolean | null;
  overnight: Overnight;
  late_count: number;
  coverage_complete: boolean;
  reason: string | null;
  verified: Range[];
  gaps: Range[];
  total: number;
  offset: number;
  next_offset: number | null;
  items: Capture[];
};

export function newsTitle(
  scope: Scope,
  date: string,
  today: string,
  overnight: Overnight,
) {
  if (scope === "day") return date === today ? "今日快讯" : "当日快讯";
  if (scope === "recovery") return "本次补收";
  return overnight?.kind === "weekend"
    ? "周末消息面"
    : overnight?.kind === "holiday"
      ? "休市消息面"
      : "隔夜消息";
}

export const itemKey = ({ item }: Capture) =>
  JSON.stringify([item.source, item.id]);

export function captureRow(capture: Capture, stamp: typeof timeLabel): NewsRow {
  const { item } = capture;
  return {
    key: itemKey(capture),
    item,
    capture,
    stage: capture.brief_stage,
    featured: false,
    category: classifyNews(item),
    timestamp: Date.parse(item.published_at),
    time: stamp(item.published_at, item.published_at.slice(0, 10)),
    closedMarket: capture.phase === "closed",
  };
}

// Classification is shared with the frozen briefs. Select within each original
// publication day so a busy Monday cannot crowd out the entire weekend.
export function timelineRows(
  page: TimelinePage | null,
  stamp: typeof timeLabel,
): NewsRow[] {
  if (!page) return [];
  const byDay = new Map<string, NewsRow[]>();
  const rows = page.items.map((capture): NewsRow => {
    const { item } = capture;
    const day = item.published_at.slice(0, 10);
    const row = captureRow(capture, stamp);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(row);
    return row;
  });
  for (const group of byDay.values())
    for (const row of selectFeaturedNews(group)) row.featured = true;
  return rows;
}

export function groupByPublication(rows: NewsRow[], earliest: boolean) {
  const groups = new Map<string, NewsRow[]>();
  for (const row of rows) {
    const date = row.item.published_at.slice(0, 10);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date)!.push(row);
  }
  return [...groups.entries()].sort(([a], [b]) =>
    earliest ? a.localeCompare(b) : b.localeCompare(a),
  );
}

export function updateCount(previous: TimelinePage, next: TimelinePage) {
  const keys = new Map(previous.items.map((c) => [itemKey(c), c]));
  let added = 0,
    changed = previous.total !== next.total;
  for (const capture of next.items) {
    const prior = keys.get(itemKey(capture));
    if (!prior) added++;
    else if (
      prior.archived_at !== capture.archived_at ||
      prior.phase !== capture.phase ||
      prior.brief_stage !== capture.brief_stage ||
      prior.brief_date !== capture.brief_date ||
      prior.item.title !== capture.item.title
    )
      changed = true;
  }
  return added || changed ? added : null;
}

// Every page must be from one immutable read revision. Never show a partial
// page as the total or append a stale second page to a fresh first page.
export async function readTimeline(
  path: string,
  date: string,
  scope: Scope,
  read: (url: string) => Promise<TimelinePage>,
): Promise<TimelinePage> {
  for (let attempt = 0; ; attempt++) {
    try {
      let first: TimelinePage | null = null;
      const items: Capture[] = [];
      const ids = new Set<string>();
      while (true) {
        const suffix = first
          ? "&offset=" +
            items.length +
            "&revision=" +
            encodeURIComponent(first.revision)
          : "";
        const page = await read(path + "&limit=500" + suffix);
        if (
          page.date !== date ||
          page.scope !== scope ||
          page.offset !== items.length ||
          !page.revision ||
          !Number.isSafeInteger(page.total) ||
          page.total < 0 ||
          (first &&
            (page.revision !== first.revision || page.total !== first.total))
        ) {
          throw new Error("快讯范围或版本已改变，请重新读取。");
        }
        if (!first) first = page;
        for (const item of page.items) {
          const key = itemKey(item);
          if (ids.has(key))
            throw new Error("快讯分页出现重复记录，请重新读取。");
          ids.add(key);
          items.push(item);
        }
        if (page.next_offset === null && items.length === page.total)
          return { ...first, items, next_offset: null };
        if (
          page.next_offset !== items.length ||
          !page.items.length ||
          items.length >= page.total
        )
          throw new Error("快讯分页不完整，请重新读取。");
      }
    } catch (error) {
      if (attempt || (error as { status?: number }).status !== 409) throw error;
    }
  }
}

/** These are local reading preferences. Date ownership stays with App. */
export function newsLocation(
  hash: string,
  date: string,
): { mode: NewsMode; late: boolean } {
  const [route, query] = hash.split("?", 2);
  const params = new URLSearchParams(query);
  if (
    route !== "#news-events" ||
    (params.has("date") && params.get("date") !== date)
  )
    return { mode: "day", late: false };
  const scope = params.get("scope");
  return {
    mode:
      params.has("ai_news") && params.get("ai_news") !== "event"
        ? "brief"
        : scope === "brief" || scope === "overnight" || scope === "recovery"
          ? scope
          : "day",
    late: params.get("date") === date && params.get("late") === "1",
  };
}

export function newsHash(hash: string, mode: NewsMode, late: boolean) {
  const [route, query] = hash.split("?", 2);
  if (route !== "#news-events") return hash;
  const params = new URLSearchParams(query);
  if (params.has("ai_news")) return hash;
  if (mode === "day") params.delete("scope");
  else params.set("scope", mode);
  if (late && params.has("date") && mode !== "recovery" && mode !== "brief")
    params.set("late", "1");
  else params.delete("late");
  return route + (params.size ? "?" + params : "");
}
