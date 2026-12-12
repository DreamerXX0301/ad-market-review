import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Newspaper, RefreshCw, Star } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import AIEntry from "../ai/AIEntry";
import type {
  CalendarView,
  NewsView,
  Stage,
  TimelineEntry,
} from "../market/NewsEvents";
import { newsFilters } from "../market/newsPresentation";
import { FindInput, Fold, Head, Note, Seg, Title } from "./Prototype";
import {
  archivedNews,
  calendarFor,
  dailySchedule,
  filterNews,
  hasArchive,
  initialNewsOptions,
  stageNames,
  stageStates,
  type NewsOptions,
  type NewsRow,
} from "./DeskNewsData";
import type { NewsReading } from "./DeskNewsDetails";
import { Agenda, NewsListItem, searchKey } from "./DeskNewsRows";
import "./DeskNews.css";

type Read<T> = {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
};
type Props = Omit<NewsReading, "archive" | "schedule" | "calendarLoading"> & {
  news: Read<NewsView>;
  timeline: TimelineEntry[];
  featured: TimelineEntry[];
  calendar: Read<CalendarView>;
};
const stages = Object.entries(stageNames) as [Stage["stage"], string][];
const ranges = [
  ["7", "7 天"],
  ["30", "30 天"],
] as const;
const scopeNames = {
  all: "全部",
  featured: "精选",
  important: "重要",
} as const;

