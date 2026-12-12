import { useReviewMode } from "./reviewMode";
import RelatedTags from "./RelatedTags";
import { BriefText } from "../market/IntradayBriefCard";
/** 07-replay / 21-time — the original auction, with typed actions and dated packets. */
import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  ChevronDown,
  History,
  ListFilter,
  Sunrise,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { compactQuantity, integer, num } from "../../lib/format";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import { Loading, ErrorBox, Modal } from "../../components/UI";
import {
  auctionBackgroundTags,
  auctionNumber,
  auctionPreviousFocus,
  auctionStates,
} from "../market/auctionPresentation";
import { noonRows, noonLines, noonClock } from "../market/noonPresentation";
import {
  AUCTION_HEIGHT_OPTIONS,
  auctionHeightLabel,
  auctionHeightMatches,
  auctionPreviousHeight,
  type AuctionHeightKey,
} from "../market/auctionHeightPresentation";
import {
  auctionExplorerGroups,
  auctionGroupIdentity,
} from "../market/auctionExplorerPresentation";
import useAuctionCloseRefresh from "../market/useAuctionCloseRefresh";
import AuctionAssociationSummary from "../market/AuctionAssociationSummary";
import AuctionCloseGroups from "../market/AuctionCloseGroups";
import AuctionBoardExplorer from "../market/AuctionBoardExplorer";
import AuctionDiscovery from "../market/AuctionDiscovery";
import AuctionCopyText from "../market/AuctionCopyText";
import {
  auctionCloseFor,
  auctionEvents,
  auctionFeedbackRows,
  auctionStats,
} from "./auctionData";
import {
  BreadthBar,
  Change,
  DataRows,
  FindInput,
  Head,
  Metrics,
  Note,
  Paths,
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
type AuctionReading = { panel: Panel; relation?: string };
const checks = [
  ["feedback", labels.feedback, <ListFilter size={15} />],
  ["low", labels.low],
  ["previous", labels.previous],
  ["resonance", labels.resonance],
  ["discover", labels.discover],
  ["benchmark", labels.benchmark],
  ["close", labels.close, <History size={15} />],
] as const;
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
import { stockTopicSortKey } from "./useStockTopics";
import { orderRows, type Accessor, type TableOrder } from "./tableOrder";
type Names = {
  topic: (r: Row) => string | null;
  stock: (r: Row, order: readonly Row[], label?: string) => ReactNode;
  related: (r: Row) => ReactNode;
};

const byEvent = (r: Row) =>
  r.previous_state === "limit_up"
    ? (auctionPreviousHeight(r) ?? 1)
    : r.previous_state === "limit_break"
      ? 0
      : null;
const eventHeadValues: Accessor<Row>[] = [
  (r) => r.name,
  byEvent,
  (r) => r.pre_close_price,
  (r) => r.auction_price,
  (r) => r.auction_pct,
  (r) => r.auction_amount,
];
function useAuctionTable(
  rows: Row[],
  fields: Accessor<Row>[],
  names: Names,
  initial: number,
) {
  const [order, change] = useState<TableOrder>({
    column: initial,
    direction: "desc",
  });
  const sorted = orderRows(
    rows,
    order.column === -1 ? names.topic : fields[order.column],
    order.direction,
  );
  const onChange = (column: number, direction: TableOrder["direction"]) =>
    change({ column, direction });
  return {
    sorted,
    order,
    change,
    control: {
      sortBy: fields,
      sortControl: { ...order, onChange },
      sortRelated: names.topic,
    },
  };
}
const eventHeads = [
  "名称",
  "前日事件",
  "前收",
  "竞价价",
  "竞价涨幅",
  "竞价成交额",
];
const id = (r: Row) => r.instrument_id;
const applies = (rows: Row[], query: string) => {
  const match = makeFuzzyMatcher(query);
  return rows.filter((row) => match(row.name, row.instrument_id));
};
function eventCells(r: Row, name: ReactNode, showHeight = false) {
  const height = auctionHeightLabel(r)?.replace(/^昨日/, "");
  const event =
    r.previous_state === "limit_up"
      ? "涨停"
      : r.previous_state === "limit_break"
        ? "炸板"
        : "待核";
  const sealed = event === "涨停";
  const heightText = sealed ? height || "板高待核" : "—";
  return [
    name,
    <span
      className={
        "event-state" + (sealed ? " up" : event === "炸板" ? " broken" : "")
      }
    >
      {event}
      {!showHeight && sealed && " · " + heightText}
    </span>,
    ...(showHeight ? [heightText] : []),
    num(r.pre_close_price),
    num(r.auction_price),
    <Change value={r.auction_pct} />,
    compactQuantity(r.auction_amount),
  ];
}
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
function Feedback({
  rows,
  packet,
  topics,
  relation,
  names,
  low,
}: {
  rows: Row[];
  packet: Packet;
  topics: Packet;
  relation: string;
  names: Names;
  low: boolean;
}) {
  const [by, setBy] = useState(low ? "low" : "all");
  const [height, setHeight] = useState<AuctionHeightKey>("all");
  const [topic, setTopic] = useState(relation);
  const [query, search] = useState("");
  const groupList = noonRows(packet.data?.groups);
  const section = groupList.find((g) => g.key === by);
  const groups = noonRows(topics.data?.groups);
  const selected = groups.find((g) => auctionGroupIdentity(g) === topic);
  const ids = new Set<string>(selected?.instrument_ids ?? []);
  const selectedRows = auctionFeedbackRows(section, rows).filter(
    (r) =>
      (!topic || ids.has(r.instrument_id)) &&
      auctionHeightMatches(r, height) &&
      (by !== "low" ||
        (r.state === "observed" && (auctionNumber(r.auction_pct) ?? 0) < 0)),
  );
  const searched = applies(selectedRows, query);
  const {
    sorted: matches,
    control,
    change,
  } = useAuctionTable(
    searched,
    [
      (r) => r.name,
      (r) =>
        r.previous_state === "limit_up"
          ? "涨停"
          : r.previous_state === "limit_break"
            ? "炸板"
            : null,
      auctionPreviousHeight,
      ...eventHeadValues.slice(2),
    ],
    names,
    5,
  );
  const stats = auctionStats(selectedRows);
  const clear = () => {
    setBy("all");
    setHeight("all");
    setTopic("");
    search("");
    change({ column: 5, direction: "desc" });
  };
  if (!packet.data) return <Pending packet={packet} />;
  const choices: Record<string, string> = {
    limit_up_open: "涨停开参考",
    repair: "炸板后高开",
    weaken: "涨停后低开",
    continuation: "涨停后高开",
    weak_continuation: "炸板后低开",
    flat_limit_up: "涨停后平开",
    flat_limit_break: "炸板后平开",
    event_conflict: "事件冲突",
    unknown_quote: "未知报价",
    unknown_event: "前日事件未知",
  };
  return (
    <div className="stack desk-auction-feedback">
      <div className="spread">
        <h3>竞价分组 · 完整冻结名单</h3>
        <button className="btn small" onClick={clear}>
          清除条件
        </button>
      </div>
      <div className="wrap">
        <button
          className={"pill " + (by === "low" ? "on" : "")}
          aria-pressed={by === "low"}
          onClick={() => setBy(by === "low" ? "all" : "low")}
        >
          仅低开
        </button>
        {groupList
          .filter((g) => g.count > 0)
          .map((g) => (
            <button
              type="button"
              key={g.key}
              className={"pill " + (by === g.key ? "on" : "")}
              aria-pressed={by === g.key}
              onClick={() => setBy(by === g.key ? "all" : g.key)}
            >
              {choices[g.key] || g.title}　{integer(g.count)} 只
            </button>
          ))}
      </div>
      <div className="wrap">
        <Seg
          label="昨日板高"
          items={AUCTION_HEIGHT_OPTIONS.map((i) => [i.key, i.label] as const)}
          value={height}
          onChange={setHeight}
        />
        <select
          aria-label="仅看一个行业或概念"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">所有行业与概念</option>
          {groups.map((g) => (
            <option
              key={auctionGroupIdentity(g)}
              value={auctionGroupIdentity(g)}
            >
              {g.name} · {g.sample_count} 只
            </option>
          ))}
        </select>
      </div>
      {topics.error && (
        <ErrorBox message={topics.error} retry={topics.reload} />
      )}
      {section && (
        <Note>{section.interpretation || section.reason || section.title}</Note>
      )}
      <div className="spread">
        <h3>冻结名单明细 · {selectedRows.length} 只</h3>
        <span className="sub">
          有效 {stats.count} 只　均幅 <Change value={stats.avg} />
          　中位 <Change value={stats.median} />
        </span>
      </div>
      <div className="toolbar">
        <FindInput
          label="搜索当前竞价分组"
          placeholder="名称、代码或拼音"
          value={query}
          change={search}
        />
        {query && <span className="sub">匹配 {matches.length} 只</span>}
        {matches.length > 0 && (
          <AuctionCopyText
            label="复制当前竞价分组"
            visibleLabel="复制名单"
            text={matches.map((r) => r.name + " " + r.instrument_id).join("\n")}
          />
        )}
      </div>
      <DataRows
        key={JSON.stringify([by, height, topic, query])}
        {...control}
        rows={matches}
        caption="竞价反馈"
        related={names.related}
        heads={["股票", "昨日事件", "昨日板高", ...eventHeads.slice(2)]}
        cells={(r) => eventCells(r, names.stock(r, matches, "竞价反馈"), true)}
        rowKey={id}
        size={9}
        reset={clear}
      />
      <Note>
        分组数量按原快照。涨停开仅供对照，不能据此确定全天板型。
        {noonLines(packet.data?.gaps).join(" ")}
      </Note>
    </div>
  );
}

function Resonance({
  date,
  rows,
  topics,
  choose,
}: {
  date: string;
  rows: Row[];
  topics: Packet;
  choose: (key: string) => void;
}) {
  const [kind, setKind] = useState("all"),
    [query, search] = useState("");
  const result = useApi<Row>("/market/auction/resonance?date=" + date);
  const match = makeFuzzyMatcher(query);
  const groups = auctionExplorerGroups(topics.data, result.data, date, rows)
    .filter(
      (r) => (kind === "all" || r.kind === kind) && match(r.name, r.topic_code),
    )
    .sort((a, b) => b.sample_count - a.sample_count);
  if (!topics.data) return <Pending packet={topics} />;
  return (
    <div className="stack">
      <div className="spread toolbar">
        <Seg
          label="方向类型"
          items={[
            ["all", "全部"],
            ["concept", "概念"],
            ["industry", "行业"],
          ]}
          value={kind}
          onChange={setKind}
        />
        <FindInput label="搜索关联方向" value={query} change={search} />
        <span className="tag">{integer(groups.length)} 个方向</span>
      </div>
      {result.error && (
        <ErrorBox message={result.error} retry={result.reload} />
      )}
      <DataRows
        key={query + kind}
        rows={groups}
        caption="竞价方向关联"
        initialOrder={{ column: 1, direction: "desc" }}
        sortBy={[
          (r) => r.name,
          (r) => r.sample_count,
          (r) => r.valid_count,
          (r) => r.resonance?.up_count,
          (r) => r.average_auction_pct,
          (r) => r.median_auction_pct,
          (r) => r.members_observed_date,
        ]}
        heads={[
          "分类",
          "冻结关联",
          "有效",
          "高开",
          "平均涨幅",
          "中位数",
          "成员采集日",
        ]}
        cells={(r) => [
          <button
            className="link ink"
            onClick={() => choose(auctionGroupIdentity(r))}
          >
            {r.name}
            <ArrowUpRight size={13} />
          </button>,
          integer(r.sample_count),
          integer(r.valid_count),
          integer(r.resonance?.up_count),
          <Change value={r.average_auction_pct} />,
          <Change value={r.median_auction_pct} />,
          r.members_observed_date,
        ]}
        rowKey={auctionGroupIdentity}
        size={9}
        reset={() => {
          setKind("all");
          search("");
        }}
      />
      <Note>点名称继续按板高交叉筛选。{topics.data.scope}</Note>
    </div>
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

function ObservationList({
  rows,
  names,
  topics,
}: {
  rows: Row[];
  names: Names;
  topics: Packet;
}) {
  const [query, search] = useState("");
  const [height, setHeight] = useState<AuctionHeightKey>("all"),
    [topic, setTopic] = useState("");
  const groups = noonRows(topics.data?.groups);
  const group = groups.find((g) => auctionGroupIdentity(g) === topic);
  const selected = new Set<string>(group?.instrument_ids || []);
  const keep = applies(rows, query).filter(
    (row) =>
      (!topic || selected.has(id(row))) && auctionHeightMatches(row, height),
  );
  const fields = [
    ["previous_board_count", "昨日板高"],
    ["auction_price", "竞价价"],
    ["auction_pct", "竞价涨幅"],
    ["auction_amount", "竞价额"],
    ["auction_volume", "成交量（手）"],
    ["auction_volume_ratio", "来源量比"],
    ["auction_yesterday_ratio_pct", "占昨日量"],
    ["auction_turnover_pct", "竞价换手"],
  ];
  const { sorted: filtered, control } = useAuctionTable(
    keep,
    [
      (r) => r.name,
      auctionPreviousHeight,
      ...fields.slice(1).map(
        ([key]) =>
          (r: Row) =>
            r[key],
      ),
      (r) =>
        auctionBackgroundTags(r.reasons)
          .map((x) => x.label)
          .join("、"),
      (r) => r.reason || r.unit_check?.reason || r.state,
    ],
    names,
    3,
  );
  return (
    <div className="stack">
      <div className="spread toolbar">
        <FindInput label="搜索竞价观察单" value={query} change={search} />
        <span className="sub">
          {filtered.length} / {rows.length} 只
        </span>
        <AuctionCopyText
          label="复制竞价观察单"
          visibleLabel="复制名单"
          text={filtered.map((r) => r.name + " " + id(r)).join("\n")}
        />
      </div>
      <div className="wrap">
        <Seg
          label="昨日板高"
          items={AUCTION_HEIGHT_OPTIONS.map((o) => [o.key, o.label] as const)}
          value={height}
          onChange={setHeight}
        />
        <select
          aria-label="关联行业概念"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">全部行业与概念</option>
          {groups.map((g) => (
            <option
              value={auctionGroupIdentity(g)}
              key={auctionGroupIdentity(g)}
            >
              {g.name}
            </option>
          ))}
        </select>
      </div>
      <DataRows
        key={query + height + topic}
        {...control}
        align={{ 9: "left", 10: "left" }}
        rows={filtered}
        caption="竞价观察单"
        related={names.related}
        heads={[
          "股票",
          ...fields.map(([, label]) => label),
          "入选依据",
          "核验说明",
        ]}
        cells={(r) => [
          names.stock(r, filtered, "竞价观察单"),
          auctionHeightLabel(r) || r.event || "—",
          num(r.auction_price),
          <Change value={r.auction_pct} />,
          compactQuantity(r.auction_amount),
          integer(r.auction_volume),
          num(r.auction_volume_ratio),
          ...[r.auction_yesterday_ratio_pct, r.auction_turnover_pct].map((n) =>
            n == null ? "—" : num(n) + "%",
          ),
          <div className="ui-wrap">
            {auctionBackgroundTags(r.reasons)
              .map((x) => x.label)
              .join("、") || "—"}
          </div>,
          <div className="ui-wrap">
            {r.reason ||
              r.unit_check?.reason ||
              (r.state === "observed" ? "已有报价" : "报价待核")}
          </div>,
        ]}
        rowKey={id}
        size={12}
        reset={() => {
          search("");
          setHeight("all");
          setTopic("");
        }}
      />
    </div>
  );
}

export default function DeskAuction({
  date,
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
  chartDate,
}: Props) {
  const { quick } = useReviewMode();
  const [trail, setTrail] = useState<AuctionReading[]>([]);
  const [group, filter] = useState("all"),
    [query, search] = useState("");

  const open = (panel: Panel) => setTrail([{ panel }]);
  const drill = (panel: Panel, relation?: string) =>
    setTrail((s) => [...s, { panel, relation }]);
  const back = () => setTrail((s) => s.slice(0, -1));
  const packet = useApi<Row>(
    payload ? "/market/auction/feedback?date=" + date : null,
  );
  const feedback =
    packet.data?.version === "auction-feedback-v1" &&
    packet.data.date === date &&
    payload &&
    packet.data.previous_date === payload.previous_date
      ? packet.data
      : null;
  const topics = useApi<Row>(
    payload ? "/market/auction/topic-summary?date=" + date : null,
  );
  const topicResult = {
    ...topics,
    data:
      topics.data?.date === date &&
      topics.data.version === "auction-topic-summary-v1" &&
      (!payload?.market_context?.source_snapshot_id ||
        topics.data.source_snapshot_id ===
          payload.market_context.source_snapshot_id)
        ? topics.data
        : null,
  };
  const summary = payload?.quotes?.summary || {};
  const snapshot = view?.snapshot;
  const auction = payload ? auctionEvents(payload, rows, feedback) : null;
  const byId = new Map(auction?.map((r) => [id(r), r]));
  const frozen = rows.map((r) => byId.get(id(r)) ?? r);
  const shown = applies(auction ?? [], query).filter(
    (r) => group === "all" || r.previous_state === group,
  );
  const bench = noonRows(payload?.benchmark?.items);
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
        onClick={() =>
          onStock?.(
            id(row),
            createStockNavigation(order, {
              source: "market",
              scopeKey: [date, label, group, query].join("|"),
              label,
              asOf: chartDate,
              observationDate: date === chartDate ? undefined : date,
            }),
          )
        }
      >
        {row.name || id(row)}
        <small>{id(row)}</small>
      </button>
    ),
    related: (row) => (
      <RelatedTags
        row={topicResult.data?.stock_classifications?.[id(row)]}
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
    ]),
  ];
  const actions = (
    <div className="desk-admin-foot">
      <span>
        {date}　
        {payload ? "前一交易日 " + (payload.previous_date || "待核") : ""}
      </span>
      {view?.today && (
        <button
          onClick={() => onDate(view.today)}
          disabled={date === view.today}
        >
          今天
        </button>
      )}
      <button type="button" onClick={reload} disabled={busy}>
        <RefreshCw size={13} /> 读取状态
      </button>
      {payload && !quick && (
        <button type="button" onClick={() => open("basis")}>
          样本口径与来源
        </button>
      )}
      <button type="button" onClick={() => open("automation")}>
        自动采集
      </button>
    </div>
  );
  return (
    <>
      <div className="ui-view" data-ui-page="auction">
        <div className="stack">
          <div className="spread">
            <div className="row wrap">
              <h2>开盘集合竞价</h2>
              <span className="tag amber">
                {payload
                  ? "终态 · " +
                    (snapshot.collected_end_at?.slice(11, 19) || "时间待核")
                  : auctionStates[view?.state] || "正在读取"}
              </span>
            </div>
            {payload && (
              <span className="sub">
                冻结样本 {integer(summary.requested)} 只 · 与全市场分开看
              </span>
            )}
          </div>
          {payload ? (
            <>
              {quick ? (
                <>
                  <section
                    className="card desk-quick-line"
                    data-desk-section="竞价样本"
                  >
                    <span>
                      可比报价{" "}
                      <b>
                        {integer(summary.valid)} / {integer(summary.requested)}
                      </b>
                      只
                    </span>
                    <span>
                      上涨 <b className="up">{integer(summary.up)}</b>
                    </span>
                    <span>
                      下跌 <b className="dn">{integer(summary.down)}</b>
                    </span>
                    <span>
                      中位涨幅{" "}
                      <b>
                        <Change value={summary.median_pct} />
                      </b>
                    </span>
                    <span>
                      竞价成交额 <b>{compactQuantity(summary.amount)}</b>
                      {summary.amount_valid !== summary.valid
                        ? "有效 " + integer(summary.amount_valid) + " 只"
                        : null}
                    </span>
                    <button
                      type="button"
                      className="link"
                      onClick={() => open("basis")}
                    >
                      样本口径与来源
                    </button>
                  </section>
                  <nav className="desk-quick-actions" aria-label="竞价核对">
                    <button
                      className="btn small"
                      onClick={() => open("feedback")}
                    >
                      <ListFilter size={15} />
                      板高与反馈
                    </button>
                    <button
                      className="btn small"
                      onClick={() => open("resonance")}
                    >
                      方向与共振
                    </button>
                    <details className="desk-review-fold">
                      <summary>
                        更多核对
                        <ChevronDown size={14} />
                      </summary>
                      <div className="wrap">
                        {checks
                          .filter(
                            ([k]) => k !== "feedback" && k !== "resonance",
                          )
                          .map(([k, t]) => (
                            <button
                              className="btn small"
                              type="button"
                              onClick={() => open(k)}
                              key={k}
                            >
                              {t}
                            </button>
                          ))}
                      </div>
                    </details>
                    <a
                      className="btn small desk-advance"
                      href={stageHref(date, "0935")}
                    >
                      继续至 09:35 <ArrowRight size={15} />
                    </a>
                  </nav>
                </>
              ) : (
                <>
                  <div className="leadgrid">
                    <section className="card" data-desk-section="竞价样本">
                      <Head title="竞价样本">
                        <button
                          type="button"
                          className="tag"
                          onClick={() => open("basis")}
                        >
                          {summary.valid > 0 &&
                          summary.valid === summary.requested
                            ? "报价完整"
                            : "报价 " +
                              integer(summary.valid) +
                              " / " +
                              integer(summary.requested)}
                        </button>
                      </Head>
                      <Metrics
                        rows={[
                          ["可比报价", integer(summary.valid) + " 只"],
                          ["涨幅中位数", <Change value={summary.median_pct} />],
                          [
                            "成交额",
                            compactQuantity(summary.amount),
                            summary.amount_valid !== summary.valid
                              ? "金额有效 " +
                                integer(summary.amount_valid) +
                                " 只"
                              : null,
                          ],
                        ]}
                      />
                      <div className="pad">
                        <BreadthBar counts={summary} />
                      </div>
                    </section>
                    <section className="card pad stack">
                      <span className="symbol sun">
                        <Sunrise size={23} />
                      </span>
                      <h2>先看前日事件</h2>
                      <p className="sub">
                        {auction
                          ? "下表只列前一交易日有涨停或炸板证据的 " +
                            auction.length +
                            " 只股票。其余关注项可在竞价观察单中查看。"
                          : packet.loading
                            ? "正在核对前一交易日的涨停与炸板证据。"
                            : "严格前日事件未核验，冻结报价仍可在竞价观察单查看。"}
                      </p>
                      <div className="wrap">
                        <a className="btn solid" href={stageHref(date, "0935")}>
                          继续至 09:35 <ArrowRight size={15} />
                        </a>
                      </div>
                    </section>
                  </div>
                  <Paths items={checks} label="终态核对" open={open} />
                </>
              )}
              <section className="card" data-desk-section="前日事件股">
                <Head title="前日事件股" />
                <div className="toolbar">
                  <Seg
                    label="筛选范围"
                    items={[
                      ["all", "全部"],
                      ["limit_up", "前日涨停"],
                      ["limit_break", "前日炸板"],
                    ]}
                    value={group}
                    onChange={filter}
                  />
                  <FindInput value={query} change={search} />
                </div>
                {auction ? (
                  <DataRows
                    key={query + group}
                    initialOrder={{ column: 4, direction: "desc" }}
                    sortRelated={names.topic}
                    sortBy={eventHeadValues}
                    caption="竞价前日事件股"
                    related={names.related}
                    heads={eventHeads}
                    rows={shown}
                    cells={(r, _, sorted) =>
                      eventCells(r, names.stock(r, sorted))
                    }
                    rowKey={id}
                    size={8}
                    reset={() => {
                      filter("all");
                      search("");
                    }}
                    empty={
                      !auction.length ? (
                        <Note warm>
                          本次冻结名单没有可核对的前日事件。
                          {noonLines(feedback?.gaps).join(" ")}
                        </Note>
                      ) : undefined
                    }
                  />
                ) : (
                  <Pending
                    packet={packet}
                    retryText="前日事件未能与冻结名单一一核对，未使用其他日期替代。"
                  />
                )}
                <div className="footnote spread">
                  仅使用本次竞价终态的已知报价，时间为北京时间。
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => open("watch")}
                  >
                    竞价观察单　{rows.length} 只
                  </button>
                </div>
              </section>
            </>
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
        </div>
      </div>
      {status}
      {!payload && noData}
      <div className="ui-view mt">{actions}</div>
      {trail.map(({ panel, relation }, index) => {
        const isTop = index === trail.length - 1;
        const title =
          panel === "feedback" || panel === "low"
            ? "昨日重点反馈"
            : panel === "previous"
              ? "昨日复盘 → 今日竞价"
              : panel === "resonance"
                ? "板块与个股"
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
              ) : !payload ? (
                <Note>所选日暂无匹配快照。</Note>
              ) : panel === "directions" ? (
                <AuctionBoardExplorer
                  result={topicResult}
                  date={date}
                  quotes={rows}
                  onStock={onStock}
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
                  onStock={onStock}
                />
              ) : panel === "groups" ? (
                <CloseReview
                  date={date}
                  snapshot={snapshot}
                  names={names}
                  groups
                  topics={topicResult}
                  onStock={onStock}
                  chartDate={chartDate}
                  active={isTop}
                />
              ) : (
                <div className="ui-view">
                  {panel === "feedback" || panel === "low" ? (
                    <Feedback
                      rows={frozen}
                      packet={{ ...packet, data: feedback }}
                      topics={topicResult}
                      relation={relation || ""}
                      names={names}
                      low={panel === "low"}
                    />
                  ) : panel === "close" ? (
                    <CloseReview
                      date={date}
                      snapshot={snapshot}
                      names={names}
                      groups={false}
                      topics={topicResult}
                      chartDate={chartDate}
                      onStock={onStock}
                      active={isTop}
                    />
                  ) : panel === "watch" ? (
                    <ObservationList
                      rows={frozen}
                      names={names}
                      topics={topicResult}
                    />
                  ) : panel === "previous" ? (
                    <Prior payload={payload} names={names} />
                  ) : panel === "resonance" ? (
                    <Resonance
                      date={date}
                      rows={rows}
                      topics={topicResult}
                      choose={(key) => drill("feedback", key)}
                    />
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
                        <dt>采集区间</dt>
                        <dd>
                          {noonClock(snapshot.collected_start_at)} —{" "}
                          {noonClock(snapshot.collected_end_at)}
                        </dd>
                        <dt>留存时间</dt>
                        <dd>{noonClock(snapshot.recorded_at_ms)}</dd>
                        <dt>有效报价</dt>
                        <dd>
                          {integer(summary.valid)} /{" "}
                          {integer(summary.requested)} 只
                        </dd>
                        <dt>有效金额</dt>
                        <dd>{integer(summary.amount_valid)} 只</dd>
                        <dt>未纳入</dt>
                        <dd>{integer(payload.universe?.omitted)} 只</dd>
                      </dl>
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
                {panel === "resonance" && (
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
                    <button
                      className="btn primary"
                      onClick={() => drill("close")}
                    >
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
