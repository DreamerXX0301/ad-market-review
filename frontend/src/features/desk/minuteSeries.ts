import { BOLL_PERIOD, bollBands } from "../../components/chartBoll";
import {
  clockSlots,
  NATIVE_ONE,
  PRICE_TREND,
  rollupMinutes,
  sessionsFor,
  validMinute,
  verifiedSession,
  type MinuteBar,
  type MinuteMode,
  type Session,
  type TapeData,
} from "./stockTapeModel";

type Bar = ReturnType<typeof rollupMinutes>[number];
export type MinuteSession = Session & { step: 1 | 5 };
export type Studies = {
  k: number;
  d: number;
  dif: number;
  dea: number;
  hist: number;
};
export type PlotRow = Bar & {
  date: string;
  /** Exchange position for an observed bar when some minutes are absent. */
  slot?: number;
  gapBefore?: boolean;
  reference: number;
  start: boolean;
  reset: boolean;
  /** Two adjacent sessions exist but the prices cannot be carried across. */
  referenceBreak?: boolean;
  missing: number;
  warmup: number;
  studies: Studies | null;
  boll?: ReturnType<typeof bollBands>;
  bollWarmup?: number;
};
export type MinuteWindow = {
  rows: PlotRow[];
  dates: string[];
  missing: string[];
  sessions: Map<string, MinuteSession>;
};

export type StudyHistory = {
  version: "stock-study-v1";
  instrument_id: string;
  as_of: string;
  snapshot_id: string;
  dates: string[];
  sessions: Session[];
  eligible: string[];
  can_auto: boolean;
  task: TapeData["task"];
};

export function validStudyHistory(tape: TapeData, data: StudyHistory) {
  const dates = data.dates;
  return (
    data.version === "stock-study-v1" &&
    data.instrument_id === tape.instrument_id &&
    data.as_of === tape.as_of &&
    data.snapshot_id === tape.snapshot_id &&
    Array.isArray(dates) &&
    dates.length <= 29 &&
    dates.at(-1) === tape.as_of &&
    dates.every(
      (d, i) => /^\d{4}-\d{2}-\d{2}$/.test(d) && (!i || dates[i - 1] < d),
    ) &&
    dates.slice(-20).join() === tape.minute_dates?.join() &&
    Array.isArray(data.eligible) &&
    data.eligible.every((d) => dates.includes(d)) &&
    Array.isArray(data.sessions) &&
    data.sessions.length <= dates.length &&
    data.sessions.every(
      (s, i) =>
        s &&
        dates.includes(s.date) &&
        !data.eligible.includes(s.date) &&
        (!i || data.sessions[i - 1].date < s.date) &&
        !s.line_only &&
        !s.format &&
        /^[0-9a-f]{64}$/.test(s.sha256 || "") &&
        (s.previous_close == null ||
          (Number.isFinite(s.previous_close) && s.previous_close > 0)) &&
        verifiedSession(s, 5),
    )
  );
}

/** A primary 1m or 5m receipt always wins over a disposable lookback. */
export function chartSessions(
  tape: TapeData | null,
  mode: MinuteMode,
  history?: StudyHistory,
) {
  const sessions = sessionsFor(tape, mode);
  if (
    mode !== "line" &&
    mode !== 1 &&
    history &&
    tape &&
    validStudyHistory(tape, history)
  ) {
    for (const s of history.sessions) {
      if (!sessions.has(s.date)) sessions.set(s.date, { ...s, step: 5 });
    }
  }
  return sessions;
}

export const stamp = (row: Pick<PlotRow, "date" | "time">) =>
  row.date + " " + row.time;

type StudyPrice = { high: number; low: number; close: number };

/** BOLL needs 20 closes, independent of the 35-bar MACD and KDJ warm-up. */
export function minuteStudies(withBoll = true) {
  const closes: number[] = [];
  const last: StudyPrice[] = [];
  let count = 0,
    short = 0,
    long = 0,
    dea = 0,
    k = 50,
    d = 50;
  return (bar: StudyPrice, reset = false) => {
    if (reset) {
      count = 0;
      closes.length = 0;
      last.length = 0;
      k = d = 50;
      dea = 0;
    }
    count++;
    if (count === 1) short = long = bar.close;
    else {
      short = (short * 11) / 13 + (bar.close * 2) / 13;
      long = (long * 25) / 27 + (bar.close * 2) / 27;
    }
    const dif = short - long;
    dea = 0.2 * dif + 0.8 * dea;
    last.push(bar);
    if (last.length > 9) last.shift();
    if (last.length === 9) {
      const low = Math.min(...last.map((r) => r.low)),
        high = Math.max(...last.map((r) => r.high));
      const rsv = high > low ? ((bar.close - low) / (high - low)) * 100 : 50;
      k = (2 * k) / 3 + rsv / 3;
      d = (2 * d) / 3 + k / 3;
    }
    const studies =
      count >= 35 ? { k, d, dif, dea, hist: 2 * (dif - dea) } : null;
    const warmup = Math.max(0, 35 - count);
    if (!withBoll) return { studies, warmup };
    closes.push(bar.close);
    if (closes.length > BOLL_PERIOD) closes.shift();
    return {
      studies,
      warmup,
      boll: bollBands(closes),
      bollWarmup: BOLL_PERIOD - closes.length,
    };
  };
}

