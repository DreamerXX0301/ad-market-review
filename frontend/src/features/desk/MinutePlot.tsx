import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { compactQuantity, num, percent, tone } from "../../lib/format";
import { clamp, colors as c, fixed } from "./studioGeometry";
import type { PlotRow, Studies } from "./minuteSeries";

export type PlotSettings = {
  metric: "volume" | "amount";
  kd: "KDJ" | null;
  macd: boolean;
  boll?: boolean;
};

/** One selected point. Totals stop at this point, even in a full-day view. */
export function TrendReadout({
  row,
  previous = false,
}: {
  row: PlotRow;
  previous?: boolean;
}) {
  const delta = (row.close / row.reference - 1) * 100;
  return (
    <div
      className="minute-ticker minute-readout minute-trend-readout"
      aria-label="分时读数"
    >
      <span className="minute-trend-price">
        <strong>{row.time}</strong>
        <span>
          价 <b className={tone(delta)}>{num(row.close)}</b>
        </span>
        <span>
          {previous ? "较昨收" : "较开盘"}{" "}
          <b className={tone(delta)}>{percent(delta)}</b>
        </span>
        <span className="minute-average">
          均价 <b>{num(row.mean)}</b>
        </span>
      </span>
      <span>
        <span>
          量 <b>{compactQuantity(row.volume, "股")}</b>
        </span>
        <span>
          额 <b>{compactQuantity(row.amount, "元")}</b>
        </span>
      </span>
      <span>
        <span>
          累计量 <b>{compactQuantity(row.traded, "股")}</b>
        </span>
        <span>
          累计额 <b>{compactQuantity(row.totalAmount, "元")}</b>
        </span>
      </span>
    </div>
  );
}

const grid = "var(--border)";
const barColor = (up: boolean) => (up ? c.up : c.down);
const vs = (p: number, base: number) => 100 * (p / base - 1);

type Layout = ReturnType<typeof layout>;
function layout(
  rows: PlotRow[],
  total: number,
  line: boolean,
  multi: boolean,
  w: number,
  h: number,
  settings: PlotSettings,
) {
  const small = w < 600;
  const top = 15,
    floor = h - 24,
    boll = !line && !!settings.boll,
    panes = 1 + Number(boll) + Number(!!settings.kd) + Number(settings.macd);
  const paneH = Math.floor(
    ((floor - top) * [0, 0.245, 0.385, 0.495, 0.57][panes]) / panes,
  );
  const sub = floor - paneH * panes,
    bottom = sub - 11;
  const centered = !multi && line && total === 241;
  const base = rows[0].reference;
  let high = base,
    low = base,
    max = 0,
    highest = 0,
    lowest = 0;
  const starts: number[] = [];
  const segments: number[] = [];
  rows.forEach((row, i) => {
    const hi = line ? row.close : row.high!,
      lo = line ? row.close : row.low!;
    high = Math.max(high, hi, row.mean ?? hi);
    low = Math.min(low, lo, row.mean ?? lo);
    if (hi > (line ? rows[highest].close : rows[highest].high!)) highest = i;
    if (lo < (line ? rows[lowest].close : rows[lowest].low!)) lowest = i;
    max = Math.max(max, row[settings.metric]);
    if (row.start) starts.push(i);
    if (row.start || row.gapBefore) segments.push(i);
  });
  const pad = Math.max(0.02, (high - low) * 0.06);
  if (line && !multi) {
    const range = Math.max(0.03, base - low, high - base) * 1.075;
    high = base + range;
    low = base - range;
  } else {
    high += pad;
    low -= pad;
  }
  // The price and BOLL scales share the same time axis. Reserve the
  // thousands separator and four integer digits even on narrow screens.
  const left = small ? (high >= 900 ? 55 : 43) : 62;
  const right = w - left - 3;
  const dx = (right - left) / Math.max(1, total - (centered ? 1 : 0));
  const offset = (i: number) => rows[i]?.slot ?? i;
  const x = (i: number) =>
    fixed(left + (offset(i) + (centered ? 0 : 0.5)) * dx);
  const width = Math.max(0.7, Math.min(18, dx * 0.69));
  const y = (p: number) =>
    fixed(top + ((high - p) * (bottom - top)) / (high - low));
  return {
    small,
    left,
    right,
    top,
    floor,
    paneH,
    sub,
    bollTop: boll ? sub + paneH : null,
    kdTop: sub + paneH * (boll ? 2 : 1),
    bottom,
    centered,
    dx,
    x,
    width,
    base,
    high,
    low,
    y,
    max,
    starts,
    segments,
    offset,
    highest,
    lowest,
    w,
    h,
  };
}

