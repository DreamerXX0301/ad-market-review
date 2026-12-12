/** Endpoint-only views. The history service verifies the original calendar and membership
 * chain. Never stitch two separately requested histories into a new observation. */
import {
  adjacentMarketDate,
  isCalendarDate,
  retainedMarketDates,
} from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { slotPattern } from "../market/reviewNavigation";
import type { ThemeData } from "../market/ReviewThemes";
import type {
  History,
  HistoryDay,
  HistoryItem,
} from "../market/themeHistoryData";
import { boundPayoff, flags, type Payoff } from "../market/themePayoffData";
import {
  boundRenewal,
  ladder,
  survivors,
  type Batch,
  type Step,
} from "../market/themeRenewalData";
import {
  boundDrawdown,
  qualified,
  type Divergence,
  type Drawdown,
} from "../market/themeTransitionData";
import type { WindowEntry } from "./DeskArchive";
import type { Point } from "./DeskHistoryStock";

export type DayPanel = "payoff" | "renewal" | "transition";
type FrozenClose = Point & {
  key: string;
  roster: Pick<
    HistoryDay,
    "sealed" | "highest" | "top_count" | "first" | "partial"
  >;
};
export type InspectWindow = {
  point: WindowEntry;
  key?: string;
  panel?: DayPanel;
  batch?: string;
  prior?: FrozenClose;
};
/** When a date alone is known, resolve its close from that day's menu on demand. */
export type DayRequest =
  | InspectWindow
  | {
      date: string;
      key: string;
      panel: "payoff" | "renewal";
      batch?: string;
      prior?: FrozenClose;
      expected?: Point;
    };

export function verifiedPoint(p?: Point | null): p is Point {
  return (
    !!p &&
    typeof p.date === "string" &&
    isCalendarDate(p.date) &&
    typeof p.slot === "string" &&
    slotPattern.test(p.slot) &&
    typeof p.snapshot_id === "string" &&
    !!p.snapshot_id.trim() &&
    p.snapshot_id.length <= 128 &&
    typeof p.available_at === "string" &&
    p.available_at.startsWith(p.date + "T") &&
    Number.isFinite(Date.parse(p.available_at))
  );
}

export function samePoint(p: Point | undefined, q: Point) {
  return (
    verifiedPoint(p) &&
    p.date === q.date &&
    p.slot === q.slot &&
    p.snapshot_id === q.snapshot_id &&
    p.available_at === q.available_at
  );
}

/** Only the keys of the current, validated frame may be sent to theme-history. */
export function identifiedThemes(
  data: ThemeData | null | undefined,
): data is ThemeData {
  if (!data || !verifiedPoint(data.point) || !Array.isArray(data.items))
    return false;
  const keys = data.items.map((t) => t?.key);
  return (
    keys.every(
      (key) => typeof key === "string" && !!key.trim() && key.length <= 128,
    ) && new Set(keys).size === keys.length
  );
}

export function frameFor(record: Row | null, point: WindowEntry) {
  if (
    !record ||
    !samePoint(record.point, point) ||
    record.date !== point.date ||
    (record.slot != null && record.slot !== point.slot) ||
    (record.requested_slot != null && record.requested_slot !== point.slot) ||
    (record.requested_snapshot_id != null &&
      record.requested_snapshot_id !== point.snapshot_id) ||
    (record.snapshot_id != null && record.snapshot_id !== point.snapshot_id)
  )
    return null;
  const close = point.slot === "close";
  if (
    close
      ? record.version !== "mainline-review-v1" ||
        record.slot !== "close" ||
        record.snapshot_id !== point.snapshot_id
      : record.version !== "intraday-mainline-v2"
  )
    return null;
  return record;
}

export function matchingClose(
  entries: WindowEntry[],
  r: Extract<DayRequest, { date: string }>,
): InspectWindow | null {
  const matches = entries.filter(
    (p) => p.date === r.date && p.slot === "close" && verifiedPoint(p),
  );
  if (
    matches.length !== 1 ||
    (r.expected && !samePoint(matches[0], r.expected))
  )
    return null;
  return {
    point: matches[0],
    key: r.key,
    panel: r.panel,
    batch: r.batch,
    prior: r.prior,
  };
}

