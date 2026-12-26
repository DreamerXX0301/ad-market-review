import AuctionHistory from "../fuyao/AuctionHistory";
import { useReviewMode } from "./reviewMode";
import RelatedTags from "./RelatedTags";
import { BriefText } from "../market/IntradayBriefCard";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import { Loading, ErrorBox, Modal } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import {
  auctionNumber,
  auctionPreviousFocus,
  auctionStates,
} from "../market/auctionPresentation";
import {
  noonRows,
  noonLines,
  noonClock,
  noonChartDate,
} from "../market/noonPresentation";
import useAuctionCloseRefresh from "../market/useAuctionCloseRefresh";
import AuctionAssociationSummary from "../market/AuctionAssociationSummary";
import AuctionCloseGroups from "../market/AuctionCloseGroups";
import AuctionBoardExplorer from "../market/AuctionBoardExplorer";
import AuctionDiscovery from "../market/AuctionDiscovery";
import {
  auctionCloseFor,
  auctionSample,
  type AuctionFilter,
} from "./auctionData";
import {
  auctionDirections,
  auctionTags,
  type ResponseKey,
} from "./auctionDirections";
import DeskAuctionOverview, { AuctionChecks } from "./DeskAuctionOverview";
import DeskAuctionList, { type AuctionNames as Names } from "./DeskAuctionList";
import DeskAuctionDirections from "./DeskAuctionDirections";
import { stockTopicSortKey } from "./useStockTopics";
import "./DeskAuction.css";
import {
  BreadthBar,
  Change,
  DataRows,
  Head,
  Metrics,
  Note,
  Seg,
} from "./Prototype";
import { stageHref } from "./navigation";

const labels = {
  feedback: "板高与反馈",
  low: "低开复核",
  previous: "昨日复盘",
  resonance: "方向与共振",
  discover: "名单外发现",
  benchmark: "来源基准",
  close: "盘后核对",
  watch: "竞价观察单",
  automation: "自动采集",
  basis: "样本口径与来源",
  groups: "关联方向与盘后分组",
  directions: "方向筛选与成员",
  history: "异动与历史轨迹",
};
type Panel = keyof typeof labels;
type AuctionReading = {
  panel: Panel;
  filter?: AuctionFilter;
  response?: ResponseKey;
};
type Packet = {
  data: Row | null;
  loading: boolean;
  error: string;
  reload: () => void;
};
type StockLinks = {
  onStock?: (id: string, nav?: StockNavigation) => void;
  chartDate?: string;
};
type Props = StockLinks & {
  date: string;
  reviewDay?: string;
  publishedDates?: string[];
  view: Row | null;
  payload: Row | null;
  rows: Row[];
  active: boolean;
  status: ReactNode;
  automation: ReactNode;
  noData: ReactNode;
  reason: string;
  reload: () => void;
  busy: boolean;
  onDate: (day: string) => void;
};
const id = (r: Row) => r.instrument_id;
function Pending({
  packet,
  retryText = "该日没有可核验的记录。",
}: {
  packet: Packet;
  retryText?: string;
}) {
  return packet.error ? (
    <ErrorBox message={packet.error} retry={packet.reload} />
  ) : packet.loading ? (
    <Loading />
  ) : (
    <Note warm>{retryText}</Note>
  );
}
function Discovery({
  date,
  snapshot,
  names,
}: {
  date: string;
  snapshot: Row;
  names: Names;
}) {
  const result = useApi<Row>("/market/auction/discovery?date=" + date);
  const packet =
    result.data?.date === date &&
    (!result.data.primary_snapshot_id ||
      result.data.primary_snapshot_id === snapshot.snapshot_id)
      ? result.data
      : null;
  if (!packet)
    return (
      <Pending packet={result} retryText="未取得与竞价留档匹配的发现结果。" />
    );
  const rows = noonRows(packet.stocks);
  return (
    <div className="stack">
      <dl className="dl">
        <dt>发现状态</dt>
        <dd>
          {packet.state === "available"
            ? "已留存"
            : packet.state === "partial"
              ? "部分覆盖"
              : "暂不可用"}
        </dd>
        <dt>异动事件</dt>
        <dd>{integer(packet.coverage?.events)}</dd>
        <dt>候选</dt>
        <dd>{integer(packet.coverage?.candidates)}</dd>
        <dt>可核终态</dt>
        <dd>{integer(packet.coverage?.valid)}</dd>
      </dl>
      <DataRows
        rows={rows}
        caption="竞价发现"
        sortRelated={names.topic}
        sortBy={[
          (r) => r.name,
          (r) => r.auction_price,
          (r) => r.auction_pct,
          (r) => r.auction_amount,
        ]}
        related={names.related}
        heads={["股票", "竞价价", "涨幅", "金额"]}
        cells={(r, _, ordered) => [
          names.stock(r, ordered, "竞价发现"),
          num(r.auction_price),
          <Change value={r.auction_pct} />,
          compactQuantity(r.auction_amount),
        ]}
        rowKey={id}
        size={9}
        empty={<Note>{packet.reason || "本档没有可展示的终态"}</Note>}
      />
      <Note>
        依来源异动寻找候选并核验终态。未核报价保持缺失，方向、候选和昨日重点三个范围不能合计。
      </Note>
    </div>
  );
}

