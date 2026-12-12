import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  ArrowUpRight,
  Bell,
  ChartCandlestick,
  ChevronDown,
  ChevronRight,
  FileText,
  History,
  Volume2,
} from "lucide-react";
import { Modal } from "../../components/UI";
import { createStockNavigation } from "../../components/stockNavigation";
import { useApi, type Row } from "../../lib/api";
import { integer } from "../../lib/format";
import type {
  BellSummary,
  DailySummary,
  Opportunity,
  ReadRequest,
  Stock,
} from "../watchlist/LineAlertNotice";
import type { useBellNotifications } from "../watchlist/useBellNotifications";
import { lineAlertChecks } from "../watchlist/lineAlertPresentation";
import { Field } from "./DeskControls";
import { FindInput, Seg } from "./Prototype";
import { DeskSessionContext, openDeskBell } from "./DeskSession";
import {
  bellDetails,
  bellMatches,
  bellPath,
  bellPreview,
  bellScope,
  bellState,
  bellTime,
  checkGaps,
  dailyLimit,
  hasReceipts,
  initialFilters,
  liveRevision,
  type BellFilters,
  type BellScope,
} from "./deskBellData";
import { RecordEvidence, RecordLine } from "./DeskBellRecords";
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

function ReadWarning({
  message,
  note,
  reload,
}: {
  message: string;
  note?: string;
  reload?: () => void;
}) {
  const offline = /Failed to fetch|NetworkError|Load failed/i.test(message);
  return (
    <div className="desk-bell-warning" role="status">
      <p>
        {offline ? "暂时无法连接本机服务。" : message} {note}
      </p>
      {reload && (
        <button
          className="btn small"
          type="button"
          onClick={(event) => {
            // The retry button disappears as the next request starts.
            event.currentTarget
              .closest(".desk-bell")
              ?.querySelector<HTMLButtonElement>(
                '.desk-tool-tabs button[aria-pressed="true"]',
              )
              ?.focus();
            reload();
          }}
        >
          {note ? "重试" : "重新读取"}
        </button>
      )}
    </div>
  );
}

function Preferences({
  notifications: n,
  summary,
}: Pick<Props, "notifications" | "summary">) {
  const flag = (v?: boolean) => (v == null ? "待核验" : v ? "已开" : "未开");
  return (
    <section className="desk-bell-preferences" id="desk-bell-preferences">
      <div className="desk-inbox-actions">
        <button
          type="button"
          className="btn small"
          aria-pressed={n.toastEnabled}
          onClick={n.toggleToast}
        >
          <Bell size={14} />
          页内提示 · {n.toastEnabled ? "开" : "关"}
        </button>
        <button
          type="button"
          className="btn small"
          aria-pressed={n.soundEnabled}
          onClick={n.toggleSound}
        >
          <Volume2 size={14} />
          声音 · {n.soundEnabled ? "开" : "关"}
        </button>
      </div>
      {n.soundError && <p role="status">{n.soundError}</p>}
      <p>仅控制本窗口的新确认提示。打开提醒或 K 线不会标已读。</p>
      <p>
        当前盘中监控{flag(summary?.monitor_enabled)} · 核心采样
        {flag(summary?.core_sampling_enabled)}，两项独立采样。
      </p>
    </section>
  );
}

function Tracking({
  daily,
  route,
}: {
  daily: DailySummary;
  route: Props["route"];
}) {
  const digest = daily.tracking_digest;
  if (!digest) return null;
  return (
    <button
      className="desk-tracking-summary"
      type="button"
      onClick={() => route("tracking")}
    >
      <span>
        策略跟踪池变化 <ChevronRight size={16} />
      </span>
      <span>
        <small>
          进入破位观察 <b>{integer(digest.entered_level_watch_stocks)}</b> 只
        </small>
        <small>
          压力震荡 <b>{integer(digest.entered_resistance_watch_stocks)}</b> 只
        </small>
        <small>
          收回正常 <b>{integer(digest.recovered_normal_stocks)}</b> 只
        </small>
      </span>
    </button>
  );
}

