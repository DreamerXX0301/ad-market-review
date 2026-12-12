/** A retrospective, local reading of the published panel. Nothing here is
 * persisted, or used as an entry condition, a predicted return or a signal. */
import type { Row } from "../../lib/api";
import { brokenBoardHistory } from "../market/brokenBoardPresentation";
import { outlookLines, outlookRows } from "../market/marketOutlookPresentation";
import { finite } from "./deskData";
import {
  comparableShare,
  count,
  dated,
  moodInputs,
  near,
  signed,
  uniqueRow,
  type MoodInputs,
} from "./moodData";

const shsz = (scope: unknown) =>
  scope === "沪深已留存可比A股样本" ||
  scope === "沪深已留存可比标的；除权未知剔除";
const band = (v: number) => (v >= 60 ? 1 : v <= 35 ? -1 : 0);
type Direction = -1 | 0 | 1;

/** Keep an explicit slot for every trading day, including duplicates and
 * absent rows. A missing day must not shift a bar or extend a streak. */
export function moodHistory(source: unknown, inputs: MoodInputs) {
  const { day, snapshot, dates, breadth, outlook, calendarValid } = inputs;
  const t = outlook?.temperature;
  const upper =
    count(t?.universe_upper_bound) && t.universe_upper_bound > 0
      ? t.universe_upper_bound
      : null;
  const byDate = new Map<string, Row | null>();
  for (const r of outlookRows(source)) {
    if (dated(r.date) && r.date <= day)
      byDate.set(r.date, byDate.has(r.date) ? null : r);
  }
  return dates.map((date, i) => {
    const raw = byDate.get(date);
    const sameScope =
      raw &&
      raw.source === "fuyao" &&
      shsz(raw.scope) &&
      (raw.snapshot_id == null || raw.snapshot_id === snapshot);
    const r = sameScope ? raw : undefined;
    const valid =
      r && [r.up, r.flat, r.down].every(count) ? r.up + r.flat + r.down : null;
    const consistent =
      r && count(valid) && count(r.unknown) && valid + r.unknown === r.observed;
    const share = consistent ? comparableShare(r) : null;
    // Match market_outlook._bounded_reading and the index chart's ice marker.
    // An observed-only denominator cannot prove sufficient historical coverage.
    const denominator =
      consistent && upper
        ? Math.max(
            upper,
            r.observed + (count(r.missing) ? r.missing : 0),
            count(r.expected_current_universe)
              ? r.expected_current_universe
              : 0,
            count(r.total) ? r.total : 0,
          )
        : null;
    const coverage =
      denominator && share != null ? (valid / denominator) * 100 : null;
    let reason: string | null = null;
    if (raw === undefined) reason = "当日沪深广度缺档";
    else if (!raw) reason = "当日沪深广度重复";
    else if (!sameScope) reason = "沪深广度来源或行情版本不符";
    else if (!consistent) reason = "可比与未知家数之和不符";
    else if (share == null) reason = "没有可比收盘";
    else if (!calendarValid || t?.calendar_valid !== true || !i)
      reason = "严格交易日历或前置日待核";
    else if (byDate.get(dates[i - 1]) === null) reason = "前一交易日广度重复";
    else if (coverage == null || t?.universe_bound_known !== true)
      reason = "沪深样本上界待核";
    else if (coverage < 80) reason = "沪深样本可比率不足 80%";
    else if (
      date === day &&
      (t.evidence_consistent !== true ||
        !shsz(t.scope) ||
        !breadth ||
        !shsz(breadth.scope) ||
        breadth.source !== r.source ||
        ["up", "down", "flat", "unknown", "observed"].some(
          (k) => breadth[k] !== r[k],
        ) ||
        !near(t.value, share) ||
        t.comparable_count !== valid ||
        !finite(t.coverage_pct) ||
        t.coverage_pct < 80 ||
        t.coverage_pct > 100 ||
        !count(t.coverage_denominator_count) ||
        t.coverage_denominator_count < denominator! ||
        !near(t.coverage_pct, (valid / t.coverage_denominator_count) * 100))
    )
      reason = "当日温度、可比范围或家数未能相互核对";
    const ice =
      !reason && share != null && r ? share <= 15 && r.up < 500 : null;
    return {
      date,
      share,
      ice,
      reason,
      valid,
      coverage: date === day && !reason ? (t.coverage_pct as number) : coverage,
      up: share != null && r ? (r.up as number) : null,
      down: share != null && r ? (r.down as number) : null,
      flat: share != null && r ? (r.flat as number) : null,
      unknown: count(r?.unknown) ? (r.unknown as number) : null,
      observed: count(r?.observed) ? (r.observed as number) : null,
    };
  });
}
export type MoodDay = ReturnType<typeof moodHistory>[number];

/** Both windows use the server's strict prior-session receipts. Never
 * manufacture prior readings by walking backwards to the next nonempty row. */
