import { useState } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChartCandlestick,
  List,
} from "lucide-react";
import type { BoardSelection } from "./rotationBoardModel";
import type { Desk, Rotation as Sheet } from "./model";
import {
  count,
  describe,
  fmt,
  initialRotation,
  md,
  pct,
  ratio,
  tint,
  usePulse,
} from "./model";
import { Drop, Note, P, Seg, Strip, Tag } from "./Ui";

const rules: Record<string, string> = {
  gain: "以同一来源的板块指数计算区间涨幅，只列上涨方向。",
  limits: "当档封板家数，收盘排除 ST。同数时按上涨占比排序。",
  warm: "板块成交占比除以前 5 个交易日的占比中位数。1× 表示持平，超过 1× 才进入榜单。",
  share: "成员成交额占沪深京可核验股票成交额的比例，同股可属多个题材。",
  flow: "当档占比减去所选交易日前的占比，单位是百分点。仅列增量为正的方向。",
};
const metrics: [string, string][] = [
  ["gain", "涨幅"],
  ["limits", "涨停数"],
  ["warm", "成交升温"],
  ["share", "成交占比"],
  ["flow", "占比增量"],
];
function value(metric: string, n: number) {
  return metric === "gain"
    ? pct(n)
    : metric === "warm"
      ? fmt(n, n < 1.005 ? 4 : 2) + "×"
      : metric === "limits"
        ? n + " 只"
        : metric === "share"
          ? fmt(n, n < 0.005 ? 4 : 2) + "%"
          : "+" + fmt(n, n < 0.005 ? 4 : 2) + " 个百分点";
}
type Day = Sheet["days"][number];
type Entry = Day["rows"][number];

export function RotationTarget({
  day,
  entry,
  metric,
  rank,
  active,
  select,
  chart,
  winner = false,
}: {
  day: Day;
  entry: Entry;
  metric: string;
  rank: number;
  active: boolean;
  select: () => void;
  chart: () => void;
  winner?: boolean;
}) {
  const label = day.date + " · " + entry.name;
  const name = (
    <button
      className="cp-rotation-name"
      title={label + " · 查看板块 K 线"}
      aria-label={label + " · 查看板块 K 线"}
      aria-haspopup="dialog"
      onClick={chart}
    >
      {entry.name}
      {winner && <ArrowUpRight size={13} aria-hidden />}
    </button>
  );
  return (
    <>
      <button
        className="cp-rank-select"
        aria-pressed={active}
        aria-label={
          label +
          " · 第 " +
          rank +
          " 名 · " +
          value(metric, entry.value) +
          " · 查看多日排名"
        }
        title={label + " · 查看多日排名"}
        onClick={select}
      />
      {winner ? (
        <>
          <div className="cp-row">
            <b>
              <i className="cp-rank">{rank}</i> {name}
            </b>
            <small>
              {entry.phase ||
                (entry.full && entry.team ? "集体走强" : entry.stage)}
            </small>
          </div>
          <strong className="cp-up">{value(metric, entry.value)}</strong>
          <div className="cp-inline">
            {metric !== "gain" && (
              <small>
                <P v={entry.p} />
              </small>
            )}
            <small>{ratio(entry.u, entry.n)} 上涨</small>
            <small>{count(entry.h)} 涨停</small>
          </div>
        </>
      ) : (
        <>
          {name}
          <b className="cp-up">{value(metric, entry.value)}</b>
        </>
      )}
    </>
  );
}

