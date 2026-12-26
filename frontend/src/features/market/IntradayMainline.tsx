import { inDesk } from "../desk/navigation";
import DeskRound from "../desk/DeskRound";
import { exits, changes, stages, riskLabels } from "./mainlineLabels";
import { mainlineHref as eventHref } from "./mainlineRoute";
import { Modal } from "../../components/UI";
import { sameDayReviewClose } from "../../components/intradayChartNavigation";
import { readObservationSlot, linkKeys, slotPattern } from "./reviewNavigation";
export { readObservationSlot } from "./reviewNavigation";
import type { ThemeData } from "./ReviewThemes";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type Ref,
} from "react";
import {
  Activity,
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ChartNoAxesCombined,
  ChevronDown,
  Clock3,
  Database,
  History,
  Layers3,
  ListTree,
  UsersRound,
} from "lucide-react";
import SealedBoardBadge from "../../components/SealedBoardBadge";
import { useApi, usePageActive } from "../../lib/api";
import { noonReadingScrollOwner } from "./noonReadingScroll";
import { useMainlineNotices } from "./useMainlineNotices";
import MainlineReview from "./MainlineReview";
import IntradayReview from "./IntradayReview";
import type { ReviewFocusData } from "./ReviewFocus";
import {
  BoardCheck,
  type BoardStructure,
  type ReviewHeightData,
} from "./ReviewHeight";
import { responseLabels } from "./mainlineResponse";
import type { CloseStocks } from "./ReviewStock";
import "./IntradayMainline.css";
import "./MainlineDirection.css";

export type Point = {
  date: string;
  slot: string;
  snapshot_id: string;
  observed_at: string | null;
  available_at: string | null;
};

type Topic = {
  key: string;
  code: string;
  name: string;
  kind: string;
  source: string;
  membership_date: string;
  historical_membership: boolean;
};

type Stock = {
  instrument_id: string;
  name: string;
  role: string;
  first_at: Point;
  last_at: Point;
  change_pct?: number | null;
  board?: { state: "sealed"; count: number | null } | null;
  same_slot_ratio: number;
  amount?: number | null;
  independent?: boolean;
  under_review?: string;
  risk_date?: string;
  affiliations?: Topic[];
  proofs?: { role: string; at: Point; same_slot_ratio?: number }[];
};

type Change = {
  type: string;
  at: Point;
  instrument_id?: string;
  previous?: string;
  reason?: string;
  first_weak_close?: string;
  evidence?: {
    reason?: string;
    dates?: string[];
    ma10?: number;
    price?: number;
    breadth_excess?: number;
    median_excess?: number;
    independent?: string[];
    change_pct?: number | null;
    market_excess_pct?: number | null;
    same_slot_ratio?: number | null;
  };
};

type Scope = { date: string; slot: string; snapshotId: string };
type Direction = {
  started_at?: Point | null;
  topic: Topic;
  round_id: string;
  phase: string;
  status: string;
  second_wave: boolean;
  last_change: Change | null;
  frame_milestone?: Change | null;
  early_event?: "found" | "confirmed" | null;
  confirmed_at: Point | null;
  last_evidence: Point;
  review: boolean;
  reason?: string;
  observation?: {
    at?: Point;
    coverage: [number, number];
    rising: number;
    breadth_excess: number;
    median_excess: number;
    independent: string[];
    sealed_count?: number | null;
    overlap_with: string | null;
  };
  representatives: Stock[];
  next_check?: { date: string | null; slot: string; reason: string };
  exit_reason?: string;
  tracking?: {
    changes: Change[];
    continuation: { at: Point; independent_count: number } | null;
    early_events: DayEvent[];
  };
};

export type DirectionIdentity = Pick<Direction, "topic" | "round_id">;
type SlotChange = {
  independent_count: { previous: number; current: number };
  median_excess: { previous: number; current: number };
};
type SlotComparison = {
  state: "available" | "opening" | "unavailable";
  point: Point | null;
  rows: (DirectionIdentity & {
    was_priority: boolean;
    is_priority: boolean;
    change: SlotChange | null;
  })[];
};
type TrackingRisk = DirectionIdentity & {
  event: Change | null;
  withdrawn: boolean;
  independent_count: number | null;
};
type RelatedSource = {
  primary: DirectionIdentity;
  secondary: DirectionIdentity;
  shared_count: number;
  primary_support: number;
  secondary_support: number;
  secondary_independent: number;
  secondary_remainder: number;
  membership_overlap: [number, number, number];
};

type ActivityEvidence = DirectionIdentity & {
  at: Point;
  earlier: Point;
  earlier_round_id?: string;
  independent_count: number;
  sealed_count?: number | null;
  related?: DirectionIdentity[];
};

type Activity = {
  state: "available" | "pending" | "unknown";
  active_count: number;
  representative_ids?: string[];
  items: {
    id: string;
    first: ActivityEvidence;
    latest: ActivityEvidence;
    first_repeat: boolean;
    comparison?: { breadth_excess: number; median_excess: number };
  }[];
};

export type Overview = {
  height?: ReviewHeightData;
  themes?: ThemeData;
  focus?: ReviewFocusData;
  slot_stocks?: CloseStocks;
  date: string;
  requested_slot?: string;
  requested_snapshot_id?: string;
  point?: Point;
  state: string;
  reason?: string;
  coverage?: {
    topics_scanned: number;
    topics_comparable: number;
    comparable_count: number;
    quote_count?: number;
    market_declared: number;
    same_slot_count: number;
  };
  items: Direction[];
  singles: Pick<Stock, "instrument_id" | "name" | "change_pct">[];
  replay?: boolean;
  risks?: TrackingRisk[];
  risk_count?: number;
  related_sources?: RelatedSource[];
  activity?: Activity;
  comparison?: SlotComparison;
};

export type Detail = {
  point: Point;
  evidence_point: Point;
  topic_sealed_count?: number | null;
  board_structure?: BoardStructure | null;
  previous_stage:
    | (Pick<Direction, "phase" | "status" | "second_wave"> & { at: Point })
    | null;
  direction: Direction;
  round: {
    core?: string[];
    started_at: Point;
    first_candidate: Point;
    confirmed_at: Point | null;
    diffused_at: Point | null;
    accelerated_at: Point | null;
    last_evidence: Point;
    exit_at: Point | null;
    exit_reason: string | null;
    previous_round_id: string | null;
  };
  rounds: { id: string; last_date: string }[];
  source?: {
    membership_generation: string;
    previous_close_known_at: string;
    same_slot: { date: string; slot: string } | null;
  };
  continuation?: { at: Point; independent_count: number } | null;
  page: number;
  event_page: number;
  members: Stock[];
  member_count: number;
  member_total: number;
  q: string;
  member_filter: string;
  sort_by: string;
  event_filter: string;
  event_names: Record<string, string>;
  member_limit: number;
  events: Change[];
  event_slot_count: number;
  event_slot_limit: number;
};

type OpenStock = (symbol: string, point: Point) => void;

function timeLabel(value?: string | null) {
  return value ? value.replace("T", " ").slice(0, 19) : "待核";
}

function slotLabel(slot: string) {
  if (slot === "close") return "正式收盘";
  if (slot === "noon") return "午间";
  return /^\d{4}$/.test(slot) ? `${slot.slice(0, 2)}:${slot.slice(2)}` : slot;
}

function stageLabel(
  direction: Pick<Direction, "status" | "second_wave" | "phase">,
) {
  if (direction.status === "expired") return "跟踪到期";
  return `${direction.second_wave && direction.phase !== "retreat" ? "二波 · " : ""}${stages[direction.phase] || direction.phase}`;
}

function pointAt(point?: Point | null, date?: string) {
  return point
    ? `${point.date === date ? "" : point.date + " "}${slotLabel(point.slot)} · ${point.available_at ? point.available_at.slice(11, 19) + " 可知" : "时间待核"}`
    : "待核";
}

function eventSlot(point: Point, scope: Scope) {
  const label = point.slot === "close" ? "收盘" : slotLabel(point.slot);
  return `${point.date === scope.date ? "" : point.date.slice(5) + " "}${label}`;
}

function changeText(change: Change) {
  const name = changes[change.type] || change.type;
  const risk = change.evidence?.reason && riskLabels[change.evidence.reason];
  return [
    name,
    change.instrument_id,
    risk,
    change.reason && exits[change.reason],
  ]
    .filter(Boolean)
    .join(" · ");
}

function recentChangeText(change: Change) {
  const risk = change.evidence?.reason && riskLabels[change.evidence.reason];
  return risk && change.instrument_id && change.type === "leader_risk"
    ? `${change.instrument_id} ${risk}`
    : changeText(change);
}

function scopedQuery(scope: Scope) {
  return { date: scope.date, slot: scope.slot, snapshot_id: scope.snapshotId };
}

function inScope(point: Point | undefined, scope: Scope) {
  return (
    point?.date === scope.date &&
    point.slot === scope.slot &&
    point.snapshot_id === scope.snapshotId
  );
}

type DayEventKind = "found" | "confirmed";
type DayEvent = {
  type: DayEventKind;
  topic: Topic;
  round_id: string;
  at: Point;
  independent_count: number;
};
type DayRead = {
  date: string;
  slot: string;
  snapshot_id: string | null;
  point: Point | null;
  cutoff_at: string;
  coverage: "none" | "partial" | "complete";
  checked_slots: string[];
  missing_slots: string[];
  partial_slots: string[];
  unavailable_slots: string[];
  items: DayEvent[];
};
export type EventLink = Scope & {
  topic: string;
  round: string;
  kind: DayEventKind | "evidence";
};
type BoardAction = (code: string, origin: HTMLButtonElement) => void;
type EventAction = (
  event: MouseEvent<HTMLAnchorElement>,
  item: Parameters<typeof eventLink>[0],
  from: "priority" | "day" | "activity",
) => void;
type FrameSelection = { slot?: string; snapshotId?: string };
type Mode = "priority" | "all" | "early" | "day";
type ArchiveSearch = {
  input: string;
  term: string;
};
type ActivityReturn = {
  date: string;
  hash: string;
  slot: string;
  href: string;
  row: string;
  expanded: string[];
  offset: number;
};

function activityHistory() {
  return window.history.state?.mainlineActivity as
    (ActivityReturn & { entry: "origin" | "evidence" }) | undefined;
}

