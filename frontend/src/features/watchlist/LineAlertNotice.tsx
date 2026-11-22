import { useEffect, useRef, useState } from "react";
import { BellRing, X } from "lucide-react";
import { list, useApi, usePageActive } from "../../lib/api";
import type { Row } from "../../lib/api";
import { useToast } from "../../components/UI";
import {
  AUTOMATIC_PRICE_ALERTS_CHANGED,
  LINE_ALERT_CHECK_FINISHED,
} from "../../lib/workbenchEvents";
import {
  LINE_ALERTS_OPEN,
  currentLineAlertSummary,
} from "./lineAlertNotification";
import { lineAlertSource, lineAlertView } from "./lineAlertPresentation";
import { MonitorTypeBadge } from "../monitor/MonitorTypeControls";
import { useCoreAlertNotifier } from "../core-observation/useCoreAlertNotifier";
import {
  CoreAlertPanel,
  openCoreAlert,
} from "../core-observation/CoreAlertFeed";
import { MONITOR_EVENTS_OPEN } from "../monitor/monitorTypes";
import "./LineAlertNotice.css";

export function currentIntradayNoticeSummary(
  value: Row | null,
  today?: string,
): Row | null {
  const serverClock = value?.server_now_ms;
  const serverStamp =
    typeof serverClock === "number" &&
    Number.isSafeInteger(serverClock) &&
    serverClock > 0
      ? new Date(serverClock)
      : null;
  const serverDay =
    serverStamp && Number.isFinite(serverStamp.valueOf())
      ? serverStamp.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })
      : undefined;
  const expectedDay = serverDay || today;
  const dayTime = expectedDay
    ? Date.parse(`${expectedDay}T00:00:00Z`)
    : Number.NaN;
  if (
    !value ||
    (Object.hasOwn(value, "server_now_ms") && !serverDay) ||
    !expectedDay ||
    (serverDay && today && serverDay < today) ||
    value.date !== expectedDay ||
    !/^\d{4}-\d{2}-\d{2}$/.test(expectedDay) ||
    !Number.isFinite(dayTime) ||
    new Date(dayTime).toISOString().slice(0, 10) !== expectedDay ||
    typeof value.enabled !== "boolean" ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    !Number.isSafeInteger(value.unread_count) ||
    value.unread_count < 0 ||
    value.unread_count > value.total ||
    !Array.isArray(value.items) ||
    value.items.length > 5 ||
    value.items.length > value.total ||
    value.items.some(
      (event: Row) =>
        !event ||
        typeof event.event_id !== "string" ||
        !event.event_id ||
        event.trade_date !== expectedDay ||
        typeof event.instrument_id !== "string" ||
        !event.instrument_id ||
        !Array.isArray(event.sources),
    )
  )
    return null;
  return value;
}

const stockGroupingFields = [
  "stock_total",
  "unread_stock_count",
  "stock_items",
];
const countValue = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const nonemptyText = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim();

