/** One read-only projection. The monitor worker remains the sole signal authority. */
export type PressureStage = "near" | "over" | "held" | "extended" | "faded";
export type PressureFilter = "all" | "new" | "near" | "over" | "held" | "risk";
export type PressureBand = "0.5" | "1" | "2" | "3";
export type PressureLevel = {
  identity: string;
  key: string;
  label?: string;
  source_kind: "automatic_zone" | "manual_line";
  upper: number;
  lower: number;
  distance_pct: number;
  confirmation_floor: number;
  stage: PressureStage;
  confirmed: boolean;
  streak: number | null;
  reason: string | null;
};
export type PressureTopic = {
  topic_id: string;
  kind: "industry" | "concept";
  name: string;
  source: string;
  source_observed_date: string;
  median_pct: number | null;
  strength: "strong" | "mixed" | "weak" | "unknown";
  members: number;
  valid: number;
  up: number;
  down: number;
};
export type PressureItem = {
  instrument_id: string;
  code: string;
  name: string;
  origins: string[];
  strategy_count: number | null;
  gainers_rank: number | null;
  gainers_basis_date: string | null;
  gainers_return_pct: number | null;
  previous_limit_reason?: {
    instrument_id: string;
    date: string;
    reason: string;
    board_count: number | null;
    source: "limit_up_pool";
    snapshot_id: string;
  } | null;
  search_pinyin: string;
  search_initials: string;
  group_ids: number[];
  levels: PressureLevel[];
  latest_price: number;
  change_pct: number;
  previous_close: number;
  from_high_pct: number;
  high: number;
  open: number;
  vwap: number | null;
  quality: "batch_time_only" | "quote_time";
  source_time_ms: number;
  received_at_ms: number;
};
type Batch = {
  batch_id: string;
  trade_date: string;
  slot_key: string;
  status: string;
  started_at_ms: number | null;
  completed_at_ms: number | null;
  requested_count: number;
  valid_count: number;
  unknown_count: number;
  event_count: number;
};
export type PressureRead = {
  version: string;
  date: string;
  server_now_ms: number;
  expires_at_ms: number | null;
  mode: string;
  reason: string;
  gap: string | null;
  price_basis: string;
  basis_date: string | null;
  max_near_pct: number;
  extended_pct: number;
  watch_context: string | null;
  sample: Batch | null;
  latest_task: Batch | null;
  coverage: {
    requested: number;
    verified: number;
    comparable: number;
    no_pressure: number;
    outside: number;
    unavailable: number;
    unverified: number;
  } | null;
  items: PressureItem[];
  below: string[];
  topics: {
    groups: PressureTopic[];
    classified: number | null;
    reason: string | null;
  } | null;
};
export type PressureRow = PressureItem & {
  level: PressureLevel;
  groups: PressureTopic[];
};
export const pressureLabels: Record<PressureStage, string> = {
  near: "临近",
  over: "越线待核",
  held: "已确认",
  extended: "偏离较大",
  faded: "回落记录",
};
export const pressureModes: Record<string, string> = {
  current: "当档采样",
  archive: "历史回看",
  preopen: "开盘前",
  break: "午间休市",
  closed: "已收盘",
  collecting: "采集中",
  disabled: "采集已关",
  waiting: "待采样",
  offline: "采集离线",
  expired: "已过期",
  changed: "条件已变",
  unavailable: "暂无有效样本",
};
const isCount = (v: number) => Number.isSafeInteger(v) && v >= 0;
const isHash = (v: unknown) =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const slotStart = (s: Batch) =>
  Date.parse(s.trade_date + "T" + s.slot_key + ":00+08:00");
export function usablePressure(read: PressureRead, day: string) {
  if (
    read.version !== "intraday-pressure-watch-v1" ||
    read.price_basis !== "none" ||
    read.date !== day ||
    !isCount(read.server_now_ms) ||
    !Object.hasOwn(pressureModes, read.mode) ||
    !Array.isArray(read.items) ||
    !Array.isArray(read.below) ||
    !read.below.every(isHash) ||
    !read.items.every(
      (item) =>
        item && Array.isArray(item.origins) && Array.isArray(item.group_ids),
    ) ||
    (read.topics !== null && !Array.isArray(read.topics?.groups))
  )
    return false;
  const { coverage: c, sample: s } = read;
  if (!s)
    return !c && !!read.gap && !read.items.length && read.mode !== "current";
  if (
    !c ||
    !isHash(read.watch_context) ||
    s.trade_date !== day ||
    !read.basis_date ||
    read.basis_date >= day ||
    !["succeeded", "partial"].includes(s.status) ||
    !Number.isFinite(slotStart(s)) ||
    !s.completed_at_ms ||
    s.completed_at_ms < slotStart(s) ||
    s.completed_at_ms > read.server_now_ms ||
    ![
      c.requested,
      c.verified,
      c.unverified,
      c.unavailable,
      c.comparable,
      c.no_pressure,
      c.outside,
    ].every(isCount) ||
    c.requested !== s.requested_count ||
    c.requested !== c.verified + c.unavailable + c.unverified ||
    c.verified !== c.comparable + c.no_pressure ||
    c.comparable !== read.items.length + c.outside
  )
    return false;
  if (
    read.mode === "current" &&
    (read.gap ||
      !c.verified ||
      read.latest_task?.batch_id !== s.batch_id ||
      read.expires_at_ms !== slotStart(s) + 600000 ||
      read.server_now_ms >= read.expires_at_ms)
  )
    return false;
  return (
    new Set(read.items.map((r) => r.instrument_id)).size ===
      read.items.length &&
    read.items.every(
      (r) =>
        /^\d{6}\.(SH|SZ|BJ)$/.test(r.instrument_id) &&
        Array.isArray(r.levels) &&
        r.levels.length > 0 &&
        Number.isFinite(r.latest_price) &&
        r.latest_price > 0 &&
        Number.isFinite(r.from_high_pct) &&
        r.received_at_ms >= slotStart(s) &&
        r.received_at_ms <= s.completed_at_ms! &&
        r.source_time_ms >= slotStart(s) - 120000 &&
        r.source_time_ms <= r.received_at_ms + 5000 &&
        r.levels.every(
          (l) =>
            l &&
            isHash(l.identity) &&
            Object.hasOwn(pressureLabels, l.stage) &&
            Number.isFinite(l.upper) &&
            l.upper > 0 &&
            Number.isFinite(l.distance_pct) &&
            Math.abs((r.latest_price / l.upper - 1) * 100 - l.distance_pct) <
              0.000001,
        ),
    )
  );
}

