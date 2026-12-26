import DeskMonitor from "../desk/DeskMonitor";
import { inDesk } from "../desk/navigation";
import { monitorRouteParams, monitorHash } from "./monitorRoute";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BellRing,
  CheckCheck,
  RefreshCw,
  Save,
  Search,
} from "lucide-react";
import { api, useApi, usePageActive } from "../../lib/api";
import type { Row } from "../../lib/api";
import {
  Badge,
  Empty,
  ErrorBox,
  Loading,
  Modal,
  Panel,
  Spinner,
  Stat,
  Table,
  Warning,
} from "../../components/UI";
import DatePicker from "../../components/DatePicker";
import { num, percent, tone } from "../../lib/format";
import { createStockNavigation } from "../../components/stockNavigation";
import type { StockNavigation } from "../../components/stockNavigation";
import IntradayMonitorHeat from "./IntradayMonitorHeat";
import {
  MONITOR_BELL_READ,
  MONITOR_EVENTS_OPEN,
  MONITOR_SETUPS,
  MONITOR_SETUP_MODES,
  matchesMonitorEventType,
  monitorEventFilter,
  monitorType,
  monitorTypeKey,
  monitorVolumePace,
} from "./monitorTypes";
import { useMonitorRefresh } from "./useMonitorRefresh";
import {
  MonitorSetupFilter,
  MonitorTypeBadge,
  MonitorTypeFilter,
} from "./MonitorTypeControls";
import MonitorEventGroups from "./MonitorEventGroups";
import MonitorEventTopicSummary, {
  isMonitorTradingAttribute,
} from "./MonitorEventTopicSummary";
import {
  MonitorSignalPrice,
  MonitorTodayChange,
  monitorChangeValue,
  monitorTodayChangeColumn,
} from "./MonitorTodayChange";
import { MonitorCloseBoard, monitorCloseColumn } from "./MonitorCloseFacts";
import MonitorTopicSearch from "./MonitorTopicSearch";
import type { MonitorTopicOption } from "./MonitorTopicSearch";
import type { HeatGroup } from "./monitorHeat";
import "./IntradayMonitor.css";

const PATH = "/intraday-monitor";
const READ_BATCH_SIZE = 200;
function readableMonitorEvents(rows: Row[]) {
  return rows.filter(
    (event) =>
      event.unread === true &&
      typeof event.event_id === "string" &&
      Boolean(event.event_id) &&
      Number.isSafeInteger(event.last_seen_at_ms) &&
      event.last_seen_at_ms > 0,
  );
}
const originLabels: Record<string, string> = {
  tracking: "策略跟踪",
  watchlist: "自选",
  manual_lines: "手动画线",
  gainers_30d: "30日涨幅榜前1000",
};
const scopeKeys = Object.keys(originLabels);
const displayOrigins: Record<string, string> = {
  ...originLabels,
  core_plan: "旧版当日计划",
};
const eventOriginLabels: Record<string, string> = {
  ...displayOrigins,
  unknown: "来源待核验",
};
const boardLabels: Record<string, string> = {
  main: "主板",
  chinext: "创业板",
  star: "科创板",
  beijing: "北交所",
};
const monitorBoard = (row: Row) =>
  row.board === "bse" ? "beijing" : row.board;
const metricLabels: Record<string, string> = {
  change_pct: "今日涨幅",
  sampled_change_pct: "盘中采样涨幅",
  change_30d_pct: "近30交易日涨幅",
  return_ytd_pct: "年内涨幅",
  limit_up_30d: "近30交易日涨停次数",
  limit_up_1y: "近一年涨停次数",
  limit_up_ytd: "年内涨停次数",
  sessions_since_limit_up: "距最近涨停交易日",
  last_limit_up_date: "最近确认涨停日期",
};
export type MonitorListFilters = {
  topicQuery: string;
  topicId?: string;
  topicName?: string;
  topicScope?: { topic_id: string; name: string }[];
  board: string;
  metric: string;
  min: string;
  max: string;
  unknown: string;
};
const emptyFilters: MonitorListFilters = {
  topicQuery: "",
  topicId: "",
  topicName: "",
  topicScope: [],
  board: "all",
  metric: "change_pct",
  min: "",
  max: "",
  unknown: "range",
};
const statusLabels: Record<string, string> = {
  disabled: "未开启",
  waiting: "等待采样",
  ready: "监控就绪",
  delayed: "采样延迟",
  blocked: "暂不可采样",
};
const batchLabels: Record<string, string> = {
  queued: "排队中",
  running: "采集中",
  succeeded: "已完成",
  completed: "已完成",
  partial: "部分完成",
  failed: "未完成",
  skipped: "已跳过",
};
const stockStates = ["ready", "no_level", "unknown", "pending"];

export function monitorSettingsValue(value?: Row | null): Row | null {
  const modes =
    value?.setup_modes === undefined ? MONITOR_SETUP_MODES : value.setup_modes;
  return value &&
    typeof value.enabled === "boolean" &&
    Number.isInteger(value.revision) &&
    value.revision >= 0 &&
    value.interval_minutes === 10 &&
    value.scopes &&
    scopeKeys.every((key) => typeof value.scopes[key] === "boolean") &&
    typeof value.manual_enabled === "boolean" &&
    typeof value.automatic_enabled === "boolean" &&
    typeof value.legacy_core_plan === "boolean" &&
    Array.isArray(modes) &&
    modes.every((mode) => MONITOR_SETUP_MODES.includes(mode)) &&
    new Set(modes).size === modes.length
    ? {
        ...value,
        scopes: { ...value.scopes },
        setup_modes: MONITOR_SETUP_MODES.filter((mode) => modes.includes(mode)),
      }
    : null;
}

export function confirmedMonitorSettings(
  request: Row,
  response?: Row | null,
): Row | null {
  const value = monitorSettingsValue(response);
  return value &&
    value.revision >= request.expected_revision &&
    [
      "enabled",
      "manual_enabled",
      "automatic_enabled",
      "legacy_core_plan",
    ].every((key) => value[key] === request[key]) &&
    MONITOR_SETUP_MODES.every(
      (mode) =>
        value.setup_modes.includes(mode) ===
        (request.setup_modes ?? MONITOR_SETUP_MODES).includes(mode),
    ) &&
    scopeKeys.every((key) => value.scopes[key] === request.scopes[key])
    ? value
    : null;
}

export function monitorTime(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
}

export function filterMonitorEvents(
  rows: Row[],
  query: string,
  phase: string,
  filters: Partial<MonitorListFilters> = {},
  topicDate?: string,
  eventType = "all",
  readFilter = "all",
): Row[] {
  return filterMonitorRows(
    rows,
    query,
    filters,
    topicDate,
    "today_change_pct",
  ).filter(
    (row) =>
      (phase === "all" || row.phase === phase) &&
      matchesMonitorEventScope(row, eventType, readFilter),
  );
}

function matchesMonitorEventScope(
  row: Row,
  eventType: string,
  readFilter: string,
) {
  return (
    matchesMonitorEventType(row.type, eventType, row.signal_status) &&
    (readFilter === "all" || row.unread === (readFilter === "unread"))
  );
}

function matchesMonitorStockState(row: Row, state: string) {
  return state === "all" || monitorTypeKey("stock", row.state) === state;
}

function pendingStockNotice(data: Row, day: string) {
  const status = data.status;
  const batch = data.last_batch?.trade_date === day ? data.last_batch : null;
  if (status?.state === "disabled")
    return { title: "盘中采样尚未开启", reason: status.reason };
  if (status?.state === "blocked")
    return {
      title: data.counts?.excluded > 0 ? "暂不可采样" : "采样来源未就绪",
      reason: status.reason,
    };
  if (batch?.status === "failed" || batch?.status === "skipped")
    return {
      title: "当前范围尚未取得采样",
      reason: batch.reason || status?.reason,
    };
  return {
    title: "当前范围尚未采样",
    reason: status?.reason || "等待有效时段的采样结果。",
  };
}

function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const stamp = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(stamp) &&
    new Date(stamp).toISOString().slice(0, 10) === value
  );
}

export function currentMonitorTopics(row: Row, topicDate?: string): Row[] {
  return validDay(topicDate) &&
    row.topic_date === topicDate &&
    Array.isArray(row.current_topics)
    ? row.current_topics.filter(
        (topic: Row) =>
          topic &&
          typeof topic.name === "string" &&
          typeof topic.topic_id === "string",
      )
    : [];
}

export function monitorFilterIssue(
  filters: Partial<MonitorListFilters>,
): string {
  if (filters.unknown === "only") return "";
  const lower = filters.min?.trim() || "",
    upper = filters.max?.trim() || "";
  if (!lower && !upper) return "";
  const date = filters.metric === "last_limit_up_date";
  if (
    [lower, upper].some(
      (value) =>
        value && (date ? !validDay(value) : !Number.isFinite(Number(value))),
    )
  )
    return date ? "请输入有效的涨停日期范围。" : "请输入有效的指标范围。";
  if (lower && upper && (date ? lower > upper : Number(lower) > Number(upper)))
    return "最小值不能高于最大值。";
  return "";
}

export function filterMonitorRows(
  rows: Row[],
  query: string,
  supplied: Partial<MonitorListFilters> = {},
  topicDate?: string,
  intradayField: "change_pct" | "today_change_pct" = "change_pct",
): Row[] {
  const filters = { ...emptyFilters, ...supplied };
  if (
    monitorFilterIssue(filters) ||
    !Object.hasOwn(metricLabels, filters.metric)
  )
    return [];
  const matchesStock = makeFuzzyMatcher(query);
  const topicQuery = filters.topicQuery.trim();
  const matchesTopic = makeFuzzyMatcher(topicQuery);
  const lower = filters.min.trim(),
    upper = filters.max.trim();
  const bounded = !!(lower || upper);
  return rows.filter((row) => {
    const board = monitorBoard(row);
    const wantedBoard = filters.board === "bse" ? "beijing" : filters.board;
    if (
      wantedBoard === "unknown"
        ? Object.hasOwn(boardLabels, board)
        : wantedBoard !== "all" && board !== wantedBoard
    )
      return false;
    if (
      filters.topicId &&
      !currentMonitorTopics(row, topicDate).some(
        (topic) => topic.topic_id === filters.topicId,
      )
    )
      return false;
    if (
      filters.topicScope?.some(
        (selected) =>
          !currentMonitorTopics(row, topicDate).some(
            (topic) => topic.topic_id === selected.topic_id,
          ),
      )
    )
      return false;
    if (
      topicQuery &&
      !currentMonitorTopics(row, topicDate).some((topic) =>
        matchesTopic(topic.name, topic.topic_id),
      )
    )
      return false;
    const value =
      filters.metric === "change_pct"
        ? monitorChangeValue(row, intradayField)
        : row[
            filters.metric === "sampled_change_pct"
              ? intradayField
              : filters.metric
          ];
    const date = filters.metric === "last_limit_up_date";
    const known = date
      ? validDay(value)
      : typeof value === "number" && Number.isFinite(value);
    if (filters.unknown === "only" && known) return false;
    if (
      !known &&
      filters.unknown !== "only" &&
      bounded &&
      filters.unknown !== "include"
    )
      return false;
    if (
      known &&
      filters.unknown !== "only" &&
      ((lower && (date ? value < lower : value < Number(lower))) ||
        (upper && (date ? value > upper : value > Number(upper))))
    )
      return false;
    return matchesStock(
      row.name,
      row.code,
      row.instrument_id,
      row.title,
      Array.isArray(row.sources)
        ? row.sources.map((source: Row) => source.label)
        : [],
      row.search_pinyin,
      row.search_initials,
    );
  });
}

