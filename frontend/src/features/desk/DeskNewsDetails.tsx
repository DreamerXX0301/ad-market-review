import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import AIEntry from "../ai/AIEntry";
import type {
  CalendarEvent,
  SourceLink,
  eventStatuses,
  timeLabel,
} from "../market/NewsEvents";
import { calendarImportance } from "../market/newsPresentation";
import { stageNames, type calendarFor, type NewsRow } from "./DeskNewsData";

export type NewsReading = {
  date: string;
  days: 7 | 30;
  setDays: (days: 7 | 30) => void;
  onStock?: (id: string) => void;
  labels: typeof eventStatuses;
  stamp: typeof timeLabel;
  SourceLink: typeof SourceLink;
  archive: NewsRow[];
  schedule: ReturnType<typeof calendarFor>;
  calendarLoading: boolean;
};

export function EventState({
  status,
  labels,
}: {
  status: CalendarEvent["status"];
  labels: NewsReading["labels"];
}) {
  return (
    <span className="news-status" data-event-status={status}>
      {labels[status]?.label ?? "状态未知"}
    </span>
  );
}

export function MoveTag({
  move,
}: {
  move: NonNullable<NewsRow["category"]["move"]>;
}) {
  const Icon = move.direction === "up" ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="tag" data-news-move={move.direction}>
      <Icon size={13} aria-hidden="true" />
      {move.label}
    </span>
  );
}

function Topics({
  topics,
  label,
}: {
  topics: CalendarEvent["topics"];
  label: string;
}) {
  if (!topics?.length) return <p className="meta">暂无已核验的题材关联。</p>;
  const basis = topics.every((t) => t.basis === topics[0].basis)
    ? topics[0].basis
    : null;
  return (
    <div className="wrap news-topics">
      <span>{label}</span>
      {topics.map((t, index) => (
        <span className="pair" key={index}>
          <span className="tag">{t.name}</span>
          {!basis && <small>{t.basis}</small>}
        </span>
      ))}
      {basis && <small>{basis}</small>}
    </div>
  );
}

function RelatedEvent({ id, reading }: { id: string; reading: NewsReading }) {
  const { schedule, days, setDays, calendarLoading } = reading;
  const event = schedule?.events.find((item) => item.id === id);
  if (event)
    return (
      <details className="news-related" key={event.id}>
        <summary>
          相关日程 · {event.event_date} ·{" "}
          <EventState status={event.status} labels={reading.labels} /> ·{" "}
          {event.title}
        </summary>
        <EventDetails event={event} reading={reading} nested />
      </details>
    );
  if (calendarLoading) return <p className="meta">正在核对关联日程…</p>;
  if (days === 7)
    return (
      <button className="btn small" type="button" onClick={() => setDays(30)}>
        核对 30 天关联日程
      </button>
    );
  return (
    <p className="meta">
      {schedule?.status === "available"
        ? "30 天范围的已留档日程中未找到对应记录。"
        : "当前日历暂不可核验。"}
      {schedule?.reason}
    </p>
  );
}

export function NewsDetails({
  row,
  reading,
  nested = false,
}: {
  row: NewsRow;
  reading: NewsReading;
  nested?: boolean;
}) {
  const { date, onStock, stamp, SourceLink } = reading;
  const { item, category } = row;
  return (
    <div className="news-detail" aria-label="快讯来源" role="group">
      <div className="news-facts">
        <span>
          {stageNames[row.stage]} · {item.source} ·{" "}
          <span data-news-tone={category.tone}>{category.label}</span>
        </span>
        <span>
          原文发布{" "}
          <time dateTime={item.published_at}>{stamp(item.published_at)}</time>
        </span>
        <span>
          首次留存 {item.first_seen_at ? stamp(item.first_seen_at) : "未登记"}
        </span>
      </div>
      {item.summary && <p>{item.summary}</p>}
      <p className={category.importance ? "warn" : "meta"}>
        重要依据 · {category.importance?.reason ?? "无重要标记"}
      </p>
      {category.move && (
        <p className="meta">
          <MoveTag move={category.move} />{" "}
          为原文报道的行情，时间以原文发布为准。
        </p>
      )}
      <Topics topics={item.topics} label="来源标签" />
      {item.symbols?.map((stock, index) => (
        <div key={index} className="wrap">
          <span>关联个股</span>
          <button
            type="button"
            className="link"
            disabled={!onStock}
            onClick={() => onStock?.(stock.symbol)}
          >
            {stock.name} {stock.symbol}
          </button>
          <small>{stock.basis}</small>
        </div>
      ))}
      {!nested && item.event_id && (
        <RelatedEvent id={item.event_id} reading={reading} />
      )}
      <div className="wrap news-links">
        <SourceLink source={item} />
        <AIEntry
          kind="market"
          asOf={date}
          newsContext={{ kind: "news", source: item.source, id: item.id }}
        />
      </div>
    </div>
  );
}

export function EventDetails({
  event,
  reading,
  nested = false,
}: {
  event: CalendarEvent;
  reading: NewsReading;
  nested?: boolean;
}) {
  const { labels, stamp, SourceLink, date, days, archive } = reading;
  const mark = calendarImportance(event);
  const linked =
    nested || !event.id
      ? []
      : archive.filter(({ item }) => item.event_id === event.id);
  return (
    <div className="news-detail" aria-label="日程详情" role="group">
      <div className="news-facts">
        <span>
          计划日期 {event.event_date} ·{" "}
          <EventState status={event.status} labels={labels} />
        </span>
        <span>
          {event.source} · 原始发布{" "}
          {event.published_at
            ? stamp(event.published_at)
            : event.published_date || "未登记"}
        </span>
      </div>
      {mark && (
        <p className="warn">
          {mark.label} · {mark.reason}
        </p>
      )}
      {event.summary && <p>{event.summary}</p>}
      <Topics topics={event.topics} label="相关题材" />
      {!nested &&
        (linked.length ? (
          linked.map((row) => (
            <details key={row.key} className="news-related">
              <summary>
                相关快讯 · {stageNames[row.stage]} {row.time} · {row.item.title}
              </summary>
              <NewsDetails row={row} reading={reading} nested />
            </details>
          ))
        ) : (
          <p className="meta">当日已留档快讯中暂无可核验的关联记录。</p>
        ))}
      <div className="wrap news-links">
        <SourceLink source={event} />
        <AIEntry
          kind="market"
          asOf={date}
          newsContext={{
            kind: "event",
            source: event.source,
            id: event.id,
            days,
          }}
        />
      </div>
    </div>
  );
}
