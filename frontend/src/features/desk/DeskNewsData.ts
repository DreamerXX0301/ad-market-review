import { isCalendarDate } from "../../components/marketDate.ts";
import type { NewsStatus, TimelinePage } from "./newsTimeline";
import type {
  CalendarEvent,
  CalendarView,
  NewsView,
  Stage,
  TimelineEntry,
  eventStatuses,
} from "../market/NewsEvents";
import {
  calendarImportance,
  type NewsFilterKey,
} from "../market/newsPresentation.ts";

export const stageNames = {
  auction: "盘前",
  noon: "午间",
  after_close: "盘后",
};
export const stageStates = {
  complete: "已留存",
  partial: "部分可用",
  pending: "等待留存",
  missing: "未留存",
  expired: "已过留存期",
  unavailable: "不可用",
};

export function stageLabel(
  day: NewsView | null,
  status: Stage["status"],
  trading = day?.trading_day,
) {
  if (status === "pending") {
    if (day?.collection_state === "disabled") return "采集未开启";
    if (day?.collection_state === "unknown") return "采集状态待核验";
  }
  if (status === "pending" || status === "missing") {
    if (trading === false) return "休市";
    if (trading === null) return "交易日待核验";
  }
  return stageStates[status];
}

export type NewsRow = TimelineEntry & {
  stage: Stage["stage"] | null;
  capture?: import("./newsTimeline").Capture;
  searchHit?: { term: string; count: number; link: string | null };
  featured: boolean;
};

export function hasArchive(stage?: Stage) {
  return stage?.status === "complete" || stage?.status === "partial";
}

export function defaultNewsStage(day: NewsView | null, archive: NewsRow[]) {
  const latest = [...(day?.stages ?? [])].reverse();
  return (
    latest.find((s) => archive.some((row) => row.stage === s.stage))?.stage ??
    latest.find((s) => hasArchive(s) || s.status === "unavailable")?.stage ??
    day?.latest_due_stage ??
    // Older APIs report only stage states. Never use the browser's local clock.
    latest.find((s) => s.status !== "pending")?.stage ??
    day?.stages[0]?.stage ??
    "auction"
  );
}

/** A current switch says nothing about a saved brief or a historical gap. */
export function newsCollectionNotice(day: NewsView | null) {
  if (
    !day?.stages.length ||
    day.stages.some((s) => s.status !== "pending" && s.status !== "missing")
  )
    return null;
  if (day.collection_state === "disabled")
    return {
      title: "快讯未开启",
      description: "当前站点未开启财联社快讯采集。事件日历独立更新。",
    };
  if (day.collection_state === "unknown")
    return {
      title: "快讯采集状态待核验",
      description: "暂未收到有效的采集状态，无法确认快讯是否已采集或同步。",
    };
  if (day.collection_state !== "enabled") return null;
  if (day.trading_day === false)
    return { title: "今日休市", description: "休市日不安排三档快讯采集。" };
  const next = day.stages.find((s) => s.status === "pending");
  const requirement =
    next?.stage === "after_close"
      ? "当天盘后增量发布并完成后，采集服务空闲时才会尝试。"
      : "确认是交易日且采集服务空闲时才会尝试。";
  return {
    title:
      day.trading_day == null
        ? "快讯已开启，交易日待核验"
        : "快讯已开启，今日尚未留存",
    description: !next
      ? "今天的采集窗口已结束，无法确认来源是否有新增快讯。"
      : next.scheduled_window
        ? `${next.stage === day.latest_due_stage ? "当前" : "下一档"}为${stageNames[next.stage]}快讯（北京时间 ${next.scheduled_window}）。${requirement}`
        : next.reason || requirement,
  };
}

/** A working rolling feed can be complete before the first brief of the day. */
export function timelineCollectionNotice(
  day: NewsView | null,
  info: NewsStatus,
  page: TimelinePage,
) {
  if (
    day?.date !== info.today ||
    page.date !== info.today ||
    page.scope !== "day" ||
    (info.settings.enabled && info.settings.source_authorized === true)
  )
    return null;
  return newsCollectionNotice(day);
}

/** The shared timeline already owns classification, daily selection and source/ID
 * de-duplication. Bind it back to the first archive, including overnight rows. */
export function archivedNews(
  day: NewsView | null,
  timeline: TimelineEntry[],
  featured: TimelineEntry[],
): NewsRow[] {
  if (!day) return [];
  const owners = new Map<string, Stage["stage"]>();
  for (const stage of day.stages) {
    if (!hasArchive(stage)) continue;
    for (const item of stage.items) {
      const key = JSON.stringify([item.source, item.id]);
      if (!owners.has(key)) owners.set(key, stage.stage);
    }
  }
  const picks = new Set(featured.map((row) => row.key));
  const rows: NewsRow[] = [];
  for (const entry of timeline) {
    const stage = owners.get(entry.key);
    if (!stage) continue;
    owners.delete(entry.key);
    rows.push({ ...entry, stage, featured: picks.has(entry.key) });
  }
  return rows;
}

