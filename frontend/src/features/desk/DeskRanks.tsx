/** 03-home. Only the visible ten rows subscribe to their chart windows. */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Boxes,
  ChartCandlestick,
  ChevronRight,
  Newspaper,
} from "lucide-react";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import { marketPageLink } from "../../components/marketViewDate";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { num, compactQuantity, integer } from "../../lib/format";
import { ErrorBox, Loading } from "../../components/UI";
import SectorChartDialog from "../market/SectorChartDialog";
import TopicMembersDialog from "../market/TopicMembersDialog";
import WatchlistButton from "../watchlist/WatchlistButton";
import { sectorChartTarget } from "../market/sectorChartPresentation";
import { finite } from "./deskData";
import { LimitStrip, type Sheet, type RankView } from "./DeskRankSheets";
import { sectorCode, sectorTrend, sectorWindowPath } from "./sectorData";
import { Spark } from "./DeskQuotes";
import { Head, Change, Note, Seg } from "./Prototype";
import { useWatchlistMembership } from "../watchlist/watchlistStore";
import { orderRows, type TableOrder, type Accessor } from "./tableOrder";
import OrderHead from "./OrderHead";
import "./DeskRanks.css";

export type OpenStock = (id: string, navigation?: StockNavigation) => void;
type Props = {
  date: string;
  latestDate?: string;
  overview: Row | null;
  full: Row | null;
  onStock: OpenStock;
  open: (s: Sheet) => void;
  mode: RankView;
  set: (key: RankView) => void;
  unavailable: boolean;
  scope: () => void;
  load: () => void;
  requested: boolean;
  error: string;
  retry: () => void;
};

