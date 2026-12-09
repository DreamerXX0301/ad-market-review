import { useMemo, useState } from "react";
import type { ComponentProps } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Badge, Table } from "../../components/UI";
import type { Row } from "../../lib/api";
import { MonitorTypeBadge } from "./MonitorTypeControls";
import { monitorVolumePace } from "./monitorTypes";
import { groupMonitorEvents } from "./monitorEventGrouping";
import {
  MonitorSignalPrice,
  monitorTodayChangeColumn,
} from "./MonitorTodayChange";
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
  onMarkRead?: (events: Row[]) => void;
};
const when = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";

const zoneNumber = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const zonePrice = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? zoneNumber.format(value)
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
      <div className="intraday-monitor-group-toolbar">
        <p className="intraday-monitor-group-note">
          点行内空白可展开提醒记录。
        </p>
        {(groups.length > 0 || expanded.size > 0) && (
          <div
            className="button-group"
            role="group"
            aria-label="提醒记录批量展开操作"
          >
            <button
              type="button"
              className="btn small"
              disabled={groups.every((group) =>
                expanded.has(group.instrument_id),
              )}
              onClick={() =>
                setExpanded(
                  (previous) =>
                    new Set([
                      ...previous,
                      ...groups.map((group) => group.instrument_id),
                    ]),
                )
              }
            >
              <ChevronDown size={14} aria-hidden="true" />
              全部展开
            </button>
            <button
              type="button"
              className="btn small"
              disabled={expanded.size === 0}
              onClick={() => setExpanded(new Set())}
            >
              <ChevronUp size={14} aria-hidden="true" />
              全部收起
            </button>
          </div>
        )}
      </div>
      <Table
        {...tableProps}
        rows={groups}
        rowKey="instrument_id"
        pageSize={15}
        initialSort={{ key: "first_seen_at_ms", order: "desc" }}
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
          {
            ...monitorTodayChangeColumn,
            title: "提醒与行情",
            render: (_, row) => (
              <>
                <MonitorSignalPrice row={row} historical={!onMarkRead} />
                <div className="monitor-group-signal-tags">
                  {row.setup_label && <Badge>{row.setup_label}</Badge>}
                  {monitorVolumePace(row.volume_pace) && (
                    <Badge>{monitorVolumePace(row.volume_pace)}</Badge>
                  )}
                </div>
              </>
            ),
          },
          ...metadataColumns,
          {
            key: "event_count",
            title: "提醒记录",
            render: (_, row) => (
              <div className="monitor-group-types">
                <div>
                  {row.types.map((item: Row) => (
                    <span key={item.type}>
                      <MonitorTypeBadge domain="event" value={item.type} />
                      <small>{item.count} 条</small>
                    </span>
                  ))}
                </div>
                <span className="monitor-group-read-count">
                  {row.signal_status !== "faded" &&
                    row.events.some(
                      (event: Row) => event.signal_status === "faded",
                    ) && (
                      <span className="monitor-type-badge monitor-type-tone-down">
                        含已回落
                      </span>
                    )}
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
            key: "first_seen_at_ms",
            title: "最新触发",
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
                {onMarkRead && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy || !row.unread_count}
                    onClick={() => onMarkRead(row.events)}
                  >
                    本组标已读
                  </button>
                )}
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
              {row.events.map((event: Row) => (
                <article key={event.event_id} data-event-id={event.event_id}>
                  <header>
                    <div className="monitor-event-history-kind">
                      <MonitorTypeBadge domain="event" value={event.type} />
                      <Badge tone={event.unread ? "warn" : "neutral"}>
                        {event.unread ? "未读" : "已读"}
                      </Badge>
                    </div>
                    <div className="monitor-event-history-context">
                      {event.setup_label && <Badge>{event.setup_label}</Badge>}
                      <span className="monitor-event-history-phase">
                        {monitorVolumePace(event.volume_pace) ||
                          (event.phase === "holding"
                            ? "再次采样仍满足"
                            : "首次观察")}
                      </span>
                    </div>
                  </header>
                  <dl className="monitor-event-history-facts">
                    <div>
                      <dt>首次触发</dt>
                      <dd>{when(event.first_seen_at_ms)}</dd>
                    </div>
                    <div>
                      <dt>最近记录</dt>
                      <dd>{when(event.last_seen_at_ms)}</dd>
                    </div>
                    <div>
                      <dt>价位区间</dt>
                      <dd>
                        {zonePrice(event.lower_price)} ～{" "}
                        {zonePrice(event.upper_price)}
                      </dd>
                    </div>
                  </dl>
                  <MonitorSignalPrice row={event} historical={!onMarkRead} />
                  <div className="monitor-event-history-actions">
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
                    {onMarkRead && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy || !event.unread}
                        onClick={() => onMarkRead([event])}
                      >
                        {event.unread ? "标为已读" : "已读"}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : null
        }
      />
    </div>
  );
}
