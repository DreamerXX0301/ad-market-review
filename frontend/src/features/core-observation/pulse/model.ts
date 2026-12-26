import { useApi } from "../../../lib/api";

export type Panel = "hand" | "main" | "rotation" | "replay" | "cases" | "crowd";
export type Page = Panel | "manual";
export type Num = number | null;
export type Clock = {
  date: string;
  today: string;
  dates: string[];
  revision: string;
  latest: string | null;
  slots: { slot: string; label: string; received: boolean }[];
};
export type Index = { code: string; name: string; close: Num; p: Num };
export type Market = {
  label: string;
  soft: boolean | null;
  up: number;
  down: number;
  flat: number;
  n: number;
  breadth: Num;
  before: Num;
  limits: Num;
  falls: Num;
  seenUp: number;
  seenDown: number;
  median: Num;
  amount: Num;
  shsz: Num;
  relay: Num;
  height: Num;
  indices: Index[];
  bins: number[];
  coverage: boolean;
};
export type Phase = "观察" | "核心" | "分歧" | "退潮" | "退出";
export type Summary = {
  phase: Phase | "";
  priorPhase?: Phase | null;
  team: boolean;
  directN: Num;
  reasonN: Num;
  basis: string;
  judgment: string;
  age: Num;
  strongDays: Num;
  priority: Num;
  checked: Num;
  fallen: Num;
  anchors: Num;
  anchorDate: string | null;
  code: string;
  name: string;
  scope: string;
  p: Num;
  rank: Num;
  u: Num;
  n: Num;
  total: Num;
  h: Num;
  relay: Num;
  fresh: Num;
  breadth: Num;
  stage: string;
  event: string;
  seat: string;
  full: boolean;
  qualified: boolean;
  respond: boolean;
  warning: boolean;
  filter: string;
  score: Num;
  share: Num;
  since: string | null;
};
export type Signal = Summary & {
  group: string;
  amountN: Num;
  cnt: number;
  live: number;
  high: boolean;
  wide: boolean;
  reach: boolean;
  comparableLimits: number;
  parts: number[];
  eligible: boolean;
  lead: boolean;
  overlap: string[];
};
export type Entry = {
  id: string;
  name: string;
  key: string;
  also: string[];
  role: string;
  origin: string;
  p: Num;
  change: string;
  before?: string;
  since: string;
  age: number;
  entryLow: Num;
  entryHigh: Num;
};
export type Stamp = {
  date: string;
  slot: string;
  issue: string;
  known: boolean;
  available: string | null;
  observed: string | null;
  source: string | null;
  gaps: Record<string, string>;
  market: Market | null;
};
export type Overview = Stamp & {
  initial_topic?: Topic;
  initial_rotation?: Rotation;
  initial_replay?: Replay;
  signals: Summary[];
  active: Summary[];
  watch: Summary[];
  added: Summary[];
  removed: Summary[];
  stocks: Entry[];
  held: Entry[];
  out: Entry[];
  totals: Record<string, number>;
  history: {
    date: string;
    active: string[];
    label: string;
    sh: Num;
    breadth: Num;
    limits: Num;
    falls: Num;
    sample: Record<string, Num>;
  }[];
};
export type Point = Summary & {
  bar: { open: Num; low: Num; high: Num; close: Num; previous_close: Num };
};
export type Proof = {
  n: string;
  date: string;
  h: Num;
  why: string;
  tm: string | null;
  breaks: Num;
};
export type Stock = {
  id: string;
  name: string;
  venue: string;
  p: Num;
  close: Num;
  amount: Num;
  height: Num;
  time: string | null;
  reason: string;
  hit: boolean | null;
  check: string;
  tags: string[];
  role: string;
  focus: boolean;
  change: string;
  volume: Num;
  multiple: Num;
  position: Num;
  high: Num;
  low: Num;
  ma: Num;
  lag: Num;
  avg: Num;
  lowVolume: boolean;
  double: boolean;
  heavy: boolean;
  relay: boolean;
};
export type Member = Stock & {
  also?: string[];
  outside: boolean;
  inLimitCount: boolean | null;
  hitDays: number;
  direct: Proof[];
  trend: boolean;
  ret20: Num;
  days: Num[];
};
export type Anchor = {
  id: string;
  name: string;
  peak: Num;
  draw: Num;
  threshold: number;
  fallen: boolean | null;
};
export type Topic = Stamp & {
  anchors: Anchor[];
  decision: [string, string] | null;
  code: string;
  signal: Signal | null;
  history: {
    day: string;
    point: Point | null;
    market: Num;
    index: Index;
    warning: string;
  }[];
  rows: Member[];
  leaders: {
    label: string;
    item: {
      id: string;
      name: string;
      venue: string;
      p: Num;
      ret20: Num;
      outside: boolean;
      check: string;
      count: number;
      second: string | null;
    } | null;
  }[];
  memberDate: string | null;
  historical: boolean;
  projected: boolean;
  complete: boolean;
  outsideListings: number;
  verified: number;
  reasonStart: string | null;
  family: string | null;
};
export type ChainRow = Pick<
  Stock,
  | "id"
  | "name"
  | "venue"
  | "p"
  | "close"
  | "height"
  | "hit"
  | "amount"
  | "time"
  | "check"
  | "ma"