function CloseReview({
  date,
  snapshot,
  names,
  groups,
  topics,
  onStock,
  chartDate,
  active,
}: {
  date: string;
  snapshot: Row;
  names: Names;
  groups: boolean;
  topics: Packet;
  active: boolean;
} & StockLinks) {
  const [filter, setFilter] = useState("all"),
    [topic, setTopic] = useState("");
  const packet = useApi<Row>("/market/auction/close-review?date=" + date);
  useAuctionCloseRefresh({
    open: active,
    hasSnapshot: true,
    reload: packet.reload,
  });
  const data = auctionCloseFor(snapshot, packet.data);
  if (!data)
    return (
      <Pending
        packet={packet}
        retryText="暂未取得与本次竞价快照一致的盘后核对。"
      />
    );
  if (!["available", "partial"].includes(data.state))
    return <Note>{data.reason || "等待同日盘后增量发布。"}</Note>;
  const summary = data.summary || {};
  const match = noonRows(topics.data?.groups).find(
    (g) => g.source + ":" + g.kind + ":" + g.topic_code === topic,
  );
  const selectedIds = match ? new Set<string>(match.instrument_ids) : null;
  const rows = noonRows(data.items).filter(
    (r) =>
      filter === "all" ||
      (auctionNumber(r.auction_to_close_pct) != null &&
        (filter === "up"
          ? r.auction_to_close_pct > 0
          : filter === "dn"
            ? r.auction_to_close_pct < 0
            : r.auction_to_close_pct === 0)),
  );
  if (groups)
    return (
      <>
        <AuctionAssociationSummary
          date={date}
          view={topics.data}
          closeReview={data}
          selectedKey={topic}
          onSelect={(key) => setTopic(topic === key ? "" : key)}
        />
        <AuctionCloseGroups
          date={date}
          view={data}
          topicView={topics.data}
          selectedIds={selectedIds}
          onStock={onStock}
          chartDate={chartDate}
        />
      </>
    );
  return (
    <div className="stack">
      <Note warm>
        {date} 收盘后核对 · 以下数据不会进入竞价时点或改写原名单。
      </Note>
      <div className="card">
        <Metrics
          rows={[
            ["可比", integer(summary.valid) + " 只"],
            ["高于竞价", integer(summary.above_auction)],
            ["低于竞价", integer(summary.below_auction)],
            [
              "涨幅中位数",
              <Change value={summary.median_auction_to_close_pct} />,
            ],
          ]}
        />
      </div>
      <Seg
        label="收盘核对"
        items={[
          ["all", "全部"],
          ["up", "高于竞价"],
          ["dn", "低于竞价"],
          ["flat", "持平"],
        ]}
        value={filter}
        onChange={setFilter}
      />
      <DataRows
        key={filter}
        rows={rows}
        caption="竞价收盘回看"
        sortRelated={names.topic}
        sortBy={[
          (r) => r.name,
          (r) => r.auction_price,
          (r) => r.open,
          (r) => r.high,
          (r) => r.low,
          (r) => r.close,
          (r) => r.auction_to_close_pct,
          (r) => r.close_pct,
          (r) => r.open_check,
        ]}
        related={names.related}
        heads={[
          "名称",
          "竞价价",
          "当日开盘",
          "最高",
          "最低",
          "收盘",
          "较竞价",
          "当日涨跌",
          "核验",
        ]}
        cells={(r, _, ordered) => [
          names.stock(r, ordered, "竞价盘后核对"),
          num(r.auction_price),
          num(r.open),
          num(r.high),
          num(r.low),
          num(r.close),
          <Change value={r.auction_to_close_pct} />,
          <Change value={r.close_pct} />,
          <span title={r.reason || r.close_pct_reason}>
            {r.open_check === "matched"
              ? "一致"
              : r.open_check === "mismatch"
                ? "开盘价不同"
                : "待核"}
          </span>,
        ]}
        rowKey={id}
        size={9}
        reset={() => setFilter("all")}
      />
      <Note>
        {data.notice || "以当日未复权开收盘核对，价差不能代表实际成交收益。"}
      </Note>
      <button className="btn small" onClick={packet.reload}>
        读取盘后结果
      </button>
    </div>
  );
}

