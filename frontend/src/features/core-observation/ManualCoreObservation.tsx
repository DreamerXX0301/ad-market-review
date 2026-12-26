import DeskCore from "../desk/DeskCore";
import { inDesk } from "../desk/navigation";
import { useEffect, useRef, useState } from "react";
import { DayArchive, RosterHost, handPreset, useHub } from "./pulse/Hub";
import { SessionBrief, useBriefSection } from "./pulse/Brief";
import { ManualBridge, useConnections } from "./pulse/ManualLinks";
import {
  ArrowLeft,
  Folder,
  FolderPlus,
  Layers,
  Pencil,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
} from "lucide-react";
import InstrumentSearch from "../../components/InstrumentSearch";
import { lazyView } from "../../components/LazyView";
import MarketDatePicker from "../../components/MarketDatePicker";
import { createStockNavigation } from "../../components/stockNavigation";
import { ErrorBox, Loading } from "../../components/UI";
import { api, useApi, usePageActive } from "../../lib/api";
import { CoreAlertReader } from "./CoreAlertFeed";
import { corePublishedChartDate } from "./coreObservationNavigation";
import { useCoreReadingNavigation } from "./coreReadingNavigation";
import {
  ManualPoolDialog,
  ManualSettingsDialog,
  ManualSuggestionsDialog,
} from "./ManualCoreDialogs";
import type { PoolEditor } from "./ManualCoreDialogs";
import {
  ManualAuction,
  ManualClose,
  ManualCoverageLine,
  ManualIntraday,
  ManualMembers,
  ManualState,
} from "./ManualCoreRecords";
import {
  groupSelectionKey,
  groupFirstPositive,
  latestManualSlot,
  sessionCadence,
  manualDayPath,
  manualSettingsPath,
  manualStatus,
  manualTime,
  memberInGroup,
} from "./coreManualApi";
import type {
  ManualGroupSelection,
  ManualMember,
  ManualPool,
  ManualSession,
  ManualSlot,
  ManualSettings,
} from "./coreManualApi";
import "./ManualCoreObservation.css";

const StockReading = lazyView(() =>
  import("../../components/Charts").then(({ StockDrawer }) => ({
    default: StockDrawer,
  })),
);

const tabs = [
  { id: "members", label: "观察名单" },
  { id: "intraday", label: "5分钟" },
  { id: "close", label: "盘后总结" },
  { id: "auction", label: "核心竞价" },
] as const;
type Section = (typeof tabs)[number]["id"] | "settings" | "suggestions";

type Props = {
  date: string;
  defaultDate: string;
  fixedDate: boolean;
  today: string;
  dates: string[];
  poolRead: ReturnType<typeof useApi<ManualPool>>;
  onDate: (date: string | null) => void;
};

const all: ManualGroupSelection = { kind: "all" };

