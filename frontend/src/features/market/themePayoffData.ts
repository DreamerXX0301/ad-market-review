import type { CloseStocks } from "./ReviewStock";
import type {
  History,
  HistoryDay,
  HistoryItem,
  Member,
} from "./themeHistoryData";

export type Score = {
  total: number;
  valid: number;
  up: number;
  down: number;
  failed: number;
  resealed: number;
  deep: number;
  limit_down: number;
  board_unknown: number;
  median_pct: number | null;
};
export type Example = Member & { quote: CloseStocks[string] };
type Source = Member & { previous_pct: number };
export type Carry = Score & {
  date: string;
  source: Source;
  held: number;
  examples: (Example & { start_pct: number; previous_pct: number })[];
};
export type Tier = Score & {
  outside: Pick<Score, "total" | "valid" | "median_pct">;
  examples: Example[];
};
export type Path = {
  source?: Source | null;
  leaders: number;
  leader_valid: number;
  weak: number;
  total: number;
  valid: number;
  held: number;
  turned: number;
  deep: number;
  repeated: number;
  examples: (Example & { previous_pct: number })[];
};
export type Payoff = {
  key: string;
  carry?: Carry | null;
  point: History["points"][number];
  prior_date: string;
  current: {
    all: Score;
    advanced: number | null;
    high: Tier | null;
    middle: Tier | null;
    first: Tier | null;
    later: Score | null;
  } | null;
  lag: {
    date: string;
    middle?:
      | (Score & {
          original: number;
          examples: (Example & { previous_pct: number })[];
        })
      | null;
    first: Path | null;
    later: Path | null;
    later_total: number | null;
  } | null;
};

const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
const fields = [
  "total",
  "valid",
  "up",
  "down",
  "failed",
  "resealed",
  "deep",
  "limit_down",
  "board_unknown",
] as const;

function validScore(s: Score) {
  return (
    !!s &&
    fields.every((k) => count(s[k])) &&
    s.valid <= s.total &&
    s.up + s.down <= s.valid &&
    s.failed <= s.down &&
    s.deep <= s.down &&
    s.resealed + s.failed <= s.total &&
    s.limit_down + s.board_unknown <= s.total &&
    s.limit_down + s.resealed <= s.total &&
    (s.valid > 0 ? Number.isFinite(s.median_pct) : s.median_pct === null)
  );
}
function example(s: Example) {
  return (
    !!s &&
    typeof s.name === "string" &&
    typeof s.branch === "string" &&
    typeof s.instrument_id === "string" &&
    !!s.instrument_id &&
    count(s.height) &&
    s.height > 0 &&
    Number.isFinite(s.quote?.change_pct) &&
    ["normal", "limit_up", "limit_down", "unknown"].includes(s.quote.state) &&
    (s.quote.board_count === null ||
      (s.quote.state === "limit_up" &&
        count(s.quote.board_count) &&
        s.quote.board_count > 0))
  );
}
function validTier(t: Tier | null, n: number, accepts: (h: number) => boolean) {
  if (!n) return t === null;
  const ref = t?.outside;
  return (
    !!t &&
    validScore(t) &&
    n === t.total &&
    !!ref &&
    count(ref.valid) &&
    count(ref.total) &&
    ref.valid <= ref.total &&
    (ref.valid === ref.total && ref.total >= 5
      ? Number.isFinite(ref.median_pct)
      : ref.median_pct === null) &&
    Array.isArray(t.examples) &&
    t.examples.length <= Math.min(3, t.valid) &&
    t.examples.every((s) => example(s) && accepts(s.height))
  );
}

function validCurrent(
  c: NonNullable<Payoff["current"]>,
  a: HistoryDay,
  b: HistoryDay,
) {
  const high = a.highest > 1 ? a.top_count : 0;
  if (
    a.partial ||
    !a.sealed ||
    !validScore(c.all) ||
    c.all.total !== a.sealed ||
    !validTier(c.high, high, (h) => h === a.highest) ||
    !validTier(
      c.middle,
      a.sealed - high - a.first,
      (h) => h > 1 && h < a.highest,
    ) ||
    !validTier(c.first, a.first, (h) => h === 1)
  )
    return false;
  const tiers = [c.high, c.middle, c.first].filter((t): t is Tier => !!t);
  const ids = tiers.flatMap((t) => t.examples.map((s) => s.instrument_id));
  if (
    new Set(ids).size !== ids.length ||
    !fields.every((k) => tiers.reduce((n, t) => n + t[k], 0) === c.all[k])
  )
    return false;
  if (
    c.advanced !== null &&
    !(
      count(c.advanced) &&
      a.highest >= 3 &&
      a.sealed >= 3 &&
      b.promoted != null &&
      c.advanced <= b.promoted &&
      c.advanced <= high &&
      c.advanced === c.high?.resealed
    )
  )
    return false;
  return (
    c.later === null ||
    (a.sealed >= 3 &&
      a.highest >= 3 &&
      high === 1 &&
      validScore(c.later) &&
      fields.every((k) => c.later![k] <= c.all[k] - c.high![k]))
  );
}

function validSource(s: Source, highest: number) {
  return (
    !!s &&
    typeof s.name === "string" &&
    typeof s.instrument_id === "string" &&
    !!s.instrument_id &&
    count(s.height) &&
    s.height >= 2 &&
    s.height <= highest &&
    Number.isFinite(s.previous_pct) &&
    s.previous_pct <= -5
  );
}

