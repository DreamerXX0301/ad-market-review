/** Local chart studies. These inputs never enter strategy or AI evidence. */
type RateValues = {
  low: number;
  high: number;
  close: number;
  vwap: number;
  turnover_pct: number;
  action?: { offset: number; divisor: number };
};
export type RateDay = {
  source?: string;
  confirmed_by?: string;
  date: string;
  needs_turnover?: boolean;
} & (
  | (RateValues & { reason?: never; suspended?: never })
  | (Partial<Record<keyof RateValues, never>> & {
      reason: string;
      suspended?: boolean;
      sha256?: string;
      source_url?: string;
    })
);
export type MinuteBar = {
  time: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number;
  amount: number;
};
export const PRICE_TREND = "tencent-stock-trend-v1";
export const NATIVE_ONE = "sina-stock-one-v1";
export type Session = {
  format?:
    "eastmoney-minute-detail-v1" | typeof PRICE_TREND | typeof NATIVE_ONE;
  missing_times?: string[];
  seed?: {
    date: string;
    bars: { time: string; high: number; low: number; close: number }[];
  };
  expires_ms?: number;
  source?: string;
  sha256?: string;
  date: string;
  bars: MinuteBar[];
  volume_delta: number;
  amount_delta: number;
  ohlc_match: boolean;
  line_only?: boolean;
  previous_close?: number | null;
};
export type MinuteMode = "line" | 1 | 5 | 15 | 30 | 60;
export type MinuteDisplay = MinuteMode | "five";
export type TapeScope = "minutes" | "chips" | "notices" | "all";
export type Evidence = {
  format?: "eastmoney-minute-detail-v1";
  primary_reason?: string | null;
  available: boolean;
  complete: boolean;
  reason: string | null;
  source: string;
  sha256?: string;
  fetched_at?: string;
  source_snapshot_id?: string;
  objects?: number;
  sources?: {
    source: string;
    start: string;
    end: string;
    objects: number;
    days: number;
    sha256: string;
  }[];
};
type Minutes = Evidence & {
  step?: number;
  price_basis?: string;
  sessions?: Session[];
  rejected?: { date: string; reason: string }[];
};
export type NoticeWindow = Evidence & {
  start?: string;
  end?: string;
  items?: {
    title: string;
    published_date: string;
    url: string | null;
    announcement_id: string;
  }[];
};
export type SavedNotices = NoticeWindow & {
  instrument_id: string;
  as_of: string;
  snapshot_id: string;
  expires_ms: number;
};
export type NoticeFallback = SavedNotices & {
  version: "notice-fallback-v1";
  source: "同花顺";
  complete: false;
  official_document: false;
  fetched_at: string;
  reused: boolean;
};
export type RecentNotices = NoticeWindow & {
  version: "stock-notices-v1";
  instrument_id: string;
  as_of: string;
  snapshot_id: string;
  can_auto: boolean;
  retry_after_ms?: number;
  declared?: number;
  expires_ms?: number;
  previous?: SavedNotices;
  fallback?: NoticeFallback;
  fallback_reason?: string;
  task: TapeData["task"];
};
export type TapeData = {
  version: "stock-tape-v1";
  instrument_id: string;
  as_of: string;
  snapshot_id: string;
  latest?: boolean;
  minute_dates?: string[];
  opening?: { enabled: boolean; missing: string[] };
  baostock_paused?: boolean;
  m1: Minutes;
  m5: Minutes;
  intraday: Minutes;
  chips: Evidence & {
    days?: RateDay[];
    verified?: number;
    needed?: number;
    skipped_suspensions?: number;
    window_start?: string | null;
  };
  notices: NoticeWindow;
  recent_notices?: RecentNotices;
  task: {
    job_id: string;
    status: string;
    phase: string;
    accepted_batches: number;
    error_summary?: string;
  } | null;
};

