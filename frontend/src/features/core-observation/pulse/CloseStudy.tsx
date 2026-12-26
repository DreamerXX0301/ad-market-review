import { useState } from "react";
import { useApi } from "../../../lib/api";
import type { Desk, Num } from "./model";
import { pulsePath, research, match, fmt, md } from "./model";
import { Drop, Find, Note, P, Paging, Seg } from "./Ui";
import { methods, summarize } from "./measurements";

type Test = {
  date: string;
  x: string;
  n: string;
  rank: number;
  orders: Record<string, number>;
  base: number;
  op: Num;
  c1: Num;
  c2: Num;
  next: Num;
  entry: Num;
  error: string;
  phase?: string;
  lateOp?: Num;
  lateClose?: Num;
  later?: Num;
  lateError?: string;
};
type Dataset = {
  days: number;
  start: string | null;
  end: string | null;
  rows: Test[];
};
const horizons = [
  ["next", "入榜收盘 → 次日收盘"],
  ["entry", "次日开盘 → 第 2 日收盘"],
  ["later", "第 2 日开盘 → 第 3 日收盘"],
] as const;
type Horizon = (typeof horizons)[number][0];
const price = (r: Test, h: Horizon) =>
  h === "entry"
    ? [r.op, r.c2]
    : h === "next"
      ? [r.base, r.c1]
      : [r.lateOp, r.lateClose];
