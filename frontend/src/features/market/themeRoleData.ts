import type {
  History,
  HistoryDay,
  HistoryItem,
  Member,
} from "./themeHistoryData";

export const roleSlots = [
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
export const findingLabels = {
  early: "尚无三板高度",
  narrow: "有高度，封板不足三只",
  tied: "并列高度，分开核对",
  unknown: "归因待核",
  behind: "有低板更早出现",
  unseen: "分档先后待核",
  gap: "分档不全，先后待核",
  few: "随后出现不足两只",
  cross: "随后出现的都在其他分支",
  observed: "同支有后续响应",
  repeated: "连续两日有带动旁证",
} as const;
export const lowLabels = {
  lag: "同支补涨线索",
  restart: "再起",
  cross: "跨支接力",
  early: "启动前梯队未齐",
  parallel: "前期未落后",
  unknown: "起点待核",
} as const;
type LowKind = keyof typeof lowLabels;
type Timed = Member & { slot: string };
type OrderRow = Timed & {
  before: number;
  together: number;
  after: number;
  same_branch: number;
  unknown: number;
  examples: Timed[];
};
type LowStock = Member & {
  kind: LowKind;
  prior_height?: number;
  prior_date?: string;
  reference?: Member;
  reference_pct?: number;
  change_pct?: number;
};
export type RiskStock = Member & {
  state: "normal" | "limit_down";
  change_pct: number | null;
};
export type TrackCell =
  Pick<Member, "height" | "branch"> | "outside" | 0 | null;
type Track = Pick<Member, "name" | "instrument_id"> & { cells: TrackCell[] };
export type Linkage = {
  key: string;
  point: History["points"][number];
  finding: keyof typeof findingLabels;
  tracks?: Track[];
  order: { expected: number; slots: string[]; rows: OrderRow[] } | null;
  follow: {
    date: string;
    high: Member;
    high_advanced: boolean | null;
    complete: boolean;
    before: number;
    after: number;
    same_branch: number;
    promoted: number;
    same_advanced: number;
    unknown: number;
    examples: Member[];
  } | null;
  support: { total: number; same_branch: number; examples: Member[] } | null;
  low: {
    total: number;
    promoted: number;
    missing: number;
    counts: Record<LowKind, number>;
    examples: LowStock[];
  } | null;
  risk: {
    total: number;
    negative: number;
    unknown: number;
    examples: RiskStock[];
  } | null;
};

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const stock = (s: Member) =>
  !!s &&
  typeof s.name === "string" &&
  typeof s.instrument_id === "string" &&
  typeof s.branch === "string" &&
  count(s.height) &&
  s.height > 0;
const sample = (items: Member[], n: number) =>
  Array.isArray(items) &&
  items.length === Math.min(n, 3) &&
  items.every(stock) &&
  new Set(items.map((x) => x.instrument_id)).size === items.length;

function validTracks(rows: Track[], days: HistoryItem["days"]) {
  return (
    Array.isArray(rows) &&
    rows.length <= 6 &&
    new Set(rows.map((s) => s?.instrument_id)).size === rows.length &&
    rows.every(
      (s) =>
        typeof s?.instrument_id === "string" &&
        s.instrument_id.length > 0 &&
        typeof s.name === "string" &&
        s.name.length > 0 &&
        Array.isArray(s.cells) &&
        s.cells.length === days.length &&
        s.cells.slice(-2).some((c) => c && typeof c === "object") &&
        s.cells.every((c, i) => {
          const day = days[i];
          const top = day.leaders.find(
            (v) => v.instrument_id === s.instrument_id,
          );
          if (top)
            return (
              !!c &&
              typeof c === "object" &&
              c.height === top.height &&
              c.branch === top.branch
            );
          if (c === "outside") return !day.partial;
          return (
            c === 0 ||
            c === null ||
            (count(c.height) &&
              c.height > 0 &&
              c.height <= day.highest &&
              typeof c.branch === "string" &&
              c.branch.length > 0)
          );
        }),
    )
  );
}

function findingFor(day: HistoryItem["days"][number], order: Linkage["order"]) {
  if (day.highest < 3) return "early";
  if (day.top_count > 1) return "tied";
  if (day.sealed < 3) return "narrow";
  const high = order?.rows[0];
  if (!high || !order) return "unseen";
  if (high.before > 0) return "behind";
  if (high.unknown || order.expected !== order.slots.length) return "gap";
  if (high.after < 2) return "few";
  return high.same_branch ? "observed" : "cross";
}

// Broken optional evidence must never suppress a verified historical window.
export function boundLinkage(
  item: HistoryItem,
  points: History["points"],
): Linkage | null {
  const r = item.linkage,
    point = points[points.length - 1],
    end = item.days[item.days.length - 1];
  const yesterday = item.days[item.days.length - 2];
  if (
    !r?.point ||
    !point ||
    !end ||
    r.key !== item.key ||
    r.point.snapshot_id !== point.snapshot_id ||
    r.point.available_at !== point.available_at ||
    r.point.date !== point.date ||
    r.point.slot !== point.slot ||
    typeof r.finding !== "string" ||
    !Object.hasOwn(findingLabels, r.finding) ||
    (r.tracks !== undefined && !validTracks(r.tracks, item.days)) ||
    (end.partial && r.finding !== "unknown")
  )
    return null;
  const { order, follow, low, risk, support } = r;
  if (order) {
    const { rows, slots, expected } = order;
    if (
      !Array.isArray(slots) ||
      !slots.length ||
      slots.at(-1) !== point.slot ||
      expected !== roleSlots.indexOf(point.slot) + 1 ||
      !slots.every(
        (s, i) =>
          roleSlots.includes(s) &&
          (!i || roleSlots.indexOf(slots[i - 1]) < roleSlots.indexOf(s)),
      ) ||
      !Array.isArray(rows) ||
      rows.length > 3 ||
      new Set(rows.map((s) => s?.instrument_id)).size !== rows.length ||
      !rows.every(
        (s) =>
          stock(s) &&
          s.height >= 3 &&
          s.height === end.highest &&
          slots.includes(s.slot) &&
          end.leaders.some(
            (x) => x.instrument_id === s.instrument_id && x.branch === s.branch,
          ) &&
          [s.before, s.together, s.after, s.same_branch, s.unknown].every(
            count,
          ) &&
          s.same_branch <= s.after &&
          s.before + s.together + s.after + s.unknown ===
            end.sealed - end.top_count &&
          Array.isArray(s.examples) &&
          s.examples.length <= 3 &&
          s.examples.every(
            (x) => stock(x) && x.height < s.height && slots.includes(x.slot),
          ),
      )
    )
      return null;
  }
  if (
    follow &&
    (!yesterday ||
      follow.date !== points[points.length - 2].date ||
      !stock(follow.high) ||
      yesterday.top_count !== 1 ||
      yesterday.leaders[0]?.instrument_id !== follow.high.instrument_id ||
      follow.high.height !== yesterday.highest ||
      follow.high.height < 3 ||
      typeof follow.complete !== "boolean" ||
      !(
        typeof follow.high_advanced === "boolean" ||
        follow.high_advanced === null
      ) ||
      ![
        follow.before,
        follow.after,
        follow.promoted,
        follow.unknown,
        follow.same_branch,
        follow.same_advanced,
      ].every(count) ||
      !follow.after ||
      follow.before + follow.after >= yesterday.sealed ||
      follow.same_branch > follow.after ||
      follow.same_advanced > Math.min(follow.promoted, follow.same_branch) ||
      follow.promoted + follow.unknown > follow.after ||
      !sample(follow.examples, follow.promoted))
  )
    return null;
  if (
    support &&
    (end.highest < 3 ||
      end.sealed < 3 ||
      end.promoted == null ||
      !count(support.total) ||
      support.total >= end.promoted ||
      !count(support.same_branch) ||
      support.same_branch > support.total ||
      !sample(support.examples, support.total) ||
      !support.examples.every((s) => s.height >= 2 && s.height < end.highest))
  )
    return null;
  if (low) {
    const { counts, examples } = low;
    if (
      !yesterday ||
      !low.total ||
      low.total !== yesterday.first ||
      low.promoted !== end.first_promoted ||
      !count(low.missing) ||
      low.missing + low.promoted > low.total ||
      !counts ||
      !Object.keys(lowLabels).every((k) => count(counts[k as LowKind])) ||
      Object.values(counts).reduce((n, v) => n + v, 0) !== low.promoted ||
      !sample(examples, low.promoted) ||
      !examples.every(
        (s) =>
          s.height === 2 &&
          typeof s.kind === "string" &&
          Object.hasOwn(lowLabels, s.kind) &&
          counts[s.kind] > 0 &&
          (s.kind !== "restart" ||
            (points.length >= 4 &&
              points.slice(0, -3).some((p) => p.date === s.prior_date) &&
              count(s.prior_height!) &&
              s.prior_height! > 0)) &&
          (!(s.kind === "lag" || s.kind === "parallel")
            ? s.reference === undefined
            : points.length === 5 &&
              !!s.reference &&
              stock(s.reference) &&
              s.reference.branch === s.branch &&
              s.reference.height >= 3 &&
              Number.isFinite(s.reference_pct) &&
              Number.isFinite(s.change_pct) &&
              s.change_pct! < s.reference_pct! === (s.kind === "lag")),
      )
    )
      return null;
  }
  if (
    risk &&
    (!yesterday ||
      yesterday.partial ||
      !risk.total ||
      risk.total !== yesterday.high ||
      ![risk.negative, risk.unknown].every(count) ||
      risk.negative + risk.unknown > risk.total ||
      !sample(risk.examples, risk.negative) ||
      !risk.examples.every(
        (s) =>
          s.height >= 3 &&
          ((s.state === "limit_down" &&
            (s.change_pct === null || Number.isFinite(s.change_pct))) ||
            (s.state === "normal" &&
              Number.isFinite(s.change_pct) &&
              s.change_pct! <= -5)),
      ))
  )
    return null;
  // A correct snapshot identifier alone cannot prove a claim about leadership.
  if (r.finding !== "unknown") {
    const expected = findingFor(end, order);
    if (
      expected !== r.finding &&
      !(expected === "observed" && r.finding === "repeated")
    )
      return null;
  }
  if (
    r.finding === "repeated" &&
    (point.slot !== "close" ||
      !follow?.complete ||
      follow.before ||
      follow.after < 2 ||
      !follow.high_advanced ||
      !follow.same_advanced ||
      follow.unknown ||
      !risk ||
      risk.unknown ||
      risk.negative ||
      !order ||
      order.expected !== order.slots.length ||
      order.rows[0]?.instrument_id !== follow.high.instrument_id)
  )
    return null;
  return r;
}

function pendingHigh(day: HistoryDay, data: Linkage) {
  return data.point.slot === "close" && day.status === "前高晋级待核";
}

export function findingLabel(item: HistoryItem, data: Linkage) {
  const day = item.days.at(-1);
  if (data.finding === "early") {
    if (!day?.sealed) return "本档未见封板";
    if (pendingHigh(day, data)) return day.status;
  }
  return findingLabels[data.finding];
}

/** Compare the two endpoints, preserving ties and incomplete attribution. */
export function heightChange(item: HistoryItem, data: Linkage) {
  const prev = item.days.at(-2),
    now = item.days.at(-1);
  if (
    !prev ||
    !now ||
    now.promoted == null ||
    prev.partial ||
    now.partial ||
    data.finding === "unknown" ||
    Math.max(now.highest, prev.highest) < 3
  )
    return null;
  const old = prev.top_count === 1 ? prev.leaders[0] : undefined;
  const high = now.top_count === 1 ? now.leaders[0] : undefined;
  const wasHigh = prev.highest >= 3;
  const stayed =
    high &&
    prev.leaders.some(
      (s) =>
        s.instrument_id === high.instrument_id &&
        s.branch === high.branch &&
        s.height + 1 === high.height,
    );
  const replaced =
    wasHigh &&
    now.highest >= 3 &&
    old &&
    high &&
    old.instrument_id !== high.instrument_id;
  let title = "最高板变化";
  if (pendingHigh(now, data)) title = now.status;
  else if (now.highest < 3) title = "三板及以上断档";
  else if (now.top_count > 1) title = "最高板并列";
  else if (replaced) title = "最高板换人";
  else if (!wasHigh) title = "进入三板及以上";
  else if (stayed) title = "原高标晋级";
  const breadth =
    now.sealed > prev.sealed
      ? "封板增加"
      : now.sealed < prev.sealed
        ? "封板减少"
        : "封板持平";
  return { title, breadth, old, high, prev, now };
}

export function nextCheck(data: Linkage) {
  const { finding, order, low, follow } = data;
  const top = order?.rows[0];
  if (finding === "unknown") return null;
  if (finding === "tied") return "分别看并列高标能否守住，哪一支还有低板跟进。";
  if (finding === "cross" && top)
    return "核对" + top.branch + "是否出现新的低板封板，其他分支的响应分开看。";
  if (finding === "behind")
    return "先看更早入档的低板股能否延续，别把它们计作高标带出的跟涨。";
  if (finding === "narrow") return "先看封板能否扩到三只，再核对同支跟进。";
  if (low?.counts.lag)
    return "核对补涨线索能否继续封板，同一分支是否还有新增首板。";
  if (finding === "observed" || finding === "repeated")
    return data.point.slot === "close"
      ? "核对今天的高标和较晚出现的同支股能否一起晋级。"
      : "核对高标及较晚出现的同支股能否保持封板。";
  if (finding === "gap" || finding === "unseen")
    return "当前先后证据不全，单独核对高位和低板的封板变化。";
  if (follow && !follow.unknown && !follow.promoted)
    return "昨天晚出现的封板股尚无晋级，核对新梯队能否接上。";
  return null;
}
