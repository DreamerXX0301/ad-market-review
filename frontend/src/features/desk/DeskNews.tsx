import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  Newspaper,
  RefreshCw,
  Search,
  Star,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { CurrentTopics } from "../fuyao/Stories";
import { SharedSource } from "../fuyao/LocalSource";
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
  defaultNewsStage,
  filterNews,
  hasArchive,
  initialNewsOptions,
  newsCollectionNotice,
  stageLabel,
  stageNames,
  timelineCollectionNotice,
  type NewsOptions,
  type NewsRow,
} from "./DeskNewsData";
import type { NewsReading } from "./DeskNewsDetails";
import { Agenda, NewsListItem, searchKey } from "./DeskNewsRows";
import { useNewsSectors } from "./NewsSectorLinks";
import { NewsCoverage } from "./DeskNewsCoverage";
import { NewsPlanSheet } from "./DeskNewsPlan";
import {
  DayFilters,
  FlowCaption,
  StreamEmpty,
  PublicationHeading,
  type Flow,
  type Period,
} from "./DeskNewsStream";
import {
  groupByPublication,
  timelineRows,
  newsTitle,
  newsLocation,
  newsHash,
  type NewsMode,
  type SelectedBatch,
} from "./newsTimeline";
import { useNewsTimeline } from "./useNewsTimeline";
import { NewsArchiveSearch } from "./NewsArchiveSearch";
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
  searchArchive,
  stage,
  day = null,
  manual = false,
  flow,
  reading,
  rows: entries,
  sources,
}: {
  searchArchive: (query: string) => void;
  stage?: Stage;
  day?: NewsView | null;
  manual?: boolean;
  flow?: Flow;
  reading: NewsReading;
  rows: NewsRow[];
  sources: string[];
}) {
  const defaults: NewsOptions =
    flow?.page.scope === "recovery"
      ? { ...initialNewsOptions, sort: "priority" }
      : initialNewsOptions;
  const [options, change] = useState(defaults);
  const [phase, choose] = useState<Period>("all");
  const rows = useMemo(
    () =>
      phase === "all"
        ? entries
        : entries.filter((r) => r.capture?.phase === phase),
    [entries, phase],
  );
  const available = !!flow || hasArchive(stage);
  const notice = newsCollectionNotice(day);
  const boards = useNewsSectors(
    reading,
    entries,
    flow ? flow.page.scope === "overnight" : stage?.stage !== "after_close",
  );
  const [open, select] = useState<string | null>(() =>
    reading.returnKey?.startsWith("news:") ? reading.returnKey.slice(5) : null,
  );
  const stream = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => filterNews(rows, options), [rows, options]);
  const groups = useMemo(
    (): [string, NewsRow[]][] =>
      flow && flow.page.scope !== "day"
        ? groupByPublication(filtered.rows, options.sort === "earliest")
        : [["", filtered.rows]],
    [flow?.page.scope, filtered.rows, options.sort],
  );
  const selected =
    open && filtered.rows.some((row) => row.key === open) ? open : null;
  function update(patch: Partial<NewsOptions>) {
    change({ ...options, ...patch });
    select(null);
    if (stream.current) stream.current.scrollTop = 0;
  }
  const reset = () => {
    choose("all");
    update(defaults);
  };
  const cutoff = stage?.cutoff_at && reading.stamp(stage.cutoff_at);
  const closedWindow =
    stage?.window_group === "weekend"
      ? "周末窗口"
      : stage?.window_group === "holiday"
        ? "节假日窗口"
        : null;
  const groupEnd =
    stage?.group_cutoff_at && reading.stamp(stage.group_cutoff_at);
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
        title={
          flow?.title ?? (stage ? stageNames[stage.stage] + "简报" : "快讯")
        }
        side={
          flow ? (
            <FlowCaption flow={flow} sources={sources} />
          ) : (
            stage && (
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
                          <span className="news-year">
                            {cutoff.slice(0, 5)}
                          </span>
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
            )
          )
        }
      >
        {available && entries.length > 0 && (
          <Seg
            label="快讯范围"
            value={options.scope}
            items={tabs}
            onChange={(scope) => update({ scope })}
          />
        )}
      </Head>
      {flow && (
        <DayFilters
          flow={flow}
          rows={entries}
          value={phase}
          choose={(next) => {
            choose(next);
            update({});
          }}
        />
      )}
      {closedWindow && groupEnd && groupEnd !== cutoff && (
        <p className="meta news-hint">
          {closedWindow}截至 {groupEnd}，之后发布的快讯归入正常时段。
        </p>
      )}
      {notice && (
        <div className="news-notice" role="status">
          <Note warm>
            <strong>{notice.title}</strong>　{notice.description}
            {day?.recent_brief && (
              <a
                className="link"
                href={"#news-events?date=" + day.recent_brief + "&scope=brief"}
              >
                查看最近简报 · {day.recent_brief}
              </a>
            )}
          </Note>
        </div>
      )}
      {stage && stage.status !== "complete" && (!notice || manual) && (
        <div className="news-notice">
          <Note warm>
            {stageLabel(day, stage.status)}　{stage.reason}
          </Note>
        </div>
      )}
      {available && rows.length > 0 && (
        <>
          <div className="news-tools" onKeyDown={searchKey}>
            <FindInput
              label="搜索快讯"
              placeholder="搜标题、来源标签、个股或代码"
              value={options.query}
              change={(query) => update({ query })}
            />
            {options.query.trim() && (
              <button
                type="button"
                className="link"
                onClick={() => searchArchive(options.query.trim())}
              >
                跨日搜
              </button>
            )}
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
              {groups.map(([day, group], i) => (
                <Fragment key={day}>
                  {day && <PublicationHeading date={day} rows={group} />}
                  {group.map((row, index) => (
                    <NewsListItem
                      key={row.key}
                      row={row}
                      sectorLinks={boards.links.get(row.key)}
                      quoteDate={boards.date}
                      chooseSector={boards.choose}
                      terms={filtered.terms}
                      showSource={sources.length > 1}
                      reading={reading}
                      expanded={selected === row.key}
                      tabStop={!selected && i === 0 && index === 0}
                      select={select}
                    />
                  ))}
                </Fragment>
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
            {boards.status}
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
      {flow && !rows.length && (
        <StreamEmpty flow={flow} phase={phase} reset={reset} />
      )}
      {boards.panel}
      {stage?.status === "complete" && !rows.length && (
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
  configure,
  review,
  trading,
}: {
  configure: () => void;
  review: (stage: Stage["stage"]) => void;
  trading?: boolean | null;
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
        <div className="spread wrap">
          <span className="meta">三档简报 · 按实际截止留存</span>
          <button type="button" className="link" onClick={configure}>
            采集设置
          </button>
        </div>
        {day?.stages.map((s) => (
          <Fold
            key={s.stage}
            title={stageNames[s.stage]}
            meta={
              <span data-archive-status={s.status}>
                {stageLabel(day, s.status, trading)}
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
              <button
                type="button"
                className="link"
                onClick={() => review(s.stage)}
              >
                查看{stageNames[s.stage]}简报
              </button>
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

export default function DeskNews(props: Props) {
  return (
    <SharedSource scope="feed">
      <NewsContents {...props} />
    </SharedSource>
  );
}

function NewsContents({ news, calendar, timeline, featured, ...props }: Props) {
  const { date, days } = props;
  const [{ mode, late }, view] = useState(() =>
    newsLocation(typeof location === "undefined" ? "" : location.hash, date),
  );
  const [preloaded] = useState(() => news.data?.date === date);
  const restored = useRef<string | undefined>(undefined);
  useEffect(() => {
    function readHash() {
      const hash = location.hash;
      if (!hash.startsWith("#news-events?")) return;
      const params = new URLSearchParams(hash.split("?")[1]);
      if (params.get("date") === date) {
        view(newsLocation(hash, date));
        pickBatch(null);
      }
    }
    window.addEventListener("hashchange", readHash);
    return () => window.removeEventListener("hashchange", readHash);
  }, [date]);
  const [selection, pickBatch] = useState<SelectedBatch | null>(null);
  const [editing, open] = useState(false);
  const [search, setSearch] = useState<string | null>(null);
  const searching = search !== null;
  const searchButton = useRef<HTMLButtonElement>(null);
  const leaveSearch = () => {
    setSearch(null);
    searchButton.current?.focus();
  };
  const [chosen, setStage] = useState<Stage["stage"] | null>(null);
  const stream = useNewsTimeline(
    date,
    mode,
    late,
    selection,
    news.reload,
    calendar.reload,
  );
  const { info, page, batch } = stream;
  const setBatch = (id: number | null) =>
    pickBatch(
      id !== null && info?.recovery ? { id, recovery: info.recovery.id } : null,
    );
  const day = !news.error && news.data?.date === date ? news.data : null;
  // A local archive is still usable while the rolling API is unavailable.
  const brief =
    mode === "brief" ||
    (!info && !!day && (preloaded || !!stream.status.error));
  const archive = useMemo(
    () => archivedNews(day, timeline, featured),
    [day, timeline, featured],
  );
  const stage = chosen ?? defaultNewsStage(day, archive);
  const slot = day?.stages.find((s) => s.stage === stage);
  const trading =
    day?.trading_day !== undefined ? day.trading_day : info?.trading_day;
  const showCalendarState =
    (slot?.status === "missing" || slot?.status === "pending") &&
    !newsCollectionNotice(day);
  const rows = useMemo(
    () =>
      brief
        ? archive.filter((row) => row.stage === stage)
        : timelineRows(page, props.stamp),
    [archive, stage, brief, page, props.stamp],
  );
  const sources = useMemo(
    () =>
      [...new Set(rows.map((row) => row.item.source))].sort((a, b) =>
        a.localeCompare(b, "zh-CN"),
      ),
    [rows],
  );
  const switchMode = useCallback(
    (next: NewsMode, include = late) => {
      const showLate = next !== "brief" && next !== "recovery" && include;
      view({ mode: next, late: showLate });
      pickBatch(null);
      const hash = newsHash(location.hash, next, showLate);
      if (hash !== location.hash) history.replaceState(history.state, "", hash);
    },
    [late],
  );
  const setLate = (value: boolean) => switchMode(mode, value);
  useEffect(() => {
    if (!info) return;
    if (
      (mode === "recovery" && !info.recovery) ||
      (mode === "overnight" && !info.overnight)
    )
      switchMode("day");
  }, [mode, info]);
  useEffect(() => {
    if (!props.returnKey?.startsWith("news:")) {
      restored.current = undefined;
      return;
    }
    if (restored.current === props.returnKey) return;
    const row = archive.find((r) => r.key === props.returnKey?.slice(5));
    if (row?.stage) {
      restored.current = props.returnKey;
      setStage(row.stage);
      switchMode("brief");
    }
  }, [props.returnKey, archive]);
  const feedKey = brief
    ? JSON.stringify([date, stage, slot?.captured_at, sources, props.returnKey])
    : stream.key;
  const schedule = useMemo(
    () => calendarFor(calendar.error ? null : calendar.data, date, days),
    [calendar.error, calendar.data, date, days],
  );
  const feed = useRef<HTMLElement>(null);
  const agenda = useRef<HTMLElement>(null);
  const reviewStage = useCallback(
    (key: Stage["stage"]) => {
      setStage(key);
      switchMode("brief");
      jump(feed.current);
    },
    [switchMode],
  );
  // The calendar may reference an unbriefed rolling item. A visible
  // correction takes precedence over the older item's event association.
  const visibleNews = useMemo(() => {
    if (brief) return archive;
    const unique = new Map(archive.map((row) => [row.key, row]));
    for (const row of rows) unique.set(row.key, row);
    return [...unique.values()];
  }, [brief, archive, rows]);
  const reading = useMemo(
    () => ({
      ...props,
      archive,
      visibleNews,
      stages: day?.stages,
      reviewStage: info?.trading_day === true ? reviewStage : undefined,
      schedule,
      calendarLoading: calendar.loading,
    }),
    [
      date,
      days,
      props.setDays,
      props.onStock,
      props.onSectorStock,
      props.businessDate,
      props.publishedDates,
      props.labels,
      props.stamp,
      props.SourceLink,
      props.returnKey,
      props.returnWarning,
      archive,
      visibleNews,
      day?.stages,
      info?.trading_day,
      reviewStage,
      schedule,
      calendar.loading,
    ],
  );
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
        <span>
          {hasArchive(data)
            ? archive.filter((row) => row.stage === key).length
            : data
              ? stageLabel(day, data.status, trading)
              : ""}
        </span>
      </>,
    ] as const;
  });
  const titleFor = (scope: Exclude<NewsMode, "brief">) =>
    newsTitle(scope, date, info?.today ?? date, info?.overnight ?? null);
  const views: [NewsMode, React.ReactNode][] = [["day", titleFor("day")]];
  if (info?.overnight) views.push(["overnight", titleFor("overnight")]);
  if (info?.recovery)
    views.push([
      "recovery",
      <>
        本次补收 <span>{info.recovery.count}</span>
      </>,
    ]);
  views.push(["brief", "简报回看"]);
  const config = () => open(true);
  const flow: Flow | null =
    page && info
      ? {
          title: titleFor(page.scope),
          page,
          late: stream.includeLate,
          includeLate: () => setLate(true),
          recentBrief:
            stream.live && page.scope === "day" ? info.recent_brief : null,
          notice: timelineCollectionNotice(day, info, page),
          latestBatch: info.recovery?.batch_id ?? null,
          batchCount: info.recovery?.batch_count ?? 0,
          batch,
          setBatch,
        }
      : null;
  return (
    <div className="ui-view ui-news" data-ui-page="news-events">
      <Title title="消息与事件">
        <button
          type="button"
          ref={searchButton}
          className="btn news-archive-toggle"
          aria-expanded={searching}
          onClick={() => (searching ? leaveSearch() : setSearch(""))}
        >
          {searching ? (
            <>
              <ArrowLeft size={16} />
              返回快讯
            </>
          ) : (
            <>
              <Search size={16} />
              跨日搜索
            </>
          )}
        </button>
        {!searching && (
          <>
            <button
              type="button"
              className="link news-jump"
              onClick={() => jump(agenda.current)}
            >
              查看日程 <ArrowDown size={14} />
            </button>
            <Seg
              label="快讯视图"
              items={views}
              value={brief ? "brief" : mode}
              onChange={switchMode}
            />
          </>
        )}
      </Title>
      {searching && (
        <NewsArchiveSearch
          key={date}
          reading={reading}
          today={info?.today}
          initial={search}
          initialLate={stream.includeLate}
          leave={leaveSearch}
        />
      )}
      {props.returnWarning && <p role="status">{props.returnWarning}</p>}
      {!searching && stream.status.error && (
        <ErrorBox message={stream.status.error} retry={stream.reload} />
      )}
      {!searching && info && (
        <NewsCoverage
          info={info}
          page={page}
          brief={brief}
          late={stream.includeLate}
          setLate={setLate}
          settings={config}
          recovery={(id) => {
            switchMode("recovery");
            if (id !== undefined) setBatch(id);
          }}
        />
      )}
      <div className="news-layout" hidden={searching}>
        <section
          className="card news-feed"
          ref={feed}
          tabIndex={-1}
          data-desk-section="消息时间轴"
        >
          {brief ? (
            <>
              <div className="news-stages">
                <Seg
                  label="消息时段"
                  items={tabs}
                  value={stage}
                  onChange={setStage}
                />
              </div>
              {news.error ? (
                <ErrorBox message={news.error} retry={news.reload} />
              ) : !day && news.loading ? (
                <Loading />
              ) : showCalendarState && trading === false ? (
                <div className="pad">
                  <Note>当日休市，未安排三档简报。可查看当日快讯。</Note>
                </div>
              ) : showCalendarState && trading === null ? (
                <div className="pad">
                  <Note>
                    当日交易日历待核验，尚无可用的本档简报。可按自然日查看已收录的快讯。
                  </Note>
                </div>
              ) : !slot ? (
                <div className="pad">
                  <Note warm>没有匹配所选日期和时段的本地档案。</Note>
                </div>
              ) : (
                <NewsFeed
                  searchArchive={setSearch}
                  key={feedKey}
                  stage={slot}
                  day={day}
                  manual={chosen !== null}
                  reading={reading}
                  rows={rows}
                  sources={sources}
                />
              )}
            </>
          ) : (
            <>
              {stream.error && (
                <ErrorBox message={stream.error} retry={stream.reload} />
              )}
              {stream.pending && (
                <div role="status" className="news-update">
                  <button
                    type="button"
                    className="link"
                    onClick={stream.accept}
                  >
                    <RefreshCw size={14} />
                    {stream.pending.added
                      ? "有 " + stream.pending.added + " 条新快讯"
                      : "快讯内容已更新"}
                    ，点击更新
                  </button>
                </div>
              )}
              {flow ? (
                <NewsFeed
                  searchArchive={setSearch}
                  key={feedKey}
                  flow={flow}
                  reading={reading}
                  rows={rows}
                  sources={sources}
                />
              ) : (
                !stream.error && !stream.status.error && <Loading />
              )}
            </>
          )}
        </section>
        <aside className="stack">
          <section
            className="card news-calendar"
            ref={agenda}
            tabIndex={-1}
            data-desk-section="事件日历"
          >
            <Schedule
              key={date + (props.returnKey || "")}
              reading={reading}
              calendar={calendar}
            />
            <button
              type="button"
              className="link news-jump"
              onClick={() => jump(feed.current)}
            >
              回到快讯 <ArrowUp size={14} />
            </button>
          </section>
          {!searching && !brief && (
            <CurrentTopics key={date} day={date} updated={stream.reload} />
          )}
          <Sources
            key={date}
            day={day}
            reading={reading}
            busy={
              news.loading ||
              calendar.loading ||
              stream.loading ||
              stream.status.loading
            }
            reload={stream.reload}
            trading={trading}
            configure={config}
            review={reviewStage}
          />
        </aside>
      </div>
      {editing && (
        <NewsPlanSheet close={() => open(false)} saved={stream.status.reload} />
      )}
    </div>
  );
}
