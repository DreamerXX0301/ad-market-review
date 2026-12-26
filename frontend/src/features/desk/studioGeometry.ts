/** The original studio's pane proportions and price scales, driven by dated bars. */
import type { StudioEvent } from "./studioEvents";
import type { Row } from "../../lib/api";
import type { ChartPeriod } from "../../components/candleChange";
import type { maZoneOverlay } from "../../components/chartMaZonePresentation";
import type { chartAutomaticTrendlines } from "../../components/chartAutomaticTrendlines";
import type { chartIndicatorCrosses } from "../../components/chartIndicatorCrosses";
import type { chartDivergences } from "../../components/chartDivergence";
import type { chartVolumeMarkers } from "../../components/chartVolumeMarkers";
import type { BollPoint } from "../../components/chartBoll";
import type { ChartLineLabel } from "../../components/chartLineLabelLayout";
import type { WavePoint } from "../../components/wavePresentation";
import type { CHART_INDICATOR_ORDER } from "../../components/chartPreferences";

export type Subplot = (typeof CHART_INDICATOR_ORDER)[number];
export type Pane = "main" | Subplot;
export type Range = { first: number; count: number };
export type Zoom = "default" | "recent" | "in" | "out" | "all";
export type StudioCommands = {
  zoom: (kind: Zoom) => void;
  keepWindow: () => void;
  locate: (date: string, otherDate?: string, pin?: boolean) => void;
  showRange: (from: string, to: string) => void;
  unpin: () => boolean;
  keyBusy: () => boolean;
  example: () => void;
};
export type Scene = {
  clean?: boolean;
  bars: Row[];
  data: Row;
  period: ChartPeriod;
  basis: string;
  isIndex: boolean;
  sector: boolean;
  compactFit?: boolean;
  fit: boolean;
  mas: number[];
  panes: Subplot[];
  boll: Map<string, BollPoint>;
  markers: ReturnType<typeof chartVolumeMarkers> | null;
  showVolumeMarkers: boolean;
  crosses: Record<"kdj" | "macd", ReturnType<typeof chartIndicatorCrosses>>;
  showCrosses: boolean;
  divergences: Record<
    "kdj" | "macd",
    ReturnType<typeof chartDivergences> | null
  > | null;
  showDivergences: boolean;
  trend: ReturnType<typeof chartAutomaticTrendlines>;
  maOverlay?: ReturnType<typeof maZoneOverlay> | null;
  trendEvents: boolean;
  visible: Set<string>;
  lines: ChartLineLabel[];
  wave: WavePoint[];
  turning: boolean;
  marks: boolean;
  marksByBar: Map<string, StudioEvent[]>;
  reference?: { date: string; name: string }[];
};

/** Apply this only after computing geometry. Hidden horizontal prices and
 * bands still contribute to the scale. Keep the user's actual MA selection. */
export function studioInkScene(scene: Scene): Scene {
  if (!scene.clean) return scene;
  return {
    ...scene,
    maOverlay: null,
    visible: new Set(),
    lines: [],
    trendEvents: false,
    wave: [],
    reference: [],
  };
}
export const labels = {
  volume: "成交量",
  boll: "BOLL",
  kdj: "KDJ",
  macd: "MACD",
  breadth: "上涨家数",
};
export const colors = {
  up: "var(--rise)",
  down: "var(--fall)",
  ink: "var(--text)",
  dim: "var(--muted)",
  amber: "var(--studio-amber)",
  blue: "var(--studio-blue)",
  violet: "var(--studio-violet)",
  pink: "var(--studio-pink)",
  cyan: "var(--studio-cyan)",
  green: "var(--green)",
};
export const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);
export const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(n, max));
export const fixed = (n: number) => Math.round(n * 10) / 10;
export const signalValue = (b: Row, k: string) =>
  b[k] ?? b.indicators?.[k] ?? null;
export const periodName = (p: ChartPeriod) =>
  p === "D" ? "日" : p === "W" ? "周" : "月";
export const incomplete = (b: Row, p: ChartPeriod) =>
  b.intraday_provisional
    ? "盘中快照"
    : b.noon_provisional
      ? "午间快照"
      : (p === "W" && b.week_closed === false) ||
          (p === "M" && b.month_closed === false)
        ? "形成中"
        : b.complete === false
          ? "覆盖不足"
          : "";
