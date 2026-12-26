import { MaStudioBands, MaStudioMarks } from "./MaStudioInk";
import { memo, useId, type ReactNode } from "react";
import { iceLabels } from "./studioBreadth";
import { studioLabels, type BoardMark } from "./studioLabels";
import { boardLabels, type BoardText } from "./studioEvents";
import { candleChange } from "../../components/candleChange";
import { compactQuantity, integer } from "../../lib/format";
import type { Row } from "../../lib/api";
import {
  clamp,
  colors as c,
  finite,
  fixed,
  labels,
  signalValue,
  trendColor,
  trendDash,
  type Geometry,
  type Scale,
  type Scene,
} from "./studioGeometry";

const xy = (x: number, y: number) => fixed(x) + " " + fixed(y);
const markStyle = {
  paintOrder: "stroke",
  stroke: "var(--surface)",
  strokeWidth: 3,
  strokeLinejoin: "round",
} as const;
const dollar = (n: number) => (finite(n) ? n.toFixed(2) : "—");
type InkProps = { g: Geometry; scene: Scene };
type MainProps = InkProps & { detailed: boolean };

function trace(
  g: Geometry,
  s: Scale,
  read: (b: Row, i: number) => number | null | undefined,
) {
  let path = "",
    first = true;
  g.rows.forEach((bar, i) => {
    const value = read(bar, g.range.first + i);
    if (!finite(value)) {
      first = true;
      return;
    }
    path += (first ? "M" : "L") + xy(g.x(g.range.first + i), s.y(value));
    first = false;
  });
  return path;
}
function Axis({ g, scale: s }: { g: Geometry; scale: Scale }) {
  const main = s.key === "main",
    kd = s.key === "kdj",
    mac = s.key === "macd",
    last = g.rows.at(-1)?.close;
  return (
    <>
      {!main && <line y1={s.t} y2={s.t} x2={g.width} stroke="var(--border)" />}
      {kd && (
        <>
          <rect
            x={g.left}
            y={s.y(100)}
            width={g.right - g.left}
            height={s.y(80) - s.y(100)}
            fill={c.up}
            opacity=".09"
          />
          <rect
            x={g.left}
            y={s.y(20)}
            width={g.right - g.left}
            height={s.y(0) - s.y(20)}
            fill={c.down}
            opacity=".09"
          />
        </>
      )}
      {s.levels.map((level) => {
        const y = s.y(level),
          label =
            s.key === "volume"
              ? compactQuantity(level)
              : s.key === "breadth"
                ? integer(level)
                : kd
                  ? level +
                    (g.small
                      ? ""
                      : level === 20
                        ? " 超卖"
                        : level === 80
                          ? " 超买"
                          : " 中轴")
                  : mac
                    ? "0"
                    : dollar(level);
        const show =
          s.available &&
          !(kd && s.h < 69 && level === 50) &&
          (!main || !finite(last) || Math.abs(s.y(last) - y) > 19);
        return (
          <g key={level}>
            <line
              x1={g.left}
              x2={g.right}
              y1={y}
              y2={y}
              stroke={mac || kd ? "var(--muted)" : "var(--grid)"}
              strokeDasharray={mac ? undefined : "3 3"}
              opacity={mac || kd ? 0.5 : 0.9}
            />
            {show && (
              <text
                x={g.width - 7}
                y={y + 3.5}
                textAnchor="end"
                fontSize={g.small ? 10.5 : 11.5}
                fill={c.dim}
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

/** Merged paths keep an all-history view as cheap to inspect as a short window. */
function Candles({ g, s }: { g: Geometry; s: Scale }) {
  const mini = s.key === "boll",
    w = clamp(g.gap * 0.62, 1, 15) * (mini ? 0.83 : 1);
  const path = { rise: "", fall: "", hollow: "", wickUp: "", wickDown: "" };
  const flags: ReactNode[] = [];
  for (const [i, b] of g.rows.entries()) {
    const mid = g.x(g.range.first + i);
    if (!mini && b.missing_market_sessions_before > 0)
      flags.push(
        <path
          key={"gap" + i}
          d={"M" + (mid - g.gap / 2) + " 0V" + g.mainH}
          stroke={c.amber}
          strokeDasharray="3 3"
          strokeWidth="1.2"
        />,
      );
    if (
      !mini &&
      (b.complete === false || b.noon_provisional || b.intraday_provisional)
    )
      flags.push(
        <rect
          key={"forming" + i}
          x={mid - g.gap / 2}
          y="0"
          width={g.gap}
          height={g.mainH}
          fill={c.amber}
          opacity=".11"
        />,
      );
    if (
      ![b.low, b.high, b.open, b.close].every(finite) ||
      b.low > Math.min(b.open, b.close) ||
      b.high < Math.max(b.open, b.close)
    )
      continue;
    const up = b.close >= b.open,
      h = Math.max(1, Math.abs(s.y(b.open) - s.y(b.close)));
    const y = s.y(Math.max(b.open, b.close));
    if (b.complete === false || b.noon_provisional || b.intraday_provisional) {
      const color = up ? c.up : c.down;
      const temporary = b.noon_provisional || b.intraday_provisional;
      flags.push(
        <g
          key={"partial" + i}
          opacity=".64"
          data-provisional={temporary ? "snapshot" : "forming"}
        >
          <line
            x1={mid}
            x2={mid}
            y1={s.y(b.high)}
            y2={s.y(b.low)}
            stroke={color}
            strokeWidth={mini ? 0.75 : 1.1}
          />
          <rect
            x={mid - w / 2}
            y={y}
            width={w}
            height={h}
            stroke={color}
            fill={up ? "var(--surface)" : color}
          />
          {temporary && (
            <rect
              x={mid - w / 2 - 3}
              width={w + 6}
              y={s.y(b.high) - 4}
              height={Math.max(8, s.y(b.low) - s.y(b.high) + 8)}
              strokeDasharray="3 2"
              stroke={c.amber}
              strokeWidth="1.5"
              fill="none"
            />
          )}
        </g>,
      );
      continue;
    }
    path[up ? "wickUp" : "wickDown"] +=
      "M" + xy(mid, s.y(b.high)) + "V" + fixed(s.y(b.low));
    path[up ? (w > 3 && h > 1.9 ? "hollow" : "rise") : "fall"] +=
      "M" +
      xy(mid - w / 2, y) +
      "h" +
      fixed(w) +
      "v" +
      fixed(h) +
      "h-" +
      fixed(w) +
      "Z";
  }
  return (
    <g data-candles={s.key} opacity={mini ? 0.55 : undefined}>
      {flags}
      <g strokeWidth={mini ? 0.75 : 1.1}>
        <path d={path.wickUp} stroke={c.up} />
        <path d={path.wickDown} stroke={c.down} />
      </g>
      <path
        d={path.hollow}
        fill="var(--surface)"
        stroke={c.up}
        strokeWidth={mini ? 0.85 : 1.3}
      />
      <path d={path.rise} fill={c.up} />
      <path d={path.fall} fill={c.down} />
    </g>
  );
}

/** A blank track is different from a flat zero line. Mark missing intervals
 * without replacing the real OHLC candles underneath BOLL. */
function GapBands({ g, scene, scale: s }: InkProps & { scale: Scale }) {
  const key = s.key;
  if (!s.available || !["boll", "kdj", "macd"].includes(key)) return null;
  const bands: ReactNode[] = [];
  let from = -1;
  for (let i = 0; i <= g.rows.length; i++) {
    const bar = g.rows[i];
    const missing =
      bar &&
      !finite(
        key === "boll"
          ? scene.boll.get(bar.date)?.middle
          : signalValue(bar, key === "kdj" ? "kdj_k" : "macd_dif"),
      );
    if (missing && from < 0) from = i;
    if (missing || from < 0) continue;
    const left = g.x(g.range.first + from) - g.gap / 2;
    const width = (i - from) * g.gap;
    bands.push(
      <g key={from} data-indicator-gap={key}>
        <rect
          x={left}
          y={s.top}
          width={width}
          height={s.bottom - s.top}
          fill={c.dim}
          opacity=".075"
        />
        <line
          x1={left}
          x2={left + width}
          y1={s.bottom}
          y2={s.bottom}
          stroke={c.dim}
          strokeDasharray="3 4"
        />
        {key !== "boll" && width > 56 && s.h >= 55 && (
          <text
            x={left + width / 2}
            y={(s.top + s.bottom) / 2 + 4}
            textAnchor="middle"
            fontSize={11}
            fill={c.dim}
          >
            待核验
          </text>
        )}
      </g>,
    );
    from = -1;
  }
  return <>{bands}</>;
}

function Subplot({ g, scene, scale: s }: InkProps & { scale: Scale }) {
  const key = s.key;
  if (key === "main") return null;
  if (!s.available)
    return (
      <text
        x={(g.left + g.right) / 2}
        y={s.t + s.h * 0.68}
        textAnchor="middle"
        fill={c.dim}
        fontSize={12}
      >
        {key === "macd" || key === "kdj"
          ? `${labels[key]} 暂缺 · 需 35 根连续可比${scene.period === "D" ? "报价" : scene.period === "W" ? "周K" : "月K"}`
          : "此窗口暂无可核的" + labels[key]}
      </text>
    );
  if (key === "boll")
    return (
      <>
        <Candles g={g} s={s} />
        {(["upper", "middle", "lower"] as const).map((k, i) => (
          <path
            key={k}
            fill="none"
            stroke={[c.up, c.cyan, c.green][i]}
            strokeWidth="1.65"
            strokeDasharray={k === "middle" ? "5 2" : undefined}
            d={trace(g, s, (b) => scene.boll.get(b.date)?.[k])}
          />
        ))}
      </>
    );
  const output: ReactNode[] = [];
  if (key !== "kdj") {
    const volumes = ["", ""],
      w = clamp(g.gap * 0.62, 1, 15);
    let prev = -100;
    for (const [i, b] of g.rows.entries()) {
      const x = g.x(g.range.first + i),
        value =
          key === "volume"
            ? b.volume
            : key === "macd"
              ? signalValue(b, "macd_hist")
              : (b.advancers ?? b.up_count);
      if (!finite(value)) continue;
      const up =
        key === "volume"
          ? b.close >= b.open
          : key === "macd"
            ? value >= 0
            : true;
      const y = Math.min(s.y(0), s.y(value)),
        h = Math.max(0.75, Math.abs(s.y(value) - s.y(0)));
      volumes[up ? 0 : 1] +=
        "M" +
        xy(x - w / 2, y) +
        "h" +
        fixed(w) +
        "v" +
        fixed(h) +
        "h-" +
        fixed(w) +
        "Z";
      const label =
        key === "volume" &&
        scene.showVolumeMarkers &&
        scene.markers?.get(b.date)?.label;
      if (label && x > g.left + 10 && x - prev > 30) {
        prev = x;
        output.push(
          <text
            key={"v" + i}
            x={x}
            y={Math.max(s.t + 31, y - 3)}
            style={markStyle}
            fill={label === "地量" ? c.cyan : c.amber}
            fontSize={g.small ? 10 : 10.5}
            fontWeight="580"
            textAnchor="middle"
          >
            {label}
          </text>,
        );
      }
    }
    if (key === "breadth") {
      for (const { bar, x, y, label, labelX, labelY } of iceLabels(g, s)) {
        output.push(
          <g key={"ice" + bar.date} data-breadth-ice={bar.date} fill={c.cyan}>
            <rect
              x={x - w / 2}
              y={y}
              width={w}
              height={Math.max(0.75, s.y(0) - y)}
            />
            {label && (
              <>
                {y - labelY >= 7 && (
                  <line
                    x1={labelX}
                    y1={labelY + 2}
                    x2={x}
                    y2={y}
                    stroke={c.cyan}
                  />
                )}
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor="middle"
                  style={markStyle}
                  fontSize={g.small || s.h < 50 ? 10 : 11}
                  fontWeight={650}
                >
                  冰点
                </text>
              </>
            )}
            <circle
              cx={x}
              cy={y}
              r={g.gap < 4 ? 1.65 : 2.55}
              stroke="var(--surface)"
              strokeWidth={1}
            />
          </g>,
        );
      }
    }
    output.unshift(
      <g key="v" opacity=".88">
        <path d={volumes[0]} fill={key === "breadth" ? c.blue : c.up} />
        <path d={volumes[1]} fill={c.down} />
      </g>,
    );
  }
  if (key === "kdj" || key === "macd") {
    for (const [i, k] of (key === "macd"
      ? ["macd_dif", "macd_dea"]
      : ["kdj_k", "kdj_d"]
    ).entries())
      output.push(
        <path
          key={k}
          fill="none"
          stroke={i ? c.blue : c.amber}
          strokeWidth={i ? 1.55 : 1.6}
          d={trace(g, s, (b) => signalValue(b, k))}
        />,
      );
    if (scene.showCrosses)
      for (const cross of scene.crosses[key]) {
        const index = g.byDate.get(cross.date);
        if (index === undefined || !g.has(index)) continue;
        const x = g.x(index),
          y = s.y(cross.value);
        output.push(
          <path
            key={"c" + index}
            d={
              "M" +
              xy(x - 4.3, y + (cross.rising ? 4 : -4)) +
              "h8.6L" +
              xy(x, y + (cross.rising ? -4.5 : 4.5)) +
              "Z"
            }
            stroke="var(--surface)"
            strokeWidth=".8"
            fill={cross.rising ? "var(--red)" : "var(--green)"}
          />,
        );
      }
    let tx = -100;
    if (scene.showDivergences)
      for (const b of g.rows) {
        for (const d of scene.divergences?.[key]?.get(b.date) || []) {
          const i = g.byDate.get(d.current.date),
            before = g.byDate.get(d.previous.date);
          if (i === undefined || !g.has(i)) continue;
          const x = g.x(i),
            y = s.y(d.current.indicator),
            top = d.kind === "top",
            color = top ? c.amber : c.cyan;
          output.push(
            <g key={"d" + d.kind + i}>
              {before !== undefined && (
                <line
                  x1={g.x(before)}
                  x2={x}
                  y1={s.y(d.previous.indicator)}
                  y2={y}
                  stroke={color}
                  strokeDasharray="4 3"
                />
              )}
              <path
                d={"M" + xy(x, y - 4.8) + "l4.8 4.8 -4.8 4.8 -4.8 -4.8Z"}
                fill={color}
              />
              {x - tx > 37 && (
                <text
                  x={clamp(x, g.left + 15, g.right - 15)}
                  y={clamp(y + (top ? 14 : -7), s.t + 30, s.t + s.h - 5)}
                  style={markStyle}
                  fontWeight="620"
                  textAnchor="middle"
                  fill={color}
                  fontSize={10.7}
                >
                  {top ? "顶背离" : "底背离"}
                </text>
              )}
            </g>,
          );
          if (x - tx > 37) tx = x;
        }
      }
  }
  return <>{output}</>;
}
const colorOf = (value: number | null) =>
  !finite(value) || value === 0
    ? c.dim
    : value > 0
      ? "var(--red)"
      : "var(--green)";
function boardMarks({ rows }: Geometry, scene: Scene) {
  const marks: BoardMark[] = [];
  if (!scene.marks) return marks;
  for (let i = rows.length - 1; i >= 0; i--) {
    const b = rows[i];
    for (const label of boardLabels(
      b,
      scene.marksByBar.get(b.date),
      scene.period,
    )) {
      const price = label.high ? b.high : b.low;
      if (!finite(price)) continue;
      const col =
        label.symbol === "broken" || label.symbol === "mixed"
          ? c.amber
          : label.symbol === "reference"
            ? c.violet
            : label.high
              ? "var(--red)"
              : "var(--green)";
      marks.push({ index: i, ...label, color: col });
    }
  }
  return marks;
}

// When even a single character would cover a neighbour, use shape as well
// as colour. The centre stays on that bar, clear of the actual wick.
const boardSymbols: Record<BoardText["symbol"], string> = {
  up: "M0 -4L4 3H-4Z",
  down: "M0 4L4 -3H-4Z",
  resealed: "M0 -4L4 0 0 4 -4 0Z",
  broken: "M-4 -3L-3 -4 0 -1 3 -4 4 -3 1 0 4 3 3 4 0 1 -3 4 -4 3 -1 0Z",
  "one-price": "M-3 -3H3V3H-3Z",
  reversal: "M0 -4L1 -1 4 -1 2 1 3 4 0 2 -3 4 -2 1 -4 -1 -1 -1Z",
  mixed: "M-4 -3H4L-4 3H4Z",
  reference: "M0 4L4 -3H-4Z",
};

// A vertical annotation can be mistaken for a candle wick. Only connect
// labels offset to the side, and leave the endpoint itself unobstructed.
function LabelLeader({
  ax,
  ay,
  x,
  y,
  color,
}: {
  ax: number;
  ay: number;
  x: number;
  y: number;
  color: string;
}) {
  const dx = x - ax,
    dy = y - ay;
  if (Math.abs(dx) < Math.max(9, Math.abs(dy) / 2)) return null;
  const gap = 5 / Math.hypot(dx, dy);
  return (
    <line
      data-label-leader=""
      x1={ax + dx * gap}
      y1={ay + dy * gap}
      x2={x}
      y2={y}
      stroke={color}
      strokeDasharray="2 2"
      opacity=".65"
      pointerEvents="none"
    />
  );
}

function MainPlot({ g, scene, detailed, clip }: MainProps & { clip: string }) {
  const { left, right, x, main: s, range, byDate, rows } = g;
  const zones: ReactNode[] = [],
    paths: ReactNode[] = [],
    marks: ReactNode[] = [];
  const layout = studioLabels(g, scene, detailed, boardMarks(g, scene));
  const quiet = layout.dense && !detailed;
  function putLine(
    line: Scene["trend"]["lines"][number],
    key: string,
    old = false,
  ) {
    const start = line.values.findIndex(finite),
      end = byDate.get(line.endDate);
    if (
      end === undefined ||
      start < 0 ||
      end < range.first ||
      start >= range.first + range.count
    )
      return;
    const col = old ? c.dim : trendColor(line.kind);
    const confirmed = byDate.get(line.confirmedOn) ?? start;
    paths.push(
      <g
        key={key}
        data-trend-line={key}
        opacity={old ? (quiet ? 0.45 : 0.72) : quiet ? 0.75 : 1}
      >
        {confirmed > start && (
          <line
            x1={x(start)}
            x2={x(confirmed)}
            y1={s.y(line.values[start]!)}
            y2={s.y(line.values[confirmed]!)}
            stroke={col}
            strokeWidth={1.25}
            opacity=".47"
            strokeDasharray="2 3"
          />
        )}
        <line
          x1={x(confirmed)}
          x2={x(end)}
          y1={s.y(line.values[confirmed]!)}
          y2={s.y(line.endPrice)}
          stroke={col}
          strokeWidth={old || quiet ? 1.15 : 1.65}
          strokeDasharray={old ? "5 5" : trendDash(line)}
        />
        <circle
          cx={x(end)}
          cy={s.y(line.endPrice)}
          r={2.5}
          fill={col}
          stroke="var(--surface)"
        />
      </g>,
    );
  }
  for (const z of scene.trend.zones) {
    if (!scene.visible.has(z.id)) continue;
    const start = byDate.get(z.startDate),
      end = byDate.get(z.endDate);
    if (start === undefined || end === undefined) continue;
    const x1 = Math.max(left, x(start)),
      x2 = Math.min(right, x(end)),
      y = s.y(z.low),
      color = trendColor(z.inside ? "observation" : z.kind),
      confirmed = z.confirmedOn && byDate.get(z.confirmedOn),
      from = typeof confirmed === "number" ? clamp(x(confirmed), x1, x2) : x1;
    if (x1 >= x2) continue;
    zones.push(
      <g key={z.id} data-trend-zone={z.id} opacity={quiet ? 0.65 : 1}>
        {[
          [x1, from],
          [from, x2],
        ].map(
          ([a, b], index) =>
            b > a && (
              <g key={index} opacity={index ? 1 : 0.42}>
                <rect
                  x={a}
                  width={b - a}
                  y={s.y(z.high)}
                  height={y - s.y(z.high)}
                  fill={color}
                  opacity=".17"
                />
                <path
                  d={`M${a} ${y}H${b}M${a} ${s.y(z.high)}H${b}`}
                  stroke={color}
                  strokeDasharray="2 2"
                />
              </g>
            ),
        )}
      </g>,
    );
  }
  for (const l of scene.trend.lines)
    if (scene.visible.has(l.id)) putLine(l, l.id);
  if (scene.trendEvents)
    scene.trend.events.forEach((evt, i) => {
      const id = "trend-event:" + i;
      if (scene.visible.has(id)) putLine(evt.line, id, true);
    });
  for (const line of scene.lines) {
    const y = s.y(line.price);
    paths.push(
      <line
        key={line.id}
        data-level={line.id}
        x1={left}
        x2={right}
        y1={y}
        y2={y}
        stroke={line.color}
        strokeWidth="1.15"
        strokeDasharray="6 4"
        opacity={quiet ? 0.7 : 1}
      >
        <title>{line.detail}</title>
      </line>,
    );
  }
  const waveColor =
    scene.wave[0]?.kind === "low" ? "var(--red)" : "var(--green)";
  function turnColor(t: Scene["wave"][number]) {
    return scene.turning
      ? c.dim
      : t.phase === "correction"
        ? c.violet
        : waveColor;
  }
  if (scene.wave.length) {
    const turning = scene.turning;
    const runs: { d: string; kind: string; color: string; dash?: string }[] =
      [];
    let segment: string | undefined,
      previous = "",
      suspended = true;
    for (const t of scene.wave) {
      const i = byDate.get(t.date);
      if (i === undefined) {
        suspended = true;
        continue;
      }
      const correction = t.phase === "correction",
        kind = turning ? "turns" : correction ? "correction" : "impulse";
      if (
        suspended ||
        runs.at(-1)?.kind !== kind ||
        (turning && segment !== t.segment_id)
      ) {
        runs.push({
          d: !suspended && correction && !turning ? "M" + previous : "",
          kind,
          color: turning ? c.dim : correction ? c.violet : waveColor,
          dash: turning ? "5 4" : correction ? "4 3" : undefined,
        });
      }
      previous = xy(x(i), s.y(t.price));
      const run = runs.at(-1)!;
      run.d += (run.d ? "L" : "M") + previous;
      segment = t.segment_id;
      suspended = false;
    }
    runs.forEach((run, i) =>
      paths.push(
        <path
          key={"wv" + i}
          data-wave-path={run.kind}
          fill="none"
          strokeWidth={turning ? (quiet ? 1.2 : 1.55) : 1.8}
          strokeDasharray={run.dash}
          stroke={run.color}
          opacity={quiet && turning ? 0.6 : 0.92}
          d={run.d}
        />,
      ),
    );
    for (const t of scene.wave) {
      const i = byDate.get(t.date);
      if (i === undefined || !g.has(i)) continue;
      marks.push(
        <circle
          key={t.date + t.kind}
          data-turn={t.date}
          cx={x(i)}
          cy={s.y(t.price)}
          r={turning ? (quiet ? 2.5 : 3) : 3.7}
          fill={turnColor(t)}
          stroke="var(--surface)"
        >
          <title>{`${t.date} · ${t.kind === "high" ? "高点" : "低点"} ${dollar(t.price)} · ${t.confirmed_at} 确认`}</title>
        </circle>,
      );
    }
  }
  for (const {
    index,
    high,
    x: cx,
    y: cy,
    text,
    symbol,
    color,
    caption,
  } of layout.boards) {
    const date = rows[index].date;
    marks.push(
      <g key={"event" + index + high} data-board-mark={date}>
        <title>{date + " · " + text}</title>
        {/* Include the spaces and stroke halo, which are not consistently
            hit-tested as SVG text by browsers. Use only the reserved box. */}
        {caption && (
          <rect
            x={caption.x - caption.w / 2}
            y={caption.y - caption.h / 2}
            width={caption.w}
            height={caption.h}
            fill="transparent"
          />
        )}
        {caption ? (
          <circle
            r={clamp(g.gap * 0.4, 1.8, 3.2)}
            cx={cx}
            cy={cy}
            fill={color}
            stroke="var(--surface)"
            strokeWidth={g.gap < 7 ? 0.8 : 1.3}
          />
        ) : (
          <path
            data-board-symbol={symbol}
            transform={`translate(${cx},${cy}) scale(${clamp(g.gap / 8, 0.7, 1)})`}
            d={boardSymbols[symbol]}
            fill={symbol === "reference" ? "var(--surface)" : color}
            stroke={symbol === "reference" ? color : "var(--surface)"}
            strokeWidth={symbol === "reference" ? 1.2 : 0.65}
          />
        )}
        {caption && (
          <text
            x={caption.x}
            y={caption.y + 4}
            fontSize={layout.size}
            textAnchor="middle"
            fill={color}
            fontWeight={630}
            style={markStyle}
          >
            {caption.text}
          </text>
        )}
      </g>,
    );
  }
  const pinColor = (i: number) =>
    scene.visible.has("trend-event:" + i) ? "var(--pop)" : "var(--blue)";
  const pinTitle = (i: number) => {
    const e = scene.trend.events[i];
    return [i + 1, e.date, e.label, dollar(e.price)].join(" · ");
  };
  const last = rows.at(-1),
    y = last && finite(last.close) ? s.y(last.close) : null;
  return (
    <>
      <g clipPath={clip}>
        {zones}
        {scene.maOverlay && <MaStudioBands g={g} overlay={scene.maOverlay} />}
        {paths}
        {!scene.clean && last && y != null && (
          <line
            x1={left}
            x2={right}
            y1={y}
            y2={y}
            stroke={colorOf(candleChange(last, scene.period).value)}
            strokeDasharray="3 4"
            opacity=".5"
          />
        )}
        {layout.pins.map((p) => (
          <LabelLeader
            key={p.index}
            ax={p.ax}
            ay={p.ay}
            x={p.x}
            y={p.y}
            color={pinColor(p.index)}
          />
        ))}
        {layout.points.map((p) => {
          const beside = Math.abs(p.ay - p.y) < 10;
          return (
            <LabelLeader
              key={p.ax + ":" + p.ay + ":" + p.high}
              ax={p.ax}
              ay={p.ay}
              x={beside ? clamp(p.ax, p.x - p.w / 2, p.x + p.w / 2) : p.x}
              y={beside ? p.y : p.y + (p.high ? 8 : -8)}
              color={c.dim}
            />
          );
        })}
        {scene.mas.map((n) => (
          <path
            key={n}
            data-ma={n}
            fill="none"
            stroke={"var(--ma" + n + ")"}
            strokeWidth={quiet ? 1.3 : n > 30 ? 1.75 : 1.45}
            opacity={quiet ? 0.8 : 1}
            d={trace(g, s, (b) => signalValue(b, "ma" + n))}
          />
        ))}
        <Candles g={g} s={s} />
        {marks}
        {scene.maOverlay && (
          <MaStudioMarks
            g={g}
            overlay={scene.maOverlay}
            points={layout.maPoints}
          />
        )}
        {layout.points.map((p) => {
          const color =
            p.turn && !scene.turning
              ? turnColor(p.turn)
              : p.extreme
                ? c.ink
                : c.dim;
          return (
            <g
              key={p.ax + ":" + p.ay + ":" + p.high}
              data-point-label={p.extreme ? "extreme" : "wave"}
            >
              <text
                x={p.x}
                y={p.y + 4}
                fill={color}
                fontSize={layout.size}
                fontWeight={p.extreme ? 630 : 560}
                textAnchor="middle"
                style={markStyle}
              >
                {p.text}
              </text>
            </g>
          );
        })}
        {layout.anchors.map(({ index, ax, ay }) => (
          <circle
            key={index}
            data-trend-hit={index}
            cx={ax}
            cy={ay}
            r={3.5}
            fill={pinColor(index)}
            stroke="var(--surface)"
            style={{ cursor: "pointer" }}
          >
            <title>{pinTitle(index)}</title>
          </circle>
        ))}
        {layout.pins.map(({ index, ax, ay, x, y, target }) => {
          const color = pinColor(index);
          return (
            <g key={index}>
              <circle
                cx={ax}
                cy={ay}
                r={2.4}
                fill={color}
                stroke="var(--surface)"
              />
              <g
                data-trend-hit={index}
                style={{ cursor: "pointer" }}
                transform={`translate(${x},${y})`}
              >
                <title>{pinTitle(index)}</title>
                <rect
                  x={-target / 2}
                  y={-target / 2}
                  width={target}
                  height={target}
                  fill="transparent"
                />
                <path
                  d="M0 -10L10 0 0 10 -10 0Z"
                  fill={color}
                  stroke="var(--surface)"
                  strokeWidth="1.3"
                />
                <text
                  y={3.5}
                  fill="var(--surface)"
                  fontSize={10.5}
                  fontWeight={700}
                  textAnchor="middle"
                >
                  {index + 1}
                </text>
              </g>
            </g>
          );
        })}
      </g>
      {layout.levels.map(({ line, x, y, w, text }) => (
        <g
          key={line.id}
          data-level-label={line.id}
          transform={`translate(${x - w / 2},${y})`}
        >
          <title>{line.detail}</title>
          {!layout.legend && (
            <line
              x1={w}
              y1={0}
              x2={w + 11}
              y2={s.y(line.price) - y}
              stroke={line.color}
            />
          )}
          <rect width={w} y={-9} height={18} rx={3} fill="var(--surface)" />
          <text
            x={4}
            y={4}
            color={line.color}
            fill="currentColor"
            fontSize={layout.size}
            fontWeight={610}
          >
            {text}
          </text>
        </g>
      ))}
      {layout.overflow > 0 && (
        <text
          x={g.width - 6}
          y={15}
          fontSize={layout.size}
          fill={c.dim}
          textAnchor="end"
        >
          另 {layout.overflow} 条
        </text>
      )}
    </>
  );
}

export const StudioInk = memo(function StudioInk({
  g,
  scene,
  detailed,
}: MainProps) {
  const id = "studio-" + useId().replace(/[^a-z0-9_-]/gi, "");
  const last = g.rows.at(-1),
    w = g.small ? 56 : 64;
  const y = last && finite(last.close) ? g.main.y(last.close) : null;
  const scales = [g.main, ...g.scales];
  return (
    <svg
      className="studio-graph"
      viewBox={"0 0 " + g.width + " " + g.H}
      width={g.width}
      height={g.H}
      aria-hidden="true"
    >
      <defs>
        {scales.map((s) => (
          <clipPath key={s.key} id={id + s.key}>
            <rect
              x={g.left}
              y={s.t + 1}
              width={g.right - g.left}
              height={s.h - 2}
            />
          </clipPath>
        ))}
      </defs>
      {g.ticks.map((i) => (
        <line
          key={i}
          x1={g.x(i)}
          y1={0}
          x2={g.x(i)}
          y2={g.chartH}
          stroke="var(--grid)"
          strokeDasharray="3 4"
          opacity=".7"
        />
      ))}
      {scales.map((s) => (
        <Axis key={s.key} g={g} scale={s} />
      ))}
      <MainPlot
        g={g}
        scene={scene}
        detailed={detailed}
        clip={"url(#" + id + "main)"}
      />
      {y != null && last ? (
        <g data-last-price={last.close}>
          <rect
            x={g.width - w - 3}
            y={y - 10}
            width={w}
            height={20}
            rx={4}
            fill={colorOf(candleChange(last, scene.period).value)}
          />
          <text
            x={g.width - w / 2 - 3}
            y={y + 4}
            textAnchor="middle"
            fontSize={g.small ? 11 : 11.5}
            fontWeight={620}
            fill="var(--surface)"
          >
            {dollar(last.close)}
          </text>
        </g>
      ) : (
        <text x={g.right - 6} y={16} textAnchor="end" fill={c.amber}>
          当期收盘未核
        </text>
      )}
      {g.scales.map((s) => (
        <g
          key={s.key}
          data-subplot={s.key}
          clipPath={"url(#" + id + s.key + ")"}
        >
          <GapBands g={g} scene={scene} scale={s} />
          <Subplot g={g} scene={scene} scale={s} />
        </g>
      ))}
    </svg>
  );
});