/** The archived trend lacks opens. Only its prior-day HLC can initialize
 * these three studies. Never expose those points as 1m candles or volume. */
function seedOneMinute(
  tape: TapeData | null,
  current: MinuteSession | undefined,
  step: ReturnType<typeof minuteStudies>,
) {
  const dates = tape?.minute_dates;
  if (
    !tape ||
    !current?.previous_close ||
    !Number.isFinite(current.previous_close) ||
    current.step !== 1 ||
    !dates ||
    dates.at(-1) !== current.date ||
    current.date !== tape.as_of
  )
    return;
  const prior = dates.at(-2),
    feed = tape.intraday;
  if (!prior || !/^\d{4}-\d{2}-\d{2}$/.test(prior) || prior >= current.date)
    return;
  if (current.format === NATIVE_ONE) {
    const seed = current.seed;
    if (seed?.date !== prior || !Array.isArray(seed.bars)) return;
    const clock = clockSlots(1);
    if (seed.bars.length === 238) clock.splice(237, 2);
    if (
      seed.bars.length !== clock.length ||
      !seed.bars.every(
        (p, i) =>
          p?.time === clock[i] &&
          [p.high, p.low, p.close].every(Number.isFinite) &&
          p.low > 0 &&
          p.low <= p.close &&
          p.close <= p.high,
      ) ||
      Math.abs(seed.bars.at(-1)!.close - current.previous_close) > 1e-6
    )
      return;
    for (const p of seed.bars) step(p);
    return seed.bars.at(-1)!.close;
  }
  if (
    !feed?.available ||
    feed.price_basis !== "none" ||
    feed.step !== 1 ||
    !Array.isArray(feed.sessions)
  )
    return;
  const candidates = feed.sessions.filter((s) => s?.date === prior);
  if (candidates.length !== 1) return;
  const source = candidates[0];
  if (
    source.line_only !== true ||
    source.format ||
    !/^[0-9a-f]{64}$/.test(source.sha256 ?? "") ||
    !verifiedSession(source, 1)
  )
    return;
  const [auction, first, ...rest] = source.bars;
  const previous = rest.at(-1)!.close;
  if (
    auction.high !== auction.low ||
    Math.abs(previous - current.previous_close) > 1e-6
  )
    return;
  // Fold the auction into 09:31 as in minute_detail. It is not a 241st bar.
  step({
    high: Math.max(auction.high!, first.high!),
    low: Math.min(auction.low!, first.low!),
    close: first.close,
  });
  for (const bar of rest)
    step({ high: bar.high!, low: bar.low!, close: bar.close });
  return previous;
}

/** Use exchange dates, not the last N successful reads. Never carry a
 * previous average across the close, or studies across unverified gaps. */
