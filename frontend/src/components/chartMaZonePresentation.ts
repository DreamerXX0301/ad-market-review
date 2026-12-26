import type { Row } from "../lib/api";
import type { CustomSeriesOption } from "echarts/charts";
import type { ChartPeriod } from "./candleChange";

type Side = "support" | "resistance";
type Crossing = {
  fast: number;
  slow: number;
  date: string;
  price: number;
  fraction: number;
};
type Volume = {
  state: "normal" | "expanded" | "contracted" | "unknown";
  ratio: number | null;
  reason: string | null;
  mean_start: string | null;
  mean_end: string | null;
};
type Test = {
  date: string;
  state: "recovered" | "pierced_recovered" | "inside" | "broken";
  volume: Volume;
};
type Outcome = {
  state: "pending" | "interrupted" | "complete";
  through: string;
  observed: number;
  held: boolean | null;
  change_pct: number | null;
};
type Formation = {
  id: string;
  low: number;
  high: number;
  confirmed_on: string;
  crosses: Crossing[];
  span: number;
  volume: Volume;
};
export type MaBand = Formation & {
  kind: Side;
  end_date: string;
  status:
    "active" | "invalid" | "broken" | "expired" | "interrupted" | "superseded";
  touch_count: number;
  first_touch: Test | null;
  last_touch: Test | null;
  rebound: { date: string; volume: Volume } | null;
  follow_up: Outcome | null;
};
export type MaRecord =
  | MaBand
  | (Formation & {
      kind: "spider";
      spread: number;
      body_pct: number;
      long_body: boolean;
      follow_up: Outcome;
    });
export type MaZoneView = {
  scope: string;
  unit: "点" | "元";
  cycle: "日" | "周" | "月";
  reason: string;
  reference: string | null;
  start: string | null;
  pending: { kind: Side; crosses: Crossing[] }[];
  records: MaRecord[];
  rows: Map<string, Row>;
};

const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;
const side = (v: unknown): v is Side => v === "support" || v === "resistance";
const pairs = [
  [5, 10],
  [5, 20],
  [10, 20],
];

