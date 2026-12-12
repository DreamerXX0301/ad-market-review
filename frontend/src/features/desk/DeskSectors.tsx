/** 05-sectors and 22-market-tools. Featured stocks and the full directory
 * share a source identity. A name is never used as a comparison key. */
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChartCandlestick,
  Check,
  CircleHelp,
  ListFilter,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useApi, sectorActivityField, type Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { Modal, ErrorBox, Loading, Warnings } from "../../components/UI";
import {
  sectorExplorerId,
  sectorExplorerGroups,
  sectorExplorerRows,
  sectorExplorerDefaultSort,
  sectorActivityMetricForMode,
  type SectorExplorerGroup,
  type SectorExplorerKind,
  type SectorExplorerMode,
  type SectorActivityMetric,
} from "../market/sectorExplorerPresentation";
import { sectorChartTarget } from "../market/sectorChartPresentation";
import type { MarketSort } from "../market/marketPresentation";
import { SectorActivityCoverage } from "../market/SectorActivity";
import { amountActivityView } from "../market/amountActivityPresentation";
import MarketDataCoverage from "../market/MarketDataCoverage";
import { TopicMembersContent } from "../market/TopicMembersDialog";
import type { Review } from "../market/MainlineReview";
import {
  boundDesk,
  boundReview,
  deskPath,
  closePath,
  finite,
  type Desk,
} from "./deskData";
import { sectorCode, featuredSectors, validSectorCode } from "./sectorData";
import {
  CompareSectors,
  SectorCache,
  SectorPlot,
  activeValue,
  limitValue,
  periodValue,
} from "./DeskSectorChart";
import {
  Change,
  DataRows,
  DialogFoot,
  FindInput,
  Fold,
  Head,
  Metrics,
  Note,
  Seg,
  Title,
} from "./Prototype";
import { nextSort } from "./DeskList";
import { featuredColumns, sectorTableColumns } from "./DeskSectorsData";
import { orderRows } from "./tableOrder";
import type { OpenStock } from "./DeskRanks";
import "./DeskSectors.css";

type Kind = SectorExplorerKind;
type OpenKind = (kind: Kind, group: string, chosen?: string) => void;
type Props = {
  date: string;
  latestDate?: string;
  current: Row | null;
  rows: Row[];
  group?: SectorExplorerGroup;
  groups: SectorExplorerGroup[];
  kind: Kind;
  all: Row[];
  preselect?: string;
  change: OpenKind;
  openChart: (r: Row) => void;
  onStock: OpenStock;
  broken: (r: Row) => ReactNode;
  loading: boolean;
  error: string;
  reload: () => void;
};
const modes: readonly [SectorExplorerMode, string][] = [
  ["all", "全部行情"],
  ["rising", "上涨榜"],
  ["falling", "下跌榜"],
  ["amount", "成交额榜"],
  ["limit", "涨停活跃"],
  ["broken", "炸板分布"],
  ["activity", "持续活跃"],
];
const title = {
  all: "板块行情",
  cache: "缓存与加载",
  help: "板块的 3 个日期",
  compare: "板块对比",
};
type Detail = keyof typeof title;
const code = sectorCode,
  id = sectorExplorerId;
type SectorReading = { row: Row } & (
  | { view: "detail"; group: SectorExplorerGroup }
  | { view: "activity"; metric?: SectorActivityMetric }
  | { view: "touch" }
  | { view: "members" }
);
const readingLabels = {
  detail: "方向详情",
  activity: "双榜记录",
  touch: "触板结果",
  members: "成分股",
};
const activityLabels = { change_pct: "上涨前 10", amount: "成交额前 10" };