> & {
  draw: Num;
  themes: string[];
  reasons: Proof[];
  hitDays: number;
  trend: boolean;
  outside: boolean;
  mentions: number;
  ret5: Num;
  ret10: Num;
  ret20: Num;
};
export type Chain = {
  name: string;
  code: string;
  topics: Record<string, string>;
  rows: ChainRow[];
  verified: number;
};
export type Profile = Stamp & {
  id: string;
  row: Stock | null;
  positions: (Entry & { day: string; topic: string })[];
  trace: { day: string; close: Num; gap: boolean }[];
  minute: {
    step: 1 | 5;
    continuous: boolean;
    totalVolume: Num;
    totalAmount: Num;
    slot: string;
    price: number;
    p: number;
    quote: string | null;
    received: string;
    source: string | null;
  }[];
  sealed: (Proof & { day: string })[];
};
export type Rotation = {
  date: string;
  slot: string;
  scope: string;
  metric: string;
  span: number;
  days: {
    date: string;
    slot: string;
    known: number;
    total: number;
    rows: {
      name: string;
      code: string;
      stage: string;
      value: number;
      p: Num;
      u: Num;
      n: Num;
      h: Num;
      share: Num;
      base: Num;
      prior: Num;
      phase: Phase | "";
      team: boolean;
      judgment: string;
      full: boolean;
      wide: boolean;
    }[];
  }[];
};
export type ReplayStock = Pick<
  Stock,
  "name" | "id" | "height" | "time" | "p"
> & {
  first: string | null;
  reason: string;
};
export type ReplayTheme = Pick<
  Summary,
  "code" | "name" | "p" | "u" | "n" | "h"