function Checks({ data, day }: { data: Row; day: string }) {
  const checks = lineAlertChecks(data);
  return (
    <section className="desk-bell-checks">
      {(["manual_line", "automatic_price_volume"] as const).map((source) => {
        const check = checks.find((c) => c.source === source)?.check;
        const valid =
          check?.business_date === day &&
          check.is_current === true &&
          !check.stale;
        const gaps =
          valid && check.unknown_count > 0
            ? checkGaps(data, day, source)
            : null;
        const label = "待核验 " + integer(check?.unknown_count) + " 项";
        return (
          <div className="desk-check-row" key={source}>
            <strong>
              {source === "manual_line" ? "手动画线" : "自动量价"}
            </strong>
            {valid ? (
              <>
                <time>核验于 {bellTime(check.checked_at_ms, day, true)}</time>
                {gaps?.size ? (
                  <details>
                    <summary>{label}</summary>
                    {[...gaps].map(([text, count]) => (
                      <p key={text}>
                        {text} · {count} 项
                      </p>
                    ))}
                    {[...gaps.values()].reduce(
                      (sum, count) => sum + count,
                      0,
                    ) !== check.unknown_count && (
                      <p>仅列本业务日可核对的原因。</p>
                    )}
                  </details>
                ) : (
                  <span>{label}</span>
                )}
              </>
            ) : (
              <span>{check?.stale ? "核验已过期" : "本业务日核验待确认"}</span>
            )}
          </div>
        );
      })}
    </section>
  );
}

function LiveStatus({ summary }: { summary: BellSummary }) {
  const batch = summary.monitor_batch;
  return (
    <>
      <p>
        {batch
          ? batch.slot_key +
            " 档 · " +
            (["running", "queued"].includes(batch.status)
              ? "采样待完成"
              : batch.valid_count
                ? batch.valid_count + " 只有效报价"
                : batch.reason ||
                  (batch.valid_count === 0 ? "本档无有效报价" : "报价待核验"))
          : "本日暂无采样批次"}
        {" · "}标记已读不改变确认状态
      </p>
      {summary.core_health?.attention && <p>{summary.core_health.label}</p>}
    </>
  );
}

// Only the existing in-memory chart return key carries the local view state.
function readReturn(key: string | undefined, scope: BellScope) {
  if (!key) return null;
  try {
    const { kind, date, id, filters, offset } = JSON.parse(key);
    if (
      kind === scope.kind &&
      date === scope.date &&
      typeof id === "string" &&
      Object.keys(initialFilters).every(
        (field) => typeof filters?.[field] === "string",
      )
    )
      return {
        id: id as string,
        filters: filters as BellFilters,
        offset: Number(offset),
      };
  } catch {
    // An obsolete key must never focus another day's stock.
  }
  return null;
}

