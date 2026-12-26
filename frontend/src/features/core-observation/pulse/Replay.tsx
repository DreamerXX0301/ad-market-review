import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { usePageActive } from "../../../lib/api";
import { cash, count, fmt, initialReplay, md, time, usePulse } from "./model";
import type { Desk, Market, Replay as Tape } from "./model";
import { Drop, Lines, Metric, Note, P } from "./Ui";
import { LimitReplay, replayAxis } from "./ReplayCoverage";
import { replayAnnotations, ReplayInsights } from "./ReplayInsights";
import type { BoardSelection } from "./rotationBoardModel";
import { ReplayLadder } from "./ReplayLadder";
import "./replay.css";

export default function Replay({
  ctx,
  openBoard,
}: {
  ctx: Desk;
  openBoard: (board: BoardSelection) => void;
}) {
  const { benchmark: index, contrast: on } = ctx.display;
  const setIndex = (v: string) => ctx.changeDisplay("benchmark", v),
    compare = (on: boolean) => ctx.changeDisplay("contrast", on);
  const k = on ? ctx.topic?.code : undefined;
  const initial = initialReplay(ctx.overview, k);
  const req = usePulse<Tape>("replay", ctx, { code: k }, !initial);
  const [cursor, seek] = useState<number | null>(null),
    [playing, play] = useState(false);
  const enabled = usePageActive();
  const result =
    initial ??
    (req.data?.date === ctx.date &&
    req.data.slot === ctx.slot &&
    req.data.code === (k ?? null)
      ? req.data
      : null);
  const tape = result?.ticks || [],
    end = tape.length - 1,
    n = Math.min(end, cursor ?? end);
  const current = tape[n],
    m = current?.market;
  useEffect(() => {
    play(false);
    seek(null);
  }, [ctx.date, ctx.slot, k]);
  useEffect(() => {
    if (!playing || !enabled) return;
    if (n >= end) {
      play(false);
      return;
    }
    const id = window.setTimeout(() => seek(n + 1), 1350);
    return () => window.clearTimeout(id);
  }, [n, end, enabled, playing]);
  const change = (v: number) => {
    play(false);
    seek(v);
  };
  const sh = m?.indices[Number(index)];
  const prefix = tape.slice(0, n + 1);
  const indexPoints = prefix.filter(
    (t) => t.market?.indices[Number(index)]?.p != null,
  ).length;
  const axis = replayAxis(tape, n);
  return (
    <div className="cp-page">
      <div className="cp-row cp-tools">
        <h2>
          大盘回顾{" "}
          <small>
            {md(ctx.date)} · 已留档 {prefix.filter((a) => !a.missing).length}/
            {prefix.length}
          </small>
        </h2>
        <div className="cp-inline">
          {ctx.topic && (
            <button
              className="cp-btn"
              aria-pressed={on}
              onClick={() => compare(!on)}
            >
              {on ? "对照 " + ctx.topic.name : "仅看指数"}
            </button>
          )}
          <Drop
            label="对照指数"
            value={index}
            onChange={setIndex}
            options={["上证指数", "深证成指", "创业板指", "科创50"].map(
              (s, i) => [String(i), s],
            )}
          />
        </div>
      </div>
      {!result ? (
        <Note error={req.error} reload={req.reload}>
          读取各档真实发布时间与指数…
        </Note>
      ) : !current ? (
        <Note>没有可回放记录</Note>
      ) : (
        <>
          <div className="cp-hero">
            <div className="cp-row cp-title">
              <div className="cp-inline">
                <h2>
                  {sh?.name || "大盘"}　{fmt(sh?.close)}
                </h2>{" "}
                <strong>
                  <P v={sh?.p} />
                </strong>
              </div>
              <div className="cp-inline">
                <small className="cp-index-coverage">
                  指数 {indexPoints}/{prefix.length} 档
                </small>
                <b>{current.label}</b>
                <small>
                  {current.missing
                    ? "未留档"
                    : time(current.available) + " 发布"}
                </small>
              </div>
            </div>
            <Lines
              {...axis}
              height={266}
              annotations={replayAnnotations(prefix)}
              onPick={change}
              lines={[
                {
                  name: sh?.name || "指数",
                  color: "#76bfff",
                  values: tape.map((t, i) =>
                    i <= n
                      ? (t.market?.indices[Number(index)]?.p ?? null)
                      : null,
                  ),
                  fill: true,
                },
                ...(k
                  ? [
                      {
                        name: ctx.name(k),
                        color: "#50e5cb",
                        values: tape.map((t, i) =>
                          i <= n ? (t.topic?.p ?? null) : null,
                        ),
                      },
                    ]
                  : []),
              ]}
            />
            <div className="cp-player">
              <button
                className="cp-icon"
                disabled={!n}
                aria-label="上一档"
                onClick={() => change(n - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                className="cp-play"
                disabled={!end}
                onClick={() => {
                  if (n === end) seek(0);
                  play(!playing);
                }}
              >
                {playing ? (
                  <Pause size={14} />
                ) : n === end ? (
                  <RotateCcw size={14} />
                ) : (
                  <Play size={14} />
                )}
                {playing ? "暂停" : n === end ? "重播" : "播放"}
              </button>
              <button
                className="cp-icon"
                disabled={n >= end}
                aria-label="下一档"
                onClick={() => change(n + 1)}
              >
                <ChevronRight size={16} />
              </button>
              <input
                aria-label="回放档位"
                aria-valuetext={current.label}
                type="range"
                min={0}
                max={end}
                value={n}
                onChange={(e) => change(Number(e.target.value))}
              />
              <span>{current.label}</span>
            </div>
            <ReplayInsights
              ctx={ctx}
              tick={current}
              pause={() => play(false)}
              openBoard={openBoard}
              scope={k}
            />
          </div>
          {m ? (
            <>
              <div className="cp-facts-grid cp-market-stats">
                <Metric label={m.coverage ? "上涨 / 下跌" : "样本上涨 / 下跌"}>
                  <span className="cp-up">{count(m.up)}</span> /{" "}
                  <span className="cp-down">{count(m.down)}</span>
                </Metric>
                <Metric label="涨停 / 跌停">
                  {m.limits == null ? (
                    <small>待核</small>
                  ) : (
                    <span className="cp-up">{count(m.limits)}</span>
                  )}{" "}
                  /{" "}
                  {m.falls == null ? (
                    <small>待核</small>
                  ) : (
                    <span className="cp-down">{count(m.falls)}</span>
                  )}
                </Metric>
                <Metric label={m.coverage ? "沪深京成交" : "沪深京样本成交"}>
                  {cash(m.amount)}
                </Metric>
                <Metric label={m.coverage ? "沪深成交" : "沪深样本成交"}>
                  {cash(m.shsz)}
                </Metric>
                <Metric label="上涨面">
                  {m.breadth == null ? "—" : fmt(m.breadth, 1) + "%"}
                </Metric>
                <Metric label={m.coverage ? "全场涨幅中位" : "样本涨幅中位"}>
                  <P v={m.median} />
                </Metric>
              </div>
            </>
          ) : (
            <Note>本档没有记录，未采用前后档数值。</Note>
          )}
          <div className="cp-split">
            <LimitReplay ticks={tape} through={n} onPick={change} />
            <section className="cp-block">
              <h3>
                涨跌分布 <small>{m ? m.bins.length + " 档" : ""}</small>
              </h3>
              {m ? <Histogram m={m} /> : <Note>本档缺少分布</Note>}
            </section>
          </div>
          <ReplayLadder
            key={[ctx.date, current.slot, k].join("/")}
            tick={current}
            date={ctx.date}
            scope={k ? ctx.name(k) : undefined}
            pause={() => play(false)}
            openMain={(code) => {
              play(false);
              ctx.jump("main", code, ctx.date, current.slot);
            }}
          />
        </>
      )}
    </div>
  );
}
function Histogram({ m }: { m: Market }) {
  const mid = Math.floor(m.bins.length / 2),
    max = Math.max(1, ...m.bins);
  return (
    <>
      <div className="cp-hist">
        {m.bins.map((v, j) => {
          const k = j - mid;
          const title = !k
            ? "平盘"
            : Math.abs(k) === 11
              ? k > 0
                ? "涨停"
                : "跌停"
              : Math.abs(k) === 10
                ? k > 0
                  ? "≥9%"
                  : "≤−9%"
                : k > 0
                  ? `${k - 1}~${k}%`
                  : `${k}~${k + 1}%`;
          return (
            <span
              key={j}
              className={k < 0 ? "cp-down" : k > 0 ? "cp-up" : ""}
              title={title + " · " + v + " 家"}
            >
              <b>{v || ""}</b>
              <i style={{ height: (v * 100) / max + "%" }} />
              <small>
                {k === 0 || Math.abs(k) === mid
                  ? title
                  : Math.abs(k) % 3 === 0 && mid - Math.abs(k) >= 3
                    ? k + "%"
                    : ""}
              </small>
            </span>
          );
        })}
      </div>
      <small>
        可比 {count(m.n)} 家 ·{" "}
        {m.bins.length === 23 ? "涨跌停单列" : "涨跌停未单列，按涨跌幅分档"}
      </small>
    </>
  );
}
