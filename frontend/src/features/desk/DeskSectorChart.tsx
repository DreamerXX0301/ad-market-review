import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { sectorActivityField, useApi, type Row } from "../../lib/api";
import { Loading, ErrorBox } from "../../components/UI";
import { integer, compactQuantity } from "../../lib/format";
import { sectorChartsStatusView } from "../data/dataPresentation";
import { amountActivityView } from "../market/amountActivityPresentation";
import { sectorTableColumns } from "./DeskSectorsData";
import { Change, DataRows, Head, Metrics, Note, Seg } from "./Prototype";
import {
  sameSectorSeries,
  sectorCode,
  sectorPlot,
  sectorWindowPath,
} from "./sectorData";
import { type Period, type PlotData } from "./deskData";
import IndexChart from "./IndexChart";
import "./DeskOverview.css";

type Params = { date: string; head: string };
export function SectorPlot({
  id,
  name,
  date,
  head,
  open,
}: { id: string; name: string; open: () => void } & Params) {
  const [period, change] = useState<Period>("D");
  const result = useApi<PlotData>(sectorWindowPath(id, date, period, 250));
  const data = sectorPlot(result.data, id, date, head, period);
  const error =
    result.error ||
    (!data && !result.loading
      ? "找不到名称、日期及行情版本一致的板块原件。"
      : "");
  return (
    <div className="desk-home sector-preview">
      <IndexChart
        name={name}
        id={id}
        date={date}
        period={period}
        change={change}
        data={data}
        error={error}
        retry={result.reload}
        open={open}
      />
      <div className="footnote">
        板块指数 · 原始点位 · 历史成员覆盖独立核验。{data?.coverage_notice}
      </div>
    </div>
  );
}
export function activeValue(row: Row, key: string) {
  const data = amountActivityView(
    row[sectorActivityField]?.[key],
    10,
    "板块榜单",
  );
  return data.count == null
    ? "—"
    : (data.complete ? "" : "已观察 ") + integer(data.count) + " 次";
}
export function periodValue(r: Row) {
  const metrics = r._sector_metrics;
  return (
    <span
      title={
        metrics?.price_reason || "同源板块指数相对七个市场交易日前的收盘涨幅"
      }
    >
      {metrics?.pending ? "…" : <Change value={metrics?.return_7d_pct} />}
    </span>
  );
}
export function limitValue(r: Row) {
  const metrics = r._sector_metrics;
  const count = metrics?.daily_limit_up_count,
    observed = metrics?.daily_limit_up_observed_count;
  return (
    <span
      title={metrics?.daily_limit_up_reason || "观察日归档成分股的收盘涨停家数"}
    >
      {metrics?.pending
        ? "…"
        : count != null
          ? integer(count) + " 家"
          : observed > 0
            ? "至少 " + integer(observed) + " 家"
            : "待核验"}
    </span>
  );
}
function RelativeChart({
  rows,
  series,
  dates,
}: {
  rows: Row[];
  series: number[][];
  dates: string[];
}) {
  const low = Math.floor(Math.min(...series.flat())),
    high = Math.ceil(Math.max(...series.flat()));
  const w = 690,
    h = 229,
    x = (i: number) => 13 + (i * (w - 65)) / 19,
    y = (p: number) => 14 + (high - p) * ((h - 46) / (high - low || 1));
  const colors = ["var(--ma10)", "var(--ma5)", "var(--ma20)"];
  const [cursor, pick] = useState<number | null>(null);
  const index = cursor ?? 19;
  return (
    <>
      <div className="wrap g16">
        <span className="meta">{dates[index]}</span>
        {rows.map((r, i) => (
          <div key={sectorCode(r)} className="row">
            <span className="dot" style={{ background: colors[i] }} />
            {r.name} <Change value={series[i][index]} />
          </div>
        ))}
      </div>
      <svg
        className="ui-relative"
        role="img"
        aria-label="板块近 20 根日 K 相对涨跌幅"
        viewBox={"0 0 " + w + " " + h}
        tabIndex={0}
        onBlur={() => pick(null)}
        onPointerLeave={() => pick(null)}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          pick(
            Math.max(
              0,
              Math.min(
                19,
                Math.round(
                  ((((e.clientX - box.left) * w) / box.width - 13) * 19) /
                    (w - 65),
                ),
              ),
            ),
          );
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            pick(
              Math.min(
                19,
                Math.max(0, index + (e.key === "ArrowLeft" ? -1 : 1)),
              ),
            );
          }
        }}
      >
        {[...new Set([high, 0, low])].map((v) => (
          <g key={v}>
            <path
              d={"M12 " + y(v) + "H" + (w - 48)}
              fill="none"
              stroke="var(--line)"
              strokeDasharray="5 4"
            />
            <text x={w - 4} y={y(v) + 4} textAnchor="end">
              {v}%
            </text>
          </g>
        ))}
        {cursor !== null && (
          <path
            d={"M" + x(cursor) + " 14V" + (h - 32)}
            stroke="var(--dim2)"
            strokeDasharray="3 3"
          />
        )}
        {series.map((a, i) => (
          <g key={i}>
            <polyline
              stroke={colors[i]}
              strokeWidth="2.3"
              strokeLinejoin="round"
              fill="none"
              strokeDasharray={["none", "6 3", "2 3"][i]}
              points={a.map((v, j) => x(j) + "," + y(v)).join(" ")}
            />
            <circle cx={x(index)} cy={y(a[index])} r={4} fill={colors[i]} />
          </g>
        ))}
        {[0, 6, 12, 19].map((i) => (
          <text
            key={i}
            x={x(i)}
            y={h - 6}
            textAnchor={i === 0 ? "start" : "middle"}
          >
            {dates[i].slice(5)}
          </text>
        ))}
      </svg>
      <p className="sub">
        {dates[0]} 至 {dates[19]} · 对齐 20 根日 K，各自相对第一根收盘的变化，共
        19 个间隔。
      </p>
    </>
  );
}

