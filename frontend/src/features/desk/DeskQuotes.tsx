import { ChevronRight, CircleHelp } from "lucide-react";
import { useId } from "react";
import { compactQuantity, num, percent, tone } from "../../lib/format";
import type { Row } from "../../lib/api";
import {
  finite,
  indexDelta,
  indexNames,
  pathFor,
  signedAmount,
} from "./deskData";
import type { IndexQuote, TrendPoint } from "./deskData";

export function Spark({ trend, pct }: { trend: TrendPoint[]; pct: unknown }) {
  const ident = useId();
  const values = trend.map((t) => t.close);
  const valid = values.filter(finite);
  if (valid.length < 2) return null;
  const lo = Math.min(...valid),
    hi = Math.max(...valid);
  const path = pathFor(
    values,
    (i) => (i * 88) / (values.length - 1),
    (v) => (hi === lo ? 18 : 3 + (28 * (hi - v)) / (hi - lo)),
  );
  const color =
    !finite(pct) || pct === 0
      ? "var(--steady)"
      : pct > 0
        ? "var(--rise)"
        : "var(--fall)";
  return (
    <svg width="90" height="38" viewBox="0 0 90 38" aria-hidden="true">
      <defs>
        <linearGradient id={ident} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={color} stopOpacity=".16" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {valid.length === values.length && (
        <path d={path + "V38H0Z"} fill={"url(#" + ident + ")"} />
      )}
      <path
        d={path}
        stroke={color}
        fill="none"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function Amount({
  amount,
  intraday,
}: {
  amount: unknown;
  intraday?: boolean;
}) {
  return finite(amount) && amount >= (intraday ? 1e11 : 1e12) ? (
    <>
      {num(amount / 1e12)}
      <em>万亿</em>
    </>
  ) : (
    <>{compactQuantity(amount)}</>
  );
}
export function signedPoints(value: unknown) {
  return finite(value) ? (value > 0 ? "+" : "") + num(value) + " 点" : "—";
}
export default function DeskQuotes({
  quotes,
  selected,
  onSelect,
  overview,
  explain,
  intraday = false,
}: {
  quotes?: IndexQuote[];
  selected: string;
  onSelect: (id: string) => void;
  overview?: Row | null;
  explain?: () => void;
  intraday?: boolean;
}) {
  return (
    <section
      className="desk-quotes desk-box"
      aria-label="主要指数"
      data-desk-section="主要指数"
    >
      {Object.entries(indexNames).map(([id, name]) => {
        const row = quotes?.find((q) => q.instrument_id === id);
        const title =
          row?.reason ||
          (!row
            ? "正在核验指数"
            : (intraday
                ? "截至本档的实采点位"
                : "近 " + row.trend.length + " 个交易日收盘") +
              " · " +
              name +
              " · " +
              row.date);
        const { points, turnover, previous } = indexDelta(row, intraday);
        const amountTitle =
          previous && turnover !== null
            ? "成交额较 " + previous + (intraday ? " 同档" : " 全日") + "变化"
            : row?.amount_change_reason || "无可核验的前一交易日成交额";
        return (
          <button
            type="button"
            key={id}
            className="desk-quote"
            title={title}
            aria-pressed={selected === id}
            onClick={() => onSelect(id)}
          >
            <span>
              {row?.name || name}
              <ChevronRight size={13} />
            </span>
            <span className="desk-quote-body">
              <span className="desk-index-main">
                <strong>{num(row?.close)}</strong>
                {row && <Spark trend={row.trend} pct={row.change_pct} />}
              </span>
              <span className="desk-index-change">
                <b className={tone(row?.change_pct)}>
                  {percent(row?.change_pct)}
                </b>
                {!intraday && (
                  <b
                    className={tone(points)}
                    title={
                      points === null
                        ? "缺少相邻交易日的可比收盘点位"
                        : "较 " + row?.trend.at(-2)?.date + " 收盘"
                    }
                  >
                    {signedPoints(points)}
                  </b>
                )}
              </span>
              <span className="desk-index-amount" title={amountTitle}>
                <small>{intraday ? "成交额较昨同档" : "成交额较昨"}</small>
                <b className={tone(turnover)}>{signedAmount(turnover)}</b>
              </span>
            </span>
          </button>
        );
      })}
      {explain && (
        <button
          type="button"
          className="desk-quote desk-money"
          onClick={explain}
          title={overview?.amount_change_reason || "核对成交额口径和覆盖"}
        >
          <span>
            {intraday ? "样本成交额" : "沪深京成交额"}
            <CircleHelp size={13} />
          </span>
          <span>
            <strong>
              <Amount amount={overview?.total_amount} intraday={intraday} />
            </strong>
            <span className="desk-delta">
              <small>{intraday ? "较昨同档" : "较昨日"}</small>
              <b className={tone(overview?.amount_change)}>
                {signedAmount(overview?.amount_change)}
              </b>
            </span>
          </span>
        </button>
      )}
    </section>
  );
}
