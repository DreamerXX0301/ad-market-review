import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as Pointer,
  type RefObject,
} from "react";
import {
  CircleAlert,
  CircleHelp,
  Crosshair,
  FileText,
  List,
  PanelsTopLeft,
  Square,
} from "lucide-react";
import { compactQuantity, integer } from "../../lib/format";
import {
  CHART_INDICATOR_ORDER,
  MA_WINDOWS,
} from "../../components/chartPreferences";
import { rangeEndpoint } from "../../components/chartRangeStats";
import {
  barBrokenMarker,
  barLimitMarker,
} from "../../components/CandleLimitEvents";
import { boardLabels } from "./studioEvents";
import { StudioInk } from "./StudioInk";
import { PaneLegend, PriceStrip, StudioProbe } from "./StudioQuote";
import { textWidth } from "./studioLabels";
import {
  anchoredZoom,
  boundedRange,
  clamp,
  defaultRange,
  finite,
  fitDates,
  fixed,
  incomplete,
  labels,
  sceneGeometry,
  studioInkScene,
  type Geometry,
  type Pane,
  type Range,
  type Scene,
  type StudioCommands,
  type Subplot,
  type Zoom,
} from "./studioGeometry";
import type { ToolView } from "./DeskChartBar";
import "./Studio.css";
import { StockChips } from "./StockChips";
import type { StockTapeState } from "./useStockTape";

type Selection = { start?: string; end?: string; invalid?: boolean };
type Reading = {
  index: number;
  y?: number;
  fixed: boolean;
  example?: boolean;
  anchor?: { pane: Pane; value: number };
};

// A sidebar or fullscreen change can move and resize every pane. Pin the
// value on the original axis, not the pixel that happened to contain it.
function pin(g: Geometry, reading: Reading): Reading {
  const y = reading.y;
  if (y !== undefined) {
    const scale = [g.main, ...g.scales].find(
      (s) => s.available && y >= s.top && y <= s.bottom,
    );
    if (scale)
      return {
        ...reading,
        fixed: true,
        anchor: { pane: scale.key, value: scale.value(y) },
      };
  }
  return { ...reading, fixed: true };
}

function projectReading(g: Geometry, reading: Reading | null) {
  if (!reading || !g.has(reading.index)) return null;
  const anchor = reading.anchor;
  if (!anchor) return reading;
  const scale = [g.main, ...g.scales].find((s) => s.key === anchor.pane);
  if (!scale?.available) return { ...reading, y: undefined };
  const y = scale.y(anchor.value);
  return reading.y !== undefined && Math.abs(y - reading.y) < 1e-6
    ? reading
    : { ...reading, y };
}
type Point = { index: number; x: number; y: number };
type Touch = Point & {
  pointer: number;
  range: Range;
  gap: number;
  mode: "tap" | "pan" | "read" | "cancel";
  touch: boolean;
  timer?: number;
  hit?: number;
  board?: number;
  pinned?: number;
};
type Params = {
  chipTape?: StockTapeState;
  scene: Scene;
  controller: RefObject<StudioCommands | null>;
  focused: boolean;
  setFocused: (value: boolean) => void;
  readout: boolean;
  drawing: boolean;
  measurement: Selection | null;
  view: ToolView;
  pickPrice: (v: number) => void;
  measure: (v: Selection) => void;
  selectTrend: (i: number) => void;
  toggleMA: (n: number) => void;
  toggleClean?: () => void;
  togglePane: (key: Subplot) => void;
  open: (v: ToolView) => void;
  showTable: (range: Range) => void;
  selected: (date: string) => void;
  onWindow: (range: Range) => void;
};
type CursorProps = {
  g: Geometry;
  scene: Scene;
  read: Reading | null;
  dates: string[];
  markHold: boolean;
};