export function chartMaZones(
  chart: Row | null | undefined,
  id: string,
  period: ChartPeriod,
  asOf?: string,
): MaZoneView | null {
  const v = chart?.ma_zones;
  if (
    !chart ||
    chart.instrument?.instrument_id !== id ||
    chart.period !== period ||
    typeof chart.as_of !== "string" ||
    (asOf && chart.as_of !== asOf) ||
    !chart.snapshot_id ||
    !["none", "forward_event_affine"].includes(chart.price_basis) ||
    v?.algorithm !== "ma-cross-zones-v1" ||
    v.instrument_id !== id ||
    v.period !== period ||
    v.as_of !== chart.as_of ||
    v.price_basis !== chart.price_basis ||
    v.snapshot_id !== chart.snapshot_id ||
    !["ready", "unknown"].includes(v.state) ||
    ![chart.bars, v.zones, v.spiders, v.pending].every(Array.isArray)
  )
    return null;

  const rows = new Map<string, Row>();
  const indices = new Map<string, number>();
  for (const [index, bar] of chart.bars.entries()) {
    if (
      typeof bar?.date !== "string" ||
      bar.date > chart.as_of ||
      (index > 0 && chart.bars[index - 1].date >= bar.date)
    )
      return null;
    rows.set(bar.date, bar);
    indices.set(bar.date, index);
  }
  const last = chart.bars.at(-1);
  const forming =
    (period === "W" && last?.week_closed === false) ||
    (period === "M" && last?.month_closed === false);
  const through = chart.bars.at(forming ? -2 : -1)?.date;
  if (
    v.state === "ready" &&
    (!v.reference_date ||
      v.reference_date !== through ||
      last?.date !== chart.as_of ||
      !indices.has(v.window_start))
  )
    return null;

  const known = (day: string) => indices.has(day) && day <= through;
  const volumeOk = (vol: Volume, day: string) =>
    vol?.state === "unknown"
      ? vol.ratio === null
      : positive(vol?.ratio) &&
        !!vol.mean_start &&
        !!vol.mean_end &&
        known(vol.mean_start) &&
        known(vol.mean_end) &&
        vol.mean_start <= vol.mean_end &&
        vol.mean_end < day;
  const crossesOk = (xs: Crossing[], day: string, count: number) =>
    Array.isArray(xs) &&
    xs.length === count &&
    xs.every(
      (x, i) =>
        x?.fast === pairs[i][0] &&
        x.slow === pairs[i][1] &&
        positive(x.price) &&
        Number.isFinite(x.fraction) &&
        x.fraction >= 0 &&
        x.fraction <= 1 &&
        known(x.date) &&
        x.date <= day,
    );
  const outcomeOk = (e: Outcome, start: string, spider: boolean) =>
    !!e &&
    known(e.through) &&
    e.observed === indices.get(e.through)! - indices.get(start)! &&
    (e.state === "complete"
      ? e.observed === 5 &&
        Number.isFinite(e.change_pct) &&
        (spider ? e.held === null : typeof e.held === "boolean")
      : ["pending", "interrupted"].includes(e.state) &&
        e.observed >= 0 &&
        e.observed < 5 &&
        e.change_pct === null &&
        e.held === null);
  const formationOk = (q: Formation) =>
    known(q?.confirmed_on) &&
    q.confirmed_on >= v.window_start &&
    positive(q.low) &&
    positive(q.high) &&
    crossesOk(q.crosses, q.confirmed_on, 3) &&
    q.crosses.some((x) => x.date === q.confirmed_on) &&
    Math.min(...q.crosses.map((x) => x.price)) === q.low &&
    Math.max(...q.crosses.map((x) => x.price)) === q.high &&
    volumeOk(q.volume, q.confirmed_on);
  const records: MaRecord[] = [];
  for (const z of v.zones as MaBand[]) {
    if (
      !formationOk(z) ||
      !side(z.kind) ||
      z.low >= z.high ||
      !known(z.end_date) ||
      z.end_date < z.confirmed_on ||
      ![
        "active",
        "invalid",
        "broken",
        "expired",
        "interrupted",
        "superseded",
      ].includes(z.status) ||
      (z.status === "active" &&
        (z.end_date !== v.reference_date || v.state !== "ready")) ||
      !Number.isInteger(z.touch_count) ||
      z.touch_count < 0 ||
      (z.first_touch ? z.touch_count < 1 : z.touch_count !== 0) ||
      (z.last_touch ? z.touch_count < 2 : z.touch_count > 1)
    )
      return null;
    const { first_touch: first, last_touch: recent, rebound } = z;
    const during = (day: string) =>
      known(day) && day > z.confirmed_on && day <= z.end_date;
    if (
      [first, recent].some(
        (t) =>
          t &&
          (!during(t.date) ||
            !volumeOk(t.volume, t.date) ||
            !["recovered", "pierced_recovered", "inside", "broken"].includes(
              t.state,
            )),
      ) ||
      (first && recent && first.date >= recent.date) ||
      (first
        ? !z.follow_up || !outcomeOk(z.follow_up, first.date, false)
        : z.follow_up) ||
      (rebound &&
        (!first ||
          !during(rebound.date) ||
          rebound.date <= first.date ||
          !volumeOk(rebound.volume, rebound.date)))
    )
      return null;
    records.push({ ...z, id: `${z.kind}:${z.confirmed_on}` });
  }
  for (const s of v.spiders) {
    if (
      !formationOk(s) ||
      !positive(s.spread) ||
      !Number.isFinite(s.body_pct) ||
      typeof s.long_body !== "boolean" ||
      !outcomeOk(s.follow_up, s.confirmed_on, true)
    )
      return null;
    records.push({ ...s, kind: "spider", id: "spider:" + s.confirmed_on });
  }
  if (
    v.pending.some(
      (p: Row) =>
        v.state !== "ready" ||
        !side(p?.kind) ||
        !crossesOk(p.crosses, v.reference_date, 2),
    )
  )
    return null;
  return {
    scope: [
      id,
      chart.snapshot_id,
      chart.as_of,
      period,
      chart.price_basis,
      chart.raw_sha256,
    ].join("|"),
    unit: chart.instrument.kind === "index" ? "点" : "元",
    cycle: period === "D" ? "日" : period === "W" ? "周" : "月",
    reason: typeof v.reason === "string" ? v.reason : "",
    reference: v.reference_date,
    start: v.window_start,
    pending: v.pending,
    records: records.sort((a, b) =>
      b.confirmed_on.localeCompare(a.confirmed_on),
    ),
    rows,
  };
}