> & {
  seen: Num;
  memberDate: string | null;
  historical: boolean;
  delta: Num;
  fromSlot: string | null;
  change?: { retained: string[]; added: string[]; removed: string[] };
  stocks: (ReplayStock & { direct: boolean })[];
};
export type Tick = {
  slot: string;
  label: string;
  missing: boolean;
  issue: string;
  available?: string;
  source?: string;
  market?: Market;
  poolIssues?: Partial<Record<"limits" | "falls" | "context", string>>;
  topic?: Point | null;
  active?: Summary[];
  observed?: string;
  themes?: ReplayTheme[];
  events?: ReplayStock[];
  eventsComplete?: boolean;
};
export type Replay = {
  date: string;
  slot: string;
  code: string | null;
  ticks: Tick[];
};
export type Cases = {
  code: string;
  days: {
    date: string;
    slot: string;
    topic: Point | null;
    market: string;
    breadth: Num;
    available: string;
    issue: string;
    active: boolean;
    cnt: Num;
    live: Num;
    names: Entry[];
  }[];
};
export type Place = { date: string; slot: string; revision: string };
export const defaultDisplay = {
  scope: "concept",
  metric: "gain",
  period: "1",
  benchmark: "0",
  contrast: true,
  window: "1",
  order: "all",
  study: "intraday",
  archive: "",
  caseMode: "until",
  crowd: "solo" as "solo" | "theme" | "core" | "new" | "review" | "verify",
  breakouts: "break",
  seated: "active" as "active" | "added" | Phase,
};
type Display = typeof defaultDisplay;
export type Desk = Place & {
  display: Display;
  changeDisplay: <K extends keyof Display>(key: K, value: Display[K]) => void;
  overview: Overview;
  clock: Clock;
  pinned: boolean;
  topic: Summary | null;
  name: (code: string) => string;
  following: boolean;
  openStock: (x: string, compare?: string, intraday?: boolean) => void;
  setTopic: (code: string) => void;
  jump: (tab: Panel, code?: string, date?: string, slot?: string) => void;
  inspect: (code: string, tab?: "all" | "limits" | "trend") => void;
};
export type Segment<T extends string = string> = readonly [T, string, number?];
export const labels: Record<string, string> = {
  industry: "行业",
  concept: "概念",
  branch: "细分行业",
  parent: "上位主题",
  attribute: "属性",
  residual: "综合",
};
export const research = import.meta.env.VITE_CORE_RESEARCH_REFERENCE === "1";
export function pulsePath(
  action: string,
  params: Record<string, string | number | boolean | undefined> = {},
) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== "") q.set(k, String(v));
  });
  return "/core-observation/pulse/" + action + (q.size ? "?" + q : "");
}
export function initialReplay(overview: Overview, code?: string) {
  const tape = overview.initial_replay;
  if (!tape || !Array.isArray(tape.ticks)) return null;
  const end = tape.ticks.at(-1);
  return tape.date === overview.date &&
    tape.slot === overview.slot &&
    tape.code === (code ?? null) &&
    end?.slot === overview.slot &&
    (end.missing
      ? !overview.known && overview.source == null
      : overview.known && !!end.source && end.source === overview.source)
    ? tape
    : null;
}
export function initialRotation(
  overview: Overview,
  scope: string,
  metric: string,
  span: number,
) {
  const item = overview.initial_rotation;
  return overview.known &&
    item?.date === overview.date &&
    item.slot === overview.slot &&
    item.scope === scope &&
    item.metric === metric &&
    item.span === span
    ? item
    : null;
}
export function initialTopic(overview: Overview, code: string | undefined) {
  const item = overview.initial_topic;
  return code &&
    overview.known &&
    item?.known &&
    item.date === overview.date &&
    item.slot === overview.slot &&
    item.code === code &&
    item.signal?.code === code
    ? item
    : null;
}
export function usePulse<T>(
  action: string,
  ctx: Place,
  params: Record<string, string | number | boolean | undefined> = {},
  enabled = true,
) {
  return useApi<T>(
    enabled
      ? pulsePath(action, { date: ctx.date, slot: ctx.slot, ...params })
      : null,
    [ctx.revision],
  );
}
export function fmt(v: Num | undefined, d = 2) {
  return v == null || !Number.isFinite(v) ? "—" : v.toFixed(d);
}
export function pct(v: Num | undefined, d = 2) {
  return v == null || !Number.isFinite(v)
    ? "—"
    : (v > 0 ? "+" : "") + fmt(v, d) + "%";
}
export function tint(v: Num | undefined, zero = 0) {
  return v == null ? "" : v > zero ? "cp-up" : v < zero ? "cp-down" : "";
}
export const md = (d?: string | null) =>
  d?.slice(5, 10).replace("-", "/") || "—";
export const time = (d?: string | null) => d?.slice(11, 19) || "—";
export const count = (v?: Num) => (v == null ? "—" : v.toLocaleString("zh-CN"));
export const ratio = (a?: Num, b?: Num) =>
  a == null || b == null ? "—" : a + "/" + b;