function Cursor({ g, scene: s, read, dates, markHold }: CursorProps) {
  const b = read ? s.bars[read.index] : null;
  const x = read ? g.x(read.index) : 0,
    y = read?.y ?? (b && finite(b.close) ? g.main.y(b.close) : 0);
  let anchor = clamp(x, 48, g.width - 48);
  const selected = dates
    .map((d) => g.byDate.get(d))
    .filter(finite)
    .map(g.x);
  const w = g.small ? 57 : 64;
  const events: string[] = [];
  const boards =
    b && s.marks ? boardLabels(b, s.marksByBar.get(b.date), s.period) : [];
  if (b?.noon_provisional && s.marks && s.period === "D") {
    const marker = barLimitMarker(b, "limit_up") || barBrokenMarker(b);
    if (marker) events.push(marker.name);
  }
  if (b) {
    for (const point of s.maOverlay?.points ?? [])
      if (point.day === b.date) events.unshift(point.text);
    if (s.trendEvents)
      s.trend.events.forEach((event, i) => {
        if (event.date === b.date) events.push("穿线 " + (i + 1));
      });
    const turn = s.wave.find((t) => t.date === b.date);
    if (turn)
      events.push(
        (s.turning ? (turn.kind === "high" ? "高点" : "低点") : turn.label) +
          " " +
          turn.price.toFixed(2),
      );
    for (const k of ["macd", "kdj"] as const)
      if (s.panes.includes(k)) {
        if (s.showCrosses)
          for (const e of s.crosses[k])
            if (e.date === b.date)
              events.push(k.toUpperCase() + (e.rising ? " 金叉" : " 死叉"));
        if (s.showDivergences)
          for (const e of s.divergences?.[k]?.get(b.date) || [])
            events.push(
              k.toUpperCase() + (e.kind === "top" ? " 顶背离" : " 底背离"),
            );
      }
    const marker =
      s.showVolumeMarkers &&
      s.panes.includes("volume") &&
      s.markers?.get(b.date)?.label;
    if (marker) events.push(marker);
    if (b.missing_market_sessions_before > 0) events.push("前有缺口");
    const state = incomplete(b, s.period);
    if (state) events.push(state);
    if (markHold && read?.fixed) events.unshift("已固定");
  }
  // Date and signals share the time axis. Neither covers the price legend.
  const onLeft = anchor > g.width / 2;
  let space = (onLeft ? anchor : g.width - anchor) - 58;
  let eventText = "";
  if (boards.length) {
    const names = (["text", "short", "tiny"] as const).map((key) =>
      boards.map((event) => event[key]).join(" · "),
    );
    // A fixed cursor, wave or crossing must not displace the trading fact.
    // On the narrowest plots shift the date pill, never the cursor itself.
    eventText =
      names.find((name) => textWidth(name, 11) + 8 <= space) ??
      names.find((name) => textWidth(name, 11) + 8 <= g.width - 106) ??
      (s.period === "D" ? "" : s.period === "W" ? "周" : "月") +
        boards.map((event) => event.tiny.replace(/[周月内0-9]/g, "")).join("");
    const need = textWidth(eventText, 11) + 8;
    if (need > space) {
      space = need;
      anchor = onLeft ? space + 58 : g.width - space - 58;
    }
  }
  for (const event of events.slice(0, g.small ? 2 : 4)) {
    const next = eventText ? eventText + " · " + event : event;
    if (textWidth(next, 11) + 8 > space) break;
    eventText = next;
  }
  const len = textWidth(eventText, 11) + 8;
  const eventX = onLeft ? 5 : g.width - len - 5;
  const last = g.rows.at(-1)?.close;
  const lastY = finite(last) ? g.main.y(last) : null;
  return (
    <svg
      className="studio-cursor"
      width={g.width}
      height={g.H}
      aria-hidden="true"
    >
      {g.ticks.map((i) => {
        const tick = g.x(i);
        const half = s.period === "M" ? 27 : 20;
        if (
          read &&
          (Math.abs(tick - anchor) < 47 + half ||
            (eventText && tick + half > eventX && tick - half < eventX + len))
        )
          return null;
        return (
          <text
            key={i}
            x={tick}
            y={g.H - 7}
            textAnchor="middle"
            fontSize={11}
            fill="var(--muted)"
          >
            {s.period === "M"
              ? s.bars[i].date.slice(0, 7)
              : s.bars[i].date.slice(5)}
          </text>
        );
      })}
      {!!selected.length && (
        <>
          <rect
            x={Math.max(g.left, Math.min(...selected) - g.gap / 2)}
            y={0}
            width={Math.max(
              0,
              Math.min(g.right, Math.max(...selected) + g.gap / 2) -
                Math.max(g.left, Math.min(...selected) - g.gap / 2),
            )}
            height={g.chartH}
            fill="var(--blue)"
            opacity=".09"
          />
          {selected.map(
            (xx, i) =>
              xx >= g.left &&
              xx <= g.right && (
                <line
                  key={i}
                  x1={xx}
                  x2={xx}
                  y1={0}
                  y2={g.chartH}
                  stroke="var(--blue)"
                  strokeWidth={1.35}
                  strokeDasharray="4 2"
                />
              ),
          )}
        </>
      )}
      {read && b && (
        <g
          fill="var(--pop)"
          textAnchor="middle"
          fontSize="11.5"
          fontWeight="590"
        >
          <rect
            x={x - g.gap / 2}
            y="0"
            width={g.gap}
            height={g.chartH}
            fill="var(--text)"
            opacity=".025"
          />
          <line
            x1={x}
            x2={x}
            y1={0}
            y2={g.chartH}
            stroke="var(--muted)"
            strokeDasharray="4 3"
          />
          <rect x={anchor - 44} y={g.chartH} width="88" height="22" rx="4" />
          <text x={anchor} y={g.H - 9} fill="var(--pop-type)">
            {b.date}
          </text>
          {[g.main, ...g.scales].map((scale) => {
            // The compact reference key may use the space above this axis.
            const inset =
              scale.key === "main" && g.small && s.lines.length ? 31 : 11;
            const off = clamp(y, scale.t + inset, scale.t + scale.h - 10),
              v = scale.value(y);
            const text =
              scale.key === "volume"
                ? compactQuantity(v)
                : scale.key === "breadth"
                  ? integer(v)
                  : v.toFixed(2);
            return (
              <g key={scale.key}>
                {scale.key !== "main" &&
                  scale.h >= 74 &&
                  !g.small &&
                  scale.t + scale.h < g.chartH - 1 && (
                    <>
                      <rect
                        x={anchor - 40}
                        y={scale.t + scale.h - 20}
                        width={80}
                        height={19}
                        rx={4}
                        opacity=".93"
                      />
                      <text
                        x={anchor}
                        y={scale.t + scale.h - 7}
                        fill="var(--pop-type)"
                        fontSize={11}
                      >
                        {b.date}
                      </text>
                    </>
                  )}
                {y >= scale.top && y <= scale.bottom && scale.available && (
                  <>
                    {scale.key === "main" &&
                      lastY !== null &&
                      Math.abs(off - lastY) < 22 && (
                        <rect
                          x={g.width - w - 4}
                          y={lastY - 11}
                          width={w + 4}
                          height={22}
                          fill="var(--surface)"
                        />
                      )}
                    {scale.levels
                      .map(scale.y)
                      .map((levelY, i) =>
                        Math.abs(levelY - off) < 19 &&
                        (scale.key !== "main" ||
                          lastY === null ||
                          Math.abs(levelY - lastY) > 19) ? (
                          <rect
                            key={i}
                            x={g.right}
                            y={levelY - 8}
                            width={g.width - g.right}
                            height={16}
                            fill="var(--surface)"
                          />
                        ) : null,
                      )}
                    <line
                      x1={g.left}
                      x2={g.right}
                      y1={y}
                      y2={y}
                      stroke="var(--muted)"
                      strokeDasharray="4 3"
                    />
                    <rect
                      x={g.width - w - 3}
                      y={off - 10}
                      width={w}
                      height={20}
                      rx={4}
                    />
                    <text
                      x={g.width - w / 2 - 3}
                      y={off + 4}
                      fill="var(--pop-type)"
                      fontSize={g.small ? 10 : 11}
                    >
                      {text}
                    </text>
                  </>
                )}
              </g>
            );
          })}
          {eventText && (
            <g transform={`translate(${eventX},${g.chartH + 1})`}>
              <rect width={len} height={21} rx={4} fill="var(--surface3)" />
              <text
                x={8}
                y={14}
                fill="var(--text)"
                fontSize={11}
                textAnchor="start"
                fontWeight={540}
              >
                {eventText}
              </text>
            </g>
          )}
        </g>
      )}
    </svg>
  );
}