export function verifiedSequence(
  points: History["points"],
  published: string[],
) {
  if (
    !points.length ||
    points.length > 5 ||
    new Set(points.map((p) => p?.snapshot_id)).size !== points.length
  )
    return false;
  return points.every(
    (p, i) =>
      verifiedPoint(p) &&
      (!i ||
        (points[i - 1].slot === "close" &&
          points[i - 1].date < p.date &&
          Date.parse(points[i - 1].available_at!) <
            Date.parse(p.available_at!) &&
          !published.some((d) => d > points[i - 1].date && d < p.date))),
  );
}

/** A later date with a surviving archive is not necessarily the next trading date. */
export function closeChoices(
  point: Point,
  batch: string,
  points: History["points"],
  published: string[],
  archiveDays: string[],
) {
  // A day present in only one directory must not be skipped to expose a later close.
  const dates = retainedMarketDates([...published, ...archiveDays]);
  const next =
    point.slot === "close" && published.includes(point.date)
      ? adjacentMarketDate(dates, point.date, 1)
      : null;
  const available = new Set(archiveDays);
  const closed = new Set([
    ...published,
    ...points.filter((p) => p.slot === "close").map((p) => p.date),
  ]);
  const start = dates.indexOf(batch);
  const days = start >= 0 ? dates.slice(start, start + 3) : [];
  return {
    days: days.filter((d) => available.has(d) && closed.has(d)),
    next: next && available.has(next) && closed.has(next) ? next : null,
  };
}

export function originalClose(
  p: Payoff | null,
  points: History["points"],
  prior: FrozenClose,
) {
  const { roster } = prior;
  return (
    !!p?.current &&
    prior.slot === "close" &&
    p.point.slot === "close" &&
    p.key === prior.key &&
    !roster.partial &&
    p.current.all.total === roster.sealed &&
    (p.current.high?.total ?? 0) ===
      (roster.highest >= 2 ? roster.top_count : 0) &&
    (p.current.first?.total ?? 0) === roster.first &&
    p.prior_date === prior.date &&
    samePoint(points.at(-2), prior) &&
    samePoint(points.at(-1), p.point)
  );
}

/** Optional server extensions are independently bound. A malformed sample must not
 * prevent reading the verified five-day graph or one of the other extensions. */
export function dayPayoff(item: HistoryItem, points: History["points"]) {
  try {
    const p = boundPayoff(item, points);
    if (!p) return null;
    const sources = [
      p.carry?.source,
      p.lag?.first?.source,
      p.lag?.later?.source,
    ];
    if (sources.some((s) => s && typeof s.branch !== "string")) return null;
    return p;
  } catch {
    return null;
  }
}
export function dayRenewal(item: HistoryItem, points: History["points"]) {
  try {
    const r = boundRenewal(item, points);
    if (!r) return null;
    for (const batch of r.events) {
      for (const s of [
        ...(batch.restarts ?? []),
        ...(batch.unresolved ?? []),
      ]) {
        if ("branch" in s && typeof s.branch !== "string") return null;
      }
    }
    return r;
  } catch {
    return null;
  }
}

export function payoffSummary(p: Payoff) {
  const c = p.current,
    live = p.point.slot !== "close";
  const delayed = [p.lag?.later, p.lag?.first].find(
    (r) =>
      r &&
      r.weak > 0 &&
      r.deep > 0 &&
      r.valid === r.total &&
      r.leader_valid === r.leaders,
  );
  const lag = delayed
    ? (delayed === p.lag?.later ? "后见股" : "前日首板") + "有滞后大跌"
    : "";
  if (!c) return lag || "原名单追踪";
  const f = flags(c);
  const advanced = f.advanced
    ? "高标" +
      (c.high!.total > 1 ? " " + c.advanced + "/" + c.high!.total + " " : "") +
      (live ? "暂封" : "晋级")
    : "";
  const risk = c.high?.limit_down
    ? "最高层 " + c.high.limit_down + " 只跌停"
    : c.high?.deep
      ? "最高层 " + c.high.deep + " 只大跌"
      : "";
  const trend = f.dropped
    ? "中位集中掉队"
    : lag ||
      (f.firstDown
        ? "首板多数下跌"
        : f.rising
          ? "多数上涨"
          : f.falling
            ? "多数下跌"
            : c.all.valid < c.all.total
              ? "报价待核"
              : "");
  return [advanced, risk, trend].filter(Boolean).join(" · ");
}

export const isStep = (s: Batch["steps"][number]): s is Step =>
  !("reason" in s);