function cycleDays(history: MoodDay[], inputs: MoodInputs) {
  const { day, snapshot, outlook, broken: current, boards } = inputs;
  const watch = outlook?.bottom_watch;
  const observed = watch?.lookback_sessions === 5 ? watch.observations : [];
  const boardRows = brokenBoardHistory(boards?.history, day, snapshot);
  return history.slice(-6).map((row) => {
    const today = row.date === day;
    const prior = uniqueRow(observed, "date", row.date);
    let gap = row.reason;
    if (
      !gap &&
      !today &&
      (!prior ||
        prior.state !== "known" ||
        prior.is_ice !== row.ice ||
        row.share == null ||
        !near(prior.temperature, row.share) ||
        row.coverage == null ||
        !near(prior.coverage_pct, row.coverage))
    ) {
      gap =
        typeof prior?.reason === "string" && prior.reason
          ? prior.reason
          : "严格前五日的广度回执缺失或不符";
    }
    if (
      !gap &&
      today &&
      (outlook?.stage?.status !== "observation" ||
        ![
          "ice",
          "climax",
          "repair",
          "ebb",
          "broad_rise",
          "mixed",
          "divergence",
        ].includes(outlook.stage.code) ||
        (outlook.stage.code === "ice") !== row.ice)
    )
      gap = "当日阶段或冰点依据待核";
    const period = boardRows.find((p) => p.date === row.date);
    const verified =
      period &&
      period.source === "fuyao" &&
      period.scopeKey === "fuyao-a-share-source-pools" &&
      period.rate != null &&
      (!today ||
        (current.rate === period.rate &&
          current.touch === period.touch &&
          current.broken === period.broken &&
          current.scopeKey === period.scopeKey &&
          current.source === period.source));
    return {
      ...row,
      gap,
      rate: verified ? period.rate : null,
      broken: verified ? period.broken : null,
      touch: verified ? period.touch : null,
      boardGap: verified
        ? null
        : period?.reason || "同源炸板池缺档或读数不一致",
    };
  });
}
export type CycleDay = ReturnType<typeof cycleDays>[number];

function movement(values: number[]) {
  const early = (values[0] + values[1] + values[2]) / 3;
  const recent = (values[3] + values[4]) / 2;
  return { early, recent, delta: recent - early };
}

/** Two consecutive sessions are needed for persistence. A large one-day
 * reversal can be the official daily label without proving a five-day trend. */
function breadthPath(rows: CycleDay[]) {
  if (rows.length !== 5 || rows.some((r) => r.gap || r.share == null))
    return null;
  const v = rows.map((r) => r.share!);
  const means = movement(v);
  const bands = v.map(band);
  const flips = bands.filter((b, i) => i && b * bands[i - 1] === -1).length;
  const iceCount = rows.filter((r) => r.ice).length;
  const result = (label: string, direction: Direction, reason: string) => ({
    label,
    direction,
    reason,
    flips,
    iceCount,
    ...means,
  });
  if (rows[4].ice && rows[3].ice)
    return result("连续冰点", -1, "最近两日均符合沪深冰点条件");
  if (rows[4].ice && iceCount > 1)
    return result("再现冰点", -1, "五日内已出现 " + iceCount + " 次冰点");
  if (flips >= 2)
    return result("宽幅震荡", 0, "高低区间相邻切换 " + flips + " 次");
  if (bands[3] === 1 && bands[4] === 1 && bands.slice(0, 3).includes(1))
    return result("高位延续", 1, "五日内至少三日达 60，含最近两日");
  if (bands[3] === -1 && bands[4] === -1 && bands.slice(0, 3).includes(-1))
    return result("低位延续", -1, "五日内至少三日不高于 35，含最近两日");
  const shift = "近两日均温较前三日 " + signed(means.delta) + " 点";
  if (means.delta >= 15 && Math.min(v[3], v[4]) > Math.max(35, means.early))
    return result(means.early <= 35 ? "低位修复" : "广度回升", 1, shift);
  if (means.delta <= -15 && Math.max(v[3], v[4]) < Math.min(60, means.early))
    return result(means.early >= 60 ? "高位降温" : "广度回落", -1, shift);
  return result("方向未定", 0, "未形成连续强弱或明确转变");
}

/** Equal weight per session, not pooled securities. A lower broken rate
 * indicates better sealing within those source pools only. */
function boardPath(rows: CycleDay[]) {
  if (rows.length !== 5 || rows.some((r) => r.rate == null)) return null;
  const means = movement(rows.map((r) => r.rate!));
  const direction: Direction =
    means.delta <= -5 ? 1 : means.delta >= 5 ? -1 : 0;
  return {
    ...means,
    direction,
    label:
      direction === 1
        ? "封板改善"
        : direction === -1
          ? "封板转弱"
          : "封板变化小",
  };
}

