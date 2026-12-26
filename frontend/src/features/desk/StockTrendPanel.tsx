import { useEffect, useState } from "react";
import { usePageActive } from "../../lib/api";
import { createPortal } from "react-dom";
import { Modal } from "../../components/UI";
import { compactQuantity, num, percent } from "../../lib/format";
import { timeCN, triggerIndex } from "./stockSamples";
import { StockSampleTimeline } from "./StockSampleTimeline";
import { SamplePlayback, useSamplePlayback } from "./StockSamplePlayback";
import {
  AmountToggle,
  MinutePlot,
  TrendReadout,
  type PlotSettings,
} from "./MinutePlot";
import { busiest } from "./minuteSeries";
import { useStockSession } from "./useStockSession";
import type { TrendTarget } from "./stockTrendTarget";
import "./StockTape.css";
import "./StockTrendPanel.css";

type Props = { target: TrendTarget; close: () => void };
export default function StockTrendPanel({ target, close }: Props) {
  const [fullDay, expand] = useState(false);
  const [samples, showSamples] = useState(!!target.samples);
  const [day, pin] = useState(target.date);
  const active = usePageActive();
  useEffect(() => {
    // Retained desk pages can stay mounted after navigation. When the
    // sample-only view is open it has no live session to dismiss its portal.
    if (samples && !active) close();
  }, [samples, active, close]);
  const through = fullDay ? undefined : target.through;
  const scope = { ...target, date: day, through };
  const identity = [target.symbol, day, through].join("|");
  const trigger = target.trigger;
  const name =
    target.name && target.name !== target.symbol
      ? target.name + "　" + target.symbol
      : target.symbol;
  return createPortal(
    <Modal wide title={name + " · 分时"} onClose={close}>
      <div
        className="modal-body stock-trend-panel"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {trigger && (
          <div className="trend-trigger">
            <strong>{trigger.title || "盘中提醒"}</strong>
            <span>触发 {timeCN(trigger.at)}</span>
            <b>{num(trigger.price)} 元</b>
            <span>{percent(trigger.change)}</span>
            <span>原档报价，可能与分钟末价不同</span>
          </div>
        )}
        {target.alert && target.through && (
          <div className="trend-alert-scope">
            <button
              type="button"
              aria-pressed={!fullDay}
              onClick={() => expand(false)}
            >
              截至提醒 {target.through}
            </button>
            <button
              type="button"
              aria-pressed={fullDay}
              onClick={() => expand(true)}
            >
              {samples ? "全天留样" : "查看全天"}
            </button>
          </div>
        )}
        {samples ? (
          <StockSampleTimeline
            key={identity}
            target={scope}
            fullDay={fullDay}
            onDate={(date) => {
              pin(date);
              showSamples(false);
            }}
          />
        ) : (
          <SessionView
            key={identity}
            target={scope}
            onSamples={(date) => {
              pin(date);
              showSamples(true);
            }}
            close={close}
          />
        )}
      </div>
    </Modal>,
    document.body,
  );
}

function SessionView({
  target,
  close,
  onSamples,
}: Props & { onSamples: (day: string) => void }) {
  const { view, busy, message, request } = useStockSession(target, close);
  const value = view?.value,
    all = view?.rows ?? [];
  const playback = useSamplePlayback(all.length);
  const replay = value?.origin !== "live" && all.length > 1;
  const rows =
    replay && playback.end < all.length - 1
      ? all.slice(0, playback.end + 1)
      : all;
  const from =
    target.trigger && !target.through && value
      ? triggerIndex(all, target.trigger.at, (r) =>
          Date.parse(r.date + "T" + r.time + ":00+08:00"),
        )
      : undefined;
  const [focus, read] = useState<number | null>(null);
  const [settings, change] = useState<PlotSettings>({
    metric: "amount",
    kd: null,
    macd: false,
  });
  const b = rows[focus ?? -1] ?? rows.at(-1);
  const peak = busiest(rows);
  const source =
    value?.origin === "history"
      ? "单日暂存"
      : value?.origin === "live"
        ? "盘中暂存"
        : "收盘留档";
  const cutoff = target.through;
  return (
    <>
      <div className="trend-session-date">
        <strong>
          {value?.date || target.date || "核对日期中"}
          {cutoff ? " · 截至 " + cutoff : ""}
        </strong>
        {value && !!b && (
          <button
            type="button"
            className="sample-option"
            onClick={() => onSamples(value.date)}
          >
            留样回放
          </button>
        )}
        {!!b && (
          <>
            <span>
              {value?.series === "intraday"
                ? "分时点"
                : value?.resolution + " 分钟收盘线"}{" "}
              · {rows.length} 点
            </span>
            <span>
              {source} · {value?.source}
            </span>
            <AmountToggle settings={settings} change={change} />
          </>
        )}
      </div>
      {b && value ? (
        <div className="trend-session-body">
          <TrendReadout row={b} previous={!!value.previous_close} />
          <MinutePlot
            line
            multi={false}
            rows={rows}
            total={
              value.series === "intraday"
                ? 241
                : value.series === "m5"
                  ? 48
                  : 240
            }
            focus={focus}
            read={read}
            settings={settings}
          />
          {replay && (
            <SamplePlayback
              state={playback}
              time={rows.at(-1)!.time}
              from={from}
              onMove={() => read(null)}
            />
          )}
          <div className="trend-session-foot">
            <span>
              截至 {rows.at(-1)!.time} 共{" "}
              {compactQuantity(rows.at(-1)!.traded, "股")} ·{" "}
              {compactQuantity(rows.at(-1)!.totalAmount, "元")}
            </span>
            {peak >= 0 && (
              <button
                type="button"
                title="此时段全部成交金额，不能判断单笔大单"
                onClick={() => read(peak)}
              >
                最大成交额 {rows[peak].time} ·{" "}
                {compactQuantity(rows[peak].amount, "元")}
              </button>
            )}
          </div>
          <div className="trend-session-info">
            <span>
              北京时间 · 未复权
              {value.series === "m5" ? " · 每 5 分钟一个点" : ""}
              {value.origin === "live" && " · 免费来源可能延迟"}
              {value.origin === "history" && " · 最多暂存 15 天"}
            </span>
            {message && <span role="status">{message}</span>}
          </div>
        </div>
      ) : (
        <>
          {value && !busy && (
            <StockSampleTimeline
              compact
              target={{ ...target, date: value.date }}
              fullDay={!target.through}
            />
          )}
          <div
            className="trend-session-empty"
            data-with-samples={!!value && !busy}
          >
            <strong role="status">{message || "尚无这天的可用分时"}</strong>
            {value?.can_lookup && (
              <>
                <p>
                  仅查询这只股票选中的一天。优先核对分时点，可用时提供 5
                  分钟收盘线。临时文件最多保留 15 天。
                </p>
                <button
                  type="button"
                  className="btn gold"
                  disabled={busy}
                  onClick={request}
                >
                  {busy ? "正在查询…" : "查询这一天"}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
