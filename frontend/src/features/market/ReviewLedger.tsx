import {
  ArrowRight,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  Clock3,
  History,
  ScanEye,
  TriangleAlert,
} from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import "./ReviewLedger.css";

type LedgerItem = {
  key: string;
  name: string;
  round_id: string;
  membership_date: string | null;
  rank: number;
  judgment: string;
  counter: string;
  outcome: "met" | "not_met" | "unknown" | "pending";
  next_date?: string | null;
  next_replay?: boolean | null;
  reason: string | null;
  shown_next: boolean | null;
  original_count: number;
  next_count: number | null;
  coverage: [number, number];
  next_coverage: [number, number] | null;
  retained: number | null;
  retained_examples: string[] | null;
  added: number | null;
  lost: number | null;
  change_reason: string | null;
  cores: { code: string; name: string }[];
  risk: boolean | null;
  risk_reason: string | null;
  risk_events: { code: string; cause: string; slot: string }[] | null;
  median_excess: number;
  next_median_excess: number | null;
  breadth_excess: number;
  next_breadth_excess: number | null;
  checked_at_ms?: number;
};

type LedgerDay = {
  date: string;
  snapshot_id: string;
  observed_at: string | null;
  available_at: string | null;
  generated_at_ms: number;
  recorded_at_ms: number;
  replay: boolean;
  state: "available" | "empty" | "unknown";
  reason: string | null;
};

export type ReviewLedgerData = {
  state: "available" | "partial" | "empty" | "unknown" | "pending";
  reason: string | null;
  version?: string;
  previous_date?: string | null;
  origin?: LedgerDay | null;
  today?: (LedgerDay & { items: LedgerItem[] }) | null;
  items?: LedgerItem[];
};

const verdict = {
  met: { label: "同轮延续", Icon: CircleCheck },
  not_met: { label: "未达延续条件", Icon: CircleMinus },
  unknown: { label: "证据不足", Icon: CircleHelp },
  pending: { label: "待核验", Icon: Clock3 },
};

function nextCheck(item: LedgerItem) {
  if (item.outcome === "pending") return "等待正式收盘核验。";
  if (item.outcome === "unknown") return "先核对两日原档、轮次和成员归属。";
  if (item.risk) return "下一档看原核心能否修复，其他成员能否接力。";
  if (item.outcome === "not_met")
    return "查原轮是否仍开放，再看多股响应能否恢复。";
  if (item.retained !== null && item.retained * 2 < item.original_count)
    return "原响应股留存不足一半，下一档看新成员能否接力。";
  return "下一档核对原成员能否继续响应。";
}

function time(value: string | number | null) {
  if (value === null) return "未知";
  return new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
}

function Responses({ item }: { item: LedgerItem }) {
  const { original_count, next_count, retained, added, lost } = item;
  // The same number of responders must occupy the same length on both days.
  const scale = Math.max(original_count, next_count ?? 0, 1);
  const comparable =
    next_count !== null && retained !== null && added !== null && lost !== null;
  return (
    <div className="review-ledger-responses">
      {[
        {
          label: "昨日独立响应",
          total: original_count,
          change: lost,
          kind: "lost",
        },
        {
          label: "今日独立响应",
          total: next_count,
          change: added,
          kind: "added",
        },
      ].map(({ label, total, change, kind }) => (
        <div key={label} className="review-ledger-bar">
          <span>{label}</span>
          <span
            className="review-ledger-track"
            data-unverified={!comparable}
            aria-hidden
          >
            {comparable && change !== null && (
              <>
                <span
                  data-segment="retained"
                  style={{ width: (retained / scale) * 100 + "%" }}
                />
                <span
                  data-segment={kind}
                  style={{ width: (change / scale) * 100 + "%" }}
                />
              </>
            )}
          </span>
          {total === null ? (
            <span>待核</span>
          ) : (
            <span>
              <b>{total}</b> 只
            </span>
          )}
        </div>
      ))}
      {comparable ? (
        <div className="review-ledger-legend">
          <span data-segment="retained">
            留存 <b>{retained}</b>
          </span>
          <span data-segment="added">
            新增 <b>{added}</b>
          </span>
          <span data-segment="lost">
            不再响应 <b>{lost}</b>
          </span>
        </div>
      ) : (
        <p>{item.change_reason || "成员变化待核"}</p>
      )}
    </div>
  );
}

function Risk({ item }: { item: LedgerItem }) {
  if (item.risk === null)
    return (
      <p className="review-ledger-unknown">
        原核心负反馈未知{item.risk_reason && " · " + item.risk_reason}
      </p>
    );
  if (!item.risk)
    return <p className="review-ledger-unknown">原核心未见新增负反馈记录</p>;
  return (
    <div className="review-ledger-risk">
      <strong>
        <TriangleAlert size={14} aria-hidden />
        原核心负反馈
      </strong>
      {item.risk_events?.map((event) => {
        const stock = item.cores.find((core) => core.code === event.code);
        const slot =
          event.slot === "close"
            ? "收盘"
            : event.slot === "noon"
              ? "午间"
              : event.slot.slice(0, 2) + ":" + event.slot.slice(2);
        return (
          <span key={event.code}>
            {stock?.name || event.code} · {slot} {event.cause}
          </span>
        );
      })}
    </div>
  );
}