function track(
  rows: PlotRow[],
  g: Layout,
  value: (b: PlotRow) => number | null | undefined,
  at: (v: number) => number,
  daily = false,
) {
  let connect = false,
    path = "";
  rows.forEach((b, i) => {
    const v = value(b);
    if (v == null) {
      connect = false;
      return;
    }
    path +=
      (connect && !b.gapBefore && !b.reset && (!daily || !b.start)
        ? "L"
        : "M") +
      g.x(i) +
      " " +
      at(v);
    connect = true;
  });
  return path;
}

function volumeBars(rows: PlotRow[], g: Layout, settings: PlotSettings) {
  const { x, width, sub, paneH, max } = g;
  const vol = ["", ""];
  const zero = sub + paneH - 5;
  for (const [i, b] of rows.entries()) {
    const u = Number(
      b.close >=
        (b.open ?? (b.start ? b.reference : (rows[i - 1]?.close ?? b.close))),
    );
    const x0 = x(i);
    const v = b[settings.metric];
    if (v > 0)
      vol[u] +=
        "M" +
        x0 +
        " " +
        zero +
        "V" +
        fixed(zero - Math.max(0.7, (v / Math.max(1, max)) * (paneH - 22)));
  }
  return vol.map((d, i) => (
    <g key={i} stroke={barColor(!!i)}>
      <path d={d} strokeWidth={width} opacity={0.78} />
    </g>
  ));
}

function candles(rows: PlotRow[], g: Layout, y = g.y, width = g.width) {
  const candle = ["", ""],
    wick = ["", ""];
  for (const [i, b] of rows.entries()) {
    if (b.open !== null && b.high !== null && b.low !== null) {
      const u = Number(b.close >= b.open),
        x0 = g.x(i);
      wick[u] += "M" + x0 + " " + y(b.high) + "V" + y(b.low);
      const a = y(Math.max(b.open, b.close)),
        h = fixed(Math.max(1, Math.abs(y(b.open) - y(b.close))));
      candle[u] +=
        "M" +
        fixed(x0 - width / 2) +
        " " +
        a +
        "h" +
        fixed(width) +
        "v" +
        h +
        "h-" +
        fixed(width) +
        "Z";
    }
  }
  return [0, 1].map((i) => {
    const color = barColor(!!i);
    return (
      <g key={i} stroke={color}>
        {wick[i] && <path d={wick[i]} />}
        {candle[i] && (
          <path
            d={candle[i]}
            strokeWidth={width > 2 ? 1 : 0}
            fill={i && width > 2 ? "var(--surface)" : color}
          />
        )}
      </g>
    );
  });
}

const legends = {
  k: c.amber,
  d: c.blue,
  dif: c.amber,
  dea: c.pink,
  hist: c.dim,
};
const minuteBands = [
  ["upper", "上", c.up],
  ["middle", "中", c.cyan],
  ["lower", "下", c.green],
] as const;

