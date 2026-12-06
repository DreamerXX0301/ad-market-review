import { useEffect, useState, type Ref } from "react";
import { useApi, usePageActive } from "../../lib/api";
import "./IntradayMainline.css";

type Point = {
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
  change_pct: number;
  same_slot_ratio: number;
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
  };
};

type Scope = { date: string; slot: string; snapshotId: string };
type Direction = {
  topic: Topic;
  round_id: string;
  phase: string;
  status: string;
  second_wave: boolean;
  last_change: Change | null;
  early_event?: "found" | "confirmed" | null;
  confirmed_at: Point | null;
  last_evidence: Point;
  review: boolean;
  reason?: string;
  observation?: {
    coverage: [number, number];
    rising: number;
    breadth_excess: number;
    median_excess: number;
    independent: string[];
    overlap_with: string | null;
  };
  representatives: Stock[];
  next_check?: { date: string | null; slot: string; reason: string };
  exit_reason?: string;
};

type Overview = {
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
    market_declared: number;
    same_slot_count: number;
  };
  items: Direction[];
  singles: Pick<Stock, "instrument_id" | "name" | "change_pct">[];
  replay?: boolean;
};

type Detail = {
  point: Point;
  direction: Direction;
  round: {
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
  members: Stock[];
  member_count: number;
  member_limit: number;
  events: Change[];
  event_slot_count: number;
  event_slot_limit: number;
};

type OpenStock = (symbol: string, point: Point) => void;

const stages: Record<string, string> = {
  found: "发现候选",
  tracking: "已跟踪",
  diffusion: "已扩散",
  acceleration: "已加速",
  retreat: "退潮",
};

const roles: Record<string, string> = {
  early: "先行",
  leader: "龙头候选",
  capacity: "中军候选",
  late: "补涨",
  follower: "跟随响应",
};

const changes: Record<string, string> = {
  found: "首次发现独立响应",
  confirmed: "接力首次确认",
  diffusion: "独立上涨范围持续增加",
  acceleration: "相对强度与独立广度加速",
  divergence: "同轮分歧待核",
  same_wave_repair: "同波修复",
  leader_risk: "龙头候选负反馈",
  core_change: "核心承接更替",
  late_join: "后发补涨确认",
  retreat: "两次完整收盘核验退潮",
  repair_watch: "退潮后出现修复迹象",
  second_wave: "新证据确认二波",
  expired: "跟踪到期",
};

const exits: Record<string, string> = {
  idle_sessions: "5 个已核市场交易日无新增有效接力",
  max_sessions: "达到单轮 10 个已核市场交易日上限",
  two_weak_closes: "连续两个正式收盘广度走弱，且有核心负反馈、接力不足",
};

const riskLabels: Record<string, string> = {
  ma10_break: "正式收盘跌破 MA10",
  open_and_weak: "放量开板后走弱",
  price_weak: "相对价格显著走弱",
};

function timeLabel(value?: string | null) {
  return value ? value.replace("T", " ").slice(0, 19) : "待核";
}

function slotLabel(slot: string) {
  if (slot === "close") return "正式收盘";
  if (slot === "noon") return "午间";
  return /^\d{4}$/.test(slot) ? `${slot.slice(0, 2)}:${slot.slice(2)}` : slot;
}

function stageLabel(direction: Direction) {
  if (direction.status === "expired") return "跟踪到期";
  return `${direction.second_wave && direction.phase !== "retreat" ? "二波 · " : ""}${stages[direction.phase]}`;
}

function pointAt(point?: Point | null) {
  return point
    ? `${point.date} ${slotLabel(point.slot)} · ${point.available_at ? point.available_at.slice(11, 19) + "可知" : "时间待核"}`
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
    <div className="mainline-controls" role="group" aria-label={label}>
      <button
        type="button"
        className="btn small"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        上一页
      </button>
      <span>第 {page} 页</span>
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

function StockButton({
  stock,
  point,
  onStock,
}: {
  stock: Pick<Stock, "instrument_id" | "name">;
  point: Point;
  onStock?: OpenStock;
}) {
  return onStock ? (
    <button
      className="mainline-link"
      type="button"
      onClick={() => onStock(stock.instrument_id, point)}
    >
      {stock.name}
    </button>
  ) : (
    <span>{stock.name}</span>
  );
}

function DirectionDetail({
  direction,
  scope,
  onStock,
}: {
  direction: Direction;
  scope: Scope;
  onStock?: OpenStock;
}) {
  const [page, setPage] = useState(1);
  const [eventPage, setEventPage] = useState(1);
  const [round, setRound] = useState("");
  const query = new URLSearchParams({
    ...scopedQuery(scope),
    topic: direction.topic.key,
    page: String(page),
    event_page: String(eventPage),
  });
  if (round) query.set("round_id", round);
  const result = useApi<Detail>(`/market/intraday/mainline/direction?${query}`);
  const detail =
    inScope(result.data?.point, scope) &&
    result.data?.direction.topic.key === direction.topic.key
      ? result.data
      : null;
  if (result.error)
    return (
      <p role="status">
        {result.error}{" "}
        <button type="button" className="btn small" onClick={result.reload}>
          重试
        </button>
      </p>
    );
  if (!detail) return <p role="status">正在读取本轮证据…</p>;
  const { direction: row, round: wave } = detail;
  return (
    <div className="mainline-detail">
      <div className="mainline-controls">
        <span>
          {row.topic.source === "fuyao" ? "扶摇" : row.topic.source} ·{" "}
          {row.topic.kind === "concept" ? "概念" : "行业"} · {row.topic.code} ·
          归属观测 {row.topic.membership_date}
        </span>
        {detail.rounds.length > 1 && (
          <label>
            轮次{" "}
            <select
              value={round || detail.rounds[0].id}
              onChange={(e) => {
                setRound(e.target.value);
                setPage(1);
                setEventPage(1);
              }}
            >
              {detail.rounds.map((item, i) => (
                <option key={item.id} value={item.id}>
                  第 {detail.rounds.length - i} 个留存轮次 · {item.last_date}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {wave.previous_round_id &&
        detail.rounds.some((item) => item.id === wave.previous_round_id) && (
          <button
            type="button"
            className="mainline-link"
            onClick={() => {
              setRound(wave.previous_round_id || "");
              setPage(1);
              setEventPage(1);
            }}
          >
            查看关联前轮
          </button>
        )}
      <dl className="mainline-facts">
        <div>
          <dt>首次候选</dt>
          <dd>{pointAt(wave.first_candidate)}</dd>
        </div>
        <div>
          <dt>首次确认</dt>
          <dd>{pointAt(wave.confirmed_at)}</dd>
        </div>
        {wave.diffused_at && (
          <div>
            <dt>扩散</dt>
            <dd>{pointAt(wave.diffused_at)}</dd>
          </div>
        )}
        {wave.accelerated_at && (
          <div>
            <dt>加速</dt>
            <dd>{pointAt(wave.accelerated_at)}</dd>
          </div>
        )}
        <div>
          <dt>最近有效证据</dt>
          <dd>{pointAt(wave.last_evidence)}</dd>
        </div>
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
        <div>
          <dt>原下次核验</dt>
          <dd>
            {row.next_check
              ? `${row.next_check.date || "交易日待核"} ${slotLabel(row.next_check.slot)} · ${row.next_check.reason}`
              : "—"}
          </dd>
        </div>
        {wave.exit_at && (
          <div>
            <dt>结束</dt>
            <dd>
              {pointAt(wave.exit_at)} ·{" "}
              {wave.exit_reason && exits[wave.exit_reason]}
            </dd>
          </div>
        )}
      </dl>
      {row.observation && (
        <p className="muted">
          可比 {row.observation.coverage[0]}/{row.observation.coverage[1]} ·
          相对强势 {row.observation.rising} 只 · 独立响应{" "}
          {row.observation.independent.length} 只 · 强势占比超市场{" "}
          {(row.observation.breadth_excess * 100).toFixed(1)} 个百分点
          {row.observation.overlap_with &&
            ` · 共享响应扣除依据 ${row.observation.overlap_with}`}
        </p>
      )}
      {row.reason && <p className="muted">待核 · {row.reason}</p>}
      <div>
        <h4>本轮跟踪名单 · {detail.member_count} 只</h4>
        {detail.members.length === 0 && (
          <p className="muted">本轮暂未形成逐股证据。</p>
        )}
        <ul className="mainline-evidence">
          {detail.members.map((stock) => (
            <li key={stock.instrument_id}>
              <StockButton
                stock={stock}
                point={stock.last_at}
                onStock={onStock}
              />
              <span>
                {stock.instrument_id} · {roles[stock.role]}
                {stock.independent === false ? "（共享响应）" : ""} ·{" "}
                {stock.change_pct.toFixed(2)}% · 同档额比{" "}
                {stock.same_slot_ratio.toFixed(2)}
              </span>
              {stock.under_review && (
                <strong>
                  {riskLabels[stock.under_review]}
                  {stock.risk_date && ` · ${stock.risk_date}`}
                </strong>
              )}
              <small>
                初见 {pointAt(stock.first_at)} · 最近响应{" "}
                {pointAt(stock.last_at)}
              </small>
              {stock.proofs?.map((proof) => (
                <small key={proof.role}>
                  {roles[proof.role]} {pointAt(proof.at)}
                </small>
              ))}
              {!!stock.affiliations?.length && (
                <details>
                  <summary>冻结归属 · {stock.affiliations.length} 项</summary>
                  <ul>
                    {stock.affiliations.map((topic) => (
                      <li key={topic.key}>
                        {topic.name} ·{" "}
                        {topic.kind === "concept" ? "概念" : "行业"} ·{" "}
                        {topic.source}/{topic.code} · {topic.membership_date}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
        <Pager
          page={page}
          size={detail.member_limit}
          total={detail.member_count}
          onPage={setPage}
          label="跟踪名单分页"
        />
      </div>
      <div>
        <h4>本轮要点</h4>
        <ul className="mainline-evidence">
          {detail.events.map((change, i) => (
            <li key={`${change.at.snapshot_id}:${change.type}:${i}`}>
              <strong>{changeText(change)}</strong>{" "}
              <span>{pointAt(change.at)}</span>
              {change.first_weak_close && (
                <small>上一弱势收盘 {change.first_weak_close}</small>
              )}
              {change.evidence?.dates && (
                <small>
                  完整未复权日线 {change.evidence.dates[0]} 至{" "}
                  {change.evidence.dates.at(-1)} · 收盘{" "}
                  {change.evidence.price?.toFixed(2)} 元 · MA10{" "}
                  {change.evidence.ma10?.toFixed(2)} 元
                </small>
              )}
              {change.evidence?.independent && (
                <small>独立响应 {change.evidence.independent.length} 只</small>
              )}
            </li>
          ))}
        </ul>
        <Pager
          page={eventPage}
          size={detail.event_slot_limit}
          total={detail.event_slot_count}
          onPage={setEventPage}
          label="阶段事件分页"
        />
      </div>
    </div>
  );
}

function DirectionRow({
  row,
  scope,
  onBoard,
  onStock,
  detailOpen,
  onToggle,
}: {
  row: Direction;
  scope: Scope;
  onBoard?: (code: string, origin: HTMLButtonElement) => void;
  onStock?: OpenStock;
  detailOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="mainline-direction" data-expanded={detailOpen}>
      <div className="mainline-line">
        <button
          type="button"
          className="mainline-link mainline-name"
          aria-expanded={detailOpen}
          onClick={onToggle}
        >
          {row.topic.name}
        </button>
        <strong className="mainline-phase">{stageLabel(row)}</strong>
        <span className="mainline-event">
          {row.early_event ? (
            <>
              {row.early_event === "confirmed" ? "本档首次接力" : "本档新发现"}
              {row.observation &&
                ` · ${row.observation.independent.length} 只独立响应`}
            </>
          ) : (
            row.last_change && (
              <>
                {eventSlot(row.last_change.at, scope)} ·{" "}
                {recentChangeText(row.last_change)}
              </>
            )
          )}
          {row.status === "open" &&
            (row.review || row.reason || !row.observation) && (
              <>
                {" "}
                <span className="mainline-review">
                  {row.review ? "分歧待复核" : "本档待核"}
                </span>
              </>
            )}
        </span>
        <span className="mainline-stocks" role="group" aria-label="代表股">
          {row.representatives.map((stock) => (
            <span key={stock.instrument_id}>
              <StockButton
                stock={stock}
                point={stock.last_at}
                onStock={onStock}
              />
              {stock.last_at.date !== scope.date && (
                <small> · {stock.last_at.date.slice(5)}</small>
              )}
            </span>
          ))}
        </span>
        <small className="mainline-next">
          {row.next_check && row.status === "open"
            ? `下次核验 ${row.next_check.date && row.next_check.date === scope.date ? "" : (row.next_check.date || "下一个已核交易日") + " "}${slotLabel(row.next_check.slot)}`
            : row.exit_reason
              ? exits[row.exit_reason]
              : "等待核验"}
        </small>
      </div>
      {detailOpen && (
        <>
          {onBoard && (
            <button
              type="button"
              className="btn small mainline-rotation"
              onClick={(event) => onBoard(row.topic.code, event.currentTarget)}
            >
              查看该档轮动与成员
            </button>
          )}
          <DirectionDetail
            key={`${row.topic.key}:${scope.snapshotId}`}
            direction={row}
            scope={scope}
            onStock={onStock}
          />
        </>
      )}
    </div>
  );
}

function AllDirections({
  scope,
  early,
  open,
  onOpen,
  onBoard,
  onStock,
}: {
  scope: Scope;
  early: boolean;
  open: string;
  onOpen: (key: string) => void;
  onBoard?: (code: string, origin: HTMLButtonElement) => void;
  onStock?: OpenStock;
}) {
  const [text, setText] = useState("");
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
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
    <div className="mainline-all">
      <form
        className="mainline-controls"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(text.trim());
          setPage(1);
          onOpen("");
        }}
      >
        <label>
          搜索留存方向{" "}
          <input
            value={text}
            maxLength={80}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button type="submit" className="btn small">
          搜索
        </button>
      </form>
      {result.error ? (
        <p role="status">
          {result.error}{" "}
          <button type="button" className="btn small" onClick={result.reload}>
            重试
          </button>
        </p>
      ) : !data || result.loading ? (
        <p role="status">正在读取跟踪方向…</p>
      ) : data.items.length === 0 ? (
        <p className="muted" role="status">
          {early && !q
            ? "本档没有新发现或首次接力。"
            : "本档没有符合条件的留存方向。"}
        </p>
      ) : (
        <>
          {data.items.map((row) => (
            <DirectionRow
              key={row.topic.key}
              row={row}
              scope={scope}
              onBoard={onBoard}
              onStock={onStock}
              detailOpen={open === row.topic.key}
              onToggle={() =>
                onOpen(open === row.topic.key ? "" : row.topic.key)
              }
            />
          ))}
          <Pager
            page={page}
            size={data.limit}
            total={data.total}
            label="跟踪方向分页"
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}

export default function IntradayMainline({
  date,
  today,
  slot,
  snapshotId,
  refresh,
  slotOptions,
  onSlot,
  headingRef,
  onBoard,
  onStock,
}: {
  date: string;
  today: string;
  slot?: string;
  snapshotId?: string;
  refresh: number;
  slotOptions: { key: string; label: string }[];
  onSlot: (slot: string) => void;
  headingRef: Ref<HTMLHeadingElement>;
  onBoard?: (slot: string, code: string, origin: HTMLButtonElement) => void;
  onStock?: OpenStock;
}) {
  const active = usePageActive();
  const scope = slot && snapshotId ? { date, slot, snapshotId } : null;
  const query = new URLSearchParams(
    scope ? scopedQuery(scope) : slot ? { date, slot } : { date },
  );
  const result = useApi<Overview>(
    date ? `/market/intraday/mainline?${query}` : null,
    [refresh],
  );
  const data =
    result.data?.date === date &&
    (scope
      ? result.data?.requested_slot === slot &&
        result.data.requested_snapshot_id === snapshotId
      : (result.data.requested_slot ?? undefined) === slot)
      ? result.data
      : null;
  useEffect(() => {
    if (!active || !date || (date !== today && data?.state !== "pending"))
      return;
    const timer = window.setInterval(result.reload, 30000);
    return () => window.clearInterval(timer);
  }, [active, date, today, data?.state, result.reload]);
  const point = data?.point;
  const mainScope = point
    ? { date, slot: point.slot, snapshotId: point.snapshot_id }
    : null;
  const board =
    onBoard && point && scope && inScope(point, scope)
      ? (code: string, origin: HTMLButtonElement) =>
          onBoard(point.slot, code, origin)
      : undefined;
  return (
    <section className="panel intraday-mainline" aria-label="主线发现与跟踪">
      <div className="mainline-title">
        <h2 ref={headingRef} tabIndex={-1}>
          主线发现与跟踪
        </h2>
        {slot && slotOptions.length > 1 && (
          <select
            className="mainline-slot"
            aria-label="切换主线观察档位"
            value={slot}
            onChange={(event) => onSlot(event.target.value)}
          >
            {slotOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {point && (
        <small className="mainline-point" role="status">
          {slotLabel(point.slot)} ·{" "}
          {point.available_at
            ? point.available_at.slice(11, 19) + "可知"
            : "时间待核"}
          {data?.replay && " · 留档回放"}
        </small>
      )}
      {result.error ? (
        <p role="status">
          {result.error}{" "}
          <button type="button" className="btn small" onClick={result.reload}>
            重试
          </button>
        </p>
      ) : !data ? (
        <p role="status">正在核对主线留档…</p>
      ) : (
        <>
          {data.reason && (
            <p className="muted" role="status">
              {data.reason}
            </p>
          )}
          {point && mainScope && (
            <MainlineFrame
              key={point.snapshot_id}
              data={data}
              point={point}
              scope={mainScope}
              onBoard={board}
              onStock={onStock}
            />
          )}
        </>
      )}
    </section>
  );
}

function MainlineFrame({
  data,
  point,
  scope,
  onBoard,
  onStock,
}: {
  data: Overview;
  point: Point;
  scope: Scope;
  onBoard?: (code: string, origin: HTMLButtonElement) => void;
  onStock?: OpenStock;
}) {
  const [open, setOpen] = useState("");
  const [mode, setMode] = useState<"priority" | "all" | "early">("priority");
  const coverage = data.coverage;
  return (
    <>
      {coverage && (
        <div
          className="mainline-controls mainline-actions"
          role="group"
          aria-label="留存方向筛选"
        >
          <button
            type="button"
            className="mainline-link"
            aria-pressed={mode === "all"}
            onClick={() => setMode(mode === "all" ? "priority" : "all")}
          >
            全部留存方向
          </button>
          <button
            type="button"
            className="mainline-link"
            aria-pressed={mode === "early"}
            onClick={() => setMode(mode === "early" ? "priority" : "early")}
          >
            新发现 / 首次接力
          </button>
        </div>
      )}
      {mode !== "priority" && coverage ? (
        <AllDirections
          key={mode}
          scope={scope}
          early={mode === "early"}
          open={open}
          onOpen={setOpen}
          onBoard={onBoard}
          onStock={onStock}
        />
      ) : data.items.length ? (
        data.items.map((row) => (
          <DirectionRow
            key={row.topic.key}
            row={row}
            scope={scope}
            onBoard={onBoard}
            onStock={onStock}
            detailOpen={open === row.topic.key}
            onToggle={() =>
              setOpen(open === row.topic.key ? "" : row.topic.key)
            }
          />
        ))
      ) : data.state === "available" ? (
        <p className="muted">该档没有达到门槛的优先方向。</p>
      ) : null}
      {coverage && (
        <small className="mainline-footer">
          可比 {coverage.comparable_count}/{coverage.market_declared} 只 ·
          同档量能 {coverage.same_slot_count} 只 · 核验{" "}
          {coverage.topics_comparable}/{coverage.topics_scanned} 方向
        </small>
      )}
      {mode === "priority" && !!data.singles.length && (
        <details className="mainline-singles">
          <summary>独立个股线索（精选最多 6 条）</summary>
          <p className="muted">
            个股有强势报价，当前档位缺少足够的题材独立响应。
          </p>
          <ul className="mainline-controls">
            {data.singles.map((stock) => (
              <li key={stock.instrument_id}>
                <StockButton stock={stock} point={point} onStock={onStock} />{" "}
                {stock.change_pct.toFixed(2)}%
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
