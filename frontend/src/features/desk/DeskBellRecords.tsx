import { num, percent } from "../../lib/format";
import { monitorReadings } from "../monitor/monitorReadings";
import {
  lineAlertPrice,
  lineAlertView,
} from "../watchlist/lineAlertPresentation";
import { LineAlertEvidence } from "../watchlist/WatchlistLineAlerts";
import {
  bellState,
  bellTime,
  type BellRecord,
  type BellScope,
} from "./deskBellData";

export function RecordLine({
  record,
  scope,
}: {
  record: BellRecord;
  scope: BellScope;
}) {
  const daily = scope.kind === "daily";
  const time = bellTime(record.at, scope.date, daily);
  const preview = !record.event && !record.signal;
  return (
    <span className="desk-bell-line">
      <span>
        {daily && <small>{record.source} · </small>}
        {record.label}
      </span>
      {!preview && (
        <>
          <time
            title={
              daily
                ? "记录时间（上海）"
                : scope.kind === "live"
                  ? "采样时间（上海）"
                  : "首次触发（上海）"
            }
          >
            {time}
          </time>
          <span data-state={record.state || "unknown"}>
            {bellState(record.state, scope.kind === "archive")}
          </span>
        </>
      )}
    </span>
  );
}

export function RecordEvidence({
  record,
  scope,
}: {
  record: BellRecord;
  scope: BellScope;
}) {
  const { event, signal, label, source, at } = record;
  const day = scope.date;
  if (signal) {
    return (
      <div className="desk-signal">
        <p>
          <strong>{label}</strong>
          <time>{bellTime(at, day)}</time>
          <span>
            {source} ·{" "}
            {signal.unread == null
              ? "回执待核"
              : signal.unread
                ? "未读"
                : "已读"}
          </span>
        </p>
        <small>
          {signal.signal_status && bellState(signal.signal_status, false)}{" "}
          {signal.signal_status_reason} {signal.detail}
        </small>
        {!!signal.evidence_sources?.length && (
          <small>
            {signal.evidence_sources
              .map((proof) => proof.label + " " + bellTime(proof.at_ms, day))
              .join(" · ")}
          </small>
        )}
      </div>
    );
  }
  if (!event) return null;
  if (scope.kind === "daily") {
    return (
      <div className="desk-signal">
        <p>
          <strong>
            {source} · {label}
          </strong>
          <time>记录于 {bellTime(at, day, true)}</time>
          <span>
            {event.state ? lineAlertView(event).stateLabel : "状态待核"}
          </span>
        </p>
        <small>
          判定价 {num(lineAlertPrice(event), 4)} · 收盘 {num(event.close, 4)}
        </small>
        <small>{event.reason}</small>
        <details>
          <summary>查看原记录</summary>
          <LineAlertEvidence event={event} />
        </details>
      </div>
    );
  }
  const { trigger } = monitorReadings(event, day);
  const price = (value: unknown) =>
    num(typeof value === "number" && value > 0 ? value : null);
  return (
    <div className="desk-signal">
      <p>
        <strong>{event.title || label}</strong>
        <time>触发 {bellTime(event.first_seen_at_ms, day)}</time>
        <span>
          {bellState(record.state, scope.kind === "archive")}
          {scope.kind === "live" &&
            typeof event.unread === "boolean" &&
            (event.unread ? " · 未读" : " · 已读")}
        </span>
      </p>
      <small>
        触发价 {num(trigger)} · 涨跌幅{" "}
        {percent(
          trigger !== null && Number.isFinite(event.change_pct)
            ? event.change_pct
            : null,
        )}
        {" · "}参考区间 {price(event.lower_price)} ～ {price(event.upper_price)}
      </small>
      {event.confirmed_at_ms != null &&
        event.confirmed_at_ms !== event.first_seen_at_ms && (
          <small>确认采样 {bellTime(event.confirmed_at_ms, day)}</small>
        )}
      {event.last_seen_at_ms != null &&
        event.last_seen_at_ms !== event.first_seen_at_ms && (
          <small>最近采样 {bellTime(event.last_seen_at_ms, day)}</small>
        )}
      {event.signal_status_reason && (
        <small>{event.signal_status_reason}</small>
      )}
    </div>
  );
}
