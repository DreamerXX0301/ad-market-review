const base = "/core-observation";
export const manualPoolPath = `${base}/manual-pool`;
export const manualGroupsPath = `${base}/manual-groups`;
export const manualSettingsPath = `${base}/manual-settings`;
export const manualSuggestionsPath = `${base}/manual-suggestions`;
export const manualDayPath = (
  resource: "session" | "suggestions" | "cadence",
  date: string,
  cutoff?: string,
) =>
  `${base}/manual-${resource}?${new URLSearchParams(cutoff ? { date, cutoff } : { date })}`;

export type ManualGroup = { id: string; name: string; automatic?: boolean };
export type HotTopic = {
  name: string;
  kind: "industry" | "concept";
  membership_date: string;
  source: string;
  code: string;
};
export type HotEvidence = {
  first_slot: string;
  origins: {
    name: string;
    kind: "close" | "topic";
    reason: string;
    date: string;
    source_id: string;
    source_sha256: string;
    available_at: string;
    observed_at?: string;
    topic_id?: string;
    round_id?: string;
    member: { height?: number; event?: string; change_pct?: number | null };
  }[];
  topics?: HotTopic[];
  total?: number;
};
export type ManualMember = {
  instrument_id: string;
  name: string;
  group_ids: string[];
};
export type ManualPool = {
  today: string;
  default_date?: string;
  revision: number;
  capacity: number;
  items: ManualMember[];
  groups: ManualGroup[];
};
export type ManualSettings = {
  revision: number;
  sampling_enabled: boolean;
  auction_enabled: boolean;
  interval_minutes: 1 | 5;
  include_hot?: boolean;
  sampling_state?: string;
  max_quote_requests_per_day?: number;
  hot_capacity?: number;
  capacity: number;
  selection_state?: string | null;
  selection_reason?: string | null;
  sampling_reason?: string | null;
  auction_reason?: string | null;
  auction_scope?: {
    mode: "shared" | "independent" | "legacy";
    capacity: number;
    last_frozen: {
      date: string;
      shared: boolean;
      capacity: number;
      global_count: number | null;
      spare_before_core: number | null;
      included_ids: string[];
      outside_ids: string[];
    } | null;
  };
};
export type ManualCoverage = {
  observed: number;
  expected: number | null;
  missing?: number | null;
  expected_slots?: number;
  observed_slots?: number;
  missing_slots?: number;
  close_observed?: number;
};
export type ManualAuctionQuote = {
  scope_state?: "included" | "outside" | "unknown";
  auction_pct?: number | null;
  auction_price?: number | null;
  pre_close_price?: number | null;
  observed_at?: string | null;
  state?: string | null;
  reason?: string | null;
  previous_session?: {
    date: string | null;
    label: string;
    reason: string;
    close?: number | null;
    change_pct?: number | null;
    source_id?: string | null;
  };
  expectation?: {
    kind: "range" | "directional" | "unknown";
    label: string;
    reason?: string | null;
    lower_pct?: number | null;
    upper_pct?: number | null;
    sample_count?: number | null;
    source_id?: string | null;
    source_type?: string | null;
    reference_price?: number | null;
    reference_operator?: ">" | "<" | null;
    strength_reference_price?: number | null;
    strength_reference_label?: string | null;
    strength_reference_operator?: ">" | "<" | null;
  };
  comparison?: {
    state: "above" | "within" | "below" | "flat" | "unknown";
    label: string;
    reason: string;
  };
};
type ManualIntradayBoard = {
  state: string;
  source_id: string;
  observed_at: string;
  board_count?: number | null;
};
type ManualObservedLevel = {
  state:
    | "unknown"
    | "above"
    | "below"
    | "at"
    | "broken"
    | "recovered"
    | "bounced"
    | "breakout"
    | "failed_breakout"
    | "rejected";
  price: number;
  annotation_id: string;
  reason?: string | null;
  evidence_slot?: string | null;
  evidence_price?: number | null;
  evidence_basis?: "sample" | "official_high" | "official_low" | null;
};
export type ManualObservedLevels = {
  support?: ManualObservedLevel | null;
  resistance?: ManualObservedLevel | null;
  within_levels?: boolean;
  oscillation_start_slot?: string | null;
  range_held?: boolean;
};
export type ReadingTone = "positive" | "negative" | "info" | "unknown";
type ManualPathPoint = {
  step_pct?: number | null;
  previous_slot?: string | null;
  slot: string;
  price: number;
  label: string;
  tone?: ReadingTone;
  sample_roles?: string[];
  verdict_label?: string;
  detail?: string | null;
};
type ManualSessionReading = {
  latest?: ManualPathPoint | null;
  points: ManualPathPoint[];
  coverage: { expected: number; observed: number; segments: number };
  path_summary: string;
  path_parts?: { text: string; tone?: ReadingTone }[];
};
export type ManualQuote = ManualMember & {
  related?: { topics: HotTopic[]; total: number };
  source_id?: string | null;
  sampled_at?: string | null;
  change_pct?: number | null;
  price?: number | null;
  previous_close?: number | null;
  clock_quality?: string | null;
  source_sha256?: string | null;
  state?: string | null;
  reason?: string | null;
  intraday_board?: ManualIntradayBoard | null;
  observation?:
    | (ManualObservedLevels & {
        direction: "rising" | "falling" | "flat" | "unknown";
        tone?: ReadingTone;
        previous_slot?: string | null;
        step_pct?: number | null;
        label?: string;
        detail?: string;
      })
    | null;
};
export type ManualItem = ManualQuote & {
  roster_reading?: Pick<
    NonNullable<ManualSessionReading["latest"]>,
    "slot" | "previous_slot" | "step_pct" | "label"
  > | null;
  hot?: HotEvidence | null;
  session_reading?: ManualSessionReading;
  first_positive_slot?: string | null;
  first_positive_state?: string | null;
  quote_board?: ManualIntradayBoard | null;
  auction?: ManualAuctionQuote | null;
  close?: {
    date?: string;
    price: number | null;
    change_pct: number | null;
    board_type?: string | null;
    board_count?: number | null;
    published_at?: string | null;
  } | null;
  close_observation?:
    | (ManualObservedLevels & {
        state: "pending" | "official";
        label?: string;
        label_parts?: { text: string; tone: ReadingTone }[];
        detail?: string;
        open?: number | null;
        auction_to_close?: {
          previous_close: number;
          auction_price: number;
          close_price: number;
          auction_pct: number;
          close_pct: number;
          change_pp: number;
          verdict?: string;
          auction_snapshot_id: string;
          close_generation: string;
          detail: string;
        };
        level_reference_note?: string | null;
        level_references?: {
          kind: "support" | "resistance" | "risk";
          basis: "automatic" | "previous_session";
          lower: number;
          upper: number;
          label: string;
          state: string;
          detail: string;
          basis_date: string;
          source_id: string;
          batch_id?: string;
        }[];
        from_high_pct?: number | null;
        high?: number | null;
        low?: number | null;
        open_to_close_pct?: number | null;
        last_sample_slot?: string | null;
        last_sample_price?: number | null;
      })
    | null;
  pullback?: {
    peak_price: number;
    peak_slot: string;
    end_price: number;
    end_slot: string;
    change_pct: number;
    basis: string;
  } | null;
  support?: ManualLevel | null;
  resistance?: ManualLevel | null;
  prior_movement?: {
    state: string;
    reason?: string | null;
    basis_date?: string | null;
    returns_3d_pct?: number | null;
    returns_5d_pct?: number | null;
    closes?: { date: string; price: number }[];
    source_id?: string | null;
  } | null;
};
type ManualLevel = {
  state: string;
  reason?: string | null;
  price?: number;
  observed_slot?: string | null;
  observed_price?: number | null;
  annotation_id?: string | null;
  frozen_at_ms?: number;
};
export type ManualSlot = {
  received_at?: string | null;
  receipt_lag_ms?: number;
  interval_minutes?: 1 | 5;
  compact?: boolean;
  slot: string;
  status: string;
  reason?: string | null;
  observed_at?: string | null;
  coverage?: ManualCoverage | null;
  items: ManualQuote[];
  groups: ManualGroup[];
};
export type ManualGroupSummary = {
  id: string | null;
  name: string;
  comparable_stocks?: number;
  comparison_slot?: string | null;
  first_positive_slot?: string | null;
  leader_ids?: string[];
  follower_ids?: string[];
  max_gainer_ids?: string[];
  max_pullback_ids?: string[];
  change_min?: number | null;
  change_max?: number | null;
  change_basis?: "official_close" | "last_sample";
  max_pullback_pct?: number | null;
  max_pullback_basis?: "official_close" | "last_sample" | null;
  stage?: {
    state: string;
    reason?: string | null;
    as_of?: string;
    milestone_at?: string;
    milestone_source_id?: string;
    source_id?: string;
    source_sha256?: string;
  };
  instrument_ids?: string[];
  coverage?: ManualCoverage | null;
};
export type CoreDelivery = {
  due: number;
  within_5s: number;
  late: number;
  unregistered: number;
  invalid: number;
  blocked: number;
  pending: number;
  no_receipt_time: number;
  consecutive_gaps: number;
  longest_gap: number;
  last_valid_slot: string | null;
  last_received_at: string | null;
  last_reason?: { slot: string; message: string } | null;
  expected_stocks: number;
  observed_stocks: number;
};