export function readMainlineActivityReturn(date: string) {
  const state = activityHistory();
  return state?.entry === "origin" &&
    state.date === date &&
    state.hash === window.location.hash
    ? state
    : null;
}

const eventLabels = { found: "新发现", confirmed: "首次确认" };
export function readMainlineLink(
  date: string,
  hash = window.location.hash,
): EventLink | null {
  const [route, query] = hash.split("?");
  if (route !== "#intraday") return null;
  const args = new URLSearchParams(query);
  const [day, slot, snapshotId, topic, round, kind] = linkKeys.map((key) =>
    args.get(key),
  );
  if (
    day !== date ||
    !slot ||
    !slotPattern.test(slot) ||
    !snapshotId ||
    snapshotId.length > 128 ||
    !topic ||
    topic.length > 96 ||
    !round ||
    round.length > 32 ||
    (kind !== "found" && kind !== "confirmed" && kind !== "evidence")
  )
    return null;
  return { date, slot, snapshotId, topic, round, kind };
}

function eventLink(event: {
  topic: Pick<Topic, "key" | "name">;
  round_id: string;
  at: Point;
  type?: DayEventKind;
}): EventLink {
  return {
    date: event.at.date,
    slot: event.at.slot,
    snapshotId: event.at.snapshot_id,
    topic: event.topic.key,
    round: event.round_id,
    kind: event.type ?? "evidence",
  };
}

function clearMainlineLink(date: string) {
  if (!readMainlineLink(date)) return;
  const args = new URLSearchParams(window.location.hash.split("?")[1]);
  linkKeys.forEach((key) => args.delete(key));
  window.history.replaceState(window.history.state, "", `#intraday?${args}`);
}

function eventKey(event: DayEvent) {
  return `${event.topic.key}:${event.round_id}:${event.type}:${event.at.snapshot_id}`;
}

function signed(value: number, digits = 2) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
}

function Phase({
  direction,
}: {
  direction: Pick<Direction, "phase" | "status" | "second_wave">;
}) {
  const label = stageLabel(direction);
  return (
    <span
      className="mainline-phase"
      data-phase={
        direction.status !== "open"
          ? "closed"
          : direction.second_wave
            ? "second-wave"
            : direction.phase
      }
    >
      {label}
    </span>
  );
}

function Pager({
  page,
  size,
  total,
  onPage,
  label,
}: {
  page: number;
  size: number;
  total: number;
  onPage: (page: number) => void;
  label: string;
}) {
  if (total <= size && page === 1) return null;
  return (
    <div
      className="mainline-controls mainline-pager"
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        className="btn small"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        上一页
      </button>
      <span>
        第 {page} / {Math.max(1, Math.ceil(total / size))} 页
      </span>
      <button
        type="button"
        className="btn small"
        disabled={page * size >= total}
        onClick={() => onPage(page + 1)}
      >
        下一页
      </button>
    </div>
  );
}

function Search({
  label,
  text,
  onText,
  onSubmit,
}: {
  label: string;
  text: string;
  onText: (text: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="mainline-controls mainline-search"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label>
        {label}
        <input
          value={text}
          placeholder="题材名称或代码"
          maxLength={80}
          onChange={(event) => onText(event.target.value)}
        />
      </label>
      <button type="submit" className="btn small">
        搜索
      </button>
    </form>
  );
}

function ReadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <p className="mainline-alert" role="status">
      {error}{" "}
      <button type="button" className="btn small" onClick={retry}>
        重试
      </button>
    </p>
  );
}

function StockButton({
  stock,
  point,
  selected,
  onStock,
}: {
  stock: Pick<Stock, "instrument_id" | "name">;
  point: Point;
  selected?: Point | null;
  onStock?: OpenStock;
}) {
  const closing = sameDayReviewClose(point, selected);
  const primary = closing ?? point;
  const title =
    stock.name +
    " · " +
    primary.date +
    " " +
    slotLabel(primary.slot) +
    (primary.slot === "close" ? " K 线" : " 回放");
  return onStock ? (
    <>
      <button
        className="mainline-stock"
        type="button"
        title={title}
        aria-label={title}
        onClick={() => onStock(stock.instrument_id, primary)}
      >
        {stock.name}
        <ArrowUpRight size={12} aria-hidden="true" />
      </button>
      {closing && (
        <button
          className="mainline-proof-replay"
          type="button"
          aria-label={
            stock.name +
            " · " +
            point.date +
            " " +
            slotLabel(point.slot) +
            " 回放"
          }
          onClick={() => onStock(stock.instrument_id, point)}
        >
          {slotLabel(point.slot)} 回放
        </button>
      )}
    </>
  ) : (
    <span>{stock.name}</span>
  );
}

function PriceChange({ value }: { value?: number | null }) {
  if (typeof value !== "number" || !Number.isFinite(value))
    return <span className="muted">待核</span>;
  return (
    <span
      className="mainline-number"
      data-price={value > 0 ? "up" : value < 0 ? "down" : "flat"}
    >
      {signed(value)}%
    </span>
  );
}

function StockChange({
  stock,
}: {
  stock: Pick<Stock, "change_pct" | "board">;
}) {
  return (
    <span className="mainline-stock-change">
      <PriceChange value={stock.change_pct} />
      {stock.board?.state === "sealed" && (
        <SealedBoardBadge count={stock.board.count} />
      )}
    </span>
  );
}

function Representatives({
  stocks,
  date,
  selected,
  onStock,
  limit = 3,
  showRole = false,
  scope,
}: {
  stocks: Stock[];
  date: string;
  selected?: Point | null;
  onStock?: OpenStock;
  limit?: number;
  showRole?: boolean;
  scope?: Scope;
}) {
  if (!stocks.length) return <span className="muted">暂无</span>;
  return (
    <ul className="mainline-representatives">
      {stocks.slice(0, limit).map((stock) => (
        <li key={stock.instrument_id}>
          <StockButton
            stock={stock}
            point={stock.last_at}
            selected={selected}
            onStock={onStock}
          />
          {stock.independent === false && <small>共享</small>}
          <StockChange stock={stock} />
          {showRole && (
            <small>
              {responseLabels[stock.role]}
              {(!scope || !inScope(stock.last_at, scope)) &&
                ` · ${pointAt(stock.last_at, date)}`}
            </small>
          )}
          {!showRole && stock.last_at.date !== date && (
            <small>{stock.last_at.date.slice(5)}</small>
          )}
        </li>
      ))}
    </ul>
  );
}

function nextCheck(row: Direction, date: string, withReason = false) {
  if (row.status !== "open")
    return exits[row.exit_reason || ""] || "本轮已结束";
  if (!row.next_check) return "等待核验";
  const { date: nextDate, slot, reason } = row.next_check;
  const when =
    nextDate === date
      ? slotLabel(slot)
      : `${nextDate || "下一已核交易日"} ${slotLabel(slot)}`;
  return withReason ? `${when} · ${reason}` : when;
}

function sealedCount(count?: number | null) {
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? count
    : null;
}

function sealedCountText(count?: number | null) {
  const known = sealedCount(count);
  return known === null ? "封板数待核" : `封板 ${known} 只`;
}

function ObservationFact({
  observation,
}: {
  observation: Direction["observation"];
}) {
  if (!observation) return <span className="muted">本档暂无可比证据</span>;
  return (
    <span className="mainline-number">
      {observation.independent.length} 只独立响应 · 独立
      {sealedCountText(observation.sealed_count)} ·{" "}
      {observation.coverage.join("/")} 只可比
    </span>
  );
}

function Excess({ value, digits }: { value: number; digits?: number }) {
  return (
    <span
      className="mainline-number"
      data-price={value > 0 ? "up" : value < 0 ? "down" : "flat"}
    >
      {signed(value, digits)}
    </span>
  );
}

