import type { ReviewLedgerData } from "./ReviewLedger";
import { isCalendarDate } from "../../components/marketDate";
import {
  Clock3,
  Crosshair,
  History,
  Swords,
  TriangleAlert,
} from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import {
  boundHeight,
  MarketHeight,
  DirectionHeight,
  type FrozenTopic,
  type ReviewHeightData,
} from "./ReviewHeight";
import { responseLabels } from "./mainlineResponse";
import "./ReviewFocus.css";

type Point = {
  date: string;
  slot: string;
  snapshot_id: string;
  available_at: string;
};
type Identity = {
  topic: { key: string; name: string; kind: string; code: string };
  round_id: string;
};
type Metrics = Identity & {
  phase: string;
  second_wave: boolean;
  confirmed_at: Point;
  independent_count: number;
  coverage: [number, number];
  median_excess: number;
  breadth_excess: number;
};
type Previous = Metrics & {
  outcome: string;
  reason: string;
  current_count: number | null;
  current_median_excess: number | null;
  repeated_count: number | null;
};
type Role = {
  instrument_id: string;
  name: string;
  role: "early" | "leader" | "late" | "capacity";
  core: boolean;
  early_at: Point | null;
  role_at: Point;
  replacement_at: Point | null;
  last_at: Point;
  change_pct: number;
};
export type Position = Metrics & {
  selection: "first" | "retained" | "challenge";
  rank: number | null;
  net_count: number;
  continuation: { at: Point; independent_count: number } | null;
  phase_at: Point;
  started_at: Point;
  previous_round_id: string | null;
  core_change_at: Point | null;
  core_risk_at: Point | null;
  core_risks?: {
    instrument_id: string;
    name: string;
    cause: string;
    at: Point;
  }[];
  repair_at: Point | null;
  roles: Role[];
  role_gap: string | null;
  next_check: { date: string | null; slot: string; reason: string } | null;
};
export type ReviewFocusData = {
  state: "available" | "partial" | "empty" | "unknown" | "pending";
  reason: string | null;
  previous_at?: Point | null;
  previous?: Previous | null;
  primary?: Position | null;
  challenger?: Position | null;
  excluded?: (Identity & {
    rank: number;
    net_count: number;
    independent_count: number;
    reason: string;
  })[];
};

function slot(value: string) {
  if (value === "noon") return "午间";
  if (value === "close") return "收盘";
  return value.slice(0, 2) + ":" + value.slice(2);
}

function when(at: Point) {
  return at.date.slice(5) + " " + slot(at.slot);
}

function signed(value: number) {
  return (value > 0 ? "+" : "") + value.toFixed(2);
}

const phases: Record<string, string> = {
  tracking: "跟踪中",
  diffusion: "扩散",
  acceleration: "加速",
  retreat: "退潮",
};

type ViewPoint = Pick<Point, "date" | "slot" | "snapshot_id"> & {
  available_at?: string | null;
};
type IntradayContext = {
  topicLink: (position: Position) => React.ReactNode;
  comparison: (position: Position) => React.ReactNode;
};
type FocusProps = StockProps & {
  data: ReviewFocusData;
  ledger?: ReviewLedgerData;
};

// Only the position on this verified frame owns its membership basis.
// Neither yesterday's leader nor a height or directory entry can fill gaps.
function membersAt(row: Position, point: ViewPoint) {
  const topic: Partial<FrozenTopic> = row.topic;
  if (
    !isCalendarDate(point.date) ||
    !point.slot ||
    typeof point.snapshot_id !== "string" ||
    !point.snapshot_id.trim() ||
    !Number.isFinite(Date.parse(point.available_at ?? "")) ||
    typeof row.round_id !== "string" ||
    !row.round_id.trim() ||
    topic?.source !== "fuyao" ||
    (topic.kind !== "industry" && topic.kind !== "concept") ||
    typeof topic.name !== "string" ||
    !topic.name.trim() ||
    typeof topic.code !== "string" ||
    !/^[0-9A-Za-z._-]{1,32}$/.test(topic.code) ||
    topic.key !== [topic.source, topic.kind, topic.code].join(":") ||
    typeof topic.membership_date !== "string" ||
    !isCalendarDate(topic.membership_date) ||
    topic.membership_date > point.date
  )
    return null;
  return {
    date: topic.membership_date,
    historical:
      typeof topic.historical_membership === "boolean"
        ? topic.historical_membership
        : null,
  };
}

