import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChartBridge } from "./ChartBridge";
import type { ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Search,
  X,
} from "lucide-react";
import type { Num, Segment } from "./model";
import { count, fmt, pct, research, tint, tone } from "./model";

export function Seg<T extends string>({
  options,
  value,
  onChange,
  plain = false,
  label,
}: {
  options: readonly Segment<T>[];
  value: T;
  onChange: (v: T) => void;
  plain?: boolean;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={"cp-seg" + (plain ? " cp-underline" : "")}
    >
      {options.map(([key, text, n]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === value}
          onClick={() => onChange(key)}
        >
          {text}
          {n != null && <small>{count(n)}</small>}
        </button>
      ))}
    </div>
  );
}
export function Drop<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly Segment<T>[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <label className="cp-drop">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map(([k, s]) => (
          <option key={k} value={k}>
            {s}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </label>
  );
}
export function Find({
  value,
  onChange,
  label = "股票或代码",
  auto = false,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  auto?: boolean;
}) {
  return (
    <label className="cp-find">
      <Search size={15} />
      <input
        type="search"
        autoFocus={auto}
        aria-label={label}
        value={value}
        placeholder={label}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export function Paging({
  page,
  total,
  limit,
  set,
}: {
  page: number;
  total: number;
  limit: number;
  set: (v: number) => void;
}) {
  const max = Math.max(1, Math.ceil(total / limit));
  return max === 1 ? null : (
    <div className="cp-paging">
      <small>共 {count(total)} 条</small>
      <button
        title="上一页"
        disabled={page === 0}
        onClick={() => set(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      <span>
        {page + 1} / {max}
      </span>
      <button
        title="下一页"
        disabled={page + 1 >= max}
        onClick={() => set(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  );
}
export function Tag({ children, color }: { children: string; color?: string }) {
  return (
    <span className={"cp-tag cp-tone-" + (color || tone(children))}>
      {children}
    </span>
  );
}
export function P({ v, d = 2 }: { v?: Num; d?: number }) {
  return <span className={tint(v)}>{pct(v, d)}</span>;
}
export function Metric({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <span className="cp-stat">
      <small>{label}</small>
      <strong>{children}</strong>
    </span>
  );
}
export function Archive({
  hash = "",
  label = "调研原版",
}: {
  hash?: string;
  label?: string;
}) {
  return research ? (
    <a
      className="cp-link"
      href={"/__research/original.html" + hash}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label}
      <ExternalLink size={13} />
    </a>
  ) : null;
}
export function Note({
  children,
  error,
  reload,
}: {
  children?: ReactNode;
  error?: string;
  reload?: () => void;
}) {
  return (
    <div
      className={"cp-note" + (error ? " cp-warning" : "")}
      role={error ? "alert" : "status"}
    >
      {error || children || "正在核验本地行情…"}
      {error && reload && (
        <button className="cp-link" onClick={reload}>
          重试
        </button>
      )}
    </div>
  );
}
export function Dialog({
  title,
  sub,
  onClose,
  children,
  large = false,
}: {
  title: string;
  sub?: string;
  onClose: () => void;
  children: ReactNode;
  large?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  // A native dialog sits above the application drawer and makes it inert.
  // Yield the top layer while keeping the comparison and its cursor mounted.
  const chartOpen = useContext(ChartBridge)?.stockOpen ?? false;
  const resume = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (chartOpen) return;
    const el = ref.current!;
    const before = document.activeElement;
    el.showModal();
    if (resume.current && el.contains(resume.current))
      resume.current.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active))
        resume.current = active;
      el.close();
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, [chartOpen]);
  return (
    <dialog
      ref={ref}
      className={"cp-dialog" + (large ? " cp-wide" : "")}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div>
        <div className="cp-row cp-dialog-top">
          <div className="cp-inline">
            <h2 id={id}>{title}</h2>
            {sub && <small>{sub}</small>}
          </div>
          <button className="cp-icon" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="cp-dialog-body">{children}</div>
      </div>
    </dialog>
  );
}
export function Spark({ values, up }: { values: Num[]; up?: boolean }) {
  const ok = values.filter((x): x is number => x != null);
  if (ok.length < 2) return <span />;
  const min = Math.min(...ok),
    max = Math.max(...ok);
  const pts = values.map((v, i) =>
    v == null
      ? null
      : [
          2 + (i * 65) / (values.length - 1),
          max === min ? 12 : 21 - (18 * (v - min)) / (max - min),
        ],
  );
  const end = pts.at(-1);
  return (
    <svg
      className={"cp-spark " + (up == null ? "" : up ? "cp-up" : "cp-down")}
      viewBox="0 0 70 24"
      aria-hidden="true"
    >
      <path
        d={pts
          .map((p, i) => (p ? (pts[i - 1] ? "L" : "M") + p.join(" ") : ""))
          .join(" ")}
        stroke="currentColor"
        fill="none"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      {end && <circle cx={end[0]} cy={end[1]} r={2.2} fill="currentColor" />}
    </svg>
  );
}
type Line = {
  name: string;
  values: Num[];
  color?: string;
  dashed?: boolean;
  fill?: boolean;
};
export type Plot = {
  width: number;
  top: number;
  bottom: number;
  right: number;
  x: (i: number) => number;
  y: (value: number) => number;
  lines: Line[];
  hover: number | null;
};
export function Lines({
  labels,
  lines,
  selected,
  onPick,
  unit = "%",
  height = 205,
  breaks = [],
  pauses = [],
  unavailable,
  annotations,
}: {
  labels: string[];
  lines: Line[];
  selected?: number;
  onPick?: (i: number) => void;
  unit?: string;
  height?: number;
  breaks?: number[];
  pauses?: number[];
  unavailable?: string[];
  annotations?: {
    describe: (index: number) => string;
    draw: (plot: Plot) => ReactNode;
  };
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const host = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(680),
    [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = host.current!;
    const update = () => setWidth(Math.max(220, el.clientWidth || 680));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const count = labels.length;
  const all = lines
    .flatMap((t) => t.values)
    .filter((n): n is number => n != null && Number.isFinite(n));
  const bridges = pauses.filter(
    (j) =>
      j > 0 &&
      j < count &&
      !breaks.includes(j) &&
      lines.some(
        (line) =>
          Number.isFinite(line.values[j - 1]) &&
          Number.isFinite(line.values[j]),
      ),
  );
  // Only shade positions with no plotted series. A complete side must stay
  // visible if the other pool is partial. Never mark unreplayed positions.
  const holes: { from: number; to: number; label: string }[] = [];
  unavailable?.forEach((label, j) => {
    if (
      j > (selected ?? count - 1) ||
      lines.some((l) => Number.isFinite(l.values[j]))
    )
      return;
    const prior = holes.at(-1);
    if (
      prior &&
      prior.to === j - 1 &&
      prior.label === label &&
      !pauses.includes(j) &&
      !breaks.includes(j)
    )
      prior.to = j;
    else holes.push({ from: j, to: j, label });
  });
  const top = bridges.length ? 25 : 18,
    bottom = height - 30,
    right = width - (width > 385 ? 60 : 46),
    left = 9;
  const high = Math.max(...all, 0),
    low = Math.min(...all, 0),
    spread = high - low || 1;
  const max = high + spread * 0.06,
    min = low - spread * 0.06;
  const x = (j: number) =>
    count > 1 ? left + ((right - left) * j) / (count - 1) : (left + right) / 2;
  const y = (v: number) => top + ((bottom - top) * (max - v)) / (max - min);
  const pos = Math.min(count - 1, Math.max(0, hover ?? selected ?? count - 1));
  const step = Math.max(
    1,
    Math.ceil((count - 1) / Math.max(1, Math.floor((right - left) / 66))),
  );
  const label = (v: number) => fmt(v, unit === "只" ? 0 : 1) + unit;
  const desc = lines.map((l) => l.name).join("、");
  const readout = (line: Line) => {
    const value = line.values[pos];
    return value == null || !Number.isFinite(value)
      ? (unavailable?.[pos] ?? "—")
      : fmt(value, unit === "只" ? 0 : 2) + unit;
  };
  const near = (e: React.MouseEvent<SVGSVGElement>) => {
    // Off-centre labels on the first and last point still select their own tick.
    const anchor =
      annotations && (e.target as Element).closest("[data-line-index]");
    if (anchor) return Number(anchor.getAttribute("data-line-index"));
    const rect = e.currentTarget.getBoundingClientRect();
    const local = ((e.clientX - rect.left) * width) / (rect.width || width);
    return Math.max(
      0,
      Math.min(
        count - 1,
        Math.round(((local - left) / (right - left)) * (count - 1)),
      ),
    );
  };
  useEffect(() => setHover(null), [selected]);
  return (
    <div ref={host} className="cp-lines" onMouseLeave={() => setHover(null)}>
      {all.length ? (
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role={onPick ? "slider" : "img"}
          aria-label={desc}
          aria-valuemin={onPick ? 0 : undefined}
          aria-valuemax={onPick ? count - 1 : undefined}
          aria-valuenow={onPick ? pos : undefined}
          aria-valuetext={
            onPick
              ? [
                  labels[pos],
                  ...lines.map((l) => l.name + " " + readout(l)),
                  ...(annotations ? [annotations.describe(pos)] : []),
                ].join("，")
              : undefined
          }
          tabIndex={0}
          onMouseMove={(e) => setHover(near(e))}
          onMouseLeave={() => setHover(null)}
          onClick={(e) => {
            onPick?.(near(e));
            if (annotations) setHover(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              setHover(
                Math.max(
                  0,
                  Math.min(count - 1, pos + (e.key === "ArrowLeft" ? -1 : 1)),
                ),
              );
            }
            if (e.key === "Enter") {
              onPick?.(pos);
              if (annotations) setHover(null);
            }
            if (e.key === "Escape") setHover(null);
          }}
          onBlur={() => setHover(null)}
        >
          {bridges.map((j) => (
            <g key={j} data-session-pause="true">
              <title>午休前后都有记录，虚线只对照两端</title>
              <rect
                x={x(j - 1)}
                y={top}
                width={x(j) - x(j - 1)}
                height={bottom - top}
                fill="currentColor"
                opacity=".065"
              />
              <text x={(x(j - 1) + x(j)) / 2} y={top - 8} textAnchor="middle">
                跨午休
              </text>
            </g>
          ))}
          {holes.map(({ from, to, label }) => {
            const start = x(Math.max(0, from - 0.4));
            const stop = x(Math.min(count - 1, to + 0.4));
            return (
              <g key={from} data-replay-gap={label} color="var(--amber)">
                <title>
                  {labels[from]}
                  {from !== to && "–" + labels[to]} · {label}
                </title>
                <rect
                  x={start}
                  y={top}
                  width={stop - start}
                  height={bottom - top}
                  fill="currentColor"
                  opacity=".055"
                />
                {stop - start >= label.length * 12 + 8 && (
                  <text
                    x={(start + stop) / 2}
                    y={top + (bottom - top) * 0.32}
                    textAnchor="middle"
                  >
                    {label}
                  </text>
                )}
              </g>
            );
          })}
          {(high === low ? [0.5] : [0, 0.5, 1]).map((f) => {
            const v = low + (high - low) * f;
            return (
              <g key={f}>
                <path
                  d={`M${left} ${y(v)}H${right}`}
                  stroke="currentColor"
                  strokeDasharray="4 5"
                  opacity=".23"
                />
                <text x={width - 1} y={y(v) + 4} textAnchor="end">
                  {label(v)}
                </text>
              </g>
            );
          })}
          {high > 0 && low < 0 && (
            <path
              stroke="currentColor"
              d={`M${left} ${y(0)}H${right}`}
              opacity=".23"
            />
          )}
          {labels.map((s, j) =>
            j === count - 1 ||
            (j % step === 0 && j <= count - 1 - step * 0.58) ? (
              <text
                key={j}
                x={x(j)}
                y={height - 7}
                textAnchor={
                  j === 0 ? "start" : j === count - 1 ? "end" : "middle"
                }
              >
                {s}
              </text>
            ) : null,
          )}
          {lines.map((line, t) => {
            const color = line.color || (t ? "#72bff8" : "#4ee5c7");
            const segments: number[][] = [];
            line.values.forEach((v, j) => {
              if (v == null || !Number.isFinite(v) || j >= count) return;
              if (
                !segments.length ||
                segments.at(-1)?.at(-1) !== j - 1 ||
                breaks.includes(j) ||
                pauses.includes(j)
              )
                segments.push([]);
              segments.at(-1)!.push(j);
            });
            return (
              <g key={t}>
                <defs>
                  <linearGradient id={id + "g" + t} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity=".27" />
                    <stop offset="100%" stopColor={color} stopOpacity=".015" />
                  </linearGradient>
                </defs>
                {bridges.map((j) => {
                  const a = line.values[j - 1],
                    b = line.values[j];
                  return a != null &&
                    b != null &&
                    Number.isFinite(a) &&
                    Number.isFinite(b) ? (
                    <line
                      key={j}
                      data-session-bridge="true"
                      x1={x(j - 1)}
                      y1={y(a)}
                      x2={x(j)}
                      y2={y(b)}
                      stroke={color}
                      strokeWidth={2}
                      strokeDasharray="4 5"
                      opacity={0.8}
                    >
                      <title>午间至 13:30，两端均有记录</title>
                    </line>
                  ) : null;
                })}
                {segments.map((seg, u) => {
                  const path =
                    "M" +
                    seg.map((j) => x(j) + "," + y(line.values[j]!)).join(" L");
                  return (
                    <g key={u}>
                      {line.fill && (
                        <path
                          d={path + ` V${bottom} H${x(seg[0])} Z`}
                          fill={`url(#${id}g${t})`}
                        />
                      )}
                      <path
                        d={path}
                        stroke={color}
                        strokeWidth={t ? 2 : 2.6}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={line.dashed ? "5 5" : undefined}
                        fill="none"
                      />
                      {seg.map((j) =>
                        count <= 21 || pos === j || seg.length === 1 ? (
                          <circle
                            key={j}
                            cx={x(j)}
                            cy={y(line.values[j]!)}
                            r={pos === j ? 4.5 : 2.2}
                            fill={color}
                          />
                        ) : null,
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
          {pos >= 0 && (
            <path
              d={`M${x(pos)} ${top - 4}V${bottom}`}
              stroke="currentColor"
              opacity=".54"
              strokeDasharray="3 4"
            />
          )}
          {annotations?.draw({ width, top, bottom, right, x, y, lines, hover })}
        </svg>
      ) : (
        <Note>所选时段没有可比报价</Note>
      )}
      {count > 0 && (
        <div className="cp-chart-key">
          <span>{labels[pos]}</span>
          {lines.map((q, i) => (
            <span key={i}>
              <i
                style={{ background: q.color || (i ? "#72bff8" : "#4ee5c7") }}
              />
              {q.name} <b>{readout(q)}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Keep the selected date inside this strip, without scrolling the page or moving focus. */
export function Strip({
  className,
  children,
  identity,
  inset = 0,
  tail = false,
}: {
  className: string;
  children: ReactNode;
  identity?: string;
  inset?: number;
  tail?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    function align(node: HTMLDivElement) {
      if (node.clientWidth === 0 || node.scrollWidth <= node.clientWidth)
        return;
      if (tail) {
        node.scrollLeft = node.scrollWidth;
        return;
      }
      const selected = node.querySelector<HTMLElement>(
        'button[aria-pressed="true"]',
      );
      if (!selected) return;
      const rect = node.getBoundingClientRect(),
        hit = selected.getBoundingClientRect();
      if (hit.left < rect.left + inset - 1 || hit.right > rect.right + 1)
        node.scrollLeft +=
          hit.left -
          rect.left -
          inset -
          (node.clientWidth - inset - hit.width) / 2;
    }
    align(el);
    const resize = new ResizeObserver(() => align(el));
    resize.observe(el);
    return () => resize.disconnect();
  }, [identity, inset, tail]);
  return (
    <div className={className} ref={host}>
      {children}
    </div>
  );
}