// Group counts come from the whole same-day event set, never the five-row preview.
export function groupedIntradayNoticeSummary(value: Row | null): Row | null {
  if (
    !value ||
    !currentIntradayNoticeSummary(value, value.date) ||
    !countValue(value.stock_total) ||
    !countValue(value.unread_stock_count) ||
    value.stock_total > value.total ||
    value.unread_stock_count > value.stock_total ||
    value.unread_stock_count > value.unread_count ||
    (value.stock_total === 0) !== (value.total === 0) ||
    (value.unread_stock_count === 0) !== (value.unread_count === 0) ||
    !Array.isArray(value.stock_items) ||
    value.stock_items.length !== Math.min(5, value.stock_total)
  )
    return null;
  const ids = new Set<string>(),
    latestIds = new Set<string>();
  let eventTotal = 0,
    unreadTotal = 0,
    unreadStocks = 0,
    previousTime = Infinity;
  for (const stock of value.stock_items) {
    if (
      !stock ||
      !nonemptyText(stock.instrument_id) ||
      ids.has(stock.instrument_id) ||
      typeof stock.name !== "string" ||
      typeof stock.code !== "string" ||
      !nonemptyText(stock.latest_event_id) ||
      latestIds.has(stock.latest_event_id) ||
      !countValue(stock.event_count) ||
      stock.event_count < 1 ||
      !countValue(stock.unread_count) ||
      stock.unread_count > stock.event_count ||
      !Number.isSafeInteger(stock.last_seen_at_ms) ||
      stock.last_seen_at_ms <= 0 ||
      stock.last_seen_at_ms > previousTime ||
      !Number.isFinite(new Date(stock.last_seen_at_ms).valueOf()) ||
      new Date(stock.last_seen_at_ms).toLocaleDateString("sv-SE", {
        timeZone: "Asia/Shanghai",
      }) !== value.date ||
      (Object.hasOwn(stock, "trade_date") && stock.trade_date !== value.date) ||
      (typeof value.server_now_ms === "number" &&
        stock.last_seen_at_ms > value.server_now_ms + 5_000) ||
      !Array.isArray(stock.types) ||
      stock.types.length === 0
    )
      return null;
    const types = new Set<string>();
    let typeTotal = 0,
      typeUnread = 0;
    for (const item of stock.types) {
      if (
        !item ||
        !nonemptyText(item.type) ||
        types.has(item.type) ||
        !nonemptyText(item.title) ||
        !countValue(item.count) ||
        item.count < 1 ||
        !countValue(item.unread_count) ||
        item.unread_count > item.count
      )
        return null;
      types.add(item.type);
      typeTotal += item.count;
      typeUnread += item.unread_count;
    }
    if (typeTotal !== stock.event_count || typeUnread !== stock.unread_count)
      return null;
    if (
      value.items.some(
        (event: Row) =>
          event.event_id === stock.latest_event_id &&
          event.instrument_id !== stock.instrument_id,
      )
    )
      return null;
    ids.add(stock.instrument_id);
    latestIds.add(stock.latest_event_id);
    eventTotal += stock.event_count;
    unreadTotal += stock.unread_count;
    unreadStocks += stock.unread_count > 0 ? 1 : 0;
    previousTime = stock.last_seen_at_ms;
  }
  const remainingStocks = value.stock_total - value.stock_items.length;
  if (
    !Number.isSafeInteger(eventTotal) ||
    !Number.isSafeInteger(unreadTotal) ||
    eventTotal + remainingStocks > value.total ||
    unreadTotal > value.unread_count ||
    value.unread_count - unreadTotal > value.total - eventTotal ||
    unreadStocks > value.unread_stock_count ||
    value.unread_stock_count - unreadStocks >
      value.unread_count - unreadTotal ||
    (value.unread_stock_count === unreadStocks) !==
      (value.unread_count === unreadTotal) ||
    unreadStocks + remainingStocks < value.unread_stock_count ||
    (remainingStocks === 0 &&
      (eventTotal !== value.total || unreadTotal !== value.unread_count))
  )
    return null;
  return value;
}

