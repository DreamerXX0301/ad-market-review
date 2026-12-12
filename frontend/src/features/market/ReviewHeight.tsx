import { useId, useState } from "react";
import {
  ArrowUpRight,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  CornerDownRight,
  Layers3,
} from "lucide-react";
import SealedBoardBadge from "../../components/SealedBoardBadge";
import type { Position } from "./ReviewFocus";
import type { StockProps } from "./ReviewStock";
import { responseLabels } from "./mainlineResponse";
import "./ReviewHeight.css";

type Point = {
  date: string;
  slot: string;
  snapshot_id: string;
  observed_at?: string | null;
  available_at?: string | null;
};
type Stock = {
  instrument_id: string;
  name: string;
  change_pct: number | null;
  core: boolean;
  leader: boolean;
  independent: boolean;
  first_time: string | null;
  limit_time: string | null;
};
type Level = { height: number; count: number; stocks: Stock[] };
export type BoardStructure = {
  highest: number | null;
  sealed: number;
  first: number;
  second: number;
  third: number;
  top_count: number;
  independent_top: number;
  timing: { at: string; before: number; after: number; unknown: number } | null;
};

// 三板是复核节点。成员层级、时间先后都不足以确认带动。
export function BoardCheck({
  value,
  intraday,
}: {
  value?: BoardStructure | null;
  intraday: boolean;
}) {
  if (!value)
    return (
      <div className="board-check">
        <strong>结构待核</strong> 缺完整封板或板数证据
      </div>
    );
  const {
    highest,
    sealed,
    first,
    second,
    third,
    top_count,
    independent_top,
    timing,
  } = value;
  const high = highest ?? 0;
  const stage =
    high < 2
      ? "量价观察"
      : high === 2
        ? "二板观察"
        : high === 3
          ? "三板复核"
          : "高度跟踪";
  return (
    <div className="board-check">
      <strong data-height={high >= 3 ? "high" : "early"}>{stage}</strong>
      {sealed === 0 ? (
        <span>尚无封板</span>
      ) : (
        <>
          <span>
            {intraday ? "暂封" : "涨停"} {sealed} 只
          </span>
          <span>
            首板 {first} · 二板 {second} · 三板 {third}
          </span>
          {high > 3 && (
            <span>四板及以上 {sealed - first - second - third}</span>
          )}
          {high > 1 && (
            <span>
              最高 {high} 板{top_count > 1 && "并列 " + top_count + " 只"}
            </span>
          )}
          {high >= 2 && !independent_top && (
            <span className="height-uncertain">最高板未计入独立响应</span>
          )}
          {high >= 3 &&
            top_count === 1 &&
            sealed > 1 &&
            (timing ? (
              <span>
                高标 {timing.at} 首封 · 其余首封更早 {timing.before} 只、更晚{" "}
                {timing.after} 只
                {timing.unknown > 0 && "、先后待核 " + timing.unknown + " 只"}
              </span>
            ) : (
              <span>首封先后待核</span>
            ))}
          {high >= 2 && sealed === 1 && <span>暂无其他封板</span>}
        </>
      )}
    </div>
  );
}

type Group = {
  board_structure?: BoardStructure | null;
  state: "available" | "partial" | "unknown";
  reason: string | null;
  topic: {
    key: string;
    name: string;
    kind: string;
    source: string;
    membership_date: string;
    historical_membership: boolean;
  } | null;
  round_id: string | null;
  highest: number | null;
  sealed_count: number | null;
  unknown_count: number | null;
  levels: Level[];
  unranked?: Stock[];
};
type Direction = Group & { broader?: Group | null };
export type FrozenTopic = {
  key: string;
  kind: string;
  code: string;
  name: string;
  source: string;
  membership_date: string;
  historical_membership: boolean;
};
export type ReviewHeightData = {
  point: Point;
  frozen_topics?: (FrozenTopic & { symbols: string[] })[];
  market: Group;
  primary: Direction | null;
  challenger: Direction | null;
};
type Actions = Pick<StockProps, "onStock">;

export function boundHeight(data: ReviewHeightData | undefined, point: Point) {
  const at = data?.point;
  return at &&
    at.date === point.date &&
    at.slot === point.slot &&
    at.snapshot_id === point.snapshot_id &&
    (!point.observed_at || at.observed_at === point.observed_at) &&
    at.available_at === point.available_at
    ? data
    : undefined;
}

