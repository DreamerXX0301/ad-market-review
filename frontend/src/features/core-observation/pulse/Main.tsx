import { useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock3,
  Pin,
  PinOff,
  Search,
  X,
} from "lucide-react";
import {
  buckets,
  phases,
  count,
  describe,
  fmt,
  labels,
  match,
  md,
  moveLabel,
  stockPool,
  pct,
  ratio,
  time,
  tint,
  usePulse,
  initialTopic,
} from "./model";
import type { Desk, Num, Point, Replay, Summary, Topic } from "./model";
import {
  Dialog,
  Drop,
  Find,
  Lines,
  Note,
  P,
  Paging,
  Seg,
  Spark,
  Strip,
  Tag,
} from "./Ui";
import Members from "./Members";
import { AnchorProof } from "./Brief";
import { WatchShelf } from "./Hub";
import Conditions from "./Conditions";
import LowLedger from "./LowLedger";
import RoleHistory from "./RoleHistory";

export default function Main({ ctx, all }: { ctx: Desk; all: () => void }) {
  const a = ctx.overview,
    s = ctx.topic;
  const initial = initialTopic(a, s?.code);
  const query = usePulse<Topic>(
    "topic",
    ctx,
    { code: s?.code },
    !!s && !initial,
  );
  const detail = initial ? { ...query, data: initial } : query;
  const live = a.slot !== "close";
  const bucket =
    live && ctx.display.seated === "退出" ? "active" : ctx.display.seated;
  const [changes, open] = useState("");
  const groups = buckets(a);
  const list = groups[bucket];
  const touched = [...a.active, ...a.watch, ...a.removed].filter(
    (t) => t.event && !["延续", "跟踪", "待核"].includes(t.event),
  );
  function changeGroup(k: typeof bucket) {
    ctx.changeDisplay("seated", k);
    const group = groups[k];
    if (group.length && !group.some((x) => x.code === s?.code))
      ctx.setTopic(group[0].code);
  }
  return (
    <div className="cp-layout">
      <aside className="cp-rail">
        <div className="cp-row cp-follow-title">
          <button
            aria-pressed={bucket === "active"}
            onClick={() => changeGroup("active")}
          >
            {live ? "盘中精选" : "今日精选"} <small>{a.active.length}</small>
          </button>
          <button
            aria-pressed={bucket === "added"}
            onClick={() => changeGroup("added")}
          >
            {live ? "本档新进" : "新增池"} <small>{a.added.length}</small>
          </button>
        </div>
        <div className="cp-phases" role="group" aria-label="跟踪范围">
          {phases.map((k) => (
            <button
              key={k}
              aria-pressed={bucket === k}
              onClick={() => changeGroup(k)}
              disabled={live && k === "退出"}
              title={
                live
                  ? k === "退出"
                    ? "退出仅在收盘确认"
                    : "延续上一收盘阶段，盘中新增暂记观察"
                  : k + "中的题材"
              }
            >
              <span>{k}</span>
              <b>{live && k === "退出" ? "—" : groups[k].length}</b>
            </button>
          ))}
        </div>
        <Strip className="cp-cards" identity={s?.code + bucket + ctx.slot}>
          {list.map((t) => (
            <button
              key={t.code}
              type="button"
              aria-pressed={s?.code === t.code}
              onClick={() => ctx.setTopic(t.code)}
            >
              <div className="cp-card-row">
                <b>{t.name}</b>
                <strong>
                  <P v={t.p} />
                </strong>
                <Spark
                  values={a.history.slice(-8).map((d) => d.sample[t.code])}
                  up={(t.p || 0) >= 0}
                />
              </div>
              <div>
                <Tag>{t.phase || t.stage}</Tag>
                {t.phase && <small>{t.stage}</small>}
                <small>{t.h == null ? "封板待核" : t.h + " 涨停"}</small>
              </div>
            </button>
          ))}
        </Strip>
        {!list.length && (
          <div className="cp-quiet">
            <b>
              {a.issue
                ? "证据不足"
                : bucket === "active"
                  ? "本档暂无精选"
                  : bucket === "added"
                    ? "暂无新进方向"
                    : "暂无" + bucket + "题材"}
            </b>
            <span>
              {a.issue
                ? "已核验的行情仍可查看。"
                : live
                  ? "等待下一完整档。"
                  : "可切换其他阶段或查看所有方向。"}
            </span>
            <button onClick={all} className="cp-link">
              查看所有方向 <ChevronRight size={13} />
            </button>
          </div>
        )}
        <div className="cp-section cp-row">
          <h3>{live ? "本档变化" : "今日变化"}</h3>
          <button className="cp-link" onClick={() => open("topics")}>
            明细 <ChevronRight size={13} />
          </button>
        </div>
        {touched.slice(0, 6).map((r) => (
          <button
            key={r.code}
            className="cp-list-item"
            onClick={() => ctx.setTopic(r.code)}
          >
            <span>{r.name}</span>
            <Tag>{moveLabel(r, a)}</Tag>
          </button>
        ))}
        {!touched.length && (
          <small>{a.issue ? "本档不判定增删" : "本档没有阶段变化"}</small>
        )}
        {!live && (
          <button
            className="cp-list-item cp-break"
            onClick={() => open("stocks")}
          >
            <span>个股增删</span>
            <b>
              +{stockPool(a, "added").length}
              　−{a.out.length}
            </b>
            <ChevronRight size={14} />
          </button>
        )}
        <button className="cp-list-item" onClick={() => open("low")}>
          <span>低位跟踪</span>
          <ChevronRight size={15} />
        </button>
        <WatchShelf
          ctx={ctx}
          rows={detail.data?.code === s?.code ? detail.data?.rows : undefined}
        />
        <button className="cp-list-item" onClick={all}>
          <span>全部方向</span>
          <span>
            {Object.values(a.totals).reduce((n, v) => n + v, 0)}{" "}
            <Search size={14} />
          </span>
        </button>
        <p className="cp-footnote">
          {live
            ? "盘中只更新表现。新进暂记观察，其他沿用昨收阶段。"
            : "精选最多 3 个方向，其中核心最多 2 个。各阶段保留完整记录。"}
        </p>
      </aside>
      <div className="cp-body">
        {!s ? (
          <Note>没有可供查看的题材报价</Note>
        ) : !detail.data ? (
          <Note error={detail.error} reload={detail.reload}>
            正在核对 {s.name} 的成员与封板原文…
          </Note>
        ) : !detail.data.signal ? (
          <Note>该方向在此时点无可核验的数据。</Note>
        ) : (
          <>
            <Hero ctx={ctx} topic={detail.data} />
            <Details ctx={ctx} topic={detail.data} />
            {detail.data.decision && s.phase && (
              <>
                <div className="cp-next-check">
                  <b>{detail.data.decision[0]}</b>
                  <span>{detail.data.decision[1]}</span>
                </div>
                <AnchorProof
                  anchors={detail.data.anchors}
                  signal={s}
                  open={(id) => ctx.openStock(id, undefined, true)}
                />
              </>
            )}
            {!detail.data.leaders.length && (
              <div className="cp-row cp-section">
                <Conditions ctx={ctx} code={s.code} />
                {["industry", "concept", "parent"].includes(s.scope) && (
                  <button className="cp-link" onClick={() => open("roles")}>
                    角色变化
                  </button>
                )}
                <button className="cp-link" onClick={() => ctx.inspect(s.code)}>
                  全链强弱 <ArrowUpRight size={15} />
                </button>
              </div>
            )}
            {!!detail.data.leaders.length && (
              <div className="cp-subsection">
                <div className="cp-row">
                  <h3>
                    {detail.data.family ? detail.data.family + "链" : "题材"}
                    对照{" "}
                    <small>
                      近 20 日 · 完整核验 {detail.data.verified} 日
                      {detail.data.verified < 20 ? "，缺档仅计已核实个股" : ""}
                    </small>
                  </h3>
                  <div className="cp-inline">
                    <Conditions ctx={ctx} code={s.code} />
                    {["industry", "concept", "parent"].includes(s.scope) && (
                      <button className="cp-link" onClick={() => open("roles")}>
                        角色变化
                      </button>
                    )}
                    <button
                      className="cp-link"
                      onClick={() => ctx.inspect(s.code)}
                    >
                      全链强弱 <ArrowUpRight size={15} />
                    </button>
                  </div>
                </div>
                <div className="cp-leaders">
                  {detail.data.leaders.map(({ label, item }) => (
                    <button
                      key={label}
                      disabled={!item}
                      onClick={() => item && ctx.openStock(item.id)}
                    >
                      <small>{label}</small>
                      <b>{item?.name || "—"}</b>
                      <small>
                        {item ? (
                          <>
                            {item.venue} ·{" "}
                            {label.includes("先行") && item.second ? (
                              "第 2 次 " + md(item.second)
                            ) : (
                              <P v={item.ret20} />
                            )}
                          </>
                        ) : (
                          "暂无符合项"
                        )}
                      </small>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Members
              ctx={ctx}
              topic={detail.data}
              low={() => open("lows")}
              changes={() => open("stocks")}
            />
          </>
        )}
      </div>
      {changes === "roles" && s ? (
        <RoleHistory
          key={s.code}
          ctx={ctx}
          code={s.code}
          close={() => open("")}
        />
      ) : changes === "low" || changes === "lows" ? (
        <LowLedger mine={changes === "lows"} ctx={ctx} close={() => open("")} />
      ) : (
        changes && <Changes ctx={ctx} start={changes} close={() => open("")} />
      )}
    </div>
  );
}

function Hero({ ctx, topic: t }: { ctx: Desk; topic: Topic }) {
  const s = t.signal!,
    [span, period] = useState("10"),
    [chart, select] = useState(ctx.slot === "close" ? "line" : "tape");
  const [hover, target] = useState<number | null>(null);
  const tape = usePulse<Replay>(
    "replay",
    ctx,
    { code: s.code },
    chart === "tape",
  );
  const h = t.history.slice(-Number(span)),
    last = h.at(-2)?.point;
  const daily = h.map((q) => q.point),
    labels = h.map((d) => md(d.day));
  const base = daily.find((d) => d?.bar.close)?.bar.close;
  const bench = h[0]?.index.close;
  const ix = hover != null && hover < h.length ? hover : h.length - 1;
  const pinned = ctx.pinned,
    off = !ctx.overview.active.some((r) => r.code === s.code);
  const ratioSeries = (p: Num | undefined, b: Num | undefined) =>
    p && b ? (p / b - 1) * 100 : null;
  const views = tape.data?.ticks || [];
  return (
    <div className="cp-hero">
      <div className="cp-row cp-title">
        <div className="cp-inline">
          <h2>{s.name}</h2>
          <strong>
            <P v={s.p} />
          </strong>
          <button
            className="cp-icon"
            title={pinned ? "返回当日核心" : "固定当前方向，切换日期后继续对照"}
            aria-pressed={pinned}
            onClick={() => ctx.setTopic(pinned ? "" : s.code)}
          >
            {pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
          <Tag>
            {ctx.overview.issue
              ? "暂停判断"
              : s.phase || (off ? "未入池" : "对照")}
          </Tag>
        </div>
        <div className="cp-inline cp-facts">
          <span>
            上涨 <b>{ratio(s.u, s.n)}</b>
          </span>
          <span>
            涨停 <b>{s.h == null ? "待核" : count(s.h)}</b>
          </span>
          <span
            title={
              s.relay == null
                ? "需相邻交易日均有完整封板记录"
                : "昨日和当档都封板"
            }
          >
            接力 <b>{s.relay == null ? "待核" : count(s.relay)}</b>
          </span>
        </div>
      </div>
      <div className="cp-chart-pair">
        <div>
          <div className="cp-row cp-tools">
            <Seg
              label="走势类型"
              value={chart}
              onChange={(k) => {
                select(k);
                target(null);
              }}
              options={[
                ["line", "走势"],
                ["k", "日 K"],
                ["seal", "接力"],
                ["tape", "分时"],
              ]}
            />
            {chart !== "tape" ? (
              <Seg
                label="显示周期"
                plain
                value={span}
                onChange={(v) => {
                  period(v);
                  target(null);
                }}
                options={[
                  ["5", "5日"],
                  ["10", "10日"],
                  ["20", "20日"],
                ]}
              />
            ) : (
              <button
                className="cp-link"
                onClick={() => ctx.jump("replay", s.code)}
              >
                大盘对照 <ChevronRight size={14} />
              </button>
            )}
          </div>
          {chart === "line" ? (
            <Lines
              labels={labels}
              selected={ix}
              onPick={target}
              lines={[
                {
                  values: daily.map((p) => ratioSeries(p?.bar.close, base)),
                  name: "板块 · 起点归零",
                  fill: true,
                },
                {
                  values: h.map((d) => ratioSeries(d.index.close, bench)),
                  name: "上证",
                  dashed: true,
                  color: "#9fb6d2",
                },
              ]}
            />
          ) : chart === "tape" ? (
            tape.data ? (
              <Lines
                labels={views.map((q) => q.label)}
                pauses={[6]}
                lines={[
                  {
                    name: s.name,
                    values: views.map((q) => q.topic?.p ?? null),
                    fill: true,
                  },
                  {
                    name: "上证",
                    values: views.map((q) => q.market?.indices[0].p ?? null),
                  },
                ]}
              />
            ) : (
              <Note error={tape.error} reload={tape.reload} />
            )
          ) : (
            <Bars
              series={daily}
              labels={labels}
              selected={ix}
              onPick={target}
              candles={chart === "k"}
            />
          )}
        </div>
        <div className="cp-timeline">
          <div className="cp-row">
            <b>{s.stage}</b>
            <button
              className="cp-icon"
              title="推演这一方向"
              onClick={() => ctx.jump("cases", s.code)}
            >
              <Clock3 size={16} />
            </button>
          </div>
          {h.slice(-3).map((d, i) => (
            <button
              key={d.day}
              aria-pressed={d.day === ctx.date}
              onClick={() => ctx.jump("main", s.code, d.day)}
            >
              <small>{md(d.day)}</small>
              <b>{d.point?.stage || "缺档"}</b>
              <span>
                {d.point?.h == null ? "名单待核" : d.point.h + " 只涨停"} ·{" "}
                <P v={d.point?.p} />
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="cp-hero-caption">
        <Activity size={16} />
        {describe(s, last)}
      </div>
    </div>
  );
}
function Bars({
  series,
  labels,
  selected,
  onPick,
  candles,
}: {
  series: (Point | null)[];
  labels: string[];
  selected: number;
  onPick: (i: number) => void;
  candles: boolean;
}) {
  const ok = series.flatMap((d) =>
    d && d.bar.low && d.bar.high ? [d.bar.low, d.bar.high] : [],
  );
  const max = candles
    ? Math.max(...ok, 1)
    : Math.max(1, ...series.map((d) => d?.h || 0));
  const min = candles && ok.length ? Math.min(...ok) : 0,
    scale = (v: number) => (100 * (v - min)) / (max - min || 1);
  const r = series[selected],
    q = r?.bar;
  return (
    <div>
      <div className="cp-bars">
        {series.map((d, i) => {
          const p = d?.bar;
          const positive = (p?.close || 0) >= (p?.open || 0);
          const name = candles
            ? `开 ${fmt(p?.open)}  高 ${fmt(p?.high)}  低 ${fmt(p?.low)}  收 ${fmt(p?.close)}`
            : `涨停 ${count(d?.h)}  接力 ${count(d?.relay)}`;
          return (
            <button
              key={labels[i]}
              onMouseEnter={() => onPick(i)}
              onClick={() => onPick(i)}
              title={labels[i] + " " + name}
              aria-pressed={i === selected}
            >
              {candles ? (
                p?.open && p.close && p.low && p.high ? (
                  <div className={positive ? "cp-up" : "cp-down"}>
                    <i
                      className="cp-wick"
                      style={{
                        bottom: scale(p.low) + "%",
                        height: scale(p.high) - scale(p.low) + "%",
                      }}
                    />
                    <i
                      className="cp-candle"
                      style={{
                        bottom: scale(Math.min(p.close, p.open)) + "%",
                        height:
                          Math.max(
                            0.8,
                            Math.abs(scale(p.close) - scale(p.open)),
                          ) + "%",
                      }}
                    />
                  </div>
                ) : null
              ) : d?.h != null ? (
                <>
                  <i style={{ height: scale(d.h) + "%" }} />
                  {d.relay != null && (
                    <i
                      className="cp-relay"
                      style={{ height: scale(d.relay) + "%" }}
                    />
                  )}
                  <b style={{ bottom: scale(d.h) + "%" }}>{d.h || ""}</b>
                </>
              ) : (
                <small>—</small>
              )}
              <span>
                {i % Math.ceil(labels.length / 6) === 0 ||
                i === labels.length - 1
                  ? labels[i]
                  : ""}
              </span>
            </button>
          );
        })}
      </div>
      <div className="cp-chart-key">
        {labels[selected]}{" "}
        {candles ? (
          <>
            开 {fmt(q?.open)}　高 {fmt(q?.high)}　低 {fmt(q?.low)}　收{" "}
            {fmt(q?.close)}
          </>
        ) : (
          <>
            <span>
              <i style={{ background: "#5082ac" }} />
              涨停 {count(r?.h)}
            </span>
            <span>
              <i style={{ background: "#50e6c7" }} />
              接力 {r?.relay == null ? "待核" : count(r.relay)}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function Details({ ctx, topic: t }: { ctx: Desk; topic: Topic }) {
  const s = t.signal!,
    rules = [
      ["涨幅", s.high, `同类第 ${count(s.rank)} 名，须收涨且在前 10%`],
      [
        "上涨面",
        s.wide,
        `${pct(s.breadth, 1)}，须过半且高于全场 ${pct(t.market?.breadth, 1)}`,
      ],
      [
        "封板",
        s.reach,
        `${count(s.h)} 只，至少 2 只${ctx.slot === "close" ? "非 ST" : ""}封板`,
      ],
      [
        "共同响应",
        s.team,
        s.directN == null
          ? "待核验"
          : s.scope === "industry"
            ? "行业内 " + count(s.h) + " 只封板"
            : s.basis === "同题材原文"
              ? count(s.directN) +
                " 只原文直接印证 · 有原因 " +
                count(s.reasonN) +
                " 只"
              : s.basis + " · 原文命中 " + count(s.directN) + " 只",
      ],
    ] as const;
  const check = s.eligible
    ? ctx.slot !== "close"
      ? "盘中快照 · 未收盘定级"
      : s.phase
        ? `${s.phase} · 第 ${s.age} 个有效收盘　${s.basis}${s.directN != null && s.scope === "concept" ? " " + s.directN + " 只印证" : ""}`
        : s.judgment || "未入跟踪池"
    : s.filter || "资料不足";
  return (
    <details className="cp-reasons">
      <summary>
        <ArrowLeftRight size={15} />
        <span>{check}</span>
        <b>
          判断依据 <ChevronRight size={15} />
        </b>
      </summary>
      <div className="cp-evidence">
        <div className="cp-tests cp-team-tests">
          {rules.map(([title, yes, detail]) => (
            <div key={title}>
              <b>
                {s.eligible ? (
                  yes ? (
                    <Check className="cp-down" size={15} />
                  ) : (
                    <X size={15} />
                  )
                ) : null}
                {title}
              </b>
              <p>{detail}</p>
            </div>
          ))}
        </div>
        <p>
          <b>入池</b>　至少 8 只可比成员。概念须有至少 2
          只不同涨停股的原文指向同一题材。若过半缺原文，须有至少 5
          只涨停，密度达 2.5% 且为全场两倍。行业须有 3 只，小行业不超过 40
          只时可用 2 只且密度达全场两倍。
        </p>
        <p>
          <b>确认</b>　入池后近 4 个有效收盘有 2
          次四项达标。若前日板块下跌且上涨不足一半，今日上涨面达 75%，至少 3
          只原文印证、2 只接力、3
          只新封，封板数增加且密度达全场两倍，可当日确认。
        </p>
        <p>
          <b>跟踪</b>　观察满 3
          个有效收盘未确认则到期。核心首次收窄先看分歧，接力至少 3
          只且保住昨日一半、上涨面仍达 75% 且收窄不超 10
          个百分点时可维持一致。连续两次扩散不足再核验退潮，原前排至少三分之二明显回撤且无新共振，才退出。
        </p>
        <p>
          <b>回流</b>　退潮后保留原前排，单日反弹先记回流观察。退潮后近 4
          个有效收盘内两次全面扩散，或再次爆发达标，可确认回流。若连续两个收盘多股响应、上涨面均达
          75%，今天重回前一成，至少 3 只接力、保住昨日一半且至少 2
          只新封，也可确认。
        </p>
        <p>
          <b>精选</b>
          　爆发确认优先，随后按涨幅、超出全场的涨停和上涨家数、昨日接力、封板规模排序。同向原文至少
          2 只时每只加 0.5 分，上限 2 分。
          {s.priority != null && (
            <>
              基础分 {fmt(s.score, 2)}，排序分 <b>{fmt(s.priority, 2)}</b>。
            </>
          )}
          同质方向合并。
          {s.overlap.length > 0 && "关联 " + s.overlap.map(ctx.name).join("、")}
        </p>
        <p>
          报价 {ctx.date}　成员名册 {t.memberDate || "待核"}
          {t.historical ? " · 指定日" : " · 当时留存"}
          {t.projected ? " · 同代际 A 股投影" : ""}　
          {t.outsideListings > 0 && "不计非 A 股 " + t.outsideListings + " 只"}
          　{time(t.available)} 可见
        </p>
      </div>
    </details>
  );
}
function Changes({
  ctx,
  start,
  close,
}: {
  ctx: Desk;
  start: string;
  close: () => void;
}) {
  const [kind, set] = useState(start),
    [pool, choose] = useState("all"),
    [q, query] = useState("");
  const d = ctx.overview;
  const themes = [...d.active, ...d.watch, ...d.removed].filter(
    (r) => r.event && !["延续", "跟踪", "待核"].includes(r.event),
  );
  const stocks = stockPool(d, pool).filter((r) =>
    match(q, r.name, r.id, ctx.name(r.key)),
  );
  return (
    <Dialog title="跟踪变动" sub={ctx.date} onClose={close}>
      <div className="cp-row cp-tools">
        <Seg
          label="变化对象"
          options={[
            ["topics", "方向"],
            ["stocks", "个股"],
          ]}
          value={kind}
          onChange={set}
        />
        {kind === "stocks" && (
          <div className="cp-inline">
            <Drop
              label="变化类别"
              value={pool}
              onChange={choose}
              options={[
                ["all", "全部记录"],
                ["added", "新增池"],
                ["watch", "分歧观察"],
                ["restored", "恢复重点"],
                ["out", "剔除池"],
              ]}
            />
            <Find value={q} onChange={query} />
          </div>
        )}
      </div>
      {kind === "topics" && !themes.length && (
        <Note>本档没有可确认的阶段变化</Note>
      )}
      {kind === "topics"
        ? themes.map((r) => (
            <button
              className="cp-move"
              key={r.code}
              onClick={() => {
                ctx.setTopic(r.code);
                close();
              }}
            >
              <b>{r.name}</b>
              <Tag>{moveLabel(r, d)}</Tag>
              <span>
                {r.stage === moveLabel(r, d) ? "" : r.stage + " · "}
                {describe(r)}
              </span>
              <ChevronRight size={15} />
            </button>
          ))
        : stocks.map((r) => (
            <button
              className="cp-move"
              key={r.id}
              onClick={() => {
                ctx.openStock(r.id);
                close();
              }}
            >
              <b>{r.name}</b>
              <Tag>{d.out.includes(r) ? "移出" : r.change}</Tag>
              <span>
                {ctx.name(r.key)} · {r.role}　
                {d.out.includes(r) ? r.change : ""}　<P v={r.p} />
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
      {!(kind === "topics" ? themes : stocks).length && (
        <Note>当前范围内没有记录</Note>
      )}
    </Dialog>
  );
}
