import { Activity } from "lucide-react";
import { dateTime, num, percent, tone } from "../../lib/format";
import type { CoreObservationView } from "./coreObservationApi";
import type { CoreTone } from "./coreObservationPresentation";
import { finite, record, rows, text } from "./coreObservationPresentation";
import { CoreStatusMark } from "./CoreSemanticText";
import "./CoreSamplingStatus.css";

const batchLabels: Record<string, string> = {
  succeeded: "采样完成",
  partial: "部分通过",
  failed: "采样失败",
  skipped: "已跳过",
  queued: "排队中",
  running: "接收中",
};
const reasonLabels: Record<string, string> = {
  invalid_quote: "采样报价不完整或无效",
  missing_source_clock: "来源时间缺失",
  outside_capture_window: "超出本分钟采样接收范围",
  stale_or_future_source: "来源时间超出采样范围",
  stale_or_invalid_security_clock: "单股报价时间无效或超出采样范围",
  same_time_conflict: "同一来源时间出现冲突报价",
  duplicate_or_reordered_source: "来源时间重复或顺序异常",
};
export function coreSamplingReason(value: unknown) {
  const reason = text(value);
  if (!reason) return "";
  return (
    reasonLabels[reason] ||
    (/[\u4e00-\u9fff]/.test(reason) ? reason : "采样原因待核验")
  );
}
const count = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;

/** Execution counts describe saved sampling work, independently of signal quality. */
export function coreSamplingExecution(value: unknown, date: string) {
  const supplied = record(value);
  const matchesDate = !supplied.date || supplied.date === date;
  const sampling = matchesDate ? supplied : {};
  const execution =
    record(sampling.execution).date === date ? record(sampling.execution) : {};
  const batch = record(sampling.last_batch);
  const samples = rows(sampling.samples).filter((sample) => {
    const tradeDate = record(sample.quote).trade_date;
    return !tradeDate || tradeDate === date;
  });
  const batchCount = count(execution.batch_count);
  const sampleCount = count(execution.sample_count);
  const status = text(batch.status);
  const executed =
    samples.length > 0 ||
    (sampleCount !== null && sampleCount > 0) ||
    ["succeeded", "partial", "failed"].includes(status) ||
    [
      execution.succeeded_batch_count,
      execution.partial_batch_count,
      execution.failed_batch_count,
    ].some((value) => (count(value) || 0) > 0);
  const state = text(sampling.state);
  const label = executed
    ? "已执行采样"
    : state === "disabled" || state === "not_enabled"
      ? "采样未开启"
      : ["queued", "running"].includes(status)
        ? "等待采样接收"
        : state === "historical"
          ? "该日无留存批次"
          : batchCount === 0
            ? "尚无采样批次"
            : "采样台账待核验";
  const statusTone: CoreTone = ["partial", "failed", "skipped"].includes(status)
    ? "caution"
    : executed
      ? "info"
      : "unknown";
  return {
    sampling,
    execution,
    batch,
    samples,
    batchCount,
    executed,
    label,
    statusTone,
    statusLabel:
      batchLabels[status] || (executed ? "批次状态待核验" : "尚无批次"),
    validSamples: count(execution.valid_sample_count),
    sampleCount,
    receivedAt:
      finite(execution.last_received_at_ms) && execution.last_received_at_ms > 0
        ? execution.last_received_at_ms
        : Math.max(
            0,
            ...samples.map((sample) => {
              const value = record(sample.quote).received_at_ms;
              return finite(value) && value > 0 ? value : 0;
            }),
          ) || null,
  };
}