function SectorActivity({
  row,
  date,
  metric,
}: {
  row: Row;
  date: string;
  metric?: SectorActivityMetric;
}) {
  return (
    <>
      {(["change_pct", "amount"] as const).map((k) => {
        const entry = row[sectorActivityField]?.[k],
          raw = entry?.window_end === date ? entry : null;
        const label = activityLabels[k];
        const view = amountActivityView(raw, 10, label);
        return (
          <Fold
            key={k}
            title={
              <>
                {label} <span className="tag">{view.label}</span>
              </>
            }
            meta={view.coverage}
            expanded={!metric || metric === k}
          >
            <DataRows
              rows={view.details}
              caption={label + "记录"}
              heads={[
                "上榜日期",
                "名次",
                k === "amount" ? "来源成交额" : "指数涨幅",
              ]}
              sortBy={[(r) => r.date, (r) => r.rank, (r) => r.value]}
              rowKey={(r) => r.date}
              cells={(r) => [
                r.date,
                integer(r.rank),
                k === "amount" ? (
                  compactQuantity(r.value)
                ) : (
                  <Change value={r.value} />
                ),
              ]}
              empty={
                <p className="padx sub">
                  {view.dates.join(" · ") ||
                    (view.complete ? "本期没有上榜。" : view.reason)}
                </p>
              }
            />
            <div className="footnote">
              {raw?.window_start || "起点待核"} 至{" "}
              {raw?.window_end || "终点待核"} · {view.coverage}　{raw?.basis}
            </div>
          </Fold>
        );
      })}
      <Note>
        同源、同类的本地榜单。上涨榜仅取正涨幅，两个榜单分别计数。覆盖不足时上榜次数可能随补档变化。
      </Note>
    </>
  );
}