export function deliveryWarning(d?: CoreDelivery) {
  if (!d || d.consecutive_gaps < 2 || !d.last_reason) return "";
  const mark = d.last_valid_slot
    ? `最近有效档为 ${d.last_valid_slot}。`
    : "当日暂无有效报价。";
  return `全池连续 ${d.consecutive_gaps} 档没有有效报价。${mark}${d.last_reason.slot} · ${d.last_reason.message}`;
}

export type ManualSession = {
  roster_only?: boolean;
  proof?: string | null;
  delivery?: CoreDelivery;
  hot_scope?: {
    count: number;
    included: number;
    recorded_at: string;
    previous_date: string;
    gaps: string[];
  } | null;
  date: string;
  state: string;
  reason?: string | null;
  as_of?: string | null;
  groups: ManualGroup[];
  items: ManualItem[];
  slots: ManualSlot[];
  summary: {
    state: string;
    reason?: string | null;
    as_of?: string | null;
    source_snapshot_id?: string | null;
    groups: ManualGroupSummary[];
  } | null;
  auction: {
    state: string;
    preview?: boolean;
    reason?: string | null;
    as_of?: string | null;
    source_snapshot_id?: string | null;
    coverage?: ManualCoverage | null;
    groups: ManualGroup[];
    items: ManualItem[];
    next_reference?: {
      basis_date: string;
      target_date: string | null;
      state: "ready" | "unknown";
      reason?: string | null;
      scope?: string | null;
      groups: ManualGroup[];
      items: ManualItem[];
    } | null;
  } | null;
};
export type ManualSuggestion = {
  id: string;
  name: string;
  topic_id: string;
  observed_at: string;
  available_at: string;
  source_sha256?: string;
  round_id?: string;
  source_id: string;
  stage: string;
  reason: string;
  members: (Pick<ManualMember, "instrument_id" | "name"> & {
    change_pct?: number | null;
  })[];
};
export type ManualSuggestions = {
  date: string;
  cutoff: string | null;
  state: string;
  reason?: string | null;
  items: ManualSuggestion[];
};