function Prior({ payload, names }: { payload: Row; names: Names }) {
  const focus = auctionPreviousFocus(payload);
  const items = focus.items;
  const background = focus.previous?.background;
  return (
    <div className="stack">
      <div className="spread">
        <h3>{payload.previous_date} 复盘记录</h3>
        <span className="tag">
          {focus.retained ? "已留存原文" : "原判断未留存"}
        </span>
      </div>
      {focus.lines.map((line, i) => (
        <p key={i}>
          <BriefText text={line} />
        </p>
      ))}
      {!focus.retained && (
        <Note>
          未留存采集开始前的原判断。只展示已冻结的前日材料，不补写原因。
        </Note>
      )}
      {background?.date === payload.previous_date &&
        background?.mode === "previous_session_price_facts" && (
          <section className="card">
            <Head title="前日市场背景" />
            <div className="pad">
              <BreadthBar counts={background} />
            </div>
          </section>
        )}
      {items.map((r) => (
        <section className="card pad stack" key={r.instrument_id}>
          <div className="spread">
            {names.stock(r, items, "昨日复盘")}
            {names.related(r)}
            <strong>{r.mainline}</strong>
            <Change value={r.quote?.auction_pct} />
          </div>
          {noonRows(r.notes).map((n, i) => (
            <p key={i}>
              <b>{n.label} </b>
              {n.text} {n.source}
            </p>
          ))}
          {noonLines(r.triggers).map((v, i) => (
            <p key={i}>触发条件　{v}</p>
          ))}
          {noonLines(r.invalidations).map((v, i) => (
            <p key={i}>失效条件　{v}</p>
          ))}
        </section>
      ))}
      <Note>
        {focus.previous?.notice ||
          "仅使用采集前已留存的材料，原判断与竞价事实分开核对。"}
      </Note>
    </div>
  );
}

