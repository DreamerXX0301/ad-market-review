import { useApi } from "../../lib/api";
import type { CloseStocks } from "./ReviewStock";
import type { ThemeData } from "./ReviewThemes";
import type { Linkage } from "./themeRoleData";
import type { Payoff } from "./themePayoffData";
import type { Renewal } from "./themeRenewalData";
import {
  boundTransition,
  type Comparison,
  type Transition,
} from "./themeTransitionData";

type Point = ThemeData["point"];
export type Member = {
  name: string;
  instrument_id: string;
  height: number;
  branch: string;
};
type Branch = {
  name: string;
  sealed: number;
  prior: number | null;
  promoted: number | null;
  prior_pct?: number;
  pct?: number;
};
export type HistoryDay = {
  sealed: number;
  highest: number;
  first: number;
  second: number;
  high: number;
  partial: boolean;
  status: string;
  detail: string;
  tone: "up" | "down" | "watch" | "mixed";
  sensitivity: string | null;
  promoted: number | null;
  first_promoted: number | null;
  promotion_min?: number | null;
  recheck?: {
    date: string;
    branch: string;
    state: "held" | "no_promotion" | "lost" | "pending" | "unknown";
    promoted: number | null;
  } | null;
  promotions: Member[];
  leaders: Member[];
  top_count: number;
  without_high?: {
    excluded: number;
    sealed: number;
    promoted: number;
    highest: number;
  } | null;
  branches: Branch[];
  sample: { basis: string; members: number } | null;
  example: (Member & { reason: string }) | null;
};
export type HistoryItem = {
  key: string;
  name: string;
  yesterday: boolean;
  days: HistoryDay[];
  anchors: (Member & { note: string; quote: CloseStocks[string] })[];
  anchor_count: number;
  linkage?: Linkage;
  payoff?: Payoff;
  renewal?: Renewal;
  transition?: Transition;
};
export type History = {
  version: string;
  date: string;
  slot: string;
  snapshot_id: string;
  state: "available" | "partial" | "unknown" | "empty";
  reason: string | null;
  points: Point[];
  items: HistoryItem[];
  comparison?: Comparison;
  followups?: HistoryItem[];
};

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const member = (s: Member) =>
  typeof s?.instrument_id === "string" &&
  typeof s.name === "string" &&
  typeof s.branch === "string" &&
  count(s.height) &&
  s.height > 0;
const members = (a: Member[]) =>
  Array.isArray(a) && a.length <= 3 && a.every(member);
const label = (value: unknown) => typeof value === "string";

function validDay(d: HistoryDay) {
  return (
    d &&
    [d.first, d.second, d.high, d.sealed, d.highest, d.top_count].every(
      count,
    ) &&
    d.first + d.second + d.high === d.sealed &&
    typeof d.partial === "boolean" &&
    label(d.status) &&
    label(d.detail) &&
    (d.sensitivity == null || label(d.sensitivity)) &&
    (d.promoted == null || count(d.promoted)) &&
    (d.first_promoted == null || count(d.first_promoted)) &&
    (d.promotion_min == null ||
      (d.promoted == null &&
        count(d.promotion_min) &&
        d.promotion_min > 0 &&
        d.promotion_min <= d.sealed)) &&
    (!d.recheck ||
      (label(d.recheck.branch) &&
        label(d.recheck.date) &&
        ["held", "no_promotion", "lost", "pending", "unknown"].includes(
          d.recheck.state,
        ))) &&
    (d.without_high == null ||
      (!d.partial &&
        d.promoted != null &&
        [
          d.without_high.excluded,
          d.without_high.sealed,
          d.without_high.promoted,
          d.without_high.highest,
        ].every(count) &&
        d.without_high.excluded > 0 &&
        d.without_high.sealed <= d.sealed &&
        d.without_high.promoted <= d.promoted &&
        d.without_high.promoted <= d.without_high.sealed &&
        d.without_high.highest <= d.highest)) &&
    members(d.leaders) &&
    members(d.promotions) &&
    (!d.example || (member(d.example) && label(d.example.reason))) &&
    (!d.sample || (label(d.sample.basis) && count(d.sample.members))) &&
    Array.isArray(d.branches) &&
    d.branches.length <= 5 &&
    d.branches.every(
      (b) =>
        label(b?.name) &&
        count(b.sealed) &&
        (b.prior == null || count(b.prior)) &&
        (b.promoted == null || count(b.promoted)) &&
        ((b.pct == null && b.prior_pct == null) ||
          (Number.isFinite(b.pct) && Number.isFinite(b.prior_pct))),
    ) &&
    d.branches.reduce((n, b) => n + b.sealed, 0) === d.sealed
  );
}