function Inbox({ scope, props }: { scope: BellScope; props: Props }) {
  const { date, kind } = scope;
  const daily = kind === "daily",
    live = kind === "live",
    history = kind === "archive";
  const {
    reading,
    markRead,
    unread,
    readNotice,
    records,
    openRecords,
    openSignal,
  } = props;
  const session = useContext(DeskSessionContext)!;
  const available = session.dates.includes(date);
  const [back] = useState(() => readReturn(props.restore, scope));
  const [expanded, expand] = useState(back?.id || "");
  const [filters, setFilters] = useState(back?.filters ?? initialFilters);
  const [limit, setLimit] = useState(60);
  const list = useRef<HTMLUListElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const pendingReturn = useRef(back);
  const total = history
    ? scope.archive.stock_count
    : daily
      ? scope.daily.stock_total
      : records;
  const eventTotal = history
    ? scope.archive.event_count
    : daily
      ? scope.daily.total
      : null;
  const unreadKnown =
    live &&
    Number.isSafeInteger(
      scope.summary.record_unread_stock_count ??
        scope.summary.unread_stock_count,
    );
  const path = bellPath(scope);
  const revision = useMemo(
    () => (live && path ? liveRevision(scope.summary) : null),
    [scope, live, path],
  );
  const details = useApi<Row>(path, [total, eventTotal, revision]);
  const preview = useMemo(() => bellPreview(scope), [scope]);
  const full = useMemo(
    () =>
      path && !details.error ? bellDetails(scope, details.data, preview) : null,
    [scope, preview, path, details.data, details.error],
  );
  const stocks = full ?? preview;
  // Archive and daily previews contain distinct labels, not individual events.
  const individual = !!full || live;
  const loading = !!path && !full && details.loading;
  const failed = !!path && !full && !loading;
  const abbreviated = daily && !!full && scope.daily.total > dailyLimit;
  const filtered = Object.values(filters).some(Boolean);
  const { rows: visible, counts } = useMemo(
    () => bellMatches(stocks, filters, kind),
    [stocks, filters, kind],
  );
  const states = [
    ...new Set(
      stocks.flatMap((s) => s.records.map((r) => r.state || "unknown")),
    ),
  ];
  const conditions = [
    ...new Set(
      stocks.flatMap((s) => s.records.map((r) => (daily ? r.source : r.label))),
    ),
  ];
  const expandedIndex = visible.findIndex(
    ({ stock }) => stock.instrument_id === expanded,
  );
  const shown = Math.max(limit, expandedIndex + 1);

  function change(part: Partial<BellFilters>) {
    pendingReturn.current = null;
    setFilters({ ...filters, ...part });
    expand("");
    setLimit(60);
    if (list.current) list.current.scrollTop = 0;
  }

  function clearFilters() {
    change(initialFilters);
    list.current?.parentElement
      ?.querySelector<HTMLInputElement>('input[type="search"]')
      ?.focus();
  }

  useLayoutEffect(() => {
    const target = pendingReturn.current;
    if (loading || !anchor.current) return;
    const el = anchor.current;
    const frame = requestAnimationFrame(() => {
      if (target?.id === expanded) {
        if (list.current && Number.isFinite(target.offset))
          list.current.scrollTop = target.offset;
        el.focus({ preventScroll: true });
        pendingReturn.current = null;
      }
      const item = el.closest("li");
      const height = Math.min(
        list.current?.clientHeight ?? 0,
        list.current?.parentElement?.clientHeight ?? 0,
      );
      if (item && item.clientHeight <= height)
        item.scrollIntoView({ block: "nearest" });
      else el.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, expanded, expandedIndex]);

  function chart(stock: Stock) {
    if (!available) return;
    props.beforeChart(
      JSON.stringify({
        kind,
        date,
        id: stock.instrument_id,
        filters,
        offset: list.current?.scrollTop,
      }),
    );
    session.onChart(
      stock.instrument_id,
      date,
      createStockNavigation(
        visible.map((row) => row.stock),
        {
          asOf: date,
          maxChartDate: date,
          source: "market",
          label: daily ? "盘后日报" : history ? "盘中历史留档" : "盘中确认",
          scopeKey: "bell:" + kind + ":" + date,
        },
      ),
    );
  }

  return (
    <>
      <section className="desk-inbox-state">
        <div>
          <span className="desk-bell-scope" data-kind={kind}>
            {history && <History size={14} />}
            {history ? "历史留档 · 只读" : daily ? "已发布业务日" : "今日采样"}
          </span>
          <time>{date}</time>
          <span className="desk-bell-total">
            <strong>{integer(total)}</strong> 只
            {live
              ? "曾确认 · " + integer(scope.summary.stock_total) + " 只当前确认"
              : " · " + integer(eventTotal) + " 条"}
          </span>
        </div>
        {history && <p>时间为首次触发，状态截至当日，不计入今日未读。</p>}
        {daily && (
          <p>按触发日归档，显示入档时间。手动画线和自动量价分别核验。</p>
        )}
        {live && (
          <>
            <LiveStatus summary={scope.summary} />
            <div className="desk-bell-receipts">
              <Seg
                label="股票已读状态"
                value={filters.read}
                onChange={(read) => change({ read })}
                items={[
                  ["", "全部"],
                  ["unread", "未读"],
                  ["read", "已读"],
                ]}
              />
              <small>
                {unreadKnown ? integer(unread) + " 只未读" : "未读数待核"}
              </small>
              <button
                type="button"
                className="link"
                disabled={!unreadKnown || !unread || reading}
                title="覆盖当日全部符合条件的盘中确认，含未显示、已回落和待核验的记录"
                onClick={() => markRead({ scope: "all_day_records", date })}
              >
                当日全部标已读
              </button>
            </div>
            {readNotice && <p role="status">{readNotice}</p>}
          </>
        )}
      </section>
      {loading && (
        <p role="status">正在读取{daily ? "盘后核验与记录" : "全天留档"}…</p>
      )}
      {failed && (
        <ReadWarning
          message={details.error || "明细的日期、范围、数量或字段未通过核验。"}
          note={
            preview.length
              ? "仅显示摘要中的 " + preview.length + " 只股票。"
              : "仅保留摘要，明细待核验。"
          }
          reload={details.reload}
        />
      )}
      {live && !path && total > preview.length && (
        <p>摘要仅列出 {preview.length} 只，其余记录可在盘中监控中核对。</p>
      )}
      {abbreviated && (
        <p>仅可读取最近 {dailyLimit} 条，筛选和逐股计数限已加载记录。</p>
      )}
      {(!!stocks.length || filtered) && (
        <div className="desk-bell-tools">
          <div
            role="search"
            aria-label="筛选行情提醒"
            aria-keyshortcuts="Meta+K Control+K /"
            title="按 /、⌘K 或 Ctrl+K 搜索，↑↓ 选股，回车展开"
          >
            <FindInput
              value={filters.query}
              change={(query) => change({ query })}
              label="筛选提醒股票"
              placeholder="名称、代码或拼音"
            />
            <Field
              short
              label={daily ? "提醒来源" : "触发条件"}
              value={filters.condition}
              change={(condition) => change({ condition })}
              items={[
                ["", daily ? "全部来源" : "全部条件"],
                ...conditions.map((c) => [c, c] as const),
              ]}
            />
          </div>
          {individual && (
            <div
              className="desk-bell-filters"
              role="group"
              aria-label="筛选触发状态"
            >
              {[
                "",
                "active",
                "faded",
                "pending",
                "weak",
                "quiet",
                "triggered",
                "invalidated",
                "unknown",
              ]
                .filter((s) => !s || states.includes(s) || filters.state === s)
                .map((state) => (
                  <button
                    key={state}
                    type="button"
                    aria-pressed={state === filters.state}
                    onClick={() => change({ state })}
                  >
                    {state ? bellState(state, history) : "全部状态"}
                    <span>{counts.get(state) ?? 0}</span>
                  </button>
                ))}
            </div>
          )}
          {filtered && (
            <div className="desk-bell-match">
              <p role="status">
                匹配 {visible.length} 只
                {individual && " · " + (counts.get(filters.state) ?? 0) + " 条"}
              </p>
              <button type="button" className="link" onClick={clearFilters}>
                清空筛选
              </button>
            </div>
          )}
        </div>
      )}
      <ul
        ref={list}
        className="desk-inbox-list"
        aria-label={daily ? "盘后提醒股票" : "盘中确认股票"}
      >
        {visible.slice(0, shown).map(({ stock, records: matched }) => {
          const id = stock.instrument_id;
          const name = stock.name || stock.code || id;
          const open = expanded === id;
          const opportunity = stock.opportunity;
          const core = opportunity?.signals.some(
            (s) => s.source === "core_observation",
          );
          const chartLabel = available ? "当日 K 线" : "收盘待发布";
          return (
            <li key={id}>
              <div className="desk-bell-stock">
                <button
                  type="button"
                  className="desk-inbox-row"
                  aria-expanded={open}
                  ref={open ? anchor : undefined}
                  onClick={() => {
                    pendingReturn.current = null;
                    expand(open ? "" : id);
                  }}
                >
                  <span className="desk-bell-identity">
                    <strong>{name}</strong>
                    <small>{stock.code || id.split(".")[0]}</small>
                    {live && (
                      <small data-unread={stock.unread}>
                        {stock.unread === true
                          ? "未读"
                          : stock.unread === false
                            ? "已读"
                            : "回执待核"}
                      </small>
                    )}
                  </span>
                  <span className="desk-bell-lines">
                    {(individual ? matched.slice(0, 2) : matched).map(
                      (record, i) => (
                        <RecordLine key={i} record={record} scope={scope} />
                      ),
                    )}
                    {individual && matched.length > 2 && (
                      <small>另有 {matched.length - 2} 条</small>
                    )}
                  </span>
                  <span className="desk-bell-count">
                    {stock.count != null && (
                      <small>
                        {individual ? matched.length : stock.count} 条
                      </small>
                    )}
                    <ChevronDown size={14} />
                  </span>
                </button>
                {!open && (
                  <button
                    className="desk-bell-chart"
                    type="button"
                    disabled={!available}
                    aria-label={name + " · " + chartLabel}
                    title={
                      available
                        ? name + " · " + date + " K 线"
                        : "该日尚无已发布收盘行情"
                    }
                    onClick={() => chart(stock)}
                  >
                    <ChartCandlestick size={17} />
                  </button>
                )}
              </div>
              {open && (
                <div className="desk-inbox-detail">
                  {individual && matched.length !== stock.records.length && (
                    <p>该股全部 {stock.records.length} 条记录</p>
                  )}
                  {stock.records.map((record, i) => (
                    <RecordEvidence
                      key={
                        record.signal?.event_id || record.event?.event_id || i
                      }
                      record={record}
                      scope={scope}
                    />
                  ))}
                  {!individual && (
                    <p>
                      {loading
                        ? "明细读取中…"
                        : "摘要未提供逐条依据，请重试或查看完整记录。"}
                    </p>
                  )}
                  <div className="desk-inbox-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => chart(stock)}
                      disabled={!available}
                    >
                      <ChartCandlestick size={15} />
                      {chartLabel}
                    </button>
                    {!daily && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          opportunity
                            ? openSignal(opportunity, date)
                            : openRecords(date, id)
                        }
                      >
                        {core ? "核心观察记录" : "查看原记录"}
                        <ArrowUpRight size={13} />
                      </button>
                    )}
                    {core &&
                      opportunity?.signals.some(
                        (s) => s.source === "intraday_monitor",
                      ) && (
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => openRecords(date, id)}
                        >
                          盘中监控记录
                        </button>
                      )}
                    {live && opportunity && hasReceipts(opportunity) && (
                      <button
                        className="btn small"
                        type="button"
                        disabled={reading}
                        aria-label={name + "标已读"}
                        onClick={() => markRead(opportunity.ack_tokens)}
                      >
                        本股标已读
                      </button>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
        {visible.length > shown && (
          <li>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setLimit(shown + 60);
                requestAnimationFrame(() =>
                  list.current
                    ?.querySelectorAll<HTMLButtonElement>(".desk-inbox-row")
                    [shown]?.focus(),
                );
              }}
            >
              再显示 {Math.min(60, visible.length - shown)} 只
            </button>
          </li>
        )}
      </ul>
      {!visible.length &&
        !loading &&
        (filtered ? (
          <div className="desk-inbox-empty">
            <p>已加载记录中没有匹配的股票。</p>
          </div>
        ) : total === 0 && !failed ? (
          <div className="desk-inbox-empty">
            {daily ? <FileText size={23} /> : <Activity size={23} />}
            <strong>
              {daily ? "该业务日暂无已留存的提醒" : "当日暂无盘中确认记录"}
            </strong>
            {!daily && <p>采样缺口和未开启的监控不会补记为确认。</p>}
          </div>
        ) : (
          !failed && <p role="status">记录明细待核验。</p>
        ))}
      {daily && full && details.data && (
        <Checks data={details.data} day={date} />
      )}
      {daily && <Tracking daily={scope.daily} route={props.route} />}
    </>
  );
}

export default function DeskBell(props: Props) {
  const {
    tab,
    choose,
    close,
    status,
    summary,
    daily,
    route,
    dailyRecords,
    openRecords,
  } = props;
  const intra = tab === "intraday";
  const scope = useMemo(
    () => bellScope(tab, summary, daily),
    [tab, summary, daily],
  );
  const [settings, showSettings] = useState(false);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = body.current;
    const dialog = root?.closest<HTMLElement>('[role="dialog"]');
    if (!root || !dialog) return;
    function handleKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        e.keyCode === 229 ||
        !(e.target instanceof HTMLElement) ||
        e.target.closest('[role="dialog"]') !== dialog
      )
        return;
      const search = root!.querySelector<HTMLInputElement>(
        'input[type="search"]',
      );
      if (
        search &&
        ((e.key === "/" &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.target.closest("input,select,textarea")) ||
          (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)))
      ) {
        e.preventDefault();
        search.focus();
        search.select();
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      const row = e.target.closest(".desk-inbox-row");
      if (!row && !(e.target === search && e.key === "ArrowDown")) return;
      const rows = [
        ...root!.querySelectorAll<HTMLButtonElement>(".desk-inbox-row"),
      ];
      const index = rows.findIndex((el) => el === row);
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        e.preventDefault();
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? rows.length - 1
              : index + (e.key === "ArrowUp" ? -1 : 1);
        (next < 0 ? search : rows[next])?.focus();
      }
    }
    dialog.addEventListener("keydown", handleKey);
    return () => dialog.removeEventListener("keydown", handleKey);
  }, []);

  return (
    <Modal
      title="行情提醒"
      onClose={close}
      actions={
        intra && (
          <button
            className="desk-bell-settings"
            type="button"
            aria-expanded={settings}
            aria-controls="desk-bell-preferences"
            onClick={() => showSettings(!settings)}
          >
            <Bell size={14} />
            接收方式
            <ChevronDown size={14} />
          </button>
        )
      }
    >
      <div
        ref={body}
        className="modal-body desk-bell"
        id="today-line-alerts-popover"
      >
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
            onClick={() => {
              showSettings(false);
              choose("daily");
            }}
          >
            <FileText size={15} />
            盘后日报
          </button>
        </div>
        {intra && settings && (
          <Preferences notifications={props.notifications} summary={summary} />
        )}
        {status || !scope ? (
          <ReadWarning
            message={status || "提醒日期或范围无法核验。"}
            reload={
              status.startsWith("正在读取")
                ? undefined
                : () => {
                    openDeskBell();
                    choose(tab);
                  }
            }
          />
        ) : (
          <Inbox key={scope.kind + scope.date} scope={scope} props={props} />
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
          data-primary={intra}
          onClick={() =>
            intra && scope ? openRecords(scope.date) : route("monitor")
          }
        >
          盘中监控
          <ArrowUpRight size={14} />
        </button>
        <button
          type="button"
          className="btn"
          data-primary={!intra}
          onClick={dailyRecords}
        >
          行情提醒记录
          <ArrowUpRight size={14} />
        </button>
      </div>
    </Modal>
  );
}