export const maKinds = {
  support: "价托",
  resistance: "价压",
  spider: "金蜘蛛",
} as const;
export const maColors = {
  support: "#148d85",
  resistance: "#ce6a32",
  spider: "#b78108",
};
export function maPrice(price: number) {
  return price.toFixed(price < 100 ? 3 : 2);
}
export function maRange(z: MaRecord) {
  const a = maPrice(z.low),
    b = maPrice(z.high);
  return a === b && z.low !== z.high
    ? `${z.low.toFixed(5)}–${z.high.toFixed(5)}`
    : `${a}–${b}`;
}

export function touchLabel(z: MaBand, t: Test) {
  const support = z.kind === "support";
  if (t.state === "broken") return support ? "收盘失守" : "收盘突破";
  if (t.state === "inside") return "收在带内";
  if (t.state === "pierced_recovered") return support ? "下刺收回" : "上刺回落";
  return support ? "收回上沿" : "回落至下沿或以下";
}

/** Keep the closing event visible for one bar without extending a failed band. */
export function currentMaRecords(view: MaZoneView, includePastSpiders = false) {
  return view.records.filter((r) =>
    r.kind === "spider"
      ? includePastSpiders || r.confirmed_on === view.reference
      : r.status === "active" ||
        (r.end_date === view.reference &&
          (r.status === "broken" ||
            r.status === "expired" ||
            r.status === "invalid")),
  );
}

export function maWindow(bars: Row[], record: MaRecord) {
  const first = Math.min(
    ...record.crosses.map((x) => bars.findIndex((b) => b.date === x.date)),
  );
  const last = Math.max(
    ...[
      record.confirmed_on,
      record.kind === "spider" ? null : record.end_date,
      record.follow_up?.through,
    ].map((day) => bars.findIndex((b) => b.date === day)),
  );
  const scale = 100 / Math.max(1, bars.length - 1);
  const end = Math.min(bars.length - 1, Math.max(last + 5, first + 16));
  return {
    start: Math.max(0, Math.min(first - 12, end - 34)) * scale,
    end: Math.min(100, end * scale),
  };
}