function MiniTrend({
  row,
  date,
  head,
  report,
}: {
  row: Row;
  date: string;
  head: string;
  report: (key: string, value: number | null) => void;
}) {
  const { data, loading, error } = useApi<Row>(
    sectorWindowPath(sectorCode(row), date, "D", 20),
  );
  const bars = !error && sectorTrend(row, data, date, head);
  const pct =
    bars && bars[0].close > 0
      ? (bars[19].close / bars[0].close - 1) * 100
      : null;
  const key = [head, date, sectorCode(row)].join("|");
  useEffect(() => report(key, pct), [report, key, pct]);
  return bars ? (
    <span title={"近 20 个交易日首末收盘变动 " + num(pct) + "%"}>
      <Spark trend={bars} pct={row.change_pct} />
    </span>
  ) : (
    <span
      className="meta"
      title={
        error ||
        data?.reason ||
        "20 个严格市场交易日的报价未齐，或末日收盘未通过核验。"
      }
    >
      {loading ? "…" : "—"}
    </span>
  );
}
function NumberedName({ rank, name }: { rank: number; name: string }) {
  return (
    <>
      <span className={"row-rank" + (rank <= 3 ? " top" : "")}>
        {String(rank).padStart(2, "0")}
      </span>
      <span className="namelink">{name}</span>
    </>
  );
}
export default function DeskRanks({
  date,
  latestDate,
  overview,
  full,
  onStock,
  open,
  mode,
  set,
  unavailable,
  scope,
  load,
  requested,
  error,
  retry,
}: Props) {
  const active = usePageActive();
  const box = useRef<HTMLDivElement>(null);
  const [enabled, enable] = useState(false);
  const [kind, setKind] = useState<"concept" | "industry">("concept");
  const [selected, choose] = useState<{
    sector: Row;
    date: string;
    members: boolean;
  } | null>(null);
  useEffect(() => {
    if (!active || enabled || !box.current) return;
    if (typeof IntersectionObserver === "undefined") {
      enable(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) enable(true);
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [active, enabled]);
  useEffect(() => {
    if (active && enabled && !requested && overview) load();
  }, [active, enabled, requested, overview, load]);
  const result = useApi<Row>(
    enabled && overview
      ? "/market/desk/sectors?date=" +
          encodeURIComponent(date) +
          "&members=true"
      : null,
  );
  const sectors =
    !result.error &&
    result.data?.version === "market-desk-sectors-v1" &&
    Array.isArray(result.data.items) &&
    result.data.amount_unit === "CNY" &&
    result.data.date === date &&
    result.data?.snapshot_id === overview?.snapshot_id
      ? result.data
      : null;
  const sectorSample: Row[] = (sectors?.items || [])
    .filter(
      (r: Row) =>
        r.kind === kind &&
        r.quote_basis === "provider_index" &&
        r.quote_date === date &&
        finite(r.change_pct),
    )
    .slice(0, 10);

  const source = full || overview;
  const stockSample: Row[] = (
    (mode === "amount" ? source?.top_amount : source?.top_gainers) || []
  )
    .filter(
      (r: Row) =>
        r.date === date && (!full || r.snapshot_id === full.snapshot_id),
    )
    .slice(0, 10);
  const watch = useWatchlistMembership(!!stockSample.length);
  const [trend, setTrend] = useState<Record<string, number | null>>({});
  const report = useCallback(
    (key: string, value: number | null) =>
      setTrend((prev) =>
        prev[key] === value ? prev : { ...prev, [key]: value },
      ),
    [],
  );
  const [order, setOrder] = useState<Record<string, TableOrder>>({});
  const sectorOrder = order[kind] ?? { column: 2, direction: "desc" };
  const stockOrder = order[mode] ?? {
    column: mode === "amount" ? 3 : 2,
    direction: "desc",
  };
  const members = (r: Row) =>
    r.members_available === true &&
    r.membership_snapshot_day === date &&
    r.membership_observed_date <= date &&
    r.membership_topic_id === r.topic_id &&
    r.membership_match_type === "source_topic_id";
  const sectorBy: Accessor<Row>[] = [
    (r) => r.name,
    (r) => trend[[sectors?.snapshot_id, date, sectorCode(r)].join("|")],
    (r) => r.change_pct,
    (r) => r.amount,
    (r) =>
      members(r) && finite(r.up_count) && r.observed_count > 0
        ? r.up_count / r.observed_count
        : null,
    (r) => (members(r) ? r.limit_up_count : null),
  ];
  const stockBy: Accessor<Row>[] = [
    (r) => r.name,
    (r) => r.close,
    (r) => r.change_pct,
    (r) => r.amount,
    (r) => (full ? r.change_30d_pct : null),
    (r) =>
      watch.loaded && !watch.error
        ? Number(watch.ids.has(r.instrument_id))
        : null,
  ];
  const group = orderRows(
    sectorSample,
    sectorBy[sectorOrder.column],
    sectorOrder.direction,
  );
  const stocks = orderRows(
    stockSample,
    stockBy[stockOrder.column],
    stockOrder.direction,
  );
  const max = Math.max(1, ...group.map((r) => Math.abs(r.change_pct)));
  const header = (
    key: string,
    selected: TableOrder,
    labels: string[],
    classes: Record<number, string>,
    help: Record<number, string> = {},
  ) =>
    labels.map((label, column) => (
      <OrderHead
        key={column}
        label={label}
        className={classes[column]}
        column={column}
        order={selected}
        sort={(next) => setOrder((prev) => ({ ...prev, [key]: next }))}
      >
        {help[column] ? <span title={help[column]}>{label}</span> : label}
      </OrderHead>
    ));
  const chart = selected ? sectorChartTarget(selected.sector) : null;
  const b = overview?.breadth;
  const known =
    b && [b.up, b.flat, b.down].every(finite) ? b.up + b.flat + b.down : null;
  return (
    <div className="ui-view ui-ranks" ref={box}>
      <div className="stack">
        <div className="home-below">
          <section className="card" data-desk-section="板块表现">
            <Head title="板块表现">
              <div className="row">
                <Seg
                  micro
                  label="板块类型"
                  items={[
                    ["concept", "概念"],
                    ["industry", "行业"],
                  ]}
                  value={kind}
                  onChange={setKind}
                />
                <a
                  className="icon small"
                  href={marketPageLink("sectors", date)}
                  aria-label="浏览行业与概念"
                >
                  <ArrowUpRight size={17} />
                </a>
              </div>
            </Head>
            {result.error ? (
              <ErrorBox message={result.error} retry={result.reload} />
            ) : group.length ? (
              <div
                className="tablebox"
                role="region"
                tabIndex={0}
                aria-label="板块表现明细"
              >
                <table aria-label="板块表现">
                  <thead>
                    <tr>
                      {header(
                        kind,
                        sectorOrder,
                        [
                          kind === "concept" ? "概念名称" : "行业名称",
                          "近 20 日",
                          "涨跌幅",
                          "成交额",
                          "上涨 / 报价",
                          "涨停",
                        ],
                        { 1: "secwave", 4: "hide-mid", 5: "hide-small" },
                        {
                          1: "按这 20 个交易日首末收盘变动排序",
                          4: "按上涨家数占有效报价家数的比例排序",
                        },
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {group.map((r) => {
                      const i = sectorSample.indexOf(r);
                      const hasMembers = members(r);
                      const openMembers = () =>
                        choose({ sector: r, date, members: true });
                      return (
                        <tr key={sectorCode(r)}>
                          <td>
                            <button
                              type="button"
                              className="sectorlink"
                              title={"查看" + r.name + "指数 K 线"}
                              onClick={() =>
                                choose({ sector: r, date, members: false })
                              }
                              disabled={!sectorChartTarget(r).topicCode}
                            >
                              <NumberedName name={r.name} rank={i + 1} />
                            </button>
                          </td>
                          <td className="secwave">
                            <MiniTrend
                              report={report}
                              row={r}
                              date={date}
                              head={sectors!.snapshot_id}
                            />
                          </td>
                          <td>
                            <span className="mini-move">
                              <i
                                style={{
                                  width:
                                    (Math.abs(r.change_pct) / max) * 100 + "%",
                                  background:
                                    r.change_pct >= 0
                                      ? "var(--upBg)"
                                      : "var(--dnBg)",
                                }}
                              />
                              <Change value={r.change_pct} />
                            </span>
                          </td>
                          <td
                            title={
                              r.amount_reason || "指数成交额，不代表净流入"
                            }
                          >
                            {compactQuantity(r.amount)}
                          </td>
                          <td className="hide-mid">
                            <button
                              type="button"
                              className="link"
                              title={
                                "查看" +
                                r.name +
                                "成分股 · " +
                                (hasMembers
                                  ? "采集日 " + r.membership_observed_date
                                  : "历史成员待核")
                              }
                              onClick={openMembers}
                            >
                              {hasMembers
                                ? integer(r.up_count) +
                                  " / " +
                                  integer(r.observed_count)
                                : "—"}
                            </button>
                          </td>
                          <td className="hide-small">
                            {hasMembers ? integer(r.limit_up_count) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="pad">
                {sectors || unavailable ? (
                  <Note warm>
                    {sectors?.reason || "该日没有可核验的来源指数。"}
                  </Note>
                ) : (
                  <Loading />
                )}
              </div>
            )}
            <div className="table-more">
              <span>
                同花顺{kind === "concept" ? "概念" : "行业"}指数 ·{" "}
                {kind === "industry" ? "层级未核 · " : ""}涨幅前 10 ·
                序号为原榜名次
              </span>
              <a className="link" href={marketPageLink("sectors", date)}>
                对比板块 <ChevronRight size={14} />
              </a>
            </div>
          </section>
          <section className="card" data-desk-section="个股榜单">
            <Head title="个股榜单">
              <div className="row">
                <Seg
                  label="个股榜单"
                  micro
                  items={[
                    ["amount", "成交额"],
                    ["gainers", "涨幅"],
                  ]}
                  value={mode}
                  onChange={set}
                />
                <button
                  type="button"
                  className="icon small"
                  aria-label="查看前 10 名"
                  onClick={() => open("ranking")}
                >
                  <ArrowUpRight size={18} />
                </button>
              </div>
            </Head>
            {stocks.length ? (
              <div
                className="tablebox"
                role="region"
                aria-label="个股榜单明细"
                tabIndex={0}
              >
                <table aria-label="个股榜单">
                  <thead>
                    <tr>
                      {header(
                        mode,
                        stockOrder,
                        [
                          "股票",
                          "收盘价",
                          "涨跌幅",
                          "成交额",
                          "近 30 日",
                          "自选",
                        ],
                        { 1: "hide-small", 4: "hide-mid" },
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {stocks.map((r) => (
                      <tr key={r.instrument_id}>
                        <td>
                          <button
                            type="button"
                            className="stockbtn"
                            title={"查看" + r.name + "的详情"}
                            onClick={() =>
                              onStock(
                                r.instrument_id,
                                createStockNavigation(stocks, {
                                  source: "market",
                                  entry: "profile",
                                  label:
                                    mode === "amount" ? "成交额榜" : "涨幅榜",
                                  scopeKey: "desk:" + date + ":" + mode,
                                  asOf: date,
                                }),
                              )
                            }
                          >
                            <span
                              className={
                                "row-rank" +
                                (stockSample.indexOf(r) < 3 ? " top" : "")
                              }
                            >
                              {String(stockSample.indexOf(r) + 1).padStart(
                                2,
                                "0",
                              )}
                            </span>
                            <span className="s-name">
                              <span className="namelink">{r.name}</span>
                              <span className="code">{r.code}</span>
                            </span>
                          </button>
                        </td>
                        <td className="hide-small">{num(r.close)}</td>
                        <td>
                          <Change value={r.change_pct} />
                        </td>
                        <td>{compactQuantity(r.amount)}</td>
                        <td className="hide-mid">
                          {!full && !error ? (
                            "…"
                          ) : (
                            <Change value={r.change_30d_pct} />
                          )}
                        </td>
                        <td>
                          <WatchlistButton
                            compact
                            instrumentId={r.instrument_id}
                            observedDate={date}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="pad">
                {source || unavailable ? (
                  <Note warm>该日没有可核验的股票排名。</Note>
                ) : (
                  <Loading />
                )}
              </div>
            )}
            <div className="table-more">
              <span>
                {date} · {mode === "amount" ? "成交额" : "涨幅"}前 10 ·
                序号为原榜名次
              </span>
              <a href={marketPageLink("gainers", date)} className="link">
                30 日涨幅榜 <ChevronRight size={14} />
              </a>
            </div>
          </section>
        </div>
        {error ? (
          <ErrorBox message={error} retry={retry} />
        ) : (
          <LimitStrip data={full} date={date} open={open} />
        )}
        <div className="home-last">
          <button type="button" className="snap-sources" onClick={scope}>
            <i className="dot" />
            沪深京可比 {integer(known)} 只 · {integer(b?.unknown)} 只涨跌未知 ·
            查看口径 <ChevronRight size={14} />
          </button>
          <div className="wrap">
            <a className="btn" href={marketPageLink("ladder", date)}>
              <Boxes size={16} />
              涨停梯队
            </a>
            <a className="btn" href={marketPageLink("news-events", date)}>
              <Newspaper size={16} />
              消息与事件
            </a>
            <a className="btn" href={marketPageLink("indices", date)}>
              <ChartCandlestick size={16} />
              指数详情
            </a>
          </div>
        </div>
      </div>
      {active && selected?.members ? (
        <TopicMembersDialog
          topic={selected.sector}
          date={selected.date}
          latestDate={latestDate}
          onStock={onStock}
          onClose={() => choose(null)}
          onChart={
            chart?.topicCode
              ? () => choose({ ...selected, members: false })
              : undefined
          }
        />
      ) : (
        active &&
        selected &&
        chart?.topicCode && (
          <SectorChartDialog
            topic={{ ...chart, topicCode: chart.topicCode }}
            date={selected.date}
            onClose={() => choose(null)}
            onMembers={(day) =>
              choose({ ...selected, date: day, members: true })
            }
          />
        )
      )}
    </div>
  );
}
