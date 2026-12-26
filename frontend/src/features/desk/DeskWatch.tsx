import { StockTrendButton } from "./StockTrendButton";
import { BatchMembership, Membership } from "../fuyao/Membership";
import { CompanyTrigger } from "../company/CompanyEvidence";
import { useCompanyEvidence } from "../company/useCompanyEvidence";
/** 10-watch. Real independent watchlist baselines, recorded reminders and current tags. */
import RelatedTags from "./RelatedTags";
import { lazy, Suspense, useEffect, useState } from "react";
import { hosted } from "../../lib/deployment";
import {
  Bell,
  BellRing,
  History,
  ListFilter,
  Plus,
  Radar,
  RefreshCw,
  Star,
  Target,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { list, usePageActive, type Row } from "../../lib/api";
import { num } from "../../lib/format";
import HotBrowseFilter, {
  resetHotBrowse,
  HotBrowseBadge,
  type useHotBrowseFilter,
} from "../../components/HotBrowseFilter";
import { watchlistSourceLabel } from "../watchlist/watchlistPresentation";
import WatchlistButton from "../watchlist/WatchlistButton";
import {
  LineAlertBadge,
  LineAlertDialog,
} from "../watchlist/WatchlistLineAlerts";
import { relationshipKey } from "./relatedTopics";
import { orderRows, type SortField, type TableOrder } from "./tableOrder";
import { useWatchHistory } from "./useWatchHistory";
import {
  Change,
  DataRows,
  FindInput,
  Head,
  Metrics,
  Note,
  Pager,
  Paths,
  Title,
} from "./Prototype";
import {
  Field,
  Destination,
  Pills,
  Sheet,
  usePageIndex,
  type Read,
} from "./DeskControls";
import {
  PoolPick,
  PoolChooser,
  usePoolSuggestions,
  TagChooser,
  currentTags,
  defaultTags,
  matchesTags,
} from "./DeskPool";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";
import { WatchHistory, WatchCheck, type AlertProps } from "./DeskWatchAlerts";
import { watchHistoryAt, watchRows } from "./watchData";
type WatchProps = AlertProps & {
  onStock: OpenStock;
  sectorsHref: string;
  result: Read;
  query: string;
  setQuery: (v: string) => void;
  source: string;
  setSource: (v: string) => void;
  view: string;
  setView: (v: string) => void;
  selectedAlert: Row | null;
  hotFilter: ReturnType<typeof useHotBrowseFilter>;
};
type Pick = "add" | "filters" | "check" | "detail" | "history" | "";
const WatchSamples = lazy(() => import("./WatchSamples"));
const sources = [
  ["all", "全部来源"],
  ["stock", "个股或提醒"],
  ["tracking", "策略跟踪"],
  ["sector", "行业与题材"],
] as const;

export default function DeskWatch(p: WatchProps) {
  const {
    result,
    onStock,
    query,
    setQuery,
    source,
    setSource,
    view,
    setView,
    alerts,
    selectedAlert,
    setSelectedAlert,
    hotFilter,
  } = p;
  const day = result.data?.business_date || "",
    snapshot = result.data?.hot_filter_scope?.snapshot_id;
  const all = list(result.data),
    active = usePageActive(),
    [tab, show] = useState<Pick>(""),
    [tags, setTags] = useState(defaultTags),
    [id, setId] = useState("");
  const [sort, setSort] = useState<TableOrder>({
    column: -2,
    direction: "desc",
  });
  const [samples, showSamples] = useState(false);
  const rows = watchRows(
    hotFilter.rows.filter((r) => matchesTags(r, tags)),
    day,
  );
  const topic = (r: Row) => relationshipKey(r, day, "current");
  const sourceLabel = (r: Row) =>
    r.source_name || watchlistSourceLabel[r.source_kind] || "手动添加";
  const byHistory = sort.column === 6;
  const fields: SortField<Row>[] = [
    (r) => r.name,
    (r) => r.daily,
    (r) => r.quote,
    sourceLabel,
    (r) => r.observed_date,
    (r) => r.gain,
    (r) => evidence(r)?.change_30d_pct,
    null,
  ];
  const ranked = byHistory
    ? rows
    : orderRows(
        rows,
        sort.column === -1 ? topic : fields[sort.column],
        sort.direction,
      );
  const key = JSON.stringify([
    day,
    query,
    source,
    tags,
    sort,
    hotFilter.enabled,
    hotFilter.mode,
    hotFilter.applied,
    hotFilter.includeUnknown,
  ]);
  const { page, pages, offset, change } = usePageIndex(key, rows.length, 9);
  const summary = usePoolSuggestions(day, snapshot);
  const history = useWatchHistory(
    day,
    snapshot,
    byHistory ? rows : ranked.slice(offset, offset + 9),
  );
  function evidence(r: Row) {
    return watchHistoryAt(history.data, day, snapshot, r.instrument_id);
  }
  const ordered = byHistory
    ? orderRows(rows, fields[6], sort.direction)
    : ranked;
  const visible = ordered.slice(offset, offset + 9),
    picked = ordered.find((r) => r.instrument_id === id);
  const companies = useCompanyEvidence(
    day,
    snapshot,
    active && view !== "alerts" && !samples
      ? visible.map((r) => r.instrument_id)
      : [],
  );
  const sheet = view === "alerts" ? "history" : tab;
  const open = (name: Pick) => {
    show(name === "history" ? "" : name);
    setView(name === "history" ? "alerts" : "stocks");
  };
  const close = () => open("");
  const reset = () => {
    setQuery("");
    setSource("all");
    setTags(defaultTags);
    resetHotBrowse(hotFilter);
  };
  useEffect(() => {
    if (!active) {
      show("");
      setView("stocks");
    }
  }, [active, setView]);
  const action = (r: Row) => (
    <WatchlistButton
      instrumentId={r.instrument_id}
      sourceName="自选选入"
      sourceKind="stock"
      observedDate={day || undefined}
      compact
    />
  );
  const pool = { day, summary: summary.data, onStock, action };
  const choose = (r: Row) => {
    setId(r.instrument_id);
    open("detail");
  };
  const refresh = () => {
    result.reload();
    alerts.result.reload();
    summary.reload();
    history.reload();
    companies.reload();
  };

  const filtered =
    query ||
    source !== "all" ||
    tags.ids.length > 0 ||
    tags.known === "known" ||
    hotFilter.enabled;
  return (
    <div className="ui-view ui-watch" data-ui-page="watchlist">
      <Title
        title="我的自选"
        sub={
          "行情截至 " + (day || "待核验") + "。手选盘面日期不会改写这份名单。"
        }
      >
        <div className="wrap">
          <button className="btn" type="button" onClick={() => open("history")}>
            <Bell size={16} />
            行情提醒
          </button>
          <button
            type="button"
            className={all.length ? "btn gold" : "btn"}
            onClick={() => open("add")}
          >
            <Plus size={16} />
            添加自选
          </button>
        </div>
      </Title>
      <div className="mb">
        <Paths
          label="我的关注"
          open={open}
          items={[
            ["filters", "来源、题材与热点", <ListFilter size={14} />],
            ["check", "检查划线提醒", <BellRing size={14} />],
            ["history", "今日与历史记录", <History size={14} />],
          ]}
        />
      </div>
      <div className="stack watch-overview">
        <section className="card ui-pool-table">
          <Head
            title="自选股票"
            side={
              <span className="tag">
                {result.data
                  ? (filtered ? ordered.length + " / " : "") + all.length
                  : "—"}{" "}
                只
              </span>
            }
          >
            <div className="wrap watch-toolbar">
              {!hosted && all.length > 0 && (
                <Pills
                  label="自选行情"
                  items={[
                    ["close", "收盘行情"],
                    ["samples", "盘中留样"],
                  ]}
                  value={samples ? "samples" : "close"}
                  change={(v) => showSamples(v === "samples")}
                />
              )}
              {!!all.length && (
                <FindInput
                  label="筛选已加入的股票"
                  value={query}
                  change={setQuery}
                />
              )}
              {!samples && (
                <button
                  type="button"
                  className="icon small"
                  onClick={refresh}
                  aria-label="刷新自选"
                  disabled={result.loading}
                >
                  <RefreshCw size={15} />
                </button>
              )}
            </div>
          </Head>
          {filtered && (
            <div className="ui-links padx mb">
              {sources.find(([k]) => k === source)?.[1]}
              {tags.ids.length > 0 && " · 分类 " + tags.ids.length + " 项"}
              {tags.known === "known" && " · 仅可核验"}
              {hotFilter.enabled && " · 热点筛选"}
              <button type="button" className="link" onClick={reset}>
                清除筛选
              </button>
            </div>
          )}
          {result.error ? (
            <ErrorBox message={result.error} retry={result.reload} />
          ) : !result.data ||
            (hotFilter.enabled && hotFilter.result.loading) ? (
            <Loading />
          ) : !all.length ? (
            <div className="empty">
              <span className="symbol">
                <Star size={25} />
              </span>
              <h3>创建你的自选</h3>
              <p>从行情榜或股票详情点击星标加入。</p>
              <button
                type="button"
                className="btn gold"
                onClick={() => open("add")}
              >
                <Plus size={16} />
                选择股票
              </button>
            </div>
          ) : (
            <>
              {hotFilter.enabled && hotFilter.result.error && (
                <ErrorBox
                  message={hotFilter.result.error}
                  retry={hotFilter.result.reload}
                />
              )}
              {!samples && byHistory && history.loading && (
                <p className="padx sub" role="status">
                  正在核对全部匹配股票的近 30 日涨幅…
                </p>
              )}
              {!samples && history.error && (
                <ErrorBox message={history.error} retry={refresh} />
              )}
              {samples ? (
                <Suspense fallback={<Loading />}>
                  <WatchSamples
                    rows={visible}
                    enabled={active && !sheet}
                    stock={(r) => (
                      <StockName
                        row={r}
                        date={day}
                        onStock={onStock}
                        rows={ordered}
                        source="watchlist"
                        label="我的自选"
                        scope={key}
                        showHeight={false}
                      />
                    )}
                  />
                </Suspense>
              ) : (
                <DataRows
                  caption="我的自选"
                  related={(r) => (
                    <RelatedTags row={r} date={day} scope="current" compact />
                  )}
                  sortBy={fields}
                  sortRelated={topic}
                  sortControl={{
                    ...sort,
                    onChange: (column, direction) =>
                      setSort({ column, direction }),
                  }}
                  align={{ 7: "center" }}
                  heads={[
                    "股票",
                    "当日涨跌",
                    "收盘价",
                    "加入来源",
                    "查看日期",
                    "加入后",
                    "近 30 日",
                    "自选",
                  ]}
                  rows={visible}
                  rowKey={(r) => r.instrument_id}
                  reset={reset}
                  cells={(r) => {
                    const perf = r.performance,
                      s = evidence(r);
                    return [
                      <div className="ui-kv left">
                        <StockName
                          row={r}
                          date={day}
                          onStock={onStock}
                          rows={ordered}
                          source="watchlist"
                          label="我的自选"
                          scope={key}
                          showHeight={false}
                        />
                        <div className="company-watch-links">
                          <StockTrendButton
                            symbol={r.instrument_id}
                            name={r.name}
                          />
                          <CompanyTrigger
                            key={[r.instrument_id, day, snapshot].join("|")}
                            name={r.name || r.instrument_id}
                            item={companies.at(r.instrument_id)}
                            compact
                          />
                        </div>
                        <HotBrowseBadge row={r} />
                      </div>,
                      <Change value={r.daily} />,
                      num(r.quote),
                      <div className="ui-kv end">
                        <span className="ui-caption" title={r.source_name}>
                          {sourceLabel(r)}
                        </span>
                        <button
                          className="link"
                          type="button"
                          onClick={() => choose(r)}
                          aria-label={r.name + "加入基准与归属"}
                        >
                          基准与归属
                        </button>
                      </div>,
                      <div className="ui-kv end">
                        {r.observed_date || "—"}
                        <small>加入 {perf.entryDate}</small>
                      </div>,
                      <div
                        className="ui-kv end"
                        title={perf.reason || "按自选加入日的独立收盘基准计算"}
                      >
                        <Change value={perf.value} />
                        <small>
                          {perf.entryPrice == null
                            ? "待核验"
                            : "基准 " + num(perf.entryPrice)}
                        </small>
                      </div>,
                      <span
                        title={
                          s?.change_30d_reason ||
                          history.error ||
                          (!s ? "同日行情代际待核验" : "精确 30 个交易日")
                        }
                      >
                        <Change value={s?.change_30d_pct} />
                      </span>,
                      action(r),
                    ];
                  }}
                />
              )}
              {pages > 1 && (
                <div className="table-more">
                  共 {ordered.length} 只
                  <Pager page={page} total={pages} onChange={change} />
                </div>
              )}
              <BatchMembership rows={visible} />
              <div className="footnote ui-links">
                <span>
                  加入后涨幅按自选基准计算。移出自选保留独立提醒和策略跟踪。
                </span>
                <a href={p.sectorsHref} className="link push">
                  行业与概念
                </a>
              </div>
            </>
          )}
        </section>
        <PoolPick
          {...pool}
          loading={summary.loading}
          error={summary.error}
          reload={summary.reload}
        />
        <div className="two">
          <div className="card go-card">
            <Destination
              href="#monitor"
              title="盘中监控"
              icon={<Radar size={18} />}
              sub="检查监控范围与提醒证据。"
            />
          </div>
          <div className="card go-card">
            <Destination
              href="#core-observation?pulse=hand"
              title="核心观察 · 观察名单"
              icon={<Target size={18} />}
              sub="按手选分组对照主线、个股角色和当日记录。"
            />
          </div>
        </div>
      </div>
      {sheet === "add" && (
        <PoolChooser {...pool} title="选择自选股" close={close} />
      )}
      {sheet === "filters" && (
        <Sheet
          title="自选筛选"
          close={close}
          back={"查看 " + ordered.length + " 只"}
          actions={
            <button type="button" className="btn" onClick={reset}>
              清空筛选
            </button>
          }
        >
          <div className="clean-fields">
            <div className="ui-field">
              股票或策略
              <FindInput
                value={query}
                change={setQuery}
                label="股票或策略"
                placeholder="名称、代码或拼音"
              />
            </div>
            <Field
              label="加入来源"
              value={source}
              change={setSource}
              items={sources}
            />
          </div>
          <TagChooser rows={all} filter={tags} set={setTags} />
          <HotBrowseFilter model={hotFilter} onRefreshList={result.reload} />
          <Note>
            {result.data?.current_topics_scope ||
              "当前归属与历史成员分别核验。"}
          </Note>
        </Sheet>
      )}
      {sheet === "check" && (
        <WatchCheck
          day={day}
          alerts={alerts}
          close={close}
          history={() => open("history")}
        />
      )}
      {sheet === "history" && (
        <WatchHistory
          {...p}
          day={day}
          close={close}
          check={() => open("check")}
        />
      )}
      {sheet === "detail" && (
        <Sheet
          title={(picked?.name || "自选股票") + " · 加入基准与归属"}
          close={close}
        >
          {picked ? (
            <WatchBasis
              row={picked}
              day={day}
              data={result.data}
              history={evidence(picked)}
              show={setSelectedAlert}
            />
          ) : (
            <Note>该股票已不在当前名单或筛选范围。</Note>
          )}
        </Sheet>
      )}
      {active && selectedAlert && (
        <LineAlertDialog
          event={selectedAlert}
          onStock={p.openAlertStock}
          onClose={() => setSelectedAlert(null)}
        />
      )}
    </div>
  );
}

function WatchBasis({
  row: r,
  day,
  data,
  history,
  show,
}: {
  row: Row;
  day: string;
  data: Row | null;
  history: Row | null;
  show: (v: Row) => void;
}) {
  const perf = r.performance;
  return (
    <>
      <div className="spread wrap">
        <b>
          {r.instrument_id} ·{" "}
          {r.source_name || watchlistSourceLabel[r.source_kind]}
        </b>
        <span className="sub">
          加入时查看的日期 {r.observed_date || "待核验"}
        </span>
      </div>
      <Metrics
        rows={[
          ["自选加入日", perf.entryDate],
          ["自选基准", num(perf.entryPrice), "未复权收盘"],
          ["当前收盘", num(r.quote), r.quote_date || "待核验"],
          ["加入后涨幅", <Change value={perf.value} />, perf.reason],
        ]}
      />
      {r.tracking_round_id && (
        <Metrics
          rows={[
            ["原跟踪入池日", r.tracking_entry_date],
            ["事件日", r.event_date],
            [
              "冻结事件价",
              num(r.event_close),
              r.event_baseline_reason ||
                (r.event_price_basis === "none" ? "未复权收盘" : "口径待核验"),
            ],
          ]}
        />
      )}
      <Note>
        {data?.baseline_notice || "按加入自选时的收盘价计算加入后涨幅。"}
      </Note>
      <div className="spread wrap">
        <b>最近提醒</b>
        <LineAlertBadge asOf={day} event={r.latest_line_alert} onOpen={show} />
      </div>
      <Metrics
        rows={[
          [
            "近 30 交易日",
            <Change value={history?.change_30d_pct} />,
            history?.change_30d_reason,
          ],
          [
            "年内涨幅",
            <Change value={history?.return_ytd_pct} />,
            history?.return_ytd_reason,
          ],
          [
            "最近确认涨停",
            history?.last_limit_up_date,
            history?.last_limit_up_reason,
          ],
        ]}
      />
      <section className="card">
        <Head title="当前行业与题材">
          <small className="sub">
            归属截至 {r.current_topics_observed_date || "待核验"}
          </small>
        </Head>
        <DataRows
          sortBy={[
            (t) => t.name,
            (t) =>
              t.kind === "industry"
                ? "行业"
                : t.origin === "manual"
                  ? "人工题材"
                  : "概念",
            (t) => t.source,
            (t) => t.source_code,
            (t) => t.source_observed_date,
          ]}
          align={{ 1: "left", 2: "left" }}
          caption="当前归属"
          heads={["名称", "类别", "来源", "来源代码", "采集日"]}
          rows={currentTags(r)}
          rowKey={(t) => t.topic_id}
          cells={(t) => [
            t.name,
            t.kind === "industry"
              ? "行业"
              : t.origin === "manual"
                ? "人工题材"
                : "概念",
            t.source,
            t.source_code,
            t.source_observed_date,
          ]}
        />
        <div className="padx pb">
          <Membership symbol={r.instrument_id} known={currentTags(r)} />
        </div>
      </section>
      <p className="sub">{data?.current_topics_scope}</p>
    </>
  );
}
