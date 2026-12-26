import { useState, useLayoutEffect, useRef, useEffect } from "react";
import { useApi, type Row } from "../../lib/api";
import { defaultRange, finite, colors } from "./studioGeometry";

// Keep only an identity hint, never prices, reports or permissions. A warm
// chart and its local archive can revalidate in parallel on a repeat visit.
type Binding = { symbol: string; as_of: string; snapshot_id: string };
const visited = new Map<string, Binding | null>();
export function useStockFirstPaint(path: string | null, enabled: boolean) {
  const active = enabled && !!path && !visited.has(path);
  const previous = path && enabled ? visited.get(path) : null;
  const quick = useApi<Row>(active ? path + "&view=prices" : null);
  const [expired, expire] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = window.setTimeout(() => expire(path), 1400);
    return () => window.clearTimeout(id);
  }, [active, path]);
  const waiting =
    active && quick.loading && !quick.error && !quick.data && expired !== path;
  const full = useApi<Row>(waiting ? null : path);
  useEffect(() => {
    if (path && enabled && full.data && !full.error) {
      visited.delete(path);
      const { instrument, as_of, snapshot_id } = full.data;
      visited.set(
        path,
        instrument?.kind === "stock" &&
          instrument.instrument_id &&
          as_of &&
          snapshot_id
          ? { symbol: instrument.instrument_id, as_of, snapshot_id }
          : null,
      );
      if (visited.size > 8) visited.delete(visited.keys().next().value!);
    }
  }, [path, enabled, full.data, full.error]);
  return {
    read: waiting ? { ...full, loading: true } : full,
    prices: active ? quick.data : null,
    previous,
  };
}

export function StockFirstPaint({ data, mas }: { data: Row; mas: number[] }) {
  const node = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: 380 });
  useLayoutEffect(() => {
    const host = node.current;
    if (!host) return;
    const onSize = () =>
      setSize({
        w: Math.max(180, host.clientWidth),
        h: Math.max(100, host.clientHeight - 36),
      });
    const observer = new ResizeObserver(onSize);
    observer.observe(host);
    onSize();
    return () => observer.disconnect();
  }, []);
  const { w, h } = size;
  const bars = data.bars as Row[];
  const visible = bars.slice(defaultRange(bars.length, w, "D").first);
  const prices = visible
    .flatMap((b) => [b.low, b.high, ...mas.map((m) => b["ma" + m])])
    .filter(finite);
  const low = Math.min(...prices),
    high = Math.max(...prices),
    extent = Math.max(0.01, high - low);
  const dx = (w - 85) / visible.length;
  const x = (i: number) => 12 + (i + 0.5) * dx,
    y = (v: number) => 22 + ((high - v) / extent) * (h * 0.62 - 38);
  const volume = Math.max(...visible.map((b) => b.volume).filter(finite), 1);
  const last = visible[visible.length - 1];
  return (
    <div className="stock-first-paint" ref={node} aria-label="主图报价速览">
      <header>
        <b>{last.date}</b>
        <span>收 {last.close.toFixed(2)}</span>
        <span>
          {data.price_basis === "forward_event_affine"
            ? "本地前复权"
            : "未复权"}
        </span>
        <span role="status">正在核验事件与指标…</span>
      </header>
      <svg width={w} height={h} aria-hidden="true">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <path
              d={"M0 " + y(low + extent * v) + "H" + (w - 62)}
              stroke="var(--border)"
              strokeDasharray="2 4"
            />
            <text
              fill="var(--muted)"
              x={w - 8}
              textAnchor="end"
              y={y(low + extent * v) + 4}
              fontSize={11}
            >
              {(low + extent * v).toFixed(2)}
            </text>
          </g>
        ))}
        {visible.map((b, i) => {
          const color = b.close >= b.open ? colors.up : colors.down,
            barWidth = Math.max(1, dx * 0.64),
            volH = ((b.volume || 0) / volume) * h * 0.22;
          return (
            <g key={b.date} fill={color} stroke={color}>
              <path d={"M" + x(i) + " " + y(b.high) + "V" + y(b.low)} />
              <rect
                x={x(i) - barWidth / 2}
                y={y(Math.max(b.open, b.close))}
                height={Math.max(1, Math.abs(y(b.open) - y(b.close)))}
                width={barWidth}
                fill={b.close >= b.open ? "var(--surface)" : color}
              />
              <rect
                stroke="none"
                x={x(i) - barWidth / 2}
                y={h - 22 - volH}
                height={volH}
                width={barWidth}
                opacity=".66"
              />
            </g>
          );
        })}
        {mas.map((m) => {
          let join = false;
          const d = visible
            .map((b, i) => {
              const v = b["ma" + m];
              if (!finite(v)) {
                join = false;
                return "";
              }
              const op = join ? "L" : "M";
              join = true;
              return op + x(i) + " " + y(v);
            })
            .join("");
          return (
            <path
              key={m}
              d={d}
              fill="none"
              stroke={"var(--ma" + m + ")"}
              strokeWidth={1.2}
            />
          );
        })}
        <text fontSize={11} fill="var(--muted)" x={12} y={h - 4}>
          {visible[0].date}
        </text>
        <text
          fontSize={11}
          fill="var(--muted)"
          x={w - 68}
          y={h - 4}
          textAnchor="end"
        >
          {last.date}
        </text>
      </svg>
    </div>
  );
}