export const batchStatus = (e: Batch) =>
  isStep(e.steps.at(-1)!)
    ? ["留档", "二板复核", "三板复核"][e.steps.length - 1]
    : e.stock_only
      ? "仅核原股"
      : "待核";
export function selectedBatch(events: Batch[], requested?: string) {
  // Never replace a missing explicit batch with a better looking one.
  if (requested !== undefined) return events.find((e) => e.date === requested);
  return (
    events.filter((e) => e.steps.length > 1 && e.steps.every(isStep)).at(-1) ??
    events.find((e) => e.stock_only) ??
    events.find((e) => isStep(e.steps[0])) ??
    events.at(-1)
  );
}
export function renewalSummary(e: Batch, live: boolean) {
  const last = e.steps.at(-1)!,
    first = e.steps[0];
  if (!isStep(last))
    return (
      (e.stock_only ? "仅核原股 · " : "") +
      last.date.slice(5) +
      " " +
      last.reason
    );
  if (isStep(first) && !survivors(first))
    return live ? "本档暂未见首板" : "本批无首板";
  if (e.steps.length === 1)
    return live ? "暂见首板，等收盘核对" : "首板留档，待下一交易日复核";
  if (!survivors(last))
    return last.original
      ? live
        ? "本批暂未接上 · 原梯队仍有暂封"
        : "本批未接上 · 原梯队仍有晋级"
      : live
        ? "暂未见连续晋级"
        : "本批未见连续晋级";
  if (!last.fresh) return last.pending ? "晋级股前史待核" : "仅隔日重启股晋级";
  const lane = e.lanes?.find(ladder);
  if (lane) return lane.branch + (live ? " · 暂见同支三层" : " · 同支三层齐全");
  if (e.steps.length === 2)
    return e.lanes?.some((x) => x.promoted && x.first)
      ? "二板同支有新首板"
      : last.uncertain || last.pending
        ? "同支首板待核"
        : "二板同支未见新首板";
  if (last.uncertain || last.pending) return "已见三板，同支梯队待核";
  if (!last.second) return "已见三板，缺新二板";
  if (!last.first) return "已见三板，缺新首板";
  return (e.branches ?? 0) > (e.lanes?.length ?? 0)
    ? "所列分支未见完整三层"
    : "三层分属不同分支";
}

export type PriceMember = NonNullable<Drawdown["members"]>[number];
export function priceGroup(
  e: Divergence,
  item: HistoryItem,
  points: History["points"],
) {
  const d = boundDrawdown(e, item, points);
  if (!d) return null;
  // The fixed example is chosen at the divergence, before any subsequent repair.
  if (
    d.members?.some((m, i, rows) => {
      const prev = rows[i - 1];
      if (!prev || prev.height !== m.height) return false;
      const a = prev.price / prev.base_price,
        b = m.price / m.base_price;
      return a > b || (a === b && prev.instrument_id > m.instrument_id);
    })
  )
    return null;
  return d;
}
export function priceState(m: PriceMember, e: Divergence, j: number) {
  const c = e.checks[j],
    price = c.repair?.prices?.[m.instrument_id];
  const prev = j ? e.checks[j - 1].repair?.prices?.[m.instrument_id] : m.price;
  if (price == null || prev == null)
    return { price: null, label: "价格待核", tone: "amber" };
  const hit = price >= m.base_price,
    prior = prev >= m.base_price;
  const note = hit
    ? prior
      ? "守住"
      : "收复"
    : prior
      ? "再失"
      : price > prev
        ? "上涨未收复"
        : "未收复";
  return {
    price,
    label: (c.state === "pending" ? "暂时" : "") + note,
    tone: hit ? "ec-up" : price > prev ? "amber" : "ec-down",
  };
}
export function boardVerdict(
  e: Divergence,
  j: number,
  prev: HistoryItem["days"][number],
  now: HistoryItem["days"][number],
) {
  const c = e.checks[j];
  if (c.repair?.other == null) return "封板面待核";
  if (c.state === "pending") return "盘中暂看";
  if (!j || e.checks[j - 1].repair?.other == null)
    return qualified(now) ? "封板面达标" : "封板面未达标";
  if (qualified(prev)) return qualified(now) ? "两次均达标" : "达标后回落";
  return qualified(now) ? "本次才达标" : "两次均未达标";
}
