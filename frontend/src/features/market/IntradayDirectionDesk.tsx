import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import type { Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { integer, num, percent, tone } from "../../lib/format";
import { SortBy } from "../desk/DeskList";
import { FindInput, Seg } from "../desk/Prototype";
import {
  directionBrokenCount,
  directionHistoryValues,
  type useDirectionHistory,
} from "./IntradayDirectionHistory";
import type { MarketSort } from "./marketPresentation";

const current = [
  ["change_pct", "指数涨幅"],
  ["limit_up_count", "涨停"],
  ["up_ratio", "上涨占比"],
];
const comparison = [
  ["previous", "昨收涨停"],
  ["seven", "近7日家次"],
  ["broken_count", "本档炸板"],
];

export function frozenDate(value: unknown, date: string) {
  return typeof value === "string" && isCalendarDate(value) && value <= date
    ? value
    : "日期待核验";
}

// 摘要的可比成员、分页冻结名单的报价匹配和筛选命中各有分母。
export function DirectionCoverage({
  date,
  summaryDate,
  page,
  filtered,
}: {
  date: string;
  summaryDate?: string;
  page: Row | null;
  filtered: boolean;
}) {
  const asOf = page?.membership_as_of;
  const coverage = page?.quote_coverage;
  const total = coverage?.total ?? page?.total;
  const ready = page && page.state !== "unknown";
  return (
    <div className="direction-coverage">
      {summaryDate && summaryDate !== asOf && (
        <span>摘要名单 {frozenDate(summaryDate, date)}</span>
      )}
      {(asOf || !summaryDate || ready) && (
        <span>留存名单 {frozenDate(asOf, date)}</span>
      )}
      {ready && (
        <>
          <span>
            当档报价匹配{" "}
            <b>
              {coverage?.valid == null
                ? "待核验"
                : integer(coverage.valid) + " / " + integer(total)}
            </b>
          </span>
          {filtered && page.matched != null && (
            <span>当前筛选 {integer(page.matched)} 只</span>
          )}
          {page.members_complete === false && total > 0 && (
            <span>仅部分名单</span>
          )}
          {page.unavailable_reason && <span>{page.unavailable_reason}</span>}
        </>
      )}
    </div>
  );
}

export function directionKind(row: Row) {
  return row.kind === "industry"
    ? "行业"
    : row.kind === "concept"
      ? "概念"
      : "类型待核";
}

// 只在排好序的方向里找。没有命中时也不改变右侧当前方向和分页。
export function DirectionRail({
  filterKey,
  boards,
  board,
  read,
  sort,
  changeSort,
  pick,
  signalFor,
  source,
  types,
  children,
}: {
  filterKey: string;
  boards: Row[];
  board?: Row;
  read: ReturnType<typeof useDirectionHistory>;
  sort: MarketSort;
  changeSort: (key: string) => void;
  pick: (id: string, trigger: HTMLButtonElement) => void;
  signalFor: (row: Row) => ReactNode;
  source: ReactNode;
  types: ReactNode;
  children: ReactNode;
}) {
  const [query, search] = useState("");
  const [view, setView] = useState<"current" | "comparison">("current");
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const priorScroll = useRef(0);
  const searching = !!query.trim();
  const match = makeFuzzyMatcher(query);
  const visible = searching
    ? boards.filter((row) => match(row.name, row.instrument_id))
    : boards;
  const compare = view === "comparison";
  const columns = compare ? comparison : current;
  const hiddenSort = (compare ? current : comparison).find(
    ([key]) => key === sort.key,
  );
  function find(next: string) {
    if (!searching) priorScroll.current = list.current?.scrollTop ?? 0;
    search(next);
  }
  function clear() {
    search("");
    field.current?.querySelector("input")?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (list.current)
      list.current.scrollTop = searching ? 0 : priorScroll.current;
  }, [query, searching]);
  useLayoutEffect(() => {
    priorScroll.current = 0;
    if (list.current) list.current.scrollTop = 0;
  }, [filterKey, sort]);
  const order = (key: string) =>
    sort.key === key
      ? sort.order === "desc"
        ? "descending"
        : "ascending"
      : undefined;
  return (
    <section className="intraday-direction-list" aria-label="方向排行">
      <div className="direction-rail-tools">
        <div className="direction-line">
          <h3>
            <span>方向</span>排行{" "}
            <small role="status">
              {searching && integer(visible.length) + " / "}
              {integer(boards.length)}
            </small>
          </h3>
          {source}
          <Seg
            micro
            label="方向指标"
            items={[
              ["current", "本档"],
              ["comparison", "涨停对照"],
            ]}
            value={view}
            onChange={setView}
          />
        </div>
        <div className="direction-line">
          <div
            className="direction-find"
            ref={field}
            onKeyDown={(e) => {
              if (
                e.key === "Escape" &&
                query &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) clear();
              }
            }}
          >
            <FindInput
              label="查找方向"
              placeholder="方向名称或代码"
              value={query}
              change={find}
            />
            {query && (
              <button type="button" aria-label="清除方向搜索" onClick={clear}>
                <X size={15} />
              </button>
            )}
          </div>
          {types}
        </div>
        {children}
        {hiddenSort && (
          <p className="direction-muted">
            按{hiddenSort[1]}
            {sort.order === "desc" ? "降序" : "升序"}
          </p>
        )}
      </div>
      <div
        className="intraday-table-scroll direction-rail-scroll"
        tabIndex={0}
        role="region"
        aria-label="本档方向榜"
        ref={list}
      >
        <table aria-label={compare ? "涨停与炸板对照" : "本档方向表现"}>
          <thead>
            <tr>
              <th scope="col" aria-sort={order("name") || order("rank")}>
                <SortBy
                  field="rank"
                  label="排名"
                  sort={sort}
                  change={changeSort}
                />
                <SortBy
                  field="name"
                  label="方向"
                  sort={sort}
                  change={changeSort}
                />
              </th>
              {columns.map(([key, label]) => (
                <th key={key} scope="col" aria-sort={order(key)}>
                  <SortBy
                    field={key}
                    label={label}
                    sort={sort}
                    change={changeSort}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const counts =
                compare &&
                directionHistoryValues(read.history, row, read.pending);
              const broken = compare && directionBrokenCount(row);
              const limit =
                row.limit_up_count == null
                  ? "待核验"
                  : (["partial", "lower_bound"].includes(
                      row.limit_up_count_state,
                    )
                      ? "≥"
                      : "") +
                    integer(row.limit_up_count) +
                    " 只";
              const selected = row.instrument_id === board?.instrument_id;
              return (
                <tr
                  key={row.instrument_id}
                  data-selected={selected}
                  onClick={(e) =>
                    pick(
                      row.instrument_id,
                      e.currentTarget.querySelector("button")!,
                    )
                  }
                >
                  <th scope="row">
                    <button
                      type="button"
                      className="stock-link"
                      aria-pressed={selected}
                    >
                      <span className="direction-rank">{row.rank}</span>
                      <span>
                        {row.name}
                        <small>
                          {directionKind(row)} {row.instrument_id}
                        </small>
                      </span>
                    </button>
                  </th>
                  {counts && broken ? (
                    <>
                      <td title={counts.previousReason || undefined}>
                        {counts.previous}
                        <small>本档 {limit}</small>
                      </td>
                      <td title={counts.sevenReason || undefined}>
                        {counts.seven}
                      </td>
                      <td title={broken.reason || undefined}>{broken.text}</td>
                    </>
                  ) : (
                    <>
                      <td>
                        <span className={tone(row.change_pct)}>
                          {percent(row.change_pct)}
                        </span>
                        {signalFor(row)}
                      </td>
                      <td>
                        {limit}
                        {row.limit_up_ratio != null && (
                          <small
                            className="direction-share"
                            title="涨停占成员比例"
                          >
                            <span>占</span>
                            {num(row.limit_up_ratio)}%
                          </small>
                        )}
                      </td>
                      <td>
                        {row.up_ratio == null
                          ? "待核验"
                          : num(row.up_ratio) + "%"}
                        {row.advancers != null && (
                          <small>
                            上涨<span>{integer(row.advancers)}只</span>
                          </small>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!visible.length && (
          <div className="direction-empty" role="status">
            {searching ? (
              <>
                未找到匹配方向
                <button type="button" className="link" onClick={clear}>
                  清除搜索
                </button>
              </>
            ) : (
              "当前口径没有可核验板块，可切换筛选。"
            )}
          </div>
        )}
      </div>
    </section>
  );
}
