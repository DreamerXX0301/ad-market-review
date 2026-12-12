import { ArrowUpRight, TriangleAlert } from "lucide-react";
import SealedBoardBadge from "../../components/SealedBoardBadge";
import "./ReviewStock.css";

type Quote = {
  name?: string;
  state: "limit_up" | "limit_down" | "normal" | "unknown";
  change_pct: number | null;
  board_count: number | null;
  reason?: string | null;
};
export type CloseStocks = Record<string, Quote>;
export type StockProps = {
  quotes?: CloseStocks;
  intraday?: boolean;
  onStock?: (code: string) => void;
};

// 与市场情绪和核心观察的大跌分档一致。涨跌停只认所选档位的原始证据。
function StockQuote({
  quote,
  intraday,
}: {
  quote?: Quote;
  intraday?: boolean;
}) {
  const pct = quote?.change_pct;
  const known = typeof pct === "number" && Number.isFinite(pct);
  const state = quote?.state ?? "unknown";
  const drop = known && pct <= -5;
  const direction = !known || pct === 0 ? "flat" : pct > 0 ? "up" : "down";
  return (
    <span
      className="review-quote"
      data-direction={direction}
      title={quote?.reason || undefined}
    >
      {state === "limit_up" ? (
        <SealedBoardBadge
          count={quote?.board_count}
          fallback={intraday ? "封板" : "收盘涨停"}
        />
      ) : state === "limit_down" ? (
        <span className="review-quote-limit">跌停</span>
      ) : drop ? (
        <span
          className="review-quote-drop"
          title={intraday ? "当档跌幅达到或超过 5%" : "收盘跌幅达到或超过 5%"}
        >
          <TriangleAlert size={13} aria-hidden />
          大跌
        </span>
      ) : null}
      {state === "unknown" && known && (!intraday || pct < 0) && (
        <small>涨跌停待核</small>
      )}
      {known ? (
        <b>
          {pct > 0 ? "+" : ""}
          {pct.toFixed(2)}%
        </b>
      ) : (
        <small>
          {state === "unknown"
            ? intraday
              ? "当档待核"
              : "收盘待核"
            : "涨幅待核"}
        </small>
      )}
    </span>
  );
}

export default function ReviewStock({
  code,
  name,
  quotes,
  intraday,
  onStock,
  children,
}: StockProps & { code: string; name: string; children?: React.ReactNode }) {
  return (
    <span className="review-stock">
      {onStock ? (
        <button
          type="button"
          className="review-stock-name"
          title={code}
          onClick={() => onStock(code)}
        >
          {name} <ArrowUpRight size={13} aria-hidden />
        </button>
      ) : (
        <strong className="review-stock-name" title={code}>
          {name}
        </strong>
      )}
      {children}
      <StockQuote intraday={intraday} quote={quotes?.[code]} />
    </span>
  );
}
