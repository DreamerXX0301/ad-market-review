import DatePicker from "../../components/DatePicker";
/** A review always uses the strategy scope, independently of table filters. */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ArrowUpDown,
  ChartCandlestick,
  Crosshair,
  History,
  Layers3,
  ListFilter,
  Pencil,
  SlidersHorizontal,
  Star,
} from "lucide-react";
import { ApiPageActivity, usePageActive, list, type Row } from "../../lib/api";
import { integer } from "../../lib/format";
import { ErrorBox, Loading } from "../../components/UI";
import type { StockTrackingModel } from "../tracking/Tracking";
import type { SectorTrackingModel } from "../sector/SectorTracking";
import { trackingSubstates } from "../tracking/trackingStockGroups";
import { sectorPeriodLabel } from "../sector/sectorPresentation";
import { ruleCount } from "../strategies/historicalRules";
import { FindInput, Note, Seg, Title } from "./Prototype";
import { Destination, Field, Pills } from "./DeskControls";
import {
  countsFor,
  initialOrder,
  orderedTracking,
  orderLabel,
  trackingTopicIndex,
  priorityFirst,
  type Key,
  type Priority,
  type View,
} from "./trackData";
import { usePageDrafts } from "./pageDrafts";
import {
  stock,
  chooseState,
  clearTracking,
  selectStage,
  stageOf,
  HistoryTools,
  Priorities,
  TrackFilters,
  RoundFilterTags,
  TrackScope,
  type TrackingModel,
} from "./DeskTrackingTools";
import TrackingRecords from "./DeskTrackingRecords";
import DeskTrackingReview from "./DeskTrackingReview";
import "./DeskStrategy.css";
import "./DeskTracking.css";

