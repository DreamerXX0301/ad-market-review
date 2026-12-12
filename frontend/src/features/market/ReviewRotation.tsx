import {
  ArrowRight,
  ArrowRightLeft,
  Clock3,
  GitMerge,
  History,
  Repeat2,
  RotateCcw,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  Users,
} from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import "./ReviewRotation.css";

type Point = {
  date: string;
  slot: string;
  snapshot_id: string;
  available_at: string;
};

type Stock = { instrument_id: string; name: string; at: Point };
type Line = { topic_key: string; topic_name: string; round_id: string };

const kinds = {
  catch_up: { Icon: TrendingUp, from: "前日高标", to: "当日首板" },
  board_support: { Icon: GitMerge, from: "前日高标", to: "当日首板" },
  assist: { Icon: Users, from: "核心", to: "后排" },
  late: { Icon: Clock3, from: "核心", to: "后排" },
  together: { Icon: Users, from: "同档响应", to: "同档响应" },
  lag_down: { Icon: TrendingDown, from: "前日核心", to: "滞后走弱" },
  lag_watch: { Icon: Clock3, from: "前日核心", to: "退出响应" },
  return: { Icon: RotateCcw },
  switch_watch: { Icon: ArrowRightLeft },
};

type Example = Line & {
  kind: keyof typeof kinds;
  label: string;
  original?: Stock;
  stock?: Stock;
  previous_topic?: Line;
  evidence: string;
  counter: string;
  metrics: Record<string, number | null>;
};

export type ReviewRotationData = {
  state: "available" | "partial" | "empty" | "unknown" | "pending";
  reason: string | null;
  previous_date: string | null;
  items: Example[];
};

function when({ date, slot }: Point) {
  const label =
    slot === "close"
      ? "收盘"
      : slot === "noon"
        ? "午间"
        : slot.slice(0, 2) + ":" + slot.slice(2);
  return date.slice(5) + " " + label;
}

function StockLabel({
  stock,
  role,
  ...stocks
}: StockProps & { stock: Stock; role: string }) {
  return (
    <div className="review-rotation-side">
      <div>
        <strong>{role}</strong> <span>{when(stock.at)}</span>
      </div>
      <ReviewStock code={stock.instrument_id} name={stock.name} {...stocks}>
        {stock.instrument_id !== stock.name && (
          <small>{stock.instrument_id}</small>
        )}
      </ReviewStock>
    </div>
  );
}

function DirectionChange({ item }: { item: Example }) {
  const { previous_count, current_count, exclusive, repair_count, retained } =
    item.metrics;
  const change = item.kind === "switch_watch";
  return (
    <div className="review-rotation-pair">
      <div className="review-rotation-side">
        <strong>{change ? "原方向 · 独立响应" : "修复时独立响应"}</strong>
        <p>
          {change ? (
            <>
              <b>{previous_count ?? "待核"}</b>
              <ArrowRight size={16} aria-label="降至" />
              <b>{current_count ?? "待核"}</b>
            </>
          ) : (
            <b>{repair_count ?? "待核"}</b>
          )}{" "}
          只
        </p>
      </div>
      <ArrowRight size={18} aria-hidden />
      <div className="review-rotation-side">
        <strong>{change ? "新方向 · 扣重后" : "收盘仍有响应"}</strong>
        <p>
          <b>{(change ? exclusive : retained) ?? "待核"}</b> 只
        </p>
      </div>
    </div>
  );
}

function RotationCase({ item, ...stocks }: StockProps & { item: Example }) {
  const kind = kinds[item.kind];
  const { Icon } = kind;
  return (
    <li
      className="review-panel-card review-rotation-card"
      data-kind={item.kind}
    >
      <div className="review-rotation-head">
        <strong>
          {item.previous_topic && (
            <>
              {item.previous_topic.topic_name}
              <ArrowRight size={17} aria-label="至" />
            </>
          )}
          {item.topic_name}
        </strong>
        <span className="review-panel-badge">
          <Icon size={14} aria-hidden />
          {item.label}
        </span>
      </div>
      {"from" in kind ? (
        item.original &&
        item.stock && (
          <div className="review-rotation-pair">
            <StockLabel
              {...stocks}
              stock={item.original}
              role={
                (item.kind === "catch_up" || item.kind === "board_support") &&
                item.metrics.height != null
                  ? "前日高标 · " + item.metrics.height + " 板"
                  : kind.from
              }
            />
            {item.kind === "together" ? (
              <span>与</span>
            ) : (
              <ArrowRight size={18} aria-label="对照" />
            )}
            <StockLabel {...stocks} stock={item.stock} role={kind.to} />
          </div>
        )
      ) : (
        <DirectionChange item={item} />
      )}
      <p className="review-rotation-evidence">{item.evidence}</p>
      <p className="review-rotation-counter">
        <TriangleAlert size={14} aria-label="反证与局限" />
        {item.counter}
      </p>
    </li>
  );
}

export default function ReviewRotation({
  data,
  ...stocks
}: StockProps & { data: ReviewRotationData }) {
  if (!data.items?.length)
    return (
      <div className="review-panel-empty" role="status">
        <Repeat2 size={18} aria-hidden />
        {data.reason || "本档暂无可核对的轮动案例。"}
      </div>
    );
  return (
    <div className="review-rotation">
      <div className="review-panel-caption">
        <span>
          <History size={14} aria-hidden />
          {data.previous_date
            ? `对照 ${data.previous_date} 收盘和所选日收盘`
            : "仅看所选日已核响应"}
        </span>
        <span>仅列榜单方向中的代表案例，个股行情均为所选日收盘。</span>
      </div>
      <ul>
        {data.items.map((item) => (
          <RotationCase
            key={`${item.topic_key}-${item.kind}-${item.previous_topic?.topic_key || ""}`}
            item={item}
            {...stocks}
          />
        ))}
      </ul>
      {data.reason && <p className="review-rotation-note">{data.reason}</p>}
    </div>
  );
}