const stack = ["all", "original", "focus"];
const note = {
  next: "含入榜后的隔夜跳空。名单在收盘后才可见，这个区间只适合衡量延续。",
  entry:
    "从名单发布后的下一次开盘起算，排除价格基准不连续、任一天无价格区间或无后续报价的记录。",
  later:
    "只看每日复核，等次日收盘判断强弱。排除次日没有价格区间、后两日报价不可比及跨期记录。",
};
function Distribution({ values }: { values: (Num | undefined)[] }) {
  const { n, up, above, below } = summarize(values);
  return (
    <span
      className="cp-stack"
      role="img"
      aria-label={
        n
          ? `涨至少 5% 有 ${above} 条，小涨 ${up - above} 条，平或小跌 ${n - up - below} 条，跌至少 5% 有 ${below} 条`
          : "没有可比记录"
      }
    >
      {[above, up - above, n - up - below, below].map((v, i) => (
        <i key={i} style={{ width: n ? (100 * v) / n + "%" : "0%" }} />
      ))}
    </span>
  );
}
export default function CloseStudy({
  ctx,
  scope,
}: {
  ctx: Desk;
  scope: string;
}) {
  const archive = research && (scope === "pre" || scope === "years");
  const path = archive
    ? pulsePath("study/" + scope)
    : pulsePath("performance", { date: ctx.date, slot: ctx.slot });
  const q = useApi<Dataset>(path, [archive ? scope : ctx.revision]);
  if (!q.data)
    return (
      <Note error={q.error} reload={q.reload}>
        核对入榜顺序与后续日线…
      </Note>
    );
  return (
    <Summary
      key={path}
      scope={scope}
      data={q.data}
      archive={archive}
      ctx={ctx}
    />
  );
}
function Summary({
  scope,
  data,
  archive,
  ctx,
}: {
  scope: string;
  data: Dataset;
  archive: boolean;
  ctx: Desk;
}) {
  const [period, select] = useState<Horizon>(
      scope === "years" ? "entry" : "next",
    ),
    [choice, set] = useState("focus");
  const [term, find] = useState(""),
    [page, move] = useState(0),
    [subset, filter] = useState("known"),
    [phase, pick] = useState("");
  const fixed = scope === "years" || period === "later";
  const method = fixed ? "focus" : choice;
  const list = (m: string) =>
    data.rows.filter((r) => m === "all" || r.orders[m]);
  const rows = list(method);
  const usable = rows.filter((r) => r[period] != null);
  const items = rows
    .filter(
      (r) =>
        (subset === "known" ? r[period] != null : r[period] == null) &&
        match(term, r.date, r.x, r.n, r.error, r.lateError, r.phase) &&
        (!phase || period !== "later" || r.phase === phase),
    )
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        (a.orders[method] || a.rank) - (b.orders[method] || b.rank),
    );

  const size = 14;
  const reset = () => {
    move(0);
    pick("");
    find("");
    filter("known");
  };
  const groups = fixed
    ? ["focus"]
    : stack.includes(choice)
      ? stack
      : [...stack, choice];
  return (
    <>
      <div className="cp-row cp-tools">
        <Seg<Horizon>
          label="涨跌区间"
          options={horizons.filter(([k]) => archive || k !== "later")}
          value={period}
          onChange={(v) => {
            select(v);
            reset();
          }}
        />
        {!fixed && (
          <Drop
            label="排序对照"
            value={choice}
            onChange={(v) => {
              set(v);
              reset();
            }}
            options={methods}
          />
        )}
      </div>
      <section className="cp-hero cp-validation">
        <div className="cp-row cp-title">
          <h2>
            {scope === "years"
              ? "往年价量复演"
              : scope === "pre"
                ? "前 203 日 · 名单对照"
                : "近期开盘与收盘对照"}
          </h2>
          <small>
            {data.start} 至 {data.end} · {data.days} 个交易日
          </small>
        </div>
        <p>{note[period]}</p>
        <div className="cp-scroll">
          <table className="cp-research">
            <thead>
              <tr>
                <th>名单</th>
                <th>上涨比例</th>
                <th>上涨 / 可比</th>
                <th>涨跌分布</th>
                <th>中位数</th>
                <th>涨 ≥5%</th>
                <th>跌 ≥5%</th>
                <th>不可比</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((k) => {
                const a = list(k),
                  v = a.map((r) => r[period]),
                  s = summarize(v);
                return (
                  <tr key={k} aria-selected={method === k}>
                    <td>
                      <button
                        onClick={() => {
                          set(k);
                          reset();
                        }}
                        aria-pressed={method === k}
                      >
                        {methods.find((c) => c[0] === k)?.[1]}
                      </button>
                    </td>
                    <td>
                      <strong>{s.ratio}</strong>
                    </td>
                    <td>
                      {s.up} / {s.n}
                    </td>
                    <td>
                      <Distribution values={v} />
                    </td>
                    <td>
                      <P v={s.median} />
                    </td>
                    <td>{s.above}</td>
                    <td>{s.below}</td>
                    <td>{a.length - s.n}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="cp-hero-caption">
          {archive ? "固定调研档案，独立于上方观察日期。" : ""}
          {scope === "years"
            ? "只复演价量，按年截尾，沿用当时已知的证券代码。"
            : scope === "pre"
              ? "缺同期完整板块关系，使用原调研冻结的较宽候选，重算九种顺序。"
              : "逐日用当日证据重算，后续价格仅用于检验。"}
          分布从左到右依次为涨至少 5%、小涨、平或小跌、跌至少 5%。
        </div>
      </section>
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <h3>
            {methods.find((v) => v[0] === method)?.[1]}{" "}
            <small>共 {rows.length} 次</small>
          </h3>
          <Seg
            label="收盘样本"
            value={subset}
            onChange={(v) => {
              filter(v);
              move(0);
              pick("");
            }}
            options={[
              ["known", "可比", usable.length],
              ["missing", "排除", rows.length - usable.length],
            ]}
          />
        </div>
        <div className="cp-inline">
          {period === "later" && (
            <Drop
              label="次日形态"
              options={[
                ["", "全部形态"],
                ...Array.from(
                  new Set(
                    rows.map((r) => r.phase).filter((t): t is string => !!t),
                  ),
                ).map((t) => [t, t] as const),
              ]}
              value={phase}
              onChange={(t) => {
                pick(t);
                move(0);
              }}
            />
          )}
          <Find
            label="入榜日期、股票或代码"
            value={term}
            onChange={(v) => {
              find(v);
              move(0);
            }}
          />
        </div>
      </div>
      {period === "later" && phase && (
        <p className="cp-footnote">
          {phase} · 此筛选下共 {items.length} 条，区间上涨{" "}
          {summarize(items.map((t) => t.later)).up} 条。
        </p>
      )}
      {items.length ? (
        <div className="cp-scroll">
          <table className="cp-table">
            <thead>
              <tr>
                <th>入榜日</th>
                <th>股票</th>
                <th>原榜</th>
                <th>复核</th>
                <th>次日开盘</th>
                <th>次日收盘</th>
                {period === "later" && <th>次日形态</th>}
                <th>起点价</th>
                <th>终点价</th>
                <th>{subset === "known" ? "区间涨跌" : "排除原因"}</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(page * size, (page + 1) * size).map((r) => {
                const [a, b] = price(r, period);
                return (
                  <tr key={r.date + r.x}>
                    <td>
                      {archive ? (
                        r.date
                      ) : (
                        <button
                          title="查看入榜日"
                          className="cp-link"
                          onClick={() => {
                            ctx.changeDisplay("crowd", "solo");
                            ctx.jump("crowd", undefined, r.date, "close");
                          }}
                        >
                          {md(r.date)}
                        </button>
                      )}
                    </td>
                    <td>
                      {r.n}
                      {r.n !== r.x && <small>{r.x}</small>}
                    </td>
                    <td>{scope === "years" ? "—" : r.rank}</td>
                    <td>{r.orders.focus || "—"}</td>
                    <td>{fmt(r.op)}</td>
                    <td>{fmt(r.c1)}</td>
                    {period === "later" && <td>{r.phase}</td>}
                    <td>{fmt(a)}</td>
                    <td>{fmt(b)}</td>
                    <td>
                      {subset === "known" ? (
                        <P v={r[period]} />
                      ) : period === "later" ? (
                        r.lateError
                      ) : (
                        r.error || "报价不可比"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Note>当前条件没有匹配记录。</Note>
      )}
      <Paging page={page} limit={size} total={items.length} set={move} />
      <p className="cp-footnote">
        同一只股票跨日入榜按次计算。各名单分别核价，可比分母可能不同。历史价格比较未计成本、滑点与成交限制，不代表实盘胜率。
      </p>
    </>
  );
}
