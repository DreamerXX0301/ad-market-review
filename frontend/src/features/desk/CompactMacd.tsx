import { num } from "../../lib/format";
import { type Quote, finite, pathFor } from "./deskData";
import { clamp, signalValue } from "./studioGeometry";

const fields = ["macd_dif", "macd_dea", "macd_hist"] as const;
const colors = ["var(--compact-dif)", "var(--compact-dea)"];
export function compactIndicator(b: Quote, key: string): number | null {
  if (b.noon_provisional || b.intraday_provisional) return null;
  const v = signalValue(b, key);
  return finite(v) ? v : null;
}

type Axis = {
  bars: Quote[];
  selected: number;
  x: (i: number) => number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  span: number;
  width: number;
};

/** Draw the same warm series as the main chart. The visible window is never a new EMA seed. */
export default function CompactMacd({
  bars,
  selected,
  x,
  left,
  right,
  top,
  bottom,
  span,
  width,
}: Axis) {
  const [dif, dea, hist] = fields.map((key) =>
    bars.map((b) => compactIndicator(b, key)),
  );
  const values = [...dif, ...dea, ...hist].filter(finite);
  const lo = Math.min(0, ...values),
    hi = Math.max(0, ...values);
  const range = hi - lo || 1;
  const short = width < 355,
    tiny = width < 240;
  const y0 = top + (tiny ? 47 : 28),
    h = bottom - y0 - 4;
  const y = (v: number) => y0 + h * (hi === lo ? 0.5 : (hi - v) / range);
  const zero = y(0),
    w = clamp(span * 0.62, 1, 14);
  const v = hist[selected];
  return (
    <g className="compact-macd" role="group" aria-label="MACD 12、26、9">
      <text x={left} y={top + 17}>
        <tspan style={{ fill: "var(--text)", fontWeight: 600 }}>
          {short ? "MACD" : "MACD 12 · 26 · 9"}
        </tspan>
        <tspan
          dx={tiny ? 0 : short ? 7 : 13}
          x={tiny ? left : undefined}
          dy={tiny ? 16 : 0}
          style={{ fill: colors[0] }}
        >
          DIF {num(dif[selected])}
        </tspan>
        <tspan dx={short ? 7 : 13} style={{ fill: colors[1] }}>
          DEA {num(dea[selected])}
        </tspan>
        <tspan
          dx={short ? 7 : 13}
          style={{
            fill:
              v == null || v === 0
                ? "var(--muted)"
                : v > 0
                  ? "var(--rise)"
                  : "var(--fall)",
          }}
        >
          柱 {num(v)}
        </tspan>
      </text>
      {values.length ? (
        <>
          <path
            d={"M" + left + " " + zero + "H" + right}
            stroke="var(--muted)"
            opacity=".56"
          />
          <text textAnchor="end" x={width - 1} y={zero + 4}>
            0
          </text>
          {[lo, hi].map((n) =>
            Math.abs(y(n) - zero) > 18 ? (
              <text key={n} textAnchor="end" x={width - 1} y={y(n) + 4}>
                {num(n)}
              </text>
            ) : null,
          )}
          {hist.map((n, i) =>
            n != null && n !== 0 ? (
              <rect
                key={bars[i].date}
                x={x(i) - w / 2}
                y={Math.min(y(n), zero)}
                height={Math.abs(y(n) - zero)}
                width={w}
                fill={n > 0 ? "var(--rise)" : "var(--fall)"}
                opacity=".85"
              />
            ) : null,
          )}
          {[dif, dea].map((line, i) => (
            <path
              key={i}
              d={pathFor(line, x, y)}
              stroke={colors[i]}
              strokeWidth={1.5}
              fill="none"
            />
          ))}
        </>
      ) : (
        <text x={(left + right) * 0.5} y={y(0) + 4} textAnchor="middle">
          该区间暂无可用指标
        </text>
      )}
    </g>
  );
}
