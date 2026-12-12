import { isCalendarDate } from "../../components/marketDate";
import type { Point } from "../market/IntradayMainline";
import type { Review } from "../market/MainlineReview";
import type { Position } from "../market/ReviewFocus";
import {
  boundHeight,
  type FrozenTopic,
  type ReviewHeightData,
} from "../market/ReviewHeight";
import { responseLabels } from "../market/mainlineResponse";
import { stages } from "./navigation";
import "./RelatedTags.css";

export type At = Pick<Point, "date" | "slot" | "snapshot_id" | "available_at"> &
  Partial<Pick<Point, "observed_at">>;
export const phases: Record<string, string> = {
  tracking: "已确认",
  diffusion: "扩散",
  acceleration: "加速",
  retreat: "退潮",
  found: "新发现",
  divergence: "分歧待核",
  repair: "修复",
  candidate: "候选",
};
export const samePoint = (a: At, b: At) =>
  a.date === b.date &&
  a.slot === b.slot &&
  a.snapshot_id === b.snapshot_id &&
  (a.observed_at === undefined ||
    b.observed_at === undefined ||
    a.observed_at === b.observed_at) &&
  a.available_at === b.available_at;
const slotIndex = (slot: string) => stages.findIndex((s) => s === slot);
export const clockValue = (p?: Pick<At, "date" | "slot"> | null) =>
  p && isCalendarDate(p.date) && slotIndex(p.slot) > 0
    ? p.date + "-" + String(slotIndex(p.slot)).padStart(2, "0")
    : null;
export function within(p: At | null | undefined, cutoff: At) {
  const at = clockValue(p),
    end = clockValue(cutoff);
  return !!(
    p?.snapshot_id &&
    at &&
    end &&
    p.available_at &&
    cutoff.available_at &&
    Date.parse(p.available_at) <= Date.parse(cutoff.available_at) &&
    (at < end || samePoint(p, cutoff))
  );
}
export function roleText(role: Position["roles"][number]) {
  return (
    (responseLabels[role.role] || "角色待核") +
    (role.replacement_at ? " · 接替跟踪股" : role.core ? " · 跟踪股" : "")
  );
}
export function currentRisks(row: Position, point: At) {
  return (
    row.core_risks?.filter(
      (r) => r.at.date === point.date && within(r.at, point),
    ) ?? []
  );
}
export function currentRoles(row: Position, point: At) {
  return row.roles.filter(
    (r) =>
      within(r.last_at, point) &&
      within(r.role_at, r.last_at) &&
      (!r.replacement_at || within(r.replacement_at, point)) &&
      (!r.early_at || within(r.early_at, point)),
  );
}
export function closeLedger(data: Review) {
  const { ledger, point } = data;
  if (
    !ledger ||
    "unverified" in ledger ||
    !point ||
    ledger.today?.date !== point.date ||
    ledger.today.snapshot_id !== point.snapshot_id ||
    ("observed_at" in ledger.today &&
      ledger.today.observed_at !== point.observed_at) ||
    ("available_at" in ledger.today &&
      ledger.today.available_at !== point.available_at)
  )
    return;
  if (ledger.origin) {
    const prior =
      data.focus && !("unverified" in data.focus)
        ? data.focus.previous_at
        : null;
    if (
      !isCalendarDate(ledger.origin.date) ||
      ledger.origin.date >= point.date ||
      (ledger.origin.available_at != null &&
        !(
          Date.parse(ledger.origin.available_at) <=
          Date.parse(point.available_at)
        )) ||
      (ledger.previous_date ?? prior?.date) !== ledger.origin.date ||
      (prior &&
        (prior.slot !== "close" ||
          // Older close receipts identify the prior close by day and snapshot only.
          (prior.available_at !== undefined && !within(prior, point)) ||
          prior.snapshot_id !== ledger.origin.snapshot_id ||
          prior.date !== ledger.origin.date ||
          (ledger.origin.available_at != null &&
            prior.available_at !== ledger.origin.available_at)))
    )
      return;
  }
  if (ledger.items?.some((r) => r.next_date && r.next_date !== point.date))
    return;
  return ledger;
}

