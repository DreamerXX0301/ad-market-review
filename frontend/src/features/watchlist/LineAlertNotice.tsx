import { monitorHash } from "../monitor/monitorRoute";
import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DeskSessionContext } from "../desk/DeskSession";
import { OPEN_DESK_BELL } from "../desk/DeskSession";
import DeskBell from "../desk/DeskBell";
import { BellRing, X } from "lucide-react";
import { api, useApi, usePageActive } from "../../lib/api";
import { useToast } from "../../components/UI";
import {
  AUTOMATIC_PRICE_ALERTS_CHANGED,
  LINE_ALERT_CHECK_FINISHED,
  MARKET_INCREMENT_FINISHED,
} from "../../lib/workbenchEvents";
import {
  CORE_ALERTS_CHANGED,
  coreAlertDay,
} from "../core-observation/coreAlertPresentation";
import { openCoreAlert } from "../core-observation/CoreAlertFeed";
import {
  MONITOR_BELL_READ,
  MONITOR_EVENTS_OPEN,
} from "../monitor/monitorTypes";
import {
  currentLineAlertSummary,
  LINE_ALERTS_OPEN,
} from "./lineAlertNotification";
import { useBellNotifications } from "./useBellNotifications";
import "./LineAlertNotice.css";

type Source = "core_observation" | "intraday_monitor";
type Tokens = {
  monitor_events: Record<string, number>;
  core_event_ids: string[];
};
export type ReadRequest = Tokens | { scope: "all_day_records"; date: string };
export type Stock = { instrument_id: string; name: string; code: string };
export type Opportunity = Stock & {
  unread: boolean;
  confirmed?: boolean;
  sources: Source[];
  signals: {
    event_id: string;
    source: Source;
    label: string;
    detail: string;
    at_ms: number;
    unread: boolean;
    signal_status?: "active" | "faded" | "pending";
    signal_status_reason?: string | null;
    evidence_sources?: { rule_key: string; label: string; at_ms: number }[];
  }[];
  ack_tokens: Tokens;
};
export type BellSummary = {
  version: string;
  date: string;
  monitor_enabled: boolean;
  core_sampling_enabled: boolean;
  core_health: { attention: boolean; label: string };
  core_stream_id: string | null;
  unread_stock_count: number;
  unread_stock_ids: string[];
  observed_stock_ids?: string[];
  stock_total: number;
  record_stock_total?: number;
  record_unread_stock_count?: number;
  monitor_batch?: {
    slot_key: string;
    status: string;
    valid_count: number;
    reason: string | null;
  } | null;
  monitor_archive?: {
    date: string;
    event_count: number;
    stock_count: number;
    stocks: (Stock & { event_count: number; types: string[] })[];
  } | null;
  stock_items: Opportunity[];
};
export type DailySummary = {
  business_date: string | null;
  total: number;
  stock_total: number;
  stock_items: (Stock & {
    rules: {
      source_kind: "manual_line" | "automatic_price_volume";
      rule: string;
      title: string;
    }[];
  })[];
  tracking_digest: {
    entered_level_watch_stocks: number;
    entered_resistance_watch_stocks: number;
    recovered_normal_stocks: number;
  } | null;
};

const sources = {
  core_observation: "核心观察",
  intraday_monitor: "盘中监控",
};
const signalStatuses = {
  active: "仍确认",
  faded: "已回落",
  pending: "待核验",
};
const dailySources = {
  manual_line: "手动画线",
  automatic_price_volume: "自动量价",
};
const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const stockBadge = (count: number) => `${count > 99 ? "99+" : count}只`;