export function FocusMembership({
  data,
  point,
  dateInHeading = false,
}: {
  data: ReviewFocusData;
  point: ViewPoint;
  dateInHeading?: boolean;
}) {
  const verified =
    !("unverified" in data) &&
    (data.state === "available" || data.state === "partial");
  const sides = (["primary", "challenger"] as const).flatMap((side) => {
    const row = data[side];
    return row
      ? [{ side, basis: verified ? membersAt(row, point) : null }]
      : [];
  });
  if (!sides.length) return null;
  const first = sides[0].basis;
  const second = sides[1]?.basis;
  const shared =
    first?.historical != null &&
    first.date === second?.date &&
    first.historical === second.historical;
  return (
    <p className="review-membership" role="note" aria-label="行情与成员口径">
      {!dateInHeading && (
        <span>
          {point.slot === "close" ? "收盘行情" : "本档行情"}{" "}
          {isCalendarDate(point.date) ? <time>{point.date}</time> : "日期待核"}
        </span>
      )}
      {(shared ? sides.slice(0, 1) : sides).map(({ side, basis }) => (
        <span key={side}>
          {shared ? "双方" : side === "primary" ? "主观察" : "挑战者"} ·{" "}
          {basis ? (
            <>
              成员采集 <time>{basis.date}</time> ·{" "}
              {basis.historical == null
                ? "历史口径待核"
                : !basis.historical
                  ? "非当日历史名单"
                  : basis.date === point.date
                    ? "当日历史名单"
                    : "较早的历史名单"}
            </>
          ) : (
            "成员采集日与历史口径待核"
          )}
        </span>
      ))}
      {sides.some(
        ({ basis }) => !basis?.historical || basis.date !== point.date,
      ) && <span>题材标签不能确认个股当日身份</span>}
    </p>
  );
}

function Prior({ data, ledger, ...stocks }: FocusProps) {
  const { previous: old, previous_at: at } = data;
  if (!at) return null;
  const cores =
    old &&
    ledger?.origin?.date === at.date &&
    ledger.origin.snapshot_id === at.snapshot_id
      ? ledger.items?.find(
          (item) =>
            item.rank === 1 &&
            item.key === old.topic.key &&
            item.round_id === old.round_id,
        )?.cores
      : null;
  return (
    <div className="review-focus-prior">
      <span>
        <History size={15} aria-hidden />
        {when(at)}
      </span>
      {old ? (
        <>
          <strong>首位 {old.topic.name}</strong>
          {old.current_count != null && (
            <span>
              独立响应{" "}
              <b>
                {old.independent_count} → {old.current_count}
              </b>{" "}
              只
              {old.repeated_count != null && (
                <>
                  {" "}
                  · 两日重合 <b>{old.repeated_count}</b> 只
                </>
              )}
            </span>
          )}
          <span>{old.reason}</span>
          {!!cores?.length && (
            <div className="review-focus-old-cores">
              <span>原跟踪股今收</span>
              {cores.map((stock) => (
                <ReviewStock
                  key={stock.code}
                  code={stock.code}
                  name={stock.name}
                  {...stocks}
                />
              ))}
            </div>
          )}
        </>
      ) : (
        <span>跟踪榜空缺</span>
      )}
    </div>
  );
}

type RiskPeriod = "current" | "earlier" | "history";

// 方向风险会刷新，同一核心股的事件可能已在当日较早的档位记录。
function riskPeriod(at: Point, point: ViewPoint): RiskPeriod {
  if (at.date !== point.date) return "history";
  return at.slot === point.slot && at.snapshot_id === point.snapshot_id
    ? "current"
    : "earlier";
}

type PositionProps = StockProps & { row: Position; point: ViewPoint };

function RiskLine({
  row,
  point,
  period,
  ...stocks
}: PositionProps & { period: RiskPeriod }) {
  const at = row.core_risk_at;
  const risks = (row.core_risks ?? []).filter(
    (risk) => riskPeriod(risk.at, point) === period,
  );
  const direction = at && riskPeriod(at, point) === period ? at : null;
  if (!direction && !risks.length) return null;
  const Icon = period === "current" ? TriangleAlert : History;
  return (
    <div className="review-focus-risk" data-period={period}>
      <strong>
        <Icon size={15} aria-hidden />
        {period === "current"
          ? "本档跟踪股负反馈"
          : period === "earlier"
            ? "日内回看"
            : "历史负反馈"}
        {!risks.length && direction && " · " + when(direction) + " 跟踪股走弱"}
      </strong>
      {risks.map((risk) =>
        row.roles.some(
          (stock) => stock.instrument_id === risk.instrument_id,
        ) ? (
          <span key={risk.instrument_id}>
            {when(risk.at)} · {risk.name} {risk.cause}
          </span>
        ) : (
          <ReviewStock
            key={risk.instrument_id}
            code={risk.instrument_id}
            name={risk.name}
            {...stocks}
          >
            <span>
              {when(risk.at)} {risk.cause}
              {period !== "current" && " · 所选档表现"}
            </span>
          </ReviewStock>
        ),
      )}
    </div>
  );
}