function NewsFeed({
  stage,
  reading,
  rows,
  sources,
}: {
  stage: Stage;
  reading: NewsReading;
  rows: NewsRow[];
  sources: string[];
}) {
  const [options, change] = useState(initialNewsOptions);
  const [open, select] = useState<string | null>(null);
  const stream = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => filterNews(rows, options), [rows, options]);
  const selected =
    open && filtered.rows.some((row) => row.key === open) ? open : null;
  function update(patch: Partial<NewsOptions>) {
    change({ ...options, ...patch });
    select(null);
    if (stream.current) stream.current.scrollTop = 0;
  }
  const reset = () => update(initialNewsOptions);
  const cutoff = stage.cutoff_at && reading.stamp(stage.cutoff_at);
  const closedWindow =
    stage.window_group === "weekend"
      ? "周末窗口"
      : stage.window_group === "holiday"
        ? "节假日窗口"
        : null;
  const groupEnd =
    stage.group_cutoff_at && reading.stamp(stage.group_cutoff_at);
  const tabs = (Object.keys(scopeNames) as NewsOptions["scope"][]).map(
    (scope) =>
      [
        scope,
        <>
          {scope === "important" && <Star aria-hidden="true" size={13} />}
          {scopeNames[scope]}{" "}
          <span data-news-scope={scope}>{filtered.counts[scope]}</span>
        </>,
      ] as const,
  );
  return (
    <>
      <Head
        title={stageNames[stage.stage] + "快讯"}
        side={
          <span className="meta news-cutoff">
            {hasArchive(stage) && (
              <span className="news-local">本地留档 · </span>
            )}
            {sources.length === 1 && <>{sources[0]} · </>}
            {closedWindow && <>含{closedWindow} · </>}
            {cutoff ? (
              <>
                截至{" "}
                <time dateTime={stage.cutoff_at!}>
                  {cutoff.startsWith(reading.date) ? (
                    <>
                      <span className="news-year">{cutoff.slice(0, 5)}</span>
                      {cutoff.slice(5)}
                    </>
                  ) : (
                    cutoff
                  )}
                </time>
                <span className="news-zone">（北京时间）</span>
              </>
            ) : (
              reading.date
            )}
          </span>
        }
      >
        {hasArchive(stage) && (
          <Seg
            label="快讯范围"
            value={options.scope}
            items={tabs}
            onChange={(scope) => update({ scope })}
          />
        )}
      </Head>
      {closedWindow && groupEnd && groupEnd !== cutoff && (
        <p className="meta news-hint">
          {closedWindow}截至 {groupEnd}，之后发布的快讯归入正常时段。
        </p>
      )}
      {stage.status !== "complete" && (
        <div className="news-notice">
          <Note warm>
            {stageStates[stage.status]}　{stage.reason}
          </Note>
        </div>
      )}
      {hasArchive(stage) && rows.length > 0 && (
        <>
          <div className="news-tools" onKeyDown={searchKey}>
            <FindInput
              label="搜索快讯"
              placeholder="搜标题、来源标签、个股或代码"
              value={options.query}
              change={(query) => update({ query })}
            />
            {sources.length > 1 && (
              <select
                className="select news-source"
                aria-label="消息来源"
                title={options.source || "全部来源"}
                value={options.source}
                onChange={(e) => update({ source: e.target.value })}
              >
                <option value="">全部来源</option>
                {sources.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            )}
            <select
              className="select"
              aria-label="消息类别"
              value={options.category}
              onChange={(e) =>
                update({ category: e.target.value as NewsOptions["category"] })
              }
            >
              <option value="all">全部分类</option>
              {newsFilters.map((v) => (
                <option key={v.key} value={v.key}>
                  {v.label}
                </option>
              ))}
            </select>
            <select
              className="select"
              aria-label="快讯排序"
              value={options.sort}
              onChange={(e) =>
                update({ sort: e.target.value as NewsOptions["sort"] })
              }
            >
              <option value="latest">最新发布</option>
              <option value="earliest">最早发布</option>
              <option value="priority">重要优先</option>
              {sources.length > 1 && <option value="source">按来源</option>}
            </select>
            <button type="button" className="link" onClick={reset}>
              重置
            </button>
          </div>
          {options.sort === "priority" && (
            <p className="meta news-hint">
              重要在前，其次为其他精选，组内按原文发布时间从新到旧排列。
            </p>
          )}
          <span className="desk-sr" role="status">
            本地样本 {rows.length} 条，当前显示 {filtered.rows.length} 条
          </span>
          {filtered.rows.length ? (
            <div
              className="news-stream"
              ref={stream}
              role="region"
              aria-label="快讯列表"
            >
              {filtered.rows.map((row, index) => (
                <NewsListItem
                  key={row.key}
                  row={row}
                  terms={filtered.terms}
                  showSource={sources.length > 1}
                  reading={reading}
                  expanded={selected === row.key}
                  tabStop={!selected && index === 0}
                  select={select}
                />
              ))}
            </div>
          ) : (
            <div className="empty">
              <Newspaper size={22} aria-hidden="true" />
              <h3>当前时段没有匹配的快讯</h3>
              {options.scope === "important" && filtered.counts.all > 0 ? (
                <p>
                  当前范围没有带重要标记的快讯。重要依据限于正式政策、核心经济数据和重大公司披露。
                </p>
              ) : (
                <p>可修改关键词、切换时段或清空筛选。</p>
              )}
              <div className="wrap">
                {options.scope === "important" &&
                  filtered.counts.featured > 0 && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => update({ scope: "featured" })}
                    >
                      查看精选 {filtered.counts.featured} 条
                    </button>
                  )}
                <button type="button" className="btn small" onClick={reset}>
                  重置筛选
                </button>
              </div>
            </div>
          )}
          <div className="news-foot">
            <span>
              显示 {filtered.rows.length} / {rows.length} 条本地快讯
            </span>
            {!!filtered.rows.length && (
              <>
                <span className="news-shortcuts">
                  ↑ ↓ 切换　回车展开　Esc 收起
                </span>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    select(null);
                    if (stream.current) stream.current.scrollTop = 0;
                    stream.current
                      ?.querySelector<HTMLButtonElement>("[data-news-item]")
                      ?.focus();
                  }}
                >
                  <ArrowUp size={13} />
                  回到首条
                </button>
              </>
            )}
          </div>
        </>
      )}
      {stage.status === "complete" && !rows.length && (
        <div className="news-notice">
          <Note>此时段已核验的来源区间内没有新增快讯。</Note>
        </div>
      )}
    </>
  );
}

