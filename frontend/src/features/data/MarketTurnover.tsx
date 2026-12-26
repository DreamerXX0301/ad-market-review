import { useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ListChecks,
  Pause,
  Play,
  Proportions,
  X,
} from "lucide-react";
import { api, post, requestKey, useApi } from "../../lib/api";
import "./MarketTurnover.css";

type Counts = Record<string, number>;
type Range = { days: string[]; counts: Counts; total: number };
type Preview = Range & {
  plan_hash: string;
  as_of: string;
  gap_seconds: number;
};
export type Job = {
  job_id: string;
  status: string;
  date: string;
  phase: string;
  message: string;
};
export type MarketStatus = Partial<Range> & {
  primary_covered: number;
  primary_days: string[];
  supplemented_count: number;
  supplemented: {
    day: string;
    matched: number;
    local_count: number;
    sources: Counts;
    batch?: boolean;
  }[];
  limit: number;
  job: Job | null;
  checked?: number;
  added?: number;
  reused?: number;
  missing?: number;
  matched?: Counts;
  reviewed?: Counts;
  stale?: boolean;
  retry_at_ms: number | null;
  recovery?: {
    symbol: string;
    reason: string;
    retry_at_ms: number;
    attempt: number;
  };
  pace_ms?: number | null;
};
const base = "/market/stock-tape";
const count = (n = 0) => n.toLocaleString("zh-CN");
const md = (date: string) => date.slice(5).replace("-", "/");
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const retryClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function runningNote(state: MarketStatus) {
  const { recovery, pace_ms: pace } = state;
  if (recovery) {
    const retry =
      recovery.retry_at_ms > Date.now()
        ? retryClock.format(recovery.retry_at_ms) + " 起自动重试"
        : "已安排自动重试";
    return `${recovery.symbol} · ${recovery.reason} · ${retry}（${recovery.attempt}/2）。进度已保留。`;
  }
  const left = (state.total ?? 0) - (state.checked ?? 0);
  if (!pace || pace <= 0 || left <= 0)
    return left === 0 && state.total
      ? "正在核对整日覆盖。离开页面后继续。"
      : "重点股优先。离开页面后继续，遇到访问限制会暂停。";
  const minutes = Math.ceil((left * pace) / 60000);
  const hours = Math.floor(minutes / 60);
  const eta =
    (hours ? hours + " 小时" : "") +
    (minutes % 60 ? (hours ? " " : "") + (minutes % 60) + " 分钟" : "");
  const perMinute =
    pace > 60000 ? "不足 1" : "约 " + count(Math.round(60000 / pace));
  return `近期每分钟${perMinute} 只 · 按此速度还需约 ${eta}。离开页面后继续。`;
}

function pausedNote(state: MarketStatus) {
  const phase = state.job?.phase || "";
  const reason =
    phase === "新浪连接或资料暂不可用"
      ? "上次连接或解析失败，旧记录未区分具体原因。"
      : phase.startsWith("新浪")
        ? phase + "。"
        : "";
  if (state.retry_at_ms)
    return (
      reason +
      "来源保护中，最早 " +
      clock.format(Math.ceil(state.retry_at_ms / 60000) * 60000) +
      " 可手动核验恢复情况。"
    );
  const checked = state.checked ?? 0;
  return (
    reason +
    (checked && checked < (state.total ?? 0)
      ? `已保留前 ${count(checked)} 只的进度，可从第 ${count(checked + 1)} 只继续。`
      : "已核对的个股可直接查看。继续后从上次停下的位置接着补。")
  );
}

type GapList = {
  job_id: string;
  next: number | null;
  rows: (
    | { symbol: string; reason: string }
    | { symbol: string; gaps: Record<string, string> }
  )[];
};