export function DeskTrackingShell({
  target,
  change,
  stock,
  sector,
}: {
  target: string;
  change: (t: string) => void;
  stock: ReactNode;
  sector: ReactNode;
}) {
  const active = usePageActive();
  const [loaded, set] = useState([target]);
  useEffect(() => {
    if (!loaded.includes(target)) set([...loaded, target]);
  }, [target, loaded]);
  return (
    <div className="ui-view ui-track" data-ui-page="tracking">
      <Title
        title="策略跟踪"
        sub="行情随发布更新，核对规则后生成提醒和结束记录。"
      >
        <Seg
          label="跟踪目标"
          items={[
            [
              "stock",
              <>
                <ChartCandlestick size={16} /> 个股策略
              </>,
            ],
            [
              "sector",
              <>
                <Layers3 size={16} /> 板块策略
              </>,
            ],
          ]}
          value={target}
          onChange={change}
        />
      </Title>
      {["stock", "sector"].map(
        (k) =>
          loaded.includes(k) && (
            <div key={k} hidden={target !== k} data-track-kind={k}>
              <ApiPageActivity.Provider value={active && target === k}>
                {k === "stock" ? stock : sector}
              </ApiPageActivity.Provider>
            </div>
          ),
      )}
    </div>
  );
}
export function DeskStockTracking({ model }: { model: StockTrackingModel }) {
  return <Workspace model={model} />;
}
export function DeskSectorTracking({ model }: { model: SectorTrackingModel }) {
  return <Workspace model={model} />;
}
type Panel = "" | "filters" | "sort" | "scope" | "members" | "history";
function Workspace({ model: m }: { model: TrackingModel }) {
  const isStock = stock(m),
    asset = isStock ? "个股" : "板块",
    grid = stageOf(m),
    grouped = grid === "stocks",
    alerts = grid === "alerts",
    ended = grid === "history",
    open = !alerts && !ended;
  const [moreTools, expandTools] = useState(false);
  const [panel, show] = useState<Panel>(""),
    [orders, change] = useState<Partial<Record<View, Priority[]>>>({});
  const close = () => show("");
  const selected = orders[grid] || initialOrder(grid);
  const rows: Row[] = isStock && grouped ? m.stockGroups : m.rows;
  const promote = (field: Key, dir: Priority["dir"]) =>
    change((prev) => ({
      ...prev,
      [grid]: priorityFirst(prev[grid] ?? initialOrder(grid), field, dir),
    }));
  const browse = isStock ? m.browseResult : alerts ? m.events : m.result;
  const { loading, error, reload, data } = browse;
  const invalid = isStock && m.projection.invalid,
    day = (isStock ? m.browseData?.business_date : m.date) || "";
  const tags = useMemo(
    () =>
      isStock && day
        ? trackingTopicIndex(rows, m.topics, day)
        : new Map<string, Row>(),
    [rows, day, isStock, isStock ? m.topics : null],
  );
  const ordered = orderedTracking(rows, selected, tags);
  const totals = isStock ? data?.counts : m.result.data?.counts;
  const count = alerts ? data?.total : ended ? totals?.history : totals?.active;
  const [drafts] = usePageDrafts(isStock ? "stock" : "sector");
  const draft = drafts.find((v) => !v.removed)?.item;
  const ready = !invalid && !!data && !error;
  const pending = isStock ? countsFor(m.scopedRecords) : null;
  const keys = isStock
    ? [
        m.substate,
        m.uncertain,
        m.topicIds,
        m.topicMatch,
        m.includeUnknown,
        m.stockQuery,
        m.hotFilter.endpoint,
        m.hotFilter.mode,
        m.hotFilter.includeUnknown,
      ]
    : [m.kind, m.query];
  const key = JSON.stringify([
    grid,
    m.strategyId,
    m.triggered,
    m.roundFilters,
    // DataRows resets the page on sort. Keep the sector table mounted so its
    // focused header and horizontal position survive the reorder.
    grouped || !isStock ? null : selected,
    day,
    m.eventPages.endpoint,
    ...keys,
  ]);
  const filter =
    m.hasFilters ||
    (open && isStock && (m.uncertain || m.substate !== "normal")) ||
    (alerts && !!m.eventPages.day);
  const mode = alerts ? "alerts" : ended ? "closed" : "open";
  const strategies = isStock ? m.strategies : list(m.strategies.data);
  const strategyName =
    strategies.find((r) => r.strategy_id === m.strategyId)?.name ||
    rows.find((r) => r.strategy_id === m.strategyId)?.strategy_name;
  const refresh = () => {
    if (isStock) {
      reload();
      m.strategiesResult.reload();
      m.topicsResult.reload();
      if (m.hotFilter.enabled) m.hotFilter.result.reload();
    } else m.refresh();
  };
  const tools: [Panel, string, ReactNode][] = [
    ["filters", "筛选条件", <ListFilter size={15} />],
  ];
  if (isStock) tools.push(["sort", "多条件排序", <ArrowUpDown size={15} />]);
  else tools.push(["members", "成员与日期", <Layers3 size={15} />]);
  tools.push(
    ["scope", "默认与本轮规则", <SlidersHorizontal size={15} />],
    ["history", isStock ? "结束与忽略" : "结束记录", <History size={15} />],
  );
  const { day: when, pick, index, chunk, change: move } = m.eventPages;
  const from = index * chunk;
  const active = usePageActive();
  useEffect(() => {
    if (!active) show("");
  }, [active]);
  const sorted = (
    <button
      className="link ui-rank-order"
      type="button"
      onClick={() => show("sort")}
      aria-label="调整排序优先级"
    >
      {selected
        .map(
          (o) =>
            orderLabel(o.field, grid, !isStock) + (o.dir === "asc" ? "↑" : "↓"),
        )
        .join(" → ")}
    </button>
  );
  return (
    <>
      <div className="tr-workbench stack">
        <section className="card tr-rounds" aria-label={asset + "跟踪"}>
          <DeskTrackingReview
            model={m}
            day={day}
            strategyName={strategyName}
            ready={ready && !loading}
            listing={open}
            total={totals?.active}
            refresh={refresh}
          />
          {m.error && <ErrorBox message={m.error} />}
          <div className="padx pb stack ui-track-bar">
            <div className="tr-tools" data-expanded={moreTools}>
              <div className="tr-view">
                <Seg
                  label="跟踪分类"
                  items={[
                    ["open", "跟踪中"],
                    ["alerts", "提醒"],
                    ["closed", "已结束"],
                  ]}
                  value={mode}
                  onChange={(k) => selectStage(m, k)}
                />
                {isStock && open && (
                  <Seg
                    label="跟踪列表显示方式"
                    items={[
                      ["stocks", "按股票"],
                      ["rounds", "按轮次"],
                    ]}
                    value={m.listMode}
                    onChange={m.setListMode}
                  />
                )}
              </div>
              <div className="tr-search">
                <FindInput
                  label={isStock ? "检索跟踪股票" : "检索跟踪板块"}
                  placeholder="名称、代码或策略"
                  value={isStock ? m.stockQuery : m.query}
                  change={isStock ? m.setStockQuery : m.setQuery}
                />
                <button
                  className="btn small tr-filter"
                  type="button"
                  data-filtered={Boolean(filter)}
                  onClick={() => show("filters")}
                >
                  {tools[0][2]}
                  <span>{filter ? "已筛选" : "筛选条件"}</span>
                </button>
                <button
                  className="btn small tr-tools-more"
                  type="button"
                  aria-expanded={moreTools}
                  onClick={() => expandTools(!moreTools)}
                >
                  工具
                  <ChevronDown size={14} />
                </button>
              </div>
              <div role="group" aria-label="轮次工具" className="tr-actions">
                {tools.slice(1).map(([key, title, icon]) => (
                  <button
                    type="button"
                    className="link"
                    key={key}
                    onClick={() => show(key)}
                  >
                    {icon}
                    {title}
                  </button>
                ))}
                <a
                  className="link"
                  href={
                    "#strategy?target_type=" + (isStock ? "stock" : "sector")
                  }
                >
                  <Pencil size={15} />
                  编辑{asset}策略
                </a>
              </div>
            </div>
            {open && <RoundFilterTags model={m} />}
            {draft && (
              <div className="tr-draft">
                <span className="tag">本页草稿</span>
                <b>{draft.name || "未命名"}</b>
                <span>
                  {sectorPeriodLabel(draft.period)} ·{" "}
                  {ruleCount(draft.definition)} 条条件 · 刷新页面后清空
                </span>
              </div>
            )}
            {isStock && open && (
              <>
                <Pills
                  label="价区标签"
                  value={m.uncertain ? "unknown" : m.substate}
                  change={(k) => chooseState(m, k)}
                  items={[
                    ...trackingSubstates.map(
                      ([k, v]) =>
                        [
                          k,
                          v +
                            " " +
                            (ready
                              ? integer(
                                  grouped
                                    ? m.substateStats.stocks[k].size
                                    : m.substateStats.counts[k],
                                )
                              : "—") +
                            (grouped ? " 只" : " 轮"),
                        ] as const,
                    ),
                    [
                      "unknown",
                      "价区待核 " +
                        (ready
                          ? integer(
                              grouped ? pending?.stocks : pending?.pending,
                            )
                          : "—") +
                        (grouped ? " 只" : " 轮"),
                    ],
                  ]}
                />
                {m.uncertain ? (
                  <Note warm>
                    价区待核表示部分判断缺少依据，可能与其他三项重叠。每轮保留原有状态。
                  </Note>
                ) : m.substate !== "normal" ? (
                  <p className="sub">
                    静默轮次保留期限，暂停跟踪提醒及盘中监控的策略来源，盘后或手动核对后更新。
                  </p>
                ) : null}
              </>
            )}
            {alerts && (
              <div className="elastic ui-trigger-period">
                <span className="elastic">
                  触发日
                  <DatePicker
                    ariaLabel="提醒触发日"
                    clearable
                    placeholder="所有触发日"
                    value={when}
                    onChange={pick}
                  />
                </span>
                {when && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => pick("")}
                  >
                    所有日期
                  </button>
                )}
                {(index > 0 || data?.total > chunk) && (
                  <>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!index || loading}
                      onClick={() => move(index - 1)}
                    >
                      上一批
                    </button>
                    <Field
                      label="提醒范围"
                      value={String(index)}
                      change={(k) => move(Number(k))}
                      disabled={loading}
                      short
                      items={Array.from(
                        {
                          length: Math.max(
                            index + 1,
                            Math.ceil((data?.total || 0) / chunk),
                          ),
                        },
                        (_, i) =>
                          [
                            String(i),
                            i * chunk +
                              1 +
                              " – " +
                              (data
                                ? Math.min((i + 1) * chunk, data.total)
                                : "—"),
                          ] as const,
                      )}
                    />
                    <button
                      type="button"
                      className="btn small"
                      disabled={loading || from + chunk >= data?.total}
                      onClick={() => move(index + 1)}
                    >
                      下一批
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="spread wrap">
              <div className="elastic">
                <small role="status">
                  {ready
                    ? grouped
                      ? "匹配 " +
                        integer(rows.length) +
                        " 只 · " +
                        integer(m.rows.length) +
                        " 轮"
                      : "匹配 " +
                        integer(rows.length) +
                        " / " +
                        integer(count) +
                        (alerts ? " 条" : " 轮")
                    : loading
                      ? "正在读取…"
                      : "待核验"}
                </small>
                {filter && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => clearTracking(m)}
                  >
                    清空筛选
                  </button>
                )}
              </div>
              {sorted}
            </div>
            {alerts && (
              <small className="sub">
                按各条触发日与前一市场交易日比较。当前载入{" "}
                {integer(list(data).length)} 条，搜索与排序在这批记录内生效。
              </small>
            )}
          </div>
          {error || invalid ? (
            <ErrorBox
              message={error || "业务日及题材引用未能核验，请重新读取。"}
              retry={reload}
            />
          ) : !data ||
            (isStock && m.hotFilter.enabled && m.hotFilter.result.loading) ? (
            <Loading />
          ) : isStock && m.hotFilter.enabled && m.hotFilter.result.error ? (
            <ErrorBox
              message={m.hotFilter.result.error}
              retry={m.hotFilter.result.reload}
            />
          ) : !rows.length ? (
            <div className="empty">
              <span className="symbol">
                <Crosshair size={20} />
              </span>
              <h3>
                {open && m.triggered
                  ? "当前筛选没有已记录的当日提醒"
                  : filter
                    ? "没有匹配项"
                    : alerts
                      ? "没有触发记录"
                      : ended
                        ? "没有结束记录"
                        : "当前没有跟踪轮次"}
              </h3>
              <p>
                {open && m.triggered
                  ? "请查看上方核对进度。尚未核对或依据不足的轮次不能判为未触发。"
                  : filter
                    ? "试试其他名称或调整筛选范围。"
                    : isStock
                      ? "每一轮以自己的入池日和政策独立核对。"
                      : "只按板块指数自身核对，成分股不会建立个股轮次。"}
              </p>
              <button
                className="btn solid"
                type="button"
                onClick={() => (filter ? clearTracking(m) : show("scope"))}
              >
                {filter ? "清空筛选" : "查看规则边界"}
              </button>
            </div>
          ) : (
            <TrackingRecords
              key={key}
              model={m}
              ordered={ordered}
              grid={grid}
              tags={tags}
              priorities={selected}
              promote={promote}
            />
          )}
          {isStock && m.projection.gaps > 0 && (
            <Note warm>
              {m.projection.gaps} 只股票的当前归属待核，缺口保留未知。
            </Note>
          )}
          {!isStock && alerts && m.result.error && (
            <ErrorBox message={m.result.error} retry={m.result.reload} />
          )}
        </section>
        <div className="card go-card">
          <Destination
            href="#watchlist"
            icon={<Star size={18} />}
            title="查看独立自选"
            sub="自选加入基准与策略轮次分别记录。"
          />
        </div>
      </div>
      {panel === "filters" && <TrackFilters model={m} close={close} />}
      {panel === "sort" && (
        <Priorities
          value={selected}
          view={grid}
          sector={!isStock}
          close={close}
          change={(order) => change({ ...orders, [grid]: order })}
        />
      )}
      {(panel === "scope" || panel === "members") && (
        <TrackScope model={m} close={close} members={panel === "members"} />
      )}
      {panel === "history" && <HistoryTools model={m} close={close} />}
    </>
  );
}