export function minuteWindow(
  tape: TapeData | null,
  mode: MinuteMode,
  end: string,
  span: number,
  sessions = sessionsFor(tape, mode),
  history?: StudyHistory,
  withBoll = false,
): MinuteWindow {
  const keys =
    tape?.minute_dates ??
    [
      ...new Set([
        ...sessions.keys(),
        ...(tape?.m5.rejected ?? []).map((r) => r.date),
        ...(tape?.intraday.rejected ?? []).map((r) => r.date),
        end,
      ]),
    ].sort();
  const visible = keys
    .filter((day) => day <= end && !!tape && day <= tape.as_of)
    .slice(-(mode === "line" ? 5 : mode === 1 ? 1 : 20));
  const calendar =
    mode !== "line" &&
    mode !== 1 &&
    history &&
    tape &&
    validStudyHistory(tape, history)
      ? history.dates.filter((day) => day <= end)
      : visible;
  const dates = visible.slice(-span),
    rows: PlotRow[] = [];
  const missing = dates.filter((d) => !sessions.has(d));
  const step = minuteStudies(withBoll);
  let previous =
      mode === 1 ? seedOneMinute(tape, sessions.get(end), step) : undefined,
    gaps = 0,
    skipped = 0;
  for (const day of calendar) {
    const session = sessions.get(day);
    if (!session) {
      previous = undefined;
      if (dates.includes(day)) gaps++;
      continue;
    }
    const dayRows = rollupMinutes(session, mode);
    if (!dayRows.length) {
      previous = undefined;
      continue;
    }
    const first = dayRows[0];
    const reference = session.previous_close ?? first.open ?? first.close;
    const breakChain =
      previous === undefined ||
      !session.previous_close ||
      Math.abs(session.previous_close - previous) > 1e-6;
    const inView = day >= dates[0];
    const clock = session.missing_times?.length ? clockSlots(1) : null;
    let pos = -1;
    for (const [i, bar] of dayRows.entries()) {
      const start = i === 0;
      const next = clock ? clock.indexOf(bar.time, pos + 1) : i;
      const missed = next - pos - 1;
      // This source reports the closing auction at 15:00 only. Count this
      // actual bar once, with two empty clock positions. Other gaps restart
      // all studies, even when the aggregate happened to reconcile.
      const auction =
        missed === 2 &&
        bar.time === "15:00" &&
        dayRows[i - 1]?.time === "14:57";
      const reset = (start && breakChain) || (missed > 0 && !auction);
      pos = next;
      if (inView) skipped += missed;
      const studies =
        mode === "line"
          ? { studies: null, warmup: 0 }
          : step({ high: bar.high!, low: bar.low!, close: bar.close }, reset);
      if (inView)
        rows.push({
          ...bar,
          ...studies,
          ...(clock || skipped
            ? { slot: rows.length + skipped, gapBefore: missed > 0 }
            : {}),
          date: day,
          reference,
          start,
          reset,
          ...(reset && previous !== undefined ? { referenceBreak: true } : {}),
          missing: start ? gaps : 0,
        });
    }
    previous = dayRows.at(-1)?.close;
    gaps = 0;
  }
  return { rows, dates, missing, sessions };
}

/** Count only bars already revealed by replay. A complete price window may
 * still lack preceding bars, or restart within the window after a break. */
export function studyCoverage(
  rows: PlotRow[],
  visible: number,
  showBoll: boolean,
  showStudies: boolean,
) {
  let studied = 0,
    bandCount = 0;
  const reasons = new Set<string>();
  for (let i = 0; i < visible; i++) {
    const row = rows[i];
    if (row.studies) studied++;
    if (row.boll) bandCount++;
    if (i > 0 && !row.reset) continue;
    if ((!showBoll || row.boll) && (!showStudies || row.studies)) continue;
    if (row.referenceBreak) reasons.add("前收不可比");
    else if (row.missing || i > 0) reasons.add("缺档后重算");
    else reasons.add("图前历史不足");
  }
  return { studied, bandCount, reason: [...reasons].join(" · ") };
}

/** Prefix validation for a quick view; the server is responsible for the
 * complete-day reconciliation and trims later observations before sending. */
export function quickRows(
  date: string,
  points: MinuteBar[],
  series: "intraday" | "m1" | "m5",
  through: string,
  cutoff?: string | null,
  previousClose?: number | null,
  format?: typeof PRICE_TREND | typeof NATIVE_ONE,
): PlotRow[] {
  const line = series === "intraday";
  const slots = clockSlots(series === "m5" ? 5 : 1);
  if (line) slots.unshift("09:30");
  const native = format === NATIVE_ONE;
  const positions: number[] = [];
  if (
    (format !== undefined &&
      !(native && series === "m1") &&
      !(format === PRICE_TREND && line)) ||
    !Array.isArray(points) ||
    !points.length ||
    points.length > slots.length ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    through !== points.at(-1)?.time ||
    (cutoff && through > cutoff) ||
    !points.every((p, i) => {
      if (!validMinute(p, line, format === PRICE_TREND)) return false;
      if (!native) return p.time === slots[i];
      const pos = slots.indexOf(p.time, (positions.at(-1) ?? -1) + 1);
      if (pos < 0 || (!i && pos !== 0)) return false;
      positions.push(pos);
      return true;
    })
  )
    return [];
  let traded = 0,
    totalAmount = 0;
  const reference =
    previousClose && previousClose > 0
      ? previousClose
      : (points[0].open ?? points[0].close);
  return points.map((point, i) => {
    traded += point.volume;
    totalAmount += point.amount;
    return {
      ...point,
      ...(native
        ? {
            slot: positions[i],
            gapBefore: i > 0 && positions[i] > positions[i - 1] + 1,
          }
        : {}),
      date,
      reference,
      traded,
      totalAmount,
      mean: traded ? totalAmount / traded : null,
      start: i === 0,
      reset: i === 0,
      missing: 0,
      studies: null,
      warmup: 0,
    };
  });
}

export function busiest(rows: PlotRow[]) {
  return rows.reduce(
    (peak, bar, i) => (bar.amount > (rows[peak]?.amount ?? 0) ? i : peak),
    -1,
  );
}