export function Gaps({ id, daily = false }: { id: string; daily?: boolean }) {
  const [pages, setPages] = useState([0]);
  const list = useApi<GapList>(
    base +
      (daily ? "/day-turnover/gaps?job_id=" : "/market-turnover/gaps?job_id=") +
      encodeURIComponent(id) +
      "&after=" +
      pages[pages.length - 1],
  );
  const data = list.data?.job_id === id ? list.data : null;
  const next = data?.next;
  return (
    <div className="market-repair-gaps">
      <div className="market-repair-row">
        <strong>本次待核 · 第 {pages.length} 页</strong>
        <div className="market-repair-buttons">
          <button
            type="button"
            className="btn small"
            aria-label="上一页待核个股"
            disabled={list.loading || pages.length === 1}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="btn small"
            aria-label="下一页待核个股"
            disabled={list.loading || next == null}
            onClick={() => next != null && setPages([...pages, next])}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>
      {list.error ? (
        <small role="alert">{list.error}</small>
      ) : list.loading ? (
        <small role="status">正在读取待核个股…</small>
      ) : (
        data?.rows.map((item) => (
          <div key={item.symbol} className="market-repair-gap">
            <b>{item.symbol}</b>
            <div>
              {"reason" in item
                ? item.reason
                : [...new Set(Object.values(item.gaps))].map((reason) => (
                    <div key={reason}>
                      <span>
                        {Object.keys(item.gaps)
                          .filter((d) => item.gaps[d] === reason)
                          .map(md)
                          .join("、")}
                      </span>{" "}
                      {reason}
                    </div>
                  ))}
            </div>
          </div>
        ))
      )}
      <small>这里保留核对当时的结果。之后补齐的记录可在个股筹码中查看。</small>
    </div>
  );
}

