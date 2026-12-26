import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  curve,
  minuteAt,
  volumeRange,
  type Metric,
  type ClockKind,
  type Timeline,
} from "./comparisonGrid";
import { pct } from "./model";
import { VolumePlot, VolumeTools } from "./VolumePane";

type Props = {
  model: Timeline;
  clock: ClockKind;
  focus: string;
  since: string;
  mark: (time: string) => void;
  pin: (time: string) => void;
  highlight: string;
};

export default function StrengthPlot({
  model,
  clock,
  focus,
  since,
  mark,
  pin,
  highlight,
}: Props) {
  const pane = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const id = useId();
  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observe = new ResizeObserver(([e]) => {
      if (e.contentRect.width) setWidth(Math.round(e.contentRect.width));
    });
    observe.observe(el);
    return () => observe.disconnect();
  }, []);
  const [selected, select] = useState("");
  const [requested, setMetric] = useState<Metric>("volume");
  const metric = clock === "snapshots" ? "amount" : requested;
  const stock =
    model.lines.find((l) => l.id === selected) ??
    model.lines.find((l) => l.quotes.size > 0) ??
    model.lines[0];
  const { bars, peak } = useMemo(
    () => volumeRange(stock.trades, metric, since),
    [stock, metric, since],
  );
  const height = width < 560 ? 252 : 296;
  const L = width < 490 ? 53 : 65,
    R = width - 12,
    T = 21,
    bottom = height - 26,
    top = bottom - (width < 560 ? 53 : 69),
    B = top - 15;
  const curves = useMemo(
    () => model.lines.map((l) => curve(l, clock, since)),
    [model, clock, since],
  );
  const values = curves.flatMap((s) => s.map((p) => p.value));
  const high = Math.max(0.08, ...values),
    low = Math.min(-0.08, ...values);
  const raw = (high - low) / 4;
  const scale = 10 ** Math.floor(Math.log10(raw));
  const spacing =
    ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((i) => i * scale >= raw) ?? 10) *
    scale;
  const upper = Math.ceil(high / spacing),
    lower = Math.floor(low / spacing);
  const lastMinute = minuteAt(model.any.at(-1) || "15:00");
  const end = Math.max(5, lastMinute);
  const x = (t: string) => L + ((R - L) * minuteAt(t)) / end;
  const y = (p: number) =>
    T + ((B - T) * (upper - p / spacing)) / (upper - lower);
  const ticks =
    end >= 220
      ? width < 540
        ? ["09:30", "11:30", "15:00"]
        : ["09:30", "10:30", "11:30", "14:00", "15:00"]
      : end >= 100
        ? ["09:30", "10:30", "11:30", "14:00"]
        : end >= 45
          ? ["09:30", "10:00", "10:30", "11:00"]
          : ["09:30", "09:45", "10:00"];
  const labels = ticks.filter((t) => x(t) < R - (t === "11:30" ? 95 : 58));
  const last = model.any.at(-1);
  if (last && last !== "09:30") labels.push(last);
  const vertical = x(focus);
  const active = stock.trades.get(focus);
  const activeSize = active?.[metric];
  const maxSize = peak?.[metric] ?? 0;
  const step =
    clock === "snapshots"
      ? 10
      : (stock.step ??
        (stock.samples.length && stock.samples.every((q) => q.step === 5)
          ? 5
          : 1));
  const visible = model.times.filter(
    (t) => t >= (since || "09:30") && minuteAt(t) <= lastMinute,
  );
  function nearest(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const pos = ((event.clientX - rect.left) * width) / rect.width;
    return visible.reduce(
      (old, t) => (Math.abs(x(t) - pos) < Math.abs(x(old) - pos) ? t : old),
      visible[0],
    );
  }
  return (
    <div className="cp-strength-plot" ref={pane}>
      <VolumeTools
        line={stock}
        lines={model.lines}
        clock={clock}
        metric={metric}
        select={select}
        setMetric={setMetric}
        focus={focus}
        peak={peak}
        pin={pin}
      />
      <svg
        role="img"
        aria-label={
          model.lines.map((r) => r.name).join("、") +
          "分时涨幅，" +
          (since ? "基于 " + since : "相对昨收") +
          "，" +
          stock.name +
          (metric === "volume" ? "成交量" : "成交额")
        }
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        onPointerLeave={() => mark("")}
        onPointerCancel={() => mark("")}
        onPointerDown={(e) => {
          if (e.button === 0) {
            const t = nearest(e);
            if (t) pin(t);
          }
        }}
        onPointerMove={(e) => {
          const t = nearest(e);
          if (!t) return;
          if (e.buttons === 1) pin(t);
          else mark(t);
        }}
      >
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop
              offset="0%"
              stopColor="var(--studio-blue)"
              stopOpacity=".22"
            />
            <stop
              offset="100%"
              stopColor="var(--studio-blue)"
              stopOpacity=".01"
            />
          </linearGradient>
        </defs>
        {Array.from({ length: upper - lower + 1 }, (_, j) => j + lower).map(
          (k) => (
            <g key={k}>
              <line
                x1={L}
                y1={y(k * spacing)}
                x2={R}
                y2={y(k * spacing)}
                stroke={k ? "var(--border)" : "var(--muted)"}
                strokeDasharray={k ? "2 4" : "5 5"}
              />
              <text x={L - 9} y={y(k * spacing) + 4} textAnchor="end">
                {k === 0 ? "0%" : Number((k * spacing).toFixed(3)) + "%"}
              </text>
            </g>
          ),
        )}
        <VolumePlot
          metric={metric}
          bars={bars}
          peak={peak}
          step={step}
          left={L}
          right={R}
          top={top}
          bottom={bottom}
          end={end}
        />
        {labels.map((t, i) => (
          <text
            key={t}
            x={x(t)}
            y={height - 5}
            textAnchor={
              !i ? "start" : i === labels.length - 1 ? "end" : "middle"
            }
          >
            {t === "11:30" && end > 121 ? "11:30 / 13:00" : t}
          </text>
        ))}
        {end > 121 && (
          <line
            x1={x("11:30")}
            x2={x("11:30")}
            y1={T}
            y2={bottom}
            stroke="var(--border)"
            strokeDasharray="3 5"
          />
        )}
        {since && (
          <line
            x1={x(since)}
            y1={T}
            x2={x(since)}
            y2={bottom}
            stroke="var(--teal)"
            strokeDasharray="4 3"
          />
        )}
        {curves.map((line, j) => {
          const stock = model.lines[j];
          const d = line
            .map(
              (p) =>
                (p.start ? "M" : "L") +
                x(p.time).toFixed(2) +
                " " +
                y(p.value).toFixed(2),
            )
            .join(" ");
          return (
            <g
              key={stock.id}
              opacity={highlight && highlight !== stock.id ? 0.27 : 1}
            >
              {!j &&
                line.length > 1 &&
                curves.filter((c) => c.length).length === 1 &&
                !line.slice(1).some((p) => p.start) && (
                  <path
                    fill={`url(#${id})`}
                    d={
                      d +
                      ` L${x(line.at(-1)!.time)} ${B} L${x(line[0].time)} ${B} Z`
                    }
                  />
                )}
              <path
                d={d}
                fill="none"
                stroke={stock.color}
                strokeWidth={highlight === stock.id ? 3 : 2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {line.map((p, i) =>
                p.start ||
                i === line.length - 1 ||
                line[i + 1]?.start ||
                line.length <= 16 ? (
                  <circle
                    key={p.time}
                    r={line.length <= 16 ? 3.4 : 2.3}
                    cx={x(p.time)}
                    cy={y(p.value)}
                    fill={stock.color}
                  />
                ) : null,
              )}
            </g>
          );
        })}
        {focus && (
          <>
            <line
              x1={vertical}
              y1={T}
              x2={vertical}
              y2={bottom}
              stroke="var(--muted)"
              strokeDasharray="3 4"
              opacity={0.85}
            />
            {activeSize != null && activeSize > 0 && maxSize > 0 && active && (
              <circle
                className="cp-volume-marker"
                cx={vertical}
                cy={
                  bottom -
                  Math.max(0.7, (activeSize / maxSize) * (bottom - top))
                }
                r={3}
                fill={active.rise ? "var(--red)" : "var(--green)"}
                stroke="#eff6ff"
                strokeWidth={1.2}
              />
            )}
            <g
              transform={`translate(${Math.min(R - 27, Math.max(L + 27, vertical))},0)`}
            >
              <rect x="-26" width="52" height="19" fill="var(--text)" rx="4" />
              <text textAnchor="middle" y={14} className="cp-cursor">
                {focus}
              </text>
            </g>
            {curves.map((line, j) => {
              const q = line.find((p) => p.time === focus);
              return q ? (
                <circle
                  key={j}
                  cx={vertical}
                  cy={y(q.value)}
                  r="4.3"
                  fill={model.lines[j].color}
                  stroke="var(--surface)"
                  strokeWidth="1.5"
                >
                  <title>{`${model.lines[j].name} ${focus} ${pct(q.value)}`}</title>
                </circle>
              ) : null;
            })}
          </>
        )}
      </svg>
    </div>
  );
}