export default function CoreSamplingStatus({
  view,
}: {
  view: CoreObservationView;
}) {
  const summary = coreSamplingExecution(view.sampling, view.date);
  const { sampling, execution, batch, samples } = summary;
  const latest = samples.slice(0, 5).map((sample) => {
    const quote = record(sample.quote),
      state = record(sample.state);
    return {
      sample,
      quote,
      state,
      id: text(quote.instrument_id),
      price:
        finite(quote.latest_price) && quote.latest_price > 0
          ? quote.latest_price
          : null,
      change: finite(quote.change_pct) ? quote.change_pct : null,
      reason: text(state.reason) || text(quote.reason),
    };
  });
  const names = new Map(
    [
      ...(view.research_pool || []),
      ...(view.observation_summary || []),
      ...view.candidates,
    ].map((candidate) => [candidate.instrument_id, candidate.name]),
  );
  return (
    <section className="core-sampling-status" aria-label="盘中采样执行">
      <header>
        <h2>
          <Activity size={15} aria-hidden="true" />
          盘中采样
        </h2>
        <CoreStatusMark tone={summary.statusTone}>
          {summary.label}
        </CoreStatusMark>
        <span>最近收口 {view.intraday_5m?.latest_window_end || "—"}</span>
        {text(sampling.state) === "historical" && <span>历史留存</span>}
        {["disabled", "not_enabled"].includes(text(sampling.state)) &&
          summary.executed && <span>当前采样已关闭</span>}
      </header>
      <div className="core-sampling-execution-counts">
        <span>
          全日批次 <b>{num(summary.batchCount, 0)}</b>
        </span>
        <span>成功 {num(count(execution.succeeded_batch_count), 0)}</span>
        <span>部分 {num(count(execution.partial_batch_count), 0)}</span>
        <span>失败 {num(count(execution.failed_batch_count), 0)}</span>
        <span>跳过 {num(count(execution.skipped_batch_count), 0)}</span>
        <span>等待 {num(count(execution.pending_batch_count), 0)}</span>
        <span>
          有效样本（按当时核验）<b>{num(summary.validSamples, 0)}</b> /{" "}
          {num(summary.sampleCount, 0)} 条
        </span>
      </div>
      <div className="core-sampling-execution-latest">
        <span>
          最近分钟{" "}
          {text(batch.slot_key) ? `${view.date} ${text(batch.slot_key)}` : "—"}
        </span>
        <CoreStatusMark tone={summary.statusTone}>
          {summary.statusLabel}
        </CoreStatusMark>
        <span>最近接收 {dateTime(summary.receivedAt)}</span>
      </div>
      <p className="core-note">
        {text(record(sampling.freshness).label) ||
          text(sampling.reason) ||
          "未取得所选日采样台账，缺口保留未知。"}
      </p>
      {(text(batch.reason) || text(execution.last_reason)) && (
        <p
          className="core-note"
          title={text(batch.reason) || text(execution.last_reason)}
        >
          最近批次说明：
          {coreSamplingReason(batch.reason || execution.last_reason)}
        </p>
      )}
      {latest.length > 0 && (
        <div className="core-sampling-quote-strip">
          <span>分钟留存 · {text(batch.slot_key) || "分钟待核验"}</span>
          <ul aria-label="最近分钟留存报价">
            {latest.map(({ id, price, change }, index) => (
              <li key={id || index} title={id}>
                <strong>{names.get(id) || id || "对象待核验"}</strong>
                <b className={tone(change)}>
                  {price === null ? "—" : `${num(price, 2)}元`}
                </b>
                <span className={tone(change)}>{percent(change)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {latest.length > 0 && (
        <details className="core-sampling-latest-samples">
          <summary>留存时刻与核验依据 · {latest.length}只</summary>
          <div>
            {latest.map(
              ({ sample, quote, state, id, price, change, reason }, index) => {
                return (
                  <article key={id || index}>
                    <header>
                      <strong>{names.get(id) || id || "对象待核验"}</strong>
                      {names.has(id) && <small>{id}</small>}
                      <span>
                        分钟留存价 <b>{num(price, 2)}</b>
                      </span>
                      <span className={tone(change)}>{percent(change)}</span>
                    </header>
                    <div className="core-sampling-sample-state">
                      <CoreStatusMark
                        tone={state.valid === true ? "info" : "caution"}
                      >
                        {state.valid === true
                          ? "当时批次通过"
                          : state.valid === false
                            ? "当时未通过"
                            : "原有效性待核验"}
                      </CoreStatusMark>
                      <CoreStatusMark
                        tone={
                          sample.current_valid === true ? "info" : "unknown"
                        }
                      >
                        {sample.current_valid === true
                          ? "最近窗口内样本有效"
                          : "当前样本待核验"}
                      </CoreStatusMark>
                    </div>
                    <p title={reason || undefined}>
                      {coreSamplingReason(reason) ||
                        (state.valid === true
                          ? "已通过当时采样核验"
                          : "当时采样有效性与具体原因待核验。")}
                    </p>
                    {text(sample.current_reason) && (
                      <p title={text(sample.current_reason)}>
                        当前核验：{coreSamplingReason(sample.current_reason)}
                      </p>
                    )}
                    <small>
                      批次来源 {dateTime(quote.source_time_ms)} · 应用接收{" "}
                      {dateTime(quote.received_at_ms)}
                    </small>
                    <small>
                      逐股报价时刻{" "}
                      {quote.quote_time_ms
                        ? dateTime(quote.quote_time_ms)
                        : "未核验"}
                      {text(quote.source_id) &&
                        ` · 来源 ${text(quote.source_id)}`}
                    </small>
                  </article>
                );
              },
            )}
          </div>
        </details>
      )}
      <small className="core-sampling-signal-boundary">
        分钟留存独立于收盘依据；采样核验不代表弱转强或参与信号。
      </small>
    </section>
  );
}