function useManualWorkspace({
  date,
  defaultDate,
  fixedDate,
  today,
  dates,
  poolRead,
  onDate,
}: Props) {
  const active = usePageActive();
  const workspace = useHub();
  const location = useCoreReadingNavigation(date, active);
  const { page, root, go, back } = location;
  const alertPage = page.kind === "alerts" ? page : null;
  const pool = poolRead.error ? null : poolRead.data;
  const historical = !!today && date < today;
  const isToday = today === date;
  const [section, setSection] = useBriefSection<Section>(active);
  const locked =
    !!workspace?.list &&
    section === "members" &&
    !["latest", "close"].includes(workspace.listSlot);
  const roster =
    inDesk() &&
    !locked &&
    !!(workspace?.body || (workspace?.list && section === "members"));
  // A mainline date switch only needs the tab's original sampling cadence.
  // The individual archive link loads its roster when that dialog is opened.
  const cadenceOnly = !!workspace?.body && workspace.page === "main" && roster;
  const cadenceRead = useApi<{
    date: string;
    slots: Pick<ManualSlot, "slot" | "interval_minutes">[];
  }>(!alertPage && cadenceOnly ? manualDayPath("cadence", date) : null);
  const sessionRead = useApi<ManualSession>(
    alertPage || cadenceOnly
      ? null
      : manualDayPath("session", date) +
          (inDesk() ? "&compact=true" : "") +
          (roster ? "&roster=true" : ""),
  );
  const settingsRead = useApi<ManualSettings>(
    alertPage ? null : manualSettingsPath,
  );
  const settings = settingsRead.error ? null : settingsRead.data;
  const session =
    !cadenceOnly &&
    sessionRead.data?.date === date &&
    Boolean(sessionRead.data.roster_only) === roster &&
    !sessionRead.error
      ? sessionRead.data
      : null;
  const [selection, select] = useState<ManualGroupSelection>(all);
  const [editor, setEditor] = useState<PoolEditor | null>(null);
  const [dialog, setDialog] = useState<"settings" | "suggestions" | null>(null);
  const [notice, setNotice] = useState("");
  const search = useRef<HTMLDivElement>(null);
  const editing = section === "members" && isToday;
  const auctionView = section === "auction";
  const sessionGroups = session?.groups || [];
  const auctionGroups = session?.auction?.groups || [];
  const nextAuction = session?.auction?.next_reference;
  const frozenGroups = auctionView
    ? Array.from(
        new Map(
          [
            ...sessionGroups,
            ...auctionGroups,
            ...(nextAuction?.groups || []),
          ].map((entry) => [entry.id, entry]),
        ).values(),
      )
    : sessionGroups;
  const groups = editing
    ? [...(pool?.groups || []), ...sessionGroups.filter((g) => g.automatic)]
    : isToday
      ? [
          ...frozenGroups,
          ...(pool?.groups || []).filter(
            (entry) => !frozenGroups.some((frozen) => frozen.id === entry.id),
          ),
        ]
      : frozenGroups;
  const group =
    selection.kind === "group" &&
    !groups.some((entry) => entry.id === selection.id)
      ? all
      : selection;
  const groupName =
    group.kind === "group"
      ? groups.find((entry) => entry.id === group.id)?.name || "全体"
      : group.kind === "ungrouped"
        ? "未分组"
        : "全体";
  const auctionMembers = new Map<string, ManualMember>();
  if (auctionView) {
    for (const member of [
      ...(session?.auction?.items || []),
      ...(nextAuction?.items || []),
    ]) {
      const existing = auctionMembers.get(member.instrument_id);
      auctionMembers.set(member.instrument_id, {
        ...member,
        group_ids: Array.from(
          new Set([...(existing?.group_ids || []), ...member.group_ids]),
        ),
      });
    }
  }
  // 自动名单仅有当日留档。编辑始终使用独立手动池的原分组、版本和代码。
  const hotMembers = new Map(
    (session?.items || [])
      .filter((r) => r.hot)
      .map((r) => [r.instrument_id, r]),
  );
  const manualIds = new Set(pool?.items.map((r) => r.instrument_id));
  const currentMembers = [
    ...(pool?.items || []).map((r) => ({
      ...r,
      group_ids: [
        ...r.group_ids,
        ...(hotMembers.get(r.instrument_id)?.group_ids || []).filter((id) =>
          sessionGroups.some((g) => g.automatic && g.id === id),
        ),
      ],
    })),
    ...Array.from(hotMembers.values())
      .filter((r) => !manualIds.has(r.instrument_id))
      .map((r) => ({
        ...r,
        group_ids: r.group_ids.filter((id) =>
          sessionGroups.some((g) => g.automatic && g.id === id),
        ),
      })),
  ];
  const source =
    (editing
      ? inDesk()
        ? currentMembers
        : pool?.items
      : auctionView
        ? Array.from(auctionMembers.values())
        : session?.items) || [];
  const members = source.filter((member) => memberInGroup(member, group));
  const scopedFirst =
    session && group.kind !== "all" ? groupFirstPositive(session, group) : null;
  const records = (session?.items || [])
    .filter((member) =>
      editing && inDesk()
        ? members.some((m) => m.instrument_id === member.instrument_id)
        : memberInGroup(member, group),
    )
    .map((member) =>
      scopedFirst
        ? {
            ...member,
            first_positive_slot: scopedFirst.get(member.instrument_id),
          }
        : member,
    );
  const chartDate = corePublishedChartDate(date, today, dates);
  const chart = page.kind === "manual-chart" ? page : null;
  const chartSource =
    chart && members.some((member) => member.instrument_id === chart.symbol)
      ? members
      : source;
  const chartMembers = chartSource.some(
    (member) => chart && member.instrument_id === chart.symbol,
  )
    ? chartSource
    : Array.from(
        new Map(
          [...(session?.items || []), ...(pool?.items || [])].map((r) => [
            r.instrument_id,
            r,
          ]),
        ).values(),
      );
  const canChart =
    chartDate &&
    chart &&
    chartMembers.some((member) => member.instrument_id === chart.symbol);
  const activeSlot = latestManualSlot(session?.slots);
  const refreshSession = cadenceOnly ? cadenceRead.reload : sessionRead.reload;
  const refreshPool = poolRead.reload;
  const refreshSettings = settingsRead.reload;

  const minuteMode = isToday && !locked && !!settings?.sampling_enabled;
  const cadence = settings?.interval_minutes;
  useEffect(() => {
    if (
      !active ||
      !minuteMode ||
      alertPage ||
      chart ||
      dialog ||
      editor ||
      section === "settings"
    )
      return;
    let seen = "";
    let timer = 0;
    const abort = new AbortController();
    const check = async () => {
      if (abort.signal.aborted) return;
      let delay = cadence === 1 ? 4_000 : 12_000;
      try {
        if (document.visibilityState !== "visible") return;
        const reply = await api<{
          date: string;
          version: string;
          settings_revision: number;
        }>(
          "/core-observation/manual-session-revision?date=" +
            encodeURIComponent(date),
          { signal: abort.signal },
        );
        if (abort.signal.aborted || reply.date !== date) return;
        if (reply.settings_revision !== settings?.revision) refreshSettings();
        if (seen && seen !== reply.version) refreshSession();
        seen = reply.version;
      } catch {
        delay = 30_000;
        // A failed revision check is not evidence of a new batch.
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(check, delay);
      }
    };
    void check();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [
    active,
    minuteMode,
    alertPage,
    chart,
    dialog,
    editor,
    section,
    date,
    settings?.revision,
    cadence,
    refreshSettings,
    refreshSession,
  ]);

  useEffect(() => {
    if (!active || alertPage || chart || dialog || editor) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      refreshPool();
      if (
        isToday &&
        !locked &&
        !minuteMode &&
        !roster &&
        section !== "settings"
      )
        refreshSession();
    };
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      refreshSettings();
      if (
        isToday &&
        !locked &&
        (roster || minuteMode) &&
        section !== "settings"
      )
        refreshSession();
      refresh();
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [
    active,
    isToday,
    minuteMode,
    locked,
    roster,
    section,
    alertPage,
    chart,
    dialog,
    editor,
    refreshSession,
    refreshPool,
    refreshSettings,
  ]);

  function setDay(day: string | null) {
    if ((day ?? defaultDate) !== date) {
      setNotice("");
      if (section !== "close") setSection("members");
    }
    onDate(day);
  }
  function focusSearch() {
    search.current?.querySelector("input")?.focus();
  }
  function commitPool(next: ManualPool) {
    if (!next || !Array.isArray(next.groups) || !Array.isArray(next.items)) {
      refreshPool();
      setDialog(null);
      setEditor(null);
      setNotice("操作已保存，正在重新读取当前池。");
      return;
    }
    const created = next.groups.find(
      (entry) => !pool?.groups.some((previous) => previous.id === entry.id),
    );
    poolRead.setData({
      ...next,
      today: next.today || today,
      default_date: next.default_date ?? pool?.default_date,
    });
    const removedGroup = editor?.kind === "delete-group";
    if (created && workspace?.list) workspace.setHandGroup(created.id);
    if (created && isToday) {
      select({ kind: "group", id: created.id });
      setSection("members");
    } else if (
      removedGroup &&
      selection.kind === "group" &&
      selection.id === editor.group.id
    ) {
      select(all);
    }
    setNotice(
      editor?.kind === "remove"
        ? "已移出当前观察池。"
        : removedGroup
          ? "分组已删除，组内股票仍在当前观察池。"
          : created
            ? `已创建「${created.name}」。`
            : "当前观察池已更新。",
    );
    setDialog(null);
    setEditor(null);
  }
  function refresh() {
    refreshPool();
    refreshSession();
    refreshSettings();
  }
  const choices = [
    { value: all, name: "全体", count: source.length },
    {
      value: { kind: "ungrouped" } as const,
      name: "未分组",
      count: source.filter((item) => !item.group_ids.length).length,
    },
    ...groups.map((entry) => ({
      value: { kind: "group", id: entry.id } as const,
      name: entry.name,
      count: source.filter((item) => item.group_ids.includes(entry.id)).length,
    })),
  ];

  return {
    active,
    date,
    defaultDate,
    fixedDate,
    today,
    dates,
    poolRead,
    section,
    setSection,
    group,
    groupName,
    groups,
    selection,
    select,
    members,
    source,
    choices,
    editing,
    session,
    sessionRead,
    cadenceSlots:
      cadenceOnly && cadenceRead.data?.date === date && !cadenceRead.error
        ? cadenceRead.data.slots
        : session?.slots,
    notice,
    setNotice,
    chartDate,
    chart,
    canChart,
    chartMembers,
    activeSlot,
    refreshSession,
    refreshPool,
    refreshSettings,
    onDate,
    location,
    page,
    root,
    go,
    back,
    alertPage,
    pool,
    historical,
    isToday,
    settingsRead,
    settings,
    editor,
    setEditor,
    dialog,
    setDialog,
    search,
    scopedFirst,
    records,
    setDay,
    focusSearch,
    commitPool,
    refresh,
  };
}

export type ManualWorkspace = ReturnType<typeof useManualWorkspace>;
export default function ManualCoreObservation(props: Props) {
  const model = useManualWorkspace(props);
  const hub = useHub();
  const links = useConnections(
    props.date,
    !inDesk() && !hub && !model.alertPage && model.section === "members",
  );
  useEffect(() => {
    if (inDesk() || !hub?.target) return;
    model.select(all);
    model.setSection("members");
    links.filter("");
    links.focus(hub.target.id || "");
    hub.clearTarget();
  }, [hub?.target]);
  if (inDesk() && !model.chart) return <DeskCore model={model} />;
  const {
    date,
    defaultDate,
    fixedDate,
    today,
    dates,
    poolRead,
    section,
    setSection,
    group,
    groupName,
    groups,
    select,
    members,
    choices,
    editing,
    session,
    sessionRead,
    notice,
    chartDate,
    chart,
    canChart,
    chartMembers,
    activeSlot,
    refreshSession,
    refreshPool,
    root,
    go,
    back,
    alertPage,
    pool,
    historical,
    isToday,
    settingsRead,
    settings,
    editor,
    setEditor,
    dialog,
    setDialog,
    search,
    records,
    setDay,
    focusSearch,
    commitPool,
    refresh,
  } = model;
  return (
    <div ref={root} className="manual-core">
      {alertPage && (
        <section className="manual-core-subpage">
          <button
            className="btn"
            type="button"
            onClick={() => back({ kind: "work" })}
          >
            <ArrowLeft size={15} /> 回到观察名单
          </button>
          <h2 tabIndex={-1} data-core-reading-heading>
            历史原提醒 · {date}
          </h2>
          <CoreAlertReader
            date={date}
            instrumentId={alertPage.symbol}
            eventId={alertPage.event}
          />
        </section>
      )}
      {chart && (
        <section className="manual-core-subpage manual-core-chart">
          <header className="manual-core-chart-context">
            <button
              className="btn small"
              type="button"
              onClick={() => back({ kind: "work" })}
            >
              <ArrowLeft size={15} aria-hidden="true" /> 返回{groupName}
            </button>
            <h2 tabIndex={-1} data-core-reading-heading>
              个股 K 线
            </h2>
            <div className="manual-core-chart-dates">
              <span>
                观察日 <time dateTime={date}>{date}</time>
              </span>
              <span>
                图表截止{" "}
                {chartDate ? (
                  <time dateTime={chartDate}>{chartDate}</time>
                ) : (
                  "待核验"
                )}
              </span>
            </div>
          </header>
          {canChart && chartDate ? (
            <StockReading
              id={chart.symbol}
              asOf={chartDate}
              navigation={createStockNavigation(chartMembers, {
                source: "market",
                scopeKey: `core-observation:manual:${date}:${groupSelectionKey(group)}`,
                label: `核心观察 · ${groupName}`,
                asOf: chartDate,
                maxChartDate: chartDate,
                initialPriceBasis: "forward",
              })}
              embedded="chart-first"
              onStep={(direction) => {
                const next =
                  chartMembers[
                    chartMembers.findIndex(
                      (item) => item.instrument_id === chart.symbol,
                    ) + direction
                  ];
                if (next)
                  go(
                    { kind: "manual-chart", symbol: next.instrument_id },
                    undefined,
                    true,
                  );
              }}
              onClose={() => back({ kind: "work" })}
            />
          ) : sessionRead.loading || poolRead.loading ? (
            <Loading />
          ) : (
            <ManualState title="尚无可核验的该股图表依据日" />
          )}
        </section>
      )}
      <div className="manual-core-workspace" hidden={!!alertPage || !!chart}>
        {hub && (
          <div
            className="cp-workspace-switch"
            role="group"
            aria-label="观察工作区"
          >
            <button
              type="button"
              aria-pressed={!!hub.body}
              onClick={() => hub.main()}
            >
              主线追踪
            </button>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={!hub.body && section === tab.id}
                onClick={() => {
                  if (hub.body) hub.manual();
                  setSection(tab.id);
                }}
              >
                {tab.id === "intraday"
                  ? sessionCadence(session?.slots)
                  : tab.label}
              </button>
            ))}
          </div>
        )}
        <div className="manual-core-toolbar">
          <MarketDatePicker
            value={date}
            dates={
              today
                ? [...dates.filter((day) => day <= today), defaultDate, today]
                : dates
            }
            onChange={setDay}
            onLatest={defaultDate ? () => setDay(null) : undefined}
            latestDate={defaultDate}
            fixed={fixedDate}
            dateCopy={{
              label: "核心观察日期",
              title: "切换核心观察日期",
              help: "按留档日期查看核心观察。当前池与采集设置独立于历史回放。",
            }}
          />
          <div className="manual-core-search" ref={search}>
            <InstrumentSearch
              compact
              stocksOnly
              placeholder="搜索添加股票 / 代码"
              disabled={!pool}
              onSelect={(id, row) => {
                if (!pool) return;
                const existing = pool.items.find(
                  (item) => item.instrument_id === id,
                );
                const preset = handPreset(
                  hub,
                  pool,
                  group.kind === "group" ? group.id : undefined,
                );
                setEditor(
                  existing
                    ? { kind: "membership", item: existing }
                    : {
                        kind: "add",
                        item: {
                          instrument_id: id,
                          name: row.name || id,
                          group_ids: preset,
                        },
                      },
                );
              }}
            />
          </div>
          <div className="manual-core-toolbar-actions">
            {hub?.list && section === "members" && (
              <button
                type="button"
                className="btn"
                onClick={() => setDialog("suggestions")}
              >
                <Sparkles size={15} />
                系统候选组
              </button>
            )}
            <button
              className="btn"
              type="button"
              disabled={!pool}
              onClick={() => setEditor({ kind: "group" })}
            >
              <FolderPlus size={15} />
              建分组
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => setDialog("settings")}
            >
              <Settings2 size={15} />
              采集设置
            </button>
            <button
              className="btn manual-core-refresh"
              type="button"
              aria-label="重新读取核心观察"
              title="重新读取核心观察"
              onClick={refresh}
            >
              <RefreshCw size={15} />
            </button>
          </div>
        </div>
        {hub?.body ? (
          <DayArchive.Provider value={session ?? null}>
            {hub.body}
          </DayArchive.Provider>
        ) : hub?.list && section === "members" ? (
          <DayArchive.Provider value={session ?? null}>
            {notice && (
              <p className="manual-core-notice" role="status">
                {notice}
              </p>
            )}
            {sessionRead.error && (
              <ErrorBox message={sessionRead.error} retry={refreshSession} />
            )}
            <RosterHost.Provider
              value={{
                loading: sessionRead.loading,
                error: sessionRead.error,
                reload: refresh,
                settings: () => setDialog("settings"),
                initialId: links.symbol,
                stock: (member) => (
                  <button
                    className="cp-security"
                    type="button"
                    id={"cp-stock-" + member.instrument_id}
                    disabled={!chartDate}
                    onClick={() =>
                      go(
                        { kind: "manual-chart", symbol: member.instrument_id },
                        "cp-stock-" + member.instrument_id,
                      )
                    }
                  >
                    <span>
                      <b>{member.name}</b>
                      <small>{member.instrument_id.slice(0, 6)}</small>
                    </span>
                  </button>
                ),
              }}
            >
              {hub.list}
            </RosterHost.Provider>
          </DayArchive.Provider>
        ) : (
          <>
            <div className="manual-core-status">
              <span className="manual-core-date-kind">
                {isToday
                  ? "今日"
                  : historical
                    ? fixedDate
                      ? "历史回放"
                      : "最近交易日留档"
                    : "观察日"}
              </span>
              {isToday || !today ? (
                <>
                  <span data-live={activeSlot?.status === "running"}>
                    <i />
                    {settings
                      ? `${settings.interval_minutes}分钟${settings.sampling_enabled ? "已开启" : "已关闭"}`
                      : settingsRead.error
                        ? "盘中设置读取失败"
                        : "正在读取采集设置"}
                  </span>
                  <span>
                    {settings &&
                      `竞价${settings.auction_enabled ? "已开启" : "已关闭"}`}
                  </span>
                  {session && (
                    <span className="manual-core-session-state">
                      {activeSlot?.status === "running"
                        ? "正在采集"
                        : manualStatus(session.state)}
                    </span>
                  )}
                </>
              ) : (
                <span>同日留档 · 搜索、建组及设置作用于当前池</span>
              )}
              {activeSlot && (
                <span className="manual-core-status-last">
                  最近档 {manualTime(activeSlot.slot) || activeSlot.slot} ·{" "}
                  {manualStatus(activeSlot.status)} ·{" "}
                  <ManualCoverageLine coverage={activeSlot.coverage} />
                </span>
              )}
            </div>
            {notice && (
              <p className="manual-core-notice" role="status">
                {notice}
              </p>
            )}
            {poolRead.error && (
              <ErrorBox message={poolRead.error} retry={refreshPool} />
            )}
            <div className="manual-core-board">
              <aside className="manual-core-sidebar">
                <div className="manual-core-sidebar-heading">
                  <Layers size={15} />
                  <h2>分组</h2>
                  {editing && pool && (
                    <span>
                      {pool.items.length}/{pool.capacity}
                    </span>
                  )}
                </div>
                <nav className="manual-core-group-list" aria-label="观察分组">
                  {choices.map((choice) => {
                    const selected =
                      groupSelectionKey(choice.value) ===
                      groupSelectionKey(group);
                    return (
                      <button
                        type="button"
                        key={groupSelectionKey(choice.value)}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => select(choice.value)}
                      >
                        <Folder size={14} aria-hidden="true" />
                        <span>{choice.name}</span>
                        <small>{choice.count}</small>
                      </button>
                    );
                  })}
                </nav>
                <label className="manual-core-mobile-groups">
                  <span>分组</span>
                  <select
                    aria-label="分组"
                    value={groupSelectionKey(group)}
                    onChange={(event) => {
                      const key = event.currentTarget.value;
                      select(
                        choices.find(
                          (entry) => groupSelectionKey(entry.value) === key,
                        )?.value || all,
                      );
                    }}
                  >
                    {choices.map((choice) => (
                      <option
                        key={groupSelectionKey(choice.value)}
                        value={groupSelectionKey(choice.value)}
                      >
                        {choice.name}（{choice.count}）
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="manual-core-suggestion-entry"
                  type="button"
                  aria-haspopup="dialog"
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setDialog("suggestions");
                  }}
                >
                  <Sparkles size={15} />
                  系统候选组
                </button>
              </aside>
              <section className="manual-core-main" aria-label="分组观察">
                <header className="manual-core-main-header">
                  <div>
                    <h2>
                      {groupName}
                      <span>{members.length} 只</span>
                    </h2>
                    <p>{editing ? "当前观察池" : `${date} 当日留档`}</p>
                  </div>
                  {editing && group.kind === "group" && (
                    <div className="manual-core-group-actions">
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setEditor({
                            kind: "group",
                            group: { id: group.id, name: groupName },
                          })
                        }
                      >
                        <Pencil size={14} />
                        改名
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setEditor({
                            kind: "delete-group",
                            group: { id: group.id, name: groupName },
                          })
                        }
                      >
                        <Trash2 size={14} />
                        删组
                      </button>
                    </div>
                  )}
                </header>
                {!hub && (
                  <nav className="manual-core-sections" aria-label="观察内容">
                    {tabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        aria-current={section === tab.id ? "true" : undefined}
                        onClick={() => setSection(tab.id)}
                      >
                        {tab.id === "intraday"
                          ? sessionCadence(session?.slots).replace(" ", "")
                          : tab.label}
                      </button>
                    ))}
                  </nav>
                )}
                {section === "members" && (
                  <>
                    <ManualBridge links={links} rows={members} />
                    {editing && sessionRead.error && (
                      <ErrorBox
                        message={`当日留档读取失败：${sessionRead.error}`}
                        retry={refreshSession}
                      />
                    )}
                    {editing && pool?.items.length === 0 ? (
                      <ManualState
                        title="当前观察池还是空的"
                        reason="搜索本地 A 股加入观察池。可以先建分组，也可以在添加时选择已有分组。"
                      >
                        <button
                          type="button"
                          className="btn primary"
                          onClick={focusSearch}
                        >
                          搜索添加
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setEditor({ kind: "group" })}
                        >
                          建分组
                        </button>
                      </ManualState>
                    ) : (editing ? pool : session) ? (
                      <ManualMembers
                        links={links}
                        members={members.filter(links.visible)}
                        market={records}
                        groups={groups}
                        chartDate={chartDate}
                        onChart={(id, origin) =>
                          go({ kind: "manual-chart", symbol: id }, origin)
                        }
                        onEdit={editing ? setEditor : undefined}
                        onStart={editing ? focusSearch : undefined}
                      />
                    ) : editing && poolRead.loading ? (
                      <Loading />
                    ) : null}
                  </>
                )}
                {(!editing || section !== "members") &&
                  !session &&
                  (sessionRead.error ? (
                    <ErrorBox
                      message={sessionRead.error}
                      retry={refreshSession}
                    />
                  ) : sessionRead.loading ? (
                    <Loading />
                  ) : (
                    <ManualState title="尚未读到当日留档" />
                  ))}
                {session &&
                  !editing &&
                  section === "members" &&
                  session.reason && (
                    <p className="manual-core-session-note">{session.reason}</p>
                  )}
                {session && section === "intraday" && (
                  <ManualIntraday session={session} group={group} />
                )}
                {section === "close" && (
                  <SessionBrief key={date} date={date} today={today} />
                )}
                {session && section === "close" && (
                  <ManualClose
                    session={session}
                    group={group}
                    members={records}
                  />
                )}
                {session && section === "auction" && (
                  <ManualAuction session={session} group={group} />
                )}
              </section>
            </div>
          </>
        )}
      </div>
      {editor && pool && (
        <ManualPoolDialog
          editor={editor}
          pool={pool}
          onSaved={commitPool}
          onConflict={refreshPool}
          onClose={() => setEditor(null)}
        />
      )}
      {dialog === "settings" && (
        <ManualSettingsDialog
          date={date}
          today={today}
          pool={pool}
          settingsRead={settingsRead}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "suggestions" && (
        <ManualSuggestionsDialog
          key={date}
          date={date}
          pool={pool}
          onSaved={commitPool}
          onConflict={refreshPool}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
