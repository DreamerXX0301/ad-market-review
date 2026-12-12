import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  TriangleAlert,
} from "lucide-react";
import { integer, num } from "../../lib/format";
import type { Review } from "../market/MainlineReview";
import type { ReviewFocusData } from "../market/ReviewFocus";
import ReviewLedger, { type ReviewLedgerData } from "../market/ReviewLedger";
import ReviewRotation, {
  type ReviewRotationData,
} from "../market/ReviewRotation";
import type { ReviewHeightData } from "../market/ReviewHeight";
import { stageLabel } from "./navigation";
import { Change, DataRows, Fold, Note, Seg } from "./Prototype";
import {
  boundDirection,
  currentRisks,
  currentRoles,
  phases,
  within,
} from "./mainlineEvidence";

type Side = "primary" | "challenger";
type Point = NonNullable<Review["point"]>;
type OpenStock = (id: string) => void;
type LedgerItem = NonNullable<ReviewLedgerData["items"]>[number];
type Clue = ReviewRotationData["items"][number];
const verdict = {
  met: "同轮延续",
  not_met: "未达延续条件",
  unknown: "证据不足",
  pending: "待核验",
};
export const when = (
  p: { date: string | null; slot: string },
  today?: string,
) =>
  (p.date === today ? "" : (p.date?.slice(5) || "下一交易日") + " ") +
  stageLabel(p.slot);
export const excess = (n: number) =>
  Number.isFinite(n) ? (n > 0 ? "+" : "") + num(n) + " 个百分点" : "待核";
const count = (n: number | null) => (n == null ? "待核" : integer(n) + " 只");

function Stock({
  id,
  name,
  onStock,
  description,
}: {
  id: string;
  name: string;
  onStock?: OpenStock;
  description?: string;
}) {
  return onStock ? (
    <button
      type="button"
      className="link ink"
      aria-label={description ? name + " · " + description : undefined}
      title={id + " · 查看所选日收盘资料"}
      onClick={() => onStock(id)}
    >
      {name}
      <ArrowUpRight size={12} />
    </button>
  ) : (
    <span>{name}</span>
  );
}

export function ClosePair({
  focus,
  point,
  quotes,
  heights,
  selected,
  select,
  height,
  onStock,
}: {
  focus: ReviewFocusData;
  point: Point;
  quotes?: Review["close_stocks"];
  heights?: ReviewHeightData;
  selected: Side;
  select: (s: Side) => void;
  height: (s: Side) => void;
  onStock?: OpenStock;
}) {
  const prev =
    focus.previous_at &&
    within(focus.previous_at, point) &&
    focus.previous_at.date < point.date
      ? focus.previous
      : null;
  function card(side: Side) {
    const r = focus[side],
      second = side === "challenger",
      label = second ? "挑战者" : "主观察";
    if (!r)
      return (
        <article key={side} className="ml-watch vacant">
          <h3>{label}空缺</h3>
          <p>本档未选出可核验方向。</p>
        </article>
      );
    const prior =
      !second &&
      r.selection === "retained" &&
      prev?.topic.key === r.topic.key &&
      prev.round_id === r.round_id
        ? prev
        : undefined;
    const verified = boundDirection(heights?.[side], r, point.date);
    const roles = currentRoles(r, point),
      risks = currentRisks(r, point),
      risk = risks[0];
    const riskAt =
      r.core_risk_at?.date === point.date && within(r.core_risk_at, point)
        ? r.core_risk_at
        : null;
    const name = label + " · " + r.topic.name;
    const deduction = r.independent_count - r.net_count;
    return (
      <article
        key={side}
        className={"ml-watch " + side + (selected === side ? " selected" : "")}
      >
        <button
          type="button"
          className="ml-pick"
          aria-label={name}
          aria-pressed={selected === side}
          onClick={() => select(side)}
        >
          <span>
            <span className="ml-side">{label} · </span>
            <strong>{r.topic.name}</strong>
          </span>
          <span className="ml-phase">
            {phases[r.phase] || "阶段待核"}
            {r.second_wave && " · 二次启动"}
          </span>
        </button>
        <div className="ml-basics">
          <b>
            {r.selection === "retained"
              ? "昨日首位同轮延续"
              : second
                ? "扣重后响应"
                : "今日首位，延续待核"}
          </b>
          <span>
            <strong>
              {integer(second ? r.net_count : r.independent_count)}
            </strong>{" "}
            只{!second && "独立响应"}
          </span>
        </div>
        <p>
          {second
            ? "独立响应 " +
              count(r.independent_count) +
              "，与主观察重合 " +
              count(deduction) +
              "。"
            : prior && prior.repeated_count != null
              ? "昨日响应 " +
                count(prior.independent_count) +
                "，今天仍有 " +
                count(prior.repeated_count) +
                " 响应。"
              : "可比成员 " + r.coverage.join(" / ") + " 只。"}
          {r.rank != null ? "本档第 " + r.rank + " 位。" : "本档前三外。"}
        </p>
        <div className="ml-reps">
          <span>代表股</span>
          {roles.length
            ? roles.map((s) => (
                <Stock
                  key={s.instrument_id}
                  id={s.instrument_id}
                  name={s.name}
                  onStock={onStock}
                  description={label + "代表股"}
                />
              ))
            : r.role_gap || "本档待核"}
        </div>
        <div className={"ml-caution" + (risk || riskAt ? " flagged" : "")}>
          {(risk || riskAt) && <TriangleAlert size={14} />}
          {risk ? (
            <>
              <Stock
                id={risk.instrument_id}
                name={risk.name}
                onStock={onStock}
                description="跟踪股风险"
              />
              <span>
                {when(risk.at, point.date)} {risk.cause}
              </span>
              {quotes?.[risk.instrument_id]?.change_pct != null && (
                <span>
                  {risk.at.slot !== "close" && "收盘 "}
                  <Change value={quotes[risk.instrument_id].change_pct} />
                </span>
              )}
              {risks.length > 1 && <span>另 {risks.length - 1} 条</span>}
            </>
          ) : riskAt ? (
            when(riskAt, point.date) + " 跟踪股有负反馈"
          ) : r.core_risks ? (
            "本日未留存跟踪股负反馈"
          ) : (
            "跟踪股风险待核"
          )}
        </div>
        <div className="ml-card-foot">
          <span>中位涨幅比市场 {excess(r.median_excess)}</span>
          <button
            className="link"
            type="button"
            onClick={() => height(side)}
            aria-label={label + "成员高度"}
          >
            {verified?.state !== "unknown" && verified?.sealed_count != null
              ? (verified.unknown_count === null ? "≥ " : "") +
                integer(verified.sealed_count) +
                " 只涨停"
              : "成员高度"}
            <ChevronRight size={13} />
          </button>
        </div>
      </article>
    );
  }
  return (
    <>
      <div className="ml-pair" role="group" aria-label="选择观察方向">
        {card("primary")}
        {card("challenger")}
      </div>
      {prev && prev.outcome !== "retained" && (
        <Note
          warm={prev.outcome === "divergence" || prev.outcome === "retreat"}
        >
          昨日首位 {prev.topic.name} · {prev.reason}
          {prev.current_count != null &&
            "。独立响应 " +
              integer(prev.independent_count) +
              " → " +
              count(prev.current_count)}
        </Note>
      )}
    </>
  );
}

