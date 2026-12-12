import type { History, HistoryItem, Member } from "./themeHistoryData";

type Points = History["points"];
type Point = Points[number];
type Unsettled = { date: string } & (
  { state: "pending" } | { state: "unknown"; reason: string }
);
export type Recovery = {
  total: number;
  first: number;
  second: number;
  outside: number;
  missing: number;
  examples: (Member & { break_pct: number | null })[];
};
export type Drawdown = {
  base_date: string;
  valid: number;
  down: number;
  high_valid: number;
  high_down: number;
  members?: (Member & { base_price: number; price: number })[];
};
export type Repair = {
  valid: number;
  back: number;
  up_below: number;
  held: number | null;
  lost: number | null;
  prices?: Record<string, number | null>;
  other: number | null;
};
export type Follow = { recovery?: Recovery; repair?: Repair } & (
  | Unsettled
  | {
      date: string;
      state: "verified";
      high: number;
      peers: number;
      same: number | null;
      examples: Member[];
    }
);
export const kinds = {
  hold: "高标晋级，封板减少",
  split: "并列分化",
  within: "同支换高",
  across: "跨支换高",
  change: "高位换人",
  gap: "三板断档",
  unknown: "分歧待核",
} as const;
export type Divergence = {
  date: string;
  kind: keyof typeof kinds;
  held: number | null;
  prior: Member | null;
  reason?: string;
  drawdown?: Drawdown;
  checks: Follow[];
};
export type Transition = { key: string; point: Point; events: Divergence[] };

export type Level = { sealed: number; highest: number };
export type Direction = { name: string; key: string; before: Level; at: Level };
export type PairCheck =
  | Unsettled
  | {
      date: string;
      state: "verified";
      result: "old" | "new" | "both" | "neither" | "shift" | "return";
      old: Level;
      rising: Level;
      excluded: number;
      kept: number;
      peers: number;
      other: number;
      supported: boolean;
    };
export type Pair = {
  date: string;
  old: Direction;
  rising: Direction;
  excluded: number;
  earlier: boolean | null;
  checks: PairCheck[];
};
export type Comparison = { point: Point; events: Pair[] };

const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const member = (x: Member) =>
  x &&
  text(x.instrument_id) &&
  text(x.name) &&
  text(x.branch) &&
  count(x.height) &&
  x.height > 0;
const level = (x: Level) =>
  x &&
  count(x.sealed) &&
  count(x.highest) &&
  (x.sealed === 0) === (x.highest === 0);
export const qualified = (x: Level) => x.sealed >= 3 && x.highest >= 3;
function bound(data: Transition | Comparison, points: Points) {
  const last = points.at(-1);
  return (
    last &&
    points.length >= 2 &&
    data?.point &&
    data.point.date === last.date &&
    data.point.slot === last.slot &&
    data.point.available_at === last.available_at &&
    data.point.snapshot_id === last.snapshot_id &&
    Array.isArray(data.events) &&
    data.events.length >= 1 &&
    data.events.length <= 3 &&
    data.events.every((e, j) => {
      const i = points.findIndex((p) => p.date === e?.date);
      return (
        i > 0 &&
        i >= points.length - 3 &&
        (!j || e.date < data.events[j - 1].date) &&
        Array.isArray(e.checks)
      );
    })
  );
}

function dated(check: PairCheck | Follow, point: Point) {
  if (!check || !point || check.date !== point.date) return false;
  if (
    check.state !== "verified" &&
    [
      "high",
      "peers",
      "same",
      "examples",
      "kept",
      "result",
      "old",
      "rising",
      "other",
      "supported",
    ].some((k) => Object.hasOwn(check, k))
  )
    return false;
  if (point.slot !== "close") return check.state === "pending";
  return (
    check.state === "verified" ||
    (check.state === "unknown" && text(check.reason))
  );
}