function SectorReadingSummary({
  row,
  group,
  date,
  open,
}: {
  row: Row;
  group: SectorExplorerGroup;
  date: string;
  open: (reading: SectorReading) => void;
}) {
  const quoted =
    group.verified && row.quote_available === true && row.quote_date === date;
  const archived =
    row.members_available === true && row.membership_snapshot_day === date;
  const collected =
    archived && row.membership_observed_date <= date
      ? row.membership_observed_date
      : null;
  const total =
    archived && Number.isSafeInteger(row.member_count)
      ? (row.members_complete === true ? "" : "已归档 ") +
        integer(row.member_count) +
        " 只"
      : "待核";
  return (
    <>
      <dl className="dl">
        <dt>分类</dt>
        <dd>{group.label}</dd>
        <dt>指数报价日</dt>
        <dd>{quoted ? row.quote_date : "待核"}</dd>
        <dt>收盘点位</dt>
        <dd>{quoted ? num(row.close) : "—"}</dd>
        <dt>当日涨跌</dt>
        <dd>
          <Change value={quoted ? row.change_pct : null} />
        </dd>
        <dt>近 7 日涨幅</dt>
        <dd>{periodValue(row)}</dd>
        <dt>收盘涨停</dt>
        <dd>{limitValue(row)}</dd>
        <dt>指数成交额</dt>
        <dd>{quoted ? compactQuantity(row.amount) : "—"}</dd>
        <dt>指定日成员数</dt>
        <dd>{total}</dd>
        <dt>成员采集日</dt>
        <dd>{collected || "待核"}</dd>
      </dl>
      {!quoted && <Note>当前观察日没有可核验的来源指数报价。</Note>}
      {!archived && (
        <Note>
          {row.membership_unavailable_reason ||
            "未留存可核验的指定日成员档案。"}
        </Note>
      )}
      <div className="wrap">
        <button
          className="btn"
          type="button"
          onClick={() => open({ row, view: "activity" })}
        >
          近 10 日入榜 <ArrowUpRight size={14} />
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => open({ row, view: "touch" })}
        >
          触板结果 <ArrowUpRight size={14} />
        </button>
      </div>
    </>
  );
}
function SourceGroup({
  group,
  groups,
  onChange,
}: {
  group?: SectorExplorerGroup;
  groups: SectorExplorerGroup[];
  onChange: (key: string) => void;
}) {
  return groups.length > 1 ? (
    <select
      aria-label="来源与层级"
      value={group?.key || ""}
      onChange={(e) => onChange(e.target.value)}
    >
      {groups.map((g) => (
        <option value={g.key} key={g.key}>
          {g.label} · {g.count}
        </option>
      ))}
    </select>
  ) : null;
}
function FullDirectory({
  date,
  rows,
  kind: start,
  head,
  group: initial,
  open,
  close,
}: Pick<Props, "date" | "rows" | "kind"> & {
  head: string;
  group: string;
  open: (reading: SectorReading) => void;
  close: () => void;
}) {
  const [kind, changeKind] = useState<Kind>(start);
  const [group, choose] = useState(initial);
  const [query, find] = useState("");
  const [mode, select] = useState<SectorExplorerMode>("all");
  const [metric, by] = useState<SectorActivityMetric>("change_pct");
  const [sort, change] = useState<MarketSort>(sectorExplorerDefaultSort(mode));
  const groups = useMemo(() => sectorExplorerGroups(rows, kind), [rows, kind]);
  const chosen = groups.find((g) => g.key === group) || groups[0];
  const columns = sectorTableColumns(mode === "broken");
  const key =
    sort.key === "_sector_activity_count" ? "activity_" + metric : sort.key;
  const column = columns.findIndex((c) => c.key === key);
  const source = useMemo(
    () =>
      sectorExplorerRows(rows, {
        kind,
        groupKey: chosen?.key || "",
        query,
        matchQuery: makeFuzzyMatcher(query),
        mode,
        activityMetric: metric,
        observationDate: date,
        snapshotId: head,
      }),
    [rows, kind, chosen, query, mode, metric, date, head],
  );
  const list = useMemo(
    () => orderRows(source, columns[column]?.read, sort.order),
    [source, columns, column, sort.order],
  );
  const reset = () => {
    find("");
    select("all");
    by("change_pct");
    change(sectorExplorerDefaultSort("all"));
  };
  const activity = (r: Row, metric: SectorActivityMetric) => (
    <button
      type="button"
      className="link ink"
      aria-label={
        r.name + " · " + activityLabels[metric] + " · " + activeValue(r, metric)
      }
      onClick={() => open({ row: r, view: "activity", metric })}
    >
      {activeValue(r, metric)}
    </button>
  );
  const broken = mode === "broken";
  return (
    <>
      <div className="spread sector-directory-controls">
        <Seg
          label="来源分组"
          items={
            [
              ["concept", "概念题材"],
              ["industry", "行业分类"],
            ] as const
          }
          value={kind}
          onChange={(k) => {
            changeKind(k);
            choose("");
            reset();
          }}
        />
        <SourceGroup groups={groups} group={chosen} onChange={choose} />
        <FindInput
          label="搜索全部来源板块"
          placeholder="名称、代码或首字母"
          value={query}
          change={find}
        />
      </div>
      <div className="tabs" role="group" aria-label="行情榜单">
        {modes.map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={mode === k}
            className={mode === k ? "on" : ""}
            onClick={() => {
              select(k);
              change(sectorExplorerDefaultSort(k));
              by(sectorActivityMetricForMode(k, metric));
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="spread">
        <span className="tag">
          {chosen?.label || "待核验"} · {list.length} 项
        </span>
        <div className="wrap">
          {mode === "activity" && (
            <Seg
              label="活跃口径"
              items={
                [
                  ["change_pct", "上涨前 10"],
                  ["amount", "成交额前 10"],
                ] as const
              }
              value={metric}
              onChange={(metric) => {
                by(metric);
                change(sectorExplorerDefaultSort("activity"));
              }}
            />
          )}
          <button
            type="button"
            className="btn small"
            onClick={() => change(nextSort(sort, sort.key))}
          >
            {sort.order === "asc" ? "升序 ↑" : "降序 ↓"}
          </button>
        </div>
      </div>
      <DataRows
        key={JSON.stringify([kind, query, group, mode, metric])}
        caption={kind === "concept" ? "概念题材" : "行业分类"}
        heads={[...columns.map((c) => c.label), "触板详情"]}
        sortBy={[...columns.map((c) => c.read), null]}
        sortControl={{
          column,
          direction: sort.order,
          onChange: (i, order) => {
            const key = columns[i].key;
            if (mode === "activity" && key.startsWith("activity_"))
              by(key === "activity_amount" ? "amount" : "change_pct");
            change({ key, order });
          },
        }}
        rows={list}
        rowKey={id}
        reset={reset}
        cells={(r) => {
          const b = r._sector_broken;
          const count = (n: unknown, observed: unknown) =>
            finite(n)
              ? integer(n)
              : finite(observed)
                ? "已观察 " + integer(observed)
                : "—";
          return [
            <button
              type="button"
              className="link ink"
              onClick={() => open({ row: r, view: "detail", group: chosen })}
            >
              {r.name}
              <ArrowUpRight size={14} />
            </button>,
            <Change value={r.change_pct} />,
            periodValue(r),
            ...(broken
              ? [
                  count(b?.limit_up_count, b?.observed_limit_up_count),
                  count(b?.broken_count, b?.observed_broken_count),
                  count(b?.touch_count, b?.observed_touch_count),
                  finite(b?.broken_rate_pct)
                    ? num(b.broken_rate_pct, 1) + "%"
                    : "—",
                  b?.membership_date,
                ]
              : [
                  compactQuantity(r.amount),
                  limitValue(r),
                  activity(r, "change_pct"),
                  activity(r, "amount"),
                ]),
            <button
              type="button"
              className="link"
              onClick={() => open({ row: r, view: "touch" })}
            >
              触板结果
            </button>,
          ];
        }}
      />
      <Note>
        编组采用来源代码和观察日。点方向名称查看报价、指定日成员、触板及入榜记录。成员缺档不影响已核验的指数行情。
      </Note>
      <DialogFoot close={close} label="回到精选">
        <button className="btn" onClick={reset} type="button">
          清空筛选
        </button>
      </DialogFoot>
    </>
  );
}

export default function DeskSectors({
  date,
  latestDate,
  current,
  rows,
  kind,
  group,
  groups,
  all,
  preselect,
  openChart,
  change,
  onStock,
  broken,
  loading,
  error,
  reload,
}: Props) {
  const [query, find] = useState("");
  const [sort, order] = useState<MarketSort>({
    key: "change_pct",
    order: "desc",
  });
  const [selection, select] = useState(preselect || "");
  const [tab, setTab] = useState("members");
  const [chosen, setChosen] = useState<string[]>([]);
  const [panel, show] = useState<Detail | null>(null);
  const [readings, setReadings] = useState<SectorReading[]>([]);
  const right = useRef<HTMLElement>(null);
  const head = current?.snapshot_id || "";
  const desk = useApi<Desk>(
    group?.verified && head ? deskPath(date, "000001.SH", "D") : null,
  );
  const frame = boundDesk(desk.data, date, "000001.SH", "D");
  const ref =
    frame && frame.snapshot_id === head ? frame.review_snapshot_id : null;
  const review = useApi<Review>(closePath(date, ref));
  const focus = boundReview(review.data, date, ref)?.focus;
  const base = useMemo(() => featuredSectors(all, focus), [all, focus]);
  const match = makeFuzzyMatcher(query);
  const pinned = selection && all.find((r) => id(r) === selection);
  const candidates = query.trim()
    ? all.filter((r) =>
        match(r.name, code(r), r.search_pinyin, r.search_initials),
      )
    : pinned && !base.includes(pinned)
      ? [pinned, ...base]
      : base;
  const ordered = orderRows(
    candidates,
    featuredColumns.find((c) => c.key === sort.key)?.read,
    sort.order,
  );
  const row = ordered.find((r) => id(r) === selection) || ordered[0];
  const target = row ? sectorChartTarget(row, rows) : null;
  const picked = chosen
    .map((v) => all.find((r) => id(r) === v))
    .filter((r): r is Row => !!r);
  const n = picked.length;
  const active = row && chosen.includes(id(row));
  const valid = (r: Row) =>
    group?.verified &&
    validSectorCode(code(r)) &&
    r.quote_date === date &&
    finite(r.close);
  const first = ordered.filter(valid).slice(0, 3);
  function compare(r: Row) {
    if (!valid(r)) return;
    const key = id(r);
    setChosen((s) =>
      s.includes(key)
        ? s.filter((k) => k !== key)
        : s.length < 3
          ? [...s, key]
          : s,
    );
  }
  function expose() {
    if (window.matchMedia("(max-width: 1160px)").matches)
      requestAnimationFrame(() =>
        right.current?.scrollIntoView({ behavior: "auto", block: "start" }),
      );
  }
  function pick(r: Row) {
    select(id(r));
    setTab("members");
    show(null);
    if (!ordered.includes(r)) find("");
    expose();
  }
  function load(k: Kind, g: string, choice?: string) {
    select(choice || "");
    find("");
    setTab("members");
    show(null);
    change(k, g, choice);
    if (choice) expose();
  }
  function open() {
    if (row) {
      show(null);
      openChart(row);
    }
  }
  function read(reading: SectorReading) {
    setReadings((current) => [...current, reading]);
  }
  function back() {
    setReadings((current) => current.slice(0, -1));
  }
  const label = kind === "industry" ? "行业" : "概念";
  const source = group?.verified
    ? group.source === "fuyao"
      ? "同花顺指数"
      : group.source + " · 来源指数"
    : row?.calculation || "报价口径待核";
  const selectTab = (k: string, name: string) => (
    <button
      type="button"
      className={k === tab ? "on" : ""}
      aria-pressed={tab === k}
      onClick={() => setTab(k)}
    >
      {name}
    </button>
  );
  const help = (
    <>
      <div>
        <h3>指数报价日</h3>
        <p className="sub">
          独立核验当日来源指数点位和成交额。即使当日成员缺档，历史指数也应保留。指数成交额不代表净流入。
        </p>
      </div>
      <div>
        <h3>近 7 日涨幅与收盘涨停</h3>
        <p className="sub">
          与题材库按同一来源代码、观察日和行情版本核对。近 7
          日涨幅对照七个市场交易日前的指数收盘点位。收盘涨停按观察日归档成员统计，“至少”表示只核实了部分样本，不作为完整家数参与排序。
        </p>
      </div>
      <div>
        <h3>成员采集日</h3>
        <p className="sub">
          归档日说明当天留存了哪些资料。名单可能沿用更早的采集日，最新成员和指定日归档分开查看。
        </p>
      </div>
      <div>
        <h3>股票行情日</h3>
        <p className="sub">
          成员股票的收盘价、年内与 30
          日收益均以这个日期为准。板块的入池点位不会成为股票成本。
        </p>
      </div>
      <MarketDataCoverage coverage={current?.data_coverage} loading={loading} />
      <SectorActivityCoverage
        summary={current?.[sectorActivityField]}
        kind={kind}
        level={group?.level || "unknown"}
      />
      <Warnings items={current?.warnings} />
      <button className="btn" type="button" onClick={reload}>
        <RefreshCw size={14} />
        重新读取
      </button>
    </>
  );
  return (
    <>
      <div className="ui-view" data-ui-page="sectors">
        <div className="stack">
          <Title
            title="行业与概念"
            sub={
              "精选展示" +
              (group?.source === "fuyao" ? "同花顺" : "同源") +
              label +
              (kind === "industry" && !group?.level ? "（层级未知）" : "") +
              "涨幅前 8 与同类主线样本。选择 2–3 项可并排比较。"
            }
          >
            <div className="wrap">
              <button
                className="btn"
                onClick={() => show("cache")}
                type="button"
              >
                缓存与加载
              </button>
              <button
                className="btn"
                type="button"
                disabled={!rows.length}
                onClick={() => show("all")}
              >
                <ListFilter size={16} />
                全部 {integer(current?.total ?? rows.length)} 个方向
              </button>
              {n >= 2 ? (
                <button
                  type="button"
                  className="btn gold"
                  onClick={() => show("compare")}
                >
                  <ArrowLeftRight size={16} />
                  对比 {n} 项
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => show("help")}
                >
                  <CircleHelp size={16} />
                  样本口径
                </button>
              )}
            </div>
          </Title>
          {error && <ErrorBox message={error} retry={reload} />}
          {loading && !current ? (
            <Loading />
          ) : (
            <div className="sect-grid">
              <aside className="card rank-list" data-desk-section="板块列表">
                <Head title="板块列表">
                  <span className="tag">已载入 {ordered.length} 个</span>
                </Head>
                <div className="sector-pickbox">
                  <Seg
                    label="分类"
                    items={
                      [
                        ["concept", "概念"],
                        ["industry", "行业"],
                      ] as const
                    }
                    value={kind}
                    onChange={(k) => load(k, "")}
                  />
                  <SourceGroup
                    group={group}
                    groups={groups}
                    onChange={(g) => load(kind, g)}
                  />
                  <FindInput
                    label="筛选已载板块"
                    value={query}
                    change={find}
                    placeholder="筛选板块名称或代码"
                  />
                </div>
                <DataRows
                  key={query}
                  rows={ordered}
                  caption="板块列表"
                  heads={[...featuredColumns.map((c) => c.label), "对比"]}
                  sortBy={[...featuredColumns.map((c) => c.read), null]}
                  sortControl={{
                    column: featuredColumns.findIndex(
                      (c) => c.key === sort.key,
                    ),
                    direction: sort.order,
                    onChange: (i, direction) => {
                      if (row) select(id(row));
                      order({ key: featuredColumns[i].key, order: direction });
                    },
                  }}
                  rowKey={id}
                  size={12}
                  classes="table-pinned sector-featured"
                  reset={query ? () => find("") : undefined}
                  cells={(r, i) => [
                    <button
                      className="pick-sector"
                      type="button"
                      aria-pressed={r === row}
                      onClick={() => pick(r)}
                    >
                      <span className={"row-rank" + (i < 3 ? " top" : "")}>
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      <span className="namecopy">
                        <b>{r.name}</b>
                        <small>{code(r)}</small>
                      </span>
                    </button>,
                    <button
                      type="button"
                      className="link ink"
                      onClick={() => pick(r)}
                    >
                      <Change value={r.change_pct} />
                    </button>,
                    <button
                      type="button"
                      className="link ink"
                      onClick={() => pick(r)}
                    >
                      {periodValue(r)}
                    </button>,
                    <button
                      type="button"
                      className="link ink"
                      onClick={() => pick(r)}
                    >
                      {limitValue(r)}
                    </button>,
                    <button
                      type="button"
                      className="link ink"
                      onClick={() => pick(r)}
                    >
                      {compactQuantity(r.amount)}
                    </button>,
                    <label className="compare-tick">
                      <input
                        type="checkbox"
                        aria-label={r.name + "加入对比"}
                        checked={chosen.includes(id(r))}
                        onChange={() => compare(r)}
                        disabled={
                          !valid(r) || (n >= 3 && !chosen.includes(id(r)))
                        }
                      />
                    </label>,
                  ]}
                />
                <div className="compare-bar">
                  <span className="sub">已选 {n} / 3</span>
                  <div className="pair">
                    {n > 0 && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => setChosen([])}
                      >
                        清空
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small solid"
                      disabled={n === 1 || (!n && first.length < 2)}
                      onClick={() => {
                        if (!n) setChosen(first.map(id));
                        show("compare");
                      }}
                    >
                      {n ? (
                        <>
                          对比已选
                          <ArrowRight size={14} />
                        </>
                      ) : (
                        "对比前 " + (first.length === 2 ? 2 : 3) + " 项"
                      )}
                    </button>
                  </div>
                </div>
              </aside>
              {!row ? (
                <section className="card">
                  <div className="empty">
                    <h3>选择一个方向</h3>
                    <p>
                      {current?.warnings?.[0]?.message ||
                        "当前列表为空，不显示上一次查看的成分股。"}
                    </p>
                    <button
                      className="btn small"
                      onClick={() => {
                        find("");
                        reload();
                      }}
                      type="button"
                    >
                      恢复列表
                    </button>
                  </div>
                </section>
              ) : (
                <section
                  className="card sector-detail"
                  ref={right}
                  aria-label={row.name + "板块详情"}
                  data-desk-section={row.name + " · 板块详情"}
                >
                  <div className="sectors-header">
                    <div>
                      <div className="row">
                        <h2>{row.name}</h2>
                        <span className="mono muted">{code(row)}</span>
                        <span className="tag">{label}</span>
                      </div>
                      <div className="sector-meta mt8">
                        {source}
                        <i className="vsep" />
                        {row.quote_date || date}　{num(row.close)} 点
                      </div>
                    </div>
                    <div className="wrap">
                      <button
                        type="button"
                        className="btn small"
                        disabled={!valid(row) || (!active && n >= 3)}
                        onClick={() => compare(row)}
                      >
                        {active ? <Check size={15} /> : <Plus size={15} />}
                        {active ? "已选对比" : "加入对比"}
                      </button>
                      <button
                        type="button"
                        className="btn small solid"
                        disabled={!target?.topicCode}
                        title={target?.notice || target?.reason}
                        onClick={open}
                      >
                        <ChartCandlestick size={16} />
                        {target?.proxy ? "同名指数 K 线" : "板块 K 线"}
                      </button>
                    </div>
                  </div>
                  <Metrics
                    inset
                    rows={[
                      ["当日涨跌", <Change value={row.change_pct} />],
                      ["近 7 日涨幅", periodValue(row)],
                      [
                        group?.verified ? "指数成交额" : "样本成交额",
                        compactQuantity(row.amount),
                      ],
                      [
                        "上涨 / 有报价",
                        integer(row.up_count) +
                          " / " +
                          integer(row.observed_count),
                      ],
                      ["收盘涨停", limitValue(row)],
                    ]}
                  />
                  <div className="padx meta">
                    成员采集 {row.membership_observed_date || "待核"}
                    　·　指定日归档 {row.membership_snapshot_day || "待核"}
                    　·　股票报价日 {date}
                  </div>
                  <div className="detbar">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => read({ row, view: "touch" })}
                    >
                      触板结果 <ArrowUpRight size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => read({ row, view: "activity" })}
                    >
                      双榜记录 <ArrowUpRight size={13} />
                    </button>
                  </div>
                  <div className="tabs mt8" role="group" aria-label="查看板块">
                    {selectTab("members", "成分股")}
                    {selectTab("chart", "指数走势")}
                    {selectTab("scope", "来源与覆盖")}
                  </div>
                  {tab === "members" ? (
                    <TopicMembersContent
                      key={id(row)}
                      topic={row}
                      date={date}
                      latestDate={latestDate}
                      onStock={onStock}
                      compact
                    />
                  ) : tab === "chart" ? (
                    target?.topicCode ? (
                      <>
                        {target.proxy && <Note warm>{target.notice}</Note>}
                        <SectorPlot
                          key={target.topicCode}
                          id={target.topicCode}
                          name={row.name}
                          date={date}
                          head={head}
                          open={open}
                        />
                      </>
                    ) : (
                      <Note warm>
                        {target?.reason || "没有明确的板块指数代码。"}
                      </Note>
                    )
                  ) : (
                    <div className="stack pad">
                      <dl className="dl">
                        <dt>代码</dt>
                        <dd>{code(row)}</dd>
                        <dt>分类</dt>
                        <dd>{group?.label}</dd>
                        <dt>价格</dt>
                        <dd>
                          {source} · {row.quote_date || "日期待核"}
                        </dd>
                        <dt>成交额</dt>
                        <dd>{compactQuantity(row.amount)} · 不代表净流入</dd>
                        <dt>近 10 日上涨榜</dt>
                        <dd>{activeValue(row, "change_pct")}</dd>
                        <dt>近 10 日成交额榜</dt>
                        <dd>{activeValue(row, "amount")}</dd>
                        <dt>成员范围</dt>
                        <dd>
                          {row.members_available === true
                            ? integer(row.member_count) + " 只"
                            : "待核"}
                        </dd>
                      </dl>
                      <Note>
                        {row.membership_basis ||
                          row.membership_unavailable_reason ||
                          "没有可核验的历史成员档案。"}
                      </Note>
                      {help}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </div>
      {panel && (
        <Modal
          title={title[panel] + " · " + date}
          onClose={() => show(null)}
          wide
          escapeUnderStock
        >
          <div className="modal-body ui-view">
            <div className="stack">
              {panel === "all" ? (
                <FullDirectory
                  date={date}
                  rows={rows}
                  head={head}
                  kind={kind}
                  group={group?.key || ""}
                  open={read}
                  close={() => show(null)}
                />
              ) : panel === "cache" ? (
                <SectorCache canOpen={!!target?.topicCode} open={open} />
              ) : panel === "help" ? (
                help
              ) : (
                <CompareSectors
                  date={date}
                  head={head}
                  rows={picked}
                  pick={pick}
                />
              )}
            </div>
          </div>
        </Modal>
      )}
      {readings.map((reading, index) => {
        const { row: original, view } = reading;
        const subject =
          view === "detail"
            ? {
                ...original,
                _sector_metrics: rows.find((r) => id(r) === id(original))
                  ?._sector_metrics,
              }
            : original;
        const previous = readings[index - 1];
        const returnLabel = previous
          ? "返回" + readingLabels[previous.view]
          : panel === "all"
            ? "返回榜单"
            : "返回";
        const heading =
          view === "detail"
            ? subject.name + " · " + code(subject)
            : readingLabels[view] + " · " + subject.name;
        return (
          <Modal
            key={index}
            title={heading + " · " + date}
            onClose={back}
            wide
            escapeUnderStock
          >
            <div className="modal-body ui-view">
              <div className="stack">
                {view === "detail" ? (
                  <SectorReadingSummary
                    row={subject}
                    group={reading.group}
                    date={date}
                    open={read}
                  />
                ) : view === "activity" ? (
                  <SectorActivity
                    row={subject}
                    date={date}
                    metric={reading.metric}
                  />
                ) : view === "touch" ? (
                  broken(subject)
                ) : (
                  <TopicMembersContent
                    topic={subject}
                    date={date}
                    latestDate={latestDate}
                    onStock={onStock}
                    compact
                  />
                )}
                <DialogFoot close={back} label={returnLabel}>
                  {view === "detail" && (
                    <button
                      type="button"
                      className="btn gold"
                      onClick={() => read({ row: subject, view: "members" })}
                    >
                      查看成分股
                    </button>
                  )}
                  {view === "activity" && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => read({ row: subject, view: "touch" })}
                    >
                      看触板结果
                    </button>
                  )}
                </DialogFoot>
              </div>
            </div>
          </Modal>
        );
      })}
    </>
  );
}
