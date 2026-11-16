import { useMemo, useState } from "react";
import type { ComponentProps } from "react";
import { Badge, Table } from "../../components/UI";
import type { Row } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
import { MonitorTypeBadge } from "./MonitorTypeControls";
import { groupMonitorEvents } from "./monitorEventGrouping";
import { monitorTodayChangeColumn } from "./MonitorTodayChange";
import "./MonitorEventGroups.css";

type Props = Pick<
  ComponentProps<typeof Table>,
  | "emptyTitle"
  | "emptyDescription"
  | "emptyAction"
  | "onStockNavigate"
  | "rowJump"
> & {
  rows: Row[];
  metadataColumns: ComponentProps<typeof Table>["columns"];
  busy: boolean;
  onEvidence: (event: Row) => void;
  onMarkRead: (events: Row[]) => void;
};
const when = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";

export default function MonitorEventGroups({
  rows,
  metadataColumns,
  busy,
  onEvidence,
  onMarkRead,
  ...tableProps
}: Props) {
  const groups = useMemo(() => groupMonitorEvents(rows), [rows]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="intraday-monitor-event-groups">
      <p className="intraday-monitor-group-note">
        当前筛选 {groups.length} 只股票 · {rows.length}{" "}
        条记录。点行内空白展开记录。今日涨幅优先显示正式收盘，提醒时涨幅另列。
      </p>
      <Table
        {...tableProps}
        rows={groups}
        rowKey="instrument_id"
        pageSize={15}
        initialSort={{ key: "today_change_pct", order: "desc" }}
        showStockCode
        rowProps={(row) => ({
          className: "monitor-event-group-row",
          onClick: (event) => {
            if (
              event.defaultPrevented ||
              !(event.target instanceof Element) ||
              event.target.closest(
                "button, a, input, select, textarea, label, [role='button']",
              )
            )
              return;
            const selection = event.currentTarget.ownerDocument.getSelection();
            if (
              selection &&
              !selection.isCollapsed &&
              event.currentTarget.contains(selection.anchorNode)
            )
              return;
            toggle(row.instrument_id);
          },
        })}
        columns={[
          { key: "name", title: "股票" },
          monitorTodayChangeColumn,
          ...metadataColumns,
          {
            key: "event_count",
            title: "提醒记录",
            render: (_, row) => (
              <div className="monitor-group-types">
                <div>
                  {row.types.map((item: Row) => (
                    <span key={item.type}>
                      <MonitorTypeBadge
                        domain="event"
                        value={item.type}
                        label={item.title}
                      />
                      <small>{item.count} 条</small>
                    </span>
                  ))}
                </div>
                <span className="monitor-group-read-count">
                  <Badge tone={row.unread_count ? "warn" : "neutral"}>
                    {row.unread_count
                      ? `${row.unread_count} 条未读`
                      : "本组已读"}
                  </Badge>
                  <span>共 {row.event_count} 条</span>
                </span>
              </div>
            ),
          },
          {
            key: "latest_price",
            title: "提醒时采样",
            render: (_, row) => (
              <div className="monitor-group-quote">
                <strong>{num(row.latest_price, 4)}</strong>
                <span className={tone(row.change_pct)}>
                  {percent(row.change_pct)}
                </span>
                <small>{when(row.last_seen_at_ms)} · 提醒时点</small>
              </div>
            ),
          },
          {
            key: "last_seen_at_ms",
            title: "最近记录",
            render: (value) => when(value),
          },
          {
            key: "actions",
            title: "操作",
            sortable: false,
            render: (_, row) => (
              <div className="monitor-group-actions">
                <button
                  type="button"
                  className="btn small"
                  aria-expanded={expanded.has(row.instrument_id)}
                  onClick={() => toggle(row.instrument_id)}
                >
                  {expanded.has(row.instrument_id)
                    ? "收起记录"
                    : `展开 ${row.event_count} 条`}
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={busy || !row.unread_count}
                  onClick={() => onMarkRead(row.events)}
                >
                  本组标已读
                </button>
              </div>
            ),
          },
        ]}
        renderExpandedRow={(row) =>
          expanded.has(row.instrument_id) ? (
            <div
              className="monitor-event-history"
              aria-label={`${row.name}的提醒记录`}
            >
              <p>
                同股同类在回落后再次越过、或对应不同价位时会分别留存。以下是当前筛选的记录。
              </p>
              {row.events.map((event: Row) => (
                <article key={event.event_id} data-event-id={event.event_id}>
                  <header>
                    <MonitorTypeBadge
                      domain="event"
                      value={event.type}
                      label={event.title}
                    />
                    <Badge tone={event.unread ? "warn" : "neutral"}>
                      {event.unread ? "未读" : "已读"}
                    </Badge>
                    <span>
                      {event.phase === "holding"
                        ? "再次采样仍满足"
                        : "首次观察"}
                    </span>
                  </header>
                  <div className="monitor-event-history-facts">
                    <span>首次 {when(event.first_seen_at_ms)}</span>
                    <span>最近 {when(event.last_seen_at_ms)}</span>
                    <span>
                      价位区间 {num(event.lower_price, 4)} ～{" "}
                      {num(event.upper_price, 4)}
                    </span>
                    <span>
                      本次采样 {num(event.latest_price, 4)}{" "}
                      <b className={tone(event.change_pct)}>
                        {percent(event.change_pct)}
                      </b>
                    </span>
                  </div>
                  <footer>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => onEvidence(event)}
                    >
                      查看{" "}
                      {Array.isArray(event.sources)
                        ? event.sources.length
                        : "—"}{" "}
                      项依据
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy || !event.unread}
                      onClick={() => onMarkRead([event])}
                    >
                      {event.unread ? "标为已读" : "已读"}
                    </button>
                  </footer>
                </article>
              ))}
            </div>
          ) : null
        }
      />
    </div>
  );
}
