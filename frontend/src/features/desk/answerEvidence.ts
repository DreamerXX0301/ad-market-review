/** A chart is a projection of one archived reply, never a second market query. */
import type { AIItem, AIMessage } from "../ai/aiTypes";
import { stages, stageLabel } from "./navigation";
import { answerReview, localFactToken } from "../ai/aiState";

export const benchmark = [
  ["000001.SH", "上证指数", "上证"],
  ["399001.SZ", "深证成指", "深成"],
  ["399006.SZ", "创业板指", "创业板"],
  ["000688.SH", "科创50", "科创50"],
] as const;
export const measures = ["涨跌家数", "指数走势", "成交额"] as const;
export type Measure = 0 | 1 | 2;
const slots: string[] = stages.filter((x) => /^\d{4}$/.test(x));
const count = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const amount = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;
const day = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export const records = (v: unknown): AIItem[] =>
  Array.isArray(v)
    ? v.filter(
        (x): x is AIItem => !!x && typeof x === "object" && !Array.isArray(x),
      )
    : [];
const validStamp = (
  stamp: unknown,
  date: string,
  slot: string,
): stamp is string =>
  typeof stamp === "string" &&
  stamp.startsWith(date + "T") &&
  /^.{11}(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?\+08:00$/.test(stamp) &&
  stamp.slice(11, 16) >= stageLabel(slot);
const canonicalTime = (t: string) =>
  t.slice(0, 19) + t.slice(19, -6).slice(1).padEnd(6, "0");

function readFrame(d: AIItem, date: string, time: string, binding: string) {
  const b = d.breadth;
  const breadth =
    b &&
    count(b.up) &&
    count(b.down) &&
    count(b.flat) &&
    count(b.valid) &&
    b.valid > 0 &&
    b.up + b.down + b.flat === b.valid &&
    (b.observed == null || (count(b.observed) && b.observed >= b.valid))
      ? {
          up: Number(b.up),
          down: Number(b.down),
          flat: Number(b.flat),
          valid: Number(b.valid),
        }
      : null;
  const t = d.turnover;
  const turnover =
    t && amount(t.amount) && count(t.valid) && t.valid > 0
      ? { yuan: Number(t.amount), valid: Number(t.valid) }
      : null;
  const c = t?.amount_comparison;
  const comparison =
    c &&
    turnover &&
    amount(c.comparison_amount) &&
    amount(c.previous_amount) &&
    count(c.comparable_count) &&
    c.comparable_count > 0 &&
    c.comparable_count <= turnover.valid &&
    c.comparison_amount <= turnover.yuan + 0.01 &&
    day(c.previous_date) &&
    c.previous_date < date &&
    Number.isFinite(c.change_from_previous) &&
    Math.abs(c.comparison_amount - c.previous_amount - c.change_from_previous) <
      0.01
      ? {
          n: Number(c.comparable_count),
          today: Number(c.comparison_amount),
          yesterday: Number(c.previous_amount),
          previousDate: String(c.previous_date),
          delta: Number(c.change_from_previous),
        }
      : null;
  const entries = records(d.indices);
  const indices = benchmark.map(([code]) => {
    const rows = entries.filter((r) => r.instrument_id === code);
    const v = rows[0];
    return rows.length === 1 &&
      Number.isFinite(v.change_pct) &&
      (!v.date || v.date === date)
      ? Number(v.change_pct)
      : null;
  });
  return {
    breadth,
    turnover,
    comparison,
    indices,
    time,
    binding,
    partial: d.snapshot_quality !== "complete",
  };
}
type Frame = ReturnType<typeof readFrame>;
export interface Point {
  slot: string;
  label: string;
  frame: Frame | null;
  reason: string;
}
export interface Series {
  date: string;
  target: string;
  points: Point[];
  available: number;
}

export function replySeries(message: AIMessage): Series | null {
  if (
    message.role !== "assistant" ||
    message.state !== "completed" ||
    message.partial
  )
    return null;
  const src = message.source_context,
    a = src?.page_anchor,
    bound = a?.observation;
  const date = a?.as_of,
    target = a?.market_stage;
  const end = slots.indexOf(target);
  if (
    !day(date) ||
    end < 0 ||
    a?.kind !== "market" ||
    a.news_context ||
    a.index_id ||
    a.instrument_id ||
    bound?.through !== date ||
    bound.stage !== target ||
    !validStamp(bound.cutoff_at, date, target)
  )
    return null;
  const cutoff = canonicalTime(bound.cutoff_at);
  const seen = new Map<string, Frame | null>(),
    gaps = new Set<string>();
  for (const tool of records(src?.tool_results)) {
    if (tool.tool_name !== "read_intraday_data" || tool.date !== date) continue;
    for (const gap of records(tool.gaps))
      if (gap.date === date && gap.state === "not_collected")
        gaps.add(gap.capability);
    if (tool.ok !== true || !["available", "partial"].includes(tool.state))
      continue;
    for (const row of records(tool.evidence)) {
      const key =
        typeof row.kind === "string" && /^intraday:\d{4}$/.test(row.kind)
          ? row.kind.slice(9)
          : "";
      const i = slots.indexOf(key);
      if (i < 0 || i > end || row.dates?.trade_date !== date || !row.data)
        continue;
      const requested = tool.proof?.slot;
      if (requested !== "all" && requested !== key) continue;
      const time = row.dates.collected_end_at;
      if (
        !validStamp(time, date, key) ||
        canonicalTime(time) > cutoff ||
        (i === end && canonicalTime(time) !== cutoff)
      )
        continue;
      const b = tool.source_bindings?.[key];
      if (
        typeof b?.snapshot_id !== "string" ||
        !b.snapshot_id.trim() ||
        typeof b.content_sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(b.content_sha256)
      )
        continue;
      const frame = readFrame(
        row.data,
        date,
        time,
        b.snapshot_id + "/" + b.content_sha256,
      );
      if (
        !frame.breadth &&
        !frame.turnover &&
        !frame.indices.some((x) => x != null)
      )
        continue;
      const prior = seen.get(key);
      if (
        prior === null ||
        (prior && JSON.stringify(prior) !== JSON.stringify(frame))
      )
        seen.set(key, null);
      else seen.set(key, frame);
    }
  }
  const points = slots.slice(0, end + 1).map((slot) => {
    const absent = gaps.has("intraday:" + slot);
    const frame = seen.get(slot);
    const conflict = frame === null || !!(frame && absent);
    return {
      slot,
      label: stageLabel(slot),
      frame: conflict ? null : (frame ?? null),
      reason: conflict
        ? "同档资料不一致"
        : absent
          ? "缺档"
          : frame
            ? ""
            : "本轮未收录",
    };
  });
  if (!points.at(-1)?.frame) return null;
  return {
    date,
    target,
    points,
    available: points.filter((x) => x.frame).length,
  };
}

export const integer = (n: number) => n.toLocaleString("zh-CN");
export const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2);
export const yi = (n: number) =>
  (n / 1e8).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export const deltaY = (n: number) => (n > 0 ? "+" : "") + yi(n);
