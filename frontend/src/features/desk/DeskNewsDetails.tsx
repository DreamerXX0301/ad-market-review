import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import AIEntry from "../ai/AIEntry";
import type {
  CalendarEvent,
  SourceLink,
  Stage,
  eventStatuses,
  timeLabel,
} from "../market/NewsEvents";
import { calendarImportance } from "../market/newsPresentation";
import { stageNames, type calendarFor, type NewsRow } from "./DeskNewsData";
import { FlashBody } from "../fuyao/Stories";
import { phaseNames } from "./newsTimeline";
import { archiveMatch } from "./ArchiveMatch";

const rowPhase = (row: NewsRow) =>
  row.capture
    ? phaseNames[row.capture.phase]
    : row.stage
      ? stageNames[row.stage]
      : "时段待核验";

export type NewsReading = {
  returnKey?: string;
  returnWarning?: string;
  date: string;
  days: 7 | 30;
  setDays: (days: 7 | 30) => void;
  onStock?: (id: string) => void;
  onSectorStock?: import("../sector/SectorMembersDialog").SectorMemberStockCallback;
  businessDate?: string;
  publishedDates?: string[];
  labels: typeof eventStatuses;
  stamp: typeof timeLabel;
  SourceLink: typeof SourceLink;
  archive: NewsRow[];
  visibleNews?: NewsRow[];
  stages?: Stage[];
  reviewStage?: (stage: Stage["stage"]) => void;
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
  const matches = schedule?.events.filter((item) => item.id === id);
  if (matches && matches.length > 1)
    return <p className="meta">存在多条同标识日程，暂时无法核验关联。</p>;
  const event = matches?.[0];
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

function compareBrief(row: NewsRow, reading: NewsReading) {
  const { capture, item } = row;
  const { stages, date } = reading;
  if (!capture || !stages?.length || !reading.reviewStage) return null;
  const published = Date.parse(item.published_at);
  const first = stages.find((s) => s.stage === "auction");
  const close = stages.find((s) => s.stage === "after_close");
  const target =
    capture.brief_date === date && capture.brief_stage
      ? stages.find((s) => s.stage === capture.brief_stage)
      : item.published_at.slice(0, 10) !== date
        ? first
        : (stages.find(
            (s) => s.cutoff_at && published <= Date.parse(s.cutoff_at),
          ) ??
          (capture.phase === "before"
            ? first
            : capture.phase === "after"
              ? close
              : null));
  if (!target) return null;
  const name = stageNames[target.stage] + "简报";
  const note =
    target.status === "missing"
      ? name + "未留存，后来收录的快讯只在时间轴展示。"
      : target.captured_at && published > Date.parse(target.captured_at)
        ? "原文发布时，" + name + "已留存。"
        : target.captured_at &&
            Date.parse(capture.archived_at) > Date.parse(target.captured_at)
          ? "这个版本在" + name + "留存后才收录。"
          : null;
  return { key: target.stage, name, note };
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
  const { item, category, capture } = row;
  const publishedDay = item.published_at.slice(0, 10);
  const comparison = compareBrief(row, reading);
  const retainedAt =
    capture?.archived_at ??
    reading.stages?.find((s) => s.stage === row.stage)?.captured_at;
  const frozen =
    !capture ||
    (capture.brief_date === date &&
      !capture.late &&
      reading.archive.some(
        (other) =>
          other.key === row.key &&
          other.item.published_at === item.published_at &&
          other.item.title === item.title &&
          other.item.summary === item.summary &&
          other.item.url === item.url,
      ));
  return (
    <div className="news-detail" aria-label="快讯来源" role="group">
      <div className="news-facts">
        <span>
          {rowPhase(row)} · {item.source} ·{" "}
          <span data-news-tone={category.tone}>{category.label}</span>
        </span>
        <span>
          原文发布{" "}
          <time dateTime={item.published_at}>{stamp(item.published_at)}</time>
        </span>
        <span>
          首次观测 {item.first_seen_at ? stamp(item.first_seen_at) : "未登记"}
        </span>
        {retainedAt && (
          <span>
            {capture?.recovered ? "补收入库" : "实际留存"}{" "}
            <time dateTime={retainedAt}>{stamp(retainedAt)}</time>
          </span>
        )}
      </div>
      {item.summary && (
        <p>
          {row.searchHit
            ? archiveMatch(item.summary, row.searchHit.term)
            : item.summary}
        </p>
      )}
      <FlashBody item={item} />
      {comparison?.note && <p className="meta">{comparison.note}</p>}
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
        {comparison && (
          <button
            className="btn small"
            type="button"
            onClick={() => reading.reviewStage?.(comparison.key)}
          >
            核对{comparison.name}
          </button>
        )}
        {capture && publishedDay !== date && (
          <a
            className="btn small"
            href={
              "#news-events?date=" +
              publishedDay +
              (capture.late ? "&late=1" : "")
            }
          >
            查看发布日
          </a>
        )}
        {frozen && (
          <AIEntry
            kind="market"
            asOf={date}
            newsContext={{ kind: "news", source: item.source, id: item.id }}
          />
        )}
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
  const unique =
    reading.schedule?.events.filter((e) => e.id === event.id).length === 1;
  const linked =
    nested || !event.id || !unique
      ? []
      : (reading.visibleNews ?? archive).filter(
          ({ item }) => item.event_id === event.id,
        );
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
                相关快讯 · {rowPhase(row)} {row.time} · {row.item.title}
              </summary>
              <NewsDetails row={row} reading={reading} nested />
            </details>
          ))
        ) : (
          <p className="meta">当前留档中暂无可核验的关联快讯。</p>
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