export type ManualGroupSelection =
  { kind: "all" } | { kind: "ungrouped" } | { kind: "group"; id: string };

export function groupSelectionKey(group: ManualGroupSelection) {
  return group.kind === "group" ? `group:${group.id}` : group.kind;
}
export function memberInGroup(item: ManualMember, group: ManualGroupSelection) {
  if (group.kind === "all") return true;
  if (group.kind === "ungrouped") return item.group_ids.length === 0;
  return item.group_ids.includes(group.id);
}
export const knownNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const shanghaiTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const shanghaiEvidenceTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
export function manualEvidenceTime(value?: string | null) {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp)
    ? shanghaiEvidenceTime.format(timestamp)
    : "";
}
export function manualTime(value?: string | null) {
  if (!value) return "";
  if (/^\d{2}:\d{2}(?::\d{2})?$/.test(value)) return value.slice(0, 5);
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value))
    return value.slice(11, 16);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? shanghaiTime.format(timestamp) : "";
}
export function manualStatus(state?: string | null) {
  return (
    (state &&
      (
        {
          open: "观察中",
          active: "采集中",
          collecting: "采集中",
          running: "采集中",
          ready: "已有留档",
          published: "已有留档",
          recorded: "已留档",
          complete: "已留档",
          available: "已留档",
          ok: "已留档",
          partial: "部分留档",
          failed: "采集失败",
          off: "已关闭",
          disabled: "已关闭",
          holiday: "非交易日",
          non_trading_day: "非交易日",
          gap: "缺档",
          missing: "缺档",
          empty: "暂无记录",
          pending: "待采集",
          waiting: "待采集",
          closed: "已收盘",
          market_closed: "休市",
          waiting_calendar: "交易日历待核",
          calendar_unknown: "交易日历待核",
          future: "未来日期",
          empty_pool: "观察池为空",
          missed: "缺档",
          source_blocked: "来源拒绝，今日已停",
          waiting_hot: "等待热点",
          queued: "排队中",
          succeeded: "已留档",
          skipped: "已跳过",
          intraday: "盘中留样",
          pending_close: "正式收盘待核",
          unavailable: "暂无已核验资料",
          shared_unbound: "竞价范围待核",
          unknown: "待核验",
          observed: "已留档",
        } as Record<string, string>
      )[state]) ||
    "待核验"
  );
}

export function latestManualSlot(slots: ManualSlot[] = []) {
  return [...slots]
    .reverse()
    .find(
      (entry) =>
        ![
          "pending",
          "closed",
          "disabled",
          "empty_pool",
          "calendar_unknown",
        ].includes(entry.status),
    );
}

export function sessionCadence(
  slots: Pick<ManualSlot, "interval_minutes">[] = [],
) {
  const intervals = new Set(slots.map((entry) => entry.interval_minutes ?? 5));
  return intervals.size > 1
    ? "分档留样"
    : intervals.has(1)
      ? "1 分钟"
      : "5 分钟";
}

/** Each archived row owns its frozen group, which can differ from the day's final affiliation. */
export function groupFirstPositive(
  session: ManualSession,
  group: ManualGroupSelection,
) {
  const first = new Map<string, string>();
  for (const archive of session.slots || []) {
    const time = manualTime(archive.slot);
    if (!time || !["succeeded", "partial"].includes(archive.status)) continue;
    for (const member of archive.items || []) {
      if (
        !memberInGroup(member, group) ||
        !knownNumber(member.change_pct) ||
        member.change_pct <= 0
      )
        continue;
      const previous = first.get(member.instrument_id);
      if (!previous || time < previous) first.set(member.instrument_id, time);
    }
  }
  return first;
}
