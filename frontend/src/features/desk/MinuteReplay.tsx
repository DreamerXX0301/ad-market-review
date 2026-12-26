import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import { compactQuantity, num, percent, tone } from "../../lib/format";
import { clamp } from "./studioGeometry";
import {
  completedMinutes,
  PRICE_TREND,
  type MinuteMode,
} from "./stockTapeModel";
import { MinutePlot, type PlotSettings } from "./MinutePlot";
import { busiest, stamp, type MinuteWindow } from "./minuteSeries";

const price = (n: number | null) => num(n);
const ratio = (n: number, base: number) => (n / base - 1) * 100;

/** A verified window only. This view never starts a request or a collection. */
export function MinuteReplay({
  mode,
  windowData,
  cutoff,
  seek,
  settings,
}: {
  mode: MinuteMode;
  windowData: MinuteWindow;
  cutoff: string | null;
  seek: (to: string | null) => void;
  settings: PlotSettings;
}) {
  const { rows: data, sessions, dates } = windowData;
  const count = data.length,
    multi = dates.length > 1;
  const limit = completedMinutes(data, cutoff);
  const [playing, play] = useState(false);
  const [speed, setSpeed] = useState(500);
  const [point, setPoint] = useState<string | null>(null);
  const nextTime = limit + 1 >= count ? null : stamp(data[limit]);
  useEffect(() => {
    if (!playing) return;
    if (limit >= count) {
      play(false);
      return;
    }
    const id = window.setTimeout(() => seek(nextTime), speed);
    return () => window.clearTimeout(id);
  }, [playing, speed, count, limit, nextTime, seek]);
  useEffect(() => {
    const stop = () => {
      if (document.hidden) play(false);
    };
    document.addEventListener("visibilitychange", stop);
    return () => document.removeEventListener("visibilitychange", stop);
  }, []);
  const visible = useMemo(
    () => (limit === data.length ? data : data.slice(0, limit)),
    [data, limit],
  );
  const peak = useMemo(() => busiest(visible), [visible]);
  // A late lookback can prepend bars while the user is inspecting a candle.
  const where = point ? visible.findIndex((r) => stamp(r) === point) : -1;
  const focus = where < 0 ? null : where;
  const read = useCallback(
    (i: number | null) => {
      setPoint(i != null && visible[i] ? stamp(visible[i]) : null);
    },
    [visible],
  );
  if (!count) return <p role="alert">没有符合该周期的完整分钟柱。</p>;
  const last = visible.at(-1);
  const b = visible[clamp(focus ?? limit - 1, 0, limit - 1)];
  const session = b && sessions.get(b.date);
  function change(to: number) {
    read(null);
    play(false);
    seek(to >= count ? null : stamp(data[clamp(to, 1, count) - 1]));
  }
  return (
    <>
      {b && session && last ? (
        <>
          <div
            className="minute-ticker minute-readout"
            aria-label="当前分钟读数"
          >
            <span className="minute-context">
              <strong>
                {b.date}　{b.time}
              </strong>
              <b className={tone(b.close - b.reference)}>
                {percent(ratio(b.close, b.reference))}
              </b>
              <span className="minute-average">
                均价 <b>{price(b.mean)}</b>
              </span>
            </span>
            <span className="minute-prices">
              {b.open !== null && (
                <span>
                  开 <b>{price(b.open)}</b>
                </span>
              )}
              {session.format === PRICE_TREND ? (
                <span>
                  累计量 <b>{compactQuantity(b.traded, "股")}</b>
                </span>
              ) : (
                <>
                  <span>
                    高 <b className="up">{price(b.high)}</b>
                  </span>
                  <span>
                    低 <b className="down">{price(b.low)}</b>
                  </span>
                </>
              )}
              <span>
                {mode === "line" ? "价" : "收"}{" "}
                <b className={tone(b.close - b.reference)}>{price(b.close)}</b>
              </span>
            </span>
            <span className="minute-activity">
              <span>
                量 <b>{compactQuantity(b.volume, "股")}</b>
              </span>
              <span>
                额 <b>{compactQuantity(b.amount, "元")}</b>
              </span>
              <span>
                <span className="minute-day-label">日内</span>累计{" "}
                <b>{compactQuantity(b.totalAmount, "元")}</b>
              </span>
            </span>
            {peak >= 0 && (
              <button
                type="button"
                className="minute-peak"
                title="定位当前可见范围内成交额最高的时段，按整段成交额比较，不代表单笔委托或主力净额"
                onClick={() => {
                  play(false);
                  read(peak);
                }}
              >
                最大成交额 {multi ? visible[peak].date.slice(5) + " " : ""}
                {visible[peak].time} ·{" "}
                {compactQuantity(visible[peak].amount, "元")}
              </button>
            )}
          </div>
          <MinutePlot
            line={mode === "line"}
            multi={multi}
            settings={settings}
            rows={visible}
            total={(data[count - 1]?.slot ?? count - 1) + 1}
            focus={focus}
            read={read}
          />
          <div className="minute-meta minute-readout-notes">
            <span className="minute-reference">
              {session.previous_close ? "昨收" : "开盘基准"}{" "}
              <b>{price(b.reference)}</b>
              {multi && " · 右轴按首日基准"}
            </span>
            <span>
              {multi ? b.date.slice(5) + " " : ""}截至 {b.time} ·{" "}
              {compactQuantity(b.traded, "股")} ·{" "}
              {compactQuantity(b.totalAmount, "元")}
            </span>
            {!cutoff && (
              <span
                className="minute-delta"
                title="成交量统一为股，保留整日与日线的累计差额，不调整原始柱。"
              >
                整日较日线 {num(session.volume_delta, 0)} 股 /{" "}
                {num(session.amount_delta)} 元
              </span>
            )}
            <span className="minute-provenance">
              {session.source || "东方财富"} ·{" "}
              {session.line_only
                ? session.format === PRICE_TREND
                  ? "分时价 · 无分钟高低"
                  : "分时点，含 09:30"
                : session.format === "eastmoney-minute-detail-v1"
                  ? mode !== "line" && mode > 1
                    ? "逐分钟明细聚合 · 含开盘竞价"
                    : "逐分钟明细 · 竞价并入 09:31"
                  : session.step +
                    " 分钟" +
                    (mode !== "line" && mode > session.step
                      ? "聚合"
                      : "原始柱")}{" "}
              · 未复权{session.expires_ms && " · 指标暂存"}
            </span>
          </div>
        </>
      ) : (
        <div role="status" className="minute-await">
          <strong>{cutoff}</strong>
          <span>
            {mode === "line"
              ? "首个分时点在 "
              : "首根 " + mode + " 分钟 K 收于 "}
            {stamp(data[0])}
          </span>
          <small>可点下一根继续回放，或切换到更短的周期。</small>
        </div>
      )}
      <div className="minute-replay" role="group" aria-label="盘中回放">
        <button
          type="button"
          aria-label="回到第一根"
          title="回到第一根"
          onClick={() => change(1)}
        >
          <RotateCcw size={14} />
        </button>
        <button
          type="button"
          aria-label="上一根"
          disabled={limit <= 1}
          onClick={() => change(limit - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="minute-play"
          onClick={() => {
            read(null);
            if (limit === count) seek(stamp(data[0]));
            play(!playing);
          }}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
          {playing ? "暂停" : limit === count ? "盘中回放" : "继续"}
        </button>
        <button
          type="button"
          aria-label="下一根"
          disabled={limit === count}
          onClick={() => change(limit + 1)}
        >
          <ChevronRight size={16} />
        </button>
        <input
          type="range"
          min={limit === 0 ? 0 : 1}
          max={count}
          value={limit}
          aria-label="回放进度"
          aria-valuetext={cutoff ?? last?.time}
          onChange={(event) => change(Number(event.target.value))}
        />
        <output>
          {cutoff ? cutoff.slice(multi ? 5 : 11) : last?.time} · {limit}/{count}
        </output>
        <select
          aria-label="回放速度"
          value={speed}
          onChange={(event) => setSpeed(Number(event.target.value))}
        >
          <option value={1000}>1×</option>
          <option value={500}>2×</option>
          <option value={200}>5×</option>
          <option value={100}>10×</option>
        </select>
        <button
          type="button"
          aria-label="跳至收盘"
          disabled={limit === count}
          onClick={() => change(count)}
        >
          <SkipForward size={15} />
        </button>
      </div>
    </>
  );
}
