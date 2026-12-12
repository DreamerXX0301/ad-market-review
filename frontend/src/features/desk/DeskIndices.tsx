/** 08-markets · the four-index page has no aggregate turnover tile. */
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Database,
} from "lucide-react";
import { CandleChart } from "../../components/DeferredCharts";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import MarketDatePicker from "../../components/MarketDatePicker";
import { marketPageLink } from "../../components/marketViewDate";
import { compactQuantity, num, tone } from "../../lib/format";
import { useApi, usePageActive, type Row } from "../../lib/api";
import MarketDataCoverage from "../market/MarketDataCoverage";
import {
  boundDesk,
  deskPath,
  indexNames,
  indexDelta,
  signedAmount,
  type Desk,
  type Period,
} from "./deskData";
import { Change, DataRows, DialogFoot, Head, Title } from "./Prototype";
import DeskQuotes, { signedPoints } from "./DeskQuotes";
import IndexChart from "./IndexChart";
import "./DeskOverview.css";

type IndexProps = { selected: string; date: string; dates: string[] };
export function FullIndexChart({
  selected,
  date,
  dates,
  period,
  change,
  close,
}: IndexProps & {
  period: Period;
  change: (v: Period) => void;
  close: () => void;
}) {
  const [chartDate, set] = useState(date);
  const [instrument, select] = useState(selected);
  const items = Object.entries(indexNames).map(([id, name]) => ({ id, name }));
  const position = items.findIndex((item) => item.id === instrument);
  const actions = (
    <>
      <div className="studio-index-switch">
        <button
          type="button"
          className="icon-btn"
          aria-label="上一个指数"
          disabled={position <= 0}
          onClick={() => select(items[position - 1].id)}
        >
          <ChevronLeft size={16} />
        </button>
        <span>
          {position + 1} / {items.length}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="下一个指数"
          disabled={position < 0 || position >= items.length - 1}
          onClick={() => select(items[position + 1].id)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <MarketDatePicker
        value={chartDate}
        dates={dates}
        onChange={set}
        scope="chart"
      />
    </>
  );
  return (
    <Modal
      title={indexNames[instrument] + " · " + instrument}
      actions={actions}
      onClose={close}
      wide
      escapeUnderStock
    >
      <div className="modal-body desk-expanded-chart desk-chart-full">
        <CandleChart
          key={instrument}
          instrumentId={instrument}
          instrumentKind="index"
          asOf={chartDate}
          height={650}
          controlledPeriod={period}
          onPeriodChange={change}
          entryFocus
          deskTools
          deskGroup={{ title: "市场指数", items, select }}
        />
      </div>
    </Modal>
  );
}

export default function DeskIndices({
  date,
  dates,
  selected,
  onSelect,
  result,
}: IndexProps & {
  onSelect: (id: string) => void;
  result: {
    data: Row | null;
    error: string;
    loading: boolean;
    reload: () => void;
  };
}) {
  const active = usePageActive();
  const [period, change] = useState<Period>("D"),
    [panel, open] = useState<"chart" | "source" | null>(null);
  const read = useApi<Desk>(deskPath(date, selected, period));
  const plot = read.error ? null : boundDesk(read.data, date, selected, period);
  const [prior, remember] = useState<Desk | null>(null);
  useEffect(() => {
    if (plot) remember(plot);
  }, [plot]);
  const cards =
    plot ||
    (!read.error && read.loading && prior?.date === date ? prior : null);
  const summary =
    result.data?.date === date && !result.error ? result.data : null;
  const mismatch = !!(
    summary &&
    cards &&
    summary.snapshot_id !== cards.snapshot_id
  );
  const error =
    read.error ||
    (mismatch
      ? "指数简表和逐日行情的版本不一致，请重新读取。"
      : !plot && !read.loading && active
        ? "未找到身份和日期一致的指数行情。"
        : "");
  const daily: Row[] = Object.entries(indexNames).map(([id, name]) => {
    const current = summary?.indices?.find(
      (r: Row) => r.instrument_id === id && r.date === date,
    );
    const card = cards?.indices.find((q) => q.instrument_id === id);
    return current && current.price_basis === "none"
      ? {
          ...current,
          points:
            card?.close === current.close ? indexDelta(card).points : null,
        }
      : { instrument_id: id, name, reason: "所选日无可核验的指数报价" };
  });
  const reload = () => {
    read.reload();
    result.reload();
  };
  const close = () => open(null);
  return (
    <div className="desk-indices" data-ui-page="indices">
      <div className="ui-view">
        <Title
          title="指数行情"
          sub="四个指数分别观察，切换周期不会影响策略取数。"
        >
          <a className="btn" href={marketPageLink("market", date)}>
            <ArrowLeft size={15} />
            回到复盘台
          </a>
        </Title>
      </div>
      <div className="desk-home">
        <DeskQuotes
          quotes={mismatch ? undefined : cards?.indices}
          selected={selected}
          onSelect={onSelect}
        />
        <IndexChart
          full
          data={mismatch ? null : plot}
          id={selected}
          date={date}
          period={period}
          change={change}
          error={error}
          retry={reload}
          open={() => open("chart")}
        />
      </div>
      <div className="ui-view">
        <section className="card" data-desk-section="当日对照">
          <Head
            title="当日对照"
            side={<span className="tag">单位 · 点 / 元</span>}
          >
            <button
              type="button"
              className="link"
              onClick={() => open("source")}
            >
              <Database size={15} />
              数据与来源
            </button>
          </Head>
          {mismatch || result.error ? (
            <ErrorBox message={result.error || error} retry={reload} />
          ) : !summary ? (
            result.loading ? (
              <Loading />
            ) : (
              <ErrorBox
                message="没有与所选日期一致的当日对照。"
                retry={reload}
              />
            )
          ) : (
            <DataRows
              sortBy={[
                (r) => r.name,
                (r) => r.close,
                (r) => r.change_pct,
                (r) => r.points,
                (r) => r.amount,
                (r) => r.amount_change,
                (r) => r.high,
                (r) => r.low,
              ]}
              caption="指数行情"
              heads={[
                "指数",
                "收盘点位",
                "涨跌幅",
                "涨跌点数",
                "成交额",
                "较前日增减",
                "日内最高",
                "日内最低",
              ]}
              rows={daily}
              rowKey={(r) => r.instrument_id}
              cells={(r) => [
                <button
                  type="button"
                  className="link ink"
                  aria-pressed={r.instrument_id === selected}
                  onClick={() => {
                    onSelect(r.instrument_id);
                    document
                      .querySelector(".desk-indices .desk-chart")
                      ?.scrollIntoView({ block: "nearest" });
                  }}
                >
                  {r.name}
                  <ArrowUpRight size={14} />
                </button>,
                <span title={r.reason}>{num(r.close)}</span>,
                <Change value={r.change_pct} />,
                <span className={tone(r.points)}>
                  {signedPoints(r.points)}
                </span>,
                compactQuantity(r.amount),
                <span
                  className={tone(r.amount_change)}
                  title={r.amount_change_reason || r.amount_previous_date}
                >
                  {signedAmount(r.amount_change)}
                </span>,
                num(r.high),
                num(r.low),
              ]}
            />
          )}
          <div className="footnote">
            不同指数的覆盖范围可能重叠，金额不能相加。周线、月线的进行中周期带有单独标签。
          </div>
        </section>
      </div>
      {active && panel === "chart" && (
        <FullIndexChart
          key={date}
          date={date}
          selected={selected}
          dates={dates}
          period={period}
          change={change}
          close={close}
        />
      )}
      {active && panel === "source" && (
        <Modal title={"数据与来源 · " + date} onClose={close}>
          <div className="modal-body ui-view">
            <MarketDataCoverage
              coverage={summary?.data_coverage}
              loading={result.loading}
            />
            <div className="stack">
              {daily.map((r) => (
                <p key={r.instrument_id}>
                  <b>{r.name}</b>　{r.source || "来源待核"} · {r.date || date}　
                  {r.reason ||
                    r.amount_change_reason ||
                    "较 " +
                      (r.amount_previous_date || "上一交易日") +
                      " " +
                      signedAmount(r.amount_change)}
                </p>
              ))}
            </div>
            <DialogFoot close={close} />
          </div>
        </Modal>
      )}
    </div>
  );
}