function BollPane({
  rows,
  g,
  top,
}: {
  rows: PlotRow[];
  g: Layout;
  top: number;
}) {
  const isolated: number[] = [];
  let ready = false;
  let high = rows[0].high!,
    low = rows[0].low!;
  for (const [i, row] of rows.entries()) {
    high = Math.max(high, row.high!, row.boll?.upper ?? row.high!);
    low = Math.min(low, row.low!, row.boll?.lower ?? row.low!);
    if (!row.boll) continue;
    ready = true;
    if (
      (!rows[i - 1]?.boll || row.gapBefore) &&
      (!rows[i + 1]?.boll || rows[i + 1].gapBefore)
    )
      isolated.push(i);
  }
  const padding = Math.max(0.01, (high - low) * 0.05);
  const y = (p: number) =>
    fixed(
      top +
        16 +
        ((high + padding - p) * (g.paneH - 22)) / (high - low + 2 * padding),
    );
  return (
    <g data-study="boll" pointerEvents="none" fill="none">
      <path d={"M0 " + top + "H" + g.w} stroke={grid} />
      <text x={7} y={top + 12} fill={c.dim}>
        BOLL · 20,2
      </text>
      <text x={g.right + 5} y={top + 23} fill={c.dim}>
        {num(high)}
      </text>
      {num(high) !== num(low) && (
        <text x={g.right + 5} y={top + g.paneH - 6} fill={c.dim}>
          {num(low)}
        </text>
      )}
      <g data-boll-candles="" opacity={0.76}>
        {candles(rows, g, y, g.width * 0.83)}
      </g>
      {ready &&
        minuteBands.map(([key, , color]) => (
          <g key={key}>
            <path
              data-series={key}
              d={track(rows, g, (r) => r.boll?.[key], y)}
              stroke={color}
              strokeDasharray={key === "middle" ? "5 2" : undefined}
              strokeLinejoin="round"
              strokeWidth={1.35}
            />
            {isolated.map((i) => (
              <circle
                key={i}
                cx={g.x(i)}
                cy={y(rows[i].boll![key])}
                r={2}
                fill={color}
              />
            ))}
          </g>
        ))}
    </g>
  );
}

function BollLabel({ row, g, top }: { row: PlotRow; g: Layout; top: number }) {
  return (
    <text
      x={g.small ? 68 : 87}
      y={top + 12}
      fill={c.dim}
      aria-label="当前布林带"
    >
      {row.boll
        ? minuteBands.map(([key, label, color]) => (
            <tspan key={key} fill={color} dx={g.small ? 6 : 12}>
              {label} {num(row.boll![key])}
            </tspan>
          ))
        : row.bollWarmup
          ? "预热还需 " + row.bollWarmup + " 根"
          : "暂不可用"}
    </text>
  );
}

function StudyPane({
  rows,
  g,
  top,
  keys,
  title,
  macd,
}: {
  rows: PlotRow[];
  g: Layout;
  top: number;
  keys: (keyof Studies)[];
  title: string;
  macd?: boolean;
}) {
  let lo = 0,
    hi = macd ? 0 : 100,
    available = false;
  const isolated: number[] = [];
  for (const [i, b] of rows.entries())
    if (b.studies) {
      available = true;
      if (
        (!rows[i - 1]?.studies || b.gapBefore) &&
        (!rows[i + 1]?.studies || rows[i + 1].gapBefore)
      )
        isolated.push(i);
      for (const k of keys) {
        lo = Math.min(lo, b.studies[k]);
        hi = Math.max(hi, b.studies[k]);
      }
    }
  const h = g.paneH - 22;
  if (hi === lo) {
    hi += 0.01;
    lo -= 0.01;
  }
  const y = (v: number) => fixed(top + 16 + ((hi - v) * h) / (hi - lo));
  const hist = ["", ""];
  if (macd)
    rows.forEach((r, i) => {
      const v = r.studies?.hist;
      if (v != null)
        hist[Number(v > 0)] += "M" + g.x(i) + " " + y(0) + "V" + y(v);
    });
  return (
    <g data-study={macd ? "macd" : "kd"}>
      <path d={"M0 " + top + "H" + g.w} stroke={grid} />
      <text x={7} y={top + 12} fill={c.dim}>
        {title}
      </text>
      {available && (
        <>
          <text x={g.right + 5} y={top + 23} fill={c.dim}>
            {num(hi, macd ? 3 : 0)}
          </text>
          <text x={g.right + 5} y={top + g.paneH - 6} fill={c.dim}>
            {num(lo, macd ? 3 : 0)}
          </text>
          {(macd ? [0] : [20, 80]).map((n) => (
            <path
              key={n}
              stroke={grid}
              strokeDasharray="3 3"
              d={"M" + g.left + " " + y(n) + "H" + g.right}
            />
          ))}
          {macd &&
            hist.map((d, i) => (
              <path
                key={i}
                d={d}
                data-series="hist"
                stroke={barColor(!!i)}
                strokeWidth={Math.min(3, g.width)}
              />
            ))}
          {keys
            .filter((k) => k !== "hist")
            .map((k) => (
              <g key={k}>
                <path
                  data-series={k}
                  d={track(rows, g, (r) => r.studies?.[k], y)}
                  stroke={legends[k]}
                  strokeWidth={1.35}
                  fill="none"
                />
                {isolated.map((i) => (
                  <circle
                    key={i}
                    cx={g.x(i)}
                    cy={y(rows[i].studies![k])}
                    r={1.65}
                    fill={legends[k]}
                  />
                ))}
              </g>
            ))}
        </>
      )}
    </g>
  );
}

