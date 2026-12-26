import { useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useApi } from "../../../lib/api";
import { count, fmt, match, md, pulsePath, tint } from "./model";
import type { Desk, Num } from "./model";
import {
  Dialog,
  Drop,
  Find,
  Lines,
  Note,
  P,
  Paging,
  Seg,
  Strip,
  Tag,
} from "./Ui";

type Pick = { date: string; set: (d: string) => void };
type AnnualDay = {
  date: string;
  price: Num;
  p: Num;
  p5: Num;
  p20: Num;
  sh: Num;
  market: Num;
  size: number;
  rank: Num;
  label: number;
  ok: boolean;
  sample: [number, number];
  events: [string, string, string | null, Num, Num, string][];
};
type Year = {
  titles: [string, string, string][];
  code: string;
  family?: string;
  broad: boolean;
  lex: string[];
  kind: string;
  rows: AnnualDay[];
  phases: string[];
  periods: string[];
  trials: Num[][][][];
};
type MedDay = {
  d: string;
  ok: boolean;
  n: number;
  total: number;
  again: Num;
  first: number;
  sh: Num;
  ix: Record<string, [Num, Num, Num, Num, number]>;
  head: string[];
  lead: string;
  stage: string;
  limited: [
    string,
    string,
    Num,
    string | null,
    string,
    string,
    string,
    boolean | null,
    boolean,
    Num,
  ][];
};
type Med = {
  industries: string[];
  concepts: string[];
  groups: string[];
  names: Record<string, string>;
  rows: MedDay[];
};

export default function Retrospective({
  ctx,
  initial,
  close,
}: {
  ctx: Desk;
  initial: string;
  close: () => void;
}) {
  const [date, set] = useState(initial === "medicine" ? "" : ctx.date);
  const [section, change] = useState(initial);
  const [code, select] = useState(
    ctx.topic &&
      ["concept", "industry", "parent", "residual", "attribute"].includes(
        ctx.topic.scope,
      )
      ? ctx.topic.code
      : "",
  );
  function detail(id: string, d: string) {
    select(id);
    set(d);
    change("annual");
  }
  function go(id: string, d: string) {
    close();
    ctx.jump("main", id, d, "close");
  }
  return (
    <Dialog
      title="年内回看"
      sub="历史调研存档 · 仅供回看"
      large
      onClose={close}
    >
      <div className="cp-retro">
        <div className="cp-row cp-tools">
          <Seg
            label="存档范围"
            value={section}
            onChange={(v) => {
              change(v);
              set(v === "medicine" ? "" : date);
            }}
            options={[
              ["annual", "行业与概念"],
              ["medicine", "医药专题"],
            ]}
          />
          <small>缺少当日成分时只核对指数和原文，不用今天的名单倒推。</small>
        </div>
        {section === "medicine" ? (
          <Medicine date={date} set={set} detail={detail} />
        ) : (
          <Annual
            code={code}
            date={date}
            set={set}
            select={select}
            open={go}
            active={ctx.clock.dates}
          />
        )}
      </div>
    </Dialog>
  );
}

function DayControl({ days, date, set }: { days: string[] } & Pick) {
  const n = days.indexOf(date);
  return (
    <div className="cp-date">
      <button
        aria-label="存档上一日"
        disabled={n <= 0}
        onClick={() => set(days[n - 1])}
      >
        <ChevronLeft size={15} />
      </button>
      <Drop
        label="历史交易日"
        value={date}
        onChange={set}
        options={[...days].reverse().map((d) => [d, d.replaceAll("-", ".")])}
      />
      <button
        aria-label="存档下一日"
        disabled={n === days.length - 1}
        onClick={() => set(days[n + 1])}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  );
}

