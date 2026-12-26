import { useLayoutEffect, useId, useRef, useState } from "react";
import {
  ChartLine,
  ChevronRight,
  Clock3,
  Maximize2,
  Table2,
} from "lucide-react";
import { Sheet } from "./DeskControls";
import {
  benchmark,
  deltaY,
  integer,
  measures,
  numbersAt,
  signed,
  yi,
  type Measure,
  type Series,
  type Point,
} from "./answerEvidence";
import "./AnswerChart.css";

export type ShowPoint = (tab: Measure, slot: string) => void;
const colors = [
  ["var(--up)", "var(--down)"],
  ["var(--yellow)", "var(--blue)", "var(--aqua)", "var(--purple)"],
  ["var(--yellow)"],
];
const labels = [["上涨", "下跌"], benchmark.map((v) => v[2]), ["累计成交额"]];
const fmt = (v: number | null, tab: Measure) =>
  v === null
    ? "—"
    : tab === 1
      ? signed(v) + "%"
      : tab === 0
        ? integer(v)
        : yi(v * 1e8) + " 亿元";

function axis(values: number[], tab: Measure) {
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values);
  const unit = Math.max((max - min) / 4, tab === 0 ? 1 : 0.01);
  const base = 10 ** Math.floor(Math.log10(unit));
  const candidate =
    ([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * base >= unit) ??
      10) * base;
  const step = tab === 0 ? Math.ceil(candidate) : candidate;
  const lo = Math.floor(min / step),
    hi = Math.max(Math.ceil(max / step), lo + 1);
  const marks = Array.from({ length: hi - lo + 1 }, (_, i) => (hi - i) * step);
  return { marks, min: lo * step, max: hi * step };
}

