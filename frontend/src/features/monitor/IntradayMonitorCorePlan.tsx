import { Badge, Empty, ErrorBox, Loading } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import { num, percent, tone } from "../../lib/format";
import { MonitorTypeBadge, MonitorTypeFilter } from "./MonitorTypeControls";
import { monitorType, monitorTypeKey } from "./monitorTypes";

export type CoreCandidate = {
  instrument_id: string;
  code: string;
  name: string;
  reason: string;
  board_count: number | null;
  observation_price: number | null;
  maximum_price: number | null;
  invalidation_price: number | null;
  levels_reason: string | null;
  close?: {
    date: string;
    change_pct: number | null;
    price: number | null;
    board_type: "sealed" | "broken" | "limit_down" | "none" | null;
    board_count: number | null;
    published_at: number | string | null;
  } | null;
  history?: {
    basis_date: string;
    change_30d_pct?: number | null;
    return_ytd_pct?: number | null;
    limit_up_ytd?: number | null;
    limit_up_ytd_observed?: number | null;
    last_limit_up_date?: string | null;
    change_30d_reason?: string | null;
    return_ytd_reason?: string | null;
    limit_up_ytd_reason?: string | null;
    last_limit_up_reason?: string | null;
    reason?: string | null;
  };
  status: {
    state: string;
    label: string;
    reason: string;
    quote: { price: number; at_ms: number; slot_key: string } | null;
    topic: {
      state: string;
      observed_at_ms: number | null;
      snapshot_id: string | null;
      previous_snapshot_id?: string | null;
      reason: string;
    } | null;
  };
  review: {
    state: string;
    reason: string;
    close: number | null;
    change_from_observation_pct: number | null;
    first_ready_at_ms?: number | null;
  } | null;
};

export type CorePlanMode = "today" | "next";

export type CorePlanView = {
  view?: CorePlanMode;
  stage?: "preview";
  date: string | null;
  available_dates: string[];
  preparation?: {
    state: "ready" | "preparing" | "disabled" | "unavailable";
    basis_date: string | null;
    source_snapshot_id: string | null;
    prepared_at_ms: number | null;
    reason: string | null;
  };
  calendar?: {
    state: "ready" | "unknown";
    receipt_date: string | null;
    source_sha256: string | null;
    reason: string | null;
  };
  plan: {
    stage?: "preview";
    date?: string | null;
    basis_date: string;
    source_snapshot_id: string;
    created_at_ms: number | null;
    prepared_at_ms?: number;
    topic: { id: string; name: string; kind: string; reason: string } | null;
    market_gate?: { state: string; label: string; reason: string | null };
    candidates: CoreCandidate[];
  } | null;
  reason: string | null;
};

export function defaultCorePlanView(
  day: string | null | undefined,
  chartAsOf: string | null | undefined,
  nowMs: number,
): CorePlanMode {
  if (!day || !chartAsOf || !Number.isFinite(nowMs)) return "today";
  const local = new Date(nowMs + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(local.getTime())) return "today";
  const chinaTime = local.toISOString();
  if (chinaTime.slice(0, 10) !== day) return "today";
  const clock = chinaTime.slice(11, 16);
  return (chartAsOf < day && clock < "09:30") ||
    (chartAsOf === day && clock >= "15:05")
    ? "next"
    : "today";
}

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "medium",
});

function asTime(value: number | null | undefined) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    new Date(value).getTime() > 0
    ? timeFormat.format(value)
    : "待核验";
}