export const CHIP_WINDOW = 210;
const CHIP_HISTORY = 420;
export type ChipModel = {
  available: true;
  date: string;
  start: string;
  sources: string[];
  close: number;
  turnover: number;
  step: number;
  first: number;
  bins: Float64Array;
  peak: number;
  median: number;
  mean: number;
  profit: number;
  flat: number;
  remaining: number;
  p05: number;
  p15: number;
  p85: number;
  p95: number;
  actions: number;
};
type ChipFailure = { available: false; reason: string; valid: number };

export type HaltPeriod = {
  start: string;
  end: string;
  count: number;
  source: string;
};

/** A missing row still consumes a slot. Only a verified, unpriced halt may release it.
 * Keep the calendar intact for minute coverage and stop at the historical cursor. */
export function chipWindow(days: RateDay[] | undefined, cursor: string) {
  const rows: RateDay[] = [],
    halts: HaltPeriod[] = [];
  const end = days?.findIndex((row) => row.date === cursor) ?? -1;
  if (!days || end < 0)
    return { rows, halts, error: "光标日不在已核验的日换手窗口内" };
  let period: HaltPeriod | undefined;
  const first = Math.max(0, end + 1 - CHIP_HISTORY);
  for (let i = end; i >= first && rows.length < CHIP_WINDOW; i--) {
    const row = days[i];
    if (i < end && row.date >= days[i + 1].date)
      return { rows: [], halts: [], error: "日换手日期重复或顺序异常" };
    if (
      row.suspended === true &&
      row.needs_turnover === false &&
      row.source &&
      row.reason &&
      row.close == null &&
      row.low == null &&
      row.high == null &&
      row.vwap == null &&
      row.turnover_pct == null &&
      !row.action
    ) {
      if (i === end)
        return { rows, halts, error: "选中日全天停牌，无法测算当日筹码" };
      if (period && period.source === row.source) {
        period.start = row.date;
        period.count++;
      } else {
        period = {
          start: row.date,
          end: row.date,
          count: 1,
          source: row.source,
        };
        halts.push(period);
      }
      continue;
    }
    period = undefined;
    rows.push(row);
  }
  return { rows: rows.reverse(), halts: halts.reverse() };
}

/** Accept the old response only when the API has no explicit gap classification. */
export function hasTurnoverGap(days: RateDay[] | undefined, cursor?: string) {
  if (!days?.length) return false;
  const rows = cursor === undefined ? days : chipWindow(days, cursor).rows;
  return rows.some((row) => row.needs_turnover ?? row.reason?.includes("换手"));
}

/** Dates are scoped to the crosshair. Older gaps and later quotes are irrelevant. */
export function chipGaps(days: RateDay[] | undefined, cursor?: string) {
  const rows =
    cursor === undefined ? (days ?? []) : chipWindow(days, cursor).rows;
  const groups = new Map<string, string[]>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const { reason, date } = rows[i];
    if (!reason) continue;
    const dates = groups.get(reason) || [];
    dates.push(date);
    groups.set(reason, dates);
  }
  return Array.from(groups, ([reason, dates]) => ({ reason, dates }));
}

function triangular(x: number, low: number, high: number, mode: number) {
  if (x <= low) return 0;
  if (x >= high) return 1;
  return x < mode
    ? (x - low) ** 2 / ((high - low) * (mode - low))
    : 1 - (high - x) ** 2 / ((high - low) * (high - mode));
}

export function estimateChips(
  days: RateDay[],
  cursor: string,
  stepCents: 1 | 5 = 1,
): ChipModel | ChipFailure {
  return estimateChipWindow(chipWindow(days, cursor), stepCents);
}

/** Integrate each price bucket, then apply its survival weight in reverse order.
 * Older prices are converted to the cursor's basis, never the latest basis. */