function CurrentTopics({
  row,
  topicDate,
  onDetail,
}: {
  row: Row;
  topicDate?: string;
  onDetail: () => void;
}) {
  const topics = currentMonitorTopics(row, topicDate);
  const featuredTopics = topics.filter(
    (topic) => !isMonitorTradingAttribute(topic),
  );
  const industry = featuredTopics.find((topic) => topic.kind === "industry");
  const concept = featuredTopics.find((topic) => topic.kind === "concept");
  const summaryTopics = [
    industry,
    concept,
    ...featuredTopics.filter(
      (topic) => topic !== industry && topic !== concept,
    ),
  ]
    .filter((topic): topic is Row => !!topic)
    .slice(0, 2);
  return (
    <div className="intraday-monitor-topics">
      <div
        className="tags"
        title={topics.map((topic) => topic.name).join("、")}
      >
        {summaryTopics.map((topic) => (
          <Badge key={topic.topic_id}>
            {topic.kind === "industry"
              ? "行业 "
              : topic.kind === "concept"
                ? "概念 "
                : ""}
            {topic.name}
          </Badge>
        ))}
      </div>
      <div className="intraday-monitor-meta-line">
        <small>
          {topics.length
            ? `归属 ${validDay(row.topic_date) ? row.topic_date : "—"}`
            : "当前归属待核验"}
        </small>
        {topics.length > 0 && (
          <button className="intraday-monitor-detail-link" onClick={onDetail}>
            全部 {topics.length} 项
          </button>
        )}
      </div>
    </div>
  );
}

function MetricFacts({ row, onDetail }: { row: Row; onDetail: () => void }) {
  return (
    <div className="intraday-monitor-metrics">
      <span>
        <span className="muted">30日</span>{" "}
        <b className={tone(row.change_30d_pct)}>
          {percent(row.change_30d_pct)}
        </b>
        <span className="intraday-monitor-separator">·</span>
        <span className="muted">年内</span>{" "}
        <b className={tone(row.return_ytd_pct)}>
          {percent(row.return_ytd_pct)}
        </b>
      </span>
      <span className="intraday-monitor-meta-line">
        最近涨停{" "}
        <b
          title={
            validDay(row.last_limit_up_date)
              ? row.last_limit_up_date
              : "最近涨停日期未知"
          }
        >
          {validDay(row.last_limit_up_date)
            ? row.last_limit_up_date.slice(5)
            : "—"}
        </b>
        <span className="intraday-monitor-separator">·</span>
        年内 {num(row.limit_up_ytd, 0)} 次
        <button className="intraday-monitor-detail-link" onClick={onDetail}>
          详情
        </button>
      </span>
    </div>
  );
}

function sourceName(source: Row) {
  return source.source_kind === "manual" ||
    source.source_kind === "manual_line" ||
    source.source_kind === "manual_lines"
    ? "手动画线"
    : ["automatic", "automatic_zone", "automatic_level"].includes(
          source.source_kind,
        )
      ? "默认价位"
      : "价位依据";
}

function OpeningConfirmation({ evidence }: { evidence: Row }) {
  const first = evidence.opening_sample;
  if (
    first?.slot_key !== "09:30" ||
    !["first_quote_above_pressure", "below_to_above_pressure"].includes(
      evidence.opening_path,
    )
  ) {
    return null;
  }
  return (
    <span>
      {first.slot_key} 首档 {num(first.quote?.latest_price, 2)} 元{" · "}
      {evidence.previous_slot_key} 复核{" "}
      {num(evidence.previous_sample?.latest_price, 2)} 元{" · "}
      09:50 确认 {num(evidence.current_sample?.latest_price, 2)} 元
    </span>
  );
}

function Evidence({ event }: { event: Row }) {
  const sources: Row[] = Array.isArray(event.sources) ? event.sources : [];
  return (
    <div className="intraday-monitor-evidence">
      <p>
        <MonitorTypeBadge
          domain="event"
          value={event.type}
          label={event.title || "盘中提醒"}
        />{" "}
        ·{" "}
        {monitorVolumePace(event.volume_pace)
          ? "连续两档确认"
          : event.phase === "holding"
            ? "再次采样仍满足"
            : "首次观察"}
      </p>
      <p>
        采样价 {num(event.latest_price, 4)} · 盘中涨幅{" "}
        {percent(event.change_pct)}
      </p>
      <p>
        首次触发 {monitorTime(event.first_seen_at_ms)} · 确认时间{" "}
        {monitorTime(event.confirmed_at_ms)} · 最近观察{" "}
        {monitorTime(event.last_seen_at_ms)}
      </p>
      {sources.length ? (
        sources.map((source, index) => (
          <section key={`${source.rule_key || "source"}-${index}`}>
            <strong>
              <Badge>{sourceName(source)}</Badge>{" "}
              {source.label || "价位名称待核验"}
            </strong>
            <span>
              参考区间 {num(source.lower, 4)} ～ {num(source.upper, 4)}
            </span>
            <span>观察时间 {monitorTime(source.observed_at_ms)}</span>
            {source.confirmed_at_ms && (
              <span>再次满足时间 {monitorTime(source.confirmed_at_ms)}</span>
            )}
            <span>
              来源批次时间 {monitorTime(source.source_time_ms)} ·
              单股成交时间未知
            </span>
            {monitorVolumePace(source.evidence?.volume_pace) && (
              <span>
                {monitorVolumePace(source.evidence.volume_pace)} · 累计{" "}
                {num(source.evidence.cumulative_volume, 0)} 股 · 近5日均量{" "}
                {num(source.evidence.prev_5d_avg_volume, 0)} 股 · 日量占比{" "}
                {percent(
                  source.evidence.daily_volume_share == null
                    ? null
                    : source.evidence.daily_volume_share * 100,
                )}{" "}
                · 交易时段进度 {percent(source.evidence.elapsed_ratio * 100)}
              </span>
            )}
            {source.evidence?.rules_version === "intraday-monitor-rules-v3" && (
              <span>
                开盘 {num(source.evidence.open_price)} · 分时均价{" "}
                {num(source.evidence.vwap, 3)}
                {" · 距当日最高价 "}
                {percent(
                  source.evidence.upper_wick_ratio == null
                    ? null
                    : source.evidence.upper_wick_ratio * 100,
                )}
              </span>
            )}
            {source.evidence?.opening_path && (
              <OpeningConfirmation evidence={source.evidence} />
            )}
            {typeof source.evidence?.reason === "string" && (
              <p>{source.evidence.reason}</p>
            )}
          </section>
        ))
      ) : (
        <p>本条提醒的价位依据尚未完整返回，请重新读取。</p>
      )}
    </div>
  );
}

type MonitorDetail = {
  kind: "topics" | "metrics" | "evidence" | "state";
  row: Row;
  stockDay?: string;
};
const detailLabels = {
  topics: "当前行业与概念",
  metrics: "收益与涨停统计",
  evidence: "提醒依据与时间",
  state: "采样状态与说明",
};
function DetailContent({
  detail,
  topicDate,
}: {
  detail: MonitorDetail;
  topicDate?: string;
}) {
  const row = detail.row;
  if (detail.kind === "evidence") return <Evidence event={row} />;
  if (detail.kind === "topics")
    return (
      <>
        <p>
          当前归属日 {validDay(row.topic_date) ? row.topic_date : "待核验"}
          ，不代表提醒发生时的历史归属。
        </p>
        <div className="tags">
          {currentMonitorTopics(row, topicDate).map((topic) => (
            <Badge key={topic.topic_id}>{topic.name}</Badge>
          ))}
        </div>
        {!currentMonitorTopics(row, topicDate).length && (
          <p>当前归属待核验。</p>
        )}
      </>
    );
  if (detail.kind === "state")
    return (
      <>
        <p>{row.reason || "来源没有返回更多状态说明。"}</p>
        <p>最近采样 {monitorTime(row.last_observed_at_ms)}</p>
        <p>来源批次时间 {monitorTime(row.source_time_ms)} · 单股成交时间未知</p>
      </>
    );
  const explanations = Object.values(
    row.reasons || row.metrics_reasons || {},
  ).filter((reason): reason is string => typeof reason === "string");
  return (
    <>
      <p>
        近30交易日 {percent(row.change_30d_pct)} · 年内涨幅{" "}
        {percent(row.return_ytd_pct)}
      </p>
      <p>
        最近涨停{" "}
        {validDay(row.last_limit_up_date) ? row.last_limit_up_date : "—"} · 距今{" "}
        {num(row.sessions_since_limit_up, 0)} 个交易日
      </p>
      <p>
        涨停次数：近30交易日 {num(row.limit_up_30d, 0)} 次 · 近一年{" "}
        {num(row.limit_up_1y, 0)} 次 · 年内 {num(row.limit_up_ytd, 0)} 次
      </p>
      <p>指标日 {validDay(row.metrics_date) ? row.metrics_date : "待核验"}</p>
      {row.limit_up_1y_complete === false && (
        <p>
          近一年仅确认 {num(row.limit_up_1y_observed, 0)}{" "}
          次，来源未覆盖完整窗口，不能作为全年总数。
        </p>
      )}
      {row.coverage_unknown && <p>部分指标覆盖待核验，缺值保留未知。</p>}
      {explanations.map((reason, index) => (
        <p key={index}>{reason}</p>
      ))}
    </>
  );
}

function TableTime({ value }: { value: unknown }) {
  const full = monitorTime(value);
  const short =
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? new Date(value).toLocaleTimeString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
        })
      : "—";
  return (
    <span className="intraday-monitor-table-time" title={full}>
      {short}
    </span>
  );
}

const monitorViews = [
  ["events", "今日提醒"],
  ["stocks", "监控股票"],
  ["boards", "板况观察"],
  ["heat", "行业概念"],
  ["settings", "采集设置"],
] as const;

function initialMonitorView() {
  const value =
    typeof window === "undefined"
      ? null
      : monitorRouteParams(window.location.hash).get("view");
  if (typeof window !== "undefined" && inDesk()) {
    const params = monitorRouteParams(window.location.hash);
    if (
      value === "pressure" &&
      !["date", "type", "stock"].some((key) => params.has(key))
    )
      return "pressure" as const;
    if (params.size === 0) return "auto" as const;
  }
  return monitorViews.find(([key]) => key === value)?.[0] ?? "events";
}

function initialEventType() {
  const type =
    typeof window === "undefined"
      ? null
      : monitorRouteParams(window.location.hash).get("type");
  return type ? monitorEventFilter(type) : undefined;
}

function initialEventDate() {
  const date =
    typeof window === "undefined"
      ? null
      : monitorRouteParams(window.location.hash).get("date");
  return validDay(date) ? date : "";
}