function validRecovery(
  c: Follow,
  first: Follow,
  before: HistoryItem["days"][number],
  at: HistoryItem["days"][number],
  held: number,
  now: HistoryItem["days"][number],
) {
  const r = c.recovery;
  if (r === undefined) return true;
  if (
    !r ||
    c.state === "pending" ||
    !r.total ||
    r.total !== before.top_count - held ||
    ![r.total, r.first, r.second, r.outside, r.missing].every(count) ||
    r.first + r.second + r.outside + r.missing > r.total ||
    r.first + r.second > now.sealed ||
    r.second > (first === c ? 0 : (first.recovery?.first ?? 0)) ||
    !Array.isArray(r.examples) ||
    r.examples.length !== Math.min(3, r.first + r.second) ||
    !r.examples.every(
      (x) =>
        member(x) &&
        [1, 2].includes(x.height) &&
        x.height <= now.highest &&
        (x.break_pct === null || Number.isFinite(x.break_pct)) &&
        !at.leaders.some((a) => a.instrument_id === x.instrument_id) &&
        (before.top_count > before.leaders.length ||
          before.leaders.some(
            (a) => a.instrument_id === x.instrument_id && a.branch === x.branch,
          )),
    ) ||
    new Set(r.examples.map((x) => x.instrument_id)).size !==
      r.examples.length ||
    r.examples.filter((x) => x.height === 2).length !== Math.min(3, r.second)
  )
    return false;
  return (
    c.state !== "verified" ||
    c.high + c.peers + r.first + r.second <= now.sealed
  );
}

function validEvent(e: Divergence, item: HistoryItem, points: Points) {
  const i = points.findIndex((p) => p.date === e.date);
  const before = item.days[i - 1],
    at = item.days[i];
  if (
    !before ||
    !at ||
    before.partial ||
    !qualified(before) ||
    !before.top_count ||
    typeof e.kind !== "string" ||
    !Object.hasOwn(kinds, e.kind)
  )
    return false;
  if (e.kind === "unknown")
    return e.held === null && !e.prior && text(e.reason) && !e.checks.length;
  if (
    at.partial ||
    at.promoted == null ||
    e.held === null ||
    !count(e.held) ||
    e.held > before.top_count ||
    e.held > at.promoted ||
    e.checks.length !== points.length - 1 - i
  )
    return false;
  if (e.kind === "hold" || e.kind === "split") {
    if (!e.held || e.held !== at.top_count || at.highest !== before.highest + 1)
      return false;
    if (
      e.kind === "hold"
        ? e.held !== before.top_count || at.sealed >= before.sealed
        : e.held === before.top_count
    )
      return false;
  } else if (
    e.held !== 0 ||
    at.highest > before.highest ||
    at.highest < 3 !== (e.kind === "gap")
  )
    return false;
  if (e.kind === "within" || e.kind === "across") {
    const leader = at.leaders[0],
      old = before.leaders[0];
    if (
      !e.prior ||
      !member(e.prior) ||
      before.top_count !== 1 ||
      at.top_count !== 1 ||
      !leader ||
      !old ||
      leader.instrument_id !== e.prior.instrument_id ||
      leader.instrument_id === old.instrument_id ||
      leader.height !== at.highest ||
      leader.height !== e.prior.height + 1 ||
      e.prior.branch !== leader.branch ||
      (leader.branch === old.branch) !== (e.kind === "within")
    )
      return false;
  } else if (e.prior !== null) return false;
  let high = at.highest >= 3 ? at.top_count : 0,
    peers = at.sealed - high,
    unknown = false;
  return e.checks.every((c, j) => {
    const now = item.days[i + 1 + j];
    if (
      !now ||
      !dated(c, points[i + 1 + j]) ||
      !validRecovery(c, e.checks[0], before, at, e.held!, now)
    )
      return false;
    if (c.state !== "verified") {
      unknown = true;
      return true;
    }
    if (
      unknown ||
      !count(c.high) ||
      !count(c.peers) ||
      c.high > high ||
      c.peers > peers ||
      c.high + c.peers > now.sealed ||
      (c.high
        ? c.same === null || !count(c.same) || c.same > c.peers
        : c.same !== null) ||
      !Array.isArray(c.examples) ||
      c.examples.length !== Number(c.high > 0) + Number(c.peers > 0) ||
      !c.examples.every(
        (x) => member(x) && x.height <= now.highest && x.height >= j + 2,
      ) ||
      new Set(c.examples.map((x) => x.instrument_id)).size !== c.examples.length
    )
      return false;
    if (
      c.high &&
      (c.examples[0].height !== at.highest + j + 1 ||
        (at.top_count <= at.leaders.length &&
          !at.leaders.some(
            (x) =>
              x.instrument_id === c.examples[0].instrument_id &&
              x.branch === c.examples[0].branch,
          )))
    )
      return false;
    high = c.high;
    peers = c.peers;
    return true;
  });
}
export function boundTransition(item: HistoryItem, points: Points) {
  const data = item.transition;
  return data &&
    data.key === item.key &&
    bound(data, points) &&
    data.events.every((e) => validEvent(e, item, points))
    ? data
    : null;
}