function Brush({
  scene: s,
  range: r,
  move,
  zoom,
}: {
  scene: Scene;
  range: Range;
  move: (r: Range) => void;
  zoom: (z: Zoom) => void;
}) {
  const drag = useRef<{
    x: number;
    first: number;
    mode: "left" | "right" | "pan";
    count: number;
  } | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const n = s.bars.length,
    end = r.first + r.count - 1,
    max = Math.max(1, n - 1);
  const line = useMemo(() => {
    const prices = s.bars.map((b) => b.close).filter(finite);
    if (!prices.length) return "";
    const top = Math.max(...prices),
      bottom = Math.min(...prices);
    let path = "",
      first = true;
    for (const [i, b] of s.bars.entries()) {
      if (!finite(b.close)) {
        first = true;
        continue;
      }
      path +=
        (first ? "M" : "L") +
        fixed((i * 820) / max) +
        " " +
        fixed(37 - ((b.close - bottom) / (top - bottom || 1)) * 34);
      first = false;
    }
    return path;
  }, [s.bars, max]);
  function resize(side: "left" | "right", v: number) {
    const first = side === "left" ? Math.min(v, end - 7) : r.first;
    move(
      boundedRange(n, first, side === "left" ? end - first + 1 : v - first + 1),
    );
  }
  const date = (i: number) => s.bars[i]?.date;
  return (
    <div className="studio-brush">
      <button type="button" onClick={() => zoom("all")} title="显示全部">
        全部
      </button>
      <time>{date(r.first)}</time>
      <div
        className="studio-track"
        ref={track}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const box = e.currentTarget.getBoundingClientRect(),
            v = ((e.clientX - box.left) / box.width) * max;
          const distFirst = Math.abs(v - r.first),
            distEnd = Math.abs(v - end);
          const handle = (Math.min(distFirst, distEnd) * box.width) / max < 9;
          const mode = handle
            ? distFirst < distEnd
              ? "left"
              : "right"
            : "pan";
          const first =
            mode === "pan" && (v < r.first || v > end)
              ? boundedRange(n, v - r.count / 2, r.count).first
              : r.first;
          drag.current = { x: e.clientX, first, mode, count: r.count };
          if (first !== r.first) move({ first, count: r.count });
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const diff = Math.round(
            ((e.clientX - d.x) / e.currentTarget.clientWidth) * max,
          );
          if (d.mode === "pan") move(boundedRange(n, d.first + diff, d.count));
          else if (d.mode === "left") {
            const right = d.first + d.count - 1,
              first = clamp(d.first + diff, 0, right - 7);
            move(boundedRange(n, first, right - first + 1));
          } else
            move(
              boundedRange(n, d.first, Math.min(n - d.first, d.count + diff)),
            );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 820 40"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d={line}
            stroke="var(--steady)"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          className="studio-selection"
          style={{
            left: (r.first / max) * 100 + "%",
            right: 100 - (end / max) * 100 + "%",
          }}
        />
        {(["left", "right"] as const).map((side) => {
          const i = side === "left" ? r.first : end;
          return (
            <input
              key={side}
              className={"studio-" + side}
              type="range"
              min="0"
              max={n - 1}
              value={i}
              disabled={n <= 8}
              aria-label={side === "left" ? "图表开始日期" : "图表结束日期"}
              aria-valuetext={date(i)}
              onChange={(e) => resize(side, Number(e.currentTarget.value))}
            />
          );
        })}
      </div>
      <time>{date(end)}</time>
      <button type="button" onClick={() => zoom("recent")}>
        近期
      </button>
    </div>
  );
}

