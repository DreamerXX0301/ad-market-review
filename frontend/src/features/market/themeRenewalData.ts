import type { History, HistoryItem, Member } from "./themeHistoryData";

type Points = History["points"];
export type Seal = Omit<Member, "branch"> & { change_pct: number | null };
export type Lane = {
  branch: string;
  old_high: boolean;
  promoted: number;
  second: number | null;
  first: number;
  examples: (Member & Seal)[];
  order: {
    slot: string;
    before: number;
    together: number;
    after: number;
  } | null;
};
export type Step = {
  date: string;
  original: number;
  high: number;
  fresh: number;
  restart: number;
  pending: number;
  first?: number;
  second?: number | null;
  uncertain?: number;
};
type Stop = { date: string; reason: string };
type Declines = { valid: number; down: number; deep: number };
type StartFeedback = {
  all: Declines;
  high: Declines;
  single_pct: number | null;
};
export type Batch = {
  date: string;
  prior_date: string;
  since: string | null;
  steps: (Step | Stop)[];
  start_feedback?: StartFeedback;
  originals?: (Member & Seal & { start_height: number })[];
  branches?: number;
  lanes?: Lane[];
  restarts?: Seal[];
  unresolved?: Seal[];
  stock_only?: {
    total: number;
    held: number;
    pending: number;
    examples: Seal[];
  };
};
export type Renewal = { key: string; point: Points[number]; events: Batch[] };

export const survivors = (r: Step) => r.fresh + r.restart + r.pending;
const count = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const text = (x: unknown) => typeof x === "string" && !!x.trim();
const slots = [
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
  "close",
];

function validSamples(
  rows: Seal[] | undefined,
  size: number,
  level: number,
  ids: Set<string>,
) {
  return (
    Array.isArray(rows) &&
    rows.length === size &&
    rows.every((row) => {
      if (
        !row ||
        !text(row.instrument_id) ||
        !text(row.name) ||
        ids.has(row.instrument_id) ||
        row.height !== level ||
        !(row.change_pct === null || Number.isFinite(row.change_pct))
      )
        return false;
      ids.add(row.instrument_id);
      return true;
    })
  );
}

function validLanes(
  batch: Batch,
  last: Step,
  depth: number,
  slot: string,
  ids: Set<string>,
) {
  const { lanes, branches } = batch;
  if (depth === 1 || !last.fresh)
    return lanes === undefined && branches === undefined;
  const capacities = [last.fresh, last.second ?? 0, last.first ?? 0];
  if (
    !Array.isArray(lanes) ||
    !count(branches) ||
    !branches ||
    lanes.length !== Math.min(branches, 3) ||
    branches > capacities.reduce((a, b) => a + b)
  )
    return false;
  const names = new Set<string>();
  let a = 0,
    b = 0,
    c = 0;
  for (const lane of lanes) {
    if (
      !lane ||
      !text(lane.branch) ||
      names.has(lane.branch) ||
      typeof lane.old_high !== "boolean" ||
      !count(lane.promoted) ||
      !count(lane.first) ||
      (depth === 2 ? lane.second !== null : !count(lane.second))
    )
      return false;
    names.add(lane.branch);
    const levels = [
      lane.promoted ? depth : 0,
      lane.second ? 2 : 0,
      lane.first ? 1 : 0,
    ].filter(Boolean);
    if (
      !levels.length ||
      !Array.isArray(lane.examples) ||
      lane.examples.length !== levels.length ||
      !lane.examples.every(
        (s, i) =>
          s?.branch === lane.branch && validSamples([s], 1, levels[i], ids),
      )
    )
      return false;
    a += lane.promoted;
    b += lane.second ?? 0;
    c += lane.first;
    const t = lane.order;
    if (t !== null) {
      if (
        !t ||
        lane.promoted !== 1 ||
        !lane.first ||
        ![t.before, t.together, t.after].every(count) ||
        t.before + t.together + t.after !== lane.first
      )
        return false;
      const pos = slots.indexOf(t.slot),
        end = slots.indexOf(slot);
      if (
        end < 1 ||
        pos < 0 ||
        pos > end ||
        (t.before > 0 && pos === 0) ||
        (t.after > 0 && pos === end)
      )
        return false;
    }
  }
  const sums = [a, b, c];
  return (
    a > 0 &&
    sums.every((n, i) =>
      branches === lanes.length ? n === capacities[i] : n <= capacities[i],
    ) &&
    branches - lanes.length <=
      capacities.reduce((n, v, i) => n + v - sums[i], 0)
  );
}

function validFeedback(
  value: StartFeedback | undefined,
  total: number,
  tops: number,
) {
  if (!value?.all || !value.high) return false;
  const { all, high, single_pct: pct } = value;
  const valid = (r: Declines, n: number) =>
    [r.valid, r.down, r.deep].every(count) &&
    r.deep <= r.down &&
    r.down <= r.valid &&
    r.valid <= n;
  if (
    !valid(all, total) ||
    !valid(high, tops) ||
    !valid(
      {
        valid: all.valid - high.valid,
        down: all.down - high.down,
        deep: all.deep - high.deep,
      },
      total - tops,
    )
  )
    return false;
  if (tops !== 1 || !high.valid) return pct === null;
  return (
    pct !== null &&
    Number.isFinite(pct) &&
    high.down === Number(pct < 0) &&
    high.deep === Number(pct <= -5)
  );
}

