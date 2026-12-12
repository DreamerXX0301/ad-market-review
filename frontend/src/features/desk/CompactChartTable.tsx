import { useState } from "react";
import { num, tone, percent } from "../../lib/format";
import { type Quote, finite } from "./deskData";
import { compactIndicator } from "./CompactMacd";
import OrderHead from "./OrderHead";
import { orderRows, type TableOrder } from "./tableOrder";

export default function CompactChartTable({
  bars,
  buttons,
  macd,
}: {
  bars: Quote[];
  buttons: readonly number[];
  macd: boolean;
}) {
  const [order, sort] = useState<TableOrder>({ column: 0, direction: "desc" });
  const fields = [
    ["日期", "date"],
    ["开", "open"],
    ["高", "high"],
    ["低", "low"],
    ["收", "close"],
    ["涨跌幅", "change_pct"],
    ["成交额", "amount"],
    ...buttons.map((m) => ["MA" + m, "ma" + m]),
    ...(macd
      ? [
          ["DIF", "macd_dif"],
          ["DEA", "macd_dea"],
          ["MACD 柱", "macd_hist"],
        ]
      : []),
  ];
  const field = fields[order.column][1];
  const rows = orderRows(
    bars,
    (b) => (field.startsWith("ma") ? compactIndicator(b, field) : b[field]),
    order.direction,
  );
  return (
    <div className="desk-scroll" tabIndex={0}>
      <table aria-label="历史行情表">
        <thead>
          <tr>
            {fields.map(([h, k], i) => (
              <OrderHead
                key={k}
                label={h}
                order={order}
                sort={sort}
                column={i}
                maWindow={
                  k.startsWith("ma") && !k.startsWith("macd")
                    ? k.slice(2)
                    : undefined
                }
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.date}>
              <td>
                {b.date}
                {b.provisional ? " 试算" : b.complete === false ? " 未完" : ""}
              </td>
              <td>{num(b.open)}</td>
              <td>{num(b.high)}</td>
              <td>{num(b.low)}</td>
              <td>{num(b.close)}</td>
              <td className={tone(b.change_pct)}>{percent(b.change_pct)}</td>
              <td>{finite(b.amount) ? num(b.amount / 1e8) : "—"}</td>
              {buttons.map((m) => (
                <td key={m} data-ma-window={m}>
                  {num(compactIndicator(b, "ma" + m))}
                </td>
              ))}
              {macd &&
                ["macd_dif", "macd_dea", "macd_hist"].map((k) => (
                  <td key={k}>{num(compactIndicator(b, k))}</td>
                ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
