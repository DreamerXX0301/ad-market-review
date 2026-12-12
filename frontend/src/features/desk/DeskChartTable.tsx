import { useMemo, useRef, useState } from "react";
import { Modal } from "../../components/UI";
import { candleChange, type ChartPeriod } from "../../components/candleChange";
import { chartBoll, type BollPoint } from "../../components/chartBoll";
import { MA_WINDOWS } from "../../components/chartPreferences";
import { rangeEndpoint } from "../../components/chartRangeStats";
import type { Row } from "../../lib/api";
import { integer, num, percent, tone } from "../../lib/format";
import OrderHead from "./OrderHead";
import { orderRows, type TableOrder } from "./tableOrder";
import { isBreadthIce } from "./studioBreadth";

const priceColumns = [
  ["open", "开"],
  ["high", "高"],
  ["low", "低"],
  ["close", "收"],
];
const bollColumns = [
  ["upper", "BOLL 上轨"],
  ["middle", "BOLL 中轨"],
  ["lower", "BOLL 下轨"],
] as const;
const maColumns = MA_WINDOWS.map((window) => ["ma" + window, "MA" + window]);
const oscillatorColumns = [
  ["kdj_k", "K"],
  ["kdj_d", "D"],
  ["macd_dif", "DIF"],
  ["macd_dea", "DEA"],
  ["macd_hist", "MACD"],
];
const pageSize = 40;

function barStatus(bar: Row, period: ChartPeriod) {
  if (bar.intraday_provisional) return "盘中快照";
  if (bar.noon_provisional) return "午间快照";
  if (
    (period === "W" && bar.week_closed === false) ||
    (period === "M" && bar.month_closed === false)
  )
    return "形成中";
  return rangeEndpoint(bar, period) ? "完整" : "报价未完整";
}

export default function DeskChartTable({
  bars,
  data,
  period,
  window,
  boll,
  showForming,
  label,
  basis,
  onClose,
  locate,
}: {
  bars: Row[];
  data: Row | null;
  period: ChartPeriod;
  window: { start: number; end: number };
  boll?: BollPoint[];
  showForming: boolean;
  label: string;
  basis: string;
  onClose: () => void;
  locate: (index: number) => void;
}) {
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState<TableOrder>({
    column: 0,
    direction: "desc",
  });
  const scroll = useRef<HTMLDivElement>(null);
  function change(page: number) {
    setPage(page);
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  function sort(next: TableOrder) {
    setOrder(next);
    change(0);
  }
  const bollByDate = useMemo(
    () =>
      new Map(
        (boll ?? chartBoll(data, showForming)).map((point) => [
          point.date,
          point,
        ]),
      ),
    [boll, data, showForming],
  );
  // ECharts rounds percentage ends to the nearest category on the candle axis.
  const lastIndex = bars.length - 1;
  const first = Math.round((window.start / 100) * lastIndex);
  const end = Math.round((window.end / 100) * lastIndex) + 1;
  const count = end - first;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const currentPage = Math.min(pages - 1, page);
  const showBreadth =
    data?.instrument?.instrument_id === "000001.SH" &&
    bars.some((bar) => Object.hasOwn(bar, "advancers"));
  const fields = [
    ["date", "日期"],
    ["status", "状态"],
    ...priceColumns,
    ["change", "涨跌幅"],
    ...(showBreadth
      ? [["advancers", period === "D" ? "沪深上涨家数" : "末日沪深上涨家数"]]
      : []),
    ["volume", "成交量（" + (data?.volume_unit || "来源单位待核验") + "）"],
    ["amount", "成交额（元）"],
    ...maColumns,
    ...bollColumns,
    ...oscillatorColumns,
  ] as const;
  // Save position before ordering. A sorted or paged row no longer maps to
  // the original quote by subtracting its visible index from the window end.
  const visible = useMemo(
    () =>
      bars
        .slice(first, end)
        .map((bar, index) => {
          const provisional = bar.noon_provisional || bar.intraday_provisional;
          const move = provisional
            ? { value: bar.change_pct, reason: "临时行情快照" }
            : candleChange(bar, period);
          const point = bollByDate.get(bar.date);
          const read = (field: string) => {
            switch (field) {
              case "status":
                return barStatus(bar, period);
              case "change":
                return move.value;
              case "lower":
              case "middle":
              case "upper":
                return point?.[field];
              default:
                return bar[field] ?? bar.indicators?.[field];
            }
          };
          return { bar, index: first + index, read, move, point };
        })
        .reverse(),
    [bars, first, end, period, bollByDate],
  );
  const orderKey = fields[order.column]?.[0] ?? "date";
  const sorted = orderRows(
    visible,
    (item) => item.read(orderKey),
    order.direction,
  );
  const rows = sorted.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const original = orderKey === "date" && order.direction === "desc";

  return (
    <Modal title={label + " · 行情表"} onClose={onClose} wide>
      <div className="modal-body desk-data-table">
        <p>
          {basis} · 图表可见区间 {bars[first]?.date} 至 {bars[end - 1]?.date} ·{" "}
          {count} 根。点日期定位到图表。
        </p>
        <div className="desk-scroll" tabIndex={0} ref={scroll}>
          <table aria-label={label + " · 行情表"}>
            <thead>
              <tr>
                {fields.map(([field, title], column) => (
                  <OrderHead
                    key={field}
                    label={title}
                    column={column}
                    order={order}
                    sort={sort}
                    maWindow={
                      /^ma[0-9]+$/.test(field) ? field.slice(2) : undefined
                    }
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ bar, index, move, point, read }) => (
                <tr key={bar.date}>
                  <td>
                    <button
                      className="link"
                      type="button"
                      onClick={() => locate(index)}
                    >
                      {bar.date}
                    </button>
                  </td>
                  <td>{read("status")}</td>
                  {priceColumns.map(([field]) => (
                    <td key={field}>{num(read(field))}</td>
                  ))}
                  <td className={tone(move.value)} title={move.reason}>
                    {percent(move.value)}
                  </td>
                  {showBreadth && (
                    <td title={bar.breadth_reason || undefined}>
                      {isBreadthIce(bar) && (
                        <span className="studio-ice-chip">冰点</span>
                      )}
                      {integer(bar.advancers)}
                    </td>
                  )}
                  <td>{num(bar.volume)}</td>
                  <td>{num(bar.amount)}</td>
                  {maColumns.map(([field]) => (
                    <td key={field} data-ma-window={field.slice(2)}>
                      {num(read(field))}
                    </td>
                  ))}
                  {bollColumns.map(([field]) => (
                    <td key={field} title={point?.reason || undefined}>
                      {num(read(field))}
                    </td>
                  ))}
                  {oscillatorColumns.map(([field]) => (
                    <td key={field}>{num(read(field))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-footer">
        <button
          className="btn"
          type="button"
          disabled={!currentPage}
          onClick={() => change(currentPage - 1)}
        >
          {original ? "较新" : "上一页"}
        </button>
        <span>
          {currentPage + 1} / {pages}
        </span>
        <button
          className="btn"
          type="button"
          disabled={currentPage + 1 >= pages}
          onClick={() => change(currentPage + 1)}
        >
          {original ? "更早" : "下一页"}
        </button>
        <button className="btn primary" type="button" onClick={onClose}>
          返回看图
        </button>
      </div>
    </Modal>
  );
}