// Prices are an independent optional extension. Bad quotes must not hide a verified transition.
function validOrigin(
  d: Drawdown,
  before: HistoryItem["days"][number],
  held: number,
) {
  if (
    ![d.valid, d.down, d.high_valid, d.high_down].every(count) ||
    d.valid > before.sealed ||
    d.high_valid > before.top_count ||
    d.high_valid > d.valid ||
    d.valid - d.high_valid > before.sealed - before.top_count ||
    d.high_down > d.high_valid ||
    d.high_down > before.top_count - held ||
    d.high_down > d.down ||
    d.down - d.high_down > d.valid - d.high_valid
  )
    return false;
  const xs = d.members;
  if (xs === undefined) return true;
  return (
    Array.isArray(xs) &&
    xs.length === d.down &&
    xs.length <= 64 &&
    xs.every((x, index) => {
      if (
        !member(x) ||
        x.height > before.highest ||
        (index > 0 && x.height > xs[index - 1].height) ||
        !Number.isFinite(x.price) ||
        x.price <= 0 ||
        !Number.isFinite(x.base_price) ||
        x.price >= x.base_price
      )
        return false;
      const leader = before.leaders.find(
        (a) => a.instrument_id === x.instrument_id,
      );
      if (leader)
        return (
          x.height === before.highest &&
          leader.name === x.name &&
          leader.branch === x.branch
        );
      return (
        x.height < before.highest || before.top_count > before.leaders.length
      );
    }) &&
    new Set(xs.map((x) => x.instrument_id)).size === xs.length &&
    xs.filter((x) => x.height === before.highest).length === d.high_down
  );
}

// Only bind a full list whose individual price paths explain every aggregate.
function reconciles(d: Drawdown, r: Repair, prior?: Repair) {
  if (!d.members) return r.prices === undefined;
  const values = r.prices;
  if (
    !values ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    Object.keys(values).length !== d.down
  )
    return false;
  let valid = 0,
    back = 0,
    held = 0,
    lost = 0,
    below = 0;
  for (const x of d.members) {
    const id = x.instrument_id,
      price = values[id];
    if (!Object.hasOwn(values, id)) return false;
    if (price === null) continue;
    const prev = prior ? prior.prices?.[id] : x.price;
    if (!prev || !Number.isFinite(price) || price <= 0) return false;
    valid++;
    if (price >= x.base_price) {
      back++;
      if (prev >= x.base_price) held++;
    } else {
      if (price > prev) below++;
      if (prev >= x.base_price) lost++;
    }
  }
  return (
    valid === r.valid &&
    back === r.back &&
    below === r.up_below &&
    (!prior || (held === r.held && lost === r.lost))
  );
}

