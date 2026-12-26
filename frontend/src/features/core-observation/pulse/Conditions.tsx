import { useState } from "react";
import { Activity, ArrowUpRight } from "lucide-react";
import type { Desk, Num, Summary } from "./model";
import { count, fmt, match, md, ratio, time, usePulse } from "./model";
import { Dialog, Find, Note, P, Paging, Seg, Tag } from "./Ui";
import { Venue } from "./Members";

type Base = {
  id: string;
  name: string;
  venue: string;
  outside: boolean;
  mentions: number;
  seals: number;
  ret20: Num;
  ma: Num;
  high: number;
  close: number;
};
type Quote = {
  price: Num;
  p: Num;
  low: Num;
  sealed: boolean | null;
  breakout: string;
  bounce: string;
};
type Step = {
  slot: string;
  label: string;
  issue: string;
  quotes: Record<string, Quote>;
  available: string | null;
  signal: Summary | null;
  market: Num;
};
type Tape = {
  date: string;
  code: string;
  prior: string | null;
  published: string | null;
  verified: number;
  rows: Base[];
  ticks: Step[];
};
type Props = { ctx: Desk; code: string; date?: string; slot?: string };
type Method = "breakout" | "bounce";
const ok = (state?: string) => state === "本档满足" || state === "连续两档";
function score(s?: string) {
  return s === "连续两档" ? 3 : s === "本档满足" ? 2 : s === "已封板" ? 1 : 0;
}
export default function Conditions(props: Props) {
  const [opened, show] = useState(false);
  return (
    <>
      <button className="cp-btn" onClick={() => show(true)}>
        <Activity size={14} />
        介入条件检验
      </button>
      {opened && <Study {...props} close={() => show(false)} />}
    </>
  );
}
function Study({
  ctx,
  code,
  date = ctx.date,
  slot = ctx.slot,
  close,
}: Props & { close: () => void }) {
  const req = usePulse<Tape>("conditions", { ...ctx, date, slot }, { code });
  const [mode, choose] = useState<Method>("breakout"),
    [pick, at] = useState(""),
    [term, find] = useState(""),
    [page, move] = useState(0);
  const data = req.data;
  const current =
    data?.ticks.find((r) => r.slot === pick) || data?.ticks.at(-1);
  const s = current?.signal;
  const status = (x: string) => current?.quotes[x]?.[mode];
  const rows =
    data?.rows
      .slice()
      .sort(
        (a, b) =>
          score(status(b.id)) - score(status(a.id)) ||
          b.seals - a.seals ||
          a.id.localeCompare(b.id),
      ) || [];
  const here = rows.filter((r) => ok(status(r.id))).length,
    repeat = rows.filter((r) => status(r.id) === "连续两档").length;
  const title = !data?.prior
    ? "昨日名单待核"
    : current?.issue
      ? "本档待核"
      : !s?.full
        ? "等板块恢复扩散"
        : !rows.length
          ? "昨日没有入围个股"
          : repeat
            ? "连续两档满足"
            : here
              ? "仅本档满足，等下一档"
              : "未见符合条件的未封板股";
  const filtered = rows.filter((r) => match(term, r.id, r.name)),
    size = 12;
  return (
    <Dialog
      large
      title={ctx.name(code) + " · 介入条件检验"}
      sub={date + " · 历史观察"}
      onClose={close}
    >
      <div className="cp-row cp-tools">
        <Seg<Method>
          label="观察方式"
          options={[
            ["breakout", "前高突破"],
            ["bounce", "回踩翻红"],
          ]}
          value={mode}
          onChange={(v) => {
            choose(v);
            move(0);
          }}
        />
        <small>昨日收盘固定观察池，逐档检验，不假定按报价成交。</small>
      </div>
      {!data || !current ? (
        <Note error={req.error} reload={req.reload}>
          {req.loading ? "读取上一收盘及可见档位…" : "缺少可核验的盘口"}
        </Note>
      ) : (
        <>
          <div className="cp-hero">
            <div className="cp-row cp-title">
              <h2>{title}</h2>
              <small>
                {current.label} ·{" "}
                {current.available
                  ? time(current.available) + " 发布"
                  : "未留存"}
              </small>
            </div>
            <div className="cp-inline cp-facts">
              <span>
                {md(data.prior)} 入围 <b>{rows.length}</b>
              </span>
              <span>
                板块 <P v={s?.p} />
              </span>
              <span>
                上涨 <b>{ratio(s?.u, s?.n)}</b>
              </span>
              <span>
                涨停 <b>{count(s?.h)}</b>
              </span>
              <span>
                本档 <b>{current.issue ? "—" : here}</b>
              </span>
              <span>
                连续 <b>{current.issue ? "—" : repeat}</b>
              </span>
            </div>
            <div className="cp-checks">
              {data.ticks.map((step) => (
                <button
                  key={step.slot}
                  aria-pressed={step === current}
                  title={step.issue || step.signal?.stage}
                  onClick={() => {
                    at(step.slot);
                    move(0);
                  }}
                >
                  <b>{step.label}</b>
                  <small>
                    {step.issue
                      ? "待核"
                      : !step.signal?.full
                        ? "未扩散"
                        : Object.values(step.quotes).filter((q) => ok(q[mode]))
                            .length + " 只满足"}
                  </small>
                </button>
              ))}
            </div>
            <div className="cp-hero-caption">
              {current.issue ||
                (!s?.full
                  ? "先核对涨幅排名、上涨面和封板，单只走强不足以确认。"
                  : mode === "breakout"
                    ? "价格须高于前五日最高价，且涨幅高于板块。"
                    : "当日最低触及昨收或更低，现价翻红且涨幅不超过 3%。")}
              {current.available && (
                <button
                  className="cp-link"
                  onClick={() => {
                    close();
                    ctx.jump("main", code, date, current.slot);
                  }}
                >
                  回到这一档 <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </div>
          <details className="cp-hint">
            <summary>
              入围与暂停依据 · 近 20 日封板名单完整 {data.verified} 天
              {data.verified < 20 ? "，缺档只纳入可核验的个股" : ""}
            </summary>
            <p>
              按上个交易日已知的本方向成员及涨停原文直接提及的个股筛选。近 20
              日至少两次非 ST 封板，区间收涨，守住
              MA5，剔除异动清单和不可比股。名册外线索不计入板块统计。
            </p>
            <p>
              板块须进入同类涨幅前一成并收涨，至少 8
              只可比，过半上涨且强于全场，至少 2 只封板。盘中封板名单可能包含
              ST。个股已封板、资料不全或板块转弱即暂停。跨午休、缺档或条件失效后重新计数。
            </p>
          </details>
          <div className="cp-row cp-tools">
            <h3>
              上一收盘观察池 <small>{filtered.length} 只</small>
            </h3>
            <Find
              value={term}
              onChange={(v) => {
                find(v);
                move(0);
              }}
            />
          </div>
          {filtered.length ? (
            <div className="cp-scroll">
              <table className="cp-table">
                <thead>
                  <tr>
                    <th>股票</th>
                    <th>上市板</th>
                    <th>归属</th>
                    <th>20 日涨幅</th>
                    <th>封板次数</th>
                    <th>昨收</th>
                    <th>前五日高</th>
                    <th>档内最低</th>
                    <th>报价</th>
                    <th>当档涨幅</th>
                    <th>判断</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(page * size, (page + 1) * size).map((r) => {
                    const q = current.quotes[r.id],
                      text = status(r.id);
                    return (
                      <tr key={r.id}>
                        <td>
                          <b>{r.name}</b>
                          <small>{r.id.slice(0, 6)}</small>
                        </td>
                        <td>
                          <Venue v={r.venue} />
                        </td>
                        <td>
                          {r.outside ? "原文 " + r.mentions + " 次" : "成员"}
                        </td>
                        <td>
                          <P v={r.ret20} />
                        </td>
                        <td>{r.seals}</td>
                        <td>{fmt(r.close)}</td>
                        <td>{fmt(r.high)}</td>
                        <td>{fmt(q?.low)}</td>
                        <td>{fmt(q?.price)}</td>
                        <td>
                          <P v={q?.p} />
                        </td>
                        <td>
                          <Tag
                            color={
                              ok(text)
                                ? "cyan"
                                : text === "已封板"
                                  ? "gold"
                                  : "neutral"
                            }
                          >
                            {text || "缺档"}
                          </Tag>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <Note>
              {term
                ? "没有匹配的个股"
                : !data.prior
                  ? "上一交易日的发布记录不足，无法重建观察池。"
                  : "仅核验满足前置条件的细分方向，昨日没有符合条件的股票。"}
            </Note>
          )}
          <Paging page={page} set={move} limit={size} total={filtered.length} />
        </>
      )}
    </Dialog>
  );
}