function Plot({
  series,
  tab,
  index,
  select,
  show,
}: {
  series: Series;
  tab: Measure;
  index: number;
  select: (i: number) => void;
  show: ShowPoint;
}) {
  const host = useRef<HTMLDivElement>(null);
  const fillId = useId();
  const [[width, height], size] = useState([640, 155]);
  useLayoutEffect(() => {
    const el = host.current!;
    const resize = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0)
        size((prev) =>
          prev[0] === el.clientWidth && prev[1] === el.clientHeight
            ? prev
            : [el.clientWidth, el.clientHeight],
        );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, []);
  const rows = series.points,
    current = rows[index],
    last = rows.length - 1;
  const lines = rows.map((r) => numbersAt(r, tab)),
    raw = lines.flat().filter((n): n is number => n !== null);
  const { marks, min, max } = axis(raw, tab);
  const narrow = width < 425,
    left = tab === 1 ? 49 : width < 360 && tab === 0 ? 34 : 46,
    right = width < 346 ? 10 : 23;
  const end = height - 28,
    top = 13;
  const n = Math.max(1, last),
    step = (width - right - left) / n;
  const x = (i: number) => left + (last ? i : 0.5) * step,
    y = (v: number) => top + ((max - v) / (max - min)) * (end - top);
  const move = (clientX: number) => {
    const rect = host.current!.getBoundingClientRect();
    const pos = ((clientX - rect.left) * width) / rect.width;
    select(Math.max(0, Math.min(last, Math.round((pos - left) / step))));
  };
  const active = numbersAt(current, tab);
  const formatTick = (k: number) =>
    tab === 1
      ? Number(k.toFixed(3)) + "%"
      : k.toLocaleString("zh-CN", {
          useGrouping: !narrow,
          maximumFractionDigits: 2,
        });
  const valueText =
    current.label +
    " " +
    (current.frame
      ? active.map((v, j) => labels[tab][j] + fmt(v, tab)).join("，")
      : current.reason);
  const ticksEvery = Math.max(1, Math.ceil((width < 346 ? 50 : 52) / step));
  return (
    <div
      className="plot"
      ref={host}
      role="slider"
      aria-label={measures[tab] + "，方向键选择档位，回车核对"}
      tabIndex={0}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={index}
      aria-valuetext={valueText}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" || e.buttons) move(e.clientX);
      }}
      onPointerDown={(e) => move(e.clientX)}
      onKeyDown={(e) => {
        const i = (
          {
            ArrowLeft: index - 1,
            ArrowDown: index - 1,
            ArrowRight: index + 1,
            ArrowUp: index + 1,
            Home: 0,
            End: last,
          } as Record<string, number>
        )[e.key];
        if (typeof i === "number") {
          e.preventDefault();
          e.stopPropagation();
          select(Math.min(last, Math.max(i, 0)));
        }
        if (e.key === "Enter") {
          e.preventDefault();
          show(tab, current.slot);
        }
      }}
    >
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {marks.map((k) => (
          <g key={k}>
            <line
              x1={left}
              x2={width - right}
              y1={y(k)}
              y2={y(k)}
              stroke="var(--chartline)"
              strokeDasharray={k ? "3 4" : undefined}
            />
            <text x={left - 7} y={y(k) + 4} textAnchor="end">
              {formatTick(k)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const draw =
            i === last ||
            (i % ticksEvery === 0 &&
              (last - i) * step >= (right < 20 ? 61 : 44));
          const hole = lines[i].every((v) => v === null),
            w = Math.min(step * 0.8, 42);
          return (
            <g key={r.slot}>
              {hole && (
                <>
                  <rect
                    x={x(i) - w / 2}
                    y={top}
                    height={end - top}
                    width={w}
                    fill="var(--chartline)"
                    opacity=".45"
                  />
                  {w >= 27 && (
                    <text x={x(i)} y={(end + top) / 2} textAnchor="middle">
                      {r.reason === "缺档" ? "缺档" : "—"}
                    </text>
                  )}
                </>
              )}
              {draw && (
                <text
                  x={x(i)}
                  y={height - 6}
                  textAnchor={
                    last > 0 && i === last && right < 20 ? "end" : "middle"
                  }
                  className={i === index ? "current" : ""}
                >
                  {r.label}
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={x(index)}
          x2={x(index)}
          y1={top}
          y2={end}
          stroke="var(--strongline)"
          strokeDasharray="4 3"
        />
        {labels[tab].map((label, j) => {
          const color = colors[tab][j];
          const id = fillId + j;
          return (
            <g key={label} stroke={color} fill={color}>
              {tab !== 1 && (
                <defs>
                  <linearGradient
                    id={id}
                    x1="0"
                    y1={top}
                    x2="0"
                    y2={end}
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stopColor={color} stopOpacity=".2" />
                    <stop offset="100%" stopColor={color} stopOpacity="0" />
                  </linearGradient>
                </defs>
              )}
              {lines.map((vs, i) => {
                const v = vs[j],
                  prev = lines[i - 1]?.[j];
                if (v === null || prev == null) return null;
                const d = `M${x(i - 1)} ${y(prev)} L${x(i)} ${y(v)}`;
                return (
                  <g key={i}>
                    {tab !== 1 && (
                      <path
                        d={d + ` L${x(i)} ${end} L${x(i - 1)} ${end}Z`}
                        fill={`url(#${id})`}
                        stroke="none"
                      />
                    )}
                    <path
                      d={d}
                      fill="none"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}
              {lines.map((vs, i) =>
                vs[j] === null ? null : (
                  <g key={i}>
                    {i === index && (
                      <circle cx={x(i)} cy={y(vs[j])} r="7.5" opacity=".15" />
                    )}
                    <circle
                      cx={x(i)}
                      cy={y(vs[j])}
                      r={i === index ? 4.2 : 2.9}
                      fill={i === index ? color : "var(--plot)"}
                      stroke={i === index ? "var(--plot)" : color}
                      strokeWidth="1.7"
                    />
                  </g>
                ),
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
function DataRows({
  points,
  tab,
  index,
  show,
}: {
  points: Point[];
  tab: Measure;
  index: number;
  show: ShowPoint;
}) {
  const names =
    tab === 0
      ? ["上涨", "下跌", "平盘", "有效"]
      : tab === 1
        ? benchmark.map((v) => v[1])
        : ["累计成交额", "当日可比", "前日同档可比", "差额"];
  return (
    <div
      className="data-scroller"
      tabIndex={0}
      aria-label="分档数据，可左右滚动"
    >
      <table>
        <thead>
          <tr>
            <th>时点</th>
            {names.map((v, i) => (
              <th key={v} aria-label={v}>
                {tab === 1 ? (
                  <>
                    <span className="long-index">{v}</span>
                    <span className="short-index">{benchmark[i][2]}</span>
                  </>
                ) : (
                  v
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => {
            const f = p.frame,
              c = f?.comparison;
            const cells =
              tab === 0
                ? [
                    ...numbersAt(p, tab),
                    f?.breadth?.flat ?? null,
                    f?.breadth?.valid ?? null,
                  ].map((v) => fmt(v, tab))
                : tab === 1
                  ? numbersAt(p, tab).map((v) => fmt(v, tab))
                  : [
                      f?.turnover ? yi(f.turnover.yuan) : "—",
                      c ? yi(c.today) : "—",
                      c ? yi(c.yesterday) : "—",
                      c ? deltaY(c.delta) : "—",
                    ];
            return (
              <tr key={p.slot} aria-current={i === index || undefined}>
                <th>
                  <button type="button" onClick={() => show(tab, p.slot)}>
                    {p.label}
                  </button>
                </th>
                {f ? (
                  cells.map((cell, j) => <td key={j}>{cell}</td>)
                ) : (
                  <td colSpan={names.length}>{p.reason}</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Chart({
  series,
  show,
  expanded = false,
  initial = 0,
  slot,
  table = false,
}: {
  series: Series;
  show: ShowPoint;
  expanded?: boolean;
  initial?: Measure;
  slot?: string;
  table?: boolean;
}) {
  const { points } = series;
  const [tab, choose] = useState(initial);
  const [asTable, setTable] = useState(table);
  const [index, select] = useState(() =>
    slot && points.some((x) => x.slot === slot)
      ? points.findIndex((x) => x.slot === slot)
      : points.length - 1,
  );
  const [zoom, setZoom] = useState(false);
  const p = points[index] ?? points.at(-1)!;
  const gaps = points.filter((x) => !x.frame);
  const unavailable = points.some(
    (x) => x.frame && numbersAt(x, tab).includes(null),
  );
  const title = measures[tab];
  return (
    <>
      <figure className="answer-chart" aria-label={title + " · " + series.date}>
        <div className="figbar">
          <div className="measure" role="group" aria-label="图表指标">
            {measures.map((m, i) => (
              <button
                type="button"
                key={m}
                aria-pressed={tab === i}
                onClick={() => choose(i as Measure)}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="fig-tools">
            {[ChartLine, Table2, ...(expanded ? [] : [Maximize2])].map(
              (Icon, i) => {
                const text = ["图表", "表格", "放大图表"][i];
                return (
                  <button
                    type="button"
                    title={text}
                    aria-label={text}
                    className="ia-icon"
                    aria-pressed={i === 2 ? undefined : asTable === (i === 1)}
                    onClick={() =>
                      i === 2 ? setZoom(true) : setTable(i === 1)
                    }
                    key={i}
                  >
                    <Icon size={16} />
                  </button>
                );
              },
            )}
          </div>
        </div>
        {asTable ? (
          <DataRows points={points} index={index} tab={tab} show={show} />
        ) : (
          <>
            <div className="readout" data-tab={tab}>
              {p.frame ? (
                labels[tab].map((label, i) => (
                  <span
                    key={label}
                    style={{ "--dot": colors[tab][i] } as React.CSSProperties}
                  >
                    {label}
                    <b>{fmt(numbersAt(p, tab)[i], tab)}</b>
                  </span>
                ))
              ) : (
                <span className="missing">{p.reason}</span>
              )}
              {tab === 0 && p.frame?.breadth && (
                <span className="flat">
                  平盘 <b>{integer(p.frame.breadth.flat)}</b>
                </span>
              )}
              <time>
                <Clock3 size={13} />
                {p.label}
              </time>
            </div>
            <Plot
              series={series}
              tab={tab}
              index={index}
              select={select}
              show={show}
            />
          </>
        )}
        <figcaption>
          <span>
            {asTable
              ? (tab === 2 ? "单位为亿元，" : "") + "点击时点核对"
              : "按采样档位排列"}
            {gaps.map((g) => "，" + g.label + " " + g.reason).join("")}
            {unavailable ? "，部分指标未留存" : ""}
          </span>
          <button type="button" onClick={() => show(tab, p.slot)}>
            核对数据
            <ChevronRight size={14} />
          </button>
        </figcaption>
      </figure>
      {zoom && (
        <ChartDialog
          series={series}
          tab={tab}
          slot={p.slot}
          table={asTable}
          close={() => setZoom(false)}
          show={show}
        />
      )}
    </>
  );
}

export function ChartDialog({
  series,
  tab,
  slot,
  show,
  close,
  table = true,
}: {
  series: Series;
  tab: Measure;
  slot: string;
  table?: boolean;
  show: ShowPoint;
  close: () => void;
}) {
  return (
    <Sheet
      title={series.date + " · 盘中快照"}
      close={close}
      classes="studio-zoom"
    >
      <div className="studio-skin">
        <Chart
          series={series}
          initial={tab}
          slot={slot}
          table={table}
          expanded
          show={(t, s) => {
            close();
            show(t, s);
          }}
        />
      </div>
    </Sheet>
  );
}