function Schedule({
  reading,
  calendar,
}: {
  reading: NewsReading;
  calendar: Read<CalendarView>;
}) {
  const { date, days, setDays, schedule, labels } = reading;
  const [query, search] = useState("");
  const [major, setMajor] = useState(false);
  const result = dailySchedule(schedule?.events ?? [], labels, query, major);
  const available = schedule?.status === "available";
  return (
    <>
      <Head
        title="事件日历"
        side={
          available && (
            <span className="meta" role="status">
              {result.count} 项 · {result.groups.length} 天
            </span>
          )
        }
      >
        <Seg
          micro
          label="日程范围"
          value={String(days)}
          items={ranges}
          onChange={(k) => setDays(k === "7" ? 7 : 30)}
        />
      </Head>
      {calendar.error ? (
        <ErrorBox message={calendar.error} retry={calendar.reload} />
      ) : !schedule && calendar.loading ? (
        <Loading />
      ) : !available ? (
        <div className="news-notice">
          <Note warm>{schedule?.reason || "所选日期与日程范围无法核验。"}</Note>
        </div>
      ) : (
        <>
          <p className="news-hint meta">
            {date} 至 {schedule.end_date} · 含当天
          </p>
          {schedule.reason && (
            <div className="news-notice">
              <Note warm>
                {schedule.reason}
                {schedule.coverage && (
                  <span className="news-coverage">
                    来源覆盖 {schedule.coverage}
                  </span>
                )}
              </Note>
            </div>
          )}
          {!!schedule.events.length && (
            <div className="news-tools" onKeyDown={searchKey}>
              <FindInput
                label="搜索日程"
                placeholder="搜日程、日期或来源"
                value={query}
                change={search}
              />
              <button
                type="button"
                aria-label="日程只看重要"
                aria-pressed={major}
                className={"pill" + (major ? " on" : "")}
                onClick={() => setMajor(!major)}
              >
                <Star
                  size={14}
                  aria-hidden="true"
                  fill={major ? "currentColor" : "none"}
                />
                只看重要 {result.important}
              </button>
            </div>
          )}
          {result.groups.length ? (
            <Agenda
              key={JSON.stringify([days, query, major])}
              reading={reading}
              result={result}
            />
          ) : (
            <div className="news-notice">
              <Note>
                {schedule.events.length ? (
                  <>
                    {major ? "没有符合条件的重点日程。" : "没有匹配的日程。"}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        search("");
                        setMajor(false);
                      }}
                    >
                      清空日程筛选
                    </button>
                  </>
                ) : (
                  "该范围没有已留档的日程。"
                )}
                {days === 7 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => setDays(30)}
                  >
                    查看 30 天
                  </button>
                )}
              </Note>
            </div>
          )}
          <div className="news-foot">
            按计划日期分组，暂定安排以来源后续公告为准。
          </div>
        </>
      )}
    </>
  );
}

function Sources({
  day,
  reading,
  reload,
  busy,
}: {
  day: NewsView | null;
  reading: NewsReading;
  reload: () => void;
  busy: boolean;
}) {
  const fmt = (value?: string | null) =>
    value ? reading.stamp(value) : "未登记";
  return (
    <section className="card" data-desk-section="来源与窗口">
      <Head title="来源与窗口">
        <button
          type="button"
          className="btn small"
          disabled={busy}
          onClick={reload}
        >
          <RefreshCw size={13} />
          重新读取
        </button>
      </Head>
      <div className="padx pb vlist">
        {day?.stages.map((s) => (
          <Fold
            key={s.stage}
            title={stageNames[s.stage]}
            meta={
              <span data-archive-status={s.status}>
                {stageStates[s.status]}
              </span>
            }
          >
            <div className="pad">
              <dl className="dl">
                <dt>窗口起点</dt>
                <dd>{fmt(s.window_start_at)}</dd>
                <dt>截至</dt>
                <dd>{fmt(s.cutoff_at)}</dd>
                <dt>留存时间</dt>
                <dd>{fmt(s.captured_at)}</dd>
                {s.group_cutoff_at && (
                  <>
                    <dt>休市窗口截至</dt>
                    <dd>{fmt(s.group_cutoff_at)}</dd>
                  </>
                )}
                <dt>来源</dt>
                <dd>
                  {Array.from(new Set(s.items.map((r) => r.source))).join(
                    "、",
                  ) || "未登记"}
                </dd>
              </dl>
              {s.reason && <p className="sub">{s.reason}</p>}
            </div>
          </Fold>
        ))}
        {day ? (
          <span className="meta">
            快讯保留 {day.retention_days}{" "}
            个自然日，时间均为北京时间。来源标签仅用于检索。
          </span>
        ) : (
          <span className="meta">{reading.date} 的快讯留档待核验。</span>
        )}
        {!!reading.archive.length && (
          <AIEntry
            kind="market"
            asOf={reading.date}
            newsContext={{ kind: "day" }}
          />
        )}
      </div>
    </section>
  );
}

