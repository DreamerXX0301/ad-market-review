import { useState } from "react";
import type { Desk, Num } from "./model";
import { fmt, match, md, usePulse, research } from "./model";
import { Drop, Find, Note, P, Paging, Seg, Tag } from "./Ui";
import { Venue } from "./Members";
import CloseStudy from "./CloseStudy";
import { change, methods, summarize } from "./measurements";

type Snapshot = {
  p?: Num;
  price?: Num;
  mid?: Num;
  available?: string;
  error?: string;
};
type TestRow = {
  x: string;
  n: string;
  venue: string;
  rank: number;
  date: string;
  review: string | null;
  priority?: number;
  contrast: string;
  orders: string[];
  phase: string;
  skip: string;
  left: Snapshot;
  right: Snapshot;
  later: Snapshot;
  day1: Num;
  overnight: Num;
  day2: Num;
  market: Num;
  number: Num;
  width: Num;
  op: Num;
  op2: Num;
  c1: Num;
  c2: Num;
  entry: Num;
};
type Result = {
  days: number;
  labels: string[];
  at: string;
  start: string;
  end: string;
  rows: TestRow[];
  excluded: Record<string, number>;
};
const clocks = [
  ["0", "09:35 → 09:45"],
  ["1", "09:45 → 10:00"],
  ["2", "10:00 → 10:30"],
  ["3", "13:30 → 14:00"],
] as const;
const checks = [
  ["day1", "次日收盘"],
  ["overnight", "第二日开盘"],
  ["day2", "第二日收盘"],
] as const;
export default function Verification({
  ctx,
  leave,
}: {
  ctx: Desk;
  leave: () => void;
}) {
  const { window: win, order: method } = ctx.display,
    select = (v: string) => ctx.changeDisplay("window", v),
    set = (v: string) => ctx.changeDisplay("order", v);
  const segment = ctx.display.study;
  const q = usePulse<Result>(
    "verification",
    ctx,
    { window: Number(win) },
    segment === "intraday",
  );
  const scope = [
    ["intraday", "盘中验证"],
    ["daily", "收盘对照"],
    ["pre", "前 203 日"],
    ["years", "往年 999 日"],
  ] as const;
  return (
    <>
      <div className="cp-row cp-tools">
        <h3>独立抱团 · 次日验证</h3>
        <Seg
          label="验证区间"
          value={segment}
          onChange={(v) => ctx.changeDisplay("study", v)}
          options={scope.slice(0, research ? 4 : 2)}
        />
      </div>
      {segment !== "intraday" ? (
        <CloseStudy scope={segment} ctx={ctx} />
      ) : (
        <>
          <div className="cp-row cp-tools">
            <b>对照时段</b>
            <div className="cp-inline">
              <Drop
                label="验证名单"
                options={methods}
                value={method}
                onChange={set}
              />
              <Drop
                label="连续观察时点"
                options={clocks}
                value={win}
                onChange={select}
              />
            </div>
          </div>
          {q.data ? (
            <Study
              key={[ctx.date, win, method].join("-")}
              data={q.data}
              ctx={ctx}
              method={method}
              leave={leave}
            />
          ) : (
            <Note error={q.error} reload={q.reload}>
              按冻结名单核对相邻快照和后两日收盘…
            </Note>
          )}
        </>
      )}
    </>
  );
}
function Study({
  data,
  ctx,
  method,
  leave,
}: {
  data: Result;
  ctx: Desk;
  method: string;
  leave: () => void;
}) {
  const [kind, choose] = useState("valid"),
    [term, find] = useState(""),
    [page, move] = useState(0);
  const all = data.rows.filter(
    (r) => method === "all" || r.orders.includes(method),
  );
  const valid = all.filter((r) => !r.skip),
    ahead = valid.filter((r) => r.phase === "两档领先"),
    rest = valid.filter((r) => r.phase !== "两档领先");
  const missing = all.filter((r) => r.skip);
  const omitted = missing.reduce<Record<string, number>>((t, r) => {
    t[r.skip] = (t[r.skip] || 0) + 1;
    return t;
  }, {});
  const list = (
    kind === "ahead"
      ? ahead
      : kind === "rest"
        ? rest
        : kind === "omit"
          ? missing
          : valid
  )
    .filter((r) => match(term, r.x, r.n, r.date, r.skip, r.phase))
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || a.rank - b.rank);
  const size = 15;
  return (
    <>
      <section className="cp-hero cp-validation">
        <div className="cp-row cp-title">
          <h2>两档领先能延续多久</h2>
          <small>
            {md(data.start)} – {md(data.end)} · {data.days} 个收盘
          </small>
        </div>
        <p>
          {data.labels.slice(0, 2).join(" 和 ")} 均上涨且各领先市场中位至少 1
          个百分点，以后续 {data.labels[2]} 的实际报价为基准。
        </p>
        <div className="cp-tests">
          {checks.map(([key, label]) => (
            <div key={key}>
              <h3>
                {label} <small>高于基准价</small>
              </h3>
              {[ahead, rest].map((set, j) => {
                const usable = set.filter((r) => r[key] != null);
                const positive = usable.filter((r) => r[key]! > 0).length;
                const ratio = usable.length
                  ? (100 * positive) / usable.length
                  : null;
                return (
                  <div className="cp-test" key={j}>
                    <span>{j ? "其余可比" : "两档领先"}</span>
                    <i>
                      <i style={{ width: (ratio || 0) + "%" }} />
                    </i>
                    <strong>{ratio == null ? "—" : fmt(ratio, 1) + "%"}</strong>
                    <small>
                      {positive} / {usable.length}
                    </small>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cp-hero-caption">
          {all.length} 条入榜记录中 {valid.length} 条可比，{missing.length}{" "}
          条暂不计。重复入榜按次计算。结果只供复核，未计成交成本，不能视作实际交易胜率。
        </div>
      </section>
      <details className="cp-hint cp-paths">
        <summary>拆开看日内和隔夜 · 对照同期市场</summary>
        <div className="cp-scroll">
          <table className="cp-table">
            <thead>
              <tr>
                <th>验证样本</th>
                <th>首日剩余时段</th>
                <th>隔夜</th>
                <th>次日开盘到收盘</th>
                <th>全段中位数</th>
                <th>跌 ≥5%</th>
                <th>跑赢市场中位</th>
              </tr>
            </thead>
            <tbody>
              {[ahead, rest].map((set, j) => {
                const full = summarize(set.map((r) => r.day2)),
                  others = set.filter(
                    (r) => r.market != null && r.day2 != null,
                  );
                return (
                  <tr key={j}>
                    <td>{j ? "其余可比" : "两档领先"}</td>
                    <td>
                      <P v={summarize(set.map((r) => r.day1)).median} />
                    </td>
                    <td>
                      <P
                        v={
                          summarize(set.map((r) => change(r.op2, r.c1))).median
                        }
                      />
                    </td>
                    <td>
                      <P
                        v={
                          summarize(set.map((r) => change(r.c2, r.op2))).median
                        }
                      />
                    </td>
                    <td>
                      <P v={full.median} />
                    </td>
                    <td>
                      {full.below} / {full.n}
                    </td>
                    <td>
                      {others.filter((r) => r.day2! > r.market! + 1e-5).length}{" "}
                      / {others.length}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>
          各段以上一时点实际价格重新起算，分别取中位数。市场对照同样要求三档完整、价格基准连续，均无涨跌停，两天有价格区间。可比股票不超过
          1,000 只时不显示市场中位。
        </p>
      </details>
      <div className="cp-row cp-tools">
        <Seg
          label="验证样本"
          value={kind}
          onChange={(v) => {
            choose(v);
            move(0);
          }}
          options={[
            ["valid", "可比", valid.length],
            ["ahead", "两档领先", ahead.length],
            ["rest", "其余", rest.length],
            ["omit", "排除", missing.length],
          ]}
        />
        <Find
          label="股票、代码或日期"
          value={term}
          onChange={(t) => {
            find(t);
            move(0);
          }}
        />
      </div>
      {kind === "omit" && (
        <div className="cp-inline cp-tools">
          {Object.entries(omitted)
            .sort((a, b) => b[1] - a[1])
            .map(([k, n]) => (
              <button
                key={k}
                className="cp-btn"
                aria-pressed={term === k}
                onClick={() => {
                  find(term === k ? "" : k);
                  move(0);
                }}
              >
                {k} <b>{n}</b>
              </button>
            ))}
        </div>
      )}
      {!list.length ? (
        <Note>
          此范围没有可显示的记录。缺档和超出观察期的记录可在“排除”中查看。
        </Note>
      ) : (
        <div className="cp-scroll">
          <table className="cp-table">
            <thead>
              <tr>
                <th>股票</th>
                <th>上市板</th>
                <th>入榜日</th>
                <th>验证日</th>
                <th>{data.labels[0]}</th>
                <th>{data.labels[1]}</th>
                <th>状态</th>
                <th>{data.labels[2]} 报价</th>
                {kind === "omit" ? (
                  <th>剔除原因</th>
                ) : (
                  checks.map(([key, label]) => <th key={key}>{label}</th>)
                )}
                {kind !== "omit" && <th>同期市场</th>}
                <th>核验</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(page * size, (page + 1) * size).map((r) => (
                <tr key={r.date + r.x}>
                  <td>
                    <button
                      className="cp-name"
                      onClick={() => ctx.openStock(r.x)}
                      title="查看当前观察日的个股资料"
                    >
                      {r.n}
                      <small>{r.x.slice(0, 6)}</small>
                    </button>
                  </td>
                  <td>
                    <Venue v={r.venue} />
                  </td>
                  <td>{md(r.date)}</td>
                  <td>{md(r.review)}</td>
                  <td>
                    <P v={r.left.p} />
                  </td>
                  <td>
                    <P v={r.right.p} />
                  </td>
                  <td>
                    <Tag color={r.phase === "两档领先" ? "cyan" : "neutral"}>
                      {r.phase}
                    </Tag>
                  </td>
                  <td>{fmt(r.later.price)}</td>
                  {kind === "omit" ? (
                    <td>{r.skip}</td>
                  ) : (
                    checks.map(([key]) => (
                      <td key={key}>
                        <P v={r[key]} />
                      </td>
                    ))
                  )}
                  {kind !== "omit" && (
                    <td
                      title={
                        r.number
                          ? String(r.number) + " 只可比股票"
                          : "无可比市场"
                      }
                    >
                      <P v={r.market} />
                    </td>
                  )}
                  <td>
                    <button
                      className="cp-link"
                      onClick={() => {
                        leave();
                        ctx.jump(
                          "crowd",
                          undefined,
                          r.review || r.date,
                          r.review ? data.at : "close",
                        );
                      }}
                    >
                      回到当档
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Paging page={page} limit={size} total={list.length} set={move} />
      <p className="cp-footnote">
        仅按选择时点前已发布的完整收盘计算，最多 30
        个交易日。报价缺档、发布过晚、涨跌停或次日无可比价格等均单列。两档领先仅作盘中提醒，不影响收盘入选顺序。
      </p>
    </>
  );
}