/** Date-local hover text never includes outcomes or a later reaction. */
export function maZoneOverlay(
  view: MaZoneView,
  selected: MaRecord | undefined,
) {
  const shown = selected ? [selected] : currentMaRecords(view, true);
  const series: Row[] = [];
  const notes = new Map<string, string[]>();
  const marks: Row[] = [];
  const bands: MaBand[] = [];
  const points: {
    day: string;
    price: number;
    text: string;
    color: string;
    top: boolean;
  }[] = [];
  const base = {
    xAxisIndex: 0,
    yAxisIndex: 0,
    silent: true,
    animation: false,
    tooltip: { show: false },
    clip: true,
  };
  function point(
    day: string,
    price: number,
    text: string,
    color: string,
    note: string,
    top = false,
  ) {
    points.push({ day, price, text, color, top });
    marks.push({
      value: [day, price],
      itemStyle: { color, opacity: 1 },
      label: {
        formatter: text,
        position: top ? "top" : "bottom",
        color: "#fff",
        backgroundColor: color,
        padding: [2, 4],
        borderRadius: 3,
      },
    });
    notes.set(day, [...(notes.get(day) ?? []), note]);
  }
  for (const r of shown) {
    const color = maColors[r.kind];
    if (r.kind === "spider") {
      point(
        r.confirmed_on,
        view.rows.get(r.confirmed_on)!.high,
        "金蜘蛛",
        color,
        "金蜘蛛 · " + (r.long_body ? "阳线实体已达4%" : "阳线实体未达4%"),
        true,
      );
      continue;
    }
    if (r.status === "invalid") continue;
    bands.push(r);
    const support = r.kind === "support";
    const name = maKinds[r.kind],
      [near, far] = support ? [r.high, r.low] : [r.low, r.high];
    const from = [r.confirmed_on, r.low],
      to = [r.end_date, r.high];
    series.push({
      ...base,
      name,
      type: "line",
      data: [],
      z: 0,
      ...(r.confirmed_on === r.end_date
        ? {
            markLine: {
              silent: true,
              animation: false,
              symbol: "none",
              label: { show: false },
              lineStyle: { color, width: 4, type: "solid" },
              data: [[{ coord: from }, { coord: to }]],
            },
          }
        : {
            markArea: {
              silent: true,
              animation: false,
              label: { show: false },
              itemStyle: {
                color: color + "26",
                borderColor: color,
                borderWidth: 1,
                borderType: support ? "solid" : "dashed",
              },
              data: [[{ coord: from }, { coord: to }]],
            },
          }),
    });
    point(
      r.confirmed_on,
      far,
      name,
      color,
      name + "确认 · " + maRange(r),
      !support,
    );
    if (r.first_touch) {
      const t = r.first_touch;
      const label =
        t.state === "broken"
          ? support
            ? "首踩失守"
            : "首探突破"
          : support
            ? "首踩"
            : "首探";
      point(
        t.date,
        near,
        label,
        color,
        name + (support ? "首踩" : "首探") + " · " + touchLabel(r, t),
        support,
      );
    }
    if (r.rebound) {
      point(
        r.rebound.date,
        view.rows.get(r.rebound.date)!.high,
        "放量反弹",
        color,
        "缩量首踩后放量反弹",
        true,
      );
    }
    if (r.status === "broken" && r.first_touch?.date !== r.end_date) {
      const label = support ? "失守" : "突破";
      point(r.end_date, far, label, color, name + "收盘" + label, !support);
    }
  }
  if (marks.length)
    series.push({
      ...base,
      name: "均线形态",
      type: "scatter",
      z: 9,
      data: marks,
      symbol: "diamond",
      symbolSize: 8,
      label: { show: true, fontSize: 10, distance: 4 },
      labelLayout: { hideOverlap: true },
    });
  // Category axes round fractional indices. Interpolate the two adjacent
  // pixel centres on every zoom instead. These rings only exist in review.
  if (selected) {
    const renderItem: CustomSeriesOption["renderItem"] = (_, api) => {
      const i = Number(api.value(0)),
        price = api.value(1);
      const [left] = api.coord([i - 1, price]);
      const [right, cy] = api.coord([i, price]);
      const cx = left + Number(api.value(2)) * (right - left);
      return {
        type: "circle",
        shape: { cx, cy, r: 4 },
        style: {
          stroke: maColors[selected.kind],
          fill: "rgba(255,255,255,0.65)",
          lineWidth: 2,
        },
      };
    };
    series.push({
      ...base,
      type: "custom",
      name: "回看均线交点",
      z: 8,
      renderItem,
      encode: { x: 0, y: 1 },
      data: selected.crosses.map((p) => [p.date, p.price, p.fraction]),
    });
  }
  return { series, notes, bands, points, focus: selected };
}
