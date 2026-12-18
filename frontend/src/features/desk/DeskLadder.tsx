/** 08-markets and 22-market-tools. Keep directions and their dated members together. */
import { useMemo, useRef, useState } from "react";
import {
  LadderAttribution,
  LadderDirections,
  LadderFocus,
} from "./DeskLadderDirections";
import {
  confirmedStocks,
  ladderDirections,
  ladderFields,
  ladderHeads,
  orderLadder,
  placementDirections,
} from "./DeskLadderModel";
import type { TableOrder } from "./tableOrder";
import { ArrowDownUp, ArrowUpRight, Pencil, RefreshCw } from "lucide-react";
import {
  marketPageLink,
  type LadderView,
} from "../../components/marketViewDate";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import { ErrorBox, Loading, Modal, Warnings } from "../../components/UI";
import { list, useApi, type Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import {
  filterLadderRows,
  groupLadderRows,
  type LadderTopic,
} from "../market/ladderPresentation";
import type { BoardTag } from "../market/boardPresentation";
import type { MarketSort } from "../market/marketPresentation";
import TopicMembersDialog from "../market/TopicMembersDialog";
import MarketDataCoverage from "../market/MarketDataCoverage";
import { useWatchlistMembership } from "../watchlist/watchlistStore";
import WatchlistButton from "../watchlist/WatchlistButton";
import {
  BoardEvidence,
  LadderNodes,
  LadderEvents,
  heightText,
  ladderTags,
  type LadderActions,
} from "./DeskLadderEvidence";
import DeskLadderMainlines from "./DeskLadderMainlines";
import LadderSamples from "./LadderSamples";
import DeskDayClass from "./DeskDayClass";
import {
  Change,
  DataRows,
  DialogFoot,
  FindInput,
  Fold,
  Head,
  Metrics,
  Note,
  Paths,
  Title,
} from "./Prototype";
import type { OpenStock } from "./DeskRanks";
import { StockName } from "./DeskList";
import { boundSummary, finite } from "./deskData";
import "./DeskMarkets.css";
import "./DeskLadder.css";

const tabs = [
  ["theme", "概念关联"],
  ["mainlines", "当日主线"],
  ["nodes", "节点回放"],
  ["events", "补充事件"],
] as const;
const sorts = [
  ["first_limit_time", "首次封板"],
  ["last_limit_time", "最后封板"],
  ["break_count", "开板次数"],
  ["board_count", "连板数"],
  ["previous_board_count", "昨日连板"],
  ["change_pct", "当日涨幅"],
  ["turnover_rate", "换手率"],
  ["amount", "成交额"],
  ["seal_money", "封单金额"],
  ["name", "股票名称"],
  ["code", "股票代码"],
] as const;
type Tab = (typeof tabs)[number][0];
type Props = {
  date: string;
  latestDate?: string;
  data: Row | null;
  loading: boolean;
  error: string;
  onReload: () => void;
  onStock: OpenStock;
  view: LadderView;
  setView: (v: LadderView) => void;
};
type Draft = { id: string; name: string; note: string };

export default function DeskLadder({
  date,
  latestDate,
  data,
  loading,
  error,
  onReload,
  onStock,
  view,
  setView,
}: Props) {
  const summary = useApi<Row>(
    date ? "/market/desk/summary?date=" + encodeURIComponent(date) : null,
  );
  const [level, setLevel] = useState("all"),
    [query, find] = useState(""),
    [byTopic, filterTopic] = useState<string | null>(null);
  const [byTag, filterTag] = useState<BoardTag | null>(null);
  const [events, showEvents] = useState(false),
    [stock, inspect] = useState<Row | null>(null);
  const [stockNavigation, setStockNavigation] = useState<StockNavigation>();
  const [members, browse] = useState<{
    key: string;
    date: string;
    snapshot: string;
  } | null>(null);
  const [directionKind, setDirectionKind] = useState("concept");
  const [header, sortHeader] = useState<TableOrder>();
  const listing = useRef<HTMLElement>(null);
  const [adjust, assign] = useState<string | null>(null),
    [notes, remember] = useState<Record<string, Draft>>({});
  const [sorting, configure] = useState(false),
    [sort, order] = useState<MarketSort>({
      key: "first_limit_time",
      order: "asc",
    });
  const current =
    data?.date === date && data.snapshot_id && data.pagination_mode === "all"
      ? data
      : null;
  const overview = boundSummary(summary.data, date);
  const broken =
    overview && overview.snapshot_id === current?.snapshot_id && !summary.error
      ? overview.broken_count
      : null;
  const isMainline = view === "mainlines";
  const panel = events
    ? "events"
    : view === "height" || view === "theme" || isMainline
      ? null
      : view;
  const confirmed = useMemo(
    () =>
      current
        ? confirmedStocks(
            list(current),
            date,
            current.snapshot_id,
            current.classification_coverage,
          )
        : [],
    [current, date],
  );
  const placements = useMemo(
    () => (current ? placementDirections(confirmed, current, date) : []),
    [confirmed, current, date],
  );
  const main = useMemo(() => {
    const assigned = new Map(
      placements.flatMap((d) =>
        d.items.map((r) => [r.instrument_id, r] as const),
      ),
    );
    return confirmed.map((r) => assigned.get(r.instrument_id) ?? r);
  }, [placements, confirmed]);
  const directions = useMemo(
    () => [
      ...ladderDirections(
        main,
        list(current?.theme_counts),
        date,
        current?.snapshot_id,
      ),
      ...placements,
    ],
    [main, current, date, placements],
  );
  const index = useMemo(
    () => new Map(directions.map((d) => [d.topic.key, d])),
    [directions],
  );
  const active = byTopic ? index.get(byTopic) : undefined;
  const opened =
    members?.date === date && members.snapshot === current?.snapshot_id
      ? index.get(members.key)
      : undefined;
  const watch = useWatchlistMembership(!!main.length);
  const fields = ladderFields(
    watch.loaded && !watch.error ? watch.ids : undefined,
  );
  function open(tab: Tab | null) {
    showEvents(tab === "events");
    if (tab !== "events" && view !== (tab || "height"))
      setView(tab || "height");
  }
  function reset() {
    setLevel("all");
    find("");
    filterTopic(null);
    filterTag(null);
  }
  const reload = () => {
    summary.reload();
    onReload();
  };
  if (!current || error)
    return (
      <div className="ui-view">
        <Title title="涨停梯队" />
        {loading && !error ? (
          <Loading />
        ) : (
          <ErrorBox
            message={error || "当天完整梯队与所选观察日不一致，请重新读取。"}
            retry={reload}
          />
        )}
      </div>
    );
  const overall = groupLadderRows(main),
    known = overall.filter((g) => g.height !== null);
  const groups = active?.groups ?? overall;
  const top = known[0],
    uncertain = overall.some((g) => g.height == null);
  const unbound = main.length !== current.total;
  const complete = current.main_coverage?.complete === true && !unbound;
  const eligible = current.topic_adjustments_enabled === true;
  const count = (n: number, partial = false) =>
    (partial ? "≥ " : "") + integer(n) + " 只";
  const total = known
    .filter((g) => g.height !== 1)
    .reduce((sum, g) => sum + g.items.length, 0);
  const max = Math.max(1, ...groups.map((g) => g.items.length));
  const pool = active?.items ?? main;
  const scoped = byTag
    ? pool.filter((r) =>
        ladderTags(r, date, current.snapshot_id).some(
          (t) => t.key === byTag.key && t.label === byTag.label,
        ),
      )
    : pool;
  const filtered = filterLadderRows(scoped, query, null, current.search_names);
  const ordered = orderLadder(filtered, level, sort, header, fields);
  const tableKey = JSON.stringify([
    date,
    current.snapshot_id,
    query,
    level,
    byTopic,
    byTag?.key,
    byTag?.label,
    sort.key,
    sort.order,
  ]);
  const scope = tableKey + "|" + JSON.stringify(header);
  const close = () => open(null);
  const label =
    level === "all"
      ? "涨停名单"
      : level === "null"
        ? "高度待核"
        : heightText(Number(level));
  const choose = (height: string) =>
    setLevel(level === height ? "all" : height);
  const toggle = () => open(view === "theme" ? null : "theme");
  const pick = (t: LadderTopic) => {
    if (panel || isMainline) close();
    inspect(null);
    reset();
    if (t.kind) setDirectionKind(t.kind);
    filterTopic(t.key === byTopic && !stock ? null : t.key);
    // Keep one-click results in reach when choosing a chip at the bottom of a page.
    requestAnimationFrame(() => {
      const list = listing.current;
      const top = list?.getBoundingClientRect().top;
      if (list && top != null && (top < 60 || top > window.innerHeight * 0.45))
        list.scrollIntoView({ block: "start" });
    });
  };
  const pickTag = (t: BoardTag) => {
    close();
    inspect(null);
    reset();
    filterTag(t);
  };
  const a: LadderActions = {
    date,
    latestDate,
    data: current,
    main,
    onStock,
    inspect: (row, navigation) => {
      inspect(row);
      setStockNavigation(navigation);
    },
    directions: index,
    members: (topic) =>
      browse({ key: topic.key, date, snapshot: current.snapshot_id }),
    adjust: assign,
    select: pick,
    selectTag: pickTag,
  };
  const overrides = list(current.system_mainlines?.groups)
    .concat(list(current.system_mainlines?.other_groups))
    .flatMap((g) => list(g.members))
    .filter((m) => m.manual_override);
  const topIds = new Map<string, string>(
    overrides.map((r) => [r.instrument_id, r.manual_override.name]),
  );
  const actions: Parameters<typeof Paths<Tab | "dayClass">>[0]["items"] = [
    ["theme", view === "theme" ? "精简关联" : "概念关联"],
    ["mainlines", isMainline ? "返回梯队" : "当日主线"],
    ...tabs.slice(2),
    ...(eligible
      ? [["dayClass", "当日归类", <Pencil size={14} />] as const]
      : []),
  ];
  return (
    <>
      <div className="ui-view ui-ladder" data-ui-page="ladder">
        <Title
          title="涨停梯队"
          sub={
            isMainline
              ? "选择当日主线，看板高、封板时间与涨停记录原文。"
              : "点方向名称看个股，点同一行其余区域筛选涨停。行业和概念按指定日成员归档展示。"
          }
        >
          <a className="link ink" href={marketPageLink("gainers", date)}>
            查 30 日涨幅
            <ArrowUpRight size={14} />
          </a>
        </Title>
        <div className="stack">
          <section className="card" data-desk-section="当日梯队">
            <Metrics
              rows={[
                [
                  "收盘涨停",
                  main.length || complete
                    ? count(main.length, !complete)
                    : "待核",
                ],
                [
                  "已确认连板",
                  total || (complete && !uncertain)
                    ? count(total, !complete || uncertain)
                    : "待核",
                ],
                [
                  isMainline ? "当日高标" : "最高板",
                  top
                    ? (uncertain || !complete ? "≥ " : "") + top.height + " 板"
                    : "—",
                  top?.items.map((r) => r.name).join("、"),
                ],
                [
                  "炸板",
                  finite(broken) ? count(broken) : "待核",
                  summary.error
                    ? "收盘统计读取失败"
                    : overview && overview.snapshot_id !== current.snapshot_id
                      ? "版本待核"
                      : undefined,
                ],
              ]}
            />
          </section>
          <Paths
            label="切换视图"
            items={actions}
            open={(k) =>
              k === "dayClass"
                ? assign("")
                : k === "theme"
                  ? toggle()
                  : open(k === "mainlines" && isMainline ? null : k)
            }
          />
          {eligible && !!topIds.size && (
            <div className="wrap">
              <b>手工归类与沿用</b>
              {Array.from(topIds, ([id, name]) => (
                <button
                  key={id}
                  type="button"
                  className="pill"
                  onClick={() => assign(id)}
                >
                  {main.find((r) => r.instrument_id === id)?.name || id} ·{" "}
                  {name}
                </button>
              ))}
            </div>
          )}
          {(!complete || uncertain) && (
            <Note warm>
              {current.main_coverage?.reason ||
                "来源池或高度未完整核验，仅列已确认样本。"}
              {unbound && "有日期、身份或收盘依据不一致的记录，已单独隔离。"}
            </Note>
          )}
          {isMainline ? (
            <DeskLadderMainlines key={current.snapshot_id} actions={a} />
          ) : (
            <div className="ladder-grid">
              <aside className="ladder-rail">
                <LadderDirections
                  kind={directionKind}
                  changeKind={(kind) => {
                    setDirectionKind(kind);
                    if (byTopic) reset();
                  }}
                  actions={a}
                  directions={directions}
                  active={active}
                  expanded={view === "theme"}
                  toggle={toggle}
                />
                <section className="card" data-desk-section="连板分布">
                  <Head title="连板分布">
                    <button type="button" className="link" onClick={reset}>
                      显示全部
                    </button>
                  </Head>
                  <div className="ladder-options">
                    {groups.map((g) => (
                      <button
                        type="button"
                        key={String(g.height)}
                        className={
                          "ladder-item " +
                          (level === String(g.height) ? "pick" : "")
                        }
                        aria-pressed={level === String(g.height)}
                        onClick={() => choose(String(g.height))}
                      >
                        <b>{heightText(g.height)}</b>
                        <span className="ladder-scale">
                          <i
                            style={{
                              width: (g.items.length / max) * 100 + "%",
                            }}
                          />
                        </span>
                        <span className="num">
                          {integer(g.items.length)} 只
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="footnote">
                    {active?.topic.name || "当日已确认涨停"} · 点板高筛选
                  </div>
                </section>
              </aside>
              <section
                className="card ladder-list"
                data-desk-section="涨停名单"
                ref={listing}
              >
                <Head
                  title={label}
                  side={
                    <>
                      <span className="tag">匹配 {ordered.length} 只</span>
                      {header && (
                        <button
                          type="button"
                          className="link"
                          onClick={() => sortHeader(undefined)}
                        >
                          恢复板高分组
                        </button>
                      )}
                    </>
                  }
                >
                  <FindInput
                    label="筛选涨停名单"
                    placeholder="名称、代码或题材"
                    value={query}
                    change={find}
                  />
                </Head>
                {active && (
                  <LadderFocus
                    actions={a}
                    direction={active}
                    clear={reset}
                    level={level}
                    choose={choose}
                  />
                )}
                {byTag && (
                  <div className="padx wrap">
                    <button
                      className="pill on"
                      type="button"
                      onClick={() => filterTag(null)}
                      aria-label="清除板型筛选"
                    >
                      {byTag.label}　×
                    </button>
                  </div>
                )}
                <DataRows
                  key={tableKey}
                  caption="涨停成员"
                  classes="table-pinned ladder-stock-table"
                  rows={ordered}
                  size={9}
                  heads={ladderHeads}
                  rowKey={(r) => r.instrument_id}
                  reset={reset}
                  sortBy={fields}
                  sortControl={{
                    column: header?.column ?? -1,
                    direction: header?.direction ?? "asc",
                    onChange: (column, direction) => {
                      configure(false);
                      sortHeader({ column, direction });
                    },
                  }}
                  cells={(r) => [
                    <StockName
                      row={r}
                      date={date}
                      rows={ordered}
                      label={active?.topic.name || label}
                      scope={scope}
                      onStock={onStock}
                      showHeight={false}
                    />,
                    <button
                      type="button"
                      className="ladder-evidence"
                      onClick={() => a.inspect(r)}
                      aria-label={
                        r.name +
                        " · " +
                        heightText(r.board_count) +
                        " · 核对 " +
                        ladderTags(r, date, current.snapshot_id).length +
                        " 个标签"
                      }
                    >
                      <span className={"tag " + (r.board_count > 1 ? "u" : "")}>
                        {heightText(r.board_count)}
                      </span>
                      <small>板型证据</small>
                    </button>,
                    num(r.close),
                    <Change value={r.change_pct} />,
                    r.first_limit_time || "—",
                    r.last_limit_time || "—",
                    compactQuantity(r.amount),
                    <LadderAttribution
                      row={r}
                      topics={index}
                      select={pick}
                      active={active?.topic}
                    />,
                    <WatchlistButton compact instrumentId={r.instrument_id} />,
                  ]}
                />
                <div className="footnote spread">
                  <span>
                    涨停与炸板单独核对。来源原文与行业、概念归属分列，关联不代表上涨原因。
                  </span>
                  <div className="wrap">
                    <button
                      type="button"
                      className="link"
                      aria-expanded={sorting}
                      onClick={() => {
                        sortHeader(undefined);
                        configure(!sorting);
                      }}
                    >
                      <ArrowDownUp size={14} />
                      组内排序
                    </button>
                    <button
                      type="button"
                      className="link"
                      disabled={loading}
                      onClick={reload}
                    >
                      <RefreshCw size={14} />
                      重新读取
                    </button>
                  </div>
                </div>
                {sorting && (
                  <div className="padx pb wrap">
                    <select
                      value={sort.key}
                      aria-label="组内排序依据"
                      onChange={(e) => order({ ...sort, key: e.target.value })}
                    >
                      {sorts.map(([k, t]) => (
                        <option key={k} value={k}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        order({
                          ...sort,
                          order: sort.order === "desc" ? "asc" : "desc",
                        })
                      }
                    >
                      {sort.order === "desc" ? "降序" : "升序"}
                    </button>
                    <span className="meta">板高分组不变，未核值排在末尾。</span>
                  </div>
                )}
              </section>
            </div>
          )}
          <Fold
            title="来源与覆盖"
            meta={current.main_coverage?.complete ? "已核验" : "部分覆盖"}
          >
            <div className="stack pad">
              <Note>
                {current.main_coverage?.scope || "当日已核范围"}
                。当日板高仅用于分组。
              </Note>
              <MarketDataCoverage
                coverage={current.data_coverage}
                loading={loading}
              />
              <p className="sub">{current.theme_coverage?.notice}</p>
              <Warnings items={current.warnings} />
            </div>
          </Fold>
        </div>
      </div>
      {panel && (
        <Modal
          title={"涨停梯队 · " + date}
          wide
          escapeUnderStock
          onClose={close}
        >
          <div className="modal-body ui-view ui-ladder-evidence" key={panel}>
            <div className="dialognav" role="group" aria-label="切换详情">
              {tabs.map(([k, name]) => (
                <button
                  type="button"
                  className={"pill " + (k === panel ? "on" : "")}
                  aria-pressed={k === panel}
                  onClick={() => open(k)}
                  key={k}
                >
                  {name}
                </button>
              ))}
            </div>
            <div className="stack">
              {panel === "nodes" ? (
                <LadderNodes actions={a} />
              ) : (
                <LadderEvents actions={a} />
              )}
            </div>
            <DialogFoot close={close} label="返回梯队">
              {eligible && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => assign("")}
                >
                  当日归类
                </button>
              )}
            </DialogFoot>
          </div>
        </Modal>
      )}
      {stock && (
        <Modal
          title={stock.name + " · 板型证据"}
          onClose={() => inspect(null)}
          escapeUnderStock
        >
          <div className="modal-body ui-view ui-board-evidence">
            <BoardEvidence
              row={
                main.find((r) => r.instrument_id === stock.instrument_id) ??
                stock
              }
              actions={a}
            />
            <DialogFoot
              label="个股详情"
              close={() =>
                onStock(
                  stock.instrument_id,
                  stockNavigation ??
                    createStockNavigation(
                      ordered.includes(stock) ? ordered : [stock],
                      {
                        source: "market",
                        entry: "profile",
                        scopeKey: scope,
                        label,
                        asOf: date,
                      },
                    ),
                )
              }
            >
              <button
                type="button"
                className="btn"
                onClick={() => inspect(null)}
              >
                返回
              </button>
            </DialogFoot>
          </div>
        </Modal>
      )}
      {opened &&
        (opened.topic.kind === "placement" ? (
          <LadderSamples
            name={opened.topic.name}
            scope={opened.topic.key}
            rows={opened.items}
            date={date}
            complete={complete}
            onStock={onStock}
            close={() => browse(null)}
          />
        ) : (
          <TopicMembersDialog
            date={date}
            topic={{ ...opened.topic, ladder_snapshot_id: current.snapshot_id }}
            onStock={onStock}
            onClose={() => browse(null)}
          />
        ))}
      {eligible && adjust !== null && (
        <DeskDayClass
          date={date}
          initialStock={adjust}
          close={() => assign(null)}
          notes={notes}
          saved={(id, draft) => {
            remember((prev) => {
              const next = { ...prev };
              if (draft) next[id] = draft;
              else delete next[id];
              return next;
            });
            onReload();
          }}
        />
      )}
    </>
  );
}