export function estimateChipWindow(
  sample: ReturnType<typeof chipWindow>,
  stepCents: 1 | 5,
): ChipModel | ChipFailure {
  if (sample.error) return { available: false, valid: 0, reason: sample.error };
  const rows = sample.rows.filter(
    (q): q is RateDay & RateValues =>
      q.reason === undefined &&
      !q.suspended &&
      [q.low, q.high, q.close, q.vwap, q.turnover_pct].every(Number.isFinite) &&
      q.low > 0 &&
      q.low <= q.close &&
      q.close <= q.high &&
      q.vwap >= q.low - 1e-6 &&
      q.vwap <= q.high + 1e-6 &&
      q.turnover_pct >= 0 &&
      q.turnover_pct <= 100 &&
      (!q.action ||
        (Number.isFinite(q.action.offset) &&
          Number.isFinite(q.action.divisor) &&
          q.action.divisor > 0)),
  );
  if (rows.length !== CHIP_WINDOW) {
    const gap = sample.rows.find((q) => q.reason);
    return {
      available: false,
      valid: rows.length,
      reason: gap
        ? gap.date + " · " + gap.reason
        : "当前资料不足 210 个有效交易日",
    };
  }
  const current = rows[rows.length - 1],
    step = stepCents / 100;
  let scale = 1,
    shift = 0,
    remaining = 1,
    first = Infinity,
    last = 0,
    actions = 0;
  const weighted = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const q = rows[i],
      low = scale * q.low + shift,
      high = scale * q.high + shift;
    if (
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      low <= 0 ||
      high < low
    )
      return {
        available: false,
        valid: rows.length,
        reason: "除权换算后价格无效",
      };
    const mode = Math.max(low, Math.min(high, q.vwap * scale + shift));
    const t = q.turnover_pct / 100;
    const a = Math.round((low * 100) / stepCents),
      b = Math.round((high * 100) / stepCents);
    first = Math.min(first, a);
    last = Math.max(last, b);
    weighted.push({ low, high, mode, a, b, weight: remaining * t });
    remaining *= 1 - t;
    if (i && q.action) {
      scale /= q.action.divisor;
      shift += q.action.offset * scale;
      actions++;
    }
  }
  if (remaining >= 1 - 1e-12)
    return {
      available: false,
      valid: rows.length,
      reason: "窗口内没有足够的有效换手",
    };
  if (
    first < 1 ||
    last - first > 300000 ||
    weighted.reduce((sum, w) => sum + w.b - w.a, 0) > 2500000
  )
    return {
      available: false,
      valid: rows.length,
      reason: "当前价档超出计算范围，可尝试 5 分价档",
    };
  const bins = new Float64Array(last - first + 1);
  for (const { a, b, low, high, mode, weight } of weighted) {
    if (weight === 0) continue;
    if (a === b) {
      bins[a - first] += weight;
      continue;
    }
    let previous = 0;
    for (let i = a; i <= b; i++) {
      const next = i === b ? 1 : triangular((i + 0.5) * step, low, high, mode);
      bins[i - first] += weight * (next - previous);
      previous = next;
    }
  }
  const sum = bins.reduce((s, v) => s + v, 0);
  if (!Number.isFinite(sum) || sum <= 0 || Math.abs(sum + remaining - 1) > 1e-8)
    return { available: false, valid: rows.length, reason: "分布权重校验失败" };
  let mean = 0,
    peak = 0,
    cumulative = 0,
    profit = 0,
    flat = 0;
  const thresholds = [0.05, 0.15, 0.5, 0.85, 0.95],
    quantiles: number[] = [];
  const closeCents = Math.round(current.close * 100);
  for (let i = 0; i < bins.length; i++) {
    const amount = (bins[i] /= sum);
    const cents = (i + first) * stepCents;
    if (amount > bins[peak]) peak = i;
    if (cents < closeCents) profit += amount;
    if (cents === closeCents) flat += amount;
    mean += (cents * amount) / 100;
    cumulative += amount;
    while (
      quantiles.length < thresholds.length &&
      cumulative >= thresholds[quantiles.length]
    )
      quantiles.push(cents / 100);
  }
  const [p05, p15, median, p85, p95] = quantiles;
  return {
    available: true,
    date: current.date,
    start: rows[0].date,
    sources: [
      ...new Set(rows.flatMap((row) => (row.source ? [row.source] : []))),
    ],
    close: current.close,
    turnover: current.turnover_pct,
    step,
    first,
    bins,
    peak: ((peak + first) * stepCents) / 100,
    median,
    mean,
    profit,
    flat,
    remaining,
    p05,
    p15,
    p85,
    p95,
    actions,
  };
}