function complete(group: Group) {
  return (
    group.state === "available" &&
    group.unknown_count === 0 &&
    group.sealed_count ===
      group.levels.reduce((total, level) => total + level.count, 0)
  );
}

// Gaps are meaningful only between two observed levels in a fully covered pool.
function gap(group: Group) {
  if (!complete(group)) return null;
  const levels = group.levels;
  const i = levels.findIndex(
    (tier, index) => index > 0 && levels[index - 1].height - tier.height > 1,
  );
  if (i < 1) return null;
  const high = levels[i - 1].height - 1,
    low = levels[i].height + 1;
  return (high === low ? low : low + "–" + high) + "板空缺";
}

function Name({ stock, onStock }: Actions & { stock: Stock }) {
  const title = stock.name || stock.instrument_id;
  return onStock ? (
    <button
      className="height-stock"
      type="button"
      onClick={() => onStock(stock.instrument_id)}
      title={stock.instrument_id}
    >
      {title}
      <ArrowUpRight size={12} aria-hidden />
    </button>
  ) : (
    <strong className="height-stock">{title}</strong>
  );
}

function Role({ stock }: { stock: Stock }) {
  if (!stock.independent) {
    return <span className="height-unconfirmed">未计入独立响应</span>;
  }
  if (!stock.leader && !stock.core) return null;
  return (
    <span className="height-role">
      {[stock.core && "跟踪股", stock.leader && responseLabels.leader]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

function HeightSummary({
  group,
  market,
  onStock,
}: Actions & { group: Group; market?: boolean }) {
  const first = group.levels[0];
  const exact = complete(group);
  if (!first)
    return (
      <span>{exact && group.sealed_count === 0 ? "无封板" : "高度待核"}</span>
    );
  if (first.height === 1 && exact)
    return (
      <span>
        仅首板 <b>{first.count}</b> 只
      </span>
    );
  const levels = market
    ? group.levels
        .filter((level) => level.height > 1 || level === first)
        .slice(0, 3)
    : [first];
  return (
    <>
      {!exact && <span className="height-uncertain">已核下限</span>}
      {levels.map((level) => {
        const stocks = level.stocks.slice(0, market ? 3 : 2);
        return (
          <span className="height-tier" key={level.height}>
            <SealedBoardBadge count={level.height} />
            {stocks.map((stock) => (
              <span className="height-example" key={stock.instrument_id}>
                <Name stock={stock} onStock={onStock} />
                {!market && <Role stock={stock} />}
              </span>
            ))}
            {level.count > 1 && (
              <span>
                {exact && level === first ? "并列" : "共"} {level.count} 只
              </span>
            )}
          </span>
        );
      })}
    </>
  );
}

function Ladder({ group, onStock }: Actions & { group: Group }) {
  const topic = group.topic;
  const missing = gap(group);
  return (
    <section
      className="height-ladder"
      aria-label={(topic?.name ?? "市场") + "封板梯队"}
    >
      <header>
        <strong>{topic?.name ?? "市场 · 含 ST"}</strong>
        {group.sealed_count != null && (
          <span>
            {group.unknown_count == null ? "已核封板至少" : "封板"}{" "}
            {group.sealed_count} 只
          </span>
        )}
        {missing && <span className="height-gap">{missing}</span>}
        {topic && (
          <span>
            {topic.historical_membership ? "历史成员" : "冻结成员"}{" "}
            {topic.membership_date}
          </span>
        )}
      </header>
      {group.levels.map((level) => (
        <div className="height-level" key={level.height}>
          <div>
            <SealedBoardBadge count={level.height} />
            <span>{level.count} 只</span>
          </div>
          <div className="height-examples">
            {level.stocks.map((stock) => (
              <div key={stock.instrument_id}>
                <Name stock={stock} onStock={onStock} />
                {topic && <Role stock={stock} />}
                {stock.first_time ? (
                  <span>{stock.first_time} 首封</span>
                ) : (
                  stock.limit_time && <span>{stock.limit_time} 涨停</span>
                )}
                {stock.change_pct != null && (
                  <b data-sign={Math.sign(stock.change_pct)}>
                    {stock.change_pct > 0 ? "+" : ""}
                    {stock.change_pct.toFixed(2)}%
                  </b>
                )}
              </div>
            ))}
            {level.count > level.stocks.length && (
              <span>另有 {level.count - level.stocks.length} 只</span>
            )}
          </div>
        </div>
      ))}
      {group.reason && <p className="height-uncertain">{group.reason}</p>}
      {group.unknown_count != null && group.unknown_count > 0 && (
        <p>其中 {group.unknown_count} 只封板股的连板数待核。</p>
      )}
    </section>
  );
}

function HeightPanel({
  group,
  broader,
  onStock,
  intraday,
}: Actions & { group: Group; broader?: Group; intraday: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const market = !group.topic;
  const title = market
    ? intraday
      ? "盘中市场高度"
      : "收盘市场高度"
    : "成员高度";
  const Icon = market ? ChartNoAxesColumnIncreasing : Layers3;
  const extra = broader?.levels[0];
  const relatedGap = broader && gap(broader);
  const showRelated =
    extra &&
    extra.height > 1 &&
    (extra.height > (group.highest ?? 0) ||
      (extra.height === group.highest &&
        extra.count > (group.levels[0]?.count ?? 0)));
  return (
    <div
      className={
        "review-height " + (market ? "height-market" : "height-direction")
      }
    >
      <div className="height-summary">
        <div className="height-strip">
          <strong className="height-title">
            <Icon size={16} aria-hidden />
            {title}
          </strong>
          <HeightSummary group={group} market={market} onStock={onStock} />
        </div>
        <button
          className="height-toggle"
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          aria-label={(group.topic?.name ?? "市场") + "封板梯队"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : "梯队"} <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      {!market && (
        <BoardCheck
          value={complete(group) ? group.board_structure : null}
          intraday={intraday}
        />
      )}
      {showRelated && (
        <div className="height-related">
          <span>
            <CornerDownRight size={14} aria-hidden />
            相关行业
          </span>
          <strong
            title={
              "冻结成员 " + broader.topic?.membership_date + " · 含本方向成员"
            }
          >
            {broader.topic?.name}
          </strong>
          <HeightSummary group={broader} onStock={onStock} />
          {relatedGap && <span className="height-gap">{relatedGap}</span>}
        </div>
      )}
      <div className="height-body" id={id} hidden={!expanded}>
        {expanded && (
          <>
            <Ladder group={group} onStock={onStock} />
            {broader && <Ladder group={broader} onStock={onStock} />}
            <p>
              {market
                ? "按所选档涨停池统计，含 ST。"
                : "按各自成员统计封板，与独立响应分开计算。"}
              {broader &&
                "相关行业的冻结名单包含本方向全部成员，两个范围有重叠。"}
              {intraday && "盘中封板仍可能打开。"}
              明细按本档可核名单列示。首封先后只对照本方向仍封板的成员，同分钟不分先后。
              三板时重点复核同高度竞争、低位接力和分歧。先封不能证明带动。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export function MarketHeight({
  data,
  point,
  onStock,
}: Actions & { data: ReviewHeightData; point: Point }) {
  if (!data.market || data.market.topic) return null;
  return (
    <HeightPanel
      key={point.snapshot_id}
      group={data.market}
      intraday={point.slot !== "close"}
      onStock={onStock}
    />
  );
}

export function DirectionHeight({
  group,
  point,
  row,
  onStock,
}: Actions & {
  group: Direction | null | undefined;
  point: Point;
  row: Position;
}) {
  if (
    !group ||
    !group.topic ||
    group.topic.key !== row.topic.key ||
    group.round_id !== row.round_id
  )
    return <BoardCheck intraday={point.slot !== "close"} />;
  const topic = group.topic,
    other = group.broader;
  const broader =
    other?.topic &&
    topic.kind === "industry" &&
    other.topic.kind === "industry" &&
    other.topic.key !== topic.key &&
    other.topic.source === topic.source &&
    other.topic.membership_date === topic.membership_date
      ? other
      : undefined;
  return (
    <HeightPanel
      key={point.snapshot_id + row.round_id}
      group={group}
      broader={broader}
      intraday={point.slot !== "close"}
      onStock={onStock}
    />
  );
}
