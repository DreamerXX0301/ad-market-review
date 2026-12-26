import { useMemo, useState } from "react";
import { ArrowLeftRight, X } from "lucide-react";
import type { Desk, Chain, Num, Profile } from "./model";
import { fmt, md, usePulse } from "./model";
import ChartButton from "./ChartButton";
import Strength from "./Strength";
import StrengthPlot from "./StrengthPlot";
import { aligned, type Timeline } from "./comparisonGrid";
import { Quantity } from "./VolumePane";
import OverlaySearch from "./OverlaySearch";
import { Dialog, Lines, Note, P, Seg, Tag } from "./Ui";
import { Facts, Venue } from "./Members";

import { ArchiveLink, WatchButton } from "./Hub";

function path(q: Profile, n: number): Num[] {
  const rows = q.trace.slice(-n - 1),
    base = rows[0]?.close;
  let usable = !!base;
  return rows.map((r, j) => {
    if ((r.gap && j > 0) || !r.close) usable = false;
    return usable && r.close && base ? (r.close / base - 1) * 100 : null;
  });
}
function SampleChart({ model }: { model: Timeline }) {
  const [hover, mark] = useState(""),
    [held, hold] = useState("");
  const line = model.lines[0];
  const t = hover || held || model.latest;
  const q = line.quotes.get(t);
  function pin(time: string) {
    mark("");
    hold(time);
  }
  return (
    <div className="cp-strength">
      <section className="cp-st-card">
        <div className="cp-row cp-sample-head">
          <div className="cp-inline">
            <b>{line.name}</b>
            <small>{t}</small>
            {fmt(q?.price)} <P v={q?.p} />
          </div>
          <button
            type="button"
            className="cp-link"
            disabled={!held}
            onClick={() => pin("")}
          >
            回到最新
          </button>
        </div>
        <StrengthPlot
          model={model}
          clock="samples"
          focus={t}
          since=""
          mark={mark}
          pin={pin}
          highlight=""
        />
        <div className="cp-row cp-st-scrub">
          <input
            type="range"
            aria-label="分钟留样时点"
            aria-valuetext={t}
            min={0}
            max={model.times.indexOf(model.latest)}
            value={model.times.indexOf(t)}
            onChange={(e) => pin(model.times[+e.target.value])}
          />
          <b>{t}</b>
        </div>
      </section>
    </div>
  );
}
export default function StockPanel({
  ctx,
  topic,
  id,
  other,
  intraday,
  close,
}: {
  ctx: Desk;
  topic?: string;
  id: string;
  other?: string;
  intraday?: boolean;
  close: () => void;
}) {
  const [span, set] = useState("20"),
    [symbol, choose] = useState(other || ""),
    [focus, open] = useState(id);
  const [mode, view] = useState(intraday ? "strength" : "price");
  const [replaying, mask] = useState(false);
  const [extra, setExtra] = useState<string[]>([]);
  const ids = Array.from(new Set([focus, symbol, ...extra].filter(Boolean)));
  // Profile and comparison must agree with the published snapshot on screen.
  const place = ctx;
  const stock = usePulse<Profile>("stock", place, { code: focus });
  const secondary = usePulse<Profile>(
    "stock",
    place,
    { code: symbol },
    mode === "price" && !!symbol && focus !== symbol,
  );
  const search = usePulse<Chain>(
    "chain",
    ctx,
    { code: topic, broad: true },
    !!topic && mode === "price",
  );
  const mismatched =
    !!stock.data &&
    (stock.data.source !== ctx.overview.source ||
      stock.data.slot !== ctx.slot ||
      stock.data.date !== ctx.date);
  const s = stock.error || mismatched ? null : stock.data,
    r = s?.row,
    b =
      secondary.data?.source === s?.source && secondary.data?.slot === s?.slot
        ? secondary.data
        : null;
  const rows = search.data?.rows || [];
  const cur = rows.find((t) => t.id === focus);

  const n = Number(span),
    dates = s?.trace.slice(-n - 1).map((t) => md(t.day)) || [];
  const samples = useMemo(
    () =>
      mode === "minute" && s?.row && s.minute.length
        ? aligned(
            [
              {
                id: s.id,
                name: s.row.name,
                venue: s.row.venue,
                base: null,
                snapshots: [],
                tape: { points: [], issue: "" },
                samples: s.minute.map((q) => ({
                  ...q,
                  time: q.slot,
                  observed: q.quote ?? q.source ?? q.received,
                })),
              },
            ],
            "samples",
          )
        : null,
    [mode, s],
  );
  const active = rows.find((t) => t.id === symbol);
  const ok =
    b?.row &&
    b.trace
      .slice(-n - 1)
      .map((t) => t.day)
      .join() ===
      s?.trace
        .slice(-n - 1)
        .map((t) => t.day)
        .join();
  function switchTo(x: string) {
    choose(x);
    setExtra([]);
  }
  return (
    <Dialog
      title={r?.name || "个股对比"}
      sub={focus + " · " + ctx.date}
      onClose={close}
      large
    >
      {r && s ? (
        <>
          <div className="cp-row cp-tools">
            <div className="cp-inline">
              <ChartButton stamp={s} id={focus} peers={ids} />
              <Venue v={r.venue} />
              <ArchiveLink ctx={ctx} id={focus} close={close} />
              <WatchButton
                r={r}
                ctx={ctx}
                label={cur ? ctx.topic?.name : "个股对照"}
              />
              {replaying ? (
                <Tag>分时回放中</Tag>
              ) : (
                <b>
                  <P v={r.p} />
                </b>
              )}
              {!replaying && r.check && <Tag>{r.check}</Tag>}{" "}
              {!replaying && r.hit && (
                <Tag>
                  {r.height && r.height > 1 ? r.height + " 连板" : "涨停"}
                </Tag>
              )}
            </div>
            <Seg
              label="个股视图"
              value={mode}
              onChange={view}
              options={[
                ["price", "叠加对比"],
                ["strength", "分时对比"],
                ["minute", "分钟留样", s.minute.length],
                ["records", "入池记录", s.positions.length],
              ]}
            />
          </div>
          {mode === "strength" ? null : mode === "price" ? (
            <>
              <div className="cp-row cp-tools">
                <div className="cp-inline">
                  <OverlaySearch
                    ctx={ctx}
                    focus={focus}
                    scope={rows}
                    select={switchTo}
                  />
                  {symbol && (
                    <>
                      <button
                        className="cp-btn"
                        onClick={() => {
                          open(symbol);
                          switchTo(focus);
                        }}
                      >
                        <ArrowLeftRight size={14} />
                        切换到 {active?.name || b?.row?.name || symbol}
                      </button>
                      <button
                        className="cp-icon"
                        onClick={() => switchTo("")}
                        title="取消叠加"
                      >
                        <X size={14} />
                      </button>
                    </>
                  )}
                </div>
                <Seg
                  label="股票走势周期"
                  options={[
                    ["5", "5 日"],
                    ["10", "10 日"],
                    ["20", "20 日"],
                  ]}
                  value={span}
                  onChange={set}
                />
              </div>
              {search.error && (
                <Note error={search.error} reload={search.reload} />
              )}
              <div className="cp-hero cp-stock-chart">
                <Lines
                  height={232}
                  labels={dates}
                  lines={[
                    {
                      name: r.name,
                      values: path(s, n),
                      fill: true,
                      color: "#70b8ff",
                    },
                    ...(b && ok
                      ? [
                          {
                            name: b.row!.name,
                            values: path(b, n),
                            color: "#52e6c9",
                          },
                        ]
                      : []),
                  ]}
                />
              </div>
              {symbol && !ok && (
                <Note error={secondary.error} reload={secondary.reload}>
                  {secondary.loading
                    ? "核验对比行情…"
                    : "行情时间区间不同，未叠加"}
                </Note>
              )}
              <div className="cp-row cp-tail">
                <small>
                  {symbol && !active && !search.loading
                    ? "链外个股仅作对照，不计入题材或排名。"
                    : ""}
                  同一交易日起点归零，缺日价或公司行动处停止比较
                </small>
                {cur && (
                  <span>
                    5 日 <P v={cur.ret5} />
                    　10 日 <P v={cur.ret10} />
                    　20 日 <P v={cur.ret20} />
                  </span>
                )}
              </div>
              <Facts r={r} />
              {r.reason && <p>{r.reason}</p>}
              <h3>
                {cur ? "相关封板原文" : "当期封板记录"}{" "}
                <small>{cur ? cur.reasons.length : s.sealed.length} 次</small>
              </h3>
              {!cur &&
                s.sealed
                  .slice()
                  .reverse()
                  .map((e) => (
                    <div key={e.day} className="cp-proof-line">
                      <small>{md(e.day)}</small>
                      <b>{e.tm || "—"}</b>
                      <span>{e.why || "无原文"}</span>
                    </div>
                  ))}
              {(cur?.reasons || [])
                .slice()
                .reverse()
                .map((e) => (
                  <div key={e.date} className="cp-proof-line">
                    <small>{md(e.date)}</small>
                    <b>{e.tm || "—"}</b>
                    <span>{e.why || "无原文"}</span>
                  </div>
                ))}
              {!(cur ? cur.reasons.length : s.sealed.length) && (
                <small>当前窗口已核验的封板原文中未见匹配。</small>
              )}
            </>
          ) : mode === "minute" ? (
            samples ? (
              <>
                <SampleChart model={samples} key={s.date + s.id + s.slot} />
                <p>
                  按留样标签排布，实收 {s.minute.length}{" "}
                  档。量额取相邻有效留样之差，首档、断档及重采处留空。成交时刻与采集标签可能不同。
                </p>
                <div className="cp-scroll cp-limited">
                  <table className="cp-table">
                    <thead>
                      <tr>
                        <th>采集标签</th>
                        <th>行情时间</th>
                        <th>来源时间</th>
                        <th>接收</th>
                        <th>价格</th>
                        <th>涨幅</th>
                        <th>区间量</th>
                        <th>区间额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.minute.map((q) => (
                        <tr key={q.slot}>
                          <td>{q.slot}</td>
                          <td>{q.quote || "—"}</td>
                          <td>{q.source || "—"}</td>
                          <td>{q.received}</td>
                          <td>{fmt(q.price)}</td>
                          <td>
                            <P v={q.p} />
                          </td>
                          <td>
                            <Quantity
                              metric="volume"
                              value={
                                samples.lines[0].trades.get(q.slot)?.volume
                              }
                            />
                          </td>
                          <td>
                            <Quantity
                              metric="amount"
                              value={
                                samples.lines[0].trades.get(q.slot)?.amount
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <Note>
                截至该档，没有这只股票可核验的分钟留样。盘中快照不补成分钟行情。
              </Note>
            )
          ) : (
            <>
              {s.positions
                .slice()
                .reverse()
                .map((q) => (
                  <button
                    key={q.day}
                    className="cp-move"
                    onClick={() => ctx.jump("main", q.key, q.day)}
                  >
                    <b>
                      {md(q.day)}　{q.topic}
                    </b>
                    <Tag>{q.change}</Tag>
                    <span>{q.role}</span>
                    <P v={q.p} />
                  </button>
                ))}
              {!s.positions.length && (
                <Note>当前回看窗口没有进入首页重点的记录。</Note>
              )}
            </>
          )}
        </>
      ) : (
        <Note
          error={
            stock.error ||
            (mismatched ? "当前档位的行情来源已更新，请重新核验。" : "")
          }
          reload={stock.reload}
        >
          读取个股行情…
        </Note>
      )}
      {mode === "strength" && (
        <Strength
          ctx={ctx}
          mask={mask}
          ids={ids}
          scope={rows}
          topic={topic}
          onChange={(list) => {
            open(list[0]);
            choose(list[1] || "");
            setExtra(list.slice(2));
          }}
        />
      )}
    </Dialog>
  );
}