export function clockSlots(step: number) {
  if (!Number.isInteger(step) || step <= 0 || 120 % step !== 0) return [];
  const slots: string[] = [];
  for (const start of [570, 780])
    for (let i = step; i <= 120; i += step) {
      const n = start + i;
      slots.push(
        String(Math.floor(n / 60)).padStart(2, "0") +
          ":" +
          String(n % 60).padStart(2, "0"),
      );
    }
  return slots;
}

/** Incomplete intraday points are never passed to the verified replay path. */
export function todayLine(
  points: MinuteBar[],
  through: string,
  minute: string,
) {
  const clock = ["09:30", ...clockSlots(1)];
  if (
    !Array.isArray(points) ||
    !points.length ||
    points.length > clock.length ||
    through !== clock[points.length - 1] ||
    through > minute ||
    !points.every(
      (p, i) =>
        p &&
        p.time === clock[i] &&
        p.open === null &&
        [p.high, p.low, p.close, p.amount, p.volume].every(Number.isFinite) &&
        p.low != null &&
        p.high != null &&
        p.low > 0 &&
        p.low <= p.close &&
        p.close <= p.high &&
        p.amount >= 0 &&
        p.volume >= 0 &&
        Number.isSafeInteger(p.volume),
    )
  )
    return [];
  let traded = 0,
    totalAmount = 0;
  return points.map((p) => {
    traded += p.volume;
    totalAmount += p.amount;
    return {
      ...p,
      traded,
      totalAmount,
      mean: traded > 0 ? totalAmount / traded : null,
    };
  });
}

export function validMinute(b: MinuteBar, line: boolean, priceOnly = false) {
  if (
    !b ||
    !Number.isFinite(b.close) ||
    b.close <= 0 ||
    !Number.isSafeInteger(b.volume) ||
    b.volume < 0 ||
    !Number.isFinite(b.amount) ||
    b.amount < 0
  )
    return false;
  if (priceOnly)
    return line && b.open === null && b.high === null && b.low === null;
  return (
    b.low != null &&
    b.high != null &&
    Number.isFinite(b.low) &&
    Number.isFinite(b.high) &&
    b.low > 0 &&
    b.low <= b.close &&
    b.high >= b.close &&
    (line
      ? b.open === null
      : b.open !== null &&
        Number.isFinite(b.open) &&
        b.low <= b.open &&
        b.high >= b.open)
  );
}

export function verifiedSession(session: Session, step: number) {
  const slots = clockSlots(step);
  const priceOnly = session.format === PRICE_TREND;
  const native = session.format === NATIVE_ONE;
  if (!slots.length || !Array.isArray(session.bars)) return false;
  if (priceOnly || native) {
    if (
      step !== 1 ||
      !/^[a-f0-9]{64}$/.test(session.sha256 || "") ||
      session.line_only !== priceOnly ||
      session.source !== (priceOnly ? "腾讯证券" : "新浪财经")
    )
      return false;
  }
  if (session.line_only) {
    if (step !== 1) return false;
    slots.unshift("09:30");
  }
  if (native) {
    const missing = session.missing_times;
    if (
      !Array.isArray(missing) ||
      missing.length > 238 ||
      session.ohlc_match !== true ||
      session.bars[0]?.time !== "09:31" ||
      session.bars.at(-1)?.time !== "15:00"
    )
      return false;
    let i = 0,
      j = 0;
    for (const stamp of slots) {
      if (missing[j] === stamp) {
        j++;
        continue;
      }
      const bar = session.bars[i++];
      if (bar?.time !== stamp || !validMinute(bar, false)) return false;
    }
    return j === missing.length && i === session.bars.length;
  }
  return (
    session.ohlc_match === !priceOnly &&
    session.bars.length === slots.length &&
    session.bars.every(
      (b, i) =>
        b?.time === slots[i] && validMinute(b, !!session.line_only, priceOnly),
    )
  );
}

