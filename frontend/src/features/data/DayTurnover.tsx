import { useState } from "react";
import {
  ArrowUpRight,
  CalendarCheck2,
  ChevronDown,
  ListChecks,
  Pause,
  Play,
  X,
} from "lucide-react";
import { api, post, requestKey } from "../../lib/api";
import { Gaps, type Job } from "./MarketTurnover";
import "./DayTurnover.css";

type Mode = "audit" | "fill";
type Plan = {
  plan_hash: string;
  as_of: string;
  mode: Mode;
  total: number;
  priority: number;
  batch: number;
  exceptions: number;
};
export type DayStatus = {
  job: Job | null;
  mode: Mode;
  available: boolean;
  retry_at_ms: number | null;
  stale?: boolean;
  complete?: boolean;
  covered?: boolean;
  checked?: number;
  candidates?: number;
  total?: number;
  pending?: number;
  added?: number;
  reused?: number;
  compared?: number;
  conflicts?: number;
  reviewed?: number;
  remaining?: number;
  review_note?: string;
  elapsed_ms?: number;
};

const base = "/market/stock-tape";
const count = (n = 0) => n.toLocaleString("zh-CN");
const when = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function duration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return (
    (minutes ? minutes + " 分 " : "") +
    (seconds % 60 || !minutes ? (seconds % 60) + " 秒" : "")
  );
}

