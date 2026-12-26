import { memo, useMemo } from "react";
import { Crosshair } from "lucide-react";
import { compactQuantity } from "../../../lib/format";
import { Drop, Seg } from "./Ui";
import {
  minuteAt,
  type ClockKind,
  type Metric,
  type Timeline,
  type TradeBar,
} from "./comparisonGrid";

type Series = Timeline["lines"][number];
const units = { volume: "股", amount: "元" };

export function Quantity({
  value,
  metric,
}: {
  value?: number | null;
  metric: Metric;
}) {
  const unit = units[metric];
  const digits = metric === "volume" ? 0 : 2;
  const exact =
    value == null
      ? undefined
      : value.toLocaleString("zh-CN", { maximumFractionDigits: digits }) + unit;
  return (
    <b title={exact}>
      {value != null && value < 10000 ? exact : compactQuantity(value, unit)}
    </b>
  );
}

type Controls = {
  line: Series;
  lines: Series[];
  clock: ClockKind;
  metric: Metric;
  select: (id: string) => void;
  setMetric: (metric: Metric) => void;
  pin: (time: string) => void;
  focus: string;
  peak?: TradeBar;
};

export function VolumeTools({
  line,
  lines,
  clock,
  metric,
  select,
  setMetric,
  focus,
  pin,
  peak,
}: Controls) {
  const current = line.trades.get(focus);
  const snapshots = clock === "snapshots";
  const period =
    clock === "tape" ? (line.step === 5 ? "5 分钟" : "本分钟") : "区间";
  const range = current?.from && current.from + " – " + focus;
  return (
    <div className="cp-volume-tools" aria-label="分时量额">
      <div className="cp-volume-mode">
        {snapshots ? (
          <span className="cp-volume-only">成交额 · 快照未留分时量</span>
        ) : (
          <Seg<Metric>
            label="量柱指标"
            value={metric}
            onChange={setMetric}
            options={[
              ["volume", "成交量"],
              ["amount", "成交额"],
            ]}
          />
        )}
        {lines.length > 1 && (
          <span className="cp-volume-symbol">
            <i style={{ background: line.color }} />
            <Drop
              label="量柱个股"
              value={line.id}
              onChange={select}
              options={lines.map((l) => [l.id, l.name])}
            />
          </span>
        )}
      </div>
      <div
        className="cp-volume-read"
        aria-label={line.name + " " + focus + " 量额读数"}
      >
        {!snapshots && (
          <span title={range}>
            {period}量 <Quantity metric="volume" value={current?.volume} />
          </span>
        )}
        <span title={range}>
          {period}额 <Quantity metric="amount" value={current?.amount} />
        </span>
        {!snapshots && (
          <span>
            累计量 <Quantity metric="volume" value={current?.totalVolume} />
          </span>
        )}
        <span>
          累计额 <Quantity metric="amount" value={current?.totalAmount} />
        </span>
      </div>
      <button
        type="button"
        className="cp-link cp-volume-peak"
        disabled={!peak}
        title={
          peak
            ? "定位" +
              line.name +
              "窗口内首次最大成交" +
              (metric === "volume" ? "量" : "额") +
              " · " +
              compactQuantity(peak[metric], units[metric])
            : "没有可定位的成交记录"
        }
        onClick={() => peak && pin(peak.time)}
      >
        <Crosshair size={13} />
        {metric === "volume" ? "最大量" : "最大额"} <b>{peak?.time ?? "—"}</b>
      </button>
    </div>
  );
}

type Plot = {
  metric: Metric;
  bars: TradeBar[];
  peak?: TradeBar;
  step: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  end: number;
};

// Two paths per instrument, regardless of the number of trades. Cursor updates
// only move the guide and marker, never rebuild a session of volume bars.
export const VolumePlot = memo(function VolumePlot({
  metric,
  bars,
  peak,
  step,
  left,
  right,
  top,
  bottom,
  end,
}: Plot) {
  const dx = (right - left) / end;
  const max = peak?.[metric] ?? 0;
  const scale = (bottom - top) / (max || 1);
  const width = Math.min(19, Math.max(0.65, dx * step * 0.69));
  const paths = useMemo(() => {
    const d = ["", ""];
    for (const bar of bars) {
      const value = bar[metric];
      if (value == null || value <= 0) continue;
      const x = left + minuteAt(bar.time) * dx;
      d[Number(bar.rise)] +=
        "M" +
        x.toFixed(2) +
        " " +
        bottom +
        "V" +
        (bottom - Math.max(0.7, value * scale)).toFixed(2);
    }
    return d;
  }, [bars, metric, dx, left, bottom, scale]);
  const empty = bars.length
    ? "该区间成交为零"
    : "暂无可核验的区间成交" + (metric === "volume" ? "量" : "额");
  // A narrow axis has about 44 px, including the 万/亿 suffix. Keep the
  // original scale and cursor values; only shorten the printed tick.
  const tick = left < 60 ? Number(max.toPrecision(4)) : max;
  const axis = compactQuantity(tick)
    .replace(/,/g, "")
    .replace(/\d+\.\d+/, (n) => String(Number(n)));
  return (
    <g
      className="cp-volume-plot"
      data-metric={metric}
      data-count={bars.length}
      data-max={max}
    >
      <line x1={left} x2={right} y1={top} y2={top} stroke="var(--line)" />
      <line
        x1={left}
        x2={right}
        y1={(top + bottom) / 2}
        y2={(top + bottom) / 2}
        stroke="var(--line)"
        strokeDasharray="3 4"
      />
      <line
        x1={left}
        x2={right}
        y1={bottom}
        y2={bottom}
        stroke="var(--border)"
      />
      {max > 0 ? (
        <>
          <text x={left - 7} y={top + 5} textAnchor="end">
            {axis}
          </text>
          <text x={left - 7} y={bottom - 1} textAnchor="end">
            {units[metric]}
          </text>
          {paths.map((d, i) =>
            d ? (
              <path
                key={i}
                d={d}
                strokeWidth={width}
                stroke={i ? "var(--red)" : "var(--green)"}
                fill="none"
                opacity={0.87}
              />
            ) : null,
          )}
        </>
      ) : (
        <text
          x={(left + right) / 2}
          y={(top + bottom) / 2 + 4}
          textAnchor="middle"
        >
          {empty}
        </text>
      )}
    </g>
  );
});