function matchesDetail(tape: TapeData, feed: Minutes, session: Session) {
  if (!feed.format && !session.format) return true;
  if (session.format === NATIVE_ONE)
    return feed === tape.m1 && !feed.format && session.sha256 === feed.sha256;
  const trend = tape.intraday;
  return (
    feed === tape.m1 &&
    feed.format === "eastmoney-minute-detail-v1" &&
    session.format === feed.format &&
    session.sha256 === feed.sha256 &&
    /^[a-f0-9]{64}$/.test(session.sha256 || "") &&
    trend?.available &&
    trend.price_basis === "none" &&
    trend.step === 1 &&
    trend.sessions?.some(
      (s) =>
        s.date === session.date &&
        s.sha256 === session.sha256 &&
        s.line_only === true &&
        verifiedSession(s, 1),
    )
  );
}

export function sessionsFor(tape: TapeData | null, mode: MinuteMode) {
  const map = new Map<string, Session & { step: 1 | 5 }>();
  if (!tape) return map;
  for (const step of [5, 1] as const) {
    if (step === 5 && (mode === "line" || mode === 1)) continue;
    const feed = step === 1 ? tape.m1 : tape.m5;
    if (!feed.available || feed.step !== step || feed.price_basis !== "none")
      continue;
    for (const s of feed.sessions || [])
      if (
        !s.line_only &&
        (!s.missing_times?.length || mode === 1 || mode === "line") &&
        (step === 1 ? s.date === tape.as_of : s.date <= tape.as_of) &&
        matchesDetail(tape, feed, s) &&
        verifiedSession(s, step)
      )
        map.set(s.date, { ...s, step });
  }
  // Keep native points (including 09:30) separate from OHLC candles.
  const trend = tape.intraday;
  if (
    mode === "line" &&
    trend?.available &&
    trend.step === 1 &&
    trend.price_basis === "none"
  ) {
    for (const s of trend.sessions || [])
      if (
        s.line_only === true &&
        (!s.format || s.format === PRICE_TREND) &&
        s.date <= tape.as_of &&
        verifiedSession(s, 1)
      )
        map.set(s.date, { ...s, step: 1 });
  }
  return map;
}

/** Count exactly what the replay picker can display, including a local 1m rollup. */
export function minuteArchive(tape: TapeData) {
  const day = tape.as_of;
  const lines = sessionsFor(tape, "line");
  const fives = sessionsFor(tape, 5);
  const line = lines.get(day);
  const five = fives.get(day);
  const minute = sessionsFor(tape, 1).get(day);
  const one = !!minute;
  function coverage(
    feed: Minutes,
    playable: ReturnType<typeof sessionsFor>,
    limit: number,
  ) {
    // A partial feed lists each rejected date. If the whole source is
    // unavailable, use only a verified exchange calendar or leave it unknown.
    const known = new Set<string>(playable.keys());
    const reasons = new Map<string, string>();
    for (const row of feed.sessions || [])
      if (row.date <= day) known.add(row.date);
    for (const row of feed.rejected || []) {
      if (row.date > day) continue;
      known.add(row.date);
      reasons.set(row.date, row.reason);
    }
    const calendar = tape.chips?.days?.slice(-limit).map((p) => p.date);
    if (!feed.available && calendar?.at(-1) === day)
      for (const d of calendar) if (d <= day) known.add(d);
    const total =
      feed.complete || feed.rejected?.length || known.size === limit
        ? known.size
        : null;
    const missing = [...known]
      .filter((date) => !playable.has(date))
      .sort()
      .reverse();
    const groups = new Map<string, string[]>();
    for (const date of missing) {
      const reason =
        reasons.get(date) ||
        (!feed.available && feed.reason) ||
        "未留存通过核对的资料";
      const dates = groups.get(reason) || [];
      dates.push(date);
      groups.set(reason, dates);
    }
    return {
      count: playable.size,
      total,
      gaps: [...groups].map(([reason, dates]) => ({ reason, dates })),
      unknown: total == null ? feed.reason || "历史覆盖待核对" : null,
    };
  }
  const trend = coverage(tape.intraday, lines, 5);
  const candles = coverage(tape.m5, fives, 20);
  return {
    line,
    five,
    one,
    minute,
    trend,
    candles,
    canExtend: [trend, candles].some(
      (v) => v.gaps.length > 0 || v.unknown != null,
    ),
  };
}

