import { useContext, useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
  Bell,
  ChartCandlestick,
  ChevronDown,
  FileText,
  Info,
  Volume2,
} from "lucide-react";
import { Modal } from "../../components/UI";
import { createStockNavigation } from "../../components/stockNavigation";
import { useApi, type Row } from "../../lib/api";
import { num, percent } from "../../lib/format";
import { isCalendarDate } from "../../components/marketDate";
import type {
  BellSummary,
  DailySummary,
  Opportunity,
  ReadRequest,
  Stock,
} from "../watchlist/LineAlertNotice";
import type { useBellNotifications } from "../watchlist/useBellNotifications";
import { DeskSessionContext } from "./DeskSession";
import "./DeskBell.css";

type Tab = "intraday" | "daily";
type Props = {
  tab: Tab;
  choose: (tab: Tab) => void;
  close: () => void;
  summary: BellSummary | null;
  daily: DailySummary | null;
  status: string;
  records: number;
  unread: number;
  reading: boolean;
  readNotice: string;
  markRead: (request: ReadRequest) => void;
  notifications: ReturnType<typeof useBellNotifications>;
  route: (page: string) => void;
  openRecords: (day: string, id?: string) => void;
  dailyRecords: () => void;
  openSignal: (stock: Opportunity, day: string) => void;
  restore?: string;
  beforeChart: (key: string) => void;
};
type Display = Stock & {
  tags: string[];
  count: number;
  opportunity?: Opportunity;
};
const time = new Intl.DateTimeFormat("zh-CN", {
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "Asia/Shanghai",
});
const timeAt = (value: unknown) =>
  typeof value === "number" && Number.isFinite(new Date(value).valueOf())
    ? time.format(value)
    : "时间待核";
const resultNames: Record<string, string> = {
  active: "当档确认",
  faded: "已回落",
  pending: "待核验",
  weak: "走弱",
  quiet: "观察",
};

function ArchiveEvidence({ date, stock }: { date: string; stock: Display }) {
  const events = useApi<Row>(
    isCalendarDate(date)
      ? "/intraday-monitor/events?date=" + date + "&scope=day"
      : null,
  );
  const data = events.data;
  const sameDay =
    !events.error &&
    data?.date === date &&
    data.scope === "day" &&
    data.complete === true &&
    Array.isArray(data.items);
  const items: Row[] = sameDay
    ? data.items.filter(
        (row: Row) =>
          row.instrument_id === stock.instrument_id && row.trade_date === date,
      )
    : [];
  if (events.loading && !data) return <p role="status">正在核对当日留档…</p>;
  if (!sameDay || items.length !== stock.count || !items.length)
    return (
      <p role="status">
        {events.error || "留档明细与摘要尚未对齐，请查看当日全部记录。"}
      </p>
    );
  return (
    <>
      {items.map((event) => (
        <div className="desk-signal" key={event.event_id}>
          <p>
            <strong>{event.title || "盘中记录"}</strong>
            <time>
              {timeAt(event.confirmed_at_ms ?? event.first_seen_at_ms)}
            </time>
            <span>{resultNames[event.signal_status] || "原日留档"}</span>
          </p>
          <small>
            留档采样价 {num(event.latest_price)} · {percent(event.change_pct)} ·
            参考区间 {num(event.lower_price)} ～ {num(event.upper_price)}
          </small>
          {event.signal_status_reason && (
            <small>{event.signal_status_reason}</small>
          )}
        </div>
      ))}
    </>
  );
}