const bandMatches = (l: PressureLevel, band: PressureBand) =>
  l.stage !== "near" || l.distance_pct >= -Number(band) - 1e-9;
const matches = (
  l: PressureLevel,
  kind: PressureFilter,
  entered: Set<string>,
) =>
  kind === "all" ||
  kind === l.stage ||
  (kind === "held" && l.confirmed) ||
  (kind === "risk" && (l.stage === "extended" || l.stage === "faded")) ||
  (kind === "new" && l.stage === "near" && entered.has(l.identity));
const nearest = (a: PressureLevel, b: PressureLevel) =>
  Math.abs(a.distance_pct) - Math.abs(b.distance_pct) ||
  a.key.localeCompare(b.key);

export function pressureRows(read: PressureRead) {
  const topics = read.topics?.groups ?? [];
  return read.items.map((r) => {
    const groups = r.group_ids
      .map((i) => topics[i])
      .filter(
        (g) =>
          g &&
          g.source_observed_date &&
          read.basis_date &&
          g.source_observed_date <= read.basis_date &&
          g.members >= g.valid,
      )
      .sort(
        (a, b) =>
          Number(b.strength === "strong") - Number(a.strength === "strong") ||
          Number(a.strength === "unknown") - Number(b.strength === "unknown") ||
          (b.median_pct ?? -Infinity) - (a.median_pct ?? -Infinity) ||
          b.up * a.valid - a.up * b.valid ||
          b.valid - a.valid ||
          a.name.localeCompare(b.name, "zh-CN"),
      );
    return { ...r, groups, levels: [...r.levels].sort(nearest) };
  });
}
export type PressureOptions = {
  filter: PressureFilter;
  band: PressureBand;
  entered: Set<string>;
  query: string;
  origin: string;
  strong: boolean;
};
export function filterPressure(
  rows: ReturnType<typeof pressureRows>,
  opts: PressureOptions,
) {
  const { filter, band, entered, origin, strong } = opts;
  const query = opts.query.toLowerCase().trim();
  const counts: Record<PressureFilter, number> = {
    all: 0,
    new: 0,
    near: 0,
    over: 0,
    held: 0,
    risk: 0,
  };
  const selected: PressureRow[] = [],
    entries: PressureRow[] = [];
  for (const row of rows) {
    if (origin !== "all" && !row.origins.includes(origin)) continue;
    if (strong && !row.groups.some((g) => g.strength === "strong")) continue;
    if (
      query &&
      ![
        row.instrument_id,
        row.name,
        row.search_pinyin,
        row.search_initials,
        ...row.groups.map((g) => g.name),
      ].some((value) => value?.toLowerCase().includes(query))
    )
      continue;
    const levels = row.levels.filter((l) => bandMatches(l, band));
    if (!levels.length) continue;
    for (const type of Object.keys(counts) as PressureFilter[]) {
      const level = levels.find((l) => matches(l, type, entered));
      if (!level) continue;
      counts[type]++;
      if (type === "new") entries.push({ ...row, level });
      if (type === filter) selected.push({ ...row, level });
    }
  }
  // A stock appears once per filter even when several pressure lines match.
  selected.sort((a, b) =>
    filter === "risk"
      ? a.from_high_pct - b.from_high_pct || nearest(a.level, b.level)
      : nearest(a.level, b.level),
  );
  return { selected, counts, entries };
}

export type PressureBaseline = {
  context: string;
  start: number;
  batch: string;
  band: PressureBand;
  below: Set<string>;
};
export function comparePressure(
  read: PressureRead,
  band: PressureBand,
  previous?: PressureBaseline,
) {
  const entered = new Set<string>();
  const sample = read.sample;
  if (
    !sample ||
    read.mode !== "current" ||
    !read.watch_context ||
    !read.expires_at_ms ||
    read.gap
  )
    return { baseline: undefined, entered };
  const baseline: PressureBaseline = {
    context: read.watch_context,
    start: slotStart(sample),
    batch: sample.batch_id,
    band,
    below: new Set(read.below),
  };
  const adjacent =
    previous &&
    previous.context === baseline.context &&
    previous.band === band &&
    previous.batch !== sample.batch_id &&
    baseline.start - previous.start === 600000;
  for (const row of read.items)
    for (const level of row.levels) {
      if (level.stage !== "near") continue;
      if (!bandMatches(level, band)) baseline.below.add(level.identity);
      else if (adjacent && previous.below.has(level.identity))
        entered.add(level.identity);
    }
  return { baseline, entered };
}