export const intradayNoticeTime = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";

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
  const [tabChoice, setTabChoice] = useState<
    "core" | "intraday" | "daily" | null
  >(null);
  const [eventScope, setEventScope] = useState<"strength" | "all">("strength");
  const [visible, setVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState === "visible",
  );
  const [arrivalId, setArrivalId] = useState(0);
  const [arrivalAccent, setArrivalAccent] = useState(false);
  const accentedArrival = useRef(0);
  const active = usePageActive();
  const toast = useToast();
  const coreAlerts = useCoreAlertNotifier(today);
  const coreUnread = coreAlerts.summary?.unread_count || 0;
  const seen = useRef({
    scope: eventScope,
    date: "",
    ids: new Set<string>(),
    needsBaseline: true,
    lastSummary: null as Row | null,
    pausedSummary: null as Row | null,
  });
  const root = useRef<HTMLDivElement>(null);
  const result = useApi<Row>("/watchlist/line-alerts/summary", [businessDate]);
  const intraday = useApi<Row>(
    active && visible
      ? `/intraday-monitor/summary${eventScope === "strength" ? "?type=strength" : ""}`
      : null,
    [today],
  );
  useEffect(() => {
    const visibility = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);
  useEffect(() => {
    if (!active || !visible) return;
    const refresh = () => {
      if (document.visibilityState === "visible") intraday.reload();
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("intraday-monitor-changed", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("intraday-monitor-changed", refresh);
    };
  }, [active, visible, intraday.reload]);
  useEffect(() => {
    const refresh = () => result.reload();
    window.addEventListener(LINE_ALERT_CHECK_FINISHED, refresh);
    window.addEventListener("chart-annotations-changed", refresh);
    window.addEventListener(AUTOMATIC_PRICE_ALERTS_CHANGED, refresh);
    return () => {
      window.removeEventListener(LINE_ALERT_CHECK_FINISHED, refresh);
      window.removeEventListener("chart-annotations-changed", refresh);
      window.removeEventListener(AUTOMATIC_PRICE_ALERTS_CHANGED, refresh);
    };
  }, [result.reload]);
  useEffect(() => {
    if (!open) return;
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
  }, [open]);
  const goToToday = () => {
    setOpen(false);
    onNavigate("watchlist");
    window.location.hash = "watchlist?alerts=today";
    window.dispatchEvent(new Event(LINE_ALERTS_OPEN));
  };
  const summary = currentLineAlertSummary(result.data, businessDate);
  const scopedSummary =
    (intraday.data?.type ?? null) ===
    (eventScope === "strength" ? "strength" : null)
      ? intraday.data
      : null;
  const liveSummary = currentIntradayNoticeSummary(scopedSummary, today);
  const scopeLabel = eventScope === "strength" ? "走强提醒" : "全部提醒";
  const liveReady = !!liveSummary && !intraday.error;
  const stockSummary = groupedIntradayNoticeSummary(liveSummary);
  const stockGroupingPending =
    !!liveSummary &&
    !stockSummary &&
    stockGroupingFields.some((field) => Object.hasOwn(liveSummary, field));
  const liveCount =
    stockSummary?.unread_stock_count ?? liveSummary?.unread_count;
  const liveUnit = stockSummary ? "只" : "条";
  useEffect(() => {
    const state = seen.current;
    if (state.scope !== eventScope) {
      state.scope = eventScope;
      state.needsBaseline = true;
      state.ids = new Set<string>();
      state.pausedSummary = null;
    }
    if (!active || !visible || document.visibilityState !== "visible") {
      state.needsBaseline = true;
      state.pausedSummary = state.lastSummary;
      return;
    }
    if (!liveReady || !liveSummary) return;
    if (state.needsBaseline && liveSummary === state.pausedSummary) return;
    const identifiers: string[] = liveSummary.items.map(
      (event: Row) => event.event_id,
    );
    if (state.needsBaseline || state.date !== liveSummary.date) {
      if (state.date !== liveSummary.date) state.ids = new Set<string>();
      state.date = liveSummary.date;
      identifiers.forEach((id) => state.ids.add(id));
      state.needsBaseline = false;
      state.pausedSummary = null;
      state.lastSummary = liveSummary;
      return;
    }
    const fresh = identifiers.filter((id) => !state.ids.has(id));
    identifiers.forEach((id) => state.ids.add(id));
    state.lastSummary = liveSummary;
    if (fresh.length) {
      setArrivalId((value) => value + 1);
      toast(`新增盘中提醒 ${fresh.length} 条，点击铃铛查看。`);
    }
  }, [active, visible, liveReady, liveSummary, eventScope, toast]);
  const hasLiveUnread = liveReady && liveSummary.unread_count > 0;
  const hasUnread = hasLiveUnread || coreUnread > 0;
  useEffect(() => {
    if (coreAlerts.arrival) setArrivalId((value) => value + 1);
  }, [coreAlerts.arrival]);
  const canAnimate = hasUnread && !open && active && visible;
  useEffect(() => {
    if (!canAnimate) {
      accentedArrival.current = arrivalId;
      setArrivalAccent(false);
      return;
    }
    if (accentedArrival.current === arrivalId) return;
    accentedArrival.current = arrivalId;
    setArrivalAccent(true);
    const timeout = window.setTimeout(() => setArrivalAccent(false), 6_000);
    return () => window.clearTimeout(timeout);
  }, [arrivalId, canAnimate]);
  const tab =
    tabChoice ||
    (coreUnread > 0 || coreAlerts.summary?.health?.attention
      ? "core"
      : hasLiveUnread || liveSummary?.enabled
        ? "intraday"
        : "daily");
  const total = summary?.total;
  const liveLabel = intraday.error
    ? "盘中未读读取失败"
    : !liveSummary
      ? "盘中未读状态待确认"
      : `盘中未读 ${liveCount} ${liveUnit}（${liveSummary.date} · ${liveSummary.enabled ? "已开启" : "未开启"}）· ${scopeLabel}${stockGroupingPending ? "；股票分组待核验，暂按原始事件条数" : ""}`;
  const dailyLabel = result.error
    ? "盘后提醒读取失败"
    : !summary
      ? "盘后提醒状态待确认"
      : `盘后行情提醒 ${total} 条（业务日 ${summary.business_date}）`;
  const coreLabel = coreAlerts.error
    ? "核心提醒读取失败"
    : coreAlerts.summary
      ? `核心观察未读 ${coreUnread} 条（${coreAlerts.summary.date}）`
      : "核心提醒状态待确认";
  const noticeLabel = `${coreLabel}${coreAlerts.summary?.health?.label ? ` · ${coreAlerts.summary.health.label}` : ""}；${liveLabel}；${dailyLabel}`;
  const primaryCount =
    coreUnread > 0
      ? coreUnread + (liveReady ? liveSummary.unread_count : 0)
      : liveReady
        ? hasUnread || liveSummary.enabled
          ? liveCount
          : total
        : undefined;
  const primaryUnit =
    coreUnread > 0
      ? "条"
      : liveReady && (hasUnread || liveSummary.enabled)
        ? liveUnit
        : "条";
  const badgeError =
    coreUnread > 0
      ? false
      : !!intraday.error ||
        (!hasUnread && liveReady && !liveSummary.enabled && !!result.error);
  const badgePending =
    coreUnread > 0
      ? false
      : !liveReady || (!hasUnread && !liveSummary.enabled && !summary);
  const badge = badgeError
    ? "!"
    : badgePending
      ? intraday.loading || result.loading
        ? "…"
        : "?"
      : primaryCount > 0
        ? `${primaryCount > 99 ? "99+" : primaryCount}${primaryUnit}`
        : null;
  return (
    <div className="line-alert-notice" ref={root}>
      <button
        className={`icon-btn line-alert-notice-trigger${hasUnread ? " has-unread" : !badgeError && !badgePending && primaryCount > 0 ? " has-daily" : ""}${canAnimate ? " can-animate" : ""}${canAnimate && arrivalAccent ? " has-new-arrival" : ""}`}
        onClick={() => {
          setOpen(!open);
          if (!open) {
            result.reload();
            coreAlerts.reload();
            if (active && visible) intraday.reload();
          }
        }}
        aria-label={noticeLabel}
        aria-expanded={open}
        aria-controls="today-line-alerts-popover"
        title={noticeLabel}
      >
        <span
          className="line-alert-notice-icon"
          key={arrivalId}
          aria-hidden="true"
        >
          <BellRing size={20} />
        </span>
        {hasUnread ? (
          <span className="line-alert-notice-label" aria-hidden="true">
            未读
          </span>
        ) : !badgeError && !badgePending && primaryCount > 0 ? (
          <span className="line-alert-notice-label" aria-hidden="true">
            盘后
          </span>
        ) : null}
        {badge !== null && (
          <b
            className={`line-alert-notice-badge${badgeError ? " is-error" : badgePending ? " is-pending" : hasUnread ? " is-unread" : " is-daily"}`}
            aria-live="polite"
          >
            {badge}
          </b>
        )}
      </button>
      {open && (
        <section
          id="today-line-alerts-popover"
          className="line-alert-notice-popover"
          aria-label="核心观察、盘中与盘后行情提醒"
        >
          <header>
            <strong>
              行情提醒
              <small>
                盘中 {liveSummary?.date || today || "日期待确认"} · 盘后{" "}
                {summary?.business_date || "业务日待确认"}
              </small>
            </strong>
            <button
              className="icon-btn"
              aria-label="关闭提醒预览"
              onClick={() => setOpen(false)}
            >
              <X size={16} />
            </button>
          </header>
          <div
            className="line-alert-notice-tabs"
            role="tablist"
            aria-label="提醒时段"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "core"}
              onClick={() => setTabChoice("core")}
            >
              核心观察{" "}
              <small>{coreAlerts.summary ? coreUnread : "—"} 条未读</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "intraday"}
              onClick={() => setTabChoice("intraday")}
            >
              盘中{" "}
              <small>{liveReady ? `${liveCount} ${liveUnit}` : "—"} 未读</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "daily"}
              onClick={() => setTabChoice("daily")}
            >
              盘后 <small>{summary && !result.error ? total : "—"} 条</small>
            </button>
          </div>
          {tab === "core" ? (
            <CoreAlertPanel
              summary={coreAlerts.summary}
              error={coreAlerts.error}
              loading={coreAlerts.loading}
              onReload={coreAlerts.reload}
              onOpen={(event) => {
                setOpen(false);
                openCoreAlert(event, onNavigate);
              }}
              sound={{
                enabled: coreAlerts.soundEnabled,
                error: coreAlerts.soundError,
                toggle: coreAlerts.toggleSound,
              }}
            />
          ) : tab === "intraday" ? (
            <>
              <div
                className="line-alert-notice-tabs"
                role="group"
                aria-label="盘中提醒范围"
              >
                {(
                  [
                    ["strength", "走强提醒"],
                    ["all", "全部提醒"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={eventScope === key}
                    onClick={() => setEventScope(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p>
                {liveReady
                  ? `${scopeLabel} · ${liveSummary.enabled ? "监控已开启" : "监控未开启"} · ${stockSummary ? `今日涉及 ${stockSummary.stock_total} 只股票，未读 ${stockSummary.unread_stock_count} 只；` : ""}原始事件 ${liveSummary.total} 条，未读 ${liveSummary.unread_count} 条。`
                  : "盘中摘要尚未核验，当前未读数量未知。"}
              </p>
              {liveReady && stockGroupingPending && (
                <p className="line-alert-notice-group-pending" role="status">
                  股票分组待核验，暂按原始事件条数展示，不据近期摘要推算股票数。
                </p>
              )}
              {intraday.error ? (
                <p className="line-alert-notice-error">
                  盘中提醒暂未读取，请稍后重新打开；盘后结果单独保留。
                </p>
              ) : !liveSummary && intraday.loading ? (
                <p>正在读取盘中提醒…</p>
              ) : !liveSummary ? (
                <p>尚无当前日期的有效盘中摘要，请重新读取。</p>
              ) : liveSummary.total === 0 ? (
                <p>
                  {liveSummary.enabled
                    ? "今天还没有已保存的盘中提醒；请结合采样状态查看。"
                    : "盘中监控尚未开启，可在盘中监控页设置。"}
                </p>
              ) : stockSummary ? (
                <ul
                  className="line-alert-notice-scroll line-alert-notice-stock-list"
                  aria-label="近期盘中提醒股票，可在列表内滚动"
                  tabIndex={0}
                >
                  {stockSummary.stock_items.map((stock: Row) => (
                    <li key={stock.instrument_id}>
                      <div className="line-alert-stock-heading">
                        <strong>
                          {stock.name || stock.code || stock.instrument_id}
                          <small>{stock.code}</small>
                        </strong>
                        <span>
                          {stock.unread_count > 0
                            ? `${stock.unread_count} 条未读`
                            : "已读"}
                        </span>
                      </div>
                      <small>
                        今日出现 {stock.event_count} 条 · 未读{" "}
                        {stock.unread_count} 条 · 最近记录{" "}
                        {intradayNoticeTime(stock.last_seen_at_ms)}
                      </small>
                      <div className="line-alert-stock-types">
                        {stock.types.map((item: Row) => (
                          <div key={item.type}>
                            <MonitorTypeBadge
                              domain="event"
                              value={item.type}
                              label={item.title}
                            />
                            <small>
                              {item.count} 条 · 未读 {item.unread_count} 条
                            </small>
                          </div>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : liveSummary.items.length === 0 ? (
                <p>数量已读取，近期提醒明细尚未返回。</p>
              ) : (
                <ul
                  className="line-alert-notice-scroll line-alert-notice-intraday-list"
                  aria-label="近期盘中提醒，可在列表内滚动"
                  tabIndex={0}
                >
                  {liveSummary.items.map((event: Row) => (
                    <li key={event.event_id}>
                      <div>
                        <strong
                          title={`${event.name || event.code || event.instrument_id} ${event.code || ""}`}
                        >
                          {event.name || event.code || event.instrument_id}
                          <small>{event.code}</small>
                        </strong>
                        <MonitorTypeBadge
                          domain="event"
                          value={event.type}
                          label={event.title || "盘中提醒"}
                        />
                      </div>
                      <small
                        title={`首次采样 ${intradayNoticeTime(event.first_seen_at_ms)} · 最近采样 ${intradayNoticeTime(event.last_seen_at_ms)} · ${event.sources.length} 项依据`}
                      >
                        首次采样 {intradayNoticeTime(event.first_seen_at_ms)} ·
                        最近采样 {intradayNoticeTime(event.last_seen_at_ms)} ·{" "}
                        {event.sources.length} 项依据
                      </small>
                    </li>
                  ))}
                </ul>
              )}
              <div className="line-alert-notice-actions">
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => {
                    setOpen(false);
                    const params = new URLSearchParams(window.location.search);
                    params.set("monitor_view", "events");
                    params.set("monitor_type", eventScope);
                    window.history.replaceState(
                      null,
                      "",
                      `${window.location.pathname}?${params}#monitor`,
                    );
                    onNavigate("monitor");
                    window.dispatchEvent(
                      new CustomEvent(MONITOR_EVENTS_OPEN, {
                        detail: { type: eventScope },
                      }),
                    );
                  }}
                >
                  查看盘中监控
                </button>
              </div>
              {liveReady &&
                (stockSummary
                  ? stockSummary.stock_items.length
                  : liveSummary.items.length) > 0 && (
                  <small className="line-alert-notice-range">
                    {stockSummary
                      ? `最近 ${stockSummary.stock_items.length} 只股票 · 今日出现的提醒类型，不代表当前状态 · `
                      : `最近 ${liveSummary.items.length} 条事件摘要 · `}
                    列表内滚动，全部记录见监控页。
                  </small>
                )}
              <small>
                {liveReady
                  ? liveSummary.notice ||
                    "每10分钟采样，与盘后收盘确认分别保存。"
                  : "仅展示服务端当前日期的有效摘要，不用旧记录填零。"}
              </small>
            </>
          ) : (
            <>
              <p>
                按最新已发布业务日统计，不是电脑日期。共 {total ?? "—"} 条。
              </p>
              {result.error ? (
                <p className="line-alert-notice-error">
                  提醒暂未读取，可稍后重新打开。上方如有旧数量，仅为上次结果。
                </p>
              ) : !summary && result.loading ? (
                <p>正在读取提醒…</p>
              ) : !summary ? (
                <p>尚无当前业务日的提醒摘要；行情发布后可重新查看。</p>
              ) : total === 0 ? (
                <p>今日暂无已确认的行情提醒。</p>
              ) : (
                <ul
                  className="line-alert-notice-scroll"
                  aria-label="近期盘后提醒，可在列表内滚动"
                  tabIndex={0}
                >
                  {list(summary).map((event) => (
                    <li key={event.event_id}>
                      <span>
                        {event.name || event.code}
                        <small>
                          {event.code} · {lineAlertSource(event)}
                        </small>
                      </span>
                      <b className={lineAlertView(event).tone}>
                        {lineAlertView(event).title}
                      </b>
                    </li>
                  ))}
                </ul>
              )}
              <div className="line-alert-notice-actions">
                <button className="btn primary small" onClick={goToToday}>
                  查看今日提醒
                </button>
              </div>
              <small>仅显示已核验记录；历史补录按实际事件日归档。</small>
            </>
          )}
        </section>
      )}
    </div>
  );
}
