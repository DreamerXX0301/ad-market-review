import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { useApi } from "../../lib/api";
import { Seg } from "./Prototype";
import type { NewsReading } from "./DeskNewsDetails";
import { NewsListItem } from "./DeskNewsRows";
import { useNewsSectors } from "./NewsSectorLinks";
import { captureRow, groupByPublication, type Capture } from "./newsTimeline";
import "./NewsArchiveSearch.css";

type Counts = {
  archived: number;
  matches: number;
  occurrences: number;
  linked_only: number;
};
type Day = Counts & {
  date: string;
  coverage: "verified" | "partial" | "missing" | "expired" | "future";
};
export type SearchPage = {
  date: string;
  start: string;
  query: string;
  revision: string;
  as_of: string;
  reason: string | null;
  summary: Counts;
  days: Day[];
  items: (Capture & { occurrences: number; link_match: string | null })[];
  total: number;
  offset: number;
  next_offset: number | null;
  on_day: string | null;
};
const labels = {
  verified: "已核验",
  partial: "部分时段未核验",
  missing: "未留档",
  expired: "超出留存期",
  future: "尚未到达",
};
const ranges = [
  ["3", "3 天"],
  ["5", "5 天"],
  ["7", "7 天"],
  ["14", "14 天"],
  ["30", "30 天"],
] as const;
const short = (date: string) => date.slice(5).replace("-", "/");
const terms: string[] = [];
const pageSize = 50;
const firstPage = { offset: 0, revision: "" };

function startDay(day: string, count: string) {
  const start = new Date(day + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - Number(count) + 1);
  return start.toISOString().slice(0, 10);
}
export function archiveSearchPath(
  date: string,
  days: string,
  query: string,
  includeLinks: boolean,
  late: boolean,
  onDay: string | null,
  page: typeof firstPage,
) {
  if (!query.trim()) return null;
  const params = new URLSearchParams({
    date,
    days,
    query: query.trim(),
    include_links: String(includeLinks),
    include_late: String(late),
    limit: String(pageSize),
  });
  if (onDay) params.set("on_day", onDay);
  if (page.offset) {
    params.set("offset", String(page.offset));
    params.set("revision", page.revision);
  }
  return "/market/news-events/search?" + params;
}

