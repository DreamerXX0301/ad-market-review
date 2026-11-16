import type { Row } from "../../lib/api";
import { percent, tone } from "../../lib/format";
import "./MonitorTodayChange.css";

export function MonitorTodayChange({ row }: { row: Row }) {
  const change =
    typeof row.today_change_pct === "number" &&
    Number.isFinite(row.today_change_pct)
      ? row.today_change_pct
      : null;
  const at = row.today_observed_at_ms;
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
        row.today_quote_reason ||
        "本交易日最新保存的盘中采样涨幅，采样时间不等于成交时间"
      }
    >
      <strong className={tone(change)}>{percent(change)}</strong>
      <small>
        {time
          ? `${time} ${change === null ? "采样待核验" : "采样"}`
          : "暂无当日采样"}
      </small>
    </div>
  );
}

export const monitorTodayChangeColumn = {
  key: "today_change_pct",
  title: "今日涨幅",
  sortable: true,
  sortValue: (row: Row) =>
    typeof row.today_change_pct === "number" &&
    Number.isFinite(row.today_change_pct)
      ? row.today_change_pct
      : null,
  render: (_: unknown, row: Row) => <MonitorTodayChange row={row} />,
};