type DirectionHeight = ReviewHeightData["primary"];
export function boundDirection(
  group: DirectionHeight | undefined,
  row: Position | null | undefined,
  day: string,
) {
  const t = group?.topic;
  if (
    !t ||
    !row ||
    group.round_id !== row.round_id ||
    t.key !== row.topic.key ||
    t.kind !== row.topic.kind ||
    t.source !== "fuyao" ||
    t.key !== [t.source, t.kind, row.topic.code].join(":") ||
    !isCalendarDate(t.membership_date) ||
    t.membership_date > day
  )
    return;
  const ref: Position["topic"] & Partial<FrozenTopic> = row.topic;
  if (ref.membership_date && ref.membership_date !== t.membership_date) return;
  if (
    ref.historical_membership != null &&
    ref.historical_membership !== t.historical_membership
  )
    return;
  return group;
}

function validTopic(t: FrozenTopic, day: string) {
  return (
    t?.source === "fuyao" &&
    (t.kind === "industry" || t.kind === "concept") &&
    !!t.code &&
    t.key === [t.source, t.kind, t.code].join(":") &&
    !!t.name?.trim() &&
    isCalendarDate(t.membership_date) &&
    t.membership_date <= day
  );
}
function topicOrder(a: FrozenTopic, b: FrozenTopic) {
  return (
    Number(a.kind !== "industry") - Number(b.kind !== "industry") ||
    a.code.localeCompare(b.code)
  );
}
export function datedTopics(topics: FrozenTopic[] | undefined, day: string) {
  return topics?.filter((t) => validTopic(t, day)).sort(topicOrder) ?? [];
}
export function frozenIndex(
  heights: ReviewHeightData | undefined,
  point: Point,
) {
  const rows = new Map<string, FrozenTopic[]>();
  for (const topic of boundHeight(heights, point)?.frozen_topics ?? []) {
    if (!validTopic(topic, point.date) || !Array.isArray(topic.symbols))
      continue;
    for (const code of new Set(topic.symbols)) {
      const list = rows.get(code) ?? [];
      list.push(topic);
      rows.set(code, list);
    }
  }
  for (const topics of rows.values()) topics.sort(topicOrder);
  return rows;
}
export type Classifications = ReturnType<typeof frozenIndex>;
export const topicKey = (items?: FrozenTopic[]) =>
  items?.map((t) => t.name).join(" · ") || null;

// List every industry, even when it spans more than one line. The disclosure
// retains the exact code, membership date and source for same-name topics.
export function FrozenTags({ items }: { items?: FrozenTopic[] }) {
  if (!items?.length)
    return (
      <span className="related-unknown" title="原档没有可核对的冻结名单">
        归属待核
      </span>
    );
  const industry = items.filter((t) => t.kind === "industry");
  const concepts = items.filter((t) => t.kind === "concept");
  const summary = [
    ...industry,
    ...concepts.slice(0, industry.length > 1 ? 1 : 2),
  ];
  return (
    <details className="related-tags ml-frozen">
      <summary
        className="related-toggle"
        title="核对本档冻结归属及各自的名单日期"
      >
        {!industry.length && <span className="related-unknown">行业待核</span>}
        {summary.map((t) => (
          <span key={t.key} data-relation={t.kind}>
            {t.name}
          </span>
        ))}
        {items.length > summary.length && (
          <span className="related-more">+{items.length - summary.length}</span>
        )}
      </summary>
      <div className="related-detail">
        {items.map((t) => (
          <span key={t.key}>
            <b>{t.kind === "industry" ? "行业" : "概念"}</b> {t.name}
            <small>
              扶摇 · {t.code} ·{" "}
              {t.historical_membership ? "历史成员" : "冻结成员"}{" "}
              {t.membership_date}
            </small>
          </span>
        ))}
      </div>
    </details>
  );
}