function Evidence({ item }: { item: LedgerItem }) {
  return (
    <details>
      <summary>原判断与反证条件</summary>
      <p>
        {item.judgment}
        {item.counter}
      </p>
      <p>
        昨日可比报价 {item.coverage.join("/")} 只，强势股占比领先市场{" "}
        {(item.breadth_excess * 100).toFixed(2)} 个百分点，中位涨幅领先{" "}
        {item.median_excess.toFixed(2)} 个百分点。
      </p>
      {item.next_coverage &&
        item.next_breadth_excess !== null &&
        item.next_median_excess !== null && (
          <p>
            今日可比报价 {item.next_coverage.join("/")}{" "}
            只，强势股占比和中位涨幅相对市场分别为{" "}
            {(item.next_breadth_excess * 100).toFixed(2)} 和{" "}
            {item.next_median_excess.toFixed(2)} 个百分点。
          </p>
        )}
      {item.retained_examples?.length ? (
        <p>继续响应的成员（最多五只）　{item.retained_examples.join("、")}</p>
      ) : null}
      <p>
        原核心{" "}
        {item.cores
          .map((stock) =>
            stock.name === stock.code
              ? stock.code
              : `${stock.name} ${stock.code}`,
          )
          .join("、") || "未知"}
      </p>
      <p>
        {item.key} · 轮次 {item.round_id}
        {item.membership_date && <> · 归属观察日 {item.membership_date}</>}
        {item.checked_at_ms && <> · 核验生成 {time(item.checked_at_ms)}</>}
      </p>
    </details>
  );
}

function RecordLine({ item, ...stocks }: StockProps & { item: LedgerItem }) {
  const { Icon, label } = verdict[item.outcome];
  return (
    <li
      className="review-panel-card review-ledger-card"
      data-outcome={item.outcome}
    >
      <div className="review-ledger-title">
        <span>昨日第 {item.rank}</span>
        {item.shown_next !== null && (
          <span>{item.shown_next ? "今日仍在前三" : "今日未进前三"}</span>
        )}
      </div>
      <div className="review-ledger-heading">
        <strong>{item.name}</strong>
        <span className="review-panel-badge">
          <Icon size={14} aria-hidden />
          {label}
        </span>
      </div>
      <p>{item.reason || (item.outcome === "met" && "仍满足本轮延续条件")}</p>
      <Responses item={item} />
      <div className="review-ledger-cores">
        <span>原核心收盘</span>
        {item.cores.length
          ? item.cores.map((stock) => (
              <ReviewStock
                key={stock.code}
                code={stock.code}
                name={stock.name}
                {...stocks}
              />
            ))
          : " · 未知"}
      </div>
      <Risk item={item} />
      <div className="review-ledger-footer">
        <p>
          <ScanEye size={15} aria-hidden />
          <span>
            <strong>下一步</strong> {nextCheck(item)}
          </span>
        </p>
        <Evidence item={item} />
      </div>
    </li>
  );
}

export default function ReviewLedger({
  data,
  ...stocks
}: StockProps & { data: ReviewLedgerData }) {
  const { origin, today, items, previous_date } = data;
  const days = [origin, today].filter((day): day is LedgerDay => !!day);
  return (
    <div className="review-ledger">
      {today && (
        <div className="review-panel-caption">
          <span className="review-ledger-dates">
            <History size={14} aria-hidden />
            {previous_date || "前日待核"}
            <ArrowRight size={14} aria-label="至" />
            {today.date}
          </span>
          <span>
            规则试验 ·{" "}
            {origin?.replay || today.replay ? "含事后回放" : "当日留档"}，未使用
            AI 预测。掉榜不代表退潮。
          </span>
        </div>
      )}
      {!!items?.length && (
        <ol>
          {items.map((item) => (
            <RecordLine {...stocks} key={item.key} item={item} />
          ))}
        </ol>
      )}
      {items?.length ? (
        data.reason && (
          <p className="review-ledger-note" role="status">
            {data.reason}
          </p>
        )
      ) : (
        <div className="review-panel-empty" role="status">
          <History size={18} aria-hidden />
          {data.reason || "暂无可核对的昨日判断。"}
        </div>
      )}
      {today && today.state !== "unknown" && (
        <div className="review-ledger-next">
          <strong>
            <Clock3 size={15} aria-hidden />
            下一交易日核验
          </strong>
          {today.items.length ? (
            <>
              {today.items.map((item) => (
                <b key={item.key}>{item.name}</b>
              ))}
              <span>待核同轮延续</span>
              <details>
                <summary>查看今日原判断</summary>
                {today.items.map((item) => (
                  <p key={item.key}>
                    第 {item.rank} · {item.judgment}独立响应{" "}
                    {item.original_count} 只。
                  </p>
                ))}
                <p>{today.items[0].counter}</p>
              </details>
            </>
          ) : (
            "收盘空榜，没有待核方向"
          )}
        </div>
      )}
      {!!days.length && (
        <details>
          <summary>来源与生成时间（北京时间）</summary>
          <p>正式收盘 V2 · {data.version}</p>
          {days.map((day) => (
            <p key={day.date}>
              {day.date} · {day.replay ? "事后回放" : "当日留档"} ·{" "}
              {day.snapshot_id}
              <br />
              观察 {time(day.observed_at)} · 来源可知 {time(day.available_at)} ·
              原档记录 {time(day.recorded_at_ms)} · 判断生成{" "}
              {time(day.generated_at_ms)}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