function windowReading(rows: CycleDay[]) {
  return { rows, path: breadthPath(rows), boards: boardPath(rows) };
}
type Reading = ReturnType<typeof windowReading>;

function checkEvidence(
  { path, boards, rows }: Reading,
  inputs: MoodInputs,
  delta: number | null,
) {
  const { indices, indexAxis, shortAxis, turnover, outlook } = inputs;
  const gaps: string[] = [],
    conflicts: string[] = [];
  const addGap = (s: string) => gaps.push(s);
  if (rows.length < 5) addGap("留存交易日不足 5 日");
  for (const r of rows) if (r.gap) addGap(r.date + " " + r.gap);
  if (!boards) {
    const missing = rows.filter((r) => r.boardGap).map((r) => r.date.slice(5));
    addGap(
      "五日同源炸板率未齐" +
        (missing.length ? "（" + missing.join("、") + "）" : ""),
    );
  }
  const indexState = indexAxis?.state;
  const shortState = shortAxis?.state;
  const known = (v: unknown) => v === "strong" || v === "weak" || v === "mixed";
  if (!known(indexState)) addGap("四指数严格窗口待核");
  if (!known(shortState)) addGap("昨板价格反馈待核");
  if (turnover.delta == null) addGap("相邻成交额不可比");
  const sign = (s: unknown) => (s === "strong" ? 1 : s === "weak" ? -1 : 0);
  const ix = sign(indexState),
    st = sign(shortState);
  const falling = indices.every((r) => r.today != null && r.today < 0);
  const rising = indices.every((r) => r.today != null && r.today > 0);
  if (st === 1 && falling) conflicts.push("四指数当日均跌，昨板反馈偏强");
  else if (st === -1 && rising) conflicts.push("四指数当日均涨，昨板反馈偏弱");
  else if (st === 1 && delta != null && delta <= -15)
    conflicts.push("广度明显降温，昨板反馈偏强");
  else if (st === -1 && delta != null && delta >= 15)
    conflicts.push("广度明显回升，昨板反馈偏弱");
  if (path?.direction && boards && path.direction * boards.direction < 0)
    conflicts.push("五日广度与封板变化方向相反");
  if (path?.direction && ix * path.direction < 0)
    conflicts.push("五日广度与指数中期方向相反");
  if (path?.direction && st * path.direction < 0)
    conflicts.push("五日广度与昨板反馈方向相反");
  if (boards?.direction && ix * boards.direction < 0)
    conflicts.push("封板变化与指数中期方向相反");
  if (boards?.direction && st * boards.direction < 0)
    conflicts.push("封板变化与昨板反馈方向相反");
  if (ix * st < 0) conflicts.push("指数中期与昨板反馈方向相反");
  conflicts.push(...outlookLines(outlook?.stage?.conflicts));
  const corroborated =
    path?.direction &&
    path.direction === boards?.direction &&
    ix === path.direction &&
    st === path.direction;
  const status = !path
    ? "待核验"
    : conflicts.length
      ? "证据分歧"
      : gaps.length
        ? "证据有限"
        : corroborated
          ? "多项同向"
          : "方向未齐";
  return { status, gaps, conflicts };
}

export function moodReport(data: Row, day: string, dates: string[]) {
  const inputs = moodInputs(data, day, dates);
  if (!inputs) return null;
  const history = moodHistory(data.history, inputs);
  const days = cycleDays(history, inputs);
  const today = days[days.length - 1],
    prior = days.at(-2);
  const t = inputs.outlook?.temperature;
  const adjacent =
    !today.reason &&
    today.share != null &&
    prior &&
    !prior.reason &&
    prior.share != null &&
    t?.previous_date === prior.date &&
    near(t.previous_value, prior.share) &&
    near(t.delta, today.share - prior.share);
  const delta = adjacent ? (t.delta as number) : null;
  const change =
    adjacent && count(today.up) && count(prior.up) ? today.up - prior.up : null;
  const daily = inputs.outlook?.stage;
  const stage =
    !today.gap && (adjacent || !["repair", "ebb"].includes(daily?.code))
      ? (daily as Row)
      : null;
  const previous = windowReading(days.slice(0, -1));
  const current = windowReading(
    days
      .slice(-5)
      .map((r) =>
        r === today && !adjacent && !today.gap && prior && !prior.gap
          ? { ...r, gap: "相邻广度变化未核对" }
          : r,
      ),
  );
  const evidence = checkEvidence(current, inputs, delta);
  const boardDelta =
    today.rate != null && prior?.rate != null ? today.rate - prior.rate : null;
  return {
    ...inputs,
    history,
    days,
    today,
    prior,
    delta,
    change,
    stage,
    current,
    previousWindow: previous,
    evidence,
    boardDelta,
  };
}
export type MoodReport = NonNullable<ReturnType<typeof moodReport>>;