export function numbersAt(p: Point, tab: Measure): (number | null)[] {
  const f = p.frame;
  if (tab === 1) return f?.indices ?? benchmark.map(() => null);
  if (tab === 2) return [f?.turnover ? f.turnover.yuan / 1e8 : null];
  return [f?.breadth?.up ?? null, f?.breadth?.down ?? null];
}
// Conflicting identifiers must never turn a model's free text into a trusted link.
export function factList(m: AIMessage) {
  const facts = records(answerReview(m).facts).filter(
    (f) => typeof f.id === "string" && /^F\d{1,5}$/.test(f.id),
  );
  const seen = new Set<string>(),
    repeated = new Set<string>();
  for (const row of facts) {
    if (seen.has(row.id)) repeated.add(row.id);
    seen.add(row.id);
  }
  return facts.filter((row) => !repeated.has(row.id));
}
export function linkedIds(token: string, known: Set<string>): string[] {
  const bracket = "〔【[".indexOf(token[0]);
  if (bracket < 0 || token.at(-1) !== "〕】]"[bracket]) return [];
  const match = localFactToken.exec(token);
  if (!match || match[0] !== token || !known.has(match[1])) return [];
  if (match[3]) {
    const ids = [match[1], ...(match[3].match(/F\d{1,5}/g) ?? [])];
    return new Set(ids).size === ids.length && ids.every((id) => known.has(id))
      ? ids
      : [];
  }
  if (!match[2]) return [match[1]];
  const a = Number(match[1].slice(1)),
    b = Number(match[2].slice(1));
  if (b < a || b - a > 80 || !known.has(match[2])) return [];
  const ids = Array.from(
    { length: b - a + 1 },
    (_, n) => "F" + String(a + n).padStart(match[1].length - 1, "0"),
  );
  return ids.at(-1) === match[2] && ids.every((id) => known.has(id)) ? ids : [];
}
export type EvidenceTarget = {
  messageId: string;
  tab?: Measure;
  slot?: string;
  ids?: string[];
};