export default function StudioCanvas({
  scene: base,
  controller,
  view,
  focused,
  setFocused,
  readout,
  drawing,
  measurement,
  pickPrice,
  measure,
  selectTrend,
  toggleMA,
  toggleClean,
  togglePane,
  open,
  showTable,
  selected,
  onWindow,
  chipTape,
}: Params) {
  const shell = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [activeRange, setRange] = useState<Range | null>(null);
  const [detailed, setDetailed] = useState(false);
  const [enlarged, setEnlarged] = useState<Subplot | null>(null);
  const [probe, point] = useState<Reading | null>(null);
  // The readout demonstration briefly reveals every MA on the same dated symbol.
  // It must never overwrite the user's saved graph preferences.
  const scene = useMemo(
    () =>
      probe?.example
        ? {
            ...base,
            mas: [...MA_WINDOWS],
            panes: ["volume", "boll", "kdj", "macd"] as Subplot[],
          }
        : base,
    [base, probe?.example],
  );
  const [preview, previewRange] = useState<string[] | null>(null);
  const [notice, notify] = useState("");
  const drag = useRef<Touch | null>(null);
  const contacts = useRef(new Map<number, Point>());
  const pinch = useRef<{
    distance: number;
    index: number;
    count: number;
  } | null>(null);
  const n = scene.bars.length;
  useEffect(() => {
    if (enlarged && (focused || !scene.panes.includes(enlarged)))
      setEnlarged(null);
  }, [focused, enlarged, scene.panes]);
  const range = useMemo(
    () =>
      activeRange
        ? boundedRange(n, activeRange.first, activeRange.count)
        : defaultRange(n, size.width || window.innerWidth, scene.period),
    [activeRange, n, size.width, scene.period],
  );
  const g = useMemo(
    () =>
      sceneGeometry(
        focused ? { ...scene, panes: [], fit: true } : scene,
        range,
        Math.max(180, size.width),
        Math.max(110, size.height),
        enlarged,
      ),
    [scene, range, size, focused, enlarged],
  );
  const read = projectReading(g, probe);
  const ink = useMemo(() => studioInkScene(scene), [scene]);
  const at = read?.index ?? range.first + range.count - 1,
    b = scene.bars[at];
  const mode = drawing || !!measurement;
  const showProbe =
    !scene.clean && (readout || read?.example) && !mode && view !== "quote";
  const dates =
    preview ||
    [measurement?.start, measurement?.end].filter((d): d is string => !!d);
  const content = useRef<HTMLDivElement>(null);
  const geometry = useRef(g);
  geometry.current = g;
  useLayoutEffect(() => {
    const node = shell.current;
    if (!node) return;
    const adjust = () => {
      const width = node.clientWidth,
        height = node.clientHeight;
      if (width > 0 && height > 0)
        resize((prev) =>
          width === prev.width && height === prev.height
            ? prev
            : { width, height },
        );
    };
    const observer = new ResizeObserver(adjust);
    observer.observe(node);
    adjust();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (b && view === "quote") selected(b.date);
  }, [b, view]);
  useEffect(() => {
    if (size.width > 0) onWindow(range);
  }, [range, size.width]);
  useEffect(() => {
    if (probe?.fixed && !activeRange) setRange(range);
  }, [probe?.fixed, activeRange, range]);
  useEffect(() => {
    if (!mode) return;
    point(null);
    notify("");
    previewRange(null);
  }, [drawing, !!measurement]);
  useEffect(() => {
    if (view && !probe?.fixed && !probe?.example) point(null);
  }, [view]);
  useEffect(() => {
    const zone = content.current;
    // Pointer capture keeps drags on the plot but cannot stop native pan-y
    // from cancelling a read. Leave ordinary one-finger scrolling native.
    function keepReading(e: TouchEvent) {
      const d = drag.current;
      if (
        e.cancelable &&
        (pinch.current ||
          (d?.touch && (d.mode === "read" || d.pinned !== undefined)))
      )
        e.preventDefault();
    }
    zone?.addEventListener("touchmove", keepReading, { passive: false });
    return () => {
      zone?.removeEventListener("touchmove", keepReading);
      window.clearTimeout(drag.current?.timer);
      contacts.current.clear();
    };
  }, []);
  function move(next: Range) {
    setRange((r) =>
      r && r.first === next.first && r.count === next.count ? r : next,
    );
    point(null);
    notify("");
  }
  function zoom(key: Zoom) {
    if (key === "default" || key === "recent")
      return move(defaultRange(n, size.width, scene.period, key === "recent"));
    if (key === "all") return move({ first: 0, count: n });
    move(
      anchoredZoom(
        n,
        range,
        key === "in"
          ? Math.floor(range.count * 0.74)
          : Math.ceil(range.count * 1.35),
        1,
      ),
    );
  }
  function locate(date: string, other?: string, pin = true) {
    const i = g.byDate.get(date),
      j = g.byDate.get(other || date);
    if (i === undefined || j === undefined) {
      notify("该日没有对应的报价，无法定位。");
      return;
    }
    move(fitDates(n, i, j, size.width));
    // Review the entire formation without a pinned quote blocking its crossings.
    point(pin ? { index: i, fixed: true } : null);
    shell.current?.scrollTo({ top: 0 });
  }
  useImperativeHandle(controller, () => ({
    zoom,
    // Keep even the untouched, width-dependent default window when a
    // neighbouring panel changes size. A manual zoom can still replace it.
    keepWindow: () => setRange(range),
    locate,
    showRange: (from, to) => {
      const i = g.byDate.get(from),
        j = g.byDate.get(to);
      if (i === undefined || j === undefined) return;
      if (!g.has(i) || !g.has(j)) move(fitDates(n, i, j, size.width));
      point({ index: j, fixed: true });
    },
    example: () => {
      const i = scene.bars.findIndex((b) => b.trading_days_to_as_of === 6);
      const j = i >= 0 ? i : Math.max(0, n - 7);
      const count = Math.min(size.width < 600 ? 27 : 56, n);
      move(
        boundedRange(
          n,
          Math.min(n - count, Math.max(0, j - Math.floor(0.75 * count))),
          count,
        ),
      );
      point({ index: j, fixed: false, example: true });
      shell.current?.focus({ preventScroll: true });
    },
    unpin: () => {
      if (!read?.fixed && !read?.example) return false;
      point(null);
      return true;
    },
    keyBusy: () => !!read?.fixed || !!read?.example || !!drag.current,
  }));
  useEffect(() => {
    const node = shell.current;
    if (!node) return;
    const wheel = (e: WheelEvent) => {
      const geom = geometry.current;
      if (!geom.rows.length) return;
      const pane = geom.range,
        total = geom.byDate.size;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const fraction =
          (e.clientX - node.getBoundingClientRect().left - geom.left) /
          (geom.gap * pane.count);
        move(
          anchoredZoom(
            total,
            pane,
            pane.count * Math.exp(clamp(e.deltaY, -155, 155) * 0.003),
            fraction,
          ),
        );
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        const delta = e.deltaX || e.deltaY;
        if (delta)
          move(
            boundedRange(
              total,
              pane.first +
                Math.sign(delta) *
                  Math.max(1, Math.round(Math.abs(delta) / geom.gap)),
              pane.count,
            ),
          );
      }
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  function pointer(e: Pointer<HTMLDivElement>): Point {
    const box = e.currentTarget.getBoundingClientRect(),
      x = e.clientX - box.left,
      y = e.clientY - box.top;
    return { x, y, index: g.index(x) };
  }
  function inside(p: Point) {
    return (
      p.x >= g.left &&
      p.x <= g.right &&
      p.y >= 0 &&
      p.y <= (mode ? g.mainH : g.chartH)
    );
  }
  function trendHit(e: Pointer<HTMLDivElement>) {
    if (mode) return;
    const hit = (e.target as Element).closest<SVGElement>("[data-trend-hit]")
      ?.dataset.trendHit;
    if (hit !== undefined) return Number(hit);
  }
  function boardHit(e: Pointer<HTMLDivElement>) {
    if (mode) return;
    const day = (e.target as Element).closest<SVGElement>("[data-board-mark]")
      ?.dataset.boardMark;
    if (day) return g.byDate.get(day);
  }
  // A displaced diamond still reads its event bar. Drags, measurements and
  // price picking always use the literal pointer coordinates.
  function reading(p: Point, hit?: number, board?: number): Reading {
    const event = hit === undefined ? undefined : scene.trend.events[hit];
    const index = event && g.byDate.get(event.date);
    return event && index !== undefined
      ? { index, y: g.main.y(event.price), fixed: false }
      : { index: board ?? p.index, y: p.y, fixed: false };
  }
  function touchReading(p: Point, hit?: number, board?: number): Reading {
    // The plot can resize while the long-press timer is pending. Keep both
    // the bar and the horizontal line on the visible axes at the edges.
    const chart = geometry.current;
    const y = clamp(
      p.y,
      chart.main.top,
      (chart.scales.at(-1) ?? chart.main).bottom,
    );
    return reading({ x: p.x, y, index: chart.index(p.x) }, hit, board);
  }
  function press(e: Pointer<HTMLDivElement>) {
    const p = pointer(e),
      touch = e.pointerType === "touch";
    if (
      e.button !== 0 ||
      !inside(p) ||
      (contacts.current.size && (!touch || mode))
    )
      return;
    e.currentTarget.setPointerCapture(e.pointerId);
    shell.current?.focus({ preventScroll: true });
    contacts.current.set(e.pointerId, p);
    if (contacts.current.size >= 2) {
      window.clearTimeout(drag.current?.timer);
      drag.current = null;
      const [a, b] = [...contacts.current.values()];
      pinch.current = {
        distance: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
        index: range.first + ((a.x + b.x) / 2 - g.left) / g.gap,
        count: range.count,
      };
      point(null);
      return;
    }
    const d: Touch = {
      ...p,
      pointer: e.pointerId,
      range,
      gap: g.gap,
      mode: "tap",
      touch,
      hit: trendHit(e),
      board: boardHit(e),
      pinned: !mode && read?.fixed ? read.index : undefined,
    };
    drag.current = d;
    if (touch && !mode)
      d.timer = window.setTimeout(() => {
        if (drag.current !== d || d.mode !== "tap") return;
        d.mode = "read";
        point(
          touchReading(contacts.current.get(d.pointer) ?? p, d.hit, d.board),
        );
      }, 310);
  }
  function slide(e: Pointer<HTMLDivElement>) {
    const p = pointer(e),
      d = drag.current;
    if (contacts.current.has(e.pointerId)) contacts.current.set(e.pointerId, p);
    if (pinch.current) {
      if (contacts.current.size !== 2) return;
      const [a, b] = [...contacts.current.values()],
        k = pinch.current;
      const count = clamp(
        Math.round(
          (k.count * k.distance) /
            Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
        ),
        Math.min(8, n),
        n,
      );
      const fraction = ((a.x + b.x) / 2 - g.left) / (g.gap * range.count);
      move(boundedRange(n, k.index - fraction * count, count));
      return;
    }
    if (!d) {
      if (e.pointerType === "touch" || (read?.fixed && !mode)) return;
      if (!inside(p)) {
        if (!read?.example) point(null);
        return;
      }
      if (!read?.example || p.index !== read.index)
        point(reading(p, trendHit(e), boardHit(e)));
      return;
    }
    if (d.pointer !== e.pointerId || d.mode === "cancel") return;
    const dx = p.x - d.x,
      dy = p.y - d.y;
    const withinTap = Math.max(Math.abs(dx), Math.abs(dy)) < (d.touch ? 7 : 5);
    if (d.mode === "tap") {
      const resume = d.touch && d.pinned !== undefined;
      if (withinTap) {
        if (resume) point({ ...touchReading(p, d.hit, d.board), fixed: true });
        return;
      }
      window.clearTimeout(d.timer);
      if (!resume && d.touch && Math.abs(dy) > Math.abs(dx)) {
        d.mode = "cancel";
        return;
      }
      d.mode = resume ? "read" : "pan";
    }
    if (d.mode === "read") {
      // A little finger drift on a long press should not jump from the
      // event bar to the unrelated candle underneath its displaced number.
      if (!withinTap) d.hit = d.board = undefined;
      point(touchReading(p, d.hit, d.board));
      return;
    }
    if (measurement) {
      point({ index: p.index, y: p.y, fixed: false });
      previewRange(
        inside(p) ? [scene.bars[d.index].date, scene.bars[p.index].date] : null,
      );
      return;
    }
    if (!drawing)
      move(
        boundedRange(n, d.range.first - Math.round(dx / d.gap), d.range.count),
      );
  }
  function choose(i: number, first?: number) {
    const last = scene.bars[i],
      from =
        first !== undefined
          ? scene.bars[first].date
          : measurement?.end
            ? undefined
            : measurement?.start;
    if (
      !rangeEndpoint(last, scene.period) ||
      (first !== undefined && !rangeEndpoint(scene.bars[first], scene.period))
    ) {
      notify("只能选择收盘有效的完整 K 线。");
      return;
    }
    if (from === last.date) {
      notify("请选择另一根完整 K 线。");
      return;
    }
    notify("");
    if (from) {
      const [start, end] = [from, last.date].sort();
      measure({ start, end });
    } else measure({ start: last.date });
    point({ index: i, fixed: true });
  }
  function release(e: Pointer<HTMLDivElement>, cancel = false) {
    if (!contacts.current.delete(e.pointerId)) return;
    if (pinch.current) {
      if (!contacts.current.size) pinch.current = null;
      return;
    }
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    window.clearTimeout(d.timer);
    drag.current = null;
    previewRange(null);
    if (d.mode === "read") {
      // A cancelled pointer may report (0, 0). Pin the last sampled bar;
      // on a real lift g.index already clamps to the visible window.
      if (cancel) point((last) => last && pin(g, last));
      else point(pin(g, touchReading(pointer(e), d.hit, d.board)));
      return;
    }
    const p = pointer(e);
    if (cancel || d.mode === "cancel" || !inside(p)) {
      if (!read?.fixed) point(null);
      return;
    }
    if (measurement) {
      choose(p.index, d.mode === "pan" ? d.index : undefined);
      return;
    }
    if (d.mode !== "tap") return;
    if (drawing) {
      const price = g.main.value(p.y);
      if (price > 0 && finite(price)) pickPrice(price);
      else notify("请在主图内选择有效的正价格。");
      return;
    }
    if (d.hit !== undefined) {
      selectTrend(d.hit);
      return;
    }
    const index = d.board ?? p.index;
    point(d.pinned === index ? null : pin(g, { index, y: p.y, fixed: true }));
  }
  function keydown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (
      e.target !== e.currentTarget ||
      !b ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.nativeEvent.isComposing
    )
      return;
    if (
      ![
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "Enter",
        " ",
        "+",
        "=",
        "-",
        "i",
        "I",
        "c",
        "C",
        "l",
        "L",
      ].includes(e.key)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    switch (e.key) {
      case "c":
      case "C":
        if (!e.repeat && !mode) toggleClean?.();
        return;
      case "l":
      case "L":
        if (!e.repeat) setDetailed((value) => !value);
        return;
      case "i":
      case "I":
        point({ index: at, fixed: true });
        open(view === "quote" ? null : "quote");
        return;
      case "+":
      case "=":
      case "-":
        zoom(e.key === "-" ? "out" : "in");
        return;
      case "Enter":
      case " ":
        if (measurement) choose(at);
        else if (drawing && finite(b.close)) pickPrice(b.close);
        else point(read?.fixed ? null : { index: at, fixed: true });
        return;
    }
    const i =
      e.key === "Home"
        ? range.first
        : e.key === "End"
          ? range.first + range.count - 1
          : clamp(at + (e.key === "ArrowLeft" ? -1 : 1), 0, n - 1);
    if (!g.has(i))
      move(
        boundedRange(n, i < range.first ? i : i - range.count + 1, range.count),
      );
    point({ index: i, fixed: true });
  }
  const go = (key: ToolView) => open(view === key ? null : key);
  return (
    <>
      <PriceStrip
        scene={scene}
        bar={b}
        toggle={toggleMA}
        detailed={detailed}
        setDetailed={setDetailed}
      />
      <div
        ref={shell}
        className={
          "studio-plots candle-plot" + (drawing ? " drawing-line" : "")
        }
        role="region"
        tabIndex={0}
        data-entry-anchor={size.width > 0 ? "positioned" : "waiting"}
        aria-label="联动行情图，悬停或长按滑动查看，左右键移动，回车固定或选择，按 C 切换净图，按 I 打开本根行情，按 L 切换主图标注。数据表可逐行阅读"
        onKeyDown={keydown}
      >
        <div
          ref={content}
          className="studio-plot-zone"
          data-main-height={g.mainH}
          data-focus-main={focused}
          style={{ height: g.H }}
          onPointerDown={press}
          onPointerMove={slide}
          onPointerUp={(e) => release(e)}
          onPointerCancel={(e) => release(e, true)}
          onLostPointerCapture={(e) => release(e, true)}
          onContextMenu={(e) => {
            if (drag.current?.touch || pinch.current) e.preventDefault();
          }}
          onPointerLeave={(e) => {
            if (
              e.pointerType !== "touch" &&
              !drag.current &&
              !pinch.current &&
              !read?.fixed &&
              !read?.example
            )
              point(null);
          }}
        >
          <StudioInk scene={ink} g={g} detailed={detailed} />
          {g.scales.map(
            (s) =>
              s.key !== "main" && (
                <PaneLegend
                  key={s.key}
                  bar={b}
                  scene={scene}
                  pane={s.key}
                  top={s.t + 2}
                  enlarged={enlarged === s.key}
                  toggleSize={(pane) => {
                    setEnlarged(enlarged === pane ? null : pane);
                    point(read?.fixed ? { index: at, fixed: true } : null);
                    shell.current?.scrollTo(0, 0);
                  }}
                />
              ),
          )}
          <Cursor
            g={g}
            scene={ink}
            read={read}
            dates={dates}
            markHold={!showProbe}
          />
          {showProbe && read && (
            <StudioProbe
              scene={scene}
              bar={b}
              x={g.x(at)}
              y={read.y ?? g.main.y(b.close)}
              g={g}
              shell={shell.current}
              held={read.fixed}
              example={read.example}
            />
          )}
          {notice && (
            <div className="studio-notice" role="status">
              {notice}
            </div>
          )}
          {preview && (
            <div className="studio-notice">{preview.join(" → ")}</div>
          )}
        </div>
      </div>
      {/* 先挂载主图，确保切回日 K 时筹码栏能在布局阶段读到两个容器。 */}
      {chipTape && b && (
        <StockChips
          state={chipTape}
          showGuides={!scene.clean && !chipTape.sidebarsFolded}
          cursor={b.date}
          g={g}
          chart={scene.data}
          scrollRef={shell}
          plotRef={content}
        />
      )}
      <Brush range={range} scene={scene} move={move} zoom={zoom} />
      <footer className="studio-foot">
        <div className="studio-panes" role="group" aria-label="联动副图">
          {CHART_INDICATOR_ORDER.filter(
            (k) => k !== "breadth" || (scene.isIndex && !scene.sector),
          ).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={scene.panes.includes(k)}
              title={"独立开关 · " + labels[k]}
              onClick={() => {
                setEnlarged(null);
                togglePane(k);
              }}
            >
              {labels[k]}
            </button>
          ))}
          <button
            type="button"
            className="studio-focus"
            aria-pressed={focused}
            disabled={!focused && !scene.panes.length}
            aria-label={focused ? "恢复副图" : "聚焦主图"}
            title={
              focused ? "恢复副图" : "聚焦主图 · 临时收起副图，保留当前设置"
            }
            onClick={() => {
              setFocused(!focused);
              shell.current?.scrollTo(0, 0);
            }}
          >
            {focused ? <PanelsTopLeft size={15} /> : <Square size={14} />}
            <span>{focused ? "恢复副图" : "聚焦主图"}</span>
          </button>
          <button
            type="button"
            className="studio-help"
            title="指标说明与信号"
            aria-label="指标说明与信号"
            aria-expanded={view === "signals"}
            onClick={() => go("signals")}
          >
            <CircleHelp size={16} />
          </button>
        </div>
        <div className="studio-links">
          <button
            type="button"
            aria-expanded={view === "gaps"}
            onClick={() => go("gaps")}
          >
            <CircleAlert size={15} />
            预热与缺口
          </button>
          <button
            type="button"
            aria-expanded={view === "quote"}
            onClick={() => go("quote")}
          >
            <Crosshair size={15} />
            本根行情
          </button>
          <button
            type="button"
            aria-expanded={view === "tools"}
            onClick={() => go("tools")}
          >
            <FileText size={15} />
            证据
          </button>
          <button type="button" onClick={() => showTable(range)}>
            <List size={15} />
            数据表
          </button>
        </div>
      </footer>
    </>
  );
}