function PositionView({
  row,
  point,
  main,
  height,
  observation,
  topicLink,
  ...stocks
}: PositionProps & {
  main: boolean;
  height?: ReviewHeightData["primary"];
  observation?: IntradayContext;
  topicLink?: IntradayContext["topicLink"];
}) {
  const decision = observation
    ? row.continuation
      ? "延续前收"
      : row.confirmed_at.snapshot_id === point.snapshot_id
        ? "本档首确"
        : main
          ? "本档首位"
          : "扣重入选"
    : row.selection === "retained"
      ? "同轮延续"
      : main
        ? "今日首位待核"
        : row.continuation
          ? "同轮延续"
          : "跨日待核";
  const Icon = main ? Crosshair : Swords;
  return (
    <section
      className="review-focus-position"
      data-side={main ? "main" : "challenge"}
    >
      <div className="review-focus-title">
        <span className="review-focus-side">
          <Icon size={17} aria-hidden />
          {main ? "主观察" : "挑战者"}
        </span>
        <strong>{topicLink ? topicLink(row) : row.topic.name}</strong>
        <span
          className="review-focus-status"
          data-continued={decision === "同轮延续" || decision === "延续前收"}
        >
          {decision}
        </span>
      </div>
      <div className="review-focus-stamp">
        <strong data-phase={row.phase}>
          {row.second_wave && "二波 · "}
          {phases[row.phase] ?? "阶段待核"}
        </strong>
        <span>{when(row.confirmed_at)} 响应首确</span>
        {row.core_change_at && (
          <span>{when(row.core_change_at)} 跟踪股更替</span>
        )}
        {row.repair_at && <span>{when(row.repair_at)} 同波修复</span>}
      </div>
      <dl className="review-focus-stats">
        <div>
          <dt>独立响应</dt>
          <dd>
            <b>{row.independent_count}</b> 只
            {!main && (
              <span className="review-focus-net">
                扣重后 {row.net_count} 只
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>中位超额</dt>
          <dd>
            <b data-sign={Math.sign(row.median_excess)}>
              {signed(row.median_excess)}
            </b>{" "}
            个百分点
          </dd>
        </div>
        <div>
          <dt>{observation ? "本档排名" : "今日排名"}</dt>
          <dd>
            {row.rank == null ? (
              <strong>前三外</strong>
            ) : (
              <>
                第 <b>{row.rank}</b> 位
              </>
            )}
          </dd>
        </div>
      </dl>
      {observation?.comparison(row)}
      <DirectionHeight
        group={height}
        row={row}
        point={point}
        onStock={stocks.onStock}
      />
      {row.roles.length > 0 && (
        <ul
          className="review-focus-roles"
          aria-label={
            observation ? "角色股与本档表现" : "角色股与所选日收盘表现"
          }
        >
          {row.roles.map((stock) => (
            <li key={stock.instrument_id}>
              <ReviewStock
                code={stock.instrument_id}
                name={stock.name}
                {...stocks}
              >
                <span className="review-focus-tags">
                  {(stock.replacement_at || stock.core) && (
                    <em>{stock.replacement_at ? "新换入" : "跟踪股"}</em>
                  )}
                  {stock.early_at && stock.role !== "early" && (
                    <span>初期响应</span>
                  )}
                  <span title={when(stock.role_at) + " 响应记录"}>
                    {responseLabels[stock.role]}
                  </span>
                </span>
              </ReviewStock>
            </li>
          ))}
        </ul>
      )}
      {row.role_gap && <p className="review-focus-muted">{row.role_gap}</p>}
      <RiskLine row={row} point={point} period="current" {...stocks} />
      <RiskLine row={row} point={point} period="earlier" {...stocks} />
    </section>
  );
}

function Proof({ row, point, ...stocks }: PositionProps) {
  return (
    <div className="review-focus-proof">
      <strong>{row.topic.name}</strong> · {row.topic.key} · 轮次 {row.round_id}
      <p>
        {when(row.started_at)} 起，{when(row.phase_at)} 进入当前阶段。首确于{" "}
        {row.confirmed_at.available_at.slice(0, 19).replace("T", " ")} 可知。
      </p>
      {row.second_wave && row.previous_round_id && (
        <p>二波对应前轮 {row.previous_round_id}</p>
      )}
      <p>
        可比 {row.coverage[0]}/{row.coverage[1]} 只，强势股占比相对市场{" "}
        {signed(row.breadth_excess * 100)} 个百分点。
      </p>
      {row.core_risk_at && (
        <p>
          方向最近一次跟踪股负反馈记录于 {when(row.core_risk_at)}
          。个股按各自事件时间列示。
        </p>
      )}
      <RiskLine row={row} point={point} period="history" {...stocks} />
      {row.roles.map((stock) => (
        <p key={stock.instrument_id}>
          {stock.name} {stock.instrument_id} ·{" "}
          {stock.early_at &&
            stock.role !== "early" &&
            when(stock.early_at) + " 初期响应，"}
          {when(stock.role_at)} 记为{responseLabels[stock.role]}，最近角色报价在{" "}
          {when(stock.last_at)}
          ，当档涨跌幅 {signed(stock.change_pct)}%。
          {stocks.quotes?.[stock.instrument_id]?.reason}
        </p>
      ))}
    </div>
  );
}

export default function ReviewFocus({
  data,
  point,
  ledger,
  height,
  observation,
  topicLink = observation?.topicLink,
  ...rest
}: FocusProps & {
  point: ViewPoint;
  observation?: IntradayContext;
  topicLink?: IntradayContext["topicLink"];
  height?: ReviewHeightData;
}) {
  const heights = boundHeight(height, point);
  const stocks = { ...rest, intraday: !!observation };
  const { primary, challenger, previous, excluded = [] } = data;
  const next = primary?.next_check;
  return (
    <div className="review-focus">
      {data.reason && data.reason !== previous?.reason && (
        <p className="review-focus-muted">{data.reason}</p>
      )}
      {heights && (
        <MarketHeight data={heights} point={point} onStock={stocks.onStock} />
      )}
      {primary ? (
        <>
          <FocusMembership data={data} point={point} />
          <div className="review-focus-pair">
            <PositionView
              point={point}
              observation={observation}
              topicLink={topicLink}
              {...stocks}
              row={primary}
              height={heights?.primary}
              main
            />
            {challenger ? (
              <PositionView
                point={point}
                observation={observation}
                topicLink={topicLink}
                {...stocks}
                row={challenger}
                height={heights?.challenger}
                main={false}
              />
            ) : (
              <div className="review-focus-position" data-side="challenge">
                <div className="review-focus-title">
                  <span className="review-focus-side">
                    <Swords size={17} aria-hidden />
                    挑战者
                  </span>{" "}
                  暂缺
                </div>
                <p className="review-focus-muted">
                  {excluded.length
                    ? "其余方向扣重后均不足两只。"
                    : observation
                      ? "本档跟踪榜没有其他方向。"
                      : "今日跟踪榜没有其他方向。"}
                </p>
              </div>
            )}
          </div>
          <Prior data={data} ledger={ledger} {...stocks} />
          <div className="review-focus-check">
            <strong>
              <Clock3 size={15} aria-hidden />
              下次核验 ·{" "}
              {next
                ? (observation && next.date === point.date
                    ? ""
                    : (next.date ?? "下一交易日") + " ") + slot(next.slot)
                : "时间待核"}{" "}
            </strong>
            <span>
              {observation
                ? "看首板能否晋级、前排走强后有没有新增封板。盘中暂封仍可能打开。"
                : "看高位股能否接力，低位有没有新增封板。独立响应不足两只，同轮延续不成立。"}
            </span>
          </div>
        </>
      ) : (
        <>
          <Prior data={data} ledger={ledger} {...stocks} />
          <strong>
            {data.state === "empty" ? "暂无主线" : "主观察与挑战者待核"}
          </strong>
        </>
      )}
      {(primary || previous) && (
        <details className="review-focus-details">
          <summary>
            核对原档与轮次
            {excluded.length > 0 && " · " + excluded.length + " 个方向未入选"}
          </summary>
          <p>
            {observation
              ? "个股涨跌幅和板数以所选盘中档位为准，盘中封板可能打开。"
              : "个股涨跌幅和板数取自所选日正式收盘。"}
            跌幅达到 5%
            标为大跌，跌停优先。跟踪股用于复核后续反馈。「曾居前二」只表示相邻两档独立响应、当时相对涨幅排在本方向独立响应股前两名。三连板与三只涨停分开统计，均不能单独确认带动。
          </p>
          {previous && (
            <p>
              前日首位 {previous.topic.name} · {previous.topic.key} · 轮次{" "}
              {previous.round_id}，中位超额 {signed(previous.median_excess)}{" "}
              个百分点
              {previous.current_median_excess != null &&
                "，今日 " +
                  signed(previous.current_median_excess) +
                  " 个百分点"}
              。
            </p>
          )}
          {excluded.map((row) => (
            <p key={row.topic.key}>
              {observation ? "本档" : "今日"}第 {row.rank} 位 {row.topic.name} ·{" "}
              {row.topic.key}，独立响应 {row.independent_count} 只，扣重后{" "}
              {row.net_count} 只。
              {row.reason}。
            </p>
          ))}
          {primary && <Proof point={point} {...stocks} row={primary} />}
          {challenger && <Proof point={point} {...stocks} row={challenger} />}
        </details>
      )}
    </div>
  );
}
