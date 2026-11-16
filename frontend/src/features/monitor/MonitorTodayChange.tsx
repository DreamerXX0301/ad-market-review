import type { Row } from "../../lib/api";
import { percent, tone } from "../../lib/format";
import { MonitorCloseBoard } from "./MonitorCloseFacts";
import "./MonitorTodayChange.css";

export function monitorChangeValue(row: Row, field = "today_change_pct") {
  const value = row.close ? row.close.change_pct : row[field];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function MonitorTodayChange({
  row,
  stock = false,
}: {
  row: Row;
  stock?: boolean;
}) {
  const sampledChange = stock ? row.change_pct : row.today_change_pct;
  const change = monitorChangeValue(
    row,
    stock ? "change_pct" : "today_change_pct",
  );
  const at = stock ? row.last_observed_at_ms : row.today_observed_at_ms;
  const time =
    typeof at === "number" &&
    Number.isSafeInteger(at) &&
    at > 0 &&
    Number.isFinite(new Date(at).valueOf())
      ? new Date(at).toLocaleTimeString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
        })
      : null;
  return (
    <div
      className="monitor-today-change"
      title={
        row.close
          ? `${row.close.date} 正式收盘`
          : row.today_quote_reason ||
            "本交易日最新保存的盘中采样涨幅，采样时间不等于成交时间"
      }
    >
      <strong className={tone(change)}>{percent(change)}</strong>
      {row.close && (
        <div className="monitor-close-label">
          <small>正式收盘</small>
          <MonitorCloseBoard close={row.close} />
        </div>
      )}
      <small>
        {time
          ? row.close
            ? `${time} 盘中 ${percent(sampledChange)}`
            : `${time} ${change === null ? "采样待核验" : "采样"}`
          : "暂无当日采样"}
      </small>
    </div>
  );
}

export const monitorTodayChangeColumn = {
  key: "today_change_pct",
  title: "今日涨幅",
  sortable: true,
  sortValue: (row: Row) => monitorChangeValue(row),
  render: (_: unknown, row: Row) => <MonitorTodayChange row={row} />,
};