function validItem(t: HistoryItem, points: Point[]) {
  if (
    !t ||
    !label(t.key) ||
    !label(t.name) ||
    typeof t.yesterday !== "boolean" ||
    !count(t.anchor_count) ||
    !members(t.anchors) ||
    !t.anchors.every(
      (s) =>
        label(s.note) &&
        !!s.quote &&
        ["normal", "limit_up", "limit_down", "unknown"].includes(
          s.quote.state,
        ) &&
        (s.quote.board_count == null || count(s.quote.board_count)) &&
        (s.quote.change_pct == null || Number.isFinite(s.quote.change_pct)) &&
        (s.quote.reason == null || label(s.quote.reason)),
    ) ||
    !Array.isArray(t.days) ||
    t.days.length !== points.length ||
    !t.days.every(
      (day, i) =>
        validDay(day) &&
        (!day.recheck ||
          (i >= 2 &&
            points[i - 1].date === day.recheck.date &&
            (points[i].slot === "close"
              ? day.recheck.state !== "pending"
              : day.recheck.state === "pending"))),
    )
  )
    return false;
  return true;
}

function boundFollowups(h: History, data: ThemeData) {
  const rows = h.followups;
  if (!Array.isArray(rows) || rows.length > 18) return [];
  const seen = new Set([...h.items, ...data.items].map((x) => x.key));
  return rows.filter((t) => {
    if (!validItem(t, h.points) || seen.has(t.key) || t.yesterday) return false;
    const transition = boundTransition(t, h.points);
    if (
      !transition ||
      transition.events.some((e) => e.kind === "unknown" || e.date >= h.date)
    )
      return false;
    seen.add(t.key);
    return true;
  });
}

function boundHistory(h: History, data: ThemeData) {
  const { point } = data;
  const points = h.points;
  const last = Array.isArray(points) && points[points.length - 1];
  if (
    !last ||
    points.length > 5 ||
    last.date !== point.date ||
    last.slot !== point.slot ||
    last.snapshot_id !== point.snapshot_id ||
    last.available_at !== point.available_at ||
    (data.previous?.slot === "close" &&
      points.length > 1 &&
      (points[points.length - 2]?.date !== data.previous.date ||
        points[points.length - 2]?.snapshot_id !== data.previous.snapshot_id ||
        points[points.length - 2]?.available_at !==
          data.previous.available_at)) ||
    !points.every(
      (p, i) =>
        p &&
        label(p.date) &&
        /^\d{4}-\d{2}-\d{2}$/.test(p.date) &&
        !!p.snapshot_id &&
        label(p.snapshot_id) &&
        !!p.available_at &&
        label(p.available_at) &&
        Number.isFinite(Date.parse(p.available_at)) &&
        (i === points.length - 1 ||
          (p.slot === "close" &&
            !!points[i + 1] &&
            p.date < points[i + 1].date &&
            Date.parse(p.available_at) <
              Date.parse(points[i + 1]?.available_at ?? ""))),
    )
  )
    return false;
  return (
    ["available", "partial", "empty"].includes(h.state) &&
    Array.isArray(h.items) &&
    h.items.length <= 12 &&
    new Set(h.items.map((t) => t?.key)).size === h.items.length &&
    h.items.every((t) => {
      if (!validItem(t, points)) return false;
      const item = data.items.find((x) => x.key === t.key);
      const end = t.days[t.days.length - 1];
      return item
        ? item.sealed === end.sealed &&
            item.highest === end.highest &&
            item.name === t.name
        : t.yesterday &&
            t.days.length >= 2 &&
            t.days[t.days.length - 2].sealed > 0;
    })
  );
}

export function useThemeHistory(data: ThemeData) {
  const { date, slot, snapshot_id } = data.point;
  const params = new URLSearchParams({ date, slot, snapshot_id });
  data.items.forEach((item) => params.append("key", item.key));
  const {
    data: response,
    loading,
    error,
    reload,
  } = useApi<History>("/market/intraday/mainline/theme-history?" + params);
  const matched =
    response?.version === "theme-history-v1" &&
    response.date === date &&
    response.slot === slot &&
    response.snapshot_id === snapshot_id;
  const history =
    matched && boundHistory(response, data)
      ? { ...response, followups: boundFollowups(response, data) }
      : null;
  const reason =
    matched &&
    label(response.reason) &&
    (history || response.state === "unknown")
      ? response.reason
      : null;
  const unavailable = error || (!loading && !history && !reason);
  return {
    history,
    loading,
    reload,
    reason: unavailable ? "跨日记录未通过核对，可重新读取。" : reason,
  };
}