const comparison = [
  ...sectorTableColumns(false),
  {
    key: "advancers",
    label: "上涨 / 有报价",
    read: (r: Row) =>
      Number.isFinite(r.up_count) && r.observed_count > 0
        ? r.up_count / r.observed_count
        : null,
  },
  {
    key: "membership_observed_date",
    label: "成员采集",
    read: (r: Row) => r.membership_observed_date,
  },
];
function comparisonValues(row: Row) {
  return [
    <Change value={row.change_pct} />,
    periodValue(row),
    compactQuantity(row.amount),
    limitValue(row),
    activeValue(row, "change_pct"),
    activeValue(row, "amount"),
    integer(row.up_count) + " / " + integer(row.observed_count),
    row.membership_observed_date || "—",
  ];
}

export function CompareSectors({
  date,
  head,
  rows,
  pick,
}: Params & { rows: Row[]; pick: (r: Row) => void }) {
  const [view, setView] = useState<"rows" | "matrix">("rows");
  const read = (r: Row) =>
    r ? sectorWindowPath(sectorCode(r), date, "D", 20) : null;
  const a = useApi<Row>(read(rows[0])),
    b = useApi<Row>(read(rows[1])),
    c = useApi<Row>(read(rows[2]));
  const packets = [a, b, c].slice(0, rows.length);
  const error = packets.find((p) => p.error);
  const lines = sameSectorSeries(
    rows,
    packets.map((p) => p.data),
    date,
    head,
  );
  return (
    <>
      {error ? (
        <ErrorBox message={error.error} retry={error.reload} />
      ) : packets.some((r) => r.loading) ? (
        <Loading />
      ) : lines ? (
        <RelativeChart rows={rows} {...lines} />
      ) : (
        <Note warm>
          {packets.find((p) => p.data?.reason)?.data?.reason ||
            "报价日期、点位或行情版本不齐，无法绘制同一窗口的走势。"}
        </Note>
      )}
      <div className="spread wrap">
        <b>板块指标</b>
        <Seg
          micro
          label="比较方式"
          items={
            [
              ["rows", "按板块排序"],
              ["matrix", "横向对照"],
            ] as const
          }
          value={view}
          onChange={setView}
        />
      </div>
      {view === "rows" ? (
        <DataRows
          key="rows"
          caption="同类指数比较"
          rows={rows}
          rowKey={sectorCode}
          heads={comparison.map((c) => c.label)}
          sortBy={comparison.map((c) => c.read)}
          cells={(r) => [
            <button type="button" className="link ink" onClick={() => pick(r)}>
              {r.name}
              <ArrowUpRight size={14} />
            </button>,
            ...comparisonValues(r),
          ]}
        />
      ) : (
        <DataRows
          key="matrix"
          caption="按指标横向对照"
          classes="table-pinned sector-compare-matrix"
          heads={[
            "指标",
            ...rows.map((r) => (
              <button type="button" className="link" onClick={() => pick(r)}>
                {r.name}
                <ArrowUpRight size={14} />
              </button>
            )),
          ]}
          rows={comparison.slice(1)}
          rowKey={(c) => c.key}
          cells={(c, i) => [
            c.label,
            ...rows.map((r) => comparisonValues(r)[i]),
          ]}
        />
      )}
      <Note>
        同口径来源指数 · {rows[0]?.kind === "concept" ? "概念" : "行业"}
        。成员可以重叠，成交额不相加，不推断资金流向。
      </Note>
    </>
  );
}

export function SectorCache({
  open,
  canOpen,
}: {
  open: () => void;
  canOpen: boolean;
}) {
  const state = useApi<Row>("/data/status?view=workbench");
  const shown = sectorChartsStatusView(state.data?.sector_charts);
  if (state.error)
    return <ErrorBox message={state.error} retry={state.reload} />;
  if (state.loading) return <Loading />;
  return (
    <>
      <section className="card">
        <Head title="本地板块 K 线">
          <span className="tag">{shown.targetDate || "日期待核"}</span>
        </Head>
        <Metrics
          rows={[
            ["目录", integer(shown.catalog)],
            ["已有报价", integer(shown.available)],
            ["覆盖完整", integer(shown.complete)],
            ["部分覆盖", integer(shown.partial)],
            ["失败", integer(shown.failed)],
          ]}
        />
      </section>
      <Note>
        这里读取的是全库最近一次状态。选定板块的价格来源、缓存截至日和缺口可在板块
        K 线中核对。查看页面不会发起下载。
      </Note>
      <div className="wrap">
        <button
          type="button"
          className="btn solid"
          disabled={!canOpen}
          onClick={open}
        >
          查看当前板块 K 线
        </button>
        <a className="btn" href="#data">
          数据中心
        </a>
        <button type="button" className="btn" onClick={state.reload}>
          刷新状态
        </button>
      </div>
    </>
  );
}