function useMonitorWorkspace({
  ordinaryVisit = 0,
  onStock,
  onSector,
}: {
  ordinaryVisit?: number;
  onStock: (id: string, navigation?: StockNavigation) => void;
  onSector: (group: HeatGroup, asOf: string) => void;
}) {
  const active = usePageActive();
  const [view, setView] = useState(initialMonitorView);
  const appliedHash = useRef<string | null>(null);
  const lastVisit = useRef(ordinaryVisit);
  const needsStocks = ["stocks", "boards", "heat"].includes(view);
  const overview = useApi<Row>(
    `${PATH}?view=${needsStocks ? "observation" : "summary"}`,
  );
  const data = overview.data;
  const needsEvents = view === "events" || view === "heat";
  const day = validDay(data?.date) ? data.date : "";
  const defaultEventsDay =
    validDay(data?.default_event_date) && data.default_event_date <= day
      ? data.default_event_date
      : day;
  // A fresh menu visit can open the current watch. Explicit event, bell
  // and retained history links keep their original targets and filters.
  useEffect(() => {
    if (active && data && view === "auto")
      setView(
        data.settings?.enabled === true &&
          data.in_trading_session === true &&
          day &&
          defaultEventsDay === day
          ? "pressure"
          : "events",
      );
  }, [active, data, view, day, defaultEventsDay]);
  const [eventDate, setEventDate] = useState(initialEventDate);
  const selectedEventDate = eventDate && eventDate <= day ? eventDate : "";
  const eventsDay =
    view === "events"
      ? selectedEventDate || defaultEventsDay
      : defaultEventsDay;
  const historicalEvents = view === "events" && !!eventsDay && eventsDay < day;
  const [eventType, setEventType] = useState(() =>
    initialEventDate() ? "all" : (initialEventType() ?? "all"),
  );
  const [eventOrigin, setEventOrigin] = useState("all");
  const requestedEventType =
    view === "events" && eventType !== "all" ? eventType : null;
  const requestedEventOrigin =
    view === "events" && eventOrigin !== "all" ? eventOrigin : null;
  const events = useApi<Row>(
    active && needsEvents && eventsDay
      ? `${PATH}/events?date=${eventsDay}&${view === "events" ? "scope=day" : "limit=200"}${requestedEventType ? `&type=${requestedEventType}` : ""}${requestedEventOrigin ? `&origin=${requestedEventOrigin}` : ""}`
      : null,
  );
  const revision = useApi<{
    date: string;
    default_event_date?: string;
    revision: string;
  }>(active ? `${PATH}/revision` : null);
  // The calendar clock detects a midnight change. The observation clock
  // also changes at market open without a change to the calendar date.
  const serviceDay = validDay(revision.data?.date) ? revision.data.date : day;
  const revisionObservation = revision.data?.default_event_date;
  const stockDay =
    validDay(revisionObservation) && revisionObservation <= serviceDay
      ? revisionObservation
      : serviceDay === day
        ? defaultEventsDay
        : serviceDay;
  const observationDay =
    data?.observation_date ?? (data?.view === "observation" ? "" : day);
  const stockDateMismatch =
    needsStocks &&
    !!data &&
    (!day ||
      day !== serviceDay ||
      observationDay !== stockDay ||
      observationDay !== defaultEventsDay ||
      (revisionObservation !== undefined &&
        (!validDay(revisionObservation) || revisionObservation > serviceDay)));
  const rosterComplete =
    data?.stocks_deferred !== true &&
    Array.isArray(data?.stocks) &&
    data.stocks.length === data.counts?.stocks;
  const boardDay = !stockDateMismatch && day && rosterComplete ? stockDay : "";
  const [boardMode, setBoardMode] = useState("auto");
  const boards = useApi<Row>(
    active && boardDay && view === "boards"
      ? `${PATH}/board-observations?date=${boardDay}${boardMode === "intraday" ? "&mode=intraday" : ""}`
      : null,
  );
  const [boardObservation, setBoardObservation] = useState("all");
  const [stockState, setStockState] = useState("default");
  const [poolOrigin, setPoolOrigin] = useState("all");
  const [stockSetup, setStockSetup] = useState("all");
  const [lastStockRead, setLastStockRead] = useState<Row | null>(null);
  const stockSearch = useRef<HTMLInputElement>(null);
  const stockCoverageTitle = useRef<HTMLElement>(null);
  const [setupStage, setSetupStage] = useState("all");
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState("all");
  const [readFilter, setReadFilter] = useState("all");
  const [eventDisplay, setEventDisplay] = useState("stocks");
  const [rowJump, setRowJump] = useState<{ instrumentId: string }>();
  const [filterChoices, setFilters] = useState<
    Omit<MonitorListFilters, "board"> & { board?: string }
  >(() => ({ ...emptyFilters, board: undefined }));
  const filters = useMemo<MonitorListFilters>(
    () => ({
      ...filterChoices,
      board: filterChoices.board ?? (view === "events" ? "all" : "main"),
    }),
    [filterChoices, view],
  );
  const [draft, setDraft] = useState<Row | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState<MonitorDetail | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    const openEvents = (type: unknown, instrument: unknown, date: unknown) => {
      const instrumentId =
        typeof instrument === "string" && /^\d{6}\.(SH|SZ|BJ)$/.test(instrument)
          ? instrument
          : null;
      setView("events");
      setEventDate(validDay(date) ? date : "");
      setEventType(validDay(date) || !type ? "all" : monitorEventFilter(type));
      setDetail(null);
      setEventOrigin("all");
      setPoolOrigin("all");
      setSetupStage("all");
      setFilters({ ...emptyFilters });
      setQuery(instrumentId?.split(".")[0] ?? "");
      setPhase("all");
      setReadFilter("all");
      setRowJump(instrumentId ? { instrumentId } : undefined);
    };
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      openEvents(detail?.type, detail?.instrumentId, detail?.date);
    };
    window.addEventListener(MONITOR_EVENTS_OPEN, onOpen);
    const restore = () => {
      const hash = window.location.hash;
      if (hash.split("?")[0] !== "#monitor") return;
      if (appliedHash.current === hash && lastVisit.current === ordinaryVisit)
        return;
      const params = monitorRouteParams(hash);
      if (["date", "stock", "type"].some((key) => params.has(key))) {
        openEvents(params.get("type"), params.get("stock"), params.get("date"));
      } else if (
        lastVisit.current !== ordinaryVisit ||
        appliedHash.current !== null
      ) {
        // Entering from the menu is a fresh list, even if React retained this page.
        openEvents(null, null, null);
        setView(initialMonitorView());
        setFilters({ ...emptyFilters, board: undefined });
      }
      appliedHash.current = hash;
      lastVisit.current = ordinaryVisit;
    };
    restore();
    window.addEventListener("hashchange", restore);
    return () => {
      window.removeEventListener(MONITOR_EVENTS_OPEN, onOpen);
      window.removeEventListener("hashchange", restore);
    };
  }, [active, ordinaryVisit]);
  useEffect(() => {
    const refresh = () => {
      overview.reload();
      if (needsEvents) events.reload();
    };
    window.addEventListener(MONITOR_BELL_READ, refresh);
    return () => window.removeEventListener(MONITOR_BELL_READ, refresh);
  }, [overview.reload, events.reload, needsEvents]);
  useEffect(() => {
    if (!dirty) setDraft(monitorSettingsValue(data?.settings));
  }, [data?.settings, dirty]);
  useMonitorRefresh({
    active,
    view,
    day,
    overviewRevision: data?.revision,
    revision,
    overview,
    events,
    boards,
  });

  const settings = monitorSettingsValue(data?.settings);
  const workerOffline = data?.status?.worker_alive === false;
  const settingsChanged = !!(
    draft &&
    settings &&
    draft.revision !== settings.revision
  );
  const eventScopeMatches =
    needsEvents &&
    !!eventsDay &&
    events.data?.date === eventsDay &&
    (events.data.type ?? null) === requestedEventType &&
    (events.data.origin ?? null) === requestedEventOrigin;
  const eventsComplete =
    view !== "events" ||
    (events.data?.scope === "day" &&
      events.data.complete === true &&
      Array.isArray(events.data.items) &&
      events.data.items.length === events.data.filtered_total);
  const eventsReady = eventScopeMatches && eventsComplete;
  const allEvents = useMemo<Row[]>(() => {
    const result = events.data;
    if (!eventsReady || !Array.isArray(result?.items)) return [];
    if (view !== "events" || !result.stock_facts) return result.items;
    return result.items.map((row: Row) => ({
      ...result.stock_facts[row.instrument_id],
      ...row,
    }));
  }, [events.data, eventsReady, view]);
  const completeStockRead =
    view === "stocks" && !!stockDay && !stockDateMismatch && rosterComplete
      ? data
      : null;
  const currentStockRead = overview.error ? null : completeStockRead;
  useEffect(() => {
    // A previous read is useful only within the same service and observation dates.
    setLastStockRead(
      (previous) =>
        currentStockRead ??
        (view === "stocks" &&
        previous?.date === serviceDay &&
        (previous?.observation_date ?? previous?.date) === stockDay
          ? previous
          : null),
    );
  }, [currentStockRead, serviceDay, stockDay, view]);
  const stockData =
    view === "stocks" && !stockDateMismatch
      ? (currentStockRead ??
        (lastStockRead?.date === serviceDay &&
        (lastStockRead?.observation_date ?? lastStockRead?.date) === stockDay
          ? lastStockRead
          : null))
      : null;
  const stockReadError =
    overview.error ||
    (!overview.loading && !stockDateMismatch && !completeStockRead
      ? "尚未读到完整的监控股票名单。"
      : "");
  const stocksReady = !!stockData;
  const stockSource =
    view === "stocks" ? stockData : stockDateMismatch ? null : data;
  const stocks: Row[] = Array.isArray(stockSource?.stocks)
    ? stockSource.stocks
    : [];
  const publishedChartDate =
    typeof stockSource?.chart_as_of === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(stockSource.chart_as_of)
      ? stockSource.chart_as_of
      : undefined;
  const archiveDay = historicalEvents
    ? eventsDay
    : needsStocks && stockDay < day
      ? stockDay
      : "";
  const chartAsOf =
    archiveDay && publishedChartDate && archiveDay < publishedChartDate
      ? archiveDay
      : publishedChartDate;
  const matchingEvents = useMemo(
    () =>
      view === "events"
        ? filterMonitorEvents(allEvents, query, phase, filters, chartAsOf)
        : [],
    [view, allEvents, query, phase, filters, chartAsOf],
  );
  const scopedEvents = useMemo(
    () =>
      matchingEvents.filter((row) =>
        matchesMonitorEventScope(row, eventType, readFilter),
      ),
    [matchingEvents, eventType, readFilter],
  );
  const matchesSetup = (row: Row) =>
    setupStage === "all" || row.setup_stage === setupStage;
  const visibleEvents = scopedEvents.filter(matchesSetup);
  const visibleUnreadCount = readableMonitorEvents(visibleEvents).length;
  const poolRows = useMemo(
    () =>
      poolOrigin === "all"
        ? stocks
        : stocks.filter(
            (row) =>
              Array.isArray(row.origins) && row.origins.includes(poolOrigin),
          ),
    [stocks, poolOrigin],
  );
  const matchingStocks = useMemo(
    () =>
      needsStocks && (view !== "stocks" || stocksReady)
        ? filterMonitorRows(poolRows, query, filters, chartAsOf)
        : [],
    [view, needsStocks, stocksReady, poolRows, query, filters, chartAsOf],
  );
  const stockStateCounts: Record<string, number> = {};
  if (view === "stocks") {
    for (const row of matchingStocks) {
      const state = monitorTypeKey("stock", row.state);
      stockStateCounts[state] = (stockStateCounts[state] ?? 0) + 1;
    }
  }
  const pendingOnly =
    matchingStocks.length > 0 &&
    stockStateCounts.pending === matchingStocks.length;
  const pickedStockState =
    stockState === "default"
      ? stockStateCounts.ready
        ? "ready"
        : "all"
      : stockState;
  const scopedStocks = useMemo(
    () =>
      view === "stocks"
        ? matchingStocks.filter((row) =>
            matchesMonitorStockState(row, pickedStockState),
          )
        : matchingStocks,
    [view, matchingStocks, pickedStockState],
  );
  const hasStockSetups =
    view === "stocks" &&
    !pendingOnly &&
    (pickedStockState === "ready" || pickedStockState === "all") &&
    scopedStocks.some((row) =>
      MONITOR_SETUPS.some(({ key }) => row.setup_stage === key),
    );
  const pickedStockSetup = hasStockSetups ? stockSetup : "all";
  const pausedStockSetup =
    stocksReady && !hasStockSetups
      ? MONITOR_SETUPS.find(({ key }) => key === stockSetup)
      : undefined;
  const visibleStocks =
    view === "stocks" && pickedStockSetup !== "all"
      ? scopedStocks.filter((row) => row.setup_stage === pickedStockSetup)
      : scopedStocks;
  const stockNotice: { title: string; reason?: string } = !stocksReady
    ? stockDateMismatch
      ? {
          title: "等待当日监控数据",
          reason: "名单日期与当前服务日期不一致。",
        }
      : stockReadError
        ? { title: "读取监控股票失败", reason: stockReadError }
        : { title: "正在读取监控股票" }
    : !matchingStocks.length
      ? { title: stocks.length ? "没有匹配的监控股票" : "监控池暂无股票" }
      : pendingOnly
        ? pendingStockNotice(stockData, stockDay)
        : { title: "当前范围的采样覆盖" };
  const showStockTable =
    stocksReady &&
    matchingStocks.length > 0 &&
    (!pendingOnly || stockState !== "default");
  const boardSnapshot =
    boardDay &&
    boards.data?.date === boardDay &&
    (boards.data.mode ?? "auto") === boardMode
      ? boards.data
      : null;
  const closingBoards = boardSnapshot?.phase === "close";
  useEffect(() => {
    if (closingBoards && boardObservation === "resealed")
      setBoardObservation("all");
  }, [closingBoards, boardObservation]);
  const boardRows = useMemo<Row[]>(
    () =>
      view === "boards" && Array.isArray(boardSnapshot?.items)
        ? boardSnapshot.items.filter(
            (row: Row | null) =>
              row && monitorTypeKey("board", row.type) !== "unknown",
          )
        : [],
    [view, boardSnapshot],
  );
  const matchingBoardObservations: Row[] = [];
  if (boardRows.length) {
    const stocksById = new Map(
      visibleStocks.map((row) => [row.instrument_id, row]),
    );
    for (const row of boardRows) {
      const stock = stocksById.get(row.instrument_id);
      if (!stock) continue;
      matchingBoardObservations.push({
        ...stock,
        close:
          row.close?.date === boardDay
            ? row.close
            : stock.close?.date === boardDay
              ? stock.close
              : null,
        board_observation_type: row.type,
        board_observed_at_ms: Date.parse(
          row.observed_at || boardSnapshot?.observed_at || "",
        ),
      });
    }
  }
  const visibleBoardObservations = matchingBoardObservations.filter(
    (row) =>
      boardObservation === "all" ||
      row.board_observation_type === boardObservation,
  );
  const filterIssue = monitorFilterIssue(filters);
  const topicSuggestions = useMemo(() => {
    const groups = new Map<
      string,
      { topic: MonitorTopicOption; stocks: Set<string> }
    >();
    const topicChoiceFilters = { ...filters, topicQuery: "", topicId: "" };
    let rows: Row[] = [];
    if (view === "events") {
      rows = filterMonitorEvents(
        allEvents,
        query,
        phase,
        topicChoiceFilters,
        chartAsOf,
        eventType,
        readFilter,
      );
    } else if (needsStocks && (view !== "stocks" || stocksReady)) {
      rows = filterMonitorRows(
        poolRows,
        query,
        { ...topicChoiceFilters, topicScope: [] },
        chartAsOf,
      );
      if (view === "boards") {
        const listed = new Set(
          boardRows
            .filter(
              (row) =>
                boardObservation === "all" || row.type === boardObservation,
            )
            .map((row) => row.instrument_id),
        );
        rows = rows.filter((row) => listed.has(row.instrument_id));
      }
    }
    for (const row of rows.filter(
      (row) =>
        view !== "events" ||
        setupStage === "all" ||
        row.setup_stage === setupStage,
    )) {
      for (const topic of currentMonitorTopics(row, chartAsOf)) {
        const item = groups.get(topic.topic_id) || {
          topic: {
            topic_id: topic.topic_id,
            name: topic.name,
            kind: topic.kind,
            count: 0,
          },
          stocks: new Set<string>(),
        };
        item.stocks.add(row.instrument_id);
        groups.set(topic.topic_id, item);
      }
    }
    return [...groups.values()].map((item) => ({
      ...item.topic,
      count: item.stocks.size,
    }));
  }, [
    view,
    needsStocks,
    allEvents,
    poolRows,
    chartAsOf,
    query,
    phase,
    filters,
    eventType,
    readFilter,
    stocksReady,
    setupStage,
    boardObservation,
    boardRows,
  ]);
  const openStock = (id: string, orderedRows: Row[]) =>
    onStock(
      id,
      createStockNavigation(
        orderedRows.map(({ instrument_id, name, code }) => ({
          instrument_id,
          name,
          code,
        })),
        {
          source: "market",
          scopeKey: JSON.stringify({
            page: "intraday-monitor",
            day: view === "stocks" ? stockDay : eventsDay,
            view,
            publishedDate: chartAsOf,
            ids: orderedRows.map((row) => row.event_id || row.instrument_id),
          }),
          label: "盘中监控 · 当前列表 · 已发布日K",
          asOf: chartAsOf,
          maxChartDate: archiveDay ? chartAsOf : undefined,
        },
      ),
    );
  const refresh = () => {
    overview.reload();
    if (view === "stocks") revision.reload();
    if (needsEvents) events.reload();
    if (view === "boards" && boardDay) boards.reload();
  };
  const change = (key: string, value: boolean | string[]) => {
    if (!draft) return;
    setDraft({ ...draft, [key]: value });
    setDirty(true);
    setNotice("");
  };
  async function saveSettings() {
    if (
      !active ||
      !draft ||
      !settings ||
      settingsChanged ||
      inFlight.current ||
      !dirty
    )
      return;
    const request = {
      expected_revision: draft.revision,
      enabled: draft.enabled,
      scopes: { ...draft.scopes },
      manual_enabled: draft.manual_enabled,
      automatic_enabled: draft.automatic_enabled,
      legacy_core_plan: draft.legacy_core_plan,
      setup_modes: draft.setup_modes,
    };
    inFlight.current = true;
    setBusy("settings");
    setError("");
    setNotice("");
    try {
      const response = await api<Row>(`${PATH}/settings`, {
        method: "PUT",
        body: JSON.stringify(request),
      });
      if (!mounted.current) return;
      const next = confirmedMonitorSettings(request, response);
      if (!next) throw new Error("尚未确认完整监控设置，请重新读取后核对。");
      overview.setData(data ? { ...data, settings: next } : null);
      setDraft(next);
      setDirty(false);
      setNotice(
        next.enabled
          ? "设置已保存，唯一工作进程将在有效盘中时段检查。"
          : "设置已保存，后续盘中采样已关闭。",
      );
      window.dispatchEvent(new Event("intraday-monitor-changed"));
      overview.reload();
    } catch (problem) {
      if (mounted.current) {
        setError(
          problem instanceof Error ? problem.message : "设置保存未完成。",
        );
        overview.reload();
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy("");
    }
  }
  async function markRead(rows: Row[] = visibleEvents) {
    const readable = readableMonitorEvents(rows);
    if (
      !active ||
      historicalEvents ||
      !eventsReady ||
      !readable.length ||
      inFlight.current
    )
      return;
    inFlight.current = true;
    setBusy("read");
    setError("");
    setNotice("");
    let updated = 0;
    let stale = 0;
    let missing = 0;
    try {
      for (let start = 0; start < readable.length; start += READ_BATCH_SIZE) {
        const chunk = readable.slice(start, start + READ_BATCH_SIZE);
        const response = await api<Row>(`${PATH}/events/read`, {
          method: "POST",
          body: JSON.stringify({
            event_ids: chunk.map((event) => event.event_id),
            expected_last_seen_at_ms: Object.fromEntries(
              chunk.map((event) => [event.event_id, event.last_seen_at_ms]),
            ),
          }),
        });
        if (!Number.isInteger(response?.updated) || response.updated < 0)
          throw new Error("已读状态尚未确认，请重新读取。");
        updated += response.updated;
        stale += response.stale ?? 0;
        missing += response.missing ?? 0;
      }
      if (mounted.current)
        setNotice(
          `已更新 ${updated} 条提醒的已读状态。${stale ? ` 有 ${stale} 条发生新变化，仍保留未读，请重新查看。` : ""}${missing ? ` 有 ${missing} 条已不在保留范围。` : ""}`,
        );
    } catch (problem) {
      if (mounted.current)
        setError(
          `${updated ? `已确认更新 ${updated} 条。` : ""}${problem instanceof Error ? problem.message : "已读状态更新未完成。"}`,
        );
    } finally {
      inFlight.current = false;
      window.dispatchEvent(new Event("intraday-monitor-changed"));
      if (mounted.current) {
        refresh();
        setBusy("");
      }
    }
  }
  const batch = data?.last_batch;
  const hasClosingSample =
    batch?.trade_date === eventsDay &&
    batch?.slot_key === "15:00" &&
    ["succeeded", "completed", "partial"].includes(batch.status) &&
    batch.valid_count > 0;
  const metadataColumns = [
    {
      key: "board",
      title: "板型",
      render: (_: unknown, row: Row) => (
        <Badge>{boardLabels[monitorBoard(row)] || "待核验"}</Badge>
      ),
    },
    {
      key: "current_topics",
      title: "当前行业 / 概念",
      sortable: false,
      render: (_: unknown, row: Row) => (
        <CurrentTopics
          row={row}
          topicDate={chartAsOf}
          onDetail={() =>
            setDetail({
              kind: "topics",
              row,
              stockDay: view === "stocks" ? stockDay : undefined,
            })
          }
        />
      ),
    },
  ];
  const eventMetadataColumns = [
    ...metadataColumns,
    {
      key: "monitor_origins",
      title: "监控来源",
      description:
        "以提醒首次触发时冻结的监控名单为准。同股可同时来自多个范围。",
      sortable: false,
      render: (_: unknown, row: Row) => (
        <div className="tags intraday-monitor-origins">
          {(Array.isArray(row.monitor_origins) && row.monitor_origins.length
            ? row.monitor_origins
            : ["unknown"]
          ).map((origin: string) => (
            <Badge key={origin}>
              {eventOriginLabels[origin] || eventOriginLabels.unknown}
            </Badge>
          ))}
        </div>
      ),
    },
  ];
  const factsColumn = {
    key: "change_30d_pct",
    title: "30日 / 年内 / 涨停",
    render: (_: unknown, row: Row) => (
      <MetricFacts
        row={row}
        onDetail={() =>
          setDetail({
            kind: "metrics",
            row,
            stockDay: view === "stocks" ? stockDay : undefined,
          })
        }
      />
    ),
  };
  const openHeatTopic = (group: HeatGroup) => {
    const scope = [...(filters.topicScope || [])];
    if (
      filters.topicId &&
      filters.topicId !== group.topic_id &&
      !scope.some((topic) => topic.topic_id === filters.topicId)
    )
      scope.push({
        topic_id: filters.topicId,
        name: filters.topicName || filters.topicId,
      });
    setFilters({
      ...filterChoices,
      topicId: group.topic_id,
      topicName: group.name,
      topicScope: scope.filter((topic) => topic.topic_id !== group.topic_id),
    });
    setStockState("all");
    setStockSetup("all");
    selectSection("stocks");
  };
  function replaceMonitorParams(params: URLSearchParams) {
    const hash = monitorHash(params);
    window.history.replaceState(window.history.state, "", hash);
    appliedHash.current = hash;
  }
  function selectSection(next: typeof view) {
    setView(next);
    if (next === "auto" || window.location.hash.split("?")[0] !== "#monitor")
      return;
    const params = monitorRouteParams(window.location.hash);
    params.set("view", next);
    if (next !== "heat") params.delete("period");
    for (const key of ["stock", "date", "type"]) params.delete(key);
    if (next === "events") {
      if (selectedEventDate) params.set("date", selectedEventDate);
      else if (eventType !== "all") params.set("type", eventType);
    }
    replaceMonitorParams(params);
  }
  function editStockQuery(value: string) {
    setQuery(value);
    setRowJump(undefined);
    const params = monitorRouteParams(window.location.hash);
    if (params.has("stock")) {
      params.delete("stock");
      replaceMonitorParams(params);
    }
  }
  function resetFilters() {
    setFilters({ ...emptyFilters });
    editStockQuery("");
    setPhase("all");
    setReadFilter("all");
    setBoardObservation("all");
    setEventType("all");
    setEventOrigin("all");
    setStockState("default");
    setPoolOrigin("all");
    setStockSetup("all");
    setSetupStage("all");
    if (view === "stocks") stockSearch.current?.focus();
  }
  function selectEventDate(date: string) {
    setEventDate(date);
    setEventType("all");
    setDetail(null);
    setRowJump(undefined);
    const params = monitorRouteParams(window.location.hash);
    if (view === "boards" || view === "heat") {
      params.delete("stock");
      params.delete("type");
      params.delete("period");
      params.set("view", "events");
      setView("events");
    }
    if (date) params.set("date", date);
    else params.delete("date");
    replaceMonitorParams(params);
  }
  const resetFilterAction = (
    <button type="button" className="btn small" onClick={resetFilters}>
      清空筛选
    </button>
  );
  const dayHasEvents = eventsReady && events.data?.total > 0;
  const emptyEventTitle = dayHasEvents
    ? "没有匹配的盘中提醒"
    : historicalEvents
      ? "该日没有已保存的盘中提醒"
      : settings?.enabled
        ? "今天还没有已保存的盘中提醒"
        : "盘中监控尚未开启";
  const emptyEventDescription = dayHasEvents
    ? `当天共留档 ${num(events.data?.total, 0)} 条。清空筛选可查看全天留档。`
    : historicalEvents
      ? "可选择其他日期查看留档。"
      : settings?.enabled
        ? "可查看最近采样时间和有效报价数量。"
        : "在采集设置中选择范围并开启后，将在盘中采样。";
  const stockRefreshing = overview.loading && stocksReady;
  const showingLastStockRead = stocksReady && !!stockReadError;

  return {
    active,
    poolOrigin,
    setPoolOrigin,
    view,
    setView: selectSection,
    overview,
    data,
    day,
    defaultEventsDay,
    selectedEventDate,
    rosterComplete,
    eventsDay,
    historicalEvents,
    eventType,
    setEventType,
    eventOrigin,
    setEventOrigin,
    events,
    boardMode,
    setBoardMode,
    boards,
    boardObservation,
    setBoardObservation,
    stockState,
    setStockState,
    stockSetup,
    setStockSetup,
    stockSearch,
    stockCoverageTitle,
    setupStage,
    setSetupStage,
    query,
    setQuery,
    phase,
    setPhase,
    readFilter,
    setReadFilter,
    eventDisplay,
    setEventDisplay,
    rowJump,
    setRowJump,
    filterChoices,
    setFilters,
    filters,
    draft,
    setDraft,
    dirty,
    setDirty,
    busy,
    error,
    setError,
    notice,
    setNotice,
    detail,
    setDetail,
    settings,
    workerOffline,
    settingsChanged,
    eventScopeMatches,
    eventsComplete,
    eventsReady,
    allEvents,
    stockDay,
    stockDateMismatch,
    stockData,
    stockReadError,
    stocksReady,
    stocks,
    chartAsOf,
    matchingEvents,
    scopedEvents,
    visibleEvents,
    visibleUnreadCount,
    matchingStocks,
    stockStateCounts,
    pendingOnly,
    pickedStockState,
    scopedStocks,
    hasStockSetups,
    pickedStockSetup,
    pausedStockSetup,
    visibleStocks,
    stockNotice,
    showStockTable,
    boardSnapshot,
    closingBoards,
    boardRows,
    matchingBoardObservations,
    visibleBoardObservations,
    filterIssue,
    topicSuggestions,
    openStock,
    refresh,
    change,
    saveSettings,
    markRead,
    batch,
    hasClosingSample,
    metadataColumns,
    eventMetadataColumns,
    factsColumn,
    openHeatTopic,
    editStockQuery,
    resetFilters,
    selectEventDate,
    resetFilterAction,
    dayHasEvents,
    emptyEventTitle,
    emptyEventDescription,
    stockRefreshing,
    showingLastStockRead,
    onSector,
    eventOriginLabels,
    statusLabels,
    batchLabels,
    originLabels,
    boardLabels,
    metricLabels,
    monitorTime,
    currentMonitorTopics,
    detailLabels,
    DetailContent,
  };
}
export type MonitorWorkspace = ReturnType<typeof useMonitorWorkspace>;
export default function IntradayMonitor(
  props: Parameters<typeof useMonitorWorkspace>[0],
) {
  const workspace = useMonitorWorkspace(props);
  if (inDesk()) return <DeskMonitor model={workspace} />;
  const {
    active,
    view,
    setView,
    overview,
    data,
    day,
    selectedEventDate,
    eventsDay,
    historicalEvents,
    eventType,
    setEventType,
    eventOrigin,
    setEventOrigin,
    events,
    boardMode,
    setBoardMode,
    boards,
    boardObservation,
    setBoardObservation,
    stockState,
    setStockState,
    setStockSetup,
    stockSearch,
    stockCoverageTitle,
    setupStage,
    setSetupStage,
    query,
    phase,
    setPhase,
    readFilter,
    setReadFilter,
    eventDisplay,
    setEventDisplay,
    rowJump,
    setRowJump,
    filterChoices,
    setFilters,
    filters,
    draft,
    setDraft,
    dirty,
    setDirty,
    busy,
    error,
    setError,
    notice,
    setNotice,
    detail,
    setDetail,
    workerOffline,
    settingsChanged,
    eventScopeMatches,
    eventsComplete,
    eventsReady,
    allEvents,
    stockDay,
    stockDateMismatch,
    stockData,
    stockReadError,
    stocksReady,
    stocks,
    chartAsOf,
    matchingEvents,
    scopedEvents,
    visibleEvents,
    visibleUnreadCount,
    matchingStocks,
    stockStateCounts,
    pendingOnly,
    pickedStockState,
    scopedStocks,
    hasStockSetups,
    pickedStockSetup,
    pausedStockSetup,
    visibleStocks,
    stockNotice,
    showStockTable,
    boardSnapshot,
    closingBoards,
    matchingBoardObservations,
    visibleBoardObservations,
    filterIssue,
    topicSuggestions,
    openStock,
    refresh,
    change,
    saveSettings,
    markRead,
    batch,
    hasClosingSample,
    metadataColumns,
    eventMetadataColumns,
    factsColumn,
    openHeatTopic,
    editStockQuery,
    resetFilters,
    selectEventDate,
    resetFilterAction,
    dayHasEvents,
    emptyEventTitle,
    emptyEventDescription,
    stockRefreshing,
    showingLastStockRead,
    onSector,
  } = workspace;
  return (
    <div className="page-stack intraday-monitor-page">
      <div className="intraday-monitor-intro">
        <span className="intraday-monitor-icon">
          <Activity size={25} />
        </span>
        <div>
          <h2>
            盘中监控{" "}
            {view !== "stocks" && (
              <Badge>{statusLabels[data?.status?.state] || "状态待读取"}</Badge>
            )}
          </h2>
          <p>按采集设置合并去重，每 10 分钟检查关注股票的盘中变化。</p>
        </div>
        <span className="muted">
          北京时间 {day || "待读取"}
          {["stocks", "heat", "boards"].includes(view) &&
            stockDay &&
            stockDay < day && <> · 回看 {stockDay} · 当前监控名单</>}
        </span>
      </div>
      {view !== "stocks" && overview.error && (
        <ErrorBox message={overview.error} retry={overview.reload} />
      )}
      {error && <ErrorBox message={error} retry={refresh} />}
      {notice && (
        <p className="intraday-monitor-notice" role="status">
          {notice}
        </p>
      )}
      {view !== "stocks" && overview.loading && !data ? (
        <Loading />
      ) : (view === "boards" || view === "heat") &&
        (stockDateMismatch || !workspace.rosterComplete || overview.error) ? (
        !overview.error &&
        (overview.loading ? (
          <Loading />
        ) : (
          <ErrorBox
            message="观察日或监控名单未核验完整，暂不汇总。"
            retry={overview.reload}
          />
        ))
      ) : (
        <>
          {view !== "stocks" && !historicalEvents && (
            <>
              <div className="intraday-monitor-stats">
                <Stat
                  label="去重监控股票"
                  value={num(data?.counts?.stocks, 0)}
                  sub={`当前可检查 ${num(data?.counts?.eligible, 0)} · 暂不可检查 ${num(data?.counts?.excluded, 0)} · 上限2000只`}
                />
                <Stat
                  label="最近采样"
                  value={
                    batch
                      ? batchLabels[batch.status] || "状态待核验"
                      : "尚未采样"
                  }
                  sub={
                    batch
                      ? monitorTime(
                          batch.completed_at_ms || batch.started_at_ms,
                        )
                      : "开启后在有效时段等待首轮"
                  }
                />
                <Stat
                  label="最近有效报价"
                  value={
                    batch
                      ? `${num(batch.valid_count, 0)} / ${num(batch.requested_count, 0)}`
                      : "—"
                  }
                  sub={
                    batch
                      ? `${num(batch.unknown_count, 0)} 只待核验`
                      : "未采样不代表没有触发"
                  }
                />
                <Stat
                  label={
                    view === "events" && eventType === "active_strength"
                      ? "未读确认（条）"
                      : view === "events" &&
                          (eventType !== "all" || eventOrigin !== "all")
                        ? "当前范围未读提醒（条）"
                        : stockDay && stockDay < day
                          ? "观察日未读提醒（条）"
                          : "今日未读提醒（条）"
                  }
                  value={num(
                    view === "events"
                      ? eventsReady
                        ? events.data?.filtered_unread_count
                        : undefined
                      : data?.events?.unread_count,
                    0,
                  )}
                  sub={
                    view === "events"
                      ? "按所选来源和类型统计；同股多类分别计数"
                      : "同股多类分别计数；铃铛按股票汇总"
                  }
                />
              </div>
              <Warning>
                {data?.status?.reason || "监控状态待读取。"}
                {data?.status?.worker_alive === false &&
                  " 工作进程当前不在线。"}
              </Warning>
            </>
          )}
          <Panel
            className={
              view === "events"
                ? "intraday-monitor-panel monitor-events-panel"
                : "intraday-monitor-panel"
            }
            title="关注股票的盘中反馈"
            subtitle="手动画线与默认价位分别记录依据和观察时间"
            actions={
              view !== "stocks" && (
                <button
                  type="button"
                  className="btn small"
                  onClick={refresh}
                  disabled={!!busy}
                >
                  <RefreshCw size={14} />
                  刷新已保存结果
                </button>
              )
            }
          >
            <div
              className="intraday-monitor-tabs"
              role="group"
              aria-label="盘中监控视图"
            >
              {monitorViews.map(([key, title]) => (
                <button
                  type="button"
                  key={key}
                  className={view === key ? "selected" : ""}
                  aria-pressed={view === key}
                  onClick={() => {
                    setView(key);
                    setRowJump(undefined);
                    if (
                      key !== "heat" &&
                      !(view === "heat" && key === "stocks")
                    )
                      editStockQuery("");
                  }}
                >
                  {title}
                </button>
              ))}
              <a className="btn small" href="#core-observation">
                独立核心观察
              </a>
            </div>
            {view !== "settings" && (
              <div
                className={`intraday-monitor-toolbar${view === "stocks" ? " intraday-monitor-stock-search" : ""}`}
              >
                {view === "events" && day && (
                  <div className="intraday-monitor-date">
                    <span>提醒日期</span>
                    <DatePicker
                      ariaLabel="提醒日期"
                      title="选择提醒日期"
                      help="选择日期可固定查看当天的提醒留档。"
                      value={eventsDay}
                      min="0001-01-01"
                      max={day}
                      selectCurrent
                      onChange={selectEventDate}
                    />
                    {historicalEvents && (
                      <span>
                        {selectedEventDate ? "历史留档" : "最近留档"} · 只读
                      </span>
                    )}
                    {selectedEventDate && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => selectEventDate("")}
                      >
                        跟随默认日期
                      </button>
                    )}
                  </div>
                )}
                <label className="intraday-monitor-search">
                  <Search size={15} />
                  <input
                    ref={view === "stocks" ? stockSearch : undefined}
                    type="search"
                    aria-label={
                      view === "stocks" ? "搜索监控股票" : "搜索监控股票或提醒"
                    }
                    placeholder={
                      view === "events"
                        ? "名称 / 代码 / 拼音 / 首字母 / 提醒依据"
                        : "名称 / 代码 / 拼音 / 首字母"
                    }
                    value={query}
                    onChange={(event) => editStockQuery(event.target.value)}
                  />
                </label>
                <MonitorTopicSearch
                  value={filters.topicQuery}
                  topics={topicSuggestions}
                  countHint={
                    view === "events"
                      ? "数量按当前筛选的全天提醒去重统计股票。"
                      : view === "heat"
                        ? "数量按当前筛选后的监控股票统计，分组条件另计。"
                        : "数量按当前筛选后的列表股票统计。"
                  }
                  onQueryChange={(value) =>
                    setFilters({
                      ...filterChoices,
                      topicQuery: value,
                      topicId: "",
                      topicName: "",
                      topicScope: view === "events" ? filters.topicScope : [],
                    })
                  }
                  onChoose={(topic) =>
                    setFilters({
                      ...filterChoices,
                      topicQuery: topic.name,
                      topicId: topic.topic_id,
                      topicName: topic.name,
                      topicScope: view === "events" ? filters.topicScope : [],
                    })
                  }
                />
                {filters.topicId && (
                  <span className="intraday-monitor-topic-selection">
                    限定分组：
                    {[
                      ...(filters.topicScope || []).map((topic) => topic.name),
                      filters.topicName || filters.topicId,
                    ].join("、")}
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        setFilters({
                          ...filterChoices,
                          topicId: "",
                          topicName: "",
                          topicScope: [],
                        })
                      }
                    >
                      解除分组
                    </button>
                  </span>
                )}
                {view === "events" && (
                  <>
                    <select
                      aria-label="筛选提醒监控来源"
                      title="按提醒首次触发时的监控来源筛选。数量按全天提醒统计，同一条可能属于多个来源。"
                      value={eventOrigin}
                      onChange={(event) => setEventOrigin(event.target.value)}
                    >
                      <option value="all">全部监控来源</option>
                      {Object.entries(eventOriginLabels).map(([key, label]) => {
                        const count = eventScopeMatches
                          ? events.data?.origin_counts?.[key]
                          : undefined;
                        return (
                          <option key={key} value={key}>
                            {label}
                            {typeof count === "number" ? ` · ${count} 条` : ""}
                          </option>
                        );
                      })}
                    </select>
                    <select
                      aria-label="筛选盘中提醒阶段"
                      value={phase}
                      onChange={(event) => setPhase(event.target.value)}
                    >
                      <option value="all">全部阶段</option>
                      <option value="observed">首次观察</option>
                      <option value="holding">再次采样仍满足</option>
                    </select>
                    <select
                      aria-label="筛选提醒已读状态"
                      value={readFilter}
                      onChange={(event) => setReadFilter(event.target.value)}
                    >
                      <option value="all">全部已读状态</option>
                      <option value="unread">只看未读</option>
                      <option value="read">只看已读</option>
                    </select>
                    {!historicalEvents && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => void markRead()}
                        disabled={!!busy || !visibleUnreadCount}
                        title="标记当前筛选的全部未读提醒，包含其他分页"
                      >
                        <CheckCheck size={14} />
                        {busy === "read"
                          ? "正在更新…"
                          : `一键已读 · ${visibleUnreadCount} 条（当前筛选）`}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {view === "events" && (
              <div className="monitor-event-facets">
                <MonitorTypeFilter
                  domain="event"
                  value={eventType}
                  onChange={setEventType}
                  values={matchingEvents.map((row) => row.type)}
                  counts={
                    eventsReady
                      ? (events.data?.origin_type_counts ??
                        events.data?.type_counts)
                      : undefined
                  }
                  signalCounts={
                    eventsReady ? events.data?.signal_counts : undefined
                  }
                  label="提醒类型"
                  scopeLabel="条"
                />
                <div className="monitor-event-setup">
                  <div className="monitor-type-filter-heading">
                    <strong>战术形态</strong>
                    <small>只</small>
                  </div>
                  <MonitorSetupFilter
                    value={setupStage}
                    onChange={setSetupStage}
                    rows={scopedEvents}
                  />
                </div>
              </div>
            )}
            {view === "boards" && (
              <MonitorTypeFilter
                domain="board"
                value={boardObservation}
                onChange={setBoardObservation}
                values={matchingBoardObservations.map(
                  (row) => row.board_observation_type,
                )}
                label="板况类型"
                scopeLabel="按其他筛选后的已核验板况计数；封板与回封沿用红色，跌停为绿色。"
              />
            )}
            {view !== "settings" && (
              <div
                className={
                  view === "events" ? "monitor-event-extra-filters" : undefined
                }
              >
                <details className="intraday-monitor-filter-area">
                  <summary>
                    {view === "stocks" ? "当前筛选范围" : "板型与指标筛选"}
                    <span>
                      {filters.board === "all"
                        ? "全部板型"
                        : (boardLabels[filters.board] ?? "板型待核验")}
                      {(filters.min ||
                        filters.max ||
                        filters.unknown === "only") &&
                        ` · ${metricLabels[filters.metric]}已筛选`}
                      {filterIssue && " · 检查筛选范围"}
                    </span>
                  </summary>
                  <div className="intraday-monitor-filter-controls">
                    <label>
                      板型
                      <select
                        aria-label="筛选股票板型"
                        value={filters.board}
                        onChange={(event) =>
                          setFilters({
                            ...filterChoices,
                            board: event.target.value,
                          })
                        }
                      >
                        <option value="all">全部板型</option>
                        {Object.entries(boardLabels).map(([key, title]) => (
                          <option key={key} value={key}>
                            {title}
                          </option>
                        ))}
                        <option value="unknown">板型待核验</option>
                      </select>
                    </label>
                    <label>
                      指标
                      <select
                        aria-label="筛选指标"
                        value={filters.metric}
                        onChange={(event) =>
                          setFilters({
                            ...filterChoices,
                            metric: event.target.value,
                            min: "",
                            max: "",
                          })
                        }
                      >
                        {Object.entries(metricLabels).map(([key, title]) => (
                          <option key={key} value={key}>
                            {title}
                          </option>
                        ))}
                      </select>
                    </label>
                    {(["min", "max"] as const).map((bound) => {
                      const lower = bound === "min";
                      const dateRange = filters.metric === "last_limit_up_date";
                      const label = dateRange
                        ? lower
                          ? "起始日期"
                          : "截至日期"
                        : lower
                          ? "最小值"
                          : "最大值";
                      const setBound = (value: string) =>
                        setFilters({ ...filterChoices, [bound]: value });
                      return (
                        <label key={bound}>
                          {label}
                          {dateRange ? (
                            <DatePicker
                              ariaLabel={`最近涨停${label}`}
                              title={`最近涨停${label}`}
                              value={filters[bound]}
                              placeholder="不限"
                              min={
                                lower
                                  ? "0001-01-01"
                                  : filters.min || "0001-01-01"
                              }
                              max={lower ? filters.max || day : day}
                              onChange={setBound}
                              disabled={filters.unknown === "only"}
                              clearable
                            />
                          ) : (
                            <input
                              aria-label={`指标${label}`}
                              type="number"
                              step={
                                filters.metric.includes("pct") ? "any" : "1"
                              }
                              placeholder="不限"
                              value={filters[bound]}
                              disabled={filters.unknown === "only"}
                              onChange={(event) => setBound(event.target.value)}
                            />
                          )}
                        </label>
                      );
                    })}
                    <label>
                      缺值处理
                      <select
                        aria-label="筛选未知指标"
                        value={filters.unknown}
                        onChange={(event) =>
                          setFilters({
                            ...filterChoices,
                            unknown: event.target.value,
                          })
                        }
                      >
                        <option value="range">按区间（未设则不限）</option>
                        <option value="include">区间内及未知</option>
                        <option value="only">只看未知</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn small"
                      onClick={resetFilters}
                    >
                      重置筛选
                    </button>
                  </div>
                  {filterIssue && (
                    <p className="intraday-monitor-filter-error" role="alert">
                      {filterIssue}
                    </p>
                  )}
                  <p>
                    行业 / 概念与历史指标取当前已发布行情日{" "}
                    {chartAsOf || "待核验"}
                    。涨幅筛选优先使用当日正式收盘，发布前使用最新盘中采样。“—”保持未知。
                  </p>
                </details>
                {view === "events" && eventsReady && (
                  <MonitorEventTopicSummary
                    rows={visibleEvents}
                    topicDate={chartAsOf}
                    selectedTopicId={filters.topicId || undefined}
                    onLocate={(instrumentId) => setRowJump({ instrumentId })}
                  />
                )}
              </div>
            )}
            {view === "events" && (
              <>
                {events.error && (
                  <ErrorBox message={events.error} retry={events.reload} />
                )}
                {!!events.data && !eventScopeMatches && !events.loading && (
                  <ErrorBox
                    message="提醒日期、类型或监控来源与当前选择不一致，请重新读取。"
                    retry={events.reload}
                  />
                )}
                {eventScopeMatches && !eventsComplete && !events.loading && (
                  <ErrorBox
                    message="全天提醒尚未完整读取，暂无法显示排行或一键已读。"
                    retry={events.reload}
                  />
                )}
                <div className="monitor-event-results-toolbar">
                  {eventsReady && (
                    <div className="monitor-event-result-count" role="status">
                      <strong>
                        {num(
                          new Set(visibleEvents.map((row) => row.instrument_id))
                            .size,
                          0,
                        )}{" "}
                        只股票
                      </strong>
                      <span>{num(visibleEvents.length, 0)} 条记录</span>
                      {visibleEvents.length !== events.data?.total && (
                        <span>
                          {historicalEvents ? eventsDay : "今日"}留档{" "}
                          {num(events.data?.total, 0)} 条
                        </span>
                      )}
                      {hasClosingSample && <span>确认截至 15:00 收盘采样</span>}
                    </div>
                  )}
                  <div
                    className="monitor-event-view-toggle"
                    role="group"
                    aria-label="提醒展示方式"
                  >
                    <button
                      type="button"
                      className={`btn small ${eventDisplay === "stocks" ? "selected" : ""}`}
                      aria-pressed={eventDisplay === "stocks"}
                      onClick={() => {
                        setEventDisplay("stocks");
                        setRowJump(undefined);
                      }}
                    >
                      按股票汇总
                    </button>
                    <button
                      type="button"
                      className={`btn small ${eventDisplay === "events" ? "selected" : ""}`}
                      aria-pressed={eventDisplay === "events"}
                      onClick={() => {
                        setEventDisplay("events");
                        setRowJump(undefined);
                      }}
                    >
                      逐条记录
                    </button>
                  </div>
                  <details className="monitor-event-guide">
                    <summary>读表说明</summary>
                    <div>
                      <p className="monitor-event-legend">
                        <span>走强</span>
                        <span>走弱</span>
                        <span>警示</span>
                      </p>
                      <p>
                        提醒类型按所选来源计条数，战术形态按股票去重。全天留档包含已回落和保持待核验的提醒。
                      </p>
                      <p>
                        点击「提醒与行情」按涨幅排序，优先采用正式收盘。
                        {chartAsOf
                          ? `点击股票名可查看截至 ${chartAsOf} 的已发布日K。`
                          : "正式日K日期尚未就绪。"}
                      </p>
                      <p>
                        {historicalEvents
                          ? "历史留档保留原触发、依据和已读状态。"
                          : "点击“标为已读”才更新已读。新变化会保留未读。"}
                      </p>
                    </div>
                  </details>
                </div>
                {eventsReady &&
                  !historicalEvents &&
                  eventType === "active_strength" &&
                  !allEvents.length && (
                    <p className="intraday-monitor-caption">
                      {batch?.valid_count > 0
                        ? "最新采样暂无仍满足条件的确认。"
                        : "当日有效盘中采样待核验。"}
                    </p>
                  )}
                {events.loading && !eventsReady ? (
                  <Loading />
                ) : eventsReady ? (
                  <div className="intraday-monitor-compact-table intraday-monitor-events-table">
                    {eventDisplay === "stocks" ? (
                      <MonitorEventGroups
                        key={eventsDay}
                        rowJump={rowJump}
                        rows={visibleEvents}
                        metadataColumns={[...eventMetadataColumns, factsColumn]}
                        busy={!!busy}
                        onStockNavigate={chartAsOf ? openStock : undefined}
                        onEvidence={(row) =>
                          setDetail({ kind: "evidence", row })
                        }
                        onMarkRead={
                          historicalEvents
                            ? undefined
                            : (rows) => void markRead(rows)
                        }
                        emptyTitle={emptyEventTitle}
                        emptyDescription={emptyEventDescription}
                        emptyAction={
                          dayHasEvents ? resetFilterAction : undefined
                        }
                      />
                    ) : (
                      <Table
                        rows={visibleEvents}
                        rowKey="event_id"
                        rowJump={rowJump}
                        pageSize={20}
                        initialSort={{ key: "first_seen_at_ms", order: "desc" }}
                        showStockCode
                        onStockNavigate={chartAsOf ? openStock : undefined}
                        columns={[
                          { key: "name", title: "股票" },
                          {
                            ...monitorTodayChangeColumn,
                            title: "提醒与行情",
                            render: (_, row) => (
                              <MonitorSignalPrice
                                row={row}
                                historical={historicalEvents}
                              />
                            ),
                          },
                          ...eventMetadataColumns,
                          {
                            key: "title",
                            title: "盘中提醒",
                            render: (_, event) => (
                              <div className="intraday-monitor-event-title">
                                <MonitorTypeBadge
                                  domain="event"
                                  value={event.type}
                                />
                                <span className="intraday-monitor-meta-line">
                                  <Badge
                                    tone={event.unread ? "warn" : "neutral"}
                                  >
                                    {event.unread ? "未读" : "已读"}
                                  </Badge>{" "}
                                  <Badge>
                                    {monitorVolumePace(event.volume_pace) ||
                                      (event.phase === "holding"
                                        ? "再次采样仍满足"
                                        : "首次观察")}
                                  </Badge>
                                  {event.setup_label && (
                                    <Badge>{event.setup_label}</Badge>
                                  )}
                                </span>
                              </div>
                            ),
                          },
                          {
                            key: "first_seen_at_ms",
                            title: "触发时间",
                            render: (value) => <TableTime value={value} />,
                          },
                          factsColumn,
                          {
                            key: "confirmed_at_ms",
                            title: "确认时间",
                            render: (value) => <TableTime value={value} />,
                          },
                          {
                            key: "sources",
                            title: "价位依据",
                            sortable: false,
                            render: (_, event) => (
                              <button
                                className="intraday-monitor-detail-link"
                                onClick={() =>
                                  setDetail({ kind: "evidence", row: event })
                                }
                              >
                                查看{" "}
                                {Array.isArray(event.sources)
                                  ? event.sources.length
                                  : "—"}{" "}
                                项依据
                              </button>
                            ),
                          },
                          ...(!historicalEvents
                            ? [
                                {
                                  key: "read_action",
                                  title: "已读操作",
                                  sortable: false,
                                  render: (_: unknown, event: Row) => (
                                    <button
                                      type="button"
                                      className="btn small"
                                      disabled={!!busy || event.unread !== true}
                                      onClick={() => void markRead([event])}
                                    >
                                      {event.unread ? "标为已读" : "已读"}
                                    </button>
                                  ),
                                },
                              ]
                            : []),
                        ]}
                        emptyTitle={emptyEventTitle}
                        emptyDescription={emptyEventDescription}
                        emptyAction={
                          dayHasEvents ? resetFilterAction : undefined
                        }
                      />
                    )}
                  </div>
                ) : null}
              </>
            )}
            {view === "stocks" && (
              <div className="intraday-monitor-stock-coverage">
                <div
                  className="intraday-monitor-stock-coverage-copy"
                  role="status"
                >
                  <strong ref={stockCoverageTitle} tabIndex={-1}>
                    {stockNotice.title}
                  </strong>
                  {stockNotice.reason && <p>{stockNotice.reason}</p>}
                  {showingLastStockRead ? (
                    <p title={stockReadError}>
                      本次读取未更新，仍显示上次完整名单。
                    </p>
                  ) : stockRefreshing ? (
                    <p>正在重新读取，仍显示上次完整名单。</p>
                  ) : null}
                  {stocksReady && (
                    <>
                      {pendingOnly ? (
                        <p>
                          当前范围 {num(matchingStocks.length, 0)} 只待采样。
                        </p>
                      ) : (
                        matchingStocks.length > 0 && (
                          <p>
                            当前范围 {num(matchingStocks.length, 0)} 只
                            {stockStates
                              .filter((key) => stockStateCounts[key])
                              .map(
                                (key) =>
                                  ` · ${monitorType("stock", key).label} ${num(stockStateCounts[key], 0)} 只`,
                              )}
                          </p>
                        )
                      )}
                      <p>
                        全池名单已加载 {num(stocks.length, 0)} /{" "}
                        {num(stockData?.counts.stocks, 0)}{" "}
                        只（板型、搜索和指标筛选前）。
                      </p>
                    </>
                  )}
                  {pausedStockSetup && (
                    <p>
                      形态筛选「{pausedStockSetup.label}
                      」已暂停，当前采样范围没有可筛选形态。
                    </p>
                  )}
                </div>
                <div className="intraday-monitor-stock-coverage-actions">
                  {stocksReady && !matchingStocks.length ? (
                    stocks.length ? (
                      resetFilterAction
                    ) : (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setView("settings")}
                      >
                        查看采集设置
                      </button>
                    )
                  ) : stockState !== "default" && stocksReady ? (
                    <button
                      type="button"
                      className="btn small"
                      aria-controls="intraday-monitor-stocks-results"
                      aria-expanded={pendingOnly ? true : undefined}
                      onClick={() => {
                        setStockState("default");
                        setRowJump(undefined);
                        stockCoverageTitle.current?.focus();
                      }}
                    >
                      返回默认列表
                    </button>
                  ) : pendingOnly ? (
                    <button
                      type="button"
                      className="btn small"
                      aria-controls="intraday-monitor-stocks-results"
                      aria-expanded={false}
                      onClick={() => setStockState("pending")}
                    >
                      查看待采样股票
                    </button>
                  ) : null}
                  {pausedStockSetup && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        setStockSetup("all");
                        setRowJump(undefined);
                        stockCoverageTitle.current?.focus();
                      }}
                    >
                      清除形态筛选
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn small"
                    aria-disabled={overview.loading || undefined}
                    onClick={() => {
                      if (!overview.loading) refresh();
                    }}
                  >
                    <RefreshCw size={14} />
                    {stockReadError || stockDateMismatch
                      ? "重新读取"
                      : "刷新已保存结果"}
                  </button>
                </div>
              </div>
            )}
            {view === "stocks" && showStockTable && (
              <div id="intraday-monitor-stocks-results">
                {(Object.keys(stockStateCounts).length > 1 ||
                  hasStockSetups) && (
                  <div className="intraday-monitor-stock-filters">
                    {Object.keys(stockStateCounts).length > 1 && (
                      <MonitorTypeFilter
                        domain="stock"
                        value={pickedStockState}
                        onChange={(value) => {
                          setStockState(value);
                          setRowJump(undefined);
                        }}
                        values={matchingStocks.map((row) => row.state)}
                        label="筛选采样状态"
                        scopeLabel=""
                      />
                    )}
                    {hasStockSetups && (
                      <MonitorSetupFilter
                        value={pickedStockSetup}
                        onChange={(value) => {
                          setStockSetup(value);
                          setRowJump(undefined);
                        }}
                        rows={scopedStocks}
                        availableOnly
                      />
                    )}
                  </div>
                )}
                {visibleStocks.length > 0 && (
                  <p className="intraday-monitor-caption">
                    列表显示 {num(visibleStocks.length, 0)} 只
                    {pickedStockState !== "all" &&
                      ` · ${monitorType("stock", pickedStockState).label}`}{" "}
                    · 默认按今日涨幅降序，缺值排末。
                  </p>
                )}
                <MonitorEventTopicSummary
                  rows={visibleStocks}
                  topicDate={chartAsOf}
                  selectedTopicId={filters.topicId || undefined}
                  onLocate={(instrumentId) => setRowJump({ instrumentId })}
                  stock
                />
                <div className="intraday-monitor-compact-table intraday-monitor-stocks-table">
                  <Table
                    rows={visibleStocks}
                    rowJump={rowJump}
                    rowKey="instrument_id"
                    pageSize={20}
                    initialSort={{ key: "change_pct", order: "desc" }}
                    showStockCode
                    onStockNavigate={chartAsOf ? openStock : undefined}
                    columns={[
                      { key: "name", title: "股票" },
                      {
                        key: "change_pct",
                        title: "今日涨幅",
                        sortable: true,
                        sortValue: (row) =>
                          monitorChangeValue(row, "change_pct"),
                        description:
                          "当日正式收盘发布后按收盘涨幅排序，发布前按盘中采样涨幅，未知排末",
                        render: (_, row) => (
                          <MonitorTodayChange row={row} stock />
                        ),
                      },
                      {
                        key: "latest_price",
                        title: "最近采样价",
                        render: (value) => num(value, 4),
                      },
                      {
                        key: "last_observed_at_ms",
                        title: "采样时间",
                        description:
                          "北京时间。缺报时显示采样尝试时间（如有），报价仍为空",
                        render: (value) => <TableTime value={value} />,
                      },
                      ...metadataColumns,
                      {
                        key: "origins",
                        title: "关注来源",
                        sortable: false,
                        render: (_, row) => (
                          <div className="tags intraday-monitor-origins">
                            {(Array.isArray(row.origins)
                              ? row.origins
                              : []
                            ).map((origin: string) => (
                              <Badge key={origin}>
                                {displayOrigins[origin] || "来源待核验"}
                              </Badge>
                            ))}
                          </div>
                        ),
                      },
                      { key: "strategy_count", title: "跟踪策略数" },
                      { key: "level_count", title: "有效价位数" },
                      factsColumn,
                      {
                        key: "state",
                        title: "采样状态",
                        render: (_, row) => (
                          <div className="intraday-monitor-stock-state">
                            <MonitorTypeBadge
                              domain="stock"
                              value={row.state}
                            />
                            {row.setup_label && (
                              <Badge>{row.setup_label}</Badge>
                            )}
                            {row.intraday_weakness?.label && (
                              <span
                                className="intraday-monitor-meta-line muted"
                                title="仅作盘中走弱标记，不发提醒；盘后由跟踪价区复核统一处理"
                              >
                                <Badge>{row.intraday_weakness.label}</Badge>
                              </span>
                            )}
                            {row.reason && (
                              <button
                                className="intraday-monitor-detail-link intraday-monitor-state-reason"
                                title={row.reason}
                                onClick={() =>
                                  setDetail({ kind: "state", row, stockDay })
                                }
                              >
                                {row.reason}
                              </button>
                            )}
                          </div>
                        ),
                      },
                    ]}
                    emptyTitle="没有匹配的监控股票"
                    emptyDescription={
                      pickedStockSetup === "all" && pickedStockState !== "all"
                        ? `当前采样状态「${monitorType("stock", pickedStockState).label}」没有匹配。可返回默认列表查看当前范围。`
                        : "可调整形态或采样状态，也可清空筛选。"
                    }
                    emptyAction={resetFilterAction}
                  />
                </div>
              </div>
            )}
            {view === "stocks" && !showStockTable && (
              <div id="intraday-monitor-stocks-results" hidden />
            )}
            {view === "heat" && (
              <IntradayMonitorHeat
                stocks={visibleStocks}
                events={allEvents}
                topicDate={chartAsOf}
                tradeDate={stockDay}
                chartAsOf={chartAsOf}
                closeDate={data?.close_date === stockDay ? stockDay : undefined}
                eventsLoaded={allEvents.length}
                eventsTotal={eventScopeMatches ? events.data?.total : undefined}
                onTopic={openHeatTopic}
                onStock={openStock}
                onSector={onSector}
              />
            )}
            {view === "boards" && (
              <>
                <div className="intraday-monitor-event-display">
                  <label>
                    板况口径{" "}
                    <select
                      aria-label="板况口径"
                      value={boardMode}
                      onChange={(event) => {
                        setBoardMode(event.target.value);
                        setBoardObservation("all");
                      }}
                    >
                      <option value="auto">正式收盘优先</option>
                      <option value="intraday">盘中观察</option>
                    </select>
                  </label>
                </div>
                {boards.error && (
                  <ErrorBox message={boards.error} retry={boards.reload} />
                )}
                {boards.loading && !boardSnapshot ? (
                  <Loading />
                ) : (
                  <>
                    <p className="intraday-monitor-caption">
                      {closingBoards && boardSnapshot?.published_at
                        ? `正式收盘 ${stockDay} · 发布 ${monitorTime(Date.parse(boardSnapshot.published_at))} · `
                        : boardSnapshot?.observed_at
                          ? `观察时间 ${monitorTime(Date.parse(boardSnapshot.observed_at))} · ${boardSnapshot.source_label || "盘中观察"} · `
                          : ""}
                      {boardSnapshot?.notice || "仅列出已有来源证据的板况。"}{" "}
                      当前匹配 {visibleBoardObservations.length} 只 /
                      其他条件匹配 {matchingBoardObservations.length} 只。
                    </p>
                    <div className="intraday-monitor-compact-table">
                      <Table
                        rows={visibleBoardObservations}
                        rowKey="instrument_id"
                        pageSize={20}
                        showStockCode
                        onStockNavigate={chartAsOf ? openStock : undefined}
                        columns={[
                          { key: "name", title: "股票" },
                          {
                            key: "board_observation_type",
                            title: "已核验板况",
                            render: (value, row) =>
                              closingBoards && row.close ? (
                                <MonitorCloseBoard close={row.close} />
                              ) : (
                                <MonitorTypeBadge
                                  domain="board"
                                  value={value}
                                />
                              ),
                          },
                          ...(closingBoards
                            ? [
                                {
                                  ...monitorCloseColumn,
                                  title: "收盘涨幅",
                                  render: (_: unknown, row: Row) => (
                                    <span
                                      className={tone(row.close?.change_pct)}
                                    >
                                      {percent(row.close?.change_pct)}
                                    </span>
                                  ),
                                },
                              ]
                            : [
                                {
                                  key: "board_observed_at_ms",
                                  title: "观察时间",
                                  render: (value: unknown) => (
                                    <TableTime value={value} />
                                  ),
                                },
                              ]),
                          ...metadataColumns,
                        ]}
                        emptyTitle={
                          boardSnapshot?.observed_at
                            ? "当前筛选暂无已核验板况"
                            : "当天暂无可核验的板况快照"
                        }
                        emptyAction={
                          boardSnapshot?.items?.length
                            ? resetFilterAction
                            : undefined
                        }
                      />
                    </div>
                  </>
                )}
              </>
            )}
            {view === "settings" && (
              <div className="intraday-monitor-settings">
                {!draft ? (
                  <Empty
                    title="完整采集设置待读取"
                    description="设置未完整读取前不能修改。"
                  />
                ) : (
                  <>
                    <label className="intraday-monitor-enable">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        disabled={
                          !!busy || !active || (workerOffline && !draft.enabled)
                        }
                        onChange={(event) =>
                          change("enabled", event.target.checked)
                        }
                      />
                      <span>
                        <strong>开启每 10 分钟盘中监控</strong>
                        <small>
                          {workerOffline
                            ? "采集进程未在线。可以保存股票范围和提醒依据。"
                            : "保存后由服务端在已核验交易日和有效时段运行，关闭页面仍可执行。"}
                        </small>
                      </span>
                    </label>
                    <fieldset disabled={!!busy || !active}>
                      <legend>股票范围（合并去重）</legend>
                      {Object.entries(originLabels).map(([key, title]) => (
                        <label key={key}>
                          <input
                            type="checkbox"
                            checked={draft.scopes[key]}
                            onChange={(event) => {
                              setDraft({
                                ...draft,
                                scopes: {
                                  ...draft.scopes,
                                  [key]: event.target.checked,
                                },
                              });
                              setDirty(true);
                              setNotice("");
                            }}
                          />
                          {title}
                          <small>
                            {key === "gainers_30d" &&
                            data?.counts?.[key] == null
                              ? "待准备"
                              : num(data?.counts?.[key], 0)}
                          </small>
                        </label>
                      ))}
                    </fieldset>
                    {draft.enabled &&
                      draft.scopes.gainers_30d &&
                      data?.counts?.gainers_30d == null &&
                      data?.settings?.scopes?.gainers_30d === false && (
                        <p className="muted">
                          30
                          日涨幅榜名单尚未准备，这次勾选还未保存。取消勾选即可保存其他监控范围。
                        </p>
                      )}
                    <p>
                      涨幅榜取最新已发布行情日的近30交易日收益前1000，只影响盘中监控名单。各范围合计去重后最多2000只，超限时请缩小范围；开启总开关并保存后才会采样。
                    </p>
                    <fieldset disabled={!!busy || !active}>
                      <legend>旧版当日计划衔接</legend>
                      <label>
                        <input
                          aria-label="沿用旧版两只当日计划"
                          type="checkbox"
                          checked={draft.legacy_core_plan}
                          onChange={(event) =>
                            change("legacy_core_plan", event.target.checked)
                          }
                        />
                        沿用旧版两只当日计划
                      </label>
                      <p>
                        新用户默认关闭。关闭并保存后，策略、手动画线等监控范围不再自动加入旧版两只候选；已保存的旧计划与历史记录继续保留。已有配置的原开关以服务端返回值为准。
                      </p>
                      <p>
                        <a href="#core-observation">打开独立核心观察</a>
                        查看持续观察、情绪与趋势路径、证伪和5分钟看板。
                      </p>
                    </fieldset>
                    <fieldset disabled={!!busy || !active}>
                      <legend>提醒依据</legend>
                      <label>
                        <input
                          type="checkbox"
                          checked={draft.manual_enabled}
                          onChange={(event) =>
                            change("manual_enabled", event.target.checked)
                          }
                        />
                        手动画线
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={draft.automatic_enabled}
                          onChange={(event) =>
                            change("automatic_enabled", event.target.checked)
                          }
                        />
                        默认支撑 / 压力价位
                      </label>
                      <p>
                        同方向的手动画线与自动区间重叠时，优先采用手动画线。
                      </p>
                    </fieldset>
                    <fieldset disabled={!!busy || !active}>
                      <legend>默认重点监控形态</legend>
                      {MONITOR_SETUPS.map(({ key, label }) => (
                        <label key={key}>
                          <input
                            type="checkbox"
                            aria-label={label}
                            checked={draft.setup_modes.includes(key)}
                            onChange={(event) =>
                              change(
                                "setup_modes",
                                event.target.checked
                                  ? [...draft.setup_modes, key]
                                  : draft.setup_modes.filter(
                                      (mode: string) => mode !== key,
                                    ),
                              )
                            }
                          />
                          {label}
                        </label>
                      ))}
                      <p>
                        有手动画线的股票仍会评估；其余股票按所选形态判断提醒。
                      </p>
                    </fieldset>
                    {settingsChanged && (
                      <Warning>
                        设置已在其他位置变化。请放弃本地修改并重新读取，再进行调整。
                      </Warning>
                    )}
                    <div className="intraday-monitor-setting-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={
                          !dirty || !!busy || !active || settingsChanged
                        }
                        onClick={() => void saveSettings()}
                      >
                        {busy === "settings" ? <Spinner /> : <Save size={15} />}
                        保存采集设置
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={!!busy}
                        onClick={() => {
                          setDirty(false);
                          setDraft(monitorSettingsValue(data?.settings));
                          setError("");
                          setNotice("");
                          overview.reload();
                        }}
                      >
                        放弃修改并重新读取
                      </button>
                      {dirty && <span className="muted">尚未保存</span>}
                    </div>
                  </>
                )}
                <p>
                  普通采样保留 {num(data?.retention?.samples_sessions, 0)}{" "}
                  个交易日；提醒及其必要证据保留{" "}
                  {num(data?.retention?.events_sessions, 0)}{" "}
                  个交易日。有效引用可能延长必要证据保留。
                </p>
                {batch?.reason && <p>最近批次说明：{batch.reason}</p>}
              </div>
            )}
          </Panel>
          {view !== "stocks" && (
            <Warning>
              <BellRing size={14} />
              {data?.notice ||
                "这是每10分钟的盘中采样提醒，两个采样点之间可能发生未捕获的穿越；再次采样满足不等于持续站稳，也不等于日K收盘确认。"}{" "}
              刷新只读取已保存结果，不发起采集。
            </Warning>
          )}
        </>
      )}
      {detail &&
        (!detail.stockDay ||
          (view === "stocks" &&
            stocksReady &&
            detail.stockDay === stockDay)) && (
          <Modal
            title={`${detail.row.name || detail.row.code || detail.row.instrument_id} · ${detailLabels[detail.kind]}`}
            onClose={() => setDetail(null)}
          >
            <div className="modal-body intraday-monitor-detail">
              <DetailContent detail={detail} topicDate={chartAsOf} />
            </div>
          </Modal>
        )}
    </div>
  );
}