type Props = {
  state: DayStatus;
  asOf: string;
  reload: () => void;
  selectJob: (id: string) => void;
  disabled: boolean;
  historicalActive: boolean;
};
type Operation = "preview" | "start" | "pause" | "resume" | "cancel";
export function DayTurnover({
  state,
  asOf,
  reload,
  selectJob,
  disabled,
  historicalActive,
}: Props) {
  const [preview, setPreview] = useState<Plan | null>(null);
  const [expanded, expand] = useState("");
  const [confirm, setConfirm] = useState("");
  const [sending, send] = useState("");
  const [error, setError] = useState("");
  const running =
    state.job?.status === "queued" || state.job?.status === "running";
  const paused = state.job?.status === "paused";
  const active = running || paused;
  const job = state.stale && !active ? null : state.job;
  const plan =
    !active &&
    state.available &&
    preview?.as_of === asOf &&
    preview.mode === state.mode
      ? preview
      : null;
  const audit = state.mode === "audit";
  const blocked = state.retry_at_ms;
  const busy = !!sending || disabled;
  const finished = !!job && !active && state.complete;
  const show =
    !!job && !state.stale && !plan && (active || expanded === job.job_id);
  if (!state.available && !job) return null;
  const short = asOf.slice(5).replace("-", "/");
  const label = audit ? "当日换手对照" : "当日批量核对";
  const note =
    state.stale && active
      ? "收盘行情已更新。结束旧任务后可核对最新收盘日。"
      : blocked
        ? "来源保护中，" +
          when.format(blocked) +
          " 后可重新核对。已通过的记录保留。"
        : historicalActive && !active && !finished
          ? "历史补缺正在进行或已暂停。结束后可核对当日资料。"
          : paused
            ? "已暂停。继续时沿用已核对的记录。"
            : running
              ? state.checked && state.checked === state.total
                ? state.remaining
                  ? "优先复核有分歧的个股，剩余 " + state.remaining + " 只。"
                  : "正在复核本次结果。"
                : audit
                  ? "正在与本机留存逐只对照，原数据保留。"
                  : "先查重点股，再逐批核对沪深收盘行情。离开页面后继续。"
              : finished
                ? [
                    audit
                      ? "一致 " + count(state.compared) + " 只"
                      : "新增 " +
                        count(state.added) +
                        " 只 · 复用 " +
                        count(state.reused) +
                        " 只",
                    state.pending ? count(state.pending) + " 只待核" : "",
                    audit
                      ? "原留存不变"
                      : state.covered
                        ? "整日覆盖达标"
                        : "整日覆盖不足",
                    state.elapsed_ms != null
                      ? "用时 " + duration(state.elapsed_ms)
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : job && !state.stale
                  ? job.message || "任务已结束，已通过的记录保留。"
                  : audit
                    ? "当日已有补充记录。可与东财估值对照一次，保留原有换手率。"
                    : "仅核对 " +
                      short +
                      " 收盘数据。优先处理重点股，已留存的记录直接复用。";

  async function act(action: Operation) {
    if (busy) return;
    const start = action === "start";
    if (action === "preview" || start) {
      if (
        !state.available ||
        active ||
        blocked ||
        historicalActive ||
        (start && !plan)
      )
        return;
    } else if (
      !active ||
      !job ||
      (action === "resume" && (blocked || state.stale))
    )
      return;
    setError("");
    send(action);
    try {
      if (action === "preview") {
        const result = await api<Plan | { cache_hit: true }>(
          base + "/day-turnover",
          { cache: "no-store" },
        );
        if ("cache_hit" in result) {
          reload();
          return;
        }
        if (
          result.as_of !== asOf ||
          !result.total ||
          !result.plan_hash ||
          result.mode !== state.mode
        )
          throw Error("核对范围已更新，请刷新。");
        setPreview(result);
        expand("");
        return;
      }
      const response = await post<{
        job_id?: string;
        cache_hit?: boolean;
        parameters?: { operation?: string };
        target_date?: string;
      }>(
        start
          ? base + "/prepare"
          : "/tasks/" + encodeURIComponent(job!.job_id) + "/" + action,
        start
          ? {
              scope: "day_turnover",
              plan_hash: plan!.plan_hash,
              request_key: requestKey(),
            }
          : {},
      );
      if (
        !(start && response.cache_hit) &&
        (!response.job_id ||
          response.parameters?.operation !== "stock_day_turnover" ||
          (start
            ? response.target_date !== asOf
            : response.job_id !== job!.job_id))
      )
        throw Error("任务回执与本次核对不符，请刷新查看。");
      setPreview(null);
      setConfirm("");
      expand("");
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能核对，请刷新后重试。");
      if (start) setPreview(null);
    } finally {
      send("");
    }
  }
  return (
    <section className="market-repair daily-turnover" aria-label={label}>
      <div className="market-repair-top">
        <div className="market-repair-icon">
          <CalendarCheck2 size={19} aria-hidden />
        </div>
        <div className="market-repair-intro">
          <h3>
            {label}
            <span>
              <time dateTime={asOf}>{short}</time>
            </span>
            {job && !state.stale && (
              <span className="market-repair-state" data-status={job.status}>
                {paused
                  ? "已暂停"
                  : running
                    ? "后台核对中"
                    : finished
                      ? audit
                        ? "已对照"
                        : state.covered
                          ? "已核对"
                          : "覆盖不足"
                      : job.status === "cancelled"
                        ? "已结束"
                        : "未完成"}
              </span>
            )}
          </h3>
          <small role="status">{note}</small>
        </div>
        <div className="market-repair-buttons">
          {active && job ? (
            confirm === job.job_id ? (
              <>
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => setConfirm("")}
                >
                  返回
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => act("cancel")}
                >
                  确认结束核对
                </button>
              </>
            ) : (
              <>
                {!state.stale && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy || (paused && !!blocked)}
                    onClick={() => act(paused ? "resume" : "pause")}
                  >
                    {paused ? <Play size={14} /> : <Pause size={14} />}{" "}
                    {paused ? "继续核对" : "暂停核对"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => setConfirm(job.job_id)}
                >
                  <X size={14} />
                  结束核对
                </button>
              </>
            )
          ) : plan ? (
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              收起范围
            </button>
          ) : (
            state.available &&
            !blocked &&
            !historicalActive && (
              <button
                className="btn small market-repair-preview"
                type="button"
                disabled={busy}
                onClick={() => act("preview")}
              >
                <ListChecks size={15} />
                {sending === "preview"
                  ? "正在核对…"
                  : audit
                    ? "查看对照范围"
                    : "查看当日范围"}
              </button>
            )
          )}
          {!plan &&
            !active &&
            job &&
            !state.stale &&
            (finished || !!state.checked) && (
              <button
                type="button"
                className="stock-prepare-link"
                aria-expanded={show}
                onClick={() => expand(show ? "" : job.job_id)}
              >
                {show ? "收起明细" : "查看明细"}
                <ChevronDown size={14} />
              </button>
            )}
          {job && !plan && (
            <button
              className="stock-prepare-link"
              type="button"
              onClick={() => selectJob(job.job_id)}
            >
              任务记录 <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </div>
      {error && (
        <small className="daily-turnover-error" role="alert">
          {error}
        </small>
      )}
      {plan && (
        <div className="market-repair-detail">
          <div className="market-repair-row">
            <div className="daily-turnover-confirm">
              <strong>
                {plan.as_of}　{count(plan.total)} 只沪深股票
              </strong>
              <small>
                {audit
                  ? "只读取当日东财估值和本机原件。对照结果单独保存，筹码与整日覆盖保持原样。"
                  : "优先 " +
                    count(plan.priority) +
                    " 只。用东财估值核对腾讯收盘换手，每批最多 " +
                    plan.batch +
                    " 只。深交所列表仅提示股本差异。新浪最多复核 " +
                    plan.exceptions +
                    " 只，30 秒后不再发起复核。未通过的个股保留缺口。"}
              </small>
            </div>
            <button
              type="button"
              className="btn small market-repair-preview"
              disabled={busy || historicalActive || !!blocked}
              onClick={() => act("start")}
            >
              <Play size={14} />
              {sending === "start"
                ? "正在提交…"
                : audit
                  ? "开始对照"
                  : "开始当日核对"}
            </button>
          </div>
        </div>
      )}
      {show && job && (
        <div className="market-repair-detail">
          <div className="market-repair-row">
            <strong>
              已核对 {count(state.checked)} / {count(state.total)} 只
            </strong>
            <small>
              {audit
                ? "本机原件 " + count(state.reused) + " 只"
                : "已单独复核 " + count(state.reviewed) + " 只"}
            </small>
          </div>
          <div className="daily-turnover-track" aria-hidden="true">
            <span
              style={{
                width: (100 * (state.compared ?? 0)) / (state.total || 1) + "%",
              }}
            />
            <span
              style={{
                width: (100 * (state.pending ?? 0)) / (state.total || 1) + "%",
              }}
            />
          </div>
          <div className="daily-turnover-numbers">
            <span>
              估值候选 <b>{count(state.candidates)}</b>
            </span>
            <span>
              核对一致 <b>{count(state.compared)}</b>
            </span>
            <span>
              待核 <b>{count(state.pending)}</b>
            </span>
          </div>
          <small>
            {audit
              ? "对照按未复权成交股数与当日流通 A 股股本计算。差异超过 0.005 个百分点或缺少原件的个股列入待核。"
              : "估值仅用于核对。整日覆盖需核对完整名单、通过至少九成并覆盖当日报价的交易所。个股筹码核对 210 个交易日，只跳过已核实的全天停牌日。"}
            {state.review_note}
          </small>
          {!active && !!state.pending && (
            <Gaps key={job.job_id} id={job.job_id} daily />
          )}
        </div>
      )}
    </section>
  );
}
