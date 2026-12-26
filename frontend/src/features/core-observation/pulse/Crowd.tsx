import { useState } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { lazyView } from "../../../components/LazyView";
import type { Desk, Num } from "./model";
import { count, fmt, match, md, time, usePulse } from "./model";
import {
  Archive,
  Drop,
  Find,
  Metric,
  Note,
  P,
  Paging,
  Seg,
  Strip,
  Tag,
} from "./Ui";
import { Venue } from "./Members";

const Verification = lazyView(() => import("./Verification"));
type Mode = "theme" | "core" | "solo" | "new";
type Stage = {
  stage: string;
  why: string;
  n: string;
  priority?: number;
  times?: number;
  active?: boolean;
  strong?: boolean;
  lock?: boolean;
  ready?: boolean;
  risk?: boolean;
  venue: string;
  swing: Num;
  edge: Num;
  pos: Num;
  p: Num;
  seal?: boolean;
  signal?: string;
  prior?: string;
  pull?: string;
  seed: { since: number; origin: string };
  group?: { type: string; tag: string; old?: number; now: number };
};
type Proof = {
  kind: string;
  tag: string;
  old: number;
  now: number;
  ex: Num;
  direct: boolean;
  outside: boolean;
  peer: Num;
  origin: string;
  phase: string;
  cite?: [number, string];
};
type Item = {
  x: string;
  n: string;
  p: Num;
  venue: string;
  ret: Num;
  plus: Num;
  dd: Num;
  gap: Num;
  height: Num;
  price: Num;
  ma: Num;
  v: Num;
  red: Num;
  rev: Num;
  reason: string;
  theme?: [string, Num[]][];
  proof?: Proof[];
  prior?: [number, number, number][];
  top?: [string, number, number, number, number];
  rank5: Num;
};
type View = {
  date: string;
  stress: number;
  soft: boolean | null;
  median: Num;
  issue: string;
  coverage: boolean[];
  groups: [string, string[]][];
  rank: Record<Mode, string[]>;
  rows: Record<string, Item>;
  stages: Record<string, Stage>;
  orders: Record<string, string[]>;
  moves: Record<
    "theme" | "core" | "solo",
    {
      gone: {
        x: string;
        n: string;
        p: Num;
        why: string;
        state: string;
        detail?: string;
      }[];
      added: Record<string, string>;
    }
  >;
};
type CrowdData = {
  date: string;
  slot: string;
  asOf?: string;
  view: View | null;
  basis: string;
  contrast: { id: string; rule: string } | null;
  history: ({
    date: string;
    counts: Record<Mode, number>;
    soft: boolean | null;
  } | null)[];
  live: {
    slot: string;
    label: string;
    quotes: Record<
      string,
      { price: Num; p: Num; mid: Num; available: string; status: string }
    >;
  }[];
};
const titles = {
  theme: "题材抱团",
  core: "分歧核心",
  solo: "独立抱团",
  new: "初筛观察",
};
const names: Record<string, string> = {
  watch: "观察",
  candidate: "候选",
  boost: "同伴增强",
  adjust: "调整",
  broken: "破位",
  unknown: "待核验",
};
const why: Record<string, string> = {
  gap: "价格证据不连续",
  first: "第一次逆势，等待下一次验证",
  locked: "一字无区间",
  weakclose: "收盘未在日内上方 40%",
  amountgap: "成交证据不足",
  quiet: "活跃度不足",
  repeat: "反复逆势且收盘强、成交活跃",
  waiting: "已失效，等待新信号",
  break: "跌破均线且承接失效",
  recover: "重新收回且成交活跃",
  weaker: "承接减弱",
  hold: "仍守住信号价",
  rest: "继续跟踪",
  peer: "同理由新增同伴",
  theme: "转入题材联动",
  core: "转为分歧核心",
};
const hints: Record<Mode, string> = {
  theme:
    "弱市中，同一涨停理由至少 2 只封板。有昨日同伴延续，或近 4 日有至少两只再次出现。只按当时封板原文归组。",
  core: "先确认前排收缩，再看仍收涨、守住 MA5、距近 6 日最高收盘不足 3% 且领先市场和原组同伴至少 2 个百分点的个股。",
  solo: "近 5 日至少 2 个弱市日，个股有两次独立逆势证据。排除同理由联动、分歧核心和强板块覆盖，再看是否领先关联方向。",
  new: "满足当日独立强势条件，前 4 日仍缺另一条独立逆势证据。后续再验证，不算已确认。",
};
import { WatchButton } from "./Hub";
export default function Crowd({ ctx }: { ctx: Desk }) {
  const mode = ctx.display.crowd,
    choose = (v: typeof mode) => ctx.changeDisplay("crowd", v);
  const req = usePulse<CrowdData>("crowd", ctx, {}, mode !== "verify");
  const info = req.data,
    v = info?.view;
  return (
    <div className="cp-page">
      <div className="cp-row cp-tools">
        <h2>弱市抱团</h2>
        <div className="cp-inline">
          <Archive hash="#next-day-203" label="前 203 日对照" />
          <Archive hash="#next-day" label="次日研究原版" />
        </div>
      </div>
      <div className="cp-row cp-tools">
        <Seg<typeof mode>
          label="抱团观察"
          options={[
            ...(["theme", "core", "solo", "new"] as const).map(
              (k) => [k, titles[k], v?.rank[k].length] as const,
            ),
            [
              "review",
              "五日跟踪",
              v ? Object.keys(v.stages).length : undefined,
            ],
            ["verify", "次日验证"],
          ]}
          value={mode}
          onChange={choose}
        />
        {v && (
          <small>
            {v.date} · {info.basis}
          </small>
        )}
      </div>
      {mode === "verify" ? (
        <Verification ctx={ctx} leave={() => choose("solo")} />
      ) : !v || !info ? (
        <Note error={req.error} reload={req.reload}>
          {req.loading
            ? "重算截至该日的抱团名单…"
            : "缺少可以核验的上一收盘名单。"}
        </Note>
      ) : (
        <>
          <div className="cp-hero cp-crowd-head">
            <div className="cp-row cp-title">
              <div className="cp-inline">
                <h2>
                  {v.soft == null
                    ? "环境待核"
                    : v.soft
                      ? "弱市观察"
                      : "常态跟踪"}
                </h2>
                <small>
                  {md(v.date)} 收盘 · 全场中位 <P v={v.median} />
                </small>
              </div>
              <span>
                近 5 个交易日有 <b>{v.stress}</b> 个弱市日
              </span>
            </div>
            <Strip className="cp-counts" identity={v.date} tail>
              {info.history
                .filter((q) => q != null)
                .slice(-20)
                .map((q) => {
                  const value = q.counts[mode === "review" ? "solo" : mode];
                  return (
                    <button
                      key={q.date}
                      title={q.date + " · " + value + " 只"}
                      onClick={() =>
                        ctx.jump("crowd", undefined, q.date, "close")
                      }
                    >
                      <b>{value || ""}</b>
                      <i
                        className={q.soft ? "cp-weak-bar" : ""}
                        style={{
                          height: Math.max(
                            2,
                            (54 * value) /
                              Math.max(
                                1,
                                ...info.history.map(
                                  (n) =>
                                    n?.counts[
                                      mode === "review" ? "solo" : mode
                                    ] || 0,
                                ),
                              ),
                          ),
                        }}
                      />
                      <small>{md(q.date)}</small>
                    </button>
                  );
                })}
            </Strip>
            <div className="cp-hero-caption">
              {mode === "review"
                ? "独立信号再现后重新起算五个交易日，跟踪名单和当日入榜分开。"
                : hints[mode]}
            </div>
          </div>
          {v.issue && <Note error={v.issue} />}
          {!v.coverage.every(Boolean) && (
            <Note>最近 5 日涨停原文有缺档，不能确认完整的题材联动。</Note>
          )}
          <details className="cp-hint cp-section">
            <summary>弱势、独立强度和复核顺序如何判断</summary>
            <p>
              全场上涨占比不超过 35%，或低于 45% 且较昨天下降至少 20
              个百分点，或跌停不少于涨停且有跌停，视作弱市。强板块仍独立判断。
            </p>
            <p>
              独立强度要求当日涨幅至少 3%，领先全场中位至少 4
              个百分点。五日涨幅至少 6% 且在全场前一成，六次收盘的最大回撤不超过
              6%，守住
              MA5，至少两个弱市日上涨且占弱市日六成以上，领先最强可比细分方向至少
              2 个百分点。
            </p>
            <p>
              复核先看收盘位置、成交活跃度和价格区间，再分为低波与其余至少三次逆势两组，各先取一只，再补到最多三只。振幅中位达
              5% 或五日涨幅达 20% 单列波动提示。另列的对照不挤占原名额。
            </p>
            <p>
              按入榜时点冻结名单。当前证据不能确认抱团资金的身份，也不作为买卖提示。
            </p>
          </details>
          {ctx.slot !== "close" && <Live data={info} ctx={ctx} />}
          {mode === "review" ? (
            <Review ctx={ctx} v={v} data={info} />
          ) : (
            <List key={mode + v.date} mode={mode} ctx={ctx} v={v} info={info} />
          )}
        </>
      )}
    </div>
  );
}
function Live({ data, ctx }: { data: CrowdData; ctx: Desk }) {
  const last = data.live.at(-1),
    codes = data.view?.rank.solo || [];
  return (
    <section className="cp-block">
      <h3>
        昨日独立名单 · 当档核验 <small>{last?.label}</small>
      </h3>
      {!codes.length || !last ? (
        <Note>
          {!last ? "未取得相邻交易日的完整基准。" : "昨日没有独立抱团记录。"}
        </Note>
      ) : (
        <div className="cp-scroll cp-limited">
          <table className="cp-table">
            <thead>
              <tr>
                <th>股票</th>
                <th>状态</th>
                <th>当档涨幅</th>
                <th>全场中位</th>
                <th>档内价格</th>
                <th>发布时间</th>
              </tr>
            </thead>
            <tbody>
              {codes.map((x) => {
                const q = last.quotes[x];
                return (
                  <tr
                    key={x}
                    className="cp-hit"
                    onClick={() => ctx.openStock(x)}
                  >
                    <td>
                      <button className="cp-name">
                        {data.view?.rows[x].n}
                      </button>
                    </td>
                    <td>
                      <Tag>{q?.status || "缺档"}</Tag>
                    </td>
                    <td>
                      <P v={q?.p} />
                    </td>
                    <td>
                      <P v={q?.mid} />
                    </td>
                    <td>{fmt(q?.price)}</td>
                    <td>{time(q?.available)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <small>
        两档均收在昨收之上，且各领先市场中位至少 1
        个百分点。只做提醒，午休和缺档重新计数。
      </small>
    </section>
  );
}
function List({
  ctx,
  mode,
  v,
  info,
}: {
  ctx: Desk;
  mode: Mode;
  v: View;
  info: CrowdData;
}) {
  const [selected, select] = useState(""),
    [term, find] = useState(""),
    [method, by] = useState("all"),
    [group, filter] = useState("");
  const [page, move] = useState(0);
  const ids = (
    mode === "solo" && method !== "all" ? v.orders[method] || [] : v.rank[mode]
  ).filter(
    (x) =>
      match(term, v.rows[x].n, x) &&
      (!group || v.rows[x].theme?.some((t) => t[0] === group)),
  );
  const moves = mode === "new" ? null : v.moves[mode],
    size = 15;
  const opposed = info.contrast;
  const old = ctx.slot !== "close";
  return (
    <>
      {mode === "theme" && v.groups.length > 0 && (
        <div className="cp-inline cp-tools">
          <button
            className="cp-btn"
            aria-pressed={!group}
            onClick={() => filter("")}
          >
            全部理由
          </button>
          {v.groups.map(([k, xs]) => (
            <button
              className="cp-btn"
              key={k}
              aria-pressed={k === group}
              onClick={() => {
                filter(group === k ? "" : k);
                move(0);
              }}
            >
              {k} <small>{xs.length}</small>
            </button>
          ))}
        </div>
      )}
      {mode === "solo" && (
        <div className="cp-section">
          <div className="cp-row">
            <h3>
              每日复核 <small>{v.orders.focus.length} / 3</small>
            </h3>
            <small>按当日证据排序</small>
          </div>
          <div className="cp-review-picks">
            {[...v.orders.focus, ...(opposed ? [opposed.id] : [])].map((x) => {
              const q = v.stages[x],
                label = x === opposed?.id ? opposed.rule : "复核 " + q.priority;
              return (
                <button
                  key={x}
                  onClick={() => ctx.openStock(x)}
                  className={x === opposed?.id ? "cp-control" : ""}
                >
                  <small>
                    {label} · {q.times} 次逆势
                  </small>
                  <b>
                    {q.n} <P v={q.p} />
                  </b>
                  <small>
                    {q.venue} · {q.lock ? "一字" : q.risk ? "波动提示" : "低波"}
                    {q.seal ? " · 封板" : ""}
                  </small>
                </button>
              );
            })}
          </div>
          {!v.orders.focus.length && (
            <p className="cp-footnote">
              此收盘没有达到复核条件的个股，保留空位。
            </p>
          )}
        </div>
      )}
      <div className="cp-row cp-tools">
        <h3>
          {titles[mode]} <small>{ids.length} 只</small>
        </h3>
        <div className="cp-inline">
          {mode === "solo" && (
            <Drop
              label="复核排序"
              options={[
                ["all", "原榜全部"],
                ["focus", "每日复核"],
                ["original", "同名额原榜"],
                ["strength", "强度优先"],
                ["broad", "封板对照"],
              ]}
              value={method}
              onChange={(m) => {
                by(m);
                move(0);
              }}
            />
          )}
          <Find
            value={term}
            onChange={(x) => {
              find(x);
              move(0);
            }}
          />
        </div>
      </div>
      {ids.length ? (
        <div className="cp-scroll">
          <table className="cp-table">
            <thead>
              <tr>
                <th>股票</th>
                <th>上市板</th>
                <th>{old ? "昨日涨幅" : "当日涨幅"}</th>
                <th>超市场中位</th>
                <th>5 日涨幅</th>
                <th>最大回撤</th>
                <th>弱市收涨</th>
                <th>关键依据</th>
                <th>记录</th>
              </tr>
            </thead>
            <tbody>
              {ids.slice(page * size, (page + 1) * size).map((x) => {
                const r = v.rows[x],
                  proof = r.proof?.[0],
                  stage = v.stages[x];
                const title =
                  mode === "theme"
                    ? r.theme?.[0]?.[0]
                    : mode === "core" && proof
                      ? proof.kind === "board"
                        ? ctx.name(proof.tag)
                        : proof.tag
                      : (stage?.times || 1) + " 次逆势";
                return (
                  <Row
                    key={x}
                    r={r}
                    title={title || "—"}
                    label={moves ? moves.added[x] || "延续" : "初筛"}
                    open={x === selected}
                    ctx={ctx}
                    stage={stage}
                    select={() => select(x === selected ? "" : x)}
                    v={v}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Note>
          {term
            ? "没有匹配的股票"
            : !v.soft && mode !== "core"
              ? "此收盘不满足弱市条件。已入列个股仍可在五日跟踪查看。"
              : "没有符合当前条件的记录。"}
        </Note>
      )}
      <Paging total={ids.length} page={page} limit={size} set={move} />
      {moves && (
        <details className="cp-hint cp-section">
          <summary>
            新增 {Object.keys(moves.added).length}　移出 {moves.gone.length} ·
            查看去向
          </summary>
          {moves.gone.map((r) => (
            <button
              key={r.x}
              className="cp-move"
              onClick={() => ctx.openStock(r.x)}
            >
              <b>{r.n}</b>
              <Tag>{r.state}</Tag>
              <span>{r.detail || r.why}</span>
              <P v={r.p} />
            </button>
          ))}
        </details>
      )}
    </>
  );
}

function Row({
  r,
  title,
  label,
  open,
  ctx,
  stage,
  select,
  v,
}: {
  r: Item;
  title: string;
  label: string;
  open: boolean;
  ctx: Desk;
  stage?: Stage;
  select: () => void;
  v: View;
}) {
  return (
    <>
      <tr className="cp-hit" aria-expanded={open} onClick={select}>
        <td>
          <button aria-expanded={open} className="cp-name">
            {r.n}
            <small>{r.x.slice(0, 6)}</small>
          </button>
        </td>
        <td>
          <Venue v={r.venue} />
        </td>
        <td>
          <b>
            <P v={r.p} />
          </b>
        </td>
        <td>
          <span
            className={
              r.plus == null
                ? ""
                : r.plus > 0
                  ? "cp-up"
                  : r.plus < 0
                    ? "cp-down"
                    : ""
            }
          >
            {r.plus != null ? fmt(r.plus) + " 点" : "—"}
          </span>
        </td>
        <td>
          <P v={r.ret} />
        </td>
        <td>
          <P v={r.dd} />
        </td>
        <td>
          {r.red ?? "—"} / {v.stress}
        </td>
        <td>
          <Tag>{title}</Tag>
        </td>
        <td>
          {label} <ChevronRight size={14} />
        </td>
      </tr>
      {open && (
        <tr>
          <td className="cp-expanded" colSpan={9}>
            <div className="cp-row">
              <h3>
                {r.n} {stage && <Tag>{names[stage.stage]}</Tag>}
              </h3>
              <WatchButton
                ctx={ctx}
                r={{ id: r.x, name: r.n, role: title }}
                label="弱市抱团"
              />
              <button className="cp-btn" onClick={() => ctx.openStock(r.x)}>
                行情与留样
                <ArrowUpRight size={15} />
              </button>
            </div>
            <div className="cp-facts">
              <Metric label="收盘 / MA5">
                {fmt(r.price)} / {fmt(r.ma)}
              </Metric>
              <Metric label="成交额（亿）">{fmt(r.v)}</Metric>
              <Metric label="5 日涨幅排名">{count(r.rank5)}</Metric>
              <Metric label="距近 6 日高收盘">
                <P v={r.gap} />
              </Metric>
              {stage && (
                <>
                  <Metric label="5 日振幅中位">{fmt(stage.swing)}%</Metric>
                  <Metric label="日内收盘位置">
                    {stage.pos == null ? "—" : fmt(stage.pos, 1) + "%"}
                  </Metric>
                </>
              )}
            </div>
            {stage && (
              <p>
                {why[stage.why] || stage.why}
                {stage.priority
                  ? " · 当日复核第 " + stage.priority + " 位"
                  : ""}
              </p>
            )}
            {r.proof?.map((a, i) => (
              <p key={i}>
                <b>{a.kind === "board" ? ctx.name(a.tag) : a.tag}</b>　
                {a.origin} · 封板 {a.old} → {a.now} 只，原组其余个股中位{" "}
                <P v={a.peer} />
                ，领先 {fmt(a.ex)} 个百分点。{a.cite && "当时理由 " + a.cite[1]}
              </p>
            ))}
            {r.theme?.map(([k, shares]) => (
              <p key={k}>
                <b>{k}</b>　同组{" "}
                {v.groups.find((t) => t[0] === k)?.[1].length ?? "—"}{" "}
                只，本股在固定组内的成交占比{" "}
                {shares
                  .map((a) => (a == null ? "未知" : fmt(a) + "%"))
                  .join(" → ")}
              </p>
            ))}
            {r.prior?.map(([offset, p, mid]) => (
              <p key={offset}>
                {-offset} 个交易日前，个股 <P v={p} />
                ，全场中位 <P v={mid} />。
              </p>
            ))}
            {r.top && (
              <p>
                最强可比方向　
                <button
                  className="cp-link"
                  onClick={() => ctx.jump("main", r.top![0], v.date, "close")}
                >
                  {ctx.name(r.top[0])}
                </button>{" "}
                <P v={r.top[1]} />
                　上涨 {r.top[2]}/{r.top[3]}　涨停 {count(r.top[4])}
              </p>
            )}
            {r.reason && <p>涨停原文　{r.reason}</p>}
          </td>
        </tr>
      )}
    </>
  );
}
const pulls: Record<string, string> = {
  locked: "一字",
  broken: "破位",
  below: "失守",
  push: "延伸",
  heavy: "放量回落",
  shrink: "缩量承接",
};
function Review({ ctx, v, data }: { ctx: Desk; v: View; data: CrowdData }) {
  const [term, find] = useState(""),
    [filter, by] = useState("all");
  const rows = Object.entries(v.stages)
    .filter(
      ([x, r]) =>
        match(term, x, r.n) && (filter === "all" || r.stage === filter),
    )
    .sort(
      (a, b) =>
        (a[1].priority || 10) - (b[1].priority || 10) ||
        b[1].seed.since - a[1].seed.since ||
        (b[1].edge || 0) - (a[1].edge || 0),
    );
  return (
    <section className="cp-block">
      <div className="cp-row cp-tools">
        <h3>
          五日跟踪 <small>{rows.length} 只</small>
        </h3>
        <div className="cp-inline">
          <Find value={term} onChange={find} />
          <Drop
            label="跟踪状态"
            value={filter}
            options={[
              ["all", "全部状态"],
              ...Object.entries(names).map(([k, s]) => [k, s] as const),
            ]}
            onChange={by}
          />
        </div>
      </div>
      {rows.length ? (
        <div className="cp-scroll cp-limited">
          <table className="cp-table">
            <thead>
              <tr>
                <th>股票</th>
                <th>上市板</th>
                <th>最近信号</th>
                <th>状态变化</th>
                <th>涨幅</th>
                <th>收盘位置</th>
                <th>振幅中位</th>
                <th>次日回踩</th>
                <th>判断依据</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([x, r]) => (
                <tr key={x} className="cp-hit" onClick={() => ctx.openStock(x)}>
                  <td>
                    <button className="cp-name">
                      {r.n}
                      <small>{x.slice(0, 6)}</small>
                    </button>
                  </td>
                  <td>
                    <Venue v={r.venue} />
                  </td>
                  <td>
                    {md(data.history[r.seed.since]?.date)}{" "}
                    <small>{r.seed.origin === "solo" ? "独立" : "初筛"}</small>
                  </td>
                  <td>
                    {r.prior && r.prior !== r.stage && (
                      <small>{names[r.prior]} → </small>
                    )}
                    <Tag>{names[r.stage]}</Tag>
                  </td>
                  <td>
                    <P v={r.p} />
                  </td>
                  <td>{r.pos == null ? "—" : fmt(r.pos, 1) + "%"}</td>
                  <td>{r.swing == null ? "—" : fmt(r.swing) + "%"}</td>
                  <td>{pulls[r.pull || ""] || "—"}</td>
                  <td>
                    {why[r.why] || r.why}
                    {r.group && " · " + ctx.name(r.group.tag)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Note>此范围内没有继续跟踪的个股。</Note>
      )}
    </section>
  );
}