export default function DeskNews({
  news,
  calendar,
  timeline,
  featured,
  ...props
}: Props) {
  const { date, days } = props;
  const [stage, setStage] = useState<Stage["stage"]>("after_close");
  const day = !news.error && news.data?.date === date ? news.data : null;
  const slot = day?.stages.find((s) => s.stage === stage);
  const archive = useMemo(
    () => archivedNews(day, timeline, featured),
    [day, timeline, featured],
  );
  const rows = useMemo(
    () => archive.filter((row) => row.stage === stage),
    [archive, stage],
  );
  const sources = useMemo(
    () =>
      [...new Set(rows.map((row) => row.item.source))].sort((a, b) =>
        a.localeCompare(b, "zh-CN"),
      ),
    [rows],
  );
  // A replacement archive can remove the source selector itself, so its old
  // filter must never survive a change in the available sources.
  const feedKey = JSON.stringify([date, stage, slot?.captured_at, sources]);
  const schedule = useMemo(
    () => calendarFor(calendar.error ? null : calendar.data, date, days),
    [calendar.error, calendar.data, date, days],
  );
  const reading = {
    ...props,
    archive,
    schedule,
    calendarLoading: calendar.loading,
  };
  const feed = useRef<HTMLElement>(null);
  const agenda = useRef<HTMLElement>(null);
  function jump(node: HTMLElement | null) {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "start" });
  }
  const tabs = stages.map(([key, name]) => {
    const data = day?.stages.find((s) => s.stage === key);
    return [
      key,
      <>
        {name}
        {hasArchive(data) && (
          <span aria-hidden="true">
            {archive.filter((row) => row.stage === key).length}
          </span>
        )}
      </>,
    ] as const;
  });

  return (
    <div className="ui-view ui-news" data-ui-page="news-events">
      <Title title="消息与事件">
        <button
          type="button"
          className="link news-jump"
          onClick={() => jump(agenda.current)}
        >
          查看日程
          <ArrowDown size={14} />
        </button>
        <Seg label="消息时段" items={tabs} value={stage} onChange={setStage} />
      </Title>
      <div className="news-layout">
        <section
          className="card news-feed"
          ref={feed}
          tabIndex={-1}
          data-desk-section="消息时间轴"
        >
          {news.error ? (
            <ErrorBox message={news.error} retry={news.reload} />
          ) : !day && news.loading ? (
            <Loading />
          ) : !slot ? (
            <div className="pad">
              <Note warm>没有匹配所选日期和时段的本地档案。</Note>
            </div>
          ) : (
            <NewsFeed
              key={feedKey}
              stage={slot}
              reading={reading}
              rows={rows}
              sources={sources}
            />
          )}
        </section>
        <aside className="stack">
          <section
            className="card news-calendar"
            ref={agenda}
            tabIndex={-1}
            data-desk-section="事件日历"
          >
            <Schedule key={date} reading={reading} calendar={calendar} />
            <button
              type="button"
              className="link news-jump"
              onClick={() => jump(feed.current)}
            >
              回到快讯
              <ArrowUp size={14} />
            </button>
          </section>
          <Sources
            key={date}
            day={day}
            reading={reading}
            busy={news.loading || calendar.loading}
            reload={() => {
              news.reload();
              calendar.reload();
            }}
          />
        </aside>
      </div>
    </div>
  );
}