export default function Rotation({
  ctx,
  openBoard,
}: {
  ctx: Desk;
  openBoard: (selection: BoardSelection) => void;
}) {
  const { scope, metric, period: span } = ctx.display;
  const kind = (v: string) => ctx.changeDisplay("scope", v),
    by = (v: string) => ctx.changeDisplay("metric", v),
    period = (v: string) => ctx.changeDisplay("period", v);
  const [selected, pick] = useState({ date: "", code: "" }),
    [offset, move] = useState(0);
  const multi = ["gain", "flow"].includes(metric);
  const initial = initialRotation(
    ctx.overview,
    scope,
    metric,
    Number(multi ? span : 1),
  );
  const result = usePulse<Sheet>(
    "rotation",
    ctx,
    {
      scope,
      metric,
      span: multi ? span : 1,
    },
    !initial,
  );
  const current = initial ?? result.data;
  const data =
    current &&
    current.date === ctx.date &&
    current.slot === ctx.slot &&
    current.scope === scope &&
    current.metric === metric &&
    current.span === Number(multi ? span : 1)
      ? current
      : null;
  function select(day: Day, entry: Entry) {
    pick({ date: day.date, code: entry.code });
  }
  function viewBoard(day: Day, entry: Entry, chart: boolean) {
    select(day, entry);
    openBoard({
      date: day.date,
      slot: day.slot,
      code: entry.code,
      name: entry.name,
      ranking: {
        metric,
        span: multi ? Number(span) : 1,
        label:
          (multi ? span + " 日" : "") +
          (metrics.find(([k]) => k === metric)?.[1] ?? ""),
        value: value(metric, entry.value),
        rank: day.rows.indexOf(entry) + 1,
      },
      chart,
    });
  }
  const ds = data?.days || [],
    days = ds.slice().reverse(),
    start = Math.min(Math.max(0, days.length - 8), offset);
  const page = days.slice(start, start + 8);
  const active = page.find((d) => d.date === selected.date) || page[0];
  const row =
    active?.rows.find((r) => r.code === selected.code) || active?.rows[0];
  const past = ds.slice(0, ds.findIndex((d) => d === active) + 1).slice(-15);
  const hits = past.map(
    (d) => d.rows.findIndex((r) => r.code === row?.code) + 1,
  );
  const stats = ctx.overview.totals;
  function reset() {
    pick({ date: "", code: "" });
    move(0);
  }
  const index = active?.rows.indexOf(row) + 1;
  return (
    <div
      className="cp-page"
      data-rotation-source={data && initial ? "overview" : undefined}
    >
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <h2>热点轮动</h2>
          <Drop
            label="板块范围"
            value={scope}
            onChange={(v) => {
              kind(v);
              reset();
            }}
            options={[
              ["concept", "概念"],
              ["industry", "行业"],
              ["branch", "细分行业"],
              ["parent", "上位主题"],
            ]}
          />
        </div>
        <Seg
          label="轮动指标"
          value={metric}
          onChange={(v) => {
            by(v);
            reset();
          }}
          options={metrics}
        />
      </div>
      <div className="cp-row cp-help">
        <details className="cp-hint">
          <summary>
            {count(stats[scope])} 个方向 · 过滤 {count(stats.attribute)} 个属性
            · {count(stats.parent)} 个上位主题单列
          </summary>
          <p>
            融资融券、沪深股通、业绩与风格等交易属性不参与主线。覆盖至少 10%
            样本，或覆盖至少 5%
            且前三行业不足四分之一的概念另列。综合、其他行业不参与排名。
          </p>
          <p>
            成交升温看相对倍数，占比增量看绝对增幅。两者都只描述成交活跃度，不能推断净流入。盘中仅与此前交易日同一时点比较，缺档不以收盘或其他时点代替。
          </p>
        </details>
        <small>
          {rules[metric]}{" "}
          {ctx.slot !== "close" ? "所选日用盘中同档，往日列显示各日收盘。" : ""}
        </small>
      </div>
      {!data ? (
        <Note error={result.error} reload={result.reload}>
          正在核对历史指数与成交占比…
        </Note>
      ) : (
        <>
          <div className="cp-row cp-tools">
            <h3>
              {md(active?.date)} 前三{" "}
              <small>
                {active?.known} / {active?.total} 个方向有可比数据
              </small>
            </h3>
            {multi && (
              <Seg
                label="交易日跨度"
                value={span}
                onChange={(v) => {
                  period(v);
                  reset();
                }}
                options={["1", "3", "5", "10", "20"].map((v) => [v, v + " 日"])}
              />
            )}
          </div>
          <Strip
            className="cp-winners"
            identity={row?.code + metric + span + active?.date}
          >
            {active?.rows.slice(0, 3).map((r, j) => (
              <div key={r.code} className="cp-winner">
                <RotationTarget
                  day={active}
                  entry={r}
                  rank={j + 1}
                  metric={metric}
                  active={r.code === row?.code}
                  winner
                  select={() => select(active, r)}
                  chart={() => viewBoard(active, r, true)}
                />
              </div>
            ))}
          </Strip>
          {row && active ? (
            <section className="cp-summary">
              <div className="cp-row">
                <div className="cp-inline">
                  <h3>
                    <button
                      className="cp-rotation-name"
                      aria-haspopup="dialog"
                      title={active.date + " · 查看板块 K 线"}
                      onClick={() => viewBoard(active, row, true)}
                    >
                      {row.name} <ArrowUpRight size={13} aria-hidden />
                    </button>
                  </h3>
                  <Tag color="blue">
                    {md(active.date) + " 第 " + index + " 名"}
                  </Tag>
                  <small>
                    近 {past.filter((d) => d.known).length} 个可比日上榜{" "}
                    {hits.filter(Boolean).length} 次
                  </small>
                </div>
                <div className="cp-inline">
                  <button
                    className="cp-link"
                    aria-haspopup="dialog"
                    onClick={() => viewBoard(active, row, false)}
                  >
                    <List size={14} />
                    成分股
                  </button>
                  <button
                    className="cp-link"
                    aria-haspopup="dialog"
                    onClick={() => viewBoard(active, row, true)}
                  >
                    <ChartCandlestick size={14} />
                    板块 K 线
                  </button>
                  <button
                    className="cp-link"
                    onClick={() =>
                      ctx.jump("main", row.code, active.date, active.slot)
                    }
                  >
                    查看当日题材 <ArrowUpRight size={14} />
                  </button>
                </div>
              </div>
              <div className="cp-inline cp-statline">
                <span>
                  单日 <P v={row.p} />
                </span>
                <span>上涨 {ratio(row.u, row.n)}</span>
                <span>封板 {count(row.h)}</span>
                <span>
                  成交占比 {row.share == null ? "—" : fmt(row.share) + "%"}
                </span>
                {row.base != null && row.share != null && (
                  <>
                    <span>
                      前 5 日{active.slot === "close" ? "" : "同档"}中位{" "}
                      {fmt(row.base)}%
                    </span>
                    <span>
                      相对{" "}
                      <b className={tint(row.share / row.base, 1)}>
                        {value("warm", row.share / row.base)}
                      </b>
                    </span>
                  </>
                )}
                {row.prior != null && row.share != null && (
                  <span>
                    较 {multi ? span : 1} 日前
                    {active.slot === "close" ? "" : "同档"}{" "}
                    <b className={tint(row.share - row.prior)}>
                      {row.share > row.prior ? "+" : ""}
                      {fmt(row.share - row.prior, 4)} 个百分点
                    </b>
                  </span>
                )}
              </div>
              <Strip className="cp-history" identity={active.date + row.code}>
                {past.map((d, j) => (
                  <button
                    disabled={!hits[j]}
                    key={d.date}
                    aria-pressed={active === d}
                    title={
                      d.date +
                      " · " +
                      (hits[j]
                        ? "第 " + hits[j] + " 名"
                        : d.known
                          ? "未上榜"
                          : "缺数据")
                    }
                    onClick={() => {
                      if (!page.includes(d))
                        move(Math.max(0, days.indexOf(d) - 3));
                      select(d, d.rows[hits[j] - 1]);
                    }}
                  >
                    <span>{md(d.date)}</span>
                    <b>{hits[j] || (d.known ? "–" : "·")}</b>
                  </button>
                ))}
              </Strip>
              <div className="cp-inline">
                <Tag>{row.stage}</Tag>
                <span>
                  {row.judgment ||
                    (row.full && row.team
                      ? "涨幅、上涨面和封板同时达标。"
                      : row.n == null
                        ? "该日未核验成员，不推断上涨面。"
                        : row.wide
                          ? "上涨面高于市场，关注前排承接。"
                          : "上涨面没有同时超过半数和全场。")}
                </span>
              </div>
            </section>
          ) : (
            <Note>
              该日没有满足口径的可比方向。需要历史基准或名单时，缺档不补零。
            </Note>
          )}
          <div className="cp-row cp-tools">
            <h3>
              每日前十 <small>点格子看多日排名，点名称看 K 线</small>
            </h3>
            <div className="cp-inline">
              <button
                className="cp-link"
                disabled={start + 8 >= days.length}
                onClick={() => move(start + 8)}
              >
                <ChevronLeft size={13} />
                更早
              </button>
              <small>
                {md(page.at(-1)?.date)} — {md(page[0]?.date)}
              </small>
              <button
                className="cp-link"
                disabled={start === 0}
                onClick={() => move(Math.max(start - 8, 0))}
              >
                较新
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
          <Strip className="cp-scroll" identity={active?.date} inset={34}>
            <div
              className="cp-matrix"
              style={{
                gridTemplateColumns: `34px repeat(${Math.max(page.length, 1)}, minmax(112px,1fr))`,
              }}
            >
              <small>排名</small>
              {page.map((d) => (
                <button
                  key={d.date}
                  className="cp-matrix-day"
                  aria-pressed={d === active}
                  onClick={() => pick({ date: d.date, code: "" })}
                >
                  {md(d.date)}
                  {d.slot !== "close" &&
                    " · " +
                      ctx.clock.slots.find((t) => t.slot === d.slot)?.label}
                </button>
              ))}
              {Array.from({ length: 10 }, (_, i) => [
                <i className="cp-rank-track" key={"r" + i}>
                  <span className="cp-rank">{i + 1}</span>
                </i>,
                ...page.map((d) => {
                  const r = d.rows[i];
                  return r ? (
                    <div
                      key={d.date + i}
                      className={
                        "cp-cell" + (row?.code === r.code ? " cp-match" : "")
                      }
                      style={
                        { "--heat": (11 - i) * 0.009 } as React.CSSProperties
                      }
                    >
                      <RotationTarget
                        day={d}
                        entry={r}
                        rank={i + 1}
                        metric={metric}
                        active={row === r}
                        select={() => select(d, r)}
                        chart={() => viewBoard(d, r, true)}
                      />
                    </div>
                  ) : (
                    <span key={d.date + i} className="cp-cell">
                      —
                    </span>
                  );
                }),
              ])}
            </div>
          </Strip>
        </>
      )}
    </div>
  );
}