function validOriginals(
  rows: Batch["originals"],
  last: Step,
  prior: HistoryItem["days"][number],
  depth: number,
  ids: Set<string>,
) {
  if (!Array.isArray(rows) || rows.length !== Math.min(2, last.original))
    return false;
  const highs = rows.filter((s) => s?.start_height === prior.highest).length;
  const expected =
    last.original === last.high ? rows.length : Number(last.high > 0);
  if (highs !== expected) return false;
  return rows.every(
    (s) =>
      s &&
      count(s.start_height) &&
      s.start_height > 0 &&
      s.start_height <= prior.highest &&
      text(s.branch) &&
      validSamples([s], 1, s.start_height + depth, ids),
  );
}

function validBatch(batch: Batch, item: HistoryItem, points: Points) {
  const start = points.findIndex((p) => p.date === batch?.date);
  const prior = item.days[start - 1];
  if (
    !prior ||
    prior.partial ||
    prior.highest < 3 ||
    prior.sealed < 3 ||
    start < points.length - 3 ||
    batch.prior_date !== points[start - 1].date ||
    batch.since !== (points[start - 2]?.date ?? null) ||
    !Array.isArray(batch.steps) ||
    !batch.steps.length ||
    batch.steps.length > points.length - start
  )
    return false;
  let prev: Step | undefined;
  const ids = new Set<string>();
  for (const [j, s] of batch.steps.entries()) {
    const day = item.days[start + j];
    if (!s || s.date !== points[start + j].date) return false;
    if ("reason" in s) {
      if (
        !["归因不全", "分支待核", "归因变化", "板高待核", "报价待核"].includes(
          s.reason,
        ) ||
        j !== batch.steps.length - 1 ||
        batch.lanes !== undefined ||
        batch.branches !== undefined ||
        batch.originals !== undefined ||
        batch.restarts !== undefined ||
        batch.unresolved !== undefined
      )
        return false;
      const raw = batch.stock_only;
      const n = item.days[start].first;
      if (!prev) return raw === undefined && batch.start_feedback === undefined;
      if (!n) return raw === undefined;
      return (
        !!raw &&
        raw.total === n &&
        count(raw.held) &&
        count(raw.pending) &&
        raw.held + raw.pending <= survivors(prev) &&
        validSamples(
          raw.examples,
          Math.min(3, raw.held),
          points.length - start,
          ids,
        )
      );
    }
    if (
      day.partial ||
      day.promoted == null ||
      ![s.original, s.high, s.fresh, s.restart, s.pending].every(count) ||
      s.high > s.original ||
      s.high > prior.top_count ||
      s.original > prior.sealed ||
      s.original - s.high > prior.sealed - prior.top_count
    )
      return false;
    if (!prev) {
      if (
        !validFeedback(batch.start_feedback, prior.sealed, prior.top_count) ||
        s.original !== day.promoted ||
        s.original + day.first !== day.sealed ||
        survivors(s) !== day.first ||
        (!batch.since && s.pending !== day.first) ||
        s.first !== undefined ||
        s.second !== undefined ||
        s.uncertain !== undefined
      )
        return false;
    } else {
      if (
        s.high > prev.high ||
        s.original > prev.original ||
        s.original - s.high > prev.original - prev.high ||
        s.fresh > prev.fresh ||
        s.restart > prev.restart ||
        s.pending > prev.pending ||
        !count(s.first) ||
        s.first > day.first ||
        !count(s.uncertain)
      )
        return false;
      const n = survivors(s);
      if (j === 1) {
        if (
          s.second !== null ||
          n !== day.second ||
          s.original !== day.high ||
          s.uncertain + s.first > day.first
        )
          return false;
      } else if (
        !count(s.second) ||
        s.second > day.second ||
        s.second > (prev.first ?? 0) ||
        s.original + n !== day.high ||
        s.uncertain + s.first + s.second > day.first + day.second
      )
        return false;
      if (day.promoted !== day.sealed - day.first) return false;
    }
    prev = s;
  }
  const depth = points.length - start;
  return (
    !!prev &&
    batch.steps.length === depth &&
    batch.stock_only === undefined &&
    validOriginals(batch.originals, prev, prior, depth, ids) &&
    validSamples(batch.restarts, Math.min(2, prev.restart), depth, ids) &&
    validSamples(batch.unresolved, Math.min(2, prev.pending), depth, ids) &&
    validLanes(batch, prev, depth, points.at(-1)!.slot, ids)
  );
}

export function boundRenewal(item: HistoryItem, points: Points) {
  const data = item.renewal,
    at = points.at(-1);
  if (
    !at ||
    !data?.point ||
    data.key !== item.key ||
    item.days.length !== points.length ||
    data.point.date !== at.date ||
    data.point.slot !== at.slot ||
    data.point.snapshot_id !== at.snapshot_id ||
    data.point.available_at !== at.available_at ||
    !Array.isArray(data.events) ||
    data.events.length < 1 ||
    data.events.length > 3 ||
    !points.slice(0, -1).every((p) => p.slot === "close") ||
    !data.events.every(
      (e, i) =>
        validBatch(e, item, points) && (!i || data.events[i - 1].date < e.date),
    )
  )
    return null;
  return data;
}

export function ladder(path: Lane) {
  return path.promoted > 0 && (path.second ?? 0) > 0 && path.first > 0;
}