export const cash = (v?: Num) =>
  v == null ? "—" : v >= 10000 ? fmt(v / 10000) + " 万亿" : fmt(v, 0) + " 亿";
export const match = (q: string, ...parts: (string | null | undefined)[]) =>
  !q.trim() ||
  parts.some((x) => x?.toLowerCase().includes(q.toLowerCase().trim()));
// 统计和筛选共用一份名单。分歧观察期间仍受跟踪，恢复重点不重复计新增。
export function stockPool(
  day: Pick<Overview, "stocks" | "held" | "out">,
  pool: string,
) {
  if (pool === "added")
    return day.stocks.filter((r) =>
      ["首日", "新增", "回归"].includes(r.change),
    );
  if (pool === "restored")
    return day.stocks.filter((r) => r.change === "恢复重点");
  if (pool === "watch") return day.held;
  if (pool === "out") return day.out;
  return [...day.stocks, ...day.held, ...day.out];
}

export const phases: Phase[] = ["观察", "核心", "分歧", "退潮", "退出"];
export function buckets(
  d: Pick<Overview, "active" | "added" | "watch" | "removed">,
) {
  const current = [...d.active, ...d.watch];
  return {
    active: d.active,
    added: d.added,
    观察: current.filter((s) => s.phase === "观察"),
    核心: current.filter((s) => s.phase === "核心"),
    分歧: current.filter((s) => s.phase === "分歧"),
    退潮: current.filter((s) => s.phase === "退潮"),
    退出: d.removed,
  };
}
// 阶段按收盘推进，精选及新增是查看同一本跟踪记录的两种方式。
export function moveLabel(r: Summary, day: Overview) {
  if (day.slot !== "close") return r.event || r.stage;
  if (r.phase) {
    if (r.event === "待核") return "暂缓判断";
    if (r.event === "修复" || r.event === "晋级") return r.stage;
    if (r.event === "退出") return r.stage;
    if (r.event === "回归") return r.stage === "回流观察" ? r.stage : "回归";
    return r.event || r.stage;
  }
  if (r.event === "移出") return r.stage === "退潮" ? "退潮退出" : "移出";
  if (r.stage === "分歧调整") return r.stage;
  if (r.event === "转观察" || r.event === "观察")
    return r.stage === "资料不足" ? "资料待核" : "继续观察";
  if (r.stage === "回流修复") return r.stage;
  if (r.event === "回归" && !day.added.some((q) => q.code === r.code))
    return "重回首页";
  if (r.event === "延续" && r.warning) return "分歧预警";
  if (r.event === "新增" && day.history.length === 1) return "首日";
  if (r.event === "新增" && r.seat === "主线") return "新进";
  return r.event || r.stage;
}

export function tone(label: string) {
  if (/退潮|退出|移出|移除|转弱|失守|破位|跌停|未续/.test(label)) return "down";
  if (/观察|分歧|预警|调整|待定|补涨|倍量|巨量|初期|试探|波动/.test(label))
    return "gold";
  if (/核心|一致延续|涨停|连板|龙头|爆发|主升|走强|领涨/.test(label))
    return "up";
  if (/回流|回归|修复|中军|弹性|新增|新进|主线|持续|确认|恢复重点/.test(label))
    return "cyan";
  return "neutral";
}
export function describe(s: Summary, last?: Summary | null) {
  if (s.filter) return s.filter;
  if (s.h == null || !s.n || s.p == null)
    return "成员、盘面或涨停名单缺档，保留已核验的数据。";
  const change =
    last?.h != null
      ? `涨停 ${last.h} → ${s.h} 只，${ratio(s.u, s.n)} 上涨${s.relay != null ? "，" + s.relay + " 只接力" : ""}。`
      : `${ratio(s.u, s.n)} 上涨，${s.h} 只封板。`;
  const note =
    s.judgment ||
    (s.full && s.team
      ? "涨幅、上涨面和共同封板达标。"
      : "集体走强条件尚未齐全。");
  return change + note;
}