export default function DeskAuction({
  date,
  reviewDay,
  view,
  payload,
  rows,
  active,
  status,
  automation,
  noData,
  reason,
  reload,
  busy,
  onDate,
  onStock,
  chartDate: publishedClose,
  publishedDates,
}: Props) {
  const { quick } = useReviewMode();
  // A historical page may already have the auction day's closing bar.
  const chartDate = useMemo(
    () =>
      publishedClose && isCalendarDate(publishedClose) && publishedClose < date
        ? publishedClose
        : noonChartDate((publishedDates || []).filter(isCalendarDate), date) ||
          undefined,
    [date, publishedClose, publishedDates],
  );
  const [trail, setTrail] = useState<AuctionReading[]>([]);
  const open = (panel: Panel, filter?: AuctionFilter) =>
    setTrail([{ panel, filter }]);
  const drill = (panel: Panel, filter?: AuctionFilter) =>
    setTrail((s) => [...s, { panel, filter }]);
  const back = () => setTrail((s) => s.slice(0, -1));
  const packet = useApi<Row>(
    payload ? "/market/auction/feedback?date=" + date : null,
  );
  const topics = useApi<Row>(
    payload ? "/market/auction/topic-summary?date=" + date : null,
  );
  const sample = useMemo(
    () => (payload ? auctionSample(payload, rows, packet.data) : null),
    [payload, rows, packet.data],
  );
  const directions = useMemo(
    () =>
      payload && sample
        ? auctionDirections(payload, sample.rows, topics.data)
        : null,
    [payload, sample, topics.data],
  );
  const topicResult = { ...topics, data: directions?.view ?? null };
  const summary = payload?.quotes?.summary || {};
  const snapshot = view?.snapshot;
  const bench =
    payload?.benchmark?.date === date
      ? noonRows(payload?.benchmark?.items)
      : [];
  const eventGap = (
    <Pending
      packet={packet}
      retryText="昨日反馈与本次冻结名单、报价或日期无法对账，昨日事件保持待核。仍可按今日竞价查股。"
    />
  );
  const directionGap = (
    <Pending
      packet={topics}
      retryText={
        (topics.data?.date === date &&
          topics.data?.state === "unknown" &&
          topics.data?.reason) ||
        "未取得与本次竞价匹配的原成员档案。行业与题材待核，未用当前归属替代。"
      }
    />
  );
  const prior = useMemo(() => auctionPreviousFocus(payload), [payload]);
  const selectStock = (
    symbol: string,
    order: readonly Row[],
    label: string,
  ) => {
    if (!chartDate || chartDate >= date || !onStock) return;
    onStock(
      symbol,
      createStockNavigation(order, {
        source: "market",
        scopeKey: [date, label, ...order.map(id)].join("|"),
        label,
        asOf: chartDate,
        maxChartDate: chartDate,
        observationDate: date,
      }),
    );
  };
  const singleStock =
    onStock && chartDate
      ? (symbol: string) =>
          selectStock(symbol, [{ instrument_id: symbol }], "竞价个股")
      : undefined;
  const names: Names = {
    topic: (row) =>
      stockTopicSortKey(
        topicResult.data?.stock_classifications?.[id(row)],
        date,
      ),
    stock: (row, order, label = "前日事件股") => (
      <button
        className="s-name"
        type="button"
        disabled={!onStock || !chartDate}
        title={
          chartDate
            ? "查看截至 " + chartDate + " 的已发布 K 线"
            : "该日暂无可用已发布收盘"
        }
        onClick={() => selectStock(id(row), order, label)}
      >
        {row.name || id(row)}
        <small>{id(row)}</small>
      </button>
    ),
    related: (row, preferred) => (
      <RelatedTags
        row={auctionTags(
          topicResult.data?.stock_classifications?.[id(row)],
          preferred,
        )}
        date={date}
        scope="dated"
        compact
      />
    ),
  };
  const gaps = [
    ...new Set([
      ...noonLines(payload?.gaps),
      ...noonLines(payload?.quotes?.gaps),
      ...noonLines(payload?.previous_review?.gaps),
      ...noonLines(sample?.levels ? packet.data?.gaps : []),
    ]),
  ];
  const openCheck = (panel: Panel) =>
    open(
      panel,
      panel === "feedback" && sample?.levels ? { level: "events" } : undefined,
    );
  const checks = [
    [
      "feedback",
      labels.feedback,
      sample?.levels
        ? "昨日事件 " + sample.rows.filter((r) => r.event).length + " 只"
        : "昨日事件待核",
    ],
    [
      "low",
      labels.low,
      sample?.stats.count ? "低开 " + sample.stats.down + " 只" : "报价待核",
    ],
    [
      "resonance",
      labels.resonance,
      directions
        ? directions.focusCount
          ? "行业题材 " + directions.focusCount + " 组"
          : "仅有通用属性"
        : "成员待核",
    ],
    [
      "previous",
      labels.previous,
      prior.retained ? "已留存原判断" : "原判断未留存",
    ],
    ["discover", labels.discover, "单查异动与补查"],
    [
      "benchmark",
      labels.benchmark,
      bench.length ? "独立样本 " + bench.length + " 只" : "基准待核",
    ],
    ["close", labels.close, "仅查事后价差"],
  ] as const;
  const actions = (
    <div className="desk-admin-foot">
      <span>
        {date}　
        {payload ? "前一交易日 " + (payload.previous_date || "待核") : ""}
      </span>
      {view?.today && date !== (reviewDay || view.today) && (
        <button onClick={() => onDate(reviewDay || view.today)}>
          {reviewDay && reviewDay < view.today ? "回到最新" : "今天"}
        </button>
      )}
      <button type="button" onClick={reload} disabled={busy}>
        <RefreshCw size={13} /> 读取状态
      </button>
      <button type="button" onClick={() => open("automation")}>
        自动采集
      </button>
    </div>
  );
  return (
    <>
      <div className="ui-view" data-ui-page="auction">
        <div className="stack aq-page">
          <div className="spread aq-heading">
            <div className="row wrap">
              <h2>开盘集合竞价</h2>
              <span className="tag amber">
                {payload
                  ? "终态 · 北京时间采集至 " +
                    (noonClock(snapshot.collected_end_at).split(" ").at(-1) ||
                      "待核")
                  : auctionStates[view?.state] || "正在读取"}
              </span>
              {payload && (
                <span className="sub">
                  前一交易日 {payload.previous_date || "待核"} ·
                  仅冻结样本，非全市场
                  {payload.universe?.omitted > 0 &&
                    " · 另有 " +
                      integer(payload.universe.omitted) +
                      " 只未纳入"}
                </span>
              )}
            </div>
            {payload && (
              <a className="btn small" href={stageHref(date, "0935")}>
                继续至 09:35 <ArrowRight size={15} />
              </a>
            )}
          </div>
          {payload ? (
            sample ? (
              <>
                <DeskAuctionOverview
                  sample={sample}
                  topics={directions}
                  eventGap={eventGap}
                  directionGap={directionGap}
                  quick={quick}
                  open={openCheck}
                  choose={(filter) => open("feedback", filter)}
                  showResponse={(response) =>
                    setTrail([{ panel: "resonance", response }])
                  }
                />
                <AuctionChecks checks={checks} open={openCheck} quick={quick} />
                <section className="card" data-desk-section="竞价名单">
                  <Head title="竞价名单">
                    <button
                      type="button"
                      className="link"
                      onClick={() => open("watch")}
                    >
                      竞价观察单 · {sample.rows.length} 只
                    </button>
                  </Head>
                  <DeskAuctionList
                    sample={sample}
                    topics={directions}
                    names={names}
                    mode="page"
                    onWatch={(filter) => open("watch", filter)}
                  />
                </section>
              </>
            ) : (
              <Note warm>
                本次竞价报价与冻结名单无法逐股核对，未重建样本。请重新读取状态。
              </Note>
            )
          ) : (
            <div className="card pad stack">
              <h3>
                {date || "今日"} ·{" "}
                {auctionStates[view?.state] || "正在读取竞价"}
              </h3>
              <p className="sub">{reason}</p>
              {view?.retention?.notice && <Note>{view.retention.notice}</Note>}
            </div>
          )}
          {/* The first snapshot changes the desk key. Wait for it before reading the other archive. */}
          {(!busy || !!view) && publishedDates?.includes(date) && (
            <AuctionHistory
              date={date}
              select={
                onStock
                  ? (symbol, rows) =>
                      onStock(
                        symbol,
                        createStockNavigation(rows, {
                          source: "market",
                          scopeKey: [date, "历史竞价", ...rows.map(id)].join(
                            "|",
                          ),
                          label: "历史竞价信号",
                          asOf: date,
                          maxChartDate: date,
                          observationDate: date,
                        }),
                      )
                  : undefined
              }
            />
          )}
        </div>
      </div>
      {status}
      {!payload && noData}
      <div className="ui-view mt">{actions}</div>
      {trail.map(({ panel, filter, response }, index) => {
        const isTop = index === trail.length - 1;
        const title =
          panel === "previous"
            ? "昨日复盘 → 今日竞价"
            : panel === "close"
              ? "事后对照 · 竞价到收盘"
              : panel === "benchmark"
                ? "来源短线基准"
                : panel === "discover"
                  ? "今日竞价发现"
                  : labels[panel];
        return (
          <Modal
            key={index + ":" + panel}
            title={title + " · " + date}
            onClose={back}
            escapeUnderStock
            wide={panel !== "discover" && panel !== "basis"}
            actions={
              index > 0 ? (
                <button type="button" className="btn small" onClick={back}>
                  返回上层
                </button>
              ) : null
            }
          >
            <div
              className={
                "modal-body" +
                ([
                  "feedback",
                  "low",
                  "directions",
                  "history",
                  "groups",
                  "resonance",
                  "watch",
                  "close",
                  "discover",
                ].includes(panel)
                  ? " desk-wide-list"
                  : "")
              }
            >
              {panel === "automation" ? (
                automation
              ) : !payload || !sample ? (
                <Note>所选日暂无匹配快照。</Note>
              ) : panel === "directions" ? (
                <AuctionBoardExplorer
                  result={topicResult}
                  date={date}
                  quotes={sample.rows}
                  onStock={singleStock}
                  chartDate={chartDate}
                />
              ) : panel === "history" ? (
                <AuctionDiscovery
                  date={date}
                  collecting={
                    view?.task?.status === "running" &&
                    view.task.parameters?.automation?.discovery?.version ===
                      "auction-discovery-v1"
                  }
                  active={active && isTop}
                  chartDate={chartDate}
                  onStock={singleStock}
                />
              ) : panel === "groups" ? (
                <CloseReview
                  date={date}
                  snapshot={snapshot}
                  names={names}
                  groups
                  topics={topicResult}
                  onStock={singleStock}
                  chartDate={chartDate}
                  active={isTop}
                />
              ) : (
                <div className="ui-view aq-dialog">
                  {panel === "feedback" ||
                  panel === "low" ||
                  panel === "watch" ? (
                    <DeskAuctionList
                      sample={sample}
                      topics={directions}
                      names={names}
                      mode={panel === "watch" ? "watch" : "feedback"}
                      initial={
                        filter ?? (panel === "low" ? { opening: "down" } : {})
                      }
                      gaps={!sample.levels ? eventGap : undefined}
                      onWatch={
                        panel === "watch"
                          ? undefined
                          : (next) => drill("watch", next)
                      }
                    />
                  ) : panel === "close" ? (
                    <CloseReview
                      date={date}
                      snapshot={snapshot}
                      names={names}
                      groups={false}
                      topics={topicResult}
                      chartDate={chartDate}
                      onStock={singleStock}
                      active={isTop}
                    />
                  ) : panel === "previous" ? (
                    <Prior payload={payload} names={names} />
                  ) : panel === "resonance" ? (
                    directions ? (
                      <DeskAuctionDirections
                        date={date}
                        previous={payload.previous_date}
                        initial={response}
                        topics={directions}
                        choose={(filter) => drill("feedback", filter)}
                      />
                    ) : (
                      directionGap
                    )
                  ) : panel === "discover" ? (
                    <Discovery date={date} snapshot={snapshot} names={names} />
                  ) : panel === "benchmark" ? (
                    <div className="stack">
                      <DataRows
                        rows={bench}
                        caption="来源短线基准"
                        related={names.related}
                        rowKey={id}
                        heads={["名称", "竞价涨幅", "标签"]}
                        sortRelated={names.topic}
                        initialOrder={{ column: 1, direction: "desc" }}
                        sortBy={[
                          (r) => r.name,
                          (r) => r.auction_pct,
                          (r) => noonLines(r.tags).join("、"),
                        ]}
                        cells={(r, _, sorted) => [
                          names.stock(r, sorted, "来源短线基准"),
                          <Change value={r.auction_pct} />,
                          noonLines(r.tags).join("、"),
                        ]}
                        empty={
                          <Note>
                            {payload.benchmark?.reason || "没有可用的来源基准"}
                          </Note>
                        }
                      />
                      <Note>
                        {payload.benchmark?.scope ||
                          "来源短线基准与本次冻结观察名单分开核对。"}
                      </Note>
                    </div>
                  ) : (
                    <div className="stack">
                      <dl className="dl">
                        <dt>前一交易日</dt>
                        <dd>{payload.previous_date || "待核"}</dd>
                        <dt>扶摇终态采集（北京）</dt>
                        <dd>
                          {noonClock(snapshot.collected_start_at)} —{" "}
                          {noonClock(snapshot.collected_end_at)}
                        </dd>
                        <dt>来源响应组装</dt>
                        <dd>
                          {noonClock(payload.quotes?.source_timestamp?.time)}
                        </dd>
                        <dt>留存时间</dt>
                        <dd>{noonClock(snapshot.recorded_at_ms)}</dd>
                        <dt>有效报价</dt>
                        <dd>
                          {sample.stats.count} / {sample.stats.total} 只
                        </dd>
                        <dt>有效金额</dt>
                        <dd>
                          {sample.amountCount} / {sample.stats.total} 只
                        </dd>
                        <dt>未纳入</dt>
                        <dd>{integer(payload.universe?.omitted)} 只</dd>
                        <dt>个股 K 线截止</dt>
                        <dd>{chartDate || "未核验到此前已发布收盘"}</dd>
                      </dl>
                      <h3>昨日梯队与开盘方向</h3>
                      <p>
                        按前一交易日核验的涨停板数分层，炸板、板高缺档、事件冲突与待核分列。板数不表示今日晋级。
                      </p>
                      <p>
                        用扶摇本次竞价相对来源前收的原始涨幅，正为高开，零为平开，负为低开。无价指缺报或价幅未通过核验，不推断停牌。均幅和中位数只计有效报价。
                      </p>
                      <p>
                        价、额为人民币元，量为手，量比为倍。仅加总量额核验通过的竞价成交额。响应组装和采集时间均为北京时间，不代表逐股成交时刻。
                      </p>
                      <h3>行业与题材的样本响应</h3>
                      <p>
                        按扶摇原档案的来源、类别和代码分组，成员日期不晚于前一交易日。组内代码去重，一股可属多组。≥
                        表示成员档案不全，只统计已确认的交集，不能外推板块指数。
                      </p>
                      <p>
                        至少 2
                        只高开且超过本组有效报价的一半记为成组高开。其后依次为多只高开未过半、仅一只高开、未见高开和报价待核。同类按高开家数、占比和中位涨幅降序。
                      </p>
                      <p>
                        首屏收起通用属性，行业和题材各优先显示
                        {quick ? "一" : "两"}
                        组，有单只高开时保留一组，再按顺序补到 {quick
                          ? 3
                          : 5}{" "}
                        组。方向与共振可看全部。前 20
                        共振沿用原算法，不参与上述分组。
                      </p>
                      {directions ? (
                        <p className="sub">{directions.view.reason}</p>
                      ) : (
                        directionGap
                      )}
                      {!sample.levels && eventGap}
                      <Note>
                        {payload.universe?.scope || summary.scope} {reason}
                      </Note>
                      {noonLines(payload.analysis).map((line, i) => (
                        <p key={i}>
                          <BriefText text={line} />
                        </p>
                      ))}
                      {gaps.map((g, i) => (
                        <Note warm key={i}>
                          {g}
                        </Note>
                      ))}
                      <p className="sub">{view?.retention?.notice}</p>
                      <p className="sub">
                        仅留存终态，无 09:20 至 09:24
                        挂单轨迹。未匹配量不用于推断净流入或封单方向。
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
            {["feedback", "low", "resonance", "discover", "close"].includes(
              panel,
            ) && (
              <div className="modal-footer">
                {["feedback", "low", "resonance"].includes(panel) && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => drill("basis")}
                  >
                    样本口径与来源
                  </button>
                )}
                {panel === "resonance" && directions && (
                  <button className="btn" onClick={() => drill("directions")}>
                    方向筛选与成员
                  </button>
                )}
                {panel === "discover" && (
                  <button className="btn" onClick={() => drill("history")}>
                    异动与历史轨迹
                  </button>
                )}
                {panel === "close" && (
                  <button className="btn" onClick={() => drill("groups")}>
                    按原关联方向核对
                  </button>
                )}
                {(panel === "feedback" || panel === "low") && (
                  <>
                    {!trail
                      .slice(0, index)
                      .some((r) => r.panel === "resonance") && (
                      <button
                        className="btn"
                        onClick={() => drill("resonance")}
                      >
                        看方向共振
                      </button>
                    )}
                    <button className="btn" onClick={() => drill("close")}>
                      盘后核对
                    </button>
                  </>
                )}
              </div>
            )}
          </Modal>
        );
      })}
    </>
  );
}
