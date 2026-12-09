import type { Row } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
import { MonitorCloseBoard } from "./MonitorCloseFacts";
import "./MonitorTodayChange.css";

function sampleTime(at: unknown) {
  return typeof at === "number" &&
    Number.isSafeInteger(at) &&
    at > 0 &&
    Number.isFinite(new Date(at).valueOf())
    ? new Date(at).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : null;
}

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
  const time = sampleTime(
    stock ? row.last_observed_at_ms : row.today_observed_at_ms,
  );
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

export function MonitorSignalPrice({
  row,
  historical = false,
}: {
  row: Row;
  historical?: boolean;
}) {
  const status = row.signal_status;
  const priceKnown =
    typeof row.today_price === "number" && Number.isFinite(row.today_price);
  const time = sampleTime(row.today_observed_at_ms);
  const stateLabel =
    status === "quiet"
      ? "观察留档"
      : status === "faded"
        ? "已回落"
        : status === "pending"
          ? historical
            ? "后续待核验"
            : "保持待核验"
          : status === "active"
            ? historical
              ? "原日留档"
              : priceKnown
                ? "当前确认"
                : "当下报价待核验"
            : null;
  const stateTone =
    status === "faded"
      ? "down"
      : status === "pending"
        ? "warn"
        : status === "active" && priceKnown
          ? "up"
          : "info";
  return (
    <div className="monitor-signal-price">
      <span className="monitor-event-price">
        <small>触发报价</small>
        <strong>{num(row.latest_price, 2)}</strong>
        <b className={tone(row.change_pct)}>{percent(row.change_pct)}</b>
      </span>
      <span
        className="monitor-event-price"
        title={row.today_quote_reason || "当日最新留存采样，时刻为接收时间"}
      >
        <small>{row.today_quote_source === "archived_final_sample" ? "15:00 末档采样" : "留存采样"}</small>
        <strong>{num(row.today_price, 2)}</strong>
        <b className={tone(row.today_change_pct)}>
          {percent(row.today_change_pct)}
        </b>
        {time && <small>{time}</small>}
      </span>
      {row.close && (
        <span
          className="monitor-event-price"
          title={`${row.close.date} 正式行情`}
        >
          <small>正式收盘</small>
          <strong>{num(row.close.price, 2)}</strong>
          <b className={tone(row.close.change_pct)}>
            {percent(row.close.change_pct)}
          </b>
          <MonitorCloseBoard close={row.close} />
        </span>
      )}
      {stateLabel && (
        <span
          className={`monitor-type-badge monitor-type-tone-${stateTone}`}
          title={row.signal_status_reason || undefined}
        >
          {stateLabel}
        </span>
      )}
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