function Annual({
  code,
  select,
  date,
  set,
  active,
  open,
}: Pick & {
  code: string;
  select: (id: string) => void;
  active: string[];
  open: (id: string, d: string) => void;
}) {
  const [family, scope] = useState("local"),
    [range, span] = useState("60"),
    [mode, view] = useState("end");
  const [filter, filterBy] = useState("signal"),
    [word, find] = useState(""),
    [page, to] = useState(0),
    [list, start] = useState(0);
  const [search, searchFor] = useState("");
  const req = useApi<Year>(
    pulsePath("study/annual", { code, family: family === "all" }),
  );
  const z = req.data;
  if (!z)
    return (
      <Note error={req.error} reload={req.reload}>
        读取逐日指数与当时的涨停理由…
      </Note>
    );
  const t = z.rows,
    i = t.findIndex((r) => r.date === date),
    index = i < 0 ? t.length - 1 : i,
    r = t[index];
  const id = z.code,
    name = z.titles.find((v) => v[0] === id)?.[1] || id;
  const end = mode === "end" ? index + 1 : t.length;
  const chartEnd = Math.min(end, index + 1 + Math.floor(Number(range) / 2));
  const visible = t.slice(Math.max(0, chartEnd - Number(range)), chartEnd);
  const first = visible.findIndex((v) => v.price && v.sh);
  const basis = first < 0 ? null : visible[first];
  const relative = (key: "price" | "sh") =>
    visible.map((v, j) =>
      basis?.[key] && j >= first && v[key]
        ? 100 * (v[key] / basis[key] - 1)
        : null,
    );
  const rows = t
    .slice(0, end)
    .reverse()
    .filter(
      (q) =>
        filter === "all" ||
        (filter === "signal"
          ? q.p != null &&
            q.p > 0 &&
            q.rank != null &&
            q.rank <= Math.ceil(q.size * 0.1)
          : filter === "fall"
            ? [3, 5, 6].includes(q.label)
            : q.events.length),
    );
  const pos = Math.min(page, Math.max(0, Math.ceil(rows.length / 8) - 1));
  const title = (q: AnnualDay) =>
    z.phases[q.label - 1] ||
    (q.p != null &&
    q.p > 0 &&
    q.rank != null &&
    q.rank <= Math.ceil(q.size * 0.1)
      ? "前列"
      : "—");
  const count20 = t.slice(Math.max(0, index - 19), index + 1);
  const partial = count20.length < 20 || count20.some((x) => !x.ok);
  const hits = r.events.filter(([x, n, , , , why]) => match(search, x, n, why));
  function pick(d: string) {
    set(d);
    start(0);
    searchFor("");
  }
  function change(k: string) {
    select(k);
    find("");
    to(0);
    start(0);
    searchFor("");
    scope("local");
  }
  const options = z.titles.filter(([k, n]) => match(word, k, n));
  return (
    <>
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <div className="cp-lookup">
            <Find label="搜索年内行业或概念" value={word} onChange={find} />
            {word && (
              <div className="cp-menu">
                {options.slice(0, 20).map(([k, n]) => (
                  <button key={k} onClick={() => change(k)}>
                    {n}
                    <small>{k}</small>
                  </button>
                ))}
                {!options.length && <Note>没有匹配的历史指数</Note>}
              </div>
            )}
          </div>
          <Drop
            label="年内题材"
            value={id}
            onChange={change}
            options={z.titles.map(([k, n, a]) => [
              k,
              n + (a === "parent" ? " · 上位主题" : ""),
            ])}
          />
          <small>
            {t.length} 个交易日 · {md(t[0].date)} 至 {md(t[t.length - 1].date)}
          </small>
        </div>
        <DayControl days={t.map((q) => q.date)} date={r.date} set={pick} />
      </div>
      <div className="cp-hero">
        <div className="cp-row cp-tools">
          <div className="cp-inline">
            <h2>
              {name}　<P v={r.p} />
            </h2>
            <Tag>{title(r)}</Tag>
            <small>
              {z.kind}第 {count(r.rank)} / {r.size}　5 日 <P v={r.p5} />
              　20 日 <P v={r.p20} />
            </small>
          </div>
          <div className="cp-inline">
            <Seg
              label="年内回看区间"
              value={range}
              onChange={span}
              options={[
                ["20", "20 日"],
                ["60", "60 日"],
                ["500", "年内"],
              ]}
            />
            <Seg
              label="显示区间"
              value={mode}
              onChange={(v) => {
                view(v);
                to(0);
              }}
              options={[
                ["end", "截至选日"],
                ["all", "前后对照"],
              ]}
            />
          </div>
        </div>
        <Lines
          key={id + mode + range + r.date}
          labels={visible.map((q) => md(q.date))}
          selected={visible.indexOf(r)}
          onPick={(j) => pick(visible[j].date)}
          height={165}
          lines={[
            { name, values: relative("price"), fill: true },
            { name: "上证", values: relative("sh"), dashed: true },
          ]}
        />
        <div className="cp-hero-caption">
          {basis ? md(basis.date) + " 同步归零" : "区间内缺少共同起点"} ·{" "}
          {mode === "all"
            ? "包括选日后的交易日，仅作事后回看"
            : "只展示选日及之前的收盘"}
          　板块收盘 {fmt(r.price, 3)}　上证 <P v={r.market} />
        </div>
      </div>
      <div className="cp-year-panels">
        <section>
          <div className="cp-row cp-tools">
            <h3>历史节点</h3>
            <Drop
              label="节点类型"
              value={filter}
              onChange={(v) => {
                filterBy(v);
                to(0);
              }}
              options={[
                ["signal", "涨幅前一成"],
                ["fall", "首次回落与回升"],
                ["text", "原文提及"],
                ["all", "全部交易日"],
              ]}
            />
          </div>
          {rows.length ? (
            <>
              <div className="cp-scroll">
                <table className="cp-table cp-archive-days">
                  <thead>
                    <tr>
                      <th>收盘</th>
                      <th>阶段</th>
                      <th>涨幅</th>
                      <th>排名</th>
                      <th>提及</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(pos * 8, pos * 8 + 8).map((day) => (
                      <tr
                        key={day.date}
                        className="cp-hit"
                        aria-current={day === r || undefined}
                        onClick={() => pick(day.date)}
                      >
                        <td>
                          <button className="cp-link">{md(day.date)}</button>
                        </td>
                        <td>{title(day)}</td>
                        <td>
                          <P v={day.p} />
                        </td>
                        <td>{count(day.rank)}</td>
                        <td>
                          {day.ok ? "" : "≥"}
                          {day.events.length}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Paging page={pos} set={to} limit={8} total={rows.length} />
            </>
          ) : (
            <Note>所选区间内没有这类节点。</Note>
          )}
        </section>
        <section>
          <div className="cp-row cp-tools">
            <h3>
              {md(r.date)} 原文提及{" "}
              <small>
                {!r.ok ? "至少 " : ""}
                {r.events.length} 只
              </small>
            </h3>
            <Find
              label="搜索当日股票或理由"
              value={search}
              onChange={(v) => {
                searchFor(v);
                start(0);
              }}
            />
            {z.family && (
              <Seg
                label="年内理由范围"
                value={z.broad ? "all" : "local"}
                onChange={(v) => {
                  scope(v);
                  start(0);
                  to(0);
                }}
                options={[
                  ["local", "原题材"],
                  ["all", z.family + "链"],
                ]}
              />
            )}
          </div>
          {hits.length ? (
            <>
              <div className="cp-scroll">
                <table className="cp-table cp-archive-stock">
                  <thead>
                    <tr>
                      <th>股票</th>
                      <th>封板</th>
                      <th>当日</th>
                      <th>20 日提及</th>
                      <th>当时理由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hits
                      .slice(list * 6, list * 6 + 6)
                      .map(([x, n, clock, b, p, why]) => (
                        <tr key={x}>
                          <td>
                            {n}
                            <small>{x.slice(0, 6)}</small>
                          </td>
                          <td>
                            {count(b)} 板<small>{clock || "—"}</small>
                          </td>
                          <td>
                            <P v={p} />
                          </td>
                          <td>
                            {partial ? "≥" : ""}
                            {
                              count20.filter((v) =>
                                v.events.some((q) => q[0] === x),
                              ).length
                            }
                          </td>
                          <td>{why || "—"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <Paging page={list} set={start} limit={6} total={hits.length} />
            </>
          ) : (
            <Note>
              {search
                ? "当日已核验的原文里没有匹配项"
                : r.ok
                  ? "当日未见相关原文"
                  : "现有记录未见匹配，当日原文不全"}
            </Note>
          )}
          <p className="cp-footnote">
            当日全场原文核验 {r.sample.join("/")} 条。≥ 只计已核实的记录。
            {z.lex.length > 0 &&
              "匹配词包括 " + z.lex.slice(0, 6).join("、") + "。"}
          </p>
          {active.includes(r.date) && (
            <button className="cp-link" onClick={() => open(id, r.date)}>
              当日完整观察 <ArrowUpRight size={15} />
            </button>
          )}
        </section>
      </div>
      <Trials key={id} study={z} />
    </>
  );
}

function Trials({ study: z }: { study: Year }) {
  const [period, change] = useState("0"),
    [span, set] = useState("0");
  const rows = z.trials[Number(period)][Number(span)];
  return (
    <details className="cp-hint">
      <summary>事后检验 · {z.kind}首次回落和回升</summary>
      <div className="cp-row cp-tools">
        <Drop
          label="存档检验区间"
          value={period}
          options={z.periods.map((n, i) => [
            String(i),
            i ? n : "年初至存档末日",
          ])}
          onChange={change}
        />
        <Seg
          value={span}
          label="后续区间"
          options={[
            ["0", "1 日后"],
            ["1", "3 日后"],
            ["2", "5 日后"],
          ]}
          onChange={set}
        />
      </div>
      <div className="cp-scroll">
        <table className="cp-table">
          <thead>
            <tr>
              <th>同类指数分组</th>
              <th>方向日</th>
              <th>日期数</th>
              <th>随后收涨</th>
              <th>变动中位数</th>
              <th>相对上证中位数</th>
              <th>按日等权中位数</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([n, d, up, p, ex, , m], j) => (
              <tr key={j}>
                <td>{z.phases[j]}</td>
                <td>{count(n)}</td>
                <td>{count(d)}</td>
                <td>{count(up)}</td>
                <td>
                  <P v={p} d={3} />
                </td>
                <td>
                  <P v={ex} d={3} />
                </td>
                <td>
                  <P v={m} d={3} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cp-footnote">
        全组收盘指数按当日同类涨幅前一成且收涨识别强势。前四日至少两次强势、昨日仍强，今日收跌记首次收跌。回升从回升日重新计起，起点与样本不同。这里使用完整存档期的事后结果，不参与主线筛选。
      </p>
    </details>
  );
}

function Medicine({
  date,
  set,
  detail,
}: Pick & { detail: (k: string, d: string) => void }) {
  const req = useApi<Med>(pulsePath("study/medicine"));
  const [type, change] = useState("all"),
    [group, select] = useState("all"),
    [name, find] = useState(""),
    [page, to] = useState(0),
    [focus, mark] = useState("");
  const a = req.data;
  if (!a)
    return (
      <Note error={req.error} reload={req.reload}>
        核对医药行业与涨停理由…
      </Note>
    );
  const { industries, concepts, names, rows } = a;
  const bySize = [...rows]
    .filter((q) => q.ok)
    .sort((u, v) => v.limited.length - u.limited.length);
  const keyDays = [
    ...new Set([
      ...rows.filter((q) => q.head.length === industries.length),
      ...bySize.slice(0, 5),
    ]),
  ].sort((u, v) => u.d.localeCompare(v.d));
  const r =
    rows.find((q) => q.d === date) || bySize[0] || rows[rows.length - 1];
  const index = rows.indexOf(r),
    visible = rows.slice(Math.max(index - 10, 0), index + 1);
  const order = (ks: string[]) =>
    [...ks].sort((u, v) => (r.ix[u][1] ?? 9999) - (r.ix[v][1] ?? 9999));
  const code = focus || r.lead;
  const current = r.ix[code];
  const events = r.limited.filter(
    ([n, x, , , g, , reason, again, first]) =>
      match(name, n, x, reason) &&
      (group === "all" || g === group) &&
      (type === "all" || (type === "first" ? first : again)),
  );
  const pg = Math.min(page, Math.max(0, Math.ceil(events.length / 8) - 1));
  function pick(d: string) {
    set(d);
    to(0);
    change("all");
    select("all");
    find("");
    mark("");
  }
  return (
    <>
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <h3>医药轮动</h3>
          <small>
            {rows.length} 个交易日 · {industries.length} 个行业 ·{" "}
            {concepts.length} 个概念
          </small>
          {!!keyDays.length && (
            <Drop
              label="医药节点"
              value={keyDays.includes(r) ? r.d : ""}
              onChange={pick}
              options={[
                ...(!keyDays.includes(r) ? [["", "常见节点"] as const] : []),
                ...keyDays.map(
                  (v) =>
                    [
                      v.d,
                      md(v.d) +
                        (v.head.length === industries.length
                          ? "　六行业进前列"
                          : "　提及 " + v.limited.length + " 只"),
                    ] as const,
                ),
              ]}
            />
          )}
        </div>
        <DayControl days={rows.map((v) => v.d)} date={r.d} set={pick} />
      </div>
      <div className="cp-med-wrap">
        <div>
          <div className="cp-row cp-tools">
            <div className="cp-inline">
              <h3>
                {md(r.d)}　{r.stage}
              </h3>
              <Tag>
                {r.head.length + " / " + industries.length + " 进前一成"}
              </Tag>
            </div>
            <small>
              上证 <P v={r.sh} />
            </small>
          </div>
          <Strip className="cp-scroll" tail identity={r.d}>
            <table className="cp-table cp-med">
              <thead>
                <tr>
                  <th>行业 · %</th>
                  {visible.map((v) => (
                    <th key={v.d}>
                      <button onClick={() => pick(v.d)}>{md(v.d)}</button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {order(industries).map((k) => (
                  <tr key={k}>
                    <td>
                      <button
                        className="cp-link"
                        aria-pressed={code === k}
                        onClick={() => mark(k)}
                      >
                        {names[k]}
                      </button>
                    </td>
                    {visible.map((v) => {
                      const [p, rank, , , strong] = v.ix[k];
                      return (
                        <td key={v.d}>
                          <button
                            onClick={() => {
                              pick(v.d);
                              mark(k);
                            }}
                            aria-pressed={code === k && r === v}
                            title={
                              md(v.d) +
                              " " +
                              names[k] +
                              " · 第 " +
                              count(rank) +
                              " 名"
                            }
                            className={tint(p)}
                            style={{
                              backgroundColor: `color-mix(in srgb,currentColor ${Math.min(32, Math.abs(p || 0) * 4 + 4)}%,var(--surface))`,
                            }}
                          >
                            {p != null && p > 0 ? "+" : ""}
                            {fmt(
                              p,
                              p != null && p !== 0 && Math.abs(p) < 0.05
                                ? 2
                                : 1,
                            )}
                            {!!strong && <i />}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {["前一成", "原文提及", "连续提及"].map((label, n) => (
                  <tr key={n}>
                    <td>{label}</td>
                    {visible.map((v) => (
                      <td key={v.d}>
                        <button onClick={() => pick(v.d)}>
                          {n === 0
                            ? v.head.length
                            : n === 1
                              ? (v.ok ? "" : "≥") + v.limited.length
                              : count(v.again)}
                        </button>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Strip>
          <p className="cp-footnote">
            圆点代表收涨且在同类指数中排进前
            10%。点击某格切换行业和日期。连续提及需要相邻两日涨停原文都完整。
          </p>
        </div>
        <div>
          <div className="cp-row cp-tools">
            <h3>相关概念</h3>
            <small>按当日涨幅排名</small>
          </div>
          <div className="cp-med-list">
            {order(concepts).map((k) => (
              <button key={k} aria-pressed={code === k} onClick={() => mark(k)}>
                <span>{names[k]}</span>
                <P v={r.ix[k][0]} />
              </button>
            ))}
          </div>
          {current && (
            <div className="cp-med-peek">
              <div className="cp-row">
                <h3>{names[code]}</h3>
                <b>
                  <P v={current[0]} />
                </b>
              </div>
              <p>
                同类第 {count(current[1])} 名　5 日 <P v={current[2]} />
                　20 日 <P v={current[3]} />
              </p>
              <button className="cp-link" onClick={() => detail(code, r.d)}>
                查看年内走势和理由 <ArrowUpRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <h3>
            医药相关涨停原文{" "}
            <small>
              {md(r.d)} · {r.ok ? "" : "至少 "}
              {r.limited.length} 只
            </small>
          </h3>
          <Seg
            label="医药涨停范围"
            value={type}
            onChange={(v) => {
              change(v);
              to(0);
            }}
            options={[
              ["all", "全部"],
              ["first", "首项理由"],
              ["relay", "连续提及"],
            ]}
          />
        </div>
        <div className="cp-inline">
          <Drop
            label="医药理由分类"
            value={group}
            onChange={(v) => {
              select(v);
              to(0);
            }}
            options={[
              ["all", "全部类别"],
              ...a.groups.map((x) => [x, x] as const),
            ]}
          />
          <Find
            value={name}
            label="搜索医药股或原文"
            onChange={(v) => {
              find(v);
              to(0);
            }}
          />
        </div>
      </div>
      {events.length ? (
        <>
          <div className="cp-scroll">
            <table className="cp-table cp-archive-stock">
              <thead>
                <tr>
                  <th>个股</th>
                  <th>理由分类</th>
                  <th>涨幅</th>
                  <th>板数</th>
                  <th>封板</th>
                  <th>连续提及</th>
                  <th>原始理由</th>
                </tr>
              </thead>
              <tbody>
                {events
                  .slice(pg * 8, pg * 8 + 8)
                  .map(([n, x, h, clock, g, word, reason, again, first, p]) => (
                    <tr key={x}>
                      <td>
                        {n}
                        <small>{x.slice(0, 6)}</small>
                      </td>
                      <td>
                        {g}
                        <small>
                          {first ? "首项" : "相关"} · {word}
                        </small>
                      </td>
                      <td>
                        <P v={p} />
                      </td>
                      <td>{count(h)}</td>
                      <td>{clock || "—"}</td>
                      <td>{again == null ? "待核" : again ? "是" : "否"}</td>
                      <td>{reason}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <Paging page={pg} set={to} total={events.length} limit={8} />
        </>
      ) : (
        <Note>
          {type === "relay" && r.again == null
            ? "相邻原文不完整，连续提及数量待核。"
            : "在当前已核验记录中没有匹配项。"}
        </Note>
      )}
      <p className="cp-footnote">
        当日全场原文已核验 {r.n}/{r.total}{" "}
        条。按原文最先命中的医药词归类，一股只计一次。这里汇总各医药方向，选中单一指数可进入年内回看核对该方向。
      </p>
    </>
  );
}