export const trendColor = (kind: "support" | "resistance" | "observation") =>
  `var(--studio-${kind})`;
export const trendDash = (line: Scene["trend"]["lines"][number]) =>
  line.scope === "near"
    ? line.kind === "support"
      ? "2 3"
      : "7 3 2 3"
    : line.kind === "support"
      ? undefined
      : "8 4";

export function boundedRange(
  total: number,
  first: number,
  count: number,
): Range {
  const span = Math.min(total, Math.max(8, Math.round(count)));
  return { first: clamp(Math.round(first), 0, total - span), count: span };
}
export function defaultRange(
  total: number,
  width: number,
  period: ChartPeriod,
  recent = false,
) {
  const n = recent
    ? width < 530
      ? 19
      : 36
    : width < 540
      ? 34
      : width < 840
        ? 52
        : period === "M"
          ? 50
          : 98;
  return boundedRange(total, total - n, n);
}
export function anchoredZoom(
  total: number,
  range: Range,
  count: number,
  fraction: number,
) {
  const n = boundedRange(total, 0, count).count;
  return boundedRange(
    total,
    range.first + (range.count - n) * clamp(fraction, 0, 1),
    n,
  );
}
export function fitDates(
  total: number,
  from: number,
  to: number,
  width: number,
) {
  const mid = (from + to) / 2,
    count = Math.min(
      total,
      Math.max(Math.abs(to - from) + 14, width < 570 ? 23 : 48),
    );
  return boundedRange(total, mid - count / 2, count);
}
export function paneScale(
  key: Pane,
  t: number,
  h: number,
  values: (number | null)[],
  small: boolean,
  legendHigh?: number,
) {
  const nums = values.filter(finite);
  let lo = nums.length ? Math.min(...nums) : 0,
    hi = nums.length ? Math.max(...nums) : 1;
  if (hi === lo) {
    const margin = Math.max(0.01, Math.abs(hi) * 0.05);
    hi += margin;
    lo -= margin;
  }
  const main = key === "main",
    zero = key === "volume" || key === "breadth",
    kd = key === "kdj",
    mac = key === "macd";
  let top = t + (main ? (small ? 19 : 23) : h < 64 ? 23 : 25);
  const bottom = Math.max(t + h - (main ? (h < 160 ? 16 : 14) : 5), top + 1);
  const extent = hi - lo;
  if (main) {
    hi += extent * 0.068;
    lo -= extent * 0.07;
    // Keep the highest wick below the reference key and one price caption.
    // Reuse any existing headroom from longer MAs, without changing the domain.
    if (finite(legendHigh) && legendHigh > lo && h > 42) {
      const fraction = (legendHigh - lo) / (hi - lo);
      top = Math.max(top, bottom - (bottom - t - 42) / fraction);
    }
  }
  if (zero) {
    lo = 0;
    hi = Math.max(1, hi * 1.18);
  }
  if (kd) {
    lo = 0;
    hi = 100;
  }
  if (mac) {
    lo = Math.min(lo, 0) - extent * 0.08;
    hi = Math.max(hi, 0) + extent * 0.1;
  }
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const value = (y: number) => lo + ((bottom - y) / (bottom - top)) * (hi - lo);
  const n = clamp(Math.floor((bottom - top) / 40), 3, 9);
  const levels = main
    ? Array.from({ length: n }, (_, i) => lo + ((i + 0.5) * (hi - lo)) / n)
    : kd
      ? [20, 50, 80]
      : zero
        ? [hi / 2]
        : mac
          ? [0]
          : h < 90
            ? [(lo + hi) / 2]
            : [lo + extent * 0.16, lo + extent * 0.83];
  return {
    key,
    t,
    h,
    lo,
    hi,
    top,
    bottom,
    levels,
    y,
    value,
    available: nums.length > 0,
  };
}
export type Scale = ReturnType<typeof paneScale>;