export function SearchDistribution({
  data,
  filter,
}: {
  data: SearchPage;
  filter: (date: string | null) => void;
}) {
  const { summary, days, on_day } = data;
  const max = Math.max(1, ...days.map((day) => day.matches));
  const uncertain = days.filter((day) => day.coverage !== "verified");
  const unavailable = days.every(
    (day) => day.coverage !== "verified" && !day.archived,
  );
  const focus = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    focus.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [on_day]);
  return (
    <>
      <div className="archive-stats" role="status">
        {unavailable ? (
          <strong>没有可统计的留档</strong>
        ) : (
          <>
            <span>
              相关快讯 <strong>{summary.matches.toLocaleString()}</strong> 条
            </span>
            <span>
              标题与摘要出现{" "}
              <strong>{summary.occurrences.toLocaleString()}</strong> 次
            </span>
            {summary.linked_only > 0 && (
              <span>其中 {summary.linked_only} 条仅关联标签命中</span>
            )}
          </>
        )}
        <span className="archive-scope">
          已检索 {summary.archived.toLocaleString()} 条留档
        </span>
      </div>
      <div className="archive-days" role="group" aria-label="按发布日期筛选">
        <button
          type="button"
          className="archive-all"
          aria-pressed={!on_day}
          onClick={() => filter(null)}
        >
          全部日期
        </button>
        {days.map((day) => {
          const known =
            day.coverage === "verified" || day.coverage === "partial";
          const current = on_day === day.date;
          const label =
            day.date +
            " · " +
            labels[day.coverage] +
            (known
              ? " · " +
                day.matches +
                " 条，标题与摘要 " +
                day.occurrences +
                " 次"
              : "");
          return (
            <button
              key={day.date}
              type="button"
              disabled={!known}
              title={label}
              aria-label={label}
              aria-pressed={current}
              ref={current ? focus : undefined}
              onClick={() => filter(current ? null : day.date)}
            >
              <span>
                <time dateTime={day.date}>{short(day.date)}</time>
                {day.coverage === "partial" && <i aria-hidden="true" />}
              </span>
              {known ? (
                <>
                  <b>{day.matches} 条</b>
                  <small>{day.occurrences} 次</small>
                </>
              ) : (
                <small>{labels[day.coverage]}</small>
              )}
              {known && (
                <span className="archive-track" aria-hidden="true">
                  <span style={{ width: (day.matches / max) * 100 + "%" }} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {uncertain.length > 0 && (
        <p className="archive-warning">
          {uncertain.length === 1
            ? short(uncertain[0].date) + " " + labels[uncertain[0].coverage]
            : uncertain.length + " 天留档不全"}
          ，仅统计已核验的快讯。
        </p>
      )}
      {data.reason && <p className="archive-warning">{data.reason}</p>}
    </>
  );
}

function Results({
  data,
  reading,
}: {
  data: SearchPage;
  reading: NewsReading;
}) {
  const [open, select] = useState<string | null>(null);
  const rows = useMemo(
    () =>
      data.items.map((capture) => ({
        ...captureRow(capture, reading.stamp),
        searchHit: {
          term: data.query,
          count: capture.occurrences,
          link: capture.link_match,
        },
      })),
    [data, reading.stamp],
  );
  const groups = useMemo(() => groupByPublication(rows, false), [rows]);
  const context = { ...reading, reviewStage: undefined };
  const boards = useNewsSectors(context, rows, false);
  const selected = rows.some((row) => row.key === open) ? open : null;
  if (!rows.length)
    return (
      <div className="archive-empty">
        {data.on_day ? short(data.on_day) + " 的" : ""}已留档快讯中没有匹配项
      </div>
    );
  return (
    <>
      <div className="news-stream" role="region" aria-label="跨日搜索结果">
        {groups.map(([date, group], i) => (
          <section key={date}>
            <h3>
              {date}
              <span>{i === 0 && boards.status}</span>
            </h3>
            {group.map((row, index) => (
              <NewsListItem
                key={row.key}
                row={row}
                terms={terms}
                showSource={false}
                reading={context}
                sectorLinks={boards.links.get(row.key)}
                quoteDate={boards.date}
                chooseSector={boards.choose}
                tabStop={!selected && !i && !index}
                expanded={selected === row.key}
                select={select}
              />
            ))}
          </section>
        ))}
      </div>
      {boards.panel}
    </>
  );
}

export function NewsArchiveSearch({
  reading,
  today,
  initial,
  initialLate,
  leave,
}: {
  reading: NewsReading;
  today?: string;
  initial: string;
  initialLate: boolean;
  leave: () => void;
}) {
  const { date } = reading;
  const [draft, change] = useState(initial.slice(0, 80));
  const [term, commit] = useState(draft.trim());
  const [days, setDays] = useState<string>("5");
  const [includeLinks, links] = useState(true);
  const [includeLate, late] = useState(initialLate);
  const [onDay, pick] = useState<string | null>(null);
  const [page, turn] = useState(firstPage);
  const [composing, compose] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const historical = !!today && date < today;
  const waiting = term !== draft.trim();
  function reset(day: string | null = null) {
    pick(day);
    turn(firstPage);
  }
  useEffect(() => {
    if (!waiting || composing) return;
    const timer = window.setTimeout(() => {
      reset();
      commit(draft.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [draft, waiting, composing]);
  const path = archiveSearchPath(
    date,
    days,
    waiting ? "" : term,
    includeLinks,
    historical && includeLate,
    onDay,
    page,
  );
  const result = useApi<SearchPage>(path);
  const data = path && !result.error ? result.data : null;
  return (
    <section className="card news-archive" aria-label="跨日搜索">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!composing) {
            reset();
            commit(draft.trim());
            if (!waiting && !page.offset && !onDay) result.reload();
          }
        }}
      >
        <label className="searchline">
          <Search size={17} aria-hidden="true" />
          <input
            autoFocus
            ref={input}
            type="search"
            maxLength={80}
            autoComplete="off"
            aria-label="跨日搜索关键词"
            placeholder="搜索快讯关键词，如 6G、芯片"
            value={draft}
            onChange={(e) => change(e.target.value)}
            onCompositionStart={() => compose(true)}
            onCompositionEnd={() => compose(false)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === "Escape" && !draft) {
                e.preventDefault();
                leave();
              }
            }}
          />
          {draft && (
            <button
              type="button"
              aria-label="清空关键词"
              onClick={() => {
                change("");
                input.current?.focus();
              }}
            >
              <X size={15} />
            </button>
          )}
        </label>
        <Seg
          label="检索天数"
          items={ranges}
          value={days}
          onChange={(value) => {
            reset();
            setDays(value);
          }}
        />
        <div className="archive-options">
          <label>
            <input
              type="checkbox"
              checked={includeLinks}
              onChange={(e) => {
                reset();
                links(e.target.checked);
              }}
            />
            含板块及个股标签
          </label>
          {historical && (
            <label>
              <input
                type="checkbox"
                checked={includeLate}
                onChange={(e) => {
                  reset();
                  late(e.target.checked);
                }}
              />
              含事后收录
            </label>
          )}
        </div>
      </form>
      <div className="archive-limits">
        <span>
          {startDay(date, days)} 至 {date}
        </span>
        <span>
          按发布日期统计，含所选日和周末。忽略空格与大小写，关联标签不计入次数。
        </span>
      </div>
      {result.error && path ? (
        <ErrorBox
          message={result.error}
          retry={() => (page.offset ? turn(firstPage) : result.reload())}
        />
      ) : !draft.trim() ? (
        <div className="archive-empty">
          <Search size={24} />
          输入关键词，查看每天的快讯条数和出现次数
        </div>
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <SearchDistribution data={data} filter={reset} />
          <Results
            key={data.revision + data.offset}
            data={data}
            reading={reading}
          />
          {data.total > pageSize && (
            <nav aria-label="搜索结果翻页">
              <span>
                {data.offset + 1}–{data.offset + data.items.length} /{" "}
                {data.total} 条
              </span>
              <button
                type="button"
                className="btn small"
                disabled={!data.offset}
                onClick={() =>
                  turn({
                    offset: data.offset - pageSize,
                    revision: data.revision,
                  })
                }
              >
                <ChevronLeft size={15} />
                上一页
              </button>
              <button
                type="button"
                className="btn small"
                disabled={data.next_offset === null}
                onClick={() =>
                  data.next_offset !== null &&
                  turn({ offset: data.next_offset, revision: data.revision })
                }
              >
                下一页
                <ChevronRight size={15} />
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