function StudyLabel({
  row,
  keys,
  x,
  y,
}: {
  row: PlotRow;
  keys: (keyof Studies)[];
  x: number;
  y: number;
}) {
  return (
    <text x={x} y={y + 12} fill={c.dim}>
      {row.studies
        ? keys.map((k) => (
            <tspan
              key={k}
              fill={
                k === "hist" ? barColor(row.studies!.hist >= 0) : legends[k]
              }
              dx={9}
            >
              {k === "hist" ? "柱" : k.toUpperCase()}{" "}
              {num(row.studies![k], keys[0] === "k" ? 2 : 3)}
            </tspan>
          ))
        : "预热还需 " + row.warmup + " 根"}
    </text>
  );
}

type PlotProps = {
  rows: PlotRow[];
  line: boolean;
  multi: boolean;
  settings: PlotSettings;
  total: number;
};
const kdKeys: (keyof Studies)[] = ["k", "d"];
const macdKeys: (keyof Studies)[] = ["dif", "dea", "hist"];

// Keep the thousands of line segments outside the pointer update path.
const BasePlot = memo(function BasePlot({
  rows,
  line,
  multi,
  settings,
  g,
  total,
}: PlotProps & { g: Layout }) {
  const id = useId().replace(/:/g, "");
  const {
    x,
    y,
    top,
    bottom,
    sub,
    base,
    floor,
    right,
    left,
    small,
    starts,
    paneH,
  } = g;
  const levels = bottom - top > 210 ? 6 : 4;
  const labels = small
    ? ["09:30", "", "11:30 / 13:00", "", "15:00"]
    : ["09:30", "10:30", "11:30 / 13:00", "14:00", "15:00"];
  const linePath = line ? track(rows, g, (r) => r.close, y, true) : "";
  const stride = Math.max(
    1,
    Math.ceil((starts.length * (small ? 50 : 77)) / (right - left)),
  );
  const end = rows.length - 1;
  const topMark = line ? rows[g.highest].close : rows[g.highest].high!;
  const lowMark = line ? rows[g.lowest].close : rows[g.lowest].low!;
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={c.blue} stopOpacity=".22" />
          <stop offset="100%" stopColor={c.blue} stopOpacity=".015" />
        </linearGradient>
      </defs>
      {Array.from({ length: levels + 1 }, (_, i) => {
        const p = g.high - ((g.high - g.low) * i) / levels,
          rowY = y(p),
          flat = Math.abs(p - base) < 0.0001;
        const color = flat ? c.dim : barColor(p > base);
        return (
          <g key={i}>
            <path
              stroke={flat ? c.dim : grid}
              d={"M" + left + " " + rowY + "H" + right}
              strokeDasharray={flat ? "5 5" : "2 4"}
            />
            <text x={left - 6} y={rowY + 4} fill={color} textAnchor="end">
              {num(p)}
            </text>
            <text x={right + 5} y={rowY + 4} fill={color}>
              {percent(vs(p, base))}
            </text>
          </g>
        );
      })}
      {multi
        ? starts.map((i, j) => {
            const next =
              starts[j + 1] != null
                ? g.offset(starts[j + 1])
                : Math.min(
                    total,
                    g.offset(i) +
                      (starts[1] != null ? g.offset(starts[1]) : total),
                  );
            const a = x(i) - g.dx / 2;
            const width = (next - g.offset(i)) * g.dx;
            const mid = a + width / 2;
            return (
              <g key={i}>
                {j % 2 === 1 && (
                  <rect
                    x={a}
                    y={top}
                    width={width}
                    height={floor - top}
                    fill="var(--muted)"
                    opacity=".038"
                  />
                )}
                <path
                  d={"M" + a + " " + top + "V" + floor}
                  stroke={rows[i].missing ? c.amber : grid}
                  strokeDasharray={rows[i].missing ? "4 3" : undefined}
                />
                {(starts.length - j - 1) % stride === 0 && (
                  <text fill={c.dim} textAnchor="middle" x={mid} y={floor + 16}>
                    {rows[i].date.slice(5)}
                  </text>
                )}
              </g>
            );
          })
        : labels.map((label, i) => {
            const at = left + ((right - left) * i) / 4;
            return (
              <g key={i}>
                <path
                  stroke={grid}
                  strokeDasharray="3 4"
                  d={"M" + at + " " + top + "V" + floor}
                />
                <text x={at} y={floor + 16} fill={c.dim} textAnchor="middle">
                  {label}
                </text>
              </g>
            );
          })}
      {line &&
        g.segments.map((first, j) => {
          const last = (g.segments[j + 1] ?? rows.length) - 1;
          if (first === last)
            return first === end ? null : (
              <circle
                key={first}
                cx={x(first)}
                cy={y(rows[first].close)}
                r={1.5}
                fill={c.blue}
              />
            );
          const d = rows
            .slice(first, last + 1)
            .map((r, i) => (i ? "L" : "M") + x(first + i) + " " + y(r.close))
            .join("");
          return (
            <path
              key={first}
              fill={"url(#" + id + ")"}
              d={d + "V" + bottom + "H" + x(first) + "Z"}
            />
          );
        })}
      {!line && <g data-study="price">{candles(rows, g)}</g>}
      {volumeBars(rows, g, settings)}
      {line && (
        <path
          d={linePath}
          fill="none"
          stroke={c.blue}
          strokeWidth={multi ? 1.4 : 1.7}
          strokeLinejoin="round"
        />
      )}
      <path
        d={track(rows, g, (r) => r.mean, y, true)}
        fill="none"
        stroke={c.amber}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
      {line && (
        <circle cx={x(end)} cy={y(rows[end].close)} r={3} fill={c.blue} />
      )}
      {multi &&
        !small &&
        topMark !== lowMark &&
        [
          [g.highest, topMark],
          [g.lowest, lowMark],
        ].map(([i, p], j) => {
          const dir = x(i) > right - 65 ? -1 : 1;
          const labelY = clamp(y(p) + (j ? 12 : -11), 11, bottom + 5);
          return (
            <g key={j}>
              <path
                stroke={c.dim}
                fill="none"
                d={
                  "M" +
                  x(i) +
                  " " +
                  y(p) +
                  "l" +
                  dir * 8 +
                  " " +
                  (labelY - 4 - y(p)) +
                  "h" +
                  dir * 7
                }
              />
              <text
                x={x(i) + dir * 18}
                y={labelY}
                textAnchor={dir === 1 ? "start" : "end"}
                fill={c.ink}
              >
                {num(p)}
              </text>
            </g>
          );
        })}
      <path
        d={"M0 " + sub + "H" + g.w + "M" + left + " " + floor + "H" + right}
        stroke={grid}
      />
      <text x={7} y={sub + 13} fill={c.dim}>
        {settings.metric === "amount" ? "成交额" : "成交量"}
        {g.w >= 240 && (settings.metric === "amount" ? " · 元" : " · 股")}
      </text>
      <text
        x={g.w < 340 ? g.w - 6 : right}
        y={sub + 13}
        fill={c.dim}
        textAnchor="end"
      >
        最高{" "}
        {compactQuantity(g.max, settings.metric === "amount" ? "元" : "股")}
      </text>
      {g.bollTop !== null && <BollPane rows={rows} g={g} top={g.bollTop} />}
      {settings.kd && (
        <StudyPane
          rows={rows}
          g={g}
          top={g.kdTop}
          keys={kdKeys}
          title="KDJ · 9,3,3"
        />
      )}
      {settings.macd && (
        <StudyPane
          rows={rows}
          g={g}
          top={floor - paneH}
          keys={macdKeys}
          title="MACD · 12,26,9"
          macd
        />
      )}
    </g>
  );
});

