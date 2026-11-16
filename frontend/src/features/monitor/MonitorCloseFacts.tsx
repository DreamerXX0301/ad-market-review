import type { Row } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
import { MonitorTypeBadge } from "./MonitorTypeControls";

export function MonitorCloseBoard({ close }: { close: Row }) {
  if (close.board_type === "none") return null;
  const label =
    close.board_type === "sealed" && Number.isSafeInteger(close.board_count)
      ? close.board_count === 1
        ? "首板"
        : close.board_count > 1
          ? `${close.board_count}连板`
          : undefined
      : undefined;
  return (
    <MonitorTypeBadge domain="board" value={close.board_type} label={label} />
  );
}

export function MonitorCloseFacts({ close }: { close?: Row | null }) {
  if (!close) return <span className="muted">—</span>;
  return (
    <div
      className="monitor-today-change"
      title={`正式行情 ${close.date} · 收盘价 ${num(close.price, 2)} 元`}
    >
      <strong className={tone(close.change_pct)}>
        {percent(close.change_pct)}
      </strong>
      <div>
        <MonitorCloseBoard close={close} />
      </div>
    </div>
  );
}

export const monitorCloseColumn = {
  key: "close",
  title: "正式收盘",
  sortValue: (row: Row) => row.close?.change_pct ?? null,
  render: (_: unknown, row: Row) => <MonitorCloseFacts close={row.close} />,
};