function Candidate({
  candidate,
  basisDate,
  tradeDate,
  open,
  preview = false,
}: {
  candidate: CoreCandidate;
  basisDate: string;
  tradeDate?: string;
  open?: () => void;
  preview?: boolean;
}) {
  const status = preview
    ? {
        state: "unknown",
        label: "待开盘确认",
        reason: "等待适用交易日的个股与题材采样。",
        quote: null,
        topic: null,
      }
    : candidate.status;
  const review = preview ? null : candidate.review;
  const close =
    !preview && candidate.close?.date === tradeDate ? candidate.close : null;
  const publishedAt =
    typeof close?.published_at === "string"
      ? Date.parse(close.published_at)
      : close?.published_at;
  const history =
    candidate.history?.basis_date === basisDate ? candidate.history : undefined;
  const confirmedLimitUps = history?.limit_up_ytd_observed ?? 0;
  const annualLimitUps =
    history?.limit_up_ytd != null
      ? `${history.limit_up_ytd} 次`
      : confirmedLimitUps > 0
        ? `至少 ${confirmedLimitUps} 次`
        : "—";
  const pricePoints = [
    ["观察位", candidate.observation_price],
    ["最高接受价", candidate.maximum_price],
    ["失效位", candidate.invalidation_price],
  ] as const;
  return (
    <article
      className="intraday-core-candidate"
      data-monitor-tone={monitorType("core", status.state).tone}
    >
      <header>
        <div className="intraday-core-stock-identity">
          {open ? (
            <button type="button" className="stock-link" onClick={open}>
              <strong>{candidate.name}</strong>
            </button>
          ) : (
            <strong>{candidate.name}</strong>
          )}
          <CopyStockCode
            code={candidate.code}
            instrumentId={candidate.instrument_id}
          />
        </div>
        <MonitorTypeBadge
          domain="core"
          value={status.state}
          label={status.label}
        />
      </header>
      <p>
        {candidate.reason}
        {candidate.board_count !== null &&
          ` · ${preview ? "依据日" : "确认"} ${candidate.board_count} 板`}
      </p>
      <div className="intraday-core-history">
        <small>历史指标截至 {basisDate}</small>
        <dl title={history?.reason || undefined}>
          <div title={history?.change_30d_reason || undefined}>
            <dt>近30交易日</dt>
            <dd className={tone(history?.change_30d_pct)}>
              {percent(history?.change_30d_pct)}
            </dd>
          </div>
          <div title={history?.return_ytd_reason || undefined}>
            <dt>年内涨幅</dt>
            <dd className={tone(history?.return_ytd_pct)}>
              {percent(history?.return_ytd_pct)}
            </dd>
          </div>
          <div title={history?.limit_up_ytd_reason || undefined}>
            <dt>年内涨停</dt>
            <dd>{annualLimitUps}</dd>
          </div>
          <div title={history?.last_limit_up_reason || undefined}>
            <dt>最近确认涨停</dt>
            <dd>{history?.last_limit_up_date || "—"}</dd>
          </div>
        </dl>
        {history?.reason && <small>{history.reason}</small>}
      </div>
      <dl className="intraday-core-levels">
        {pricePoints.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value === null ? "待核验" : `${num(value)} 元`}</dd>
          </div>
        ))}
      </dl>
      <p>{status.reason}</p>
      {!preview && (
        <div className="intraday-core-observations">
          {status.quote && (
            <div>
              个股采样 <strong>{num(status.quote.price)} 元</strong>
              <small>{asTime(status.quote.at_ms)}</small>
            </div>
          )}
          <div className="intraday-core-topic-observation">
            <span>
              题材观察 ·{" "}
              <MonitorTypeBadge domain="topic" value={status.topic?.state} />
            </span>
            <p>{status.topic?.reason || "尚无已核验的题材观察依据。"}</p>
            <small>{asTime(status.topic?.observed_at_ms)}</small>
          </div>
        </div>
      )}
      {close && (
        <div className="intraday-core-close">
          <strong>正式收盘结果</strong>
          <div>
            收盘价 <b>{close.price == null ? "—" : `${num(close.price)} 元`}</b>
            <span className="intraday-monitor-separator">·</span>
            收盘涨幅{" "}
            <b className={tone(close.change_pct)}>
              {percent(close.change_pct)}
            </b>
          </div>
          <div>
            收盘板况{" "}
            {close.board_type === "none" ? (
              <Badge>普通收盘</Badge>
            ) : (
              <MonitorTypeBadge domain="board" value={close.board_type} />
            )}
            {close.board_type === "sealed" &&
              close.board_count != null &&
              ` · ${close.board_count} 板`}
          </div>
          <small>
            行情日 {close.date}
            {typeof publishedAt === "number" &&
            Number.isFinite(publishedAt) &&
            publishedAt > 0
              ? ` · 发布 ${asTime(publishedAt)}`
              : ""}
          </small>
        </div>
      )}
      {review && (
        <div className="intraday-core-review">
          <strong>盘后复查</strong>
          <p>{review.reason}</p>
          {review.first_ready_at_ms !== undefined && (
            <p>
              {review.first_ready_at_ms === null
                ? "留存采样未确认满足复核条件。"
                : `首次满足复核条件 · ${asTime(review.first_ready_at_ms)}`}
            </p>
          )}
          {review.close !== null && (
            <div>
              正式收盘 <strong>{num(review.close)} 元</strong>
              {review.change_from_observation_pct !== null && (
                <>
                  {" · 相对观察位 "}
                  <strong className={tone(review.change_from_observation_pct)}>
                    {percent(review.change_from_observation_pct)}
                  </strong>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {(candidate.levels_reason || status.topic?.snapshot_id) && (
        <details>
          <summary>查看价位与题材依据</summary>
          {candidate.levels_reason && <p>{candidate.levels_reason}</p>}
          {status.topic?.snapshot_id && (
            <p>盘中观察快照 {status.topic.snapshot_id}</p>
          )}
          {status.topic?.previous_snapshot_id && (
            <p>前一档对照快照 {status.topic.previous_snapshot_id}</p>
          )}
        </details>
      )}
    </article>
  );
}

export default function IntradayMonitorCorePlan({
  data,
  selectedDate,
  onDate,
  onStock,
  statusFilter = "all",
  onStatusFilter,
  deferred,
  error,
  loading,
  reload,
  view = "today",
  onView,
}: {
  data: CorePlanView | null;
  selectedDate: string;
  onDate: (date: string) => void;
  onStock?: (
    candidate: CoreCandidate,
    visibleCandidates: CoreCandidate[],
  ) => void;
  statusFilter: string;
  onStatusFilter: (value: string) => void;
  deferred: number;
  error: string;
  loading: boolean;
  reload: () => void;
  view?: CorePlanMode;
  onView?: (view: CorePlanMode) => void;
}) {
  const preview = view === "next";
  const current = preview
    ? data?.stage === "preview"
      ? data
      : null
    : data?.stage !== "preview" &&
        (!selectedDate || data?.date === selectedDate)
      ? data
      : null;
  const plan = current?.plan;
  const candidates = plan?.candidates ?? [];
  const visibleCandidates = preview
    ? candidates
    : candidates.filter(
        (candidate) =>
          statusFilter === "all" ||
          monitorTypeKey("core", candidate.status.state) === statusFilter,
      );
  const dates = [
    ...new Set([
      ...(data?.available_dates ?? []),
      ...(selectedDate ? [selectedDate] : []),
    ]),
  ].sort((left, right) => right.localeCompare(left));
  return (
    <section
      className="intraday-core-plan"
      aria-label={preview ? "下次开盘预案" : "今日核心计划"}
    >
      {onView && (
        <div
          className="intraday-monitor-event-display"
          aria-label="核心查看范围"
        >
          {(
            [
              ["today", "今日复核"],
              ["next", "下次开盘预案"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="btn small"
              aria-pressed={view === value}
              onClick={() => onView(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="intraday-core-heading">
        <div>
          <h3>{preview ? "下次开盘预案" : "今日核心"}</h3>
          <p>
            沿用盘中当日计划；<a href="#core-observation">前往独立核心观察</a>
            维护持续研究池。
          </p>
          {current && (
            <p>
              {preview
                ? current.date
                  ? `适用交易日 ${current.date}`
                  : "适用交易日待日历核验"
                : `计划适用日 ${current.date}`}
            </p>
          )}
          {preview && plan && (
            <small>
              依据 {plan.basis_date} 正式盘面 · 候选准备{" "}
              {asTime(
                plan.prepared_at_ms ?? current?.preparation?.prepared_at_ms,
              )}
            </small>
          )}
          {preview &&
            current?.calendar?.state === "unknown" &&
            current.calendar.reason && <p>{current.calendar.reason}</p>}
        </div>
        {!preview && (
          <label className="intraday-core-date">
            观察日期
            <select
              value={selectedDate}
              onChange={(event) => onDate(event.target.value)}
            >
              <option value="">默认日期</option>
              {dates.map((date) => (
                <option key={date} value={date}>
                  {date}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && <ErrorBox message={error} retry={reload} />}
      {current && !preview && deferred > 0 && (
        <p role="status">
          监控范围已满，有 {deferred} 只旧版计划候选尚未纳入采样。
        </p>
      )}
      {loading && !current ? (
        <Loading />
      ) : plan ? (
        <>
          {plan.topic ? (
            <>
              <div className="intraday-core-topic">
                <div>
                  <h4>{plan.topic.name}</h4>
                  <Badge>
                    {plan.topic.kind === "industry" ? "行业" : "题材"}
                  </Badge>
                </div>
                <p>{plan.topic.reason}</p>
                {!preview && (
                  <small>
                    依据 {plan.basis_date} 正式盘面 · 计划留存{" "}
                    {asTime(plan.created_at_ms)}
                  </small>
                )}
                {plan.market_gate?.state === "blocked" &&
                  plan.market_gate.reason && (
                    <p>市场环境 · {plan.market_gate.reason}</p>
                  )}
              </div>
              {!preview && (
                <MonitorTypeFilter
                  domain="core"
                  value={statusFilter}
                  onChange={onStatusFilter}
                  values={candidates.map((candidate) => candidate.status.state)}
                  label="核心状态"
                  scopeLabel={`当前匹配 ${visibleCandidates.length} / 本计划总计 ${candidates.length} 只；仅筛选已冻结候选。`}
                />
              )}
              {visibleCandidates.length ? (
                <div className="intraday-core-candidates">
                  {visibleCandidates.map((candidate) => (
                    <Candidate
                      key={candidate.instrument_id}
                      candidate={candidate}
                      basisDate={plan.basis_date}
                      tradeDate={current?.date ?? undefined}
                      preview={preview}
                      open={
                        onStock
                          ? () => onStock(candidate, visibleCandidates)
                          : undefined
                      }
                    />
                  ))}
                </div>
              ) : candidates.length ? (
                <Empty
                  title="没有匹配该状态的旧版候选"
                  description={`本计划共有 ${candidates.length} 只候选，可清空状态筛选查看。`}
                  action={
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => onStatusFilter("all")}
                    >
                      显示全部旧版候选
                    </button>
                  }
                />
              ) : (
                <Empty
                  title={preview ? "本次预案暂无候选" : "当日无核心候选"}
                  description={
                    current?.reason ||
                    (preview
                      ? "依据日没有满足条件的股票。"
                      : "当日没有满足计划条件的股票。")
                  }
                />
              )}
            </>
          ) : (
            <Empty
              title={preview ? "本次预案暂无候选" : "当日无核心候选"}
              description={
                current?.reason ||
                (preview
                  ? "依据日没有满足条件的题材。"
                  : "当日没有满足计划条件的题材。")
              }
            />
          )}
          <details className="intraday-core-source">
            <summary>查看计划来源</summary>
            <p>
              正式行情快照 {plan.basis_date} · {plan.source_snapshot_id}
            </p>
          </details>
        </>
      ) : !error ? (
        <Empty
          title={preview ? "开盘预案待准备" : "暂无核心计划"}
          description={
            current?.preparation?.reason ||
            current?.reason ||
            (preview
              ? "等待工作进程保存最新正式盘面的候选摘要。"
              : "等待工作进程准备已核验的计划。")
          }
        />
      ) : null}
    </section>
  );
}