type Finger = {
  id: number;
  x: number;
  y: number;
  start: number;
  pinned: number | null;
  dragging: boolean;
};

const holdMs = 310;
function isReading(finger: Finger, time: number) {
  return (
    finger.pinned !== null || finger.dragging || time - finger.start >= holdMs
  );
}

export function MinutePlot({
  focus,
  read,
  ...props
}: PlotProps & { focus: number | null; read: (v: number | null) => void }) {
  const { rows, total, line, multi, settings } = props;
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<Finger | null>(null);
  const [size, resize] = useState({ w: 840, h: 450 });
  const frame = useRef(0),
    desired = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(210, el.clientWidth),
        h = Math.max(182, el.clientHeight);
      resize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    // Pointer capture alone cannot prevent native pan-y from cancelling
    // a long press, a resumed read or a horizontal drag.
    const keepReading = (e: TouchEvent) => {
      if (
        e.cancelable &&
        touch.current &&
        isReading(touch.current, e.timeStamp)
      )
        e.preventDefault();
    };
    el.addEventListener("touchmove", keepReading, { passive: false });
    return () => {
      el.removeEventListener("touchmove", keepReading);
      touch.current = null;
      observer.disconnect();
      window.cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);
  const g = useMemo(
    () => layout(rows, total, line, multi, size.w, size.h, settings),
    [rows, total, line, multi, size, settings],
  );
  const i = clamp(focus ?? rows.length - 1, 0, rows.length - 1);
  const row = rows[i];
  const indexAt = (clientX: number) => {
    const px = clientX - (root.current?.getBoundingClientRect().left ?? 0);
    const slot = Math.floor((px - g.left) / g.dx + (g.centered ? 0.5 : 0));
    let lo = 0,
      hi = rows.length - 1;
    if (g.offset(hi) === hi) return clamp(slot, 0, hi);
    // The readout must not jump to a later trade over an empty minute.
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (g.offset(mid) <= slot) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const at = (clientX: number) => {
    desired.current = indexAt(clientX);
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        read(desired.current);
      });
  };
  function select(index: number | null) {
    // A queued pointer sample must not overwrite a release or keyboard step.
    window.cancelAnimationFrame(frame.current);
    frame.current = 0;
    desired.current = index;
    read(index);
  }
  function finish(e: React.PointerEvent<HTMLDivElement>, cancelled = false) {
    const finger = touch.current;
    if (!finger || finger.id !== e.pointerId) return;
    touch.current = null;
    if (cancelled) {
      // Keep the last sampled coordinate, never the cancellation coordinates.
      select(isReading(finger, e.timeStamp) ? desired.current : null);
      return;
    }
    const index = indexAt(e.clientX);
    const unpin =
      !finger.dragging &&
      e.timeStamp - finger.start < holdMs &&
      finger.pinned === index;
    select(unpin ? null : index);
  }
  const minHeight =
    182 +
    Number(!!settings.kd) * 56 +
    Number(settings.macd) * 56 +
    Number(g.bollTop !== null) * 64;
  const x = g.x(i),
    y = g.y(row.close);
  return (
    <div
      ref={root}
      className="minute-graph"
      role="region"
      aria-label="分钟行情图，左右键逐根查看"
      tabIndex={0}
      style={{ minHeight }}
      data-count={rows.length}
      data-sessions={g.starts.length}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          select(null);
          return;
        }
        if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "End" ||
          e.key === "Home"
        ) {
          e.preventDefault();
          e.stopPropagation();
          select(
            e.key === "End"
              ? rows.length - 1
              : e.key === "Home"
                ? 0
                : clamp(
                    i + (e.key === "ArrowLeft" ? -1 : 1),
                    0,
                    rows.length - 1,
                  ),
          );
        }
      }}
      onPointerDown={(e) => {
        if (touch.current) return;
        if (e.pointerType === "touch") {
          if (!e.isPrimary) return;
          // Capture the selection before at() updates the parent's focus.
          touch.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            start: e.timeStamp,
            pinned: focus,
            dragging: false,
          };
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        at(e.clientX);
      }}
      onPointerMove={(e) => {
        const finger = touch.current;
        if (finger) {
          if (e.pointerId !== finger.id) return;
          const dx = Math.abs(e.clientX - finger.x);
          const dy = Math.abs(e.clientY - finger.y);
          if (Math.max(dx, dy) >= 7) {
            if (dy > dx && !isReading(finger, e.timeStamp)) {
              touch.current = null;
              select(null);
              return;
            }
            finger.dragging = true;
          }
        } else if (e.pointerType === "touch") return;
        at(e.clientX);
      }}
      onPointerUp={(e) => finish(e)}
      onPointerCancel={(e) => finish(e, true)}
      onLostPointerCapture={(e) => finish(e, true)}
      onContextMenu={(e) => {
        if (touch.current) e.preventDefault();
      }}
      onPointerLeave={(e) => {
        if (!touch.current && e.pointerType === "mouse" && !e.buttons)
          select(null);
      }}
      onDoubleClick={() => select(null)}
    >
      <svg width={g.w} height={g.h} aria-hidden="true">
        <BasePlot {...props} g={g} />
        <text
          x={g.w < 240 ? 43 : g.w < 340 ? 68 : g.small ? 83 : 105}
          y={g.sub + 13}
          fill={c.ink}
        >
          {compactQuantity(
            row[settings.metric],
            settings.metric === "amount" ? "元" : "股",
          )}
        </text>
        {g.bollTop !== null && <BollLabel row={row} g={g} top={g.bollTop} />}
        {settings.kd && (
          <StudyLabel
            row={row}
            keys={kdKeys}
            x={g.small ? 70 : 94}
            y={g.kdTop}
          />
        )}
        {settings.macd && (
          <StudyLabel
            row={row}
            keys={macdKeys}
            x={g.small ? 91 : 117}
            y={g.floor - g.paneH}
          />
        )}
        {focus != null && (
          <g>
            <path
              d={
                "M" +
                x +
                " " +
                g.top +
                "V" +
                g.floor +
                " M" +
                g.left +
                " " +
                y +
                "H" +
                g.right
              }
              fill="none"
              stroke={c.dim}
              strokeDasharray="4 3"
            />
            <rect
              x={1}
              y={y - 9}
              width={g.left - 2}
              height={18}
              rx={3}
              fill={c.ink}
            />
            <text
              x={g.left / 2}
              y={y + 4}
              textAnchor="middle"
              fill="var(--surface)"
            >
              {num(row.close)}
            </text>
            <circle
              cx={x}
              cy={y}
              r="3.5"
              fill={c.blue}
              stroke="var(--surface)"
            />
            <rect
              x={clamp(x - 45, 1, g.w - 92)}
              y={g.floor + 2}
              width={90}
              height={19}
              rx={3}
              fill={c.ink}
            />
            <text
              x={clamp(x, 46, g.w - 47)}
              y={g.floor + 15}
              fill="var(--surface)"
              textAnchor="middle"
            >
              {row.date.slice(5)}　{row.time}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

export function AmountToggle({
  settings,
  change,
}: {
  settings: PlotSettings;
  change: (v: PlotSettings) => void;
}) {
  return (
    <div role="group" className="minute-settings" aria-label="分钟量额">
      {(["volume", "amount"] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={settings.metric === m}
          onClick={() => change({ ...settings, metric: m })}
        >
          {m === "volume" ? "成交量" : "成交额"}
        </button>
      ))}
    </div>
  );
}
