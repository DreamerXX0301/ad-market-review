import { useState } from "react";
import { useVisibleReceipt } from "../../lib/useVisibleReceipt";
import { compactQuantity, num, percent } from "../../lib/format";
import type { TrendTarget } from "./stockTrendTarget";
import { useStockSamples } from "./useStockSamples";
import {
  latestLane,
  sampleAxis,
  sampleStep,
  stepExplanation,
  timeCN,
  tradingMinute,
  triggerIndex,
  type Lane,
  type QuoteSample,
} from "./stockSamples";
import { SamplePlayback, useSamplePlayback } from "./StockSamplePlayback";
import "./StockSamples.css";

export const laneTitle = { core: "核心观察", monitor: "盘中监控" };

function SamplePlot({
  points,
  trigger,
  through,
}: {
  points: QuoteSample[];
  trigger?: number;
  through?: string;
}) {
  const prices = points.map((p) => p.price);
  const lo = Math.min(...prices),
    hi = Math.max(...prices);
  const pad = Math.max(0.01, (hi - lo) * 0.08);
  const axis = sampleAxis(through);
  const x = (p: QuoteSample) => (tradingMinute(p.slot) / axis.span) * 100;
  const level = (price: number) =>
    ((hi + pad - price) / (hi - lo + 2 * pad)) * 100;
  const y = (p: QuoteSample) => level(p.price);
  const path = points
    .map((p) => (p.connected ? "L" : "M") + x(p) + " " + y(p))
    .join(" ");
  return (
    <div
      className="stock-sample-plot"
      role="img"
      aria-label={
        points.length + " 个报价留样，最高 " + num(hi) + "，最低 " + num(lo)
      }
    >
      <div className="sample-surface">
        <span className="sample-axis" style={{ top: level(hi) + "%" }}>
          {num(hi)}
        </span>
        {hi !== lo && (
          <span className="sample-axis" style={{ top: level(lo) + "%" }}>
            {num(lo)}
          </span>
        )}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <path
            d="M0 25H100M0 50H100M0 75H100M25 0V100M50 0V100M75 0V100"
            stroke="var(--border)"
            strokeWidth="1"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={path}
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {points.map(
          (p, i) =>
            (points.length < 50 ||
              !p.connected ||
              !points[i + 1]?.connected ||
              i === trigger) && (
              <i
                key={p.slot}
                data-trigger={i === trigger}
                style={{ left: x(p) + "%", top: y(p) + "%" }}
              />
            ),
        )}
      </div>
      <div className="sample-axis-times">
        <span>09:30</span>
        <span>{axis.middle}</span>
        <span>{axis.right}</span>
      </div>
    </div>
  );
}
function Timeline({
  points,
  target,
  fullDay,
}: {
  points: QuoteSample[];
  target: TrendTarget;
  fullDay: boolean;
}) {
  const playback = useSamplePlayback(points.length);
  const p = points[playback.end],
    step = sampleStep(points, playback.end);
  const trigger = target.trigger;
  const marker = trigger
    ? triggerIndex(points, trigger.at, (p) =>
        Math.max(p.received_at_ms, p.source_time_ms),
      )
    : -1;
  return (
    <>
      <div className="sample-details">
        <b>{p.slot} 档</b>
        <strong>
          {num(p.price)}{" "}
          <span
            className={p.change_pct > 0 ? "up" : p.change_pct < 0 ? "dn" : ""}
          >
            {percent(p.change_pct)}
          </span>
        </strong>
        {step ? (
          <>
            <span>较上档 {percent(step.change)}</span>
            <span>两档间成交 {compactQuantity(step.turnover, "元")}</span>
          </>
        ) : (
          <span>{stepExplanation(points, playback.end)}</span>
        )}
        <span>累计 {compactQuantity(p.turnover, "元")}</span>
      </div>
      <SamplePlot
        points={points.slice(0, playback.end + 1)}
        through={target.through}
        trigger={marker}
      />
      <SamplePlayback
        state={playback}
        time={p.slot}
        from={fullDay ? marker : undefined}
        unit="档"
      />
      <div className="trend-session-info">
        <span>
          扶摇 · {p.interval} 分钟采样 · 批次 {timeCN(p.source_time_ms)} · 接收{" "}
          {timeCN(p.received_at_ms)}
        </span>
        <span>按计划时刻排列，缺报和午休断开。仅反映采样点，档间未知。</span>
      </div>
      {p.queued_at_ms && p.started_at_ms && (
        <details className="sample-clock">
          <summary>本档时间明细</summary>
          <div>
            <span>任务登记 {timeCN(p.queued_at_ms)}</span>
            <span>开始 {timeCN(p.started_at_ms)}</span>
            <span>
              排队 {((p.started_at_ms - p.queued_at_ms) / 1000).toFixed(2)} 秒
            </span>
            <span>来源批次 {timeCN(p.source_time_ms)}</span>
            <span>本机接收 {timeCN(p.received_at_ms)}</span>
            {p.completed_at_ms != null && (
              <span>整批完成 {timeCN(p.completed_at_ms)}</span>
            )}
          </div>
          批次时间不等于单笔成交时间。回放以本机接收时刻为界，整批处理完成后才能在页面看到。
        </details>
      )}
    </>
  );
}