export default function LineAlertNotice({
  businessDate,
  today,
  onNavigate,
}: {
  businessDate?: string;
  today?: string;
  onNavigate: (route: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const desk = useContext(DeskSessionContext);
  const returnToBell = useRef<{ hash: string; key: string } | null>(null);
  const [restored, setRestored] = useState("");
  useEffect(() => {
    const target = returnToBell.current;
    if (!target || desk?.stockOpen) return;
    returnToBell.current = null;
    if (window.location.hash !== target.hash) return;
    setRestored(target.key);
    setOpen(true);
  }, [desk?.stockOpen]);
  function leaveChart() {
    returnToBell.current = null;
    if (desk?.stockOpen) desk.closeChart();
    setOpen(false);
  }
  const [tabChoice, setTabChoice] = useState<"intraday" | "daily" | null>(null);
  const [visible, setVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState === "visible",
  );
  const [reading, setReading] = useState(false);
  const [readNotice, setReadNotice] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const active = usePageActive() && visible;
  const toast = useToast();
  const daily = useApi<DailySummary>("/watchlist/line-alerts/summary", [
    businessDate,
  ]);
  const bell = useApi<BellSummary>(active ? "/watchlist/bell-summary" : null, [
    today,
  ]);
  const data = bell.data;
  const summary =
    !bell.error &&
    data?.version === "bell-opportunity-summary-v1" &&
    coreAlertDay(data.date) &&
    (!today || data.date >= today)
      ? data
      : null;
  const report = currentLineAlertSummary(daily.data, businessDate);
  const dailySummary =
    !daily.error && Array.isArray(report?.stock_items) ? report : null;
  const notifications = useBellNotifications(active, summary, toast);

  useEffect(() => {
    const refresh = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "visible") bell.reload();
    };
    const timer = window.setInterval(refresh, 30_000);
    const events = ["focus", "intraday-monitor-changed", CORE_ALERTS_CHANGED];
    events.forEach((event) => window.addEventListener(event, refresh));
    return () => {
      window.clearInterval(timer);
      events.forEach((event) => window.removeEventListener(event, refresh));
    };
  }, [active, bell.reload]);
  useEffect(() => {
    const events = [
      LINE_ALERT_CHECK_FINISHED,
      "chart-annotations-changed",
      AUTOMATIC_PRICE_ALERTS_CHANGED,
      MARKET_INCREMENT_FINISHED,
    ];
    events.forEach((event) => window.addEventListener(event, daily.reload));
    return () =>
      events.forEach((event) =>
        window.removeEventListener(event, daily.reload),
      );
  }, [daily.reload]);
  useEffect(() => {
    if (!open || desk) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, !!desk]);

  const unread =
    summary?.record_unread_stock_count ?? summary?.unread_stock_count ?? 0;
  const records = summary?.record_stock_total ?? summary?.stock_total ?? 0;
  const archive = summary?.monitor_archive;
  const enabled = summary?.monitor_enabled || summary?.core_sampling_enabled;
  const dailyCount = dailySummary?.total ?? 0;
  const dailyStockTotal = dailySummary?.stock_total ?? 0;
  const dailyBadge =
    !!summary &&
    !unread &&
    !archive &&
    !enabled &&
    dailyCount > 0 &&
    dailyStockTotal > 0;
  const badge = unread
    ? stockBadge(unread)
    : archive
      ? stockBadge(archive.stock_count)
      : dailyBadge
        ? stockBadge(dailyStockTotal)
        : records
          ? stockBadge(records)
          : null;
  const defaultTab =
    unread || enabled || archive || (records && !dailyBadge)
      ? "intraday"
      : "daily";
  const tab = tabChoice ?? defaultTab;
  const label = unread
    ? `行情提醒 · 盘中确认留档未读 ${unread} 只`
    : archive
      ? `行情提醒 · ${archive.date} 留档 ${archive.stock_count} 只`
      : dailyBadge
        ? `行情提醒 · 盘后日报 ${dailyStockTotal} 只`
        : records
          ? `行情提醒 · 盘中确认留档 ${records} 只`
          : "行情提醒";

  async function markRead(request: ReadRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setReading(true);
    setReadNotice("");
    try {
      const { stale, missing } = await api<{ stale: number; missing: number }>(
        "/watchlist/bell-read",
        {
          method: "POST",
          body: JSON.stringify(request),
        },
      );
      if (stale) setReadNotice(`有 ${stale} 条机会已更新，仍待查看。`);
      else if (missing) setReadNotice(`有 ${missing} 条机会已不在当日范围。`);
      window.dispatchEvent(new Event(MONITOR_BELL_READ));
      window.dispatchEvent(new Event(CORE_ALERTS_CHANGED));
    } catch (problem) {
      setReadNotice(
        problem instanceof Error ? problem.message : "已读状态更新未完成。",
      );
      bell.reload();
    } finally {
      inFlight.current = false;
      setReading(false);
    }
  }
  function openStock(stock: Opportunity, day: string) {
    const core = stock.signals.find(
      (signal) => signal.source === "core_observation",
    );
    if (core) {
      setOpen(false);
      openCoreAlert(
        {
          event_id: core.event_id,
          instrument_id: stock.instrument_id,
          trade_date: day,
        },
        onNavigate,
      );
      return;
    }
    openRecords(day, stock.instrument_id);
  }
  function openRecords(date: string, instrumentId?: string) {
    const params = new URLSearchParams({ date });
    if (instrumentId) params.set("stock", instrumentId);
    window.location.hash = monitorHash(params);
    setOpen(false);
    window.dispatchEvent(
      new CustomEvent(MONITOR_EVENTS_OPEN, {
        detail: {
          date,
          type: "all",
          ...(instrumentId ? { instrumentId } : {}),
        },
      }),
    );
  }
  function openDaily() {
    setOpen(false);
    onNavigate("watchlist");
    window.location.hash = "watchlist?alerts=today";
    window.dispatchEvent(new Event(LINE_ALERTS_OPEN));
  }

  useEffect(() => {
    if (!desk) return;
    const openBell = () => {
      setRestored("");
      setTabChoice("intraday");
      setReadNotice("");
      setOpen(true);
      daily.reload();
      if (active) bell.reload();
    };
    window.addEventListener(OPEN_DESK_BELL, openBell);
    return () => window.removeEventListener(OPEN_DESK_BELL, openBell);
  }, [active, !!desk, daily.reload, bell.reload]);
  const batch = summary?.monitor_batch;
  const notice = (
    <div className="line-alert-notice" ref={root}>
      <button
        type="button"
        className={`icon-btn line-alert-notice-trigger${unread ? " has-unread" : archive || dailyBadge || records ? " has-daily" : ""}`}
        onClick={() => {
          setOpen(!open);
          if (!open) {
            setRestored("");
            setTabChoice(summary ? defaultTab : null);
            setReadNotice("");
            daily.reload();
            if (active) bell.reload();
          }
        }}
        aria-label={label}
        aria-expanded={open}
        aria-controls="today-line-alerts-popover"
        title={label}
      >
        <span className="line-alert-notice-icon" aria-hidden="true">
          <BellRing size={20} />
        </span>
        {badge && (
          <span className="line-alert-notice-label" aria-hidden="true">
            {unread ? "未读" : dailyBadge ? "盘后" : "留档"}
          </span>
        )}
        {badge && (
          <b
            className={`line-alert-notice-badge ${unread ? "is-unread" : "is-daily"}`}
            aria-hidden="true"
          >
            {badge}
          </b>
        )}
      </button>
      {open && desk && (
        <DeskBell
          tab={tab}
          choose={setTabChoice}
          close={() => setOpen(false)}
          summary={summary}
          daily={dailySummary}
          status={
            tab === "intraday"
              ? bell.error ||
                (summary
                  ? ""
                  : bell.loading
                    ? "正在读取盘中状态…"
                    : "盘中状态待核验。")
              : daily.error ||
                (dailySummary
                  ? ""
                  : daily.loading
                    ? "正在读取盘后日报…"
                    : "暂无可核验的盘后日报。")
          }
          unread={unread}
          records={records}
          reading={reading}
          readNotice={readNotice}
          markRead={markRead}
          notifications={notifications}
          route={(key) => {
            leaveChart();
            onNavigate(key);
          }}
          openRecords={(day, id) => {
            leaveChart();
            openRecords(day, id);
          }}
          dailyRecords={() => {
            leaveChart();
            openDaily();
          }}
          openSignal={(stock, day) => {
            leaveChart();
            openStock(stock, day);
          }}
          restore={restored}
          beforeChart={(key) => {
            returnToBell.current = { hash: window.location.hash, key };
            setTabChoice(tab);
            setOpen(false);
          }}
        />
      )}
      {open && !desk && (
        <section
          id="today-line-alerts-popover"
          className="line-alert-notice-popover"
          aria-label="行情提醒"
        >
          <header>
            <strong>行情提醒</strong>
            <button
              type="button"
              className="icon-btn small"
              aria-label="关闭行情提醒"
              onClick={() => setOpen(false)}
            >
              <X size={16} />
            </button>
          </header>
          <div className="line-alert-notice-tabs" aria-label="行情提醒分类">
            <button
              type="button"
              aria-pressed={tab === "intraday"}
              onClick={() => setTabChoice("intraday")}
            >
              盘中确认
            </button>
            <button
              type="button"
              aria-pressed={tab === "daily"}
              onClick={() => setTabChoice("daily")}
            >
              盘后日报
            </button>
          </div>
          {tab === "intraday" ? (
            <>
              {bell.error && (
                <p className="line-alert-notice-error" role="alert">
                  {bell.error}
                </p>
              )}
              {!summary && !bell.error && (
                <p>{bell.loading ? "正在读取盘中状态…" : "盘中状态待核验。"}</p>
              )}
              {summary && (
                <>
                  <small className="line-alert-notice-status">
                    {archive
                      ? `${archive.date} 留档 · ${archive.stock_count} 只 · ${archive.event_count} 条`
                      : `${summary.date} · 盘中曾确认 ${records} 只 · 留档未读 ${unread} 只`}
                    <br />
                    盘中监控{summary.monitor_enabled ? "已开启" : "未开启"} ·
                    核心采样
                    {summary.core_sampling_enabled ? "已开启" : "未开启"}
                  </small>
                  {batch && !archive && (
                    <small className="line-alert-notice-status">
                      {batch.slot_key} 档 · 当前确认 {summary.stock_total} 只 ·{" "}
                      {batch.status === "running" || batch.status === "queued"
                        ? "采样待完成"
                        : batch.valid_count
                          ? `${batch.valid_count} 只有效报价`
                          : batch.reason || "本档无有效报价"}
                    </small>
                  )}
                  {summary.core_health.attention && (
                    <small>{summary.core_health.label}</small>
                  )}
                  <div className="line-alert-notice-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => openRecords(archive?.date ?? summary.date)}
                    >
                      查看当日全部提醒
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!!archive || !unread || reading}
                      onClick={() =>
                        markRead({
                          scope: "all_day_records",
                          date: summary.date,
                        })
                      }
                    >
                      全部标已读
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      aria-pressed={notifications.toastEnabled}
                      onClick={notifications.toggleToast}
                    >
                      页内提示
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      aria-pressed={notifications.soundEnabled}
                      onClick={notifications.toggleSound}
                    >
                      声音提示
                    </button>
                  </div>
                  {notifications.soundError && (
                    <small role="status">{notifications.soundError}</small>
                  )}
                  {readNotice && <small role="status">{readNotice}</small>}
                  {archive ? (
                    <ul
                      className="line-alert-notice-stock-list"
                      aria-label="最近交易日提醒留档"
                      tabIndex={0}
                    >
                      {archive.stocks.map((stock) => (
                        <li key={stock.instrument_id}>
                          <div className="line-alert-stock-heading">
                            <button
                              type="button"
                              className="line-alert-stock-link"
                              onClick={() =>
                                openRecords(archive.date, stock.instrument_id)
                              }
                            >
                              <strong>
                                {stock.name || stock.instrument_id}
                              </strong>
                              <small>{stock.code}</small>
                            </button>
                            <small>{stock.event_count} 条</small>
                          </div>
                          <div className="line-alert-stock-sources">
                            {stock.types.map((type) => (
                              <span key={type}>{type}</span>
                            ))}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : summary.stock_items.length ? (
                    <ul
                      className="line-alert-notice-stock-list"
                      aria-label="当日盘中确认留档"
                      tabIndex={0}
                    >
                      {summary.stock_items.map((stock) => (
                        <li key={stock.instrument_id}>
                          <div className="line-alert-stock-heading">
                            <button
                              type="button"
                              className="line-alert-stock-link"
                              onClick={() => openStock(stock, summary.date)}
                            >
                              <strong>
                                {stock.name || stock.instrument_id}
                              </strong>{" "}
                              <small>{stock.code}</small>
                            </button>
                            {(Object.keys(stock.ack_tokens.monitor_events)
                              .length > 0 ||
                              stock.ack_tokens.core_event_ids.length > 0) && (
                              <button
                                type="button"
                                className="btn small"
                                aria-label={`${stock.name || stock.code}标已读`}
                                disabled={reading}
                                onClick={() => markRead(stock.ack_tokens)}
                              >
                                标已读
                              </button>
                            )}
                          </div>
                          <div className="line-alert-stock-sources">
                            {stock.sources.map((source) => (
                              <span key={source}>{sources[source]}</span>
                            ))}
                          </div>
                          <ul className="line-alert-stock-signals">
                            {stock.signals.map((signal) => (
                              <li
                                key={`${signal.source}:${signal.event_id}`}
                                title={signal.detail}
                              >
                                {signal.unread && (
                                  <span
                                    className="line-alert-stock-unread"
                                    aria-label="未读"
                                  />
                                )}
                                <span>{signal.label}</span>{" "}
                                <small>{time.format(signal.at_ms)}</small>
                                {signal.signal_status && (
                                  <small
                                    className={`line-alert-signal-status is-${signal.signal_status}`}
                                  >
                                    {signalStatuses[signal.signal_status]}
                                  </small>
                                )}
                                {signal.signal_status_reason && (
                                  <small>
                                    {" "}
                                    · {signal.signal_status_reason}
                                  </small>
                                )}
                                {!!signal.evidence_sources?.length && (
                                  <div>
                                    <small>
                                      {signal.detail} ·{" "}
                                      {signal.evidence_sources
                                        .map((proof) => proof.label)
                                        .join("、")}
                                    </small>
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>
                      {batch?.valid_count
                        ? "已有有效采样，当前没有达到确认门槛的股票。"
                        : batch && !["queued", "running"].includes(batch.status)
                          ? "当日尚无可核验的盘中报价。"
                          : summary.monitor_enabled
                            ? "等待当日有效盘中采样。"
                            : "当日无盘中监控确认记录。"}
                    </p>
                  )}
                  {!archive && records > summary.stock_items.length && (
                    <small>
                      展示 {summary.stock_items.length} 只，未读优先。
                    </small>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              {daily.error && (
                <p className="line-alert-notice-error" role="alert">
                  {daily.error}
                </p>
              )}
              {dailySummary ? (
                <>
                  <small className="line-alert-notice-status">
                    业务日 {dailySummary.business_date} · 提醒涉及{" "}
                    {dailySummary.stock_total} 只
                  </small>
                  {dailySummary.tracking_digest && (
                    <button
                      type="button"
                      className="line-alert-tracking-digest"
                      onClick={() => {
                        setOpen(false);
                        onNavigate("tracking");
                      }}
                    >
                      <strong>策略跟踪池今日变化</strong>
                      <small>
                        进入破位观察{" "}
                        {
                          dailySummary.tracking_digest
                            .entered_level_watch_stocks
                        }{" "}
                        只 · 压力震荡{" "}
                        {
                          dailySummary.tracking_digest
                            .entered_resistance_watch_stocks
                        }{" "}
                        只 · 收回正常{" "}
                        {dailySummary.tracking_digest.recovered_normal_stocks}{" "}
                        只
                      </small>
                    </button>
                  )}
                  {dailySummary.stock_items.length ? (
                    <ul
                      className="line-alert-notice-stock-list"
                      aria-label="盘后提醒股票"
                      tabIndex={0}
                    >
                      {dailySummary.stock_items.map((stock) => (
                        <li key={stock.instrument_id}>
                          <strong>
                            {stock.name || stock.instrument_id}{" "}
                            <small>{stock.code}</small>
                          </strong>
                          <ul className="line-alert-stock-signals">
                            {stock.rules.map(({ source_kind, rule, title }) => (
                              <li
                                key={JSON.stringify([source_kind, rule, title])}
                              >
                                <span className="line-alert-source">
                                  {dailySources[source_kind]}
                                </span>{" "}
                                {title}
                              </li>
                            ))}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>该业务日暂无盘后提醒。</p>
                  )}
                  {dailySummary.stock_total >
                    dailySummary.stock_items.length && (
                    <small>
                      展示最近 {dailySummary.stock_items.length} 只。
                    </small>
                  )}
                </>
              ) : (
                !daily.error && (
                  <p>
                    {daily.loading
                      ? "正在读取盘后日报…"
                      : "暂无可核验的盘后日报。"}
                  </p>
                )
              )}
              <div className="line-alert-notice-actions">
                <button
                  type="button"
                  className="btn primary small"
                  onClick={openDaily}
                >
                  查看今日提醒
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
  return desk?.bellHost ? createPortal(notice, desk.bellHost) : notice;
}