export type NewsOptions = {
  query: string;
  category: NewsFilterKey | "all";
  source: string;
  scope: "all" | "featured" | "important";
  sort: "latest" | "earliest" | "priority" | "source";
};
export const initialNewsOptions: NewsOptions = {
  query: "",
  category: "all",
  source: "",
  scope: "all",
  sort: "latest",
};

export function searchTerms(query: string) {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
}

function matches(terms: string[], fields: string[]) {
  const text = fields.join("\n").toLowerCase();
  return terms.every((term) => text.includes(term));
}

// These are existing labels and explicit source associations only. A text hit
// never promotes a record to featured, important or related to another item.
export function newsEvidence({ item }: NewsRow) {
  return [
    ...(item.topics ?? []).map((tag) => ({
      label: "来源标签",
      value: tag.name,
    })),
    ...(item.symbols ?? []).map((stock) => ({
      label: "关联个股",
      value: [stock.name, stock.symbol].filter(Boolean).join(" "),
    })),
    ...(item.summary ? [{ label: "摘要", value: item.summary }] : []),
  ];
}

function priority(row: NewsRow) {
  return row.category.importance ? 2 : row.featured ? 1 : 0;
}

export function filterNews(rows: NewsRow[], options: NewsOptions) {
  const { query, category, source, scope, sort } = options;
  const terms = searchTerms(query);
  const candidates = rows.filter((row) => {
    if (category !== "all" && !row.category.filters.includes(category))
      return false;
    if (source && row.item.source !== source) return false;
    return (
      !terms.length ||
      matches(terms, [
        row.item.title,
        row.item.source,
        row.time,
        ...newsEvidence(row).map(({ value }) => value),
      ])
    );
  });
  const groups = {
    all: candidates,
    featured: candidates.filter((row) => row.featured),
    important: candidates.filter((row) => row.category.importance),
  };
  const visible = groups[scope].sort((a, b) => {
    if (sort === "priority" && priority(a) !== priority(b))
      return priority(b) - priority(a);
    if (sort === "source") {
      const bySource = a.item.source.localeCompare(b.item.source, "zh-CN");
      if (bySource) return bySource;
    }
    const aKnown = Number.isFinite(a.timestamp);
    const bKnown = Number.isFinite(b.timestamp);
    if (!aKnown || !bKnown) return Number(bKnown) - Number(aKnown);
    return sort === "earliest"
      ? a.timestamp - b.timestamp
      : b.timestamp - a.timestamp;
  });
  return {
    rows: visible,
    terms,
    counts: {
      all: groups.all.length,
      featured: groups.featured.length,
      important: groups.important.length,
    },
  };
}

// Older responses may omit provenance. Never extend the source window to the
// requested end date when the server reports incomplete calendar coverage.
type CalendarArchive = CalendarView & {
  sources?: { coverage_start: string | null; coverage_end: string | null }[];
};
export function calendarFor(
  data: CalendarArchive | null,
  date: string,
  days: CalendarView["days"],
) {
  if (
    !data ||
    data.date !== date ||
    data.days !== days ||
    !isCalendarDate(date)
  )
    return null;
  const end = new Date(date + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + days - 1);
  if (data.end_date !== end.toISOString().slice(0, 10)) return null;
  const source = data.sources?.length === 1 ? data.sources[0] : null;
  const coverage =
    source?.coverage_start &&
    source.coverage_end &&
    isCalendarDate(source.coverage_start) &&
    isCalendarDate(source.coverage_end) &&
    source.coverage_start <= source.coverage_end
      ? source.coverage_start + " 至 " + source.coverage_end
      : null;
  return {
    ...data,
    coverage,
    events:
      data.status !== "available"
        ? []
        : data.events.filter(
            ({ event_date }) =>
              isCalendarDate(event_date) &&
              event_date >= date &&
              event_date <= data.end_date,
          ),
  };
}

export function dailySchedule(
  events: CalendarEvent[],
  labels: typeof eventStatuses,
  query: string,
  importantOnly: boolean,
) {
  const terms = searchTerms(query);
  const hits = events.filter((item) =>
    matches(terms, [
      item.title,
      item.source,
      item.event_date,
      labels[item.status]?.label ?? "",
    ]),
  );
  const important = hits.filter(calendarImportance);
  const rows = importantOnly ? important : hits;
  const buckets = new Map<string, CalendarEvent[]>();
  for (const row of rows) {
    const group = buckets.get(row.event_date);
    if (group) group.push(row);
    else buckets.set(row.event_date, [row]);
  }
  const groups = [...buckets.keys()].sort().map((date) => {
    const items = buckets.get(date)!;
    const first = items[0];
    return {
      date,
      weekday:
        "周" + "日一二三四五六"[new Date(date + "T00:00:00Z").getUTCDay()],
      items,
      source: items.every((row) => row.source === first.source)
        ? first.source
        : null,
      status: items.every((row) => row.status === first.status)
        ? first.status
        : null,
    };
  });
  return { groups, terms, count: rows.length, important: important.length };
}