export function StockSampleTimeline({
  target,
  fullDay = false,
  compact = false,
  onDate,
}: {
  target: TrendTarget;
  fullDay?: boolean;
  compact?: boolean;
  onDate?: (date: string) => void;
}) {
  const { data, clock, busy, error, refresh } = useStockSamples({
    symbols: [target.symbol],
    day: target.date,
    through: target.through,
    until: target.through ? target.trigger?.at : undefined,
    detail: true,
  });
  const [selection, set] = useState<Lane>();
  const visible = useVisibleReceipt(
    "stock-samples",
    clock ? String(clock.requestStarted) : "",
    clock,
  );
  const row = data?.items[0];
  if (!row || !data) {
    if (error)
      return (
        <div className="sample-status" role="status">
          {error}{" "}
          <button className="link" type="button" onClick={refresh}>
            重试
          </button>
          {onDate && target.date && (
            <button
              className="link"
              type="button"
              onClick={() => onDate(target.date!)}
            >
              查看这天的分时
            </button>
          )}
        </div>
      );
    return busy ? (
      <div className="sample-status" role="status">
        正在读取本机留样…
      </div>
    ) : null;
  }
  if (compact && !row.core.length && !row.monitor.length && !data.issues.length)
    return null;
  const lane =
    selection && row[selection].length
      ? selection
      : target.alert && row.monitor.length
        ? "monitor"
        : latestLane(row);
  const points = row[lane];
  return (
    <div ref={visible} className="sample-timeline">
      <div className="trend-session-date">
        <strong>
          {compact
            ? "本机留样"
            : data.date + (target.through ? " · 截至 " + target.through : "")}
        </strong>
        {(Object.keys(laneTitle) as Lane[]).map((k) => (
          <button
            type="button"
            className="sample-option"
            aria-pressed={lane === k}
            disabled={!row[k].length}
            key={k}
            onClick={() => set(k)}
          >
            {laneTitle[k]} {row[k].length} 档
          </button>
        ))}
        {onDate && (
          <button
            type="button"
            className="link"
            onClick={() => onDate(data.date)}
          >
            查看这天的分时
          </button>
        )}
      </div>
      {points.length > 0 ? (
        <Timeline
          key={[data.date, data.snapshot_id, lane].join(":")}
          points={points}
          target={target}
          fullDay={fullDay}
        />
      ) : (
        <div className="sample-status">
          {data.issues.length
            ? "部分留档未通过核验，暂无可用报价。"
            : "所选范围没有可核验的采样。"}
          {!compact && " 可切换到分时查看分钟资料。"}
        </div>
      )}
      {points.length > 0 && data.issues.length > 0 && (
        <span role="status">部分留档无法核验，已跳过。</span>
      )}
    </div>
  );
}