function Dates({ plan, state }: { plan?: Preview; state: MarketStatus }) {
  const days = plan?.days ?? state.days;
  const totals = plan?.counts ?? state.counts;
  if (!days || !totals) return null;
  return (
    <ul
      className="market-repair-days"
      aria-label={plan ? "待核对的收盘日" : "逐日核验进度"}
    >
      {days.map((day) => {
        const done = state.primary_days?.includes(day);
        const n = state.matched?.[day] ?? 0,
          reviewed = state.reviewed?.[day] ?? 0;
        const complete = state.supplemented.some((s) => s.day === day);
        return (
          <li key={day}>
            <div className="market-repair-row">
              <time dateTime={day} title={day}>
                {md(day)}
              </time>
              {!plan && (done || complete) && (
                <span className="market-repair-verified">
                  <Check size={12} />
                  {done ? "主源已核" : "整日达标"}
                </span>
              )}
            </div>
            {plan ? (
              <span>
                <b>{count(totals[day])}</b> 只
              </span>
            ) : done ? (
              <span>BaoStock 已覆盖</span>
            ) : (
              <>
                <span>
                  <b>{count(n)}</b> / {count(totals[day])} 只通过
                </span>
                <progress
                  value={n}
                  max={totals[day]}
                  aria-label={day + " 量价核验通过"}
                />
                {reviewed > n && <small>{count(reviewed - n)} 只待核</small>}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function MarketSources({ state }: { state: MarketStatus }) {
  if (!state.supplemented_count) return null;
  return (
    <details className="market-repair-sources">
      <summary>
        BaoStock {state.primary_covered} 日 ·{" "}
        {state.supplemented.some((d) => d.batch) ? "补充核验" : "逐股核验"}{" "}
        {state.supplemented_count} 日
      </summary>
      <small>
        最近 {state.supplemented.length}{" "}
        个补充日。收盘价量核对覆盖至少九成，并覆盖当日报价的交易所。
      </small>
      {state.supplemented.map((day) => (
        <div key={day.day}>
          <strong>
            {day.day}
            {day.batch ? " · 当日批量" : ""}　{count(day.matched)} /{" "}
            {count(day.local_count)} 只通过
          </strong>
          <small>
            {Object.entries(day.sources)
              .map(([source, n]) => source + " " + count(n) + " 只")
              .join("　")}
          </small>
        </div>
      ))}
    </details>
  );
}

type Props = {
  state: MarketStatus;
  asOf: string;
  gaps: number;
  reload: () => void;
  selectJob: (id: string) => void;
  disabled: boolean;
};
export function MarketTurnover({
  state,
  asOf,
  gaps,
  reload,
  selectJob,
  disabled,
}: Props) {
  const [range, setRange] = useState<Preview | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [gapJob, showGaps] = useState("");
  const [details, setDetails] = useState("");
  const job = state.job;
  const running = job?.status === "queued" || job?.status === "running";
  const paused = job?.status === "paused";
  const active = running || paused;
  const blocked = !!state.retry_at_ms;
  const plan = !active && gaps && range?.as_of === asOf ? range : null;
  const showRun = !!job && !plan;
  const ended = showRun && !active;
  const expanded = !!plan || active || (ended && details === job.job_id);
  const busy = !!pending || disabled;
  const rangeTotal = plan
    ? Object.values(plan.counts).reduce((a, b) => a + b, 0)
    : 0;
  const terminal: Record<string, string> = {
    partial: "已核对 · 有缺口",
    cancelled: "已取消",
    failed: "未完成",
    succeeded: "已完成",
  };
  async function load() {
    if (busy || blocked || active) return;
    setError("");
    setPending("preview");
    try {
      const next = await api<Preview | { cache_hit: true }>(
        base + "/market-turnover",
        { cache: "no-store" },
      );
      if ("cache_hit" in next) {
        reload();
        return;
      }
      if (
        next.as_of !== asOf ||
        !next.total ||
        !next.days?.length ||
        !next.plan_hash
      )
        throw Error("收盘日已更新，请刷新后重试");
      setRange(next);
      setDetails("");
      showGaps("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "范围核对失败，请刷新后重试");
    } finally {
      setPending("");
    }
  }
  async function act(action: "start" | "pause" | "resume" | "cancel") {
    if (
      busy ||
      (action === "start" ? !plan || blocked : !job || !active) ||
      (action === "resume" && (state.stale || blocked))
    )
      return;
    setPending(action);
    setError("");
    try {
      const starting = action === "start";
      const result = await post<{
        job_id?: string;
        parameters?: { operation?: string };
        cache_hit?: boolean;
        target_date?: string;
      }>(
        starting
          ? base + "/prepare"
          : "/tasks/" + encodeURIComponent(job!.job_id) + "/" + action,
        starting
          ? {
              scope: "market_turnover",
              request_key: requestKey(),
              plan_hash: plan!.plan_hash,
            }
          : {},
      );
      if (
        !(starting && result.cache_hit) &&
        (!result.job_id ||
          result.parameters?.operation !== "stock_market_turnover" ||
          (starting
            ? result.target_date !== asOf
            : result.job_id !== job!.job_id))
      )
        throw Error("任务回执不符，请重新读取进度");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "未确认操作结果，请重新读取进度",
      );
    } finally {
      setRange(null);
      setConfirm("");
      reload();
      setPending("");
    }
  }
  if (!active && !gaps && !state.supplemented_count && !error) return null;
  const note = plan
    ? count(plan.total) +
      " 只沪深股票 · " +
      count(rangeTotal) +
      " 条日行情。已核验的日期直接复用。"
    : active && state.stale
      ? "收盘行情已更新，结束原任务后可按最新缺口继续。已核对的资料会保留。"
      : blocked || paused
        ? pausedNote(state)
        : running
          ? runningNote(state)
          : ended
            ? [
                job.date,
                "核对 " +
                  count(state.checked) +
                  " / " +
                  count(state.total) +
                  " 只",
                "新增 " + count(state.added) + " 条",
                state.missing ? count(state.missing) + " 条待核" : "",
                job.status === "failed" ? job.message : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : !gaps
              ? "整日覆盖已达标。个股筹码核对 210 个交易日，只跳过已核实的全天停牌日。"
              : "先补重点股，再逐股核对沪深市场。每只股票合并缺日，支持暂停和继续。";
  return (
    <section
      className="market-repair"
      data-active={active}
      aria-label="沪深全市场补缺"
    >
      <div className="market-repair-top">
        <div className="market-repair-icon">
          <Proportions size={19} aria-hidden />
        </div>
        <div className="market-repair-intro">
          <h3>
            沪深全市场补缺 <span>新浪财经</span>
            {showRun && job && (
              <span
                className="market-repair-state"
                data-status={running && state.recovery ? "retry" : job.status}
              >
                {paused
                  ? "已暂停"
                  : running
                    ? state.recovery
                      ? job.status === "running"
                        ? "正在重试"
                        : "等待重试"
                      : "后台核对中"
                    : terminal[job.status]}
              </span>
            )}
          </h3>
          <small role="status">{note}</small>
        </div>
        <div className="market-repair-buttons">
          {active && job ? (
            confirm === job.job_id ? (
              <>
                <span>保留已补资料，结束本次任务？</span>
                <button
                  className="btn small"
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm("")}
                >
                  返回
                </button>
                <button
                  className="btn small danger"
                  type="button"
                  disabled={busy}
                  onClick={() => act("cancel")}
                >
                  确认结束
                </button>
              </>
            ) : (
              <>
                {running && !state.stale && (
                  <button
                    className="btn small"
                    type="button"
                    disabled={busy}
                    onClick={() => act("pause")}
                  >
                    <Pause size={14} />
                    暂停补缺
                  </button>
                )}
                {paused && !state.stale && (
                  <button
                    className="btn small"
                    type="button"
                    disabled={busy || blocked}
                    onClick={() => act("resume")}
                  >
                    <Play size={14} />
                    {job.phase.startsWith("新浪")
                      ? "已确认恢复，继续"
                      : "继续补缺"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => setConfirm(job.job_id)}
                >
                  <X size={14} />
                  结束任务
                </button>
              </>
            )
          ) : plan ? (
            <button
              className="btn small"
              type="button"
              disabled={busy}
              onClick={() => setRange(null)}
            >
              收起范围
            </button>
          ) : gaps > 0 && !blocked ? (
            <button
              className="btn small market-repair-preview"
              type="button"
              disabled={busy}
              onClick={load}
            >
              <ListChecks size={15} />
              {pending === "preview" ? "正在核对…" : "查看补缺范围"}
            </button>
          ) : null}
          {ended && !!state.checked && (
            <button
              type="button"
              className="stock-prepare-link"
              aria-expanded={expanded}
              onClick={() => {
                setDetails(expanded ? "" : job.job_id);
                showGaps("");
              }}
            >
              {expanded ? "收起明细" : "查看明细"}
            </button>
          )}
          {job && !plan && confirm !== job.job_id && (
            <button
              type="button"
              className="stock-prepare-link"
              onClick={() => selectJob(job.job_id)}
            >
              任务记录 <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </div>
      {error && <small role="alert">{error}</small>}
      {expanded && (
        <div className="market-repair-detail">
          {showRun && job && (
            <div className="market-repair-meter">
              <div className="market-repair-row">
                <span>
                  <strong>{count(state.checked)}</strong> / {count(state.total)}{" "}
                  只已核对
                </span>
                <div className="market-repair-records">
                  <span>
                    新增 <b>{count(state.added)}</b> 条
                  </span>
                  <span>
                    复用 <b>{count(state.reused)}</b> 条
                  </span>
                  {!!state.missing && (
                    <button
                      type="button"
                      className="stock-prepare-link"
                      aria-expanded={gapJob === job.job_id}
                      onClick={() =>
                        showGaps(gapJob === job.job_id ? "" : job.job_id)
                      }
                    >
                      {gapJob === job.job_id
                        ? "收起待核"
                        : "待核 " + count(state.missing) + " 条"}
                      <ChevronRight size={14} />
                    </button>
                  )}
                </div>
              </div>
              {!!state.total && (
                <progress
                  value={state.checked ?? 0}
                  max={state.total}
                  aria-label="沪深股票核对进度"
                />
              )}
            </div>
          )}
          {job && gapJob === job.job_id && !plan && (
            <Gaps key={job.job_id} id={job.job_id} />
          )}
          <Dates plan={plan ?? undefined} state={state} />
          {plan ? (
            <div className="market-repair-footer">
              <Clock3 size={15} aria-hidden />
              <small>
                {gaps > plan.days.length &&
                  "本次只处理最近 " + state.limit + " 个缺日。"}
                先核对本机留档，同一只股票的缺日合并查询。每组请求开始至少间隔{" "}
                {plan.gap_seconds} 秒，
                {plan.total >= 1000 ? "全市场可能需要数小时，" : ""}
                短暂断线最多自动重试两次，遇到访问限制立即暂停。
                <br />
                本次只补换手率，不改变盘后计划。可随时离开页面。
              </small>
              <button
                className="btn primary small"
                type="button"
                disabled={busy}
                onClick={() => act("start")}
              >
                <Play size={14} />
                {pending === "start" ? "提交中…" : "开始后台补缺"}
              </button>
            </div>
          ) : (
            <small>
              {active
                ? "每只股票每天计一条。核对完整份名单后，达标日期才计入上方覆盖。"
                : "明细保留任务结束时的结果。个股筹码核对 210 个交易日，只跳过已核实的全天停牌日。"}
            </small>
          )}
        </div>
      )}
    </section>
  );
}