function validPath(
  p: Path | null,
  leaders: number,
  n: number,
  peak: number,
  accepts: (h: number) => boolean,
) {
  if (!n) return p === null;
  return (
    !!p &&
    [
      p.total,
      p.valid,
      p.held,
      p.turned,
      p.deep,
      p.repeated,
      p.leaders,
      p.leader_valid,
      p.weak,
    ].every(count) &&
    p.leaders === leaders &&
    p.weak <= p.leader_valid &&
    (p.source === undefined ||
      (p.weak
        ? !!p.source && validSource(p.source, peak)
        : p.source === null)) &&
    p.leader_valid <= leaders &&
    p.total === n &&
    p.valid <= n &&
    p.held <= p.valid &&
    p.turned <= p.held &&
    p.deep <= p.turned &&
    p.repeated <= p.valid - p.held &&
    Array.isArray(p.examples) &&
    p.examples.length <= Math.min(2, p.turned + p.repeated) &&
    p.examples.every(
      (s) =>
        example(s) &&
        accepts(s.height) &&
        Number.isFinite(s.previous_pct) &&
        s.quote.change_pct !== null &&
        s.quote.change_pct < 0,
    ) &&
    new Set(p.examples.map((s) => s.instrument_id)).size === p.examples.length
  );
}

// Fail closed for this optional panel. Never invalidate the original history on a bad extension.
export function boundPayoff(item: HistoryItem, points: History["points"]) {
  const p = item.payoff,
    at = points.at(-1),
    y = points.at(-2),
    prev = item.days.at(-2),
    now = item.days.at(-1);
  if (
    !p?.point ||
    !prev ||
    !now ||
    !at ||
    !y ||
    item.days.length !== points.length ||
    p.key !== item.key ||
    p.prior_date !== y.date ||
    y.slot !== "close" ||
    p.point.date !== at.date ||
    p.point.slot !== at.slot ||
    p.point.snapshot_id !== at.snapshot_id ||
    p.point.available_at !== at.available_at ||
    (!p.current && !p.lag && !p.carry) ||
    (p.current !== null && (!p.current || !validCurrent(p.current, prev, now)))
  )
    return null;
  const l = p.lag;
  if (l !== null) {
    const a = item.days.at(-3);
    if (
      !l ||
      !a ||
      a.partial ||
      a.highest < 3 ||
      a.sealed < 3 ||
      l.date !== points.at(-3)?.date ||
      !validPath(
        l.first,
        a.sealed - a.first,
        a.first,
        a.highest,
        (h) => h === 1,
      ) ||
      (l.later_total !== null &&
        (a.top_count !== 1 ||
          !count(l.later_total) ||
          l.later_total >= a.sealed)) ||
      !validPath(
        l.later,
        1,
        l.later_total ?? 0,
        a.highest,
        (h) => h < a.highest,
      ) ||
      (l.later?.source && l.later.source.height !== a.highest) ||
      (!l.first && !l.later && !l.middle)
    )
      return null;
    const m = l.middle;
    if (
      m != null &&
      (!validScore(m) ||
        m.original !== a.sealed - a.first - a.top_count ||
        m.total < 2 ||
        m.total > m.original ||
        m.total * 2 < m.original ||
        !Array.isArray(m.examples) ||
        m.examples.length > Math.min(m.valid, 3) ||
        !m.examples.every(
          (s) =>
            example(s) &&
            s.height > 1 &&
            s.height < a.highest &&
            Number.isFinite(s.previous_pct) &&
            s.previous_pct < 0,
        ) ||
        new Set(m.examples.map((s) => s.instrument_id)).size !==
          m.examples.length)
    )
      return null;
  }
  const carry = p.carry;
  if (carry != null) {
    const a = item.days.at(-4);
    if (
      !a ||
      a.partial ||
      a.sealed < 3 ||
      a.highest < 3 ||
      carry.date !== points.at(-4)?.date ||
      !validScore(carry) ||
      !validSource(carry.source, a.highest) ||
      !count(carry.held) ||
      !carry.total ||
      carry.total > carry.held ||
      carry.held > a.first ||
      !Array.isArray(carry.examples) ||
      carry.examples.length > Math.min(3, carry.valid) ||
      !carry.examples.every(
        (s) =>
          example(s) &&
          s.height === 1 &&
          s.instrument_id !== carry.source.instrument_id &&
          Number.isFinite(s.start_pct) &&
          s.start_pct >= 0 &&
          Number.isFinite(s.previous_pct) &&
          s.previous_pct <= -5,
      ) ||
      new Set(carry.examples.map((s) => s.instrument_id)).size !==
        carry.examples.length
    )
      return null;
  }
  return p;
}

export function flags(c: NonNullable<Payoff["current"]>) {
  const { middle: m, first: f, all: a, advanced } = c;
  const dropped =
    !!m && m.valid === m.total && m.failed >= 2 && m.failed * 2 >= m.total;
  const firstDown =
    !!f && f.valid === f.total && f.total >= 3 && f.down * 2 > f.total;
  const majority = a.valid === a.total && a.total >= 3;
  return {
    advanced: advanced !== null && advanced > 0,
    dropped,
    firstDown,
    rising: majority && a.up * 2 > a.total,
    falling: majority && a.down * 2 > a.total,
  };
}