export function sceneGeometry(
  scene: Scene,
  range: Range,
  width: number,
  height: number,
  enlarged?: Subplot | null,
) {
  const solo = enlarged && scene.panes.includes(enlarged) ? enlarged : null;
  const panes = solo ? [solo] : scene.panes;
  const small = width < 560,
    n = panes.length;
  // Reserve the plot area first. Five short indicator panes on a wide
  // screen should not compress the price series into a narrow strip.
  const desktop = width >= 820;
  const compact = scene.compactFit && scene.fit && !solo && height < 478;
  const minMain = compact
    ? small
      ? 130
      : 172
    : scene.fit || solo
      ? desktop
        ? 222
        : small
          ? 132
          : 170
      : Math.max(375, height * 0.84);
  const minEach = compact
    ? small
      ? 44
      : 46
    : solo
      ? 150
      : scene.fit
        ? desktop && n <= 4
          ? 58
          : desktop && height < 510
            ? 40
            : desktop
              ? 46
              : 58
        : 155;
  const H = Math.ceil(Math.max(height, minMain + n * minEach + 24)),
    chartH = H - 24;
  const proportion = desktop
    ? [1, 0.76, 0.67, 0.6, 0.55, 0.55]
    : [1, 0.73, 0.59, 0.49, 0.43, 0.4];
  const mainH = n
    ? Math.round(
        clamp(
          chartH * (solo ? 0.55 : (proportion[n] ?? 0.55)),
          minMain,
          chartH - minEach * n,
        ),
      )
    : chartH;
  const paneH = (chartH - mainH) / (n || 1);
  const rows = scene.bars.slice(range.first, range.first + range.count);
  const left = small ? 5 : 12,
    right = width - (small ? 57 : 71),
    endX = right - (small ? 8 : 20);
  const gap = (endX - left) / Math.max(1, range.count);
  const x = (i: number) => left + (i - range.first + 0.5) * gap;
  const index = (p: number) =>
    clamp(
      range.first + Math.floor((p - left) / gap),
      range.first,
      range.first + range.count - 1,
    );
  const tickStep = Math.max(
    1,
    Math.ceil(
      range.count / Math.max(2, Math.floor((endX - left) / (small ? 70 : 116))),
    ),
  );
  const ticks: number[] = [];
  for (let i = range.first + range.count - 1; i >= range.first; i -= tickStep)
    if (x(i) - left >= 19) ticks.push(i);
  const main = paneScale(
    "main",
    0,
    mainH,
    rows
      .flatMap((b) => [
        b.low,
        b.high,
        ...scene.mas.map((m) => signalValue(b, "ma" + m)),
      ])
      .concat(scene.lines.map((l) => l.price))
      .concat(
        scene.maOverlay?.bands.flatMap((band) =>
          band.confirmed_on <= rows.at(-1)?.date &&
          band.end_date >= rows[0]?.date
            ? [band.low, band.high]
            : [],
        ) ?? [],
      )
      .concat(
        scene.maOverlay?.focus?.crosses
          .filter(
            (point) =>
              point.date <= rows.at(-1)?.date && point.date >= rows[0]?.date,
          )
          .map((p) => p.price) ?? [],
      ),
    small,
    scene.lines.length
      ? Math.max(...rows.map((b) => b.high).filter(finite))
      : undefined,
  );
  const scales = panes.map((pane, i) => {
    const values = rows.flatMap((b) => {
      switch (pane) {
        case "volume":
          return [b.volume];
        case "breadth":
          return [b.advancers ?? b.up_count];
        case "boll": {
          const point = scene.boll.get(b.date);
          return [b.high, b.low, point?.upper, point?.middle, point?.lower];
        }
        case "kdj":
          return [signalValue(b, "kdj_k"), signalValue(b, "kdj_d")];
        case "macd":
          return [
            signalValue(b, "macd_dif"),
            signalValue(b, "macd_dea"),
            signalValue(b, "macd_hist"),
          ];
      }
    });
    return paneScale(pane, mainH + i * paneH, paneH, values, small);
  });
  const byDate = new Map(scene.bars.map((bar, i) => [bar.date as string, i]));
  const has = (i: number) => i >= range.first && i < range.first + range.count;
  return {
    width,
    H,
    small,
    chartH,
    mainH,
    rows,
    left,
    right,
    gap,
    x,
    index,
    ticks,
    main,
    scales,
    byDate,
    has,
    range,
  };
}
export type Geometry = ReturnType<typeof sceneGeometry>;