function riskText(item: LedgerItem) {
  if (item.risk == null) return null;
  if (!item.risk) return "未见负反馈";
  return (
    item.risk_events
      ?.map(
        (event) =>
          (item.cores.find((c) => c.code === event.code)?.name || event.code) +
          " " +
          stageLabel(event.slot) +
          " " +
          event.cause,
      )
      .join("、") || "有负反馈"
  );
}

export function Yesterday({
  ledger,
  data,
  onStock,
}: {
  ledger?: ReviewLedgerData;
  data: Review;
  onStock?: OpenStock;
}) {
  const items = ledger?.items || [],
    origin = ledger?.origin;
  if (!origin || !items.length)
    return (
      <Note>
        {ledger?.reason || data.ledger?.reason || "没有匹配的昨日判断。"}
      </Note>
    );
  const scored = items.filter(
    (i) => i.outcome === "met" || i.outcome === "not_met",
  );
  const winners = scored.filter((i) => i.outcome === "met");
  const pending = items.length - scored.length;
  const replay = origin.replay || ledger?.today?.replay;
  return (
    <>
      <div className="ml-intro">
        <h2>
          {scored.length
            ? winners.length + " / " + scored.length + " 个可核方向同轮延续"
            : "昨日判断还不能计分"}
          {pending > 0 && " · " + pending + " 个待核"}
        </h2>
        <p>
          {origin.date} 的判断是次日收盘能否延续原轮次。
          {replay
            ? "本次含事后回放，不能当作当时的真实预测。"
            : "按两日留存时点核验。"}
          今天的前三排名和原跟踪股的表现分开看。
        </p>
      </div>
      <DataRows
        caption="昨日判断复核"
        classes="table-pinned ml-ledger"
        heads={[
          "昨日方向",
          "今日核验",
          "昨日响应",
          "今日响应",
          "两日重合",
          "原跟踪股风险",
          "今日前三",
        ]}
        rows={items}
        rowKey={(r) => r.key}
        sortBy={[
          (r) => r.name,
          (r) => verdict[r.outcome],
          (r) => r.original_count,
          (r) => r.next_count,
          (r) => r.retained,
          riskText,
          (r) => (r.shown_next == null ? null : Number(r.shown_next)),
        ]}
        align={{
          0: "left",
          1: "left",
          2: "right",
          3: "right",
          4: "right",
          5: "left",
          6: "center",
        }}
        cells={(i) => [
          <b>{i.name}</b>,
          <div className="ml-lines">
            <b className={i.outcome === "met" ? "ml-met" : ""}>
              {verdict[i.outcome]}
            </b>
            {i.reason && <small>{i.reason}</small>}
          </div>,
          integer(i.original_count),
          integer(i.next_count),
          integer(i.retained),
          <span className={i.risk ? "ml-alert" : ""}>
            {riskText(i) || "待核验"}
          </span>,
          i.shown_next == null ? "待核" : i.shown_next ? "在榜" : "榜外",
        ]}
      />
      <p className="sub">
        响应按独立响应股计，单位为只。两日重合只计原名单今天仍响应的股票。
        {ledger?.reason}
      </p>
      {ledger && (
        <Fold title="逐项对照原判断、反证和名单变化" meta="原始留档">
          <ReviewLedger
            data={ledger}
            quotes={data.close_stocks}
            onStock={onStock}
          />
        </Fold>
      )}
    </>
  );
}