function DirectionStats({
  detail,
  historical,
}: {
  detail: Detail;
  historical: boolean;
}) {
  const { observation, reason } = detail.direction;
  const structure = historical ? null : detail.board_structure;
  const sealed = sealedCount(structure?.sealed ?? detail.topic_sealed_count);
  return (
    <div className="direction-card">
      <div className="direction-card-head">
        <h4>
          <Activity size={17} aria-hidden />
          {historical ? "原轮表现" : "当档表现"}
        </h4>
        {observation && <span>可比 {observation.coverage.join("/")} 只</span>}
      </div>
      {observation ? (
        <>
          <dl className="direction-stats">
            <div>
              <dt>独立响应</dt>
              <dd>
                <b>{observation.independent.length}</b> 只
              </dd>
            </div>
            <div>
              <dt>题材封板</dt>
              <dd>
                {sealed === null ? (
                  <span>待核</span>
                ) : (
                  <>
                    <b>{sealed}</b> 只
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>中位超额</dt>
              <dd>
                <b>
                  <Excess value={observation.median_excess} />
                </b>{" "}
                个百分点
              </dd>
            </div>
          </dl>
          {!historical && (
            <BoardCheck
              value={structure}
              intraday={detail.point.slot !== "close"}
            />
          )}
          <div className="direction-comparison">
            <span>独立{sealedCountText(observation.sealed_count)}</span>
            <span>
              强势占比相对市场{" "}
              <Excess value={observation.breadth_excess * 100} digits={1} />{" "}
              个百分点
            </span>
            {observation.overlap_with && <span>已扣除共享响应</span>}
          </div>
        </>
      ) : (
        <span className="muted">本档暂无可比证据</span>
      )}
      {reason && <span className="mainline-review">{reason}</span>}
    </div>
  );
}

function DirectionRoles({ stock, core }: { stock: Stock; core?: string[] }) {
  return (
    <span className="direction-roles">
      {core?.includes(stock.instrument_id) && <em>跟踪股</em>}
      {responseLabels[stock.role] || "响应待核"}
    </span>
  );
}

function DirectionStocks({
  detail,
  onStock,
}: {
  detail: Detail;
  onStock?: OpenStock;
}) {
  const stocks = detail.direction.representatives;
  return (
    <div className="direction-card direction-stocks">
      <div className="direction-card-head">
        <h4>
          <UsersRound size={17} aria-hidden />
          代表股
        </h4>
        <span>按各股最近响应展示</span>
      </div>
      {!stocks.length && <span className="muted">本轮暂无代表股</span>}
      <ul>
        {stocks.map((stock) => {
          const at = stock.last_at;
          const current = at.snapshot_id === detail.point.snapshot_id;
          return (
            <li key={stock.instrument_id}>
              <div>
                <StockButton
                  stock={stock}
                  point={at}
                  selected={detail.point}
                  onStock={onStock}
                />
                <DirectionRoles stock={stock} core={detail.round.core} />
                {stock.independent === false && <small>共享</small>}
              </div>
              <span
                className="direction-quote-at"
                title={pointAt(at)}
                data-current={current}
              >
                {current ? "本档" : at.date.slice(5)} {slotLabel(at.slot)}
              </span>
              <StockChange stock={stock} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// 本轮已读分页中的名称只用于解释事件。翻页不影响事件指向，也不跨轮取名。
function directionNames(detail: Detail, known?: Map<string, string>) {
  const names = new Map(known);
  for (const stock of [...detail.members, ...detail.direction.representatives])
    names.set(stock.instrument_id, stock.name);
  return names;
}

function Timeline({
  detail,
  knownNames,
}: {
  detail: Detail;
  knownNames?: Map<string, string>;
}) {
  const wave = detail.round;
  const milestones = [
    { label: "首次候选", point: wave.first_candidate },
    { label: "首次确认", point: wave.confirmed_at },
    { label: "首次扩散", point: wave.diffused_at },
    { label: "首次加速", point: wave.accelerated_at },
    { label: "最近接力证据", point: wave.last_evidence },
    { label: "本轮结束", point: wave.exit_at },
  ];
  const names = directionNames(detail, knownNames);
  // 服务端按档倒序分页。同一档内的事件保留原顺序，不推断先后。
  const slots = new Map<string, Change[]>();
  for (const event of detail.events) {
    const key = event.at.snapshot_id;
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key)!.push(event);
  }
  function eventItem(change: Change, index: number) {
    const { instrument_id, previous, evidence, type } = change;
    const risk = evidence?.reason && riskLabels[evidence.reason];
    return (
      <div className="direction-event" key={index}>
        <strong data-event={type}>{changes[type] || type}</strong>
        {type === "core_change" && previous && (
          <span>{names.get(previous) || previous} →</span>
        )}
        {instrument_id && (
          <b title={instrument_id}>
            {names.get(instrument_id) || instrument_id}
          </b>
        )}
        {risk && <span className="mainline-review">{risk}</span>}
        {change.reason && <span>{exits[change.reason] || change.reason}</span>}
        {evidence?.independent && (
          <span>独立响应 {evidence.independent.length} 只</span>
        )}
        {change.first_weak_close && (
          <span>上一弱势收盘 {change.first_weak_close}</span>
        )}
        {evidence?.dates && (
          <small>
            完整未复权日线 {evidence.dates[0]} 至 {evidence.dates.at(-1)} · 收盘{" "}
            {evidence.price?.toFixed(2) ?? "待核"} 元 · MA10{" "}
            {evidence.ma10?.toFixed(2) ?? "待核"} 元
          </small>
        )}
      </div>
    );
  }
  return (
    <>
      <dl className="direction-milestones">
        {milestones.map(
          ({ label, point }) =>
            point && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {point.date.slice(5)} {slotLabel(point.slot)}
                  <small>
                    {point.available_at
                      ? point.available_at.slice(11, 19) + " 可知"
                      : "时间待核"}
                  </small>
                </dd>
              </div>
            ),
        )}
      </dl>
      <ol className="mainline-history">
        {Array.from(slots, ([key, events]) => {
          const { at } = events[0];
          return (
            <li key={key}>
              <div className="direction-event-time">
                {at.date.slice(5)} {slotLabel(at.slot)}
                <small>
                  {at.available_at
                    ? at.available_at.slice(11, 19) + " 可知"
                    : "时间待核"}
                </small>
              </div>
              <div>
                {events.slice(0, 4).map(eventItem)}
                {events.length > 4 && (
                  <details>
                    <summary>同档另有 {events.length - 4} 条变化</summary>
                    {events.slice(4).map(eventItem)}
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!slots.size && <span className="muted">本轮暂无阶段事件</span>}
    </>
  );
}

function MemberList({
  detail,
  onStock,
}: {
  detail: Detail;
  onStock?: OpenStock;
}) {
  if (!detail.members.length)
    return <p className="muted">本轮暂未形成逐股证据。</p>;
  const changeLabel = "留档涨跌幅（从高到低）";
  return (
    <table className="mainline-members">
      <thead>
        <tr>
          <th scope="col">证券</th>
          <th scope="col">角色 / 响应</th>
          <th scope="col" aria-sort="descending">
            {changeLabel}
          </th>
          <th scope="col">最近响应</th>
          <th scope="col">归属与证明</th>
        </tr>
      </thead>
      <tbody>
        {detail.members.map((stock) => (
          <tr key={stock.instrument_id}>
            <th scope="row">
              <StockButton
                stock={stock}
                point={stock.last_at}
                selected={detail.point}
                onStock={onStock}
              />
              <small className="mainline-number">{stock.instrument_id}</small>
            </th>
            <td data-label="角色 / 响应">
              <DirectionRoles stock={stock} core={detail.round.core} />
              <small>
                {stock.independent === false
                  ? "共享响应"
                  : stock.independent
                    ? "独立响应"
                    : "响应归类待核"}
              </small>
              {stock.under_review && (
                <small className="mainline-review">
                  {riskLabels[stock.under_review]} ·{" "}
                  {stock.risk_date || "日期待核"}
                </small>
              )}
            </td>
            <td data-label={changeLabel}>
              <StockChange stock={stock} />
              <small>同档额比 {stock.same_slot_ratio.toFixed(2)} 倍</small>
            </td>
            <td
              data-label="最近响应"
              className="mainline-number direction-member-time"
            >
              {pointAt(stock.last_at)}
            </td>
            <td data-label="归属与证明">
              <details className="mainline-stock-proof">
                <summary>冻结归属 {stock.affiliations?.length ?? 0} 项</summary>
                <small>初见 {pointAt(stock.first_at)}</small>
                {stock.proofs?.map((proof) => (
                  <small key={proof.role}>
                    {responseLabels[proof.role]} {pointAt(proof.at)}
                  </small>
                ))}
                {!!stock.affiliations?.length && (
                  <ul>
                    {stock.affiliations.map((topic) => (
                      <li key={topic.key}>
                        <strong>{topic.name}</strong>
                        <small>
                          {topic.kind === "concept" ? "概念" : "行业"} ·{" "}
                          {topic.source}/{topic.code} · {topic.membership_date}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const sections = [
  { id: "timeline", label: "阶段时间线", Icon: ListTree },
  { id: "members", label: "本轮跟踪名单", Icon: UsersRound },
  { id: "sources", label: "归属与原始来源", Icon: Database },
] as const;

function DirectionDetail({
  topic,
  fallback,
  scope,
  event,
  eventName,
  roundId,
  identity = "bound",
  returnLabel,
  onBoard,
  onStock,
  onClose,
}: {
  topic: string;
  fallback?: Direction;
  scope: Scope;
  event?: EventLink;
  eventName?: string;
  roundId?: string;
  identity?: "bound" | "checking" | "mismatch";
  returnLabel?: string;
  onBoard?: BoardAction;
  onStock?: OpenStock;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [section, setSection] =
    useState<(typeof sections)[number]["id"]>("timeline");
  const [eventPage, setEventPage] = useState(1);
  const [round, setRound] = useState(event?.round || roundId || "");
  const roundSelect = useRef<HTMLSelectElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panelId = useId();
  const linked = !!event;
  useLayoutEffect(() => {
    const target = heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({
      block:
        linked && window.matchMedia("(max-width: 860px)").matches
          ? "start"
          : "nearest",
      inline: "nearest",
    });
  }, [linked]);

  function selectRound(value: string) {
    setRound(value);
    setPage(1);
    setEventPage(1);
  }

  const query = new URLSearchParams({
    ...scopedQuery(scope),
    topic,
    page: String(page),
    event_page: String(eventPage),
  });
  if (round) query.set("round_id", round);
  const result = useApi<Detail>(
    identity === "bound"
      ? `/market/intraday/mainline/direction?${query}`
      : null,
  );
  const resolved =
    inScope(result.data?.point, scope) &&
    result.data?.direction.topic.key === topic &&
    (!round || result.data.direction.round_id === round)
      ? result.data
      : null;
  const [retained, setRetained] = useState<{
    detail: Detail;
    names: Map<string, string>;
  } | null>(null);
  useEffect(() => {
    if (!resolved) return;
    setRetained((old) => {
      const sameRound =
        old?.detail.point.snapshot_id === resolved.point.snapshot_id &&
        old.detail.direction.topic.key === resolved.direction.topic.key &&
        old.detail.direction.round_id === resolved.direction.round_id;
      return {
        detail: resolved,
        names: directionNames(resolved, sameRound ? old.names : undefined),
      };
    });
  }, [resolved]);
  const cached =
    identity === "bound" &&
    inScope(retained?.detail.point, scope) &&
    retained?.detail.direction.topic.key === topic
      ? retained
      : null;
  const sameRound = cached?.detail.direction.round_id === round ? cached : null;
  const detail = resolved ?? (result.loading ? sameRound?.detail : null);
  const rounds = resolved?.rounds ?? cached?.detail.rounds ?? [];
  const row = detail?.direction ?? fallback;
  const linkedRound = !!event && detail?.direction.round_id === event.round;
  const evidenceLink = event?.kind === "evidence" && linkedRound;
  const originEvent =
    event && linkedRound
      ? detail?.events.find(
          (change) => change.type === event.kind && inScope(change.at, event),
        )
      : undefined;
  // The linked event is always on the first page of its own round. Once the
  // reader pages the timeline, keep the heading tied to that same event.
  const [linkedChange, setLinkedChange] = useState<Change>();
  useEffect(() => {
    if (originEvent) setLinkedChange(originEvent);
  }, [originEvent]);
  const original = linkedRound ? (originEvent ?? linkedChange) : undefined;
  const eventMissing =
    event && resolved && !evidenceLink && !original && round === event.round;
  const historicalRound =
    !!detail && detail.rounds[0]?.id !== detail.direction.round_id;
  const observation = row?.observation;
  const previous = detail?.previous_stage;
  const first =
    detail?.round.first_candidate.date === scope.date
      ? detail.round.first_candidate
      : null;
  const firstIsPrevious = first?.snapshot_id === previous?.at.snapshot_id;
  const summary = original ?? detail?.direction.last_change;
  const distinctFirst =
    first && first.snapshot_id !== summary?.at.snapshot_id ? first : null;
  const eventCount = original?.evidence?.independent?.length;

  return (
    <section
      className="mainline-detail"
      data-linked={linked}
      aria-labelledby={panelId}
      aria-busy={identity === "checking" || result.loading}
      onKeyDown={(key) => {
        if (key.key === "Escape" && !key.defaultPrevented) {
          key.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="mainline-detail-title">
        <div>
          <h3 id={panelId} ref={heading} tabIndex={-1}>
            {row?.topic.name || eventName || "方向证据"}
          </h3>
          {row && (
            <span className="direction-kind">
              {row.topic.kind === "concept" ? (
                <>
                  <Layers3 size={14} aria-hidden />
                  概念
                </>
              ) : (
                <>
                  <Building2 size={14} aria-hidden />
                  行业
                </>
              )}
            </span>
          )}
          {row && <Phase direction={row} />}
          {row?.review && row.status === "open" && (
            <span className="mainline-review">分歧待复核</span>
          )}
        </div>
        <div>
          {onBoard &&
            detail &&
            !eventMissing &&
            !result.error &&
            identity === "bound" && (
              <button
                type="button"
                className="btn small"
                onClick={(e) =>
                  onBoard(detail.direction.topic.code, e.currentTarget)
                }
              >
                <ChartNoAxesCombined size={15} aria-hidden />
                {historicalRound
                  ? "查看所选档轮动与成员"
                  : "查看该档轮动与成员"}
              </button>
            )}
          <button type="button" className="btn small" onClick={onClose}>
            <ArrowLeft size={14} aria-hidden="true" />
            {returnLabel || "收起证据"}
          </button>
        </div>
      </div>
      {identity === "bound" &&
        !eventMissing &&
        (detail || rounds.length > 1) && (
          <div className="direction-context">
            {!detail ? null : historicalRound ? (
              <strong className="mainline-review">
                关联原轮 · 证据截至 {pointAt(detail.evidence_point)}
              </strong>
            ) : event && event.kind !== "evidence" && original ? (
              <>
                <strong className="mainline-kind" data-kind={event.kind}>
                  {eventLabels[event.kind]}
                </strong>
                <span>{pointAt(original.at)}</span>
                <span>
                  {eventCount === undefined
                    ? "独立响应待核"
                    : eventCount + " 只独立响应"}
                </span>
                <a
                  href={eventHref(event)}
                  target="_blank"
                  rel="noopener"
                  className="mainline-origin-link"
                >
                  对应原档链接 <ArrowUpRight size={13} aria-hidden />
                </a>
              </>
            ) : (
              <span>方向原档 · {pointAt(detail.point)}</span>
            )}
            {rounds.length > 1 && (
              <div className="mainline-controls">
                <label>
                  留存轮次{" "}
                  <select
                    ref={roundSelect}
                    value={round || rounds[0].id}
                    onChange={(e) => selectRound(e.target.value)}
                  >
                    {rounds.map((item, index) => (
                      <option key={item.id} value={item.id}>
                        {index === 0 ? "所选档最新轮" : "关联历史轮"} ·{" "}
                        {item.last_date}
                      </option>
                    ))}
                  </select>
                </label>
                {detail?.round.previous_round_id &&
                  rounds.some(
                    (item) => item.id === detail.round.previous_round_id,
                  ) && (
                    <button
                      type="button"
                      className="mainline-more"
                      onClick={() => {
                        selectRound(detail.round.previous_round_id!);
                        roundSelect.current?.focus({ preventScroll: true });
                      }}
                    >
                      查看关联前轮
                    </button>
                  )}
              </div>
            )}
          </div>
        )}
      {identity !== "bound" ? (
        <p className="mainline-alert" role="status">
          {identity === "checking"
            ? "正在核对原盘口身份…"
            : "原盘口身份与当前留档无法绑定，请核对来源快照。"}
        </p>
      ) : result.error ? (
        <ReadError error={result.error} retry={result.reload} />
      ) : !detail ? (
        <p role="status">正在读取留档证据…</p>
      ) : eventMissing ? (
        <p className="mainline-alert" role="status">
          原档未核验到此类型的事件。请核对来源链接。
        </p>
      ) : (
        <>
          <div className="direction-pair">
            <DirectionStats detail={detail} historical={historicalRound} />
            <DirectionStocks detail={detail} onStock={onStock} />
          </div>
          <div className="direction-checks">
            {detail.continuation && (
              <span>
                <History size={15} aria-hidden />
                前一正式交易日延续 · {pointAt(detail.continuation.at)} ·{" "}
                {detail.continuation.independent_count} 只独立响应
              </span>
            )}
            {previous && (
              <span>
                <History size={15} aria-hidden />
                上一留档{firstIsPrevious ? " / 当日最早线索" : ""} ·{" "}
                {stageLabel(previous)} · {pointAt(previous.at, scope.date)}
              </span>
            )}
            {distinctFirst && !firstIsPrevious && (
              <span>当日最早线索 · {pointAt(distinctFirst, scope.date)}</span>
            )}
            <span>
              <strong>
                <Clock3 size={15} aria-hidden />
                {detail.direction.status === "open" ? "下一观察" : "退出原因"}
              </strong>
              {nextCheck(detail.direction, scope.date, true)}
            </span>
          </div>
          <div className="direction-nav" role="group" aria-label="方向详情">
            {sections.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={section === id}
                onClick={() => setSection(id)}
              >
                <Icon size={16} aria-hidden />
                {label}
                {id === "members" && <span>{detail.member_count} 只</span>}
              </button>
            ))}
          </div>
          {result.loading && (
            <p className="mainline-note" role="status">
              正在读取所选证据页…
            </p>
          )}
          {section === "timeline" ? (
            <>
              <Timeline detail={detail} knownNames={sameRound?.names} />
              <Pager
                page={detail.event_page ?? eventPage}
                size={detail.event_slot_limit}
                total={detail.event_slot_count}
                onPage={setEventPage}
                label="阶段事件分页"
              />
            </>
          ) : section === "members" ? (
            <>
              <Pager
                page={detail.page ?? page}
                size={detail.member_limit}
                total={detail.member_count}
                onPage={setPage}
                label="跟踪名单分页"
              />
              <MemberList detail={detail} onStock={onStock} />
            </>
          ) : (
            <dl className="direction-sources">
              <div>
                <dt>冻结归属</dt>
                <dd>
                  {detail.direction.topic.source === "fuyao"
                    ? "扶摇"
                    : detail.direction.topic.source}{" "}
                  ·{" "}
                  {detail.direction.topic.kind === "concept" ? "概念" : "行业"}{" "}
                  · {detail.direction.topic.code} ·{" "}
                  {detail.direction.topic.membership_date}
                </dd>
              </div>
              {observation?.overlap_with && (
                <div>
                  <dt>共享响应扣除依据</dt>
                  <dd>
                    <code>{observation.overlap_with}</code>
                  </dd>
                </div>
              )}
              <div>
                <dt>所选盘口</dt>
                <dd>
                  {pointAt(detail.point)}
                  <code>{detail.point.snapshot_id}</code>
                </dd>
              </div>
              {detail.evidence_point.snapshot_id !==
                detail.point.snapshot_id && (
                <div>
                  <dt>本轮名单证据</dt>
                  <dd>
                    {pointAt(detail.evidence_point)}
                    <code>{detail.evidence_point.snapshot_id}</code>
                  </dd>
                </div>
              )}
              <div>
                <dt>前日正式行情可知</dt>
                <dd>{timeLabel(detail.source?.previous_close_known_at)}</dd>
              </div>
              <div>
                <dt>同档量能基准</dt>
                <dd>
                  {detail.source?.same_slot
                    ? `${detail.source.same_slot.date} ${slotLabel(detail.source.same_slot.slot)}`
                    : "待核"}
                </dd>
              </div>
            </dl>
          )}
        </>
      )}
    </section>
  );
}

function DirectionTable({
  rows,
  scope,
  selected,
  onBoard,
  onStock,
  onEvent,
  related,
  comparison,
}: {
  rows: Direction[];
  scope: Scope;
  selected?: Point | null;
  onBoard?: BoardAction;
  onStock?: OpenStock;
  onEvent?: EventAction;
  related?: RelatedSource[];
  comparison?: SlotComparison;
}) {
  const [selection, setSelection] = useState<{
    key: string;
    origin: HTMLButtonElement;
  }>();
  function close() {
    selection?.origin.focus({ preventScroll: true });
    selection?.origin.scrollIntoView({ block: "nearest" });
    setSelection(undefined);
  }
  if (!rows.length) return null;
  return (
    <div className="mainline-directions" data-tracking={!!onEvent}>
      <div
        className="mainline-line mainline-column-headings"
        aria-hidden="true"
      >
        <span>方向</span>
        <span>{onEvent ? "为何关注" : "变化与本档证据"}</span>
        {onEvent && <span>比前一档</span>}
        <span>代表股</span>
        {!onEvent && <span>下一观察</span>}
      </div>
      {rows.map((row) => {
        const open = selection?.key === row.topic.key;
        const aliases =
          related?.filter((pair) => pair.primary.round_id === row.round_id) ??
          [];
        const change = row.frame_milestone ?? row.last_change;
        const current = change && inScope(change.at, scope);
        return (
          <div
            className="mainline-direction"
            data-expanded={open}
            key={row.topic.key}
          >
            <div className="mainline-line">
              <div className="mainline-identity">
                <button
                  type="button"
                  className="mainline-name"
                  aria-expanded={open}
                  onClick={(e) => {
                    if (open) close();
                    else
                      setSelection({
                        key: row.topic.key,
                        origin: e.currentTarget,
                      });
                  }}
                >
                  {row.topic.name}
                  <ChevronDown size={14} aria-hidden="true" />
                </button>
                <Phase direction={row} />
                {onEvent && (
                  <small className="mainline-note">
                    下次核验 {nextCheck(row, scope.date)}
                  </small>
                )}
                {aliases.length > 0 && (
                  <small className="mainline-note">
                    关联{" "}
                    {aliases
                      .map((pair) => pair.secondary.topic.name)
                      .join("、")}
                  </small>
                )}
              </div>
              {row.tracking && onEvent ? (
                <TrackingFacts row={row} scope={scope} onEvent={onEvent} />
              ) : (
                <div data-label="变化与本档证据" className="mainline-event">
                  {row.early_event ? (
                    <strong>
                      {row.early_event === "confirmed"
                        ? "本档首次确认"
                        : "本档新发现"}
                    </strong>
                  ) : change ? (
                    <span>
                      {current ? "本档" : eventSlot(change.at, scope)} ·{" "}
                      {recentChangeText(change)}
                    </span>
                  ) : (
                    <span className="muted">暂无阶段变化</span>
                  )}
                  {row.status === "open" &&
                    (row.review || row.reason || !row.observation) && (
                      <span className="mainline-review">
                        {row.review ? "分歧待复核" : "本档待核"}
                      </span>
                    )}
                  <small>
                    <ObservationFact observation={row.observation} />
                  </small>
                </div>
              )}
              {onEvent && (
                <div data-label="比前一档" className="mainline-event">
                  <SlotComparisonFacts
                    point={comparison?.point}
                    change={
                      comparison?.rows.find(
                        (item) =>
                          item.topic.key === row.topic.key &&
                          item.round_id === row.round_id,
                      )?.change
                    }
                    opening={scope.slot === "0935"}
                  />
                </div>
              )}
              <div data-label="代表股">
                <Representatives
                  stocks={row.representatives}
                  selected={selected}
                  date={scope.date}
                  onStock={onStock}
                  limit={2}
                  showRole={!!row.tracking}
                  scope={scope}
                />
              </div>
              {!onEvent && (
                <span data-label="下一核验" className="mainline-note">
                  {nextCheck(row, scope.date)}
                </span>
              )}
            </div>
            {open && (
              <DirectionDetail
                topic={row.topic.key}
                fallback={row}
                roundId={row.round_id}
                scope={scope}
                onBoard={onBoard}
                onStock={onStock}
                onClose={close}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function AllDirections({
  scope,
  early,
  search,
  onSearch,
  onBoard,
  onStock,
}: {
  scope: Scope;
  early: boolean;
  search: ArchiveSearch;
  onSearch: (search: ArchiveSearch) => void;
  onBoard?: BoardAction;
  onStock?: OpenStock;
}) {
  const [page, setPage] = useState(1);
  const q = search.term;
  const query = new URLSearchParams({
    ...scopedQuery(scope),
    q,
    page: String(page),
  });
  if (early) query.set("early", "true");
  const result = useApi<{
    point: Point;
    items: Direction[];
    total: number;
    limit: number;
  }>(`/market/intraday/mainline/directions?${query}`);
  const data = inScope(result.data?.point, scope) ? result.data : null;
  return (
    <>
      <Search
        label={early ? "搜索本档早期方向" : "搜索留存方向"}
        text={search.input}
        onText={(input) => onSearch({ ...search, input })}
        onSubmit={() => {
          onSearch({ ...search, term: search.input.trim() });
          setPage(1);
        }}
      />
      {result.error ? (
        <ReadError error={result.error} retry={result.reload} />
      ) : !data || result.loading ? (
        <p className="mainline-note" role="status">
          正在读取跟踪方向…
        </p>
      ) : !data.items.length ? (
        <p className="mainline-note" role="status">
          {early && !q
            ? "本档没有新发现或首次确认。"
            : "本档没有符合条件的留存方向。"}
        </p>
      ) : (
        <DirectionTable
          key={`${q}:${page}`}
          rows={data.items}
          selected={data.point}
          scope={scope}
          onBoard={onBoard}
          onStock={onStock}
        />
      )}
      {data && (
        <Pager
          page={page}
          size={data.limit}
          total={data.total}
          label="跟踪方向分页"
          onPage={setPage}
        />
      )}
    </>
  );
}

function EventAnchor({
  item,
  from,
  onEvent,
  children,
  compact = false,
}: {
  item: DayEvent;
  from: "priority" | "day";
  onEvent: EventAction;
  children: React.ReactNode;
  compact?: boolean;
}) {
  const link = eventLink(item);
  return (
    <a
      className={compact ? "mainline-origin-link" : "mainline-event-link"}
      href={eventHref(link)}
      title={compact ? pointAt(item.at, item.at.date) : undefined}
      onClick={(event) => onEvent(event, item, from)}
    >
      {children}
      <ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

function DayCoverage({ day }: { day: DayRead }) {
  const gaps = [
    day.missing_slots.length &&
      `缺档 ${day.missing_slots.map(slotLabel).join("、")}`,
    day.unavailable_slots.length &&
      `来源待核 ${day.unavailable_slots.map(slotLabel).join("、")}`,
    day.partial_slots.length &&
      `部分留存 ${day.partial_slots.map(slotLabel).join("、")}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <p className="mainline-note">
      {day.coverage === "none" ? (
        "截至所选档位无可核的当日主线留档，发现情况未知。"
      ) : (
        <>
          截至{" "}
          <time dateTime={day.cutoff_at}>{day.cutoff_at.slice(11, 19)}</time>{" "}
          可知 · 已核 {day.checked_slots.length} 档
        </>
      )}
      {gaps && <span className="mainline-gaps"> · {gaps}</span>}
    </p>
  );
}

function DayEvents({
  day,
  search,
  onSearch,
  onEvent,
}: {
  day: DayRead;
  search: ArchiveSearch;
  onSearch: (search: ArchiveSearch) => void;
  onEvent: EventAction;
}) {
  const filter = search.term.toLowerCase();
  const [page, setPage] = useState(1);
  const size = 15;
  const earliest = new Map<string, Point>();
  for (const item of day.items) {
    if (!earliest.has(item.round_id)) earliest.set(item.round_id, item.at);
  }
  const events = day.items.filter(
    (item) =>
      item.topic.name.toLowerCase().includes(filter) ||
      item.topic.key.toLowerCase().includes(filter),
  );
  return (
    <section aria-label="当日新发现与首次接力" className="mainline-day-list">
      <h3>当日新接力 · {day.items.length} 条原档</h3>
      <DayCoverage day={day} />
      <Search
        label="搜索当日接力"
        text={search.input}
        onText={(input) => onSearch({ ...search, input })}
        onSubmit={() => {
          onSearch({ ...search, term: search.input.trim() });
          setPage(1);
        }}
      />
      {events.length > 0 ? (
        <>
          <ol className="mainline-day-events">
            {events.slice((page - 1) * size, page * size).map((item) => (
              <li key={eventKey(item)}>
                <EventAnchor item={item} from="day" onEvent={onEvent}>
                  <span className="mainline-event-time">
                    {slotLabel(item.at.slot)}
                  </span>
                  <span className="mainline-event-copy">
                    <span>
                      <strong>{item.topic.name}</strong>{" "}
                      <span className="mainline-kind" data-kind={item.type}>
                        {eventLabels[item.type]}
                      </span>
                    </span>
                    <small>
                      {item.at.available_at?.slice(11, 19)} 可知 ·{" "}
                      <b>{item.independent_count}</b> 只独立响应
                    </small>
                  </span>
                  {earliest.get(item.round_id) !== item.at && (
                    <small className="mainline-first">
                      当日最早 {slotLabel(earliest.get(item.round_id)!.slot)}
                    </small>
                  )}
                </EventAnchor>
              </li>
            ))}
          </ol>
          <Pager
            page={page}
            size={size}
            total={events.length}
            label="当日接力分页"
            onPage={setPage}
          />
        </>
      ) : (
        day.checked_slots.length > 0 && (
          <p className="mainline-note" role="status">
            {filter
              ? "已核档位中没有符合搜索的接力事件。"
              : "已核档位中未留存新发现或首次确认。"}
          </p>
        )
      )}
    </section>
  );
}

function DayArchive({
  selection,
  refresh,
  search,
  onSearch,
  onEvent,
}: {
  selection: FrameSelection & { date: string };
  refresh: number;
  search: ArchiveSearch;
  onSearch: (search: ArchiveSearch) => void;
  onEvent: EventAction;
}) {
  const { date, slot, snapshotId } = selection;
  const query = new URLSearchParams({ date, slot: slot ?? "" });
  if (snapshotId) query.set("snapshot_id", snapshotId);
  const read = useApi<DayRead>(
    slot ? `/market/intraday/mainline/day-events?${query}` : null,
    [refresh],
  );
  const data = read.data;
  if (read.error) return <ReadError error={read.error} retry={read.reload} />;
  if (
    !data ||
    data.date !== date ||
    data.slot !== slot ||
    (data.snapshot_id ?? undefined) !== snapshotId
  ) {
    return (
      <p className="mainline-note" role="status">
        正在核对当日接力留档…
      </p>
    );
  }
  return (
    <DayEvents
      day={data}
      search={search}
      onSearch={onSearch}
      onEvent={onEvent}
    />
  );
}

function TrackingFacts({
  row,
  scope,
  onEvent,
}: {
  row: Direction;
  scope: Scope;
  onEvent: EventAction;
}) {
  const signal = row.observation;
  const tracking = row.tracking;
  if (!signal || !tracking) return null;
  const { changes: stages, continuation, early_events: early } = tracking;
  const change = stages.at(-1);
  const confirmation = early.find(
    (item) => item.type === "confirmed" && inScope(item.at, scope),
  );
  const currentChange = change && inScope(change.at, scope);
  const headline = currentChange
    ? recentChangeText(change)
    : confirmation
      ? "本档首次确认"
      : continuation
        ? `延续 ${continuation.at.date.slice(5)} 收盘`
        : change
          ? `${eventSlot(change.at, scope)} · ${recentChangeText(change)}`
          : "本档仍有多股响应";
  const seals = sealedCount(signal.sealed_count);
  return (
    <div className="mainline-event" data-label="为何关注">
      <strong>{headline}</strong>
      <span className="mainline-number">
        {signal.independent.length} 只独立响应
        {seals ? ` · 已核独立封板 ${seals} 只` : " · 未核到独立封板"}
      </span>
      <small className="mainline-number">
        中位涨幅比市场 {signed(signal.median_excess)} 个百分点
      </small>
      {early.length > 0 && (
        <div className="mainline-origin-links">
          {early.map((item) => (
            <EventAnchor
              key={eventKey(item)}
              item={item}
              from="priority"
              onEvent={onEvent}
              compact
            >
              {eventSlot(item.at, scope)}
              {item.type === "found" ? "初现" : "首次确认"} ·{" "}
              {item.independent_count} 只
            </EventAnchor>
          ))}
        </div>
      )}
      {continuation && (
        <small>
          前一交易日收盘 {continuation.independent_count} 只 → 本档{" "}
          {signal.independent.length} 只独立响应
        </small>
      )}
    </div>
  );
}

function SlotComparisonFacts({
  point,
  change,
  opening,
}: {
  point?: Point | null;
  change?: SlotChange | null;
  opening?: boolean;
}) {
  if (!point || !change)
    return (
      <small>
        {opening
          ? "开盘首档"
          : point
            ? `${slotLabel(point.slot)} 暂无同口径对照`
            : "前一档待核"}
      </small>
    );
  const { independent_count: count, median_excess: median } = change;
  return (
    <>
      <span className="mainline-number">
        独立响应{" "}
        <b>
          {count.previous} → {count.current} 只
        </b>
      </span>
      <small className="mainline-number">
        相对市场中位差 {signed(median.previous)} → {signed(median.current)}{" "}
        个百分点
      </small>
    </>
  );
}

function PreviousFocus({
  comparison,
  onEvent,
}: {
  comparison?: SlotComparison;
  onEvent: EventAction;
}) {
  const point = comparison?.point;
  const rows = comparison?.rows.filter(
    (item) => item.was_priority && !item.is_priority,
  );
  if (!point || !rows?.length) return null;
  return (
    <section className="mainline-previous" aria-label="上一档关注">
      <h4>
        上一档关注 <small>{slotLabel(point.slot)} · 本档未列重点</small>
      </h4>
      <ul>
        {rows.map(({ change, ...row }) => {
          const evidence = { ...row, at: point };
          return (
            <li key={row.topic.key}>
              <a
                className="mainline-origin-link"
                href={eventHref(eventLink(evidence))}
                onClick={(event) => onEvent(event, evidence, "priority")}
              >
                {row.topic.name}
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
              <SlotComparisonFacts point={point} change={change} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TrackingArchives({
  data,
  scope,
  onBoard,
  onStock,
}: {
  data: Overview;
  scope: Scope;
  onBoard?: BoardAction;
  onStock?: OpenStock;
}) {
  const [opened, setOpened] = useState<{
    row: DirectionIdentity;
    origin: HTMLButtonElement;
  }>();
  function link(row: DirectionIdentity) {
    return (
      <button
        type="button"
        className="mainline-more"
        onClick={(event) => setOpened({ row, origin: event.currentTarget })}
      >
        {row.topic.name}
      </button>
    );
  }
  return (
    <>
      {!!data.risks?.length && (
        <details className="mainline-singles mainline-archive-fold">
          <summary>
            回落、风险与退出（{data.risk_count ?? data.risks.length}）
          </summary>
          <ul>
            {data.risks.map((row) => (
              <li key={row.round_id}>
                {link(row)}
                {" · "}
                {row.withdrawn &&
                  `本档 ${row.independent_count} 只独立响应，已失去多股支撑`}
                {row.withdrawn && row.event && " · "}
                {row.event &&
                  `${eventSlot(row.event.at, scope)} · ${changeText(row.event)}`}
              </li>
            ))}
          </ul>
          {(data.risk_count ?? 0) > data.risks.length && (
            <p className="mainline-note">
              其余方向的事件可在「查看档案 → 全部方向」查阅。
            </p>
          )}
        </details>
      )}
      {!!data.related_sources?.length && (
        <details className="mainline-singles mainline-archive-fold">
          <summary>同档关联来源</summary>
          <ul>
            {data.related_sources.map((pair) => {
              const [overlap, smaller, larger] = pair.membership_overlap;
              return (
                <li key={pair.secondary.round_id}>
                  {link(pair.primary)}
                  {" / "}
                  {link(pair.secondary)}
                  <span>
                    {" "}
                    · 共同 {pair.shared_count} 只（原响应 {pair.primary_support}
                    /{pair.secondary_support} 只）
                  </span>
                  <small>
                    冻结归属交集 {overlap}/{smaller}、{overlap}/{larger} ·
                    次来源扣共同股余 {pair.secondary_remainder} 只 · V2 独立{" "}
                    {pair.secondary_independent} 只
                  </small>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {opened && (
        <DirectionDetail
          key={opened.row.round_id}
          scope={scope}
          topic={opened.row.topic.key}
          roundId={opened.row.round_id}
          eventName={opened.row.topic.name}
          onBoard={onBoard}
          onStock={onStock}
          onClose={() => {
            opened.origin.focus({ preventScroll: true });
            opened.origin.scrollIntoView({ block: "nearest" });
            setOpened(undefined);
          }}
        />
      )}
    </>
  );
}

function ActivityProof({
  label,
  proof,
  onEvent,
}: {
  label: string;
  proof: ActivityEvidence;
  onEvent: EventAction;
}) {
  const priorRound = proof.earlier_round_id;
  const earlier = priorRound
    ? { ...proof, at: proof.earlier, round_id: priorRound }
    : null;
  const linkProps = (item: Parameters<typeof eventLink>[0]) => ({
    className: "mainline-origin-link",
    href: eventHref(eventLink(item)),
    onClick: (event: MouseEvent<HTMLAnchorElement>) =>
      onEvent(event, item, "activity"),
  });
  return (
    <div className="mainline-activity-proof">
      <a {...linkProps(proof)}>
        {label} · {pointAt(proof.at)} · {proof.independent_count} 只独立响应 ·{" "}
        题材{sealedCountText(proof.sealed_count)}
        <ArrowUpRight size={13} aria-hidden="true" />
      </a>
      <small>
        {proof.topic.source}/{proof.topic.code}
      </small>
      <small>
        {earlier ? (
          <a {...linkProps(earlier)}>
            前置核验 · {pointAt(proof.earlier)}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        ) : (
          <>前置核验 · {pointAt(proof.earlier)}</>
        )}
      </small>
      {!!proof.related?.length && (
        <small>
          关联来源{" "}
          {proof.related.map((row) => (
            <a key={row.topic.key} {...linkProps({ ...row, at: proof.at })}>
              {row.topic.name}（{row.topic.source}/{row.topic.code}）
            </a>
          ))}
        </small>
      )}
    </div>
  );
}

function ActivityDirection({
  row,
  onEvent,
}: {
  row: Activity["items"][number];
  onEvent: EventAction;
}) {
  return (
    <li>
      <details className="mainline-activity-entry" data-activity-id={row.id}>
        <summary>
          <strong>{row.latest.topic.name}</strong>
          <span className="mainline-activity-count">
            <span>
              独立响应 {row.first.independent_count} →{" "}
              {row.latest.independent_count} 只
            </span>
            <span>
              题材封板 {sealedCount(row.first.sealed_count) ?? "待核"} →{" "}
              {sealedCount(row.latest.sealed_count) ?? "待核"} 只
            </span>
          </span>
          {row.comparison && (
            <small className="mainline-activity-comparison">
              <span>两日最低超额（百分点）</span>
              <span>
                强势占比 +{(row.comparison.breadth_excess * 100).toFixed(1)}
              </span>
              <span>中位涨幅 +{row.comparison.median_excess.toFixed(2)}</span>
            </small>
          )}
          <ChevronDown
            className="mainline-activity-expand"
            size={15}
            aria-hidden="true"
          />
        </summary>
        <div className="mainline-activity-origins">
          <ActivityProof label="首次活跃" proof={row.first} onEvent={onEvent} />
          <ActivityProof
            label={row.first_repeat ? "首次复现" : "本日延续"}
            proof={row.latest}
            onEvent={onEvent}
          />
        </div>
      </details>
    </li>
  );
}

function ActivitySummary({
  activity,
  covered,
  onEvent,
}: {
  activity: Activity;
  covered: boolean;
  onEvent: EventAction;
}) {
  if (activity.state === "pending")
    return (
      <p className="mainline-note" role="status">
        跨日活跃证据等待本地核验。
      </p>
    );
  if (!activity.items.length)
    return (
      <p className="mainline-note">
        {activity.active_count > 0
          ? "首次有效活跃已留档。可从本档强方向或早期原档核对，接下来 7 个自然日内继续观察。"
          : covered && activity.state === "available"
            ? "截至本档，所选日暂无跨日重复活跃。可展开本档强方向或查看早期原档。"
            : "跨日重复活跃待核。可查看已有档位的原档。"}
      </p>
    );
  const first = new Map(
    activity.items
      .filter((row) => row.first_repeat)
      .map((row) => [row.id, row]),
  );
  const representatives = (activity.representative_ids ?? [])
    .slice(0, 3)
    .flatMap((id) => {
      const row = first.get(id);
      first.delete(id);
      return row ? [row] : [];
    });
  const later = activity.items.filter((row) => !row.first_repeat);
  return (
    <>
      {!!representatives.length && (
        <ul className="mainline-activity-list" aria-label="首次复现代表">
          {representatives.map((row) => (
            <ActivityDirection key={row.id} row={row} onEvent={onEvent} />
          ))}
        </ul>
      )}
      {!!first.size && (
        <details className="mainline-singles" data-activity-section="firsts">
          <summary>
            {representatives.length ? "其余首次复现" : "首次复现名录"}（
            {first.size}）
          </summary>
          <ul className="mainline-activity-list">
            {[...first.values()].map((row) => (
              <ActivityDirection key={row.id} row={row} onEvent={onEvent} />
            ))}
          </ul>
        </details>
      )}
      {!!later.length && (
        <details
          className="mainline-singles"
          data-activity-section="continuing"
        >
          <summary>同窗口延续（{later.length}）</summary>
          <ul className="mainline-activity-list">
            {later.map((row) => (
              <ActivityDirection key={row.id} row={row} onEvent={onEvent} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function MainlineFrame({
  overview,
  selection,
  refresh,
  archiveMode,
  setArchiveMode,
  isToday,
  restDay,
  onEvent,
  onBoard,
  onStock,
}: {
  overview: ReturnType<typeof useApi<Overview>>;
  refresh: number;
  selection: FrameSelection & { date: string };
  archiveMode: Mode | "review";
  setArchiveMode: (value: Mode | "review") => void;
  isToday: boolean;
  restDay: boolean;
  onEvent: EventAction;
  onBoard?: BoardAction;
  onStock?: OpenStock;
}) {
  const { date, slot, snapshotId } = selection;
  const [search, setSearch] = useState({ input: "", term: "" });
  const close = slot === "close";
  const showArchive = archiveMode !== "priority";
  const dayMode = archiveMode === "day";
  const data =
    overview.data?.date === date &&
    overview.data.requested_slot === slot &&
    (overview.data.requested_snapshot_id ?? undefined) === snapshotId
      ? overview.data
      : null;
  const point = data?.point;
  const scope =
    point &&
    slot &&
    snapshotId &&
    point.date === date &&
    point.slot === slot &&
    point.snapshot_id === snapshotId
      ? { date, slot: point.slot, snapshotId: point.snapshot_id }
      : null;
  const coverage = data?.coverage;
  const firstRepeats =
    data?.activity?.items.filter((item) => item.first_repeat).length ?? 0;
  const frameStatus = overview.error ? (
    <ReadError error={overview.error} retry={overview.reload} />
  ) : data?.reason ? (
    <p className="mainline-note" role="status">
      {data.reason}
    </p>
  ) : !data ? (
    <p className="mainline-note" role="status">
      正在核对本档留档…
    </p>
  ) : !scope ? (
    <p className="mainline-note" role="status">
      尚无与当前日期和档位匹配的主线留档。
    </p>
  ) : null;

  if (restDay)
    return (
      <p className="mainline-note" role="status">
        休市日 · 无当日盘中观察，主线留档不适用。
      </p>
    );
  function topicLink(
    row: Pick<Parameters<typeof eventLink>[0], "topic" | "round_id">,
    at: Point,
  ) {
    if (!row.topic.key || !row.round_id) return row.topic.name;
    const item = { topic: row.topic, round_id: row.round_id, at };
    return (
      <a
        href={eventHref(eventLink(item))}
        className="review-topic-link"
        onClick={(event) => onEvent(event, item, "priority")}
      >
        {row.topic.name}
        <ArrowUpRight size={14} aria-hidden />
      </a>
    );
  }
  if (archiveMode === "review") {
    const archive = (
      <button
        className="cycle-review-archive"
        type="button"
        onClick={() => setArchiveMode("priority")}
      >
        <Archive size={15} aria-hidden /> 查看档案
      </button>
    );
    if (!close)
      return (
        <div className="cycle-review-body">
          {scope && data && point && !overview.error ? (
            <IntradayReview
              data={data}
              point={point}
              archive={archive}
              reload={overview.reload}
              loading={overview.loading}
              onStock={onStock && ((code) => onStock(code, point))}
              topicLink={topicLink}
            />
          ) : (
            <div className="cycle-review-toolbar">
              {frameStatus}
              {archive}
            </div>
          )}
        </div>
      );
    return snapshotId ? (
      <MainlineReview
        topicLink={topicLink}
        date={date}
        snapshotId={snapshotId}
        archive={archive}
        refresh={refresh}
        isToday={isToday}
        onStock={onStock}
      />
    ) : (
      <div className="cycle-review-toolbar">
        <p className="mainline-note" role="status">
          暂无所选日的正式收盘快照。
        </p>
        {archive}
      </div>
    );
  }
  return (
    <>
      <div
        className="mainline-controls mainline-actions"
        role="group"
        aria-label="主线档案"
      >
        <button type="button" onClick={() => setArchiveMode("review")}>
          <ArrowLeft size={15} aria-hidden /> {close ? "返回复盘" : "返回观察"}
        </button>
        <button
          type="button"
          aria-pressed={!showArchive}
          onClick={() => setArchiveMode("priority")}
        >
          本档重点
        </button>
        <button
          type="button"
          aria-pressed={dayMode}
          onClick={() => setArchiveMode("day")}
        >
          截至本档
        </button>
        <button
          type="button"
          aria-pressed={archiveMode === "early"}
          onClick={() => setArchiveMode("early")}
        >
          本档新发现
        </button>
        <button
          type="button"
          aria-pressed={archiveMode === "all"}
          onClick={() => setArchiveMode("all")}
        >
          全部方向
        </button>
      </div>
      {showArchive ? (
        <>
          {dayMode ? (
            <DayArchive
              selection={selection}
              refresh={refresh}
              search={search}
              onSearch={setSearch}
              onEvent={onEvent}
            />
          ) : scope && coverage ? (
            <AllDirections
              key={`${scope.snapshotId}:${archiveMode}`}
              scope={scope}
              early={archiveMode === "early"}
              search={search}
              onSearch={setSearch}
              onBoard={onBoard}
              onStock={onStock}
            />
          ) : (
            frameStatus
          )}
        </>
      ) : (
        <section className="mainline-overview" aria-label="本档重点">
          {frameStatus}
          {scope && data && (
            <>
              <DirectionTable
                key={scope.snapshotId}
                rows={data.items}
                selected={point}
                scope={scope}
                onBoard={onBoard}
                onStock={onStock}
                onEvent={onEvent}
                related={data.related_sources}
                comparison={data.comparison}
              />
              {!data.items.length && data.state === "available" && (
                <p className="mainline-note">
                  本档暂无达到门槛的主线。可进「查看档案」看新发现和此前确认的方向。
                </p>
              )}
              <PreviousFocus comparison={data.comparison} onEvent={onEvent} />
              <div className="mainline-followup" key={scope.snapshotId}>
                {data.activity && (
                  <details
                    className="mainline-singles"
                    data-activity-section="cross-day"
                  >
                    <summary>
                      跨日复现
                      {firstRepeats > 0 && `（${firstRepeats}）`}
                    </summary>
                    <p className="mainline-note">
                      首次活跃后 7 个自然日内的独立证据。
                    </p>
                    <ActivitySummary
                      activity={data.activity}
                      covered={data.state === "available"}
                      onEvent={onEvent}
                    />
                  </details>
                )}
                <TrackingArchives
                  data={data}
                  scope={scope}
                  onBoard={onBoard}
                  onStock={onStock}
                />
                {!!data.singles.length && point && (
                  <details className="mainline-singles">
                    <summary>独立个股线索（{data.singles.length}）</summary>
                    <p className="mainline-note">
                      本档有个股独立响应，尚缺题材多股证据。
                    </p>
                    <ul className="mainline-controls">
                      {data.singles.map((stock) => (
                        <li key={stock.instrument_id}>
                          <StockButton
                            stock={stock}
                            point={point}
                            onStock={onStock}
                          />{" "}
                          <PriceChange value={stock.change_pct} />
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </>
          )}
        </section>
      )}
      {coverage && !dayMode && (
        <p className="mainline-footer mainline-number">
          {data?.replay && "留档回放 · "}
          本档可比 {coverage.comparable_count}/{coverage.market_declared} 只 ·
          同档量能 {coverage.same_slot_count} 只 · 核验{" "}
          {coverage.topics_comparable}/{coverage.topics_scanned} 方向
        </p>
      )}
    </>
  );
}

/** One verified frame powers both the timeline and the archive. */
export type DeskFrame = {
  data: Overview | null;
  point: Point | null;
  reload: () => void;
  error: string;
  loading: boolean;
  archive: () => void;
  topic: (
    row: Pick<Parameters<typeof eventLink>[0], "topic" | "round_id">,
    at: Point,
    label?: React.ReactNode,
    className?: string,
  ) => React.ReactNode;
  headingRef: (node: HTMLHeadingElement | null) => void;
  selectSlot: (key: string) => void;
  slotOptions: { key: string; label: string }[];
};
export default function IntradayMainline({
  renderDesk,
  date,
  today,
  slot,
  snapshotId,
  refresh,
  followLive,
  restDay,
  slotOptions,
  onSlot,
  headingRef,
  onBoard,
  onStock,
}: {
  renderDesk?: (frame: DeskFrame) => React.ReactNode;
  date: string;
  today: string;
  slot?: string;
  snapshotId?: string;
  refresh: number;
  followLive: boolean;
  restDay: boolean;
  slotOptions: { key: string; label: string }[];
  onSlot: (slot: string) => void;
  headingRef: Ref<HTMLHeadingElement>;
  onBoard?: (slot: string, code: string, origin: HTMLButtonElement) => void;
  onStock?: OpenStock;
}) {
  const active = usePageActive();
  const [drill, setDrill] = useState<EventLink | null>(() =>
    readMainlineLink(date),
  );
  const origin = useRef<
    | (FrameSelection & {
        element: HTMLAnchorElement;
        scroll: { owner: HTMLElement | Window; top: number };
        from: Parameters<EventAction>[2];
        topicName: string;
        sourceHash?: string;
      })
    | null
  >(null);
  const restore = useRef<{ origin: typeof origin.current } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const frameElement = useRef<HTMLDivElement>(null);
  const crossDayReturn = useRef(readMainlineActivityReturn(date));
  const [archiveMode, setArchiveMode] = useState<Mode | "review">(() =>
    crossDayReturn.current
      ? "priority"
      : drill && drill.kind !== "evidence"
        ? "day"
        : "review",
  );
  const drilling = !!drill && (!slot || slot === drill.slot);
  const frame =
    drilling && origin.current ? origin.current : { slot, snapshotId };
  const query = new URLSearchParams({ date, view: "tracking" });
  if (frame.slot) query.set("slot", frame.slot);
  if (frame.snapshotId) query.set("snapshot_id", frame.snapshotId);
  // The close review verifies its own point. Load the old tracking table only on demand.
  const readTracking =
    !!date &&
    !restDay &&
    !!frame.slot &&
    !(frame.slot === "close" && archiveMode === "review");
  const overview = useApi<Overview>(
    readTracking ? `/market/intraday/mainline?${query}` : null,
    [refresh],
  );
  useMainlineNotices(
    date,
    active && followLive && date === today && !restDay && !drill,
    overview.reload,
  );
  useEffect(() => {
    const state = overview.data?.state;
    const boundArchive =
      frame.snapshotId &&
      (state === "available" || state === "partial" || state === "unknown") &&
      overview.data?.activity?.state !== "pending";
    if (
      !active ||
      !readTracking ||
      boundArchive ||
      (date !== today &&
        state !== "pending" &&
        overview.data?.activity?.state !== "pending")
    )
      return;
    const timer = window.setInterval(() => {
      overview.reload();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [
    active,
    date,
    today,
    readTracking,
    frame.snapshotId,
    overview.data?.state,
    overview.data?.activity?.state,
    overview.reload,
  ]);

  useEffect(() => {
    if (!drill || !slot || slot === drill.slot) return;
    origin.current = null;
    setDrill(null);
    clearMainlineLink(date);
  }, [date, drill, slot]);

  const followLink = useEffectEvent(() => {
    const link = readMainlineLink(date);
    if (!link) {
      if (origin.current?.sourceHash === window.location.hash) {
        restoreFrame();
      } else {
        const target = readObservationSlot(date);
        if (target) {
          setDrill(null);
          origin.current = null;
          setArchiveMode("review");
          onSlot(target);
        }
      }
      return;
    }
    origin.current = null;
    setArchiveMode(link.kind === "evidence" ? "priority" : "day");
    setDrill(link);
    onSlot(link.slot);
  });

  useEffect(() => {
    const handleHashChange = () => followLink();
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useLayoutEffect(() => {
    if (drill || !restore.current) return;
    const target = restore.current.origin;
    restore.current = null;
    if (target?.element.isConnected) {
      target.element.focus({ preventScroll: true });
      target.scroll.owner.scrollTo({
        top: target.scroll.top,
        behavior: "instant",
      });
    } else {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "nearest" });
    }
  }, [drill]);

  useLayoutEffect(() => {
    const target = crossDayReturn.current;
    if (drilling || !target || target.slot !== frame.slot) return;
    const root = frameElement.current;
    const groups = Array.from(
      root?.querySelectorAll<HTMLDetailsElement>(
        "[data-activity-id], [data-activity-section]",
      ) ?? [],
    );
    const row = groups.find(
      (element) => element.dataset.activityId === target.row,
    );
    const link = Array.from(row?.querySelectorAll("a") ?? []).find(
      (element) => element.getAttribute("href") === target.href,
    );
    if (!link) return;
    crossDayReturn.current = null;
    for (const group of groups) {
      const id = group.dataset.activityId ?? group.dataset.activitySection;
      if (id && target.expanded.includes(id)) group.open = true;
    }
    link.focus({ preventScroll: true });
    const owner = noonReadingScrollOwner(link) || window;
    owner.scrollBy({
      top: link.getBoundingClientRect().top - target.offset,
      behavior: "instant",
    });
  }, [drilling, frame.slot, overview.data]);

  const openEvent: EventAction = (event, item, from) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const element = event.currentTarget;
    const link = eventLink(item);
    if (link.date !== date) {
      const row =
        element.closest<HTMLElement>("[data-activity-id]")?.dataset.activityId;
      if (from !== "activity" || !row || !slot) return;
      event.preventDefault();
      const oldURL = window.location.href;
      const args = new URLSearchParams(window.location.hash.split("?")[1]);
      args.set("date", date);
      const hash = `#intraday?${args}`;
      const href = eventHref(link);
      const expanded = Array.from(
        frameElement.current?.querySelectorAll<HTMLElement>(
          "[data-activity-id][open], [data-activity-section][open]",
        ) ?? [],
      ).flatMap((group) => {
        const id = group.dataset.activityId ?? group.dataset.activitySection;
        return id ? [id] : [];
      });
      const trail = {
        date,
        hash,
        slot,
        href,
        row,
        expanded,
        offset: element.getBoundingClientRect().top,
      };
      const state = window.history.state;
      window.history.replaceState(
        { ...state, mainlineActivity: { ...trail, entry: "origin" } },
        "",
        hash,
      );
      window.history.pushState(
        { ...state, mainlineActivity: { ...trail, entry: "evidence" } },
        "",
        href,
      );
      window.dispatchEvent(
        new HashChangeEvent("hashchange", {
          oldURL,
          newURL: window.location.href,
        }),
      );
      return;
    }
    event.preventDefault();
    const owner = noonReadingScrollOwner(element);
    const sourceHash = from !== "day" ? window.location.hash : undefined;
    origin.current = {
      slot,
      snapshotId,
      element,
      scroll: {
        owner: owner || window,
        top: owner?.scrollTop ?? window.scrollY,
      },
      from,
      topicName: item.topic.name,
      sourceHash,
    };
    if (sourceHash)
      window.history.pushState(window.history.state, "", eventHref(link));
    setDrill(link);
    onSlot(link.slot);
  };

  function restoreFrame() {
    const from = origin.current;
    restore.current = { origin: from };
    origin.current = null;
    setDrill(null);
    clearMainlineLink(date);
    if (from?.slot) onSlot(from.slot);
  }

  function returnFromEvent() {
    const activity = activityHistory();
    if (
      drill &&
      location.hash === eventHref(drill) &&
      (origin.current?.sourceHash ||
        (activity?.entry === "evidence" && activity.href === location.hash))
    ) {
      window.history.back();
      return;
    }
    restoreFrame();
  }

  function manualSlot(value: string) {
    origin.current = null;
    setDrill(null);
    clearMainlineLink(date);
    onSlot(value);
  }

  const point = readTracking ? overview.data?.point : null;
  const matched =
    drill && slot === drill.slot && snapshotId === drill.snapshotId;
  const boardFor = (target: string): BoardAction | undefined =>
    onBoard ? (code, element) => onBoard(target, code, element) : undefined;
  const selectedLabel = slotOptions.find(
    (option) => option.key === slot,
  )?.label;
  const title =
    drilling || restDay
      ? "主线发现与跟踪"
      : slot === "close"
        ? "主线复盘"
        : "盘中主线";
  const content = (
    <MainlineFrame
      key={date}
      selection={{ date, ...frame }}
      overview={overview}
      refresh={refresh}
      archiveMode={archiveMode}
      setArchiveMode={setArchiveMode}
      isToday={today === date}
      restDay={restDay}
      onEvent={openEvent}
      onBoard={
        frame.slot && frame.snapshotId ? boardFor(frame.slot) : undefined
      }
      onStock={onStock}
    />
  );
  const direction = drilling ? (
    <DirectionDetail
      key={eventHref(drill)}
      topic={drill.topic}
      scope={drill}
      event={drill}
      eventName={origin.current?.topicName}
      identity={matched ? "bound" : slot ? "mismatch" : "checking"}
      returnLabel={
        origin.current?.from === "priority" || drill.kind === "evidence"
          ? "返回主线跟踪"
          : "返回早期线索"
      }
      onBoard={boardFor(drill.slot)}
      onStock={onStock}
      onClose={returnFromEvent}
    />
  ) : null;
  const round =
    drilling && inDesk() ? (
      <DeskRound
        link={drill}
        name={origin.current?.topicName}
        bound={!!matched}
        board={boardFor(drill.slot)}
        overview={overview.data}
        close={returnFromEvent}
      />
    ) : null;
  if (renderDesk && slot !== "close" && slot !== "auction") {
    const valid =
      !!point &&
      point.date === date &&
      point.slot === frame.slot &&
      !!frame.snapshotId &&
      point.snapshot_id === frame.snapshotId &&
      overview.data?.date === date &&
      overview.data.requested_slot === frame.slot &&
      overview.data.requested_snapshot_id === frame.snapshotId;
    return (
      <>
        {renderDesk({
          data: valid ? overview.data : null,
          point: valid ? point : null,
          error:
            overview.error ||
            (!valid && !overview.loading
              ? overview.data?.reason || "该日所选档位缺少可核对的主线留档。"
              : ""),
          loading: overview.loading,
          reload: overview.reload,
          archive: () => setArchiveMode("priority"),
          selectSlot: manualSlot,
          slotOptions,
          headingRef: (element) => {
            heading.current = element;
            if (typeof headingRef === "function") headingRef(element);
            else if (headingRef) headingRef.current = element;
          },
          topic: (row, at, label, className) => {
            if (!row.topic.key || !row.round_id) return row.topic.name;
            const item = { topic: row.topic, round_id: row.round_id, at };
            return (
              <a
                className={className || "review-topic-link"}
                href={eventHref(eventLink(item))}
                onClick={(event) => openEvent(event, item, "priority")}
              >
                {label ?? row.topic.name}
              </a>
            );
          },
        })}
        {archiveMode !== "review" && (
          <Modal
            title={"主线档案 · " + date}
            wide
            escapeUnderStock
            onClose={() => setArchiveMode("review")}
          >
            <div className="modal-body intraday-mainline" ref={frameElement}>
              {content}
            </div>
          </Modal>
        )}
        {round}
      </>
    );
  }
  if (inDesk() && slot === "close" && !restDay)
    return (
      <>
        <div ref={frameElement} className="mainline-frame">
          {content}
        </div>
        {round}
      </>
    );
  return (
    <section className="panel intraday-mainline" aria-label={title}>
      <div className="mainline-title">
        <div className="mainline-scope-title">
          <h2
            ref={(element) => {
              heading.current = element;
              if (typeof headingRef === "function") headingRef(element);
              else if (headingRef) headingRef.current = element;
            }}
            tabIndex={-1}
          >
            {title}
          </h2>
          <p>
            <time dateTime={date}>{date}</time>
            {!drilling && selectedLabel && <> · {selectedLabel}</>}
            {!drilling &&
              point?.available_at &&
              point.date === date &&
              point.slot === slot &&
              point.snapshot_id === snapshotId &&
              ` · ${point.available_at.slice(11, 19)} 可知`}
          </p>
        </div>
        {slot && slotOptions.length > 1 && (
          <label className="mainline-slot-label">
            <span>观察档位</span>
            <select
              aria-label="切换主线观察档位"
              value={slot}
              onChange={(event) => manualSlot(event.target.value)}
            >
              {slotOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div ref={frameElement} hidden={drilling} className="mainline-frame">
        {content}
      </div>
      {drilling && direction}
    </section>
  );
}