export function boundDrawdown(
  e: Divergence,
  item: HistoryItem,
  points: Points,
) {
  const d = e.drawdown;
  const i = points.findIndex((p) => p.date === e.date);
  if (
    !d ||
    e.held === null ||
    !points[i - 1] ||
    d.base_date !== points[i - 1].date ||
    !validOrigin(d, item.days[i - 1], e.held)
  )
    return null;
  let prior: Repair | undefined;
  for (const [j, check] of e.checks.entries()) {
    const r = check.repair,
      day = item.days[i + j + 1];
    const total = prior?.valid ?? d.down;
    if (
      !r ||
      ![r.valid, r.back, r.up_below].every(count) ||
      r.valid > total ||
      r.back + r.up_below > r.valid
    )
      return null;
    if (
      r.other !== null &&
      (!count(r.other) ||
        day.partial ||
        day.promoted === null ||
        r.other !== day.promoted - (day.highest >= 2 ? day.top_count : 0))
    )
      return null;
    if (prior) {
      if (
        r.held === null ||
        r.lost === null ||
        !count(r.held) ||
        !count(r.lost) ||
        r.held > r.back ||
        r.lost > r.valid - r.back - r.up_below ||
        r.held + r.lost > prior.back ||
        prior.back - r.held - r.lost > total - r.valid ||
        r.back - r.held > total - prior.back
      )
        return null;
    } else if (r.held !== null || r.lost !== null) return null;
    if (!reconciles(d, r, prior)) return null;
    prior = r;
  }
  return d;
}

function validPair(e: Pair, history: History) {
  const { points, items } = history;
  const i = points.findIndex((p) => p.date === e.date);
  const { old, rising, earlier } = e;
  function matches(
    side: Direction,
    value: Level,
    index: number,
    excluded: number,
  ) {
    if (!level(value)) return false;
    const item =
      items.find((t) => t.key === side.key) ??
      history.followups?.find((t) => t.key === side.key);
    const day = item?.days[index];
    return (
      !item ||
      !!(
        item.name === side.name &&
        day &&
        !day.partial &&
        value.sealed <= day.sealed &&
        day.sealed - value.sealed <= excluded &&
        value.highest <= day.highest &&
        (value.sealed < day.sealed || value.highest === day.highest)
      )
    );
  }
  if (
    !count(e.excluded) ||
    e.checks.length !== points.length - 1 - i ||
    (earlier !== null && (i < 2 || typeof earlier !== "boolean")) ||
    ![old, rising].every(
      (side) =>
        side &&
        text(side.key) &&
        text(side.name) &&
        matches(side, side.before, i - 1, e.excluded) &&
        matches(side, side.at, i, e.excluded),
    ) ||
    old.key === rising.key ||
    !qualified(old.before) ||
    qualified(rising.before) ||
    !qualified(rising.at) ||
    old.before.sealed <= old.at.sealed ||
    rising.before.sealed >= rising.at.sealed
  )
    return false;
  let kept = rising.at.sealed,
    peers = kept - 1,
    excluded = e.excluded,
    unknown = false,
    supported = true;
  return e.checks.every((c, j) => {
    if (!dated(c, points[i + j + 1])) return false;
    if (c.state !== "verified") {
      unknown = true;
      return true;
    }
    if (
      unknown ||
      ![c.kept, c.other, c.peers, c.excluded].every(count) ||
      c.kept > kept ||
      c.peers > peers ||
      c.peers > c.kept ||
      c.excluded < excluded ||
      c.other < c.peers ||
      (!j && c.other !== c.peers) ||
      typeof c.supported !== "boolean" ||
      (!supported && c.supported) ||
      !matches(old, c.old, i + j + 1, c.excluded) ||
      !matches(rising, c.rising, i + j + 1, c.excluded) ||
      c.other + c.kept - c.peers > c.rising.sealed
    )
      return false;
    const a = qualified(c.old),
      b = qualified(c.rising);
    if (b && !c.kept) return false;
    const first = e.checks[0];
    const confirmed =
      j === 1 &&
      first.state === "verified" &&
      first.result === "new" &&
      first.peers > 0 &&
      c.other > 0 &&
      c.supported &&
      earlier !== null;
    const expected = a
      ? b
        ? "both"
        : "old"
      : !b
        ? "neither"
        : confirmed
          ? earlier
            ? "return"
            : "shift"
          : "new";
    if (c.result !== expected) return false;
    kept = c.kept;
    peers = c.peers;
    excluded = c.excluded;
    supported = c.supported;
    return true;
  });
}
export function boundComparison(history: History) {
  const data = history.comparison;
  return data &&
    bound(data, history.points) &&
    data.events.every((e) => validPair(e, history))
    ? data
    : null;
}
