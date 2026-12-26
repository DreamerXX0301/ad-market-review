import { useState } from "react";
import { lazyView } from "../../../components/LazyView";
import Conditions from "./Conditions";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { Desk, Cases as Study, Summary, Topic } from "./model";
import {
  count,
  describe,
  fmt,
  match,
  md,
  ratio,
  research,
  tint,
  usePulse,
} from "./model";
import { Drop, Find, Note, P, Seg, Strip, Tag } from "./Ui";

const Retrospective = research
  ? lazyView(() => import("./Retrospective"))
  : null;

export default function Cases({ ctx }: { ctx: Desk }) {
  const mode = ctx.display.caseMode,
    set = (v: string) => ctx.changeDisplay("caseMode", v);
  const [word, find] = useState(""),
    [picked, pick] = useState("");
  const k = ctx.topic?.code || "";
  const options = ctx.overview.signals.filter(
    (s) =>
      ["industry", "concept", "branch", "parent"].includes(s.scope) &&
      match(word, s.code, s.name),
  );
  const until =
    mode === "until" ? ctx.date : ctx.clock.dates.at(-1) || ctx.date;
  const req = usePulse<Study>(
    "cases",
    { ...ctx, date: until, slot: until === ctx.date ? ctx.slot : "close" },
    { code: k },
    !!k,
  );
  const data = req.data?.days || [];
  const wanted = data.findIndex((d) => d.date === (picked || ctx.date));
  const index = wanted >= 0 ? wanted : data.length - 1;
  const date = data[index],
    s = date?.topic;
  const position = Math.max(0, Math.min(index - 3, data.length - 8));
  const visible = data.slice(position, position + 8);
  const max = Math.max(1, ...visible.map((q) => Math.abs(q.topic?.p || 0)));
  const detail = usePulse<Topic>(
    "topic",
    { ...ctx, date: date?.date || ctx.date, slot: date?.slot || ctx.slot },
    { code: k },
    !!date && !!k,
  );
  const t = detail.data;
  const samples =
    t?.rows.filter((r) => r.focus || (r.hit && !r.outside)).slice(0, 10) || [];
  const events = data.filter(
    (d) => d.topic && d.topic.phase && d.topic.event !== "延续",
  );
  const menu = [
    ["华为昇腾", "华为昇腾"],
    ["机器人", "人形机器人"],
    ["农业", "农业种植"],
    ["医药", "创新药"],
    ["海南", "海南自贸区"],
  ];
  function choose(s: Summary) {
    ctx.setTopic(s.code);
    find("");
    pick("");
  }
  return (
    <div className="cp-page">
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <h2>案例推演</h2>
          <small>{data.length} 个交易日</small>
          <div className="cp-lookup">
            <Find label="切换题材或代码" value={word} onChange={find} />
            {word && (
              <div className="cp-menu">
                {options.slice(0, 18).map((r) => (
                  <button key={r.code} onClick={() => choose(r)}>
                    {r.name} <P v={r.p} />
                  </button>
                ))}
                {!options.length && <Note>当前名册无匹配项</Note>}
              </div>
            )}
          </div>
        </div>
        <div className="cp-inline">
          {Retrospective && (
            <>
              <button
                className="cp-btn"
                onClick={() => ctx.changeDisplay("archive", "medicine")}
              >
                医药专题
              </button>
              <button
                className="cp-btn"
                onClick={() => ctx.changeDisplay("archive", "annual")}
              >
                年内回看
              </button>
            </>
          )}
          <Seg
            label="推演时间"
            value={mode}
            onChange={(v) => {
              set(v);
              pick("");
            }}
            options={[
              ["until", "截至当日"],
              ["full", "前后对照"],
            ]}
          />
        </div>
      </div>
      <div className="cp-inline cp-shortcuts">
        {menu.map(([label, name]) => {
          const a =
            ctx.overview.signals.find((q) => q.name === name) ||
            ctx.overview.signals.find(
              (q) => q.name.includes(label) && q.scope === "concept",
            );
          return a ? (
            <button
              key={a.code}
              className="cp-btn"
              aria-pressed={k === a.code}
              onClick={() => choose(a)}
            >
              {a.name}
            </button>
          ) : null;
        })}
        {events.length > 0 && (
          <Drop
            label="关键交易日"
            value={date?.date || ""}
            onChange={pick}
            options={[
              ...(date && !events.includes(date)
                ? [
                    [
                      date.date,
                      md(date.date) + " " + (s?.stage || "缺档"),
                    ] as const,
                  ]
                : []),
              ...events.map(
                (d) => [d.date, md(d.date) + " " + d.topic?.stage] as const,
              ),
            ]}
          />
        )}
      </div>
      {mode === "full" && (
        <p className="cp-footnote">
          前后对照包含后续收盘，仅供回看。每列独立使用当时已经发布的数据。
        </p>
      )}
      {!data.length ? (
        <Note error={req.error} reload={req.reload}>
          {req.loading ? "读取历史阶段…" : "缺少可回放的历史阶段"}
        </Note>
      ) : (
        <>
          <div className="cp-hero">
            <div className="cp-row cp-title">
              <div className="cp-inline">
                <h2>{ctx.name(k)}</h2>
                <strong>
                  <P v={s?.p} />
                </strong>
                {s && <Tag>{s.stage}</Tag>}
              </div>
              <div className="cp-inline">
                <button
                  className="cp-icon"
                  title="上一日"
                  disabled={index <= 0}
                  onClick={() => pick(data[index - 1].date)}
                >
                  <ChevronLeft size={16} />
                </button>
                <Drop
                  label="案例日期"
                  value={date.date}
                  onChange={pick}
                  options={data.map((d) => [d.date, md(d.date)])}
                />
                <button
                  className="cp-icon"
                  title="下一日"
                  disabled={index >= data.length - 1}
                  onClick={() => pick(data[index + 1].date)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
            <Strip
              className="cp-scroll"
              identity={date.date + mode + k}
              inset={78}
            >
              <div
                className="cp-case"
                style={{
                  gridTemplateColumns: `78px repeat(${visible.length},minmax(95px,1fr))`,
                }}
              >
                <div>
                  <small>交易日</small>
                  <i />
                  <small>涨跌幅</small>
                  <small>封板</small>
                  <small>接力</small>
                  <small>阶段</small>
                  <small>表现</small>
                </div>
                {visible.map((d) => {
                  const r = d.topic,
                    p = r?.p || 0;
                  return (
                    <button
                      key={d.date}
                      onClick={() => pick(d.date)}
                      aria-pressed={date.date === d.date}
                    >
                      <b>{md(d.date)}</b>
                      <span className="cp-stick">
                        <i
                          className={tint(p)}
                          style={{
                            height: (Math.abs(p) / max) * 48 + "%",
                            [p > 0 ? "bottom" : "top"]: "50%",
                          }}
                        />
                      </span>
                      <b>
                        <P v={r?.p} />
                      </b>
                      <b>{count(r?.h)}</b>
                      <span>{r?.relay == null ? "待核" : count(r.relay)}</span>
                      <Tag>{r ? r.phase || "未入池" : "缺档"}</Tag>
                      <small>{r?.stage || "—"}</small>
                    </button>
                  );
                })}
              </div>
            </Strip>
            <div className="cp-hero-caption">
              阶段按当日可见信息判断，表现说明该日变化。接力仅计昨日和当档均封板的个股，缺档待核。
            </div>
          </div>
          {s && (
            <div className="cp-case-text">
              <div className="cp-row">
                <div className="cp-inline">
                  <h3>{s.stage}</h3>
                  <small>
                    全场上涨 {fmt(date.breadth, 1)}%　板块上涨 {ratio(s.u, s.n)}
                    　涨幅第 {count(s.rank)} 名
                  </small>
                </div>
                <div className="cp-inline">
                  <Conditions
                    ctx={ctx}
                    code={k}
                    date={date.date}
                    slot={date.slot}
                  />
                  <button
                    className="cp-btn"
                    onClick={() => ctx.jump("main", k, date.date, date.slot)}
                  >
                    到当日完整名单 <ArrowRight size={14} />
                  </button>
                </div>
              </div>
              <p>{describe(s, data[index - 1]?.topic)}</p>
            </div>
          )}
          {t?.signal ? (
            <>
              <div className="cp-leaders">
                {t.leaders.map(({ label, item }) => (
                  <button
                    key={label}
                    disabled={!item}
                    onClick={() => ctx.jump("main", k, date.date, date.slot)}
                  >
                    <small>{label}</small>
                    <b>{item?.name || "—"}</b>
                    {item && (
                      <small>
                        {item.venue}　<P v={item.ret20} />
                      </small>
                    )}
                  </button>
                ))}
              </div>
              <div className="cp-row cp-section">
                <h3>
                  当档个股线索{" "}
                  <small>
                    {md(date.date)} · {date.slot === "close" ? "收盘" : "盘中"}
                  </small>
                </h3>
                <small>重点与封板前十</small>
              </div>
              <div className="cp-scroll">
                <table className="cp-table">
                  <thead>
                    <tr>
                      <th>股票</th>
                      <th>上市板</th>
                      <th>当档涨幅</th>
                      <th>板数</th>
                      <th>封板时间</th>
                      <th>量 / 前 5 日</th>
                      <th>角色</th>
                    </tr>
                  </thead>
                  <tbody>
                    {samples.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.name}
                          <small>{r.id}</small>
                        </td>
                        <td>{r.venue}</td>
                        <td>
                          <P v={r.p} />
                        </td>
                        <td>{count(r.height)}</td>
                        <td>{r.time || "—"}</td>
                        <td>{r.volume == null ? "—" : fmt(r.volume) + "×"}</td>
                        <td>
                          <Tag>{r.role}</Tag>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!samples.length && <Note>当档没有可核验的重点股或封板股。</Note>}
            </>
          ) : (
            <Note error={detail.error} reload={detail.reload}>
              {detail.loading
                ? "加载角色与证据…"
                : "当日没有该方向的可核验数据"}
            </Note>
          )}
        </>
      )}
      {Retrospective && ctx.display.archive && (
        <Retrospective
          ctx={ctx}
          initial={ctx.display.archive}
          close={() => ctx.changeDisplay("archive", "")}
        />
      )}
    </div>
  );
}