const groups = [
  ["all", "全部"],
  ["weaken", "先后转弱"],
  ["switch", "方向变化"],
  ["response", "前后响应"],
] as const;
type Group = (typeof groups)[number][0];
function groupOf(r: Clue): Group {
  return r.kind === "lag_down" || r.kind === "lag_watch"
    ? "weaken"
    : r.kind === "switch_watch" || r.kind === "return"
      ? "switch"
      : "response";
}
function CluePair({ r, onStock }: { r: Clue; onStock?: OpenStock }) {
  const stock = (s: NonNullable<Clue["stock"]>) => (
    <span>
      <Stock id={s.instrument_id} name={s.name} onStock={onStock} />{" "}
      <small>{when(s.at)}</small>
    </span>
  );
  const join = (a: ReactNode, b: ReactNode) => (
    <>
      {a}
      {a &&
        b &&
        (r.kind === "together" ? <span>与</span> : <ArrowRight size={15} />)}
      {b}
    </>
  );
  return (
    <div className="ml-clue-pair">
      {r.previous_topic
        ? join(
            <strong>{r.previous_topic.topic_name}</strong>,
            <strong>{r.topic_name}</strong>,
          )
        : join(r.original && stock(r.original), r.stock && stock(r.stock))}
    </div>
  );
}

export function Rotation({
  rotation,
  data,
  onStock,
}: {
  rotation?: ReviewRotationData;
  data: Review;
  onStock?: OpenStock;
}) {
  const [group, choose] = useState<Group>("all");
  const point = data.point;
  if (!point || !rotation?.items.length)
    return (
      <Note>
        {rotation?.reason || data.rotation?.reason || "暂无可核验的轮动证据。"}
      </Note>
    );
  if (
    (rotation.previous_date && rotation.previous_date >= point.date) ||
    rotation.items.some((r) =>
      [r.original, r.stock].some((s) => s && !within(s.at, point)),
    )
  )
    return <Note warm>轮动记录与所选收盘时点不一致，暂不展示。</Note>;
  const all = rotation.items;
  const filters = groups.flatMap(([id, name]) => {
    const count =
      id === "all" ? all.length : all.filter((r) => groupOf(r) === id).length;
    return count ? [[id, name + " " + count] as const] : [];
  });
  const shown = group === "all" ? all : all.filter((r) => groupOf(r) === group);
  return (
    <>
      <div className="ml-intro">
        <h2>谁先动，谁跟上，哪里在转弱</h2>
        <p>
          {rotation.previous_date &&
            rotation.previous_date + " 至 " + point.date + " · "}
          根据留档顺序核对。时间先后不能证明带动关系或资金流向。
        </p>
      </div>
      {filters.length > 2 && (
        <Seg
          items={filters}
          value={group}
          label="筛选轮动线索"
          onChange={choose}
          micro
        />
      )}
      <div className="ml-clues">
        {shown.map((r, i) => (
          <article key={r.round_id + r.kind + i} className="ml-clue">
            <div className="ml-clue-top">
              <div>
                <span className={"ml-kind " + groupOf(r)}>{r.label}</span>
                {!r.previous_topic && <strong>{r.topic_name}</strong>}
              </div>
              <CluePair r={r} onStock={onStock} />
            </div>
            <p>{r.evidence}</p>
            <p className="ml-counter">
              <b>反证条件</b> {r.counter}
            </p>
          </article>
        ))}
      </div>
      {rotation.reason && <Note>{rotation.reason}</Note>}
      <Fold title="轮次、观察时点和对照读数" meta="完整证据">
        <ReviewRotation
          data={rotation}
          quotes={data.close_stocks}
          onStock={onStock}
        />
      </Fold>
    </>
  );
}