export function minuteCoverage(
  session: Session & { step: 1 | 5 },
  mode: MinuteMode,
) {
  const count = session.bars.length;
  if (mode === "line" && !session.line_only && session.missing_times?.length)
    return (
      count + "/240 个分钟收盘点 · 缺 " + session.missing_times.length + " 点"
    );
  if (mode === "line")
    return count + (session.line_only ? " 个分时点" : " 个分钟收盘点");
  if (mode === 1 && session.missing_times?.length) {
    const gap = session.missing_times;
    return (
      count +
      "/240 根 · " +
      (gap.length <= 2 ? gap.join("、") + " 留空" : "缺 " + gap.length + " 根")
    );
  }
  if (mode > session.step)
    return (
      (count * session.step) / mode + " 根 · 由 " + session.step + " 分钟合成"
    );
  return (
    count +
    (session.format === "eastmoney-minute-detail-v1"
      ? " 根明细柱"
      : " 根来源柱")
  );
}

/** No candles are split. Each supported period divides a 120 minute half-session exactly. */
export function rollupMinutes(
  session: Session & { step: 1 | 5 },
  mode: MinuteMode,
) {
  if (session.line_only && mode !== "line") return [];
  if (session.missing_times?.length && mode !== "line" && mode !== 1) return [];
  const span = (mode === "line" ? 1 : mode) / session.step;
  if (
    span < 1 ||
    !Number.isInteger(span) ||
    120 % (span * session.step) !== 0 ||
    !verifiedSession(session, session.step)
  )
    return [];
  const rows = session.bars;
  const result = [];
  let traded = 0,
    amount = 0;
  for (let i = 0; i < rows.length; i += span) {
    const part = rows.slice(i, i + span),
      end = part[part.length - 1];
    const bar = {
      time: end.time,
      open: part[0].open,
      high:
        session.format === PRICE_TREND
          ? null
          : Math.max(...part.map((q) => q.high!)),
      low:
        session.format === PRICE_TREND
          ? null
          : Math.min(...part.map((q) => q.low!)),
      close: end.close,
      volume: part.reduce((v, q) => v + q.volume, 0),
      amount: part.reduce((v, q) => v + q.amount, 0),
    };
    traded += bar.volume;
    amount += bar.amount;
    result.push({
      ...bar,
      mean: traded > 0 ? amount / traded : null,
      traded,
      totalAmount: amount,
    });
  }
  return result;
}

/** Switching timeframes may only expose candles that have already closed. */
export function completedMinutes(
  rows: { time: string; date?: string }[],
  through: string | null,
) {
  if (through === null) return rows.length;
  const future = rows.findIndex(
    (row) =>
      (row.date && through.length > 5 ? row.date + " " + row.time : row.time) >
      through,
  );
  return future < 0 ? rows.length : future;
}