export default function DeskBell({
  tab,
  choose,
  close,
  summary,
  daily,
  status,
  records,
  unread,
  reading,
  readNotice,
  markRead,
  notifications,
  route,
  openRecords,
  openSignal,
  dailyRecords,
  restore,
  beforeChart,
}: Props) {
  const session = useContext(DeskSessionContext)!;
  const [expanded, setExpanded] = useState(restore || "");
  const anchor = useRef<HTMLButtonElement>(null);
  const [filter, setFilter] = useState("all");
  const intra = tab === "intraday";
  const archive = intra ? summary?.monitor_archive : null;
  const date =
    (intra ? archive?.date || summary?.date : daily?.business_date) || "";
  const batch = summary?.monitor_batch;
  const stocks: Display[] = !intra
    ? (daily?.stock_items || []).map((stock) => ({
        ...stock,
        count: stock.rules.length,
        tags: stock.rules.map(
          (rule) =>
            (rule.source_kind === "manual_line" ? "手动画线" : "自动量价") +
            " · " +
            rule.title,
        ),
      }))
    : archive
      ? archive.stocks.map((stock) => ({
          ...stock,
          count: stock.event_count,
          tags: stock.types,
        }))
      : (summary?.stock_items || []).map((stock) => ({
          ...stock,
          opportunity: stock,
          count: stock.signals.length,
          tags: [...new Set(stock.signals.map((signal) => signal.label))],
        }));
  const visible = stocks.filter(
    (row) =>
      !intra ||
      archive ||
      filter === "all" ||
      !!row.opportunity?.unread === (filter === "new"),
  );
  const keyOf = (row: Stock) => [tab, date, row.instrument_id].join("|");
  const total = intra ? (archive?.stock_count ?? records) : daily?.stock_total;
  const digest = daily?.tracking_digest;
  const available = session.dates.includes(date);
  useLayoutEffect(() => {
    if (!expanded || expanded !== restore || !anchor.current) return;
    const el = anchor.current;
    const frame = requestAnimationFrame(() => {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded, restore, date]);
  function chart(row: Display) {
    if (!available) return;
    beforeChart(keyOf(row));
    session.onChart(
      row.instrument_id,
      date,
      createStockNavigation(visible, {
        asOf: date,
        source: "market",
        label: intra ? "盘中确认留档" : "盘后日报",
        scopeKey: "bell:" + tab + ":" + date,
      }),
    );
  }
  return (
    <Modal title="行情提醒" onClose={close}>
      <div className="modal-body desk-bell" id="today-line-alerts-popover">
        <div className="desk-tool-tabs" role="group" aria-label="行情提醒分类">
          <button
            type="button"
            aria-pressed={intra}
            onClick={() => choose("intraday")}
          >
            <Activity size={15} />
            盘中确认
          </button>
          <button
            type="button"
            aria-pressed={!intra}
            onClick={() => choose("daily")}
          >
            <FileText size={15} />
            盘后日报
          </button>
        </div>
        {status ? (
          <p className="desk-inbox-state" role="status">
            {status}
          </p>
        ) : (
          <>
            <section className="desk-inbox-state">
              <div>
                <small>
                  {intra ? (archive ? "留档只读" : "盘中留档") : "已发布业务日"}
                </small>
                <time>{date}</time>
                {intra && summary && (
                  <small>
                    盘中监控{summary.monitor_enabled ? "已开" : "未开"} ·
                    核心采样{summary.core_sampling_enabled ? "已开" : "未开"}
                  </small>
                )}
              </div>
              <div>
                <span>
                  <strong>{total}</strong> 只股票
                </span>
                <span>
                  {intra
                    ? archive
                      ? archive.event_count + " 条记录"
                      : unread + " 只未读"
                    : daily?.total + " 条提醒"}
                </span>
                {intra && !archive && summary && (
                  <button
                    type="button"
                    className="btn primary small"
                    disabled={!unread || reading}
                    onClick={() =>
                      markRead({ scope: "all_day_records", date: summary.date })
                    }
                    title="覆盖当天符合条件的全部盘中留档，包括未在此列出的股票"
                  >
                    全部标已读
                  </button>
                )}
              </div>
              {archive && (
                <p>
                  仅展示留档中的 {stocks.length}{" "}
                  只股票。留档保留原记录，当前是否仍有效需另行核对。
                </p>
              )}
              {intra && !archive && summary && (
                <>
                  <p>
                    {batch
                      ? batch.slot_key +
                        " 档 · 当前确认 " +
                        summary.stock_total +
                        " 只 · " +
                        (batch.status === "running" || batch.status === "queued"
                          ? "采样待完成"
                          : batch.valid_count
                            ? batch.valid_count + " 只有效报价"
                            : batch.reason || "本档无有效报价")
                      : "本日盘中记录按股票合并。"}{" "}
                    全部标已读覆盖当日全部符合条件的记录。
                  </p>
                  {summary.core_health.attention && (
                    <p>{summary.core_health.label}</p>
                  )}
                </>
              )}
              {!intra && (
                <p>手动划线和自动量价分别留证。同一只股票可有多条提醒。</p>
              )}
              {readNotice && intra && <p role="status">{readNotice}</p>}
            </section>
            {!intra && digest && (
              <button
                type="button"
                className="desk-tracking-summary"
                onClick={() => route("tracking")}
              >
                策略跟踪池今日变化{" "}
                <small>
                  进入破位观察 {digest.entered_level_watch_stocks} 只 · 压力震荡{" "}
                  {digest.entered_resistance_watch_stocks} 只 · 收回正常{" "}
                  {digest.recovered_normal_stocks} 只
                </small>
              </button>
            )}
            <div className="desk-inbox-heading">
              <strong>
                {intra ? "当日记录" : "盘后提醒"}
                {total != null && total > stocks.length ? "节选" : ""}
              </strong>
              {intra && !archive ? (
                <div className="desk-tool-tabs">
                  {[
                    ["all", "全部"],
                    ["new", "未读"],
                    ["seen", "已读"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={filter === key}
                      onClick={() => setFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : (
                <button
                  className="link"
                  type="button"
                  onClick={() => (intra ? openRecords(date) : dailyRecords())}
                >
                  {intra ? "查看监控页" : "查看日报详情"} ›
                </button>
              )}
            </div>
            <ul
              className="desk-inbox-list"
              aria-label={intra ? "盘中确认股票" : "盘后提醒股票"}
            >
              {visible.map((row) => {
                const key = keyOf(row);
                const open = expanded === key;
                const opportunity = row.opportunity;
                const tokens = opportunity?.ack_tokens;
                return (
                  <li key={key}>
                    <button
                      ref={open ? anchor : undefined}
                      className="desk-inbox-row"
                      type="button"
                      aria-expanded={open}
                      onClick={() => setExpanded(open ? "" : key)}
                    >
                      <i data-unread={opportunity?.unread || false} />
                      <span>
                        <strong>{row.name || row.instrument_id}</strong>
                        <small>{row.code}</small>
                        <span>
                          {row.tags.map((title, i) => (
                            <em key={i}>{title}</em>
                          ))}
                        </span>
                      </span>
                      <small>{row.count} 条</small>
                      <ChevronDown size={15} />
                    </button>
                    {open && (
                      <div className="desk-inbox-detail">
                        {archive && <ArchiveEvidence date={date} stock={row} />}
                        {opportunity?.signals.map((signal) => (
                          <div
                            className="desk-signal"
                            key={signal.source + signal.event_id}
                          >
                            <p>
                              <strong>{signal.label}</strong>
                              <time>{timeAt(signal.at_ms)}</time>
                              <span>
                                {signal.source === "core_observation"
                                  ? "核心观察"
                                  : "盘中监控"}
                                {signal.unread ? " · 未读" : ""}
                              </span>
                            </p>
                            <small>
                              {signal.signal_status &&
                                resultNames[signal.signal_status]}{" "}
                              {signal.signal_status_reason} {signal.detail}
                            </small>
                            {!!signal.evidence_sources?.length && (
                              <small>
                                {signal.evidence_sources
                                  .map(
                                    (proof) =>
                                      proof.label + " " + timeAt(proof.at_ms),
                                  )
                                  .join(" · ")}
                              </small>
                            )}
                          </div>
                        ))}
                        <div className="desk-inbox-actions">
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => chart(row)}
                            disabled={!available}
                            title={
                              available
                                ? date + " · 以当日已发布 K 线回看"
                                : "该日尚无已发布收盘行情"
                            }
                          >
                            <ChartCandlestick size={15} />
                            {available ? "当日 K 线" : "收盘待发布"}
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            onClick={() =>
                              !intra
                                ? dailyRecords()
                                : opportunity
                                  ? openSignal(opportunity, date)
                                  : openRecords(date, row.instrument_id)
                            }
                          >
                            查看原记录
                          </button>
                          {tokens &&
                            (Object.keys(tokens.monitor_events).length > 0 ||
                              tokens.core_event_ids.length > 0) && (
                              <button
                                className="btn small"
                                type="button"
                                disabled={reading}
                                aria-label={(row.name || row.code) + "标已读"}
                                onClick={() => markRead(tokens)}
                              >
                                标已读
                              </button>
                            )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {!visible.length && (
              <p className="desk-inbox-empty">
                {intra
                  ? "当前范围暂无盘中确认记录。"
                  : "该业务日暂无盘后提醒。"}
              </p>
            )}
          </>
        )}
        {intra && (
          <>
            <div className="desk-inbox-actions">
              <strong>接收方式</strong>
              <button
                type="button"
                className="btn small"
                aria-pressed={notifications.toastEnabled}
                onClick={notifications.toggleToast}
              >
                <Bell size={14} />
                页内提示 · {notifications.toastEnabled ? "开" : "关"}
              </button>
              <button
                type="button"
                className="btn small"
                aria-pressed={notifications.soundEnabled}
                onClick={notifications.toggleSound}
              >
                <Volume2 size={14} />
                声音 · {notifications.soundEnabled ? "开" : "关"}
              </button>
            </div>
            {notifications.soundError && (
              <small role="status">{notifications.soundError}</small>
            )}
            <p className="desk-inbox-note">
              <Info size={15} />
              盘中监控与核心观察分别采样。页内和声音偏好只控制本窗口通知，查看 K
              线不会写入已读回执。
            </p>
          </>
        )}
      </div>
      <div className="modal-footer desk-inbox-footer">
        <button
          type="button"
          className="link"
          onClick={() => route("core-observation")}
        >
          核心观察
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => (date && intra ? openRecords(date) : route("monitor"))}
        >
          盘中监控
        </button>
        <button type="button" className="btn" onClick={dailyRecords}>
          行情提醒记录
        </button>
      </div>
    </Modal>
  );
}
