import MarketToolEntry from "../core-observation/MarketToolEntry";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "../../components/ChartMas.css";
import type { PointerEvent } from "react";
import {
  ChartCandlestick,
  ChartSpline,
  List,
  Maximize2,
  Minus,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import { COMPACT_MAS, MA_WINDOWS } from "../../components/chartPreferences";
import { useChartPreferences } from "../../components/useChartPreferences";
import { chartSinceReturn } from "../../components/chartSinceReturn";
import { chartSessionDistance } from "../../components/chartSessionDistance";
import { candleExtremeChange } from "../../components/candleExtremeChange";
import { Modal } from "../../components/UI";
import { compactQuantity, num, percent, tone } from "../../lib/format";
import { displayBars, finite, indexNames, pathFor, periods } from "./deskData";
import type { PlotData, Period, Quote } from "./deskData";
import { clamp } from "./studioGeometry";
import "./IndexChart.css";

import CompactMacd, { compactIndicator } from "./CompactMacd";
import CompactChartTable from "./CompactChartTable";

function color(bar: Quote) {
  return bar.close > bar.open
    ? "var(--rise)"
    : bar.close < bar.open
      ? "var(--fall)"
      : "var(--steady)";
}
function Change({ value }: { value: number | null }) {
  return <b className={tone(value)}>{percent(value)}</b>;
}

function CompactReading({
  row,
  data,
  x,
  width,
  height,
  period,
  pinned,
  temporary,
  replay,
  chartBasis,
}: {
  row: Quote;
  data: PlotData;
  x: number;
  width: number;
  height: number;
  period: Period;
  pinned: boolean;
  temporary?: string;
  replay: boolean;
  chartBasis?: string;
}) {
  const extended = width >= 380 && height > 225;
  const box = useRef<HTMLDivElement>(null);
  const distance = chartSessionDistance(row, data);
  const ret =
    extended && !replay
      ? chartSinceReturn(row, { ...data, instrument: { kind: data.kind } })
      : null;
  const ext = candleExtremeChange(row, period);
  const temp = row.noon_provisional || row.intraday_provisional;
  const rate = (v: number) =>
    finite(row.prev_close) && row.prev_close > 0
      ? (v / row.prev_close - 1) * 100
      : null;
  const state = temp
    ? (temporary || "当档") + " 临时"
    : row.complete === false
      ? "未完结"
      : extended && finite(distance.days)
        ? "距截止日 " + distance.days + " 个交易日"
        : periods[period];
  useLayoutEffect(() => {
    if (!box.current) return;
    const tip = box.current;
    tip.style.left =
      clamp(
        x > width * 0.5 ? x - tip.offsetWidth - 12 : x + 12,
        3,
        width - tip.offsetWidth - 4,
      ) + "px";
    tip.style.top = clamp(height - tip.offsetHeight - 3, 2, 10) + "px";
  }, [row, x, width, height, pinned, chartBasis]);
  return (
    <div ref={box} className="compact-reading" role="tooltip">
      <div>
        <b>{row.date}</b>
        {pinned && <em>固定</em>}
        <span>{chartBasis || state}</span>
      </div>
      {chartBasis && extended && <div>{state}</div>}
      <div>
        <span>
          开 <b>{num(row.open)}</b>
        </span>
        <span>
          {temp ? "当档" : "收"} <b>{num(row.close)}</b>
        </span>
      </div>
      <div>
        <span>
          高 <b>{num(row.high)}</b>
        </span>
        <Change value={temp ? rate(row.high) : ext.high.value} />
      </div>
      <div>
        <span>
          低 <b>{num(row.low)}</b>
        </span>
        <Change value={temp ? rate(row.low) : ext.low.value} />
      </div>
      <div>
        {temp ? "当档涨幅" : periods[period].slice(0, 1) + "涨跌幅"}
        <Change value={row.change_pct} />
      </div>
      {ret?.end && (
        <div>
          至 {ret.end}
          {ret.value == null ? (
            <span title={ret.reason}>累计待核</span>
          ) : (
            <Change value={ret.value} />
          )}
        </div>
      )}
      <div>
        成交额<b>{compactQuantity(row.amount)}</b>
      </div>
      {extended && finite(row.volume) && (
        <div>
          成交量
          <b>
            {compactQuantity(row.volume, data.volume_unit || "（单位待核验）")}
          </b>
        </div>
      )}
    </div>
  );
}
type Gesture = {
  x: number;
  offset: number;
  id: number;
  touch: boolean;
  moved: boolean;
  prior: number | null;
};

export default function IndexChart({
  data,
  id,
  full = false,
  stock = false,
  replay,
  chartBasis,
  name = indexNames[id],
  date,
  period,
  change,
  open,
  error,
  retry,
}: {
  data: PlotData | null;
  id: string;
  full?: boolean;
  stock?: boolean;
  chartBasis?: string;
  name?: string;
  date: string;
  period: Period;
  change: (value: Period) => void;
  error: string;
  retry: () => void;
} & (
  | { replay?: never; open: () => void }
  | { replay: { live: boolean; temporary?: string }; open?: never }
)) {
  const [type, setType] = useState<"candle" | "line">("candle");
  const [measure, setMeasure] = useState<"amount" | "volume">("amount");
  const [tool, setTool] = useState<"options" | "list" | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [viewportHeight, setViewportHeight] = useState(900);
  useLayoutEffect(() => {
    if (!stock || full) return;
    const measure = () => setViewportHeight(window.innerHeight);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [stock, full]);
  const [zoom, setZoom] = useState(1);
  const [cursor, setCursor] = useState<number | null>(null);
  const [fixed, pin] = useState(false);
  const [shift, setShift] = useState(0);
  const drag = useRef<Gesture | null>(null);
  const { preferences, update, hasStockMas, hasIndexMas } =
    useChartPreferences();
  const sector = !stock && !indexNames[id];
  const group = stock ? "个股" : sector ? "板块" : "指数",
    key = stock ? "stockMas" : "indexMas";
  const mas: readonly number[] = (stock ? hasStockMas : hasIndexMas)
    ? preferences[key]
    : COMPACT_MAS;
  const buttons = mas.some((n) => n === 30 || n === 250)
    ? MA_WINDOWS
    : COMPACT_MAS;
  const panelKey = stock ? "stockPanels" : "indexPanels";
  const panels = preferences[panelKey],
    macd = panels.includes("macd");
  function toggleMacd() {
    update({
      [panelKey]: macd
        ? panels.filter((k) => k !== "macd")
        : [...panels, "macd"],
    });
  }
  const all = useMemo(
    () => (replay ? (data?.bars ?? []) : displayBars(data)),
    [data, !!replay],
  );
  const mobile = width < 520;
  const goal = Math.max(
    13,
    Math.round(((width - (mobile ? 70 : 85)) / (full ? 10 : 11.8)) * zoom),
  );
  const length = Math.min(goal, all.length);
  const skip = clamp(shift, 0, all.length - length);
  const bars = all.slice(all.length - length - skip, all.length - skip);
  const gaps =
    period === "D"
      ? bars.reduce(
          (n, row, i) =>
            i > 0 &&
            Number.isSafeInteger(row.missing_market_sessions_before) &&
            row.missing_market_sessions_before > 0
              ? n + row.missing_market_sessions_before
              : n,
          0,
        )
      : 0;
  const selected =
    cursor == null ? bars.length - 1 : clamp(cursor, 0, bars.length - 1);
  const bar = bars[selected],
    last = bars.at(-1);
  const left = mobile ? 10 : 17,
    right = mobile ? 58 : 70,
    inner = Math.max(left + 60, width - right);
  const baseHeight = mobile
    ? 262
    : full
      ? Math.min(538, Math.max(385, Math.round(width * 0.385)))
      : stock && macd
        ? clamp(Math.round(viewportHeight * 0.96) - 545, 232, 314)
        : 314;
  const height =
    baseHeight +
    (macd ? (mobile || (stock && viewportHeight < 830) ? 98 : 110) : 0);
  const floor = baseHeight - 27,
    frameBottom = height - 27,
    volumeH = Math.round(baseHeight * (sector ? 0.16 : 0.177));
  const top = 12,
    high = floor - volumeH - 29;
  const span = (inner - left) / Math.max(length, 1);
  const x = (i: number) => left + (i + 0.5) * span;
  const visible = bars.flatMap((row) =>
    [
      row.low,
      row.high,
      ...mas.map((ma) => compactIndicator(row, "ma" + ma)),
    ].filter(finite),
  );
  const lo = visible.length ? Math.min(...visible) : 0,
    hi = visible.length ? Math.max(...visible) : 1;
  const delta = (hi - lo || Math.max(1, lo * 0.01)) * 0.09,
    min = lo - delta,
    max = hi + delta;
  const count = high - top > 215 ? 5 : 4,
    cols = Math.min(mobile ? 4 : width < 760 ? 6 : 7, length);
  const ticks = Array.from(
    { length: count + 1 },
    (_, i) => max - ((max - min) * i) / count,
  );
  const y = (value: number) =>
    top + ((max - value) / (max - min)) * (high - top);
  const peak = Math.max(1, ...bars.map((row) => row[measure]).filter(finite));
  const dates = Array.from({ length: cols }, (_, i) =>
    Math.round(((length - 1) * i) / (cols - 1 || 1)),
  );
  const reset = () => {
    pin(false);
    setCursor(null);
    drag.current = null;
  };
  function scale(multiplier: number) {
    reset();
    setZoom((v) =>
      clamp(
        v * multiplier,
        0.12,
        Math.max(1, (250 * 13) / Math.max(100, width - 85)),
      ),
    );
  }
  function toggle(window: number) {
    const next = mas.includes(window)
      ? mas.filter((n) => n !== window)
      : [...mas, window];
    update({ [key]: next });
  }
  useLayoutEffect(() => {
    const node = plot.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) =>
      setWidth(Math.max(100, Math.round(entries[0].contentRect.width))),
    );
    observer.observe(node);
    setWidth(node.clientWidth || 800);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    reset();
    setShift(0);
    setZoom(1);
    setTool(null);
  }, [date, id, period, data?.snapshot_id, replay?.temporary, chartBasis]);
  useEffect(() => {
    if (!fixed || tool) return;
    const release = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        !plot.current?.contains(document.activeElement)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      reset();
    };
    window.addEventListener("keydown", release, true);
    return () => window.removeEventListener("keydown", release, true);
  }, [fixed, tool]);
  const aim = (e: PointerEvent<SVGSVGElement>) =>
    clamp(
      Math.floor(
        (e.clientX - e.currentTarget.getBoundingClientRect().left - left) /
          span,
      ),
      0,
      length - 1,
    );
  const refresh = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary) return;
    const d = drag.current;
    if (!d) {
      if (!fixed && e.pointerType !== "touch") setCursor(aim(e));
      return;
    }
    if (d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 5) d.moved = true;
    if (d.moved && !d.touch)
      setShift(clamp(d.offset + Math.round(dx / span), 0, all.length - length));
    setCursor(aim(e));
  };
  const volume = (b: Quote) =>
    compactQuantity(b.volume, data?.volume_unit || "（单位待核验）");
  const label = stock
    ? chartBasis || (replay ? "未复权" : undefined)
    : undefined;
  const kind = stock ? (label ? label + " · 元" : "元") : "来源指数 · 点";
  return (
    <section
      className="desk-box desk-chart"
      data-desk-section={group + "走势"}
      aria-label={replay ? name + " 当档 K 线" : name + group + "走势"}
    >
      <div className="desk-cardhead">
        {replay ? (
          <div className="wrap">
            <h2>{replay.live ? "个股回放" : "收盘行情"}</h2>
            {label && <span className="tag">{label}</span>}
            {replay.temporary && (
              <span className="tag amber">{replay.temporary}临时柱</span>
            )}
          </div>
        ) : (
          <h2>
            {name} <code>{id}</code>
            {full && bar && (
              <small className={tone(bar.change_pct)}>　{num(bar.close)}</small>
            )}
          </h2>
        )}
        <div className="desk-tools">
          <div
            className="desk-seg"
            role="group"
            aria-label={replay ? "回放周期" : group + "周期"}
          >
            {(Object.keys(periods) as Period[]).map((p) => (
              <button
                type="button"
                key={p}
                aria-pressed={period === p}
                onClick={() => change(p)}
              >
                {periods[p]}
              </button>
            ))}
          </div>
          {!replay && (
            <>
              <button
                type="button"
                className="desk-icon"
                title={type === "candle" ? "切换收盘折线" : "切换 K 线"}
                aria-label={type === "candle" ? "切换收盘折线" : "切换 K 线"}
                onClick={() => setType(type === "candle" ? "line" : "candle")}
              >
                {type === "candle" ? (
                  <ChartSpline size={17} />
                ) : (
                  <ChartCandlestick size={17} />
                )}
              </button>
              <button
                type="button"
                className="desk-icon"
                aria-label="图表显示设置"
                title="图表显示设置"
                aria-expanded={tool === "options"}
                onClick={() => setTool(tool === "options" ? null : "options")}
              >
                <SlidersHorizontal size={17} />
              </button>
            </>
          )}
          {!full && !stock && !replay && !sector && (
            <MarketToolEntry tool="replay" date={date} indexId={id} compact />
          )}
          {open && (
            <button
              type="button"
              className="desk-icon"
              aria-label="完整看图"
              title="完整看图 · 划线、波浪与技术指标"
              onClick={open}
            >
              <Maximize2 size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="desk-ohlc">
        {bar && (
          <>
            {label && !replay && (
              <small className="compact-basis">{label}</small>
            )}
            <time dateTime={bar.date} title={bar.date}>
              {bar.date.slice(5)}
            </time>
            <span>
              开 <b>{num(bar.open)}</b>
            </span>
            <span>
              高 <b>{num(bar.high)}</b>
            </span>
            <span>
              低 <b>{num(bar.low)}</b>
            </span>
            <span>
              {bar.noon_provisional ? "当档" : "收"} <b>{num(bar.close)}</b>
            </span>
            <span className={tone(bar.change_pct)}>
              {percent(bar.change_pct)}
            </span>
            {bar.complete === false && (
              <small>
                {bar.noon_provisional
                  ? "当档临时柱"
                  : bar.provisional
                    ? "形成中 · 试算"
                    : bar.week_closed === false || bar.month_closed === false
                      ? "形成中"
                      : "覆盖不足"}
              </small>
            )}
            {gaps > 0 && (
              <small title="仅按实际报价作图。完整看图可以核对缺口及切换严格交易日。">
                区间缺 {gaps} 个交易日报价
              </small>
            )}
            {data?.reason && <small title={data.reason}>{data.reason}</small>}
            {skip > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShift(0);
                  setCursor(null);
                }}
              >
                回到末根
              </button>
            )}
          </>
        )}
      </div>
      <div
        ref={plot}
        className="desk-plot"
        tabIndex={bar ? 0 : -1}
        role="group"
        aria-label={
          group + " K 线，方向键逐根查看，拖动平移，加减键缩放，回车或点击固定"
        }
        onBlur={() => {
          if (!drag.current) reset();
        }}
        onKeyDown={(e) => {
          if (
            !bar ||
            e.ctrlKey ||
            e.altKey ||
            e.metaKey ||
            ![
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
              "Escape",
              "Enter",
              " ",
              "+",
              "=",
              "-",
            ].includes(e.key)
          )
            return;
          if (e.key === "Escape" && !fixed) return;
          e.preventDefault();
          e.stopPropagation();
          if (
            e.key === "Escape" ||
            ((e.key === " " || e.key === "Enter") && fixed)
          )
            return reset();
          if (e.key === "+" || e.key === "=" || e.key === "-")
            return scale(e.key === "-" ? 1.35 : 0.75);
          pin(true);
          if (e.key === "Home" || e.key === "End") {
            setShift(e.key === "Home" ? all.length - length : 0);
            setCursor(e.key === "Home" ? 0 : length - 1);
            return;
          }
          const move =
            e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          const next = selected + move;
          if (next < 0 || next >= length)
            setShift(clamp(skip - move, 0, all.length - length));
          setCursor(clamp(next, 0, length - 1));
        }}
      >
        {bar && last ? (
          <>
            <svg
              width="100%"
              height={height}
              viewBox={"0 0 " + width + " " + height}
              role="img"
              aria-label={
                name +
                " " +
                periods[period] +
                " " +
                bar.date +
                (bar.noon_provisional ? " 当档 " : " 收盘 ") +
                num(bar.close)
              }
              onPointerMove={refresh}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                plot.current?.focus({ preventScroll: true });
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  id: e.pointerId,
                  x: e.clientX,
                  offset: skip,
                  touch: e.pointerType === "touch",
                  moved: false,
                  prior: fixed ? selected : null,
                };
                pin(false);
                setCursor(aim(e));
              }}
              onPointerUp={(e) => {
                const d = drag.current;
                if (!d || d.id !== e.pointerId) return;
                const i = aim(e),
                  hold = d.moved ? d.touch : d.prior !== i;
                drag.current = null;
                pin(hold);
                setCursor(hold || d.moved ? i : null);
              }}
              onLostPointerCapture={(e) => {
                if (drag.current?.id === e.pointerId) reset();
              }}
              onPointerCancel={reset}
              onPointerLeave={() => {
                if (!fixed && !drag.current) setCursor(null);
              }}
              onDoubleClick={() => {
                setShift(0);
                setZoom(1);
                reset();
              }}
            >
              {ticks.map((tick, i) => (
                <g key={i}>
                  <path
                    d={"M" + left + " " + y(tick) + "H" + inner}
                    stroke="var(--grid)"
                    strokeDasharray="4 4"
                  />
                  {Math.abs(y(tick) - y(last.close)) >= 17 && (
                    <text x={width - 1} y={y(tick) + 4} textAnchor="end">
                      {num(tick, hi > 300 ? 0 : 2)}
                    </text>
                  )}
                </g>
              ))}
              {dates.map((n, i) => (
                <g key={n}>
                  {i > 0 && i < cols - 1 && (
                    <path
                      d={"M" + x(n) + " " + top + "V" + frameBottom}
                      stroke="var(--grid)"
                      strokeDasharray="3 4"
                    />
                  )}
                  <text
                    x={i === 0 ? left : i === cols - 1 ? inner : x(n)}
                    y={height - 5}
                    textAnchor={
                      i === 0 ? "start" : i === cols - 1 ? "end" : "middle"
                    }
                  >
                    {period === "M"
                      ? bars[n].date.slice(2, 7).replace("-", "/")
                      : bars[n].date.slice(5).replace("-", "/")}
                  </text>
                </g>
              ))}
              {bars.map((b, i) => {
                const w = clamp(span * 0.64, 1, 16);
                const size = finite(b[measure])
                  ? (Math.max(0, b[measure]) / peak) * volumeH
                  : 0;
                return (
                  <g key={b.date} fill={color(b)}>
                    {b.noon_provisional && (
                      <rect
                        data-temporary={b.date}
                        x={x(i) - span * 0.48}
                        y={2}
                        width={span * 0.96}
                        height={floor - 2}
                        strokeDasharray="4 3"
                        stroke="var(--sun-ink)"
                        fill="var(--sun-soft)"
                        fillOpacity=".55"
                      />
                    )}
                    {(replay || type === "candle") && (
                      <>
                        <line
                          x1={x(i)}
                          x2={x(i)}
                          y1={y(b.high)}
                          y2={y(b.low)}
                          stroke={color(b)}
                          strokeWidth={1.25}
                        />
                        <rect
                          x={x(i) - w / 2}
                          width={w}
                          y={y(Math.max(b.open, b.close))}
                          height={Math.max(
                            1.25,
                            Math.abs(y(b.open) - y(b.close)),
                          )}
                          opacity={b.complete === false ? 0.55 : 1}
                        />
                      </>
                    )}
                    {size > 0 && (
                      <rect
                        x={x(i) - w / 2}
                        width={w}
                        y={floor - size}
                        height={size}
                        opacity=".62"
                        rx={0.7}
                      />
                    )}
                  </g>
                );
              })}
              {!replay && type === "line" && (
                <path
                  d={pathFor(
                    bars.map((b) => b.close),
                    x,
                    y,
                  )}
                  stroke="var(--text)"
                  fill="none"
                  strokeWidth={1.5}
                />
              )}
              {mas.map((n) => (
                <path
                  key={n}
                  d={pathFor(
                    bars.map((b) => compactIndicator(b, "ma" + n)),
                    x,
                    y,
                  )}
                  fill="none"
                  stroke={"var(--ma" + n + ")"}
                  strokeWidth={1.45}
                />
              ))}
              <text x={left} y={floor - volumeH - 6}>
                {measure === "amount"
                  ? "成交额 " + compactQuantity(bar.amount)
                  : "成交量 " + volume(bar)}
              </text>
              <path
                d={"M" + left + " " + floor + "H" + inner}
                stroke="var(--grid)"
              />
              {macd && (
                <CompactMacd
                  bars={bars}
                  selected={selected}
                  x={x}
                  left={left}
                  right={inner}
                  top={floor}
                  bottom={frameBottom}
                  span={span}
                  width={width}
                />
              )}
              {cursor !== null && (
                <path
                  d={
                    "M" +
                    x(selected) +
                    " " +
                    top +
                    "V" +
                    frameBottom +
                    "M" +
                    left +
                    " " +
                    y(bar.close) +
                    "H" +
                    inner
                  }
                  stroke="var(--muted)"
                  strokeDasharray="3 3"
                />
              )}
              <path
                d={"M" + left + " " + y(last.close) + "H" + (inner + 3)}
                stroke="var(--muted)"
                opacity=".6"
                strokeDasharray="2 3"
              />
              <rect
                x={inner + 3}
                y={y(last.close) - 11}
                height={21}
                width={right - 3}
                rx={4}
                fill="var(--pop)"
              />
              <text
                x={inner + right / 2}
                y={y(last.close) + 4}
                textAnchor="middle"
                className="desk-price-label"
              >
                {num(last.close)}
              </text>
            </svg>
            {cursor !== null && data && (
              <CompactReading
                row={bar}
                data={data}
                chartBasis={label}
                x={x(selected)}
                width={width}
                height={height}
                period={period}
                pinned={fixed}
                temporary={replay?.temporary}
                replay={!!replay}
              />
            )}
          </>
        ) : (
          <div className="desk-pending" role="status">
            {error ||
              data?.reason ||
              (data ? "该周期尚无已核验的行情" : "正在读取" + group + "行情…")}
            {error && (
              <button type="button" onClick={retry}>
                重新读取
              </button>
            )}
          </div>
        )}
      </div>
      <div className="desk-chartfoot">
        <div className="desk-ma" role="group" aria-label={group + "均线"}>
          {buttons.map((n) => (
            <button
              type="button"
              key={n}
              data-ma-window={n}
              aria-pressed={mas.includes(n)}
              onClick={() => toggle(n)}
            >
              <i />
              MA{n}
              {mas.includes(n) && bar && (
                <span>{num(compactIndicator(bar, "ma" + n))}</span>
              )}
            </button>
          ))}
        </div>
        <div className="desk-tools">
          <button
            type="button"
            aria-label={"缩小" + group + "图"}
            disabled={length >= all.length}
            onClick={() => scale(1.35)}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            aria-label={"放大" + group + "图"}
            disabled={length <= 13}
            onClick={() => scale(0.75)}
          >
            <Plus size={15} />
          </button>
          {!replay && (
            <button
              type="button"
              aria-label={group + "行情表"}
              aria-expanded={tool === "list"}
              onClick={() => setTool(tool === "list" ? null : "list")}
            >
              <List size={16} />
            </button>
          )}
        </div>
      </div>
      {tool && (
        <Modal
          title={
            tool === "options" ? "图表显示" : name + " · " + periods[period]
          }
          onClose={() => setTool(null)}
          wide={tool === "list"}
        >
          {tool === "options" ? (
            <div className="modal-body compact-chart-options">
              <div>
                <h3>主图类型</h3>
                <div className="desk-seg" role="group" aria-label="主图类型">
                  <button
                    type="button"
                    aria-pressed={type === "candle"}
                    onClick={() => setType("candle")}
                  >
                    K 线
                  </button>
                  <button
                    type="button"
                    aria-pressed={type === "line"}
                    onClick={() => setType("line")}
                  >
                    收盘线
                  </button>
                </div>
              </div>
              <div>
                <h3>下方柱状图</h3>
                <div className="desk-seg" role="group" aria-label="柱状图类型">
                  <button
                    type="button"
                    aria-pressed={measure === "amount"}
                    onClick={() => setMeasure("amount")}
                  >
                    成交额
                  </button>
                  <button
                    type="button"
                    aria-pressed={measure === "volume"}
                    onClick={() => setMeasure("volume")}
                  >
                    成交量
                  </button>
                </div>
              </div>
              <div>
                <h3>移动平均线</h3>
                <div className="desk-ma">
                  {MA_WINDOWS.map((n) => (
                    <button
                      type="button"
                      key={n}
                      data-ma-window={n}
                      aria-pressed={mas.includes(n)}
                      onClick={() => toggle(n)}
                    >
                      <i />
                      MA{n}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <h3>MACD 副图</h3>
                <button
                  type="button"
                  className="btn small"
                  aria-pressed={macd}
                  onClick={toggleMacd}
                >
                  {macd ? "隐藏 MACD" : "显示 MACD"}
                </button>
              </div>
              <p>
                {stock
                  ? label
                    ? "个股使用" + label + "报价。"
                    : ""
                  : "指数使用原始点位。"}
                {sector
                  ? "板块指数按市场交易日计算。"
                  : "日 K 均线使用实际报价序列。"}
                周、月按周期计，未完成的柱只作观察。
              </p>
              <p>
                简图默认显示 MA5、MA10、MA20、MA60 和
                MACD（12、26、9）。手动选择与同类完整图同步，预热不足留空。图表设置不改策略和回测。
              </p>
              {measure === "volume" && !all.some((b) => finite(b.volume)) && (
                <p>来源没有可核验的成交量，柱状图留空。</p>
              )}
            </div>
          ) : (
            <div className="modal-body compact-chart-table">
              <p>
                {kind} · 最近 {all.length} 根报价 · 金额单位为亿元
              </p>
              <CompactChartTable bars={all} buttons={buttons} macd={macd} />
            </div>
          )}
          <div className="modal-footer">
            <button
              type="button"
              className="btn primary"
              onClick={() => setTool(null)}
            >
              {tool === "options" ? "完成" : "返回图表"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
