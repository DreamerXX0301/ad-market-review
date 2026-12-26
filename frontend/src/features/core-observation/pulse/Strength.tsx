import { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type { ChainRow, Desk } from "./model";
import { fmt, pct, tint } from "./model";
import { useHub } from "./Hub";
import { P, Note, Seg } from "./Ui";
import OverlaySearch from "./OverlaySearch";
import StrengthPlot from "./StrengthPlot";
import StrengthMinutes from "./StrengthMinutes";
import { fiveMinuteRows, strengthWindow } from "./comparisonMinutes";
import { Quantity } from "./VolumePane";
import {
  aligned,
  chooseClock,
  clocks,
  minuteAt,
  palette,
  readout,
  type ClockKind,
  type Line,
} from "./comparisonGrid";
import { useStrength } from "./useStrength";
import "./strength.css";

type Props = {
  ctx: Desk;
  topic?: string;
  scope: ChainRow[];
  ids: string[];
  onChange: (ids: string[]) => void;
  mask: (value: boolean) => void;
};
type Display = ClockKind | "five";
const empty: Line[] = [];
function origin(row: Line, clock: ClockKind) {
  if (clock === "tape") {
    const { points, step, receipt, request } = row.tape;
    if (!points.length) return "未留存";
    return receipt?.line_only || request
      ? "分时 · " + points.length + " 点"
      : step + " 分钟 · " + points.length + " 根";
  }
  return clock === "samples"
    ? (row.samples.length
        ? [...new Set(row.samples.map((q) => q.step).filter(Boolean))]
            .sort()
            .join("/") + " 分钟 · "
        : "") +
        row.samples.length +
        " 次留样"
    : row.snapshots.length + " 档";
}

export default function Strength({
  ctx,
  scope,
  ids,
  topic,
  onChange,
  mask,
}: Props) {
  const hub = useHub();
  const [option, select] = useState<Display | null>(null);
  const [statistics, showStatistics] = useState(false);
  const [since, start] = useState(""),
    [fixed, hold] = useState(""),
    [hover, point] = useState("");
  const [highlight, light] = useState("");
  const read = useStrength(ctx, ids);
  const received = read.data?.rows ?? empty;
  const hasMinute = received.some(
    (r) => r.tape.points.length && r.tape.step === 1,
  );
  const hasFive = received.some(
    (r) =>
      r.tape.five?.points.length || (r.tape.step === 5 && r.tape.points.length),
  );
  const selectableFive = hasFive && hasMinute;
  const display =
    option === "five" && !selectableFive
      ? chooseClock(received)
      : (option ?? chooseClock(received));
  const clock = display === "five" ? "tape" : display;
  const rows = useMemo(
    () => (display === "five" ? fiveMinuteRows(received) : received),
    [display, received],
  );
  const single = useMemo(
    () =>
      rows.length === 1 && clock === "tape"
        ? strengthWindow(rows[0], ctx.date, ctx.slot, ctx.following)
        : null,
    [rows, clock, ctx.date, ctx.slot, ctx.following],
  );
  const model = useMemo(() => aligned(rows, clock), [rows, clock]);
  const from = model.shared.includes(since) ? since : "";
  const selected = hover || fixed;
  const t =
    selected && model.times.includes(selected) && selected >= from
      ? selected
      : model.latest;
  const current = readout(model, t, from);
  const focus = ids[0];
  const choices = new Map<string, string>();
  const add = (id: string, name: string) => {
    if (name && !ids.includes(id)) choices.set(id, name);
  };
  for (const entry of ctx.overview.stocks)
    if (topic && (entry.key === topic || entry.also.includes(topic)))
      add(entry.id, entry.name);
  const groups = hub?.current.get(focus)?.group_ids;
  if (groups?.length)
    for (const m of hub?.current.values() || [])
      if (m.group_ids.some((g) => groups.includes(g)))
        add(m.instrument_id, m.name);
  for (const m of hub?.current.values() || []) add(m.instrument_id, m.name);
  for (const r of scope) if (r.hit && !r.check) add(r.id, r.name);
  function reset() {
    point("");
    hold("");
    start("");
    light("");
  }
  function setGroup(next: string[]) {
    reset();
    showStatistics(false);
    select(null);
    onChange(next);
  }
  function include(id: string) {
    if (ids.length < 4 && !ids.includes(id)) setGroup([...ids, id]);
  }
  const lastMinute = minuteAt(model.any.at(-1) ?? "");
  const range = model.times.filter(
    (s) => s >= from && minuteAt(s) <= lastMinute,
  );
  const index = range.indexOf(t);
  const gap =
    current.rank.length > 1
      ? current.rank[0].value! - current.rank[1].value!
      : null;
  const dense = rows.filter((r) => r.tape.points.length);
  const label = !hasMinute && hasFive ? "5 分钟" : "分时";
  const labelOf = (id: string) =>
    rows.find((r) => r.id === id)?.name ||
    scope.find((r) => r.id === id)?.name ||
    hub?.current.get(id)?.name ||
    id.slice(0, 6);
  const switchable = rows.some((r) => r.tape.request?.allowed);
  const order = read.data?.order;
  const quoted = model.lines.filter((r) => r.quotes.has(t)).length;
  const sealVisible = !selected || t === model.latest;
  const taps = read.interval === "1" ? 242 : 50;
  return (
    <div className="cp-strength">
      <div className="cp-row cp-st-controls">
        <div className="cp-inline">
          {ids.length < 4 ? (
            <OverlaySearch
              ctx={ctx}
              focus={focus}
              scope={scope}
              exclude={ids}
              select={include}
            />
          ) : (
            <small>已选 4 只 · 移除后可添加</small>
          )}
          {ids.length < 4 &&
            Array.from(choices)
              .slice(0, 2)
              .map(([id, name]) => (
                <button
                  type="button"
                  key={id}
                  className="cp-link cp-quick-compare"
                  onClick={() => include(id)}
                >
                  <Plus size={13} />
                  {name}
                </button>
              ))}
        </div>
        <div className="cp-inline">
          {single && statistics && (
            <button
              type="button"
              className="cp-link"
              onClick={() => {
                reset();
                showStatistics(false);
              }}
            >
              返回走势
            </button>
          )}
          <Seg<Display>
            label="分时数据"
            value={display}
            options={[
              ["tape", label],
              ...(selectableFive ? ([["five", "5 分钟"]] as const) : []),
              ["samples", "分钟留样"],
              ["snapshots", "分档快照"],
            ]}
            onChange={(c) => {
              reset();
              showStatistics(false);
              select(c);
            }}
          />
          <button
            className="cp-icon"
            onClick={read.reload}
            disabled={read.loading}
            aria-label="重新核验分时"
          >
            <RefreshCw size={15} className={read.loading ? "cp-busy" : ""} />
          </button>
        </div>
      </div>
      {ctx.following && (
        <div className="cp-row cp-st-live">
          <span>
            <i />
            {read.enabled ? "前台更新中" : "自动跟随已留存行情"}　
            {read.data?.through?.slice(11, 19)}
          </span>
          {(read.enabled || switchable) && (
            <div className="cp-inline">
              <small>仅当前窗口 · 隐藏或打开完整图后停止主动采集</small>
              <Seg
                label="前台分时间隔"
                value={read.interval}
                options={[
                  ["1", "1 分钟"],
                  ["5", "5 分钟"],
                ]}
                onChange={read.setInterval}
              />
              <button
                type="button"
                className="cp-btn"
                disabled={!read.enabled && read.wait}
                onClick={read.toggle}
              >
                {read.enabled
                  ? "停止主动更新"
                  : read.wait
                    ? "等待下一分钟"
                    : read.retry
                      ? "重新开启更新"
                      : "开启分时更新"}
              </button>
            </div>
          )}
        </div>
      )}
      {ctx.following && (read.enabled || switchable) && (
        <small className="cp-st-cost">
          默认只读已留存数据。开启后逐股申请临时分时，整日每股最多 {taps}{" "}
          个时点，当前 {ids.length} 只合计最多 {ids.length * taps} 次任务申请。
          同股同分钟不重复提交。名单批量留样在采集设置中单独管理。
        </small>
      )}
      {read.halt && <Note error={read.halt} />}
      {read.error && <Note error={read.error} reload={read.reload} />}
      {!rows.length && ids.length > 1 && (
        <div className="cp-inline">
          {ids.slice(1).map((id) => (
            <button
              className="cp-btn"
              key={id}
              onClick={() => setGroup(ids.filter((k) => k !== id))}
            >
              {labelOf(id)}
              <X size={13} />
            </button>
          ))}
        </div>
      )}
      {!rows.length && !read.error && (
        <Note>正在核验 {ids.length} 只股票的同日行情…</Note>
      )}
      {single && !statistics && (
        <StrengthMinutes
          key={ctx.date + "|" + ctx.slot + "|" + focus}
          row={rows[0]}
          view={single}
          compare={() => showStatistics(true)}
          mask={mask}
        />
      )}
      {rows.length > 0 && (!single || statistics) && (
        <>
          <section className="cp-st-card">
            <div
              className="cp-st-key"
              style={{ "--series": rows.length } as React.CSSProperties}
            >
              {current.rows.map(({ line: r, value, current: q }, i) => (
                <div
                  key={r.id}
                  onMouseEnter={() => light(r.id)}
                  onMouseLeave={() => light("")}
                >
                  <button
                    type="button"
                    className="cp-st-name"
                    onClick={() => {
                      if (i) setGroup([r.id, ...ids.filter((s) => s !== r.id)]);
                    }}
                    title={i ? "切换为主股" : "主股"}
                    disabled={!i}
                  >
                    <i style={{ background: palette[i] }} />
                    <b>{r.name}</b>
                    {!i ? <small>主股</small> : <ArrowLeftRight size={13} />}
                  </button>
                  <strong className={tint(value)}>{pct(value)}</strong>
                  <small>{q ? fmt(q.price) : "当前缺档"}</small>
                  {i > 0 && (
                    <button
                      type="button"
                      className="cp-st-remove"
                      aria-label={"移除" + r.name}
                      onClick={() => setGroup(ids.filter((k) => k !== r.id))}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
              {ids.length === 1 && (
                <small className="cp-st-hint">
                  搜索或点上方个股，最多同时比较 4 只
                </small>
              )}
            </div>
            {model.any.length ? (
              <>
                <StrengthPlot
                  key={clock + ":" + ids.join(",")}
                  model={model}
                  clock={clock}
                  focus={t}
                  since={from}
                  mark={point}
                  pin={(s) => {
                    hold(s);
                    point("");
                  }}
                  highlight={highlight}
                />
                <div className="cp-row cp-st-scrub">
                  <button
                    className="cp-icon"
                    aria-label="前一时点"
                    disabled={index <= 0}
                    onClick={() => hold(range[index - 1])}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <input
                    aria-label="分时比较时点"
                    aria-valuetext={t}
                    type="range"
                    min="0"
                    max={range.length - 1}
                    value={Math.max(0, index)}
                    onChange={(e) => hold(range[+e.target.value])}
                  />
                  <button
                    className="cp-icon"
                    aria-label="后一时点"
                    disabled={index < 0 || index >= range.length - 1}
                    onClick={() => hold(range[index + 1])}
                  >
                    <ChevronRight size={15} />
                  </button>
                  <b>{t}</b>
                  <button
                    className="cp-link"
                    disabled={!fixed && !from}
                    onClick={reset}
                  >
                    回到最新
                  </button>
                  <button
                    className="cp-btn"
                    disabled={
                      !from &&
                      (!model.shared.includes(t) || t >= model.shared.at(-1)!)
                    }
                    onClick={() => {
                      if (from) {
                        reset();
                        return;
                      }
                      start(t);
                      hold("");
                      point("");
                    }}
                  >
                    <Crosshair size={14} />
                    {from ? "恢复昨收基准" : "设为起点"}
                  </button>
                </div>
                <div className="cp-row cp-st-summary">
                  <strong>
                    {!model.shared.includes(t)
                      ? "该时点报价不齐，暂停排名"
                      : gap === null
                        ? model.used === 1 && ids.length > 1
                          ? "仅一只有报价，暂无排名"
                          : clocks[clock] + "走势"
                        : gap < 0.005
                          ? current.rank[0].line.name +
                            " 与 " +
                            current.rank[1].line.name +
                            " 涨幅相当"
                          : current.rank[0].line.name +
                            " 领先 " +
                            current.rank[1].line.name +
                            " " +
                            fmt(gap) +
                            " 个百分点"}
                  </strong>
                  <small>
                    {from ? from + " 至 " + t : "相对昨收"} · 有报价 {quoted}/
                    {ids.length} 只 ·{" "}
                    {current.grid.length === 1
                      ? "仅 1 个共同点，回撤与反弹待核"
                      : current.grid.length + " 个共同点"}
                  </small>
                </div>
              </>
            ) : (
              <div className="cp-st-no-data">
                当前没有可核验的{clocks[clock]}。
                {model.lines.some((r) => r.snapshots.length)
                  ? "可切换到分档快照。"
                  : "未用其他日期的行情补齐。"}
              </div>
            )}
          </section>
          {sealVisible && order?.by && (
            <div className="cp-st-seals">
              <b>
                {order.by === "first"
                  ? "已核首封"
                  : order.by === "reported"
                    ? "来源报时"
                    : "首次观测封板"}
              </b>
              <strong>
                {order.time}　{order.ids.map(labelOf).join("、")}
                {order.ids.length > 1 ? " 并列" : ""}
              </strong>
              <span>
                覆盖 {order.verified}/{order.total} 只已见封板股 ·{" "}
                {order.by !== "first"
                  ? "不能据此判断首封顺序"
                  : order.source +
                    " " +
                    order.available?.slice(11, 19) +
                    " 可见"}
              </span>
            </div>
          )}
          <div className="cp-row cp-st-caption">
            <h3>
              {t || "当日"}{" "}
              <small>
                {from ? "自 " + from + " 起" : "相对昨收"} · 同时点比较
              </small>
            </h3>
            <small>
              {clock === "snapshots"
                ? "同批次比较，区间额取相邻快照之差"
                : clock === "samples"
                  ? "量额取相邻留样之差，午休和重新采样处断开"
                  : "按交易分钟对齐，午休压缩"}{" "}
              · 缺档留空
            </small>
          </div>
          <div className="cp-scroll">
            <table className="cp-table cp-st-table">
              <thead>
                <tr>
                  <th>个股</th>
                  <th>昨收</th>
                  <th>{from ? "区间涨幅" : "涨幅"}</th>
                  <th>与主股差距</th>
                  {clock !== "snapshots" && (
                    <th>{clock === "tape" ? "成交量" : "区间量"}</th>
                  )}
                  <th>{clock === "tape" ? "成交额" : "区间额"}</th>
                  <th>距高点回落</th>
                  <th>低点反弹</th>
                  <th>最高时点</th>
                  <th>封板记录</th>
                  <th>数据覆盖</th>
                </tr>
              </thead>
              <tbody>
                {current.rows.map(
                  (
                    {
                      line: r,
                      gap,
                      pullback,
                      rebound,
                      peak,
                      value,
                      current: q,
                    },
                    i,
                  ) => (
                    <tr
                      key={r.id}
                      onMouseEnter={() => light(r.id)}
                      onMouseLeave={() => light("")}
                    >
                      <td>
                        <button
                          className="cp-link"
                          disabled={!i}
                          onClick={() =>
                            setGroup([r.id, ...ids.filter((s) => s !== r.id)])
                          }
                        >
                          {r.name}
                        </button>
                        <small>
                          {r.id.slice(0, 6)} · {r.venue}
                        </small>
                      </td>
                      <td>{fmt(r.base)}</td>
                      <td>
                        <P v={value} />
                      </td>
                      <td className={tint(gap)}>
                        {!i
                          ? "基准股"
                          : gap == null
                            ? "—"
                            : (gap > 0 ? "+" : "") + fmt(gap) + " 个百分点"}
                      </td>
                      {clock !== "snapshots" && (
                        <td>
                          <Quantity
                            metric="volume"
                            value={r.trades.get(t)?.volume}
                          />
                        </td>
                      )}
                      <td>
                        <Quantity
                          metric="amount"
                          value={r.trades.get(t)?.amount}
                        />
                      </td>
                      <td>
                        <P v={pullback} />
                      </td>
                      <td>
                        <P v={rebound} />
                      </td>
                      <td>{peak || "—"}</td>
                      <td>
                        {sealVisible && r.seal ? (
                          <>
                            <b>
                              {r.seal.first ||
                                r.seal.reported ||
                                r.seal.observed ||
                                "—"}
                            </b>
                            <small>
                              {r.seal.first
                                ? "明确首封"
                                : r.seal.reported
                                  ? "来源报时"
                                  : r.seal.observed
                                    ? "首次观测"
                                    : "时点待核"}
                            </small>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {origin(r, clock)}
                        <small>
                          {clock === "tape"
                            ? r.tape.provider
                            : q?.observed
                              ? "观测 " + q.observed
                              : ""}
                        </small>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          <div className="cp-st-notes">
            {clock !== "tape" && (
              <p>
                {clock === "samples"
                  ? "区间量额按实际采集时点计算，与整分钟成交可能不同。"
                  : "快照间隔不等，只有累计成交额可比较，无法反推成交股数。"}
                首档和中断后的第一档只显示累计值。
              </p>
            )}
            {!option && clock !== "tape" && (
              <p>
                已选共同覆盖较多的{clocks[clock]}。
                {dense.length > 0 ? "切到分时可单看有分钟资料的股票。" : ""}
              </p>
            )}
            {rows.some((r) => !r.tape.points.length) && (
              <p>
                {Array.from(
                  new Set(
                    rows
                      .filter((r) => !r.tape.points.length)
                      .map((r) => r.tape.issue),
                  ),
                ).map((issue) => (
                  <span key={issue}>
                    {rows
                      .filter((r) => r.tape.issue === issue)
                      .map((r) => r.name)
                      .join("、")}{" "}
                    · {issue}。
                  </span>
                ))}
              </p>
            )}
            <p>
              按未复权价格计算。高低点取共同报价至光标处，最高时点取首次达到的时刻。
              {clock === "tape" && ctx.slot === "close"
                ? "分时档案用于事后回看，不参与当时的选股判断。"
                : ""}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
