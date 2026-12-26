import { marketTool, hashParts, point } from "../core-observation/pulse/routes";
import MarketToolEntry from "../core-observation/MarketToolEntry";
import BackgroundMusic from "../music/BackgroundMusic";
import { DeskSessionContext } from "./DeskSession";
import { AIShell, Logo } from "./aiShell";
import { hosted } from "../../lib/deployment";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  ChartCandlestick,
  ChartNoAxesCombined,
  CircleHelp,
  Database,
  LayoutGrid,
  ListTree,
  Moon,
  Search,
  Sparkles,
  Star,
  Sun,
  Workflow,
} from "lucide-react";
import type { AppShellProps, navigation } from "../../components/AppShell";
import MarketDatePicker from "../../components/MarketDatePicker";
import MarketDateNotice from "../../components/MarketDateNotice";
import PostCloseStatus from "../../components/PostCloseStatus";
import ActiveTaskBanner from "../../components/ActiveTaskBanner";
import AuthorContact from "../../components/AuthorContact";
import { Modal } from "../../components/UI";
import LineAlertNotice from "../watchlist/LineAlertNotice";
import { aiEntryLocation, aiMarketStage } from "../ai/aiNavigation";
import { useAIIdentifier } from "../ai/useAIIdentifier";
import {
  collectSections,
  groups,
  pageHints,
  stageHref,
  stageLabel,
  stages,
} from "./navigation";
import type { Stage } from "./navigation";
import { ReviewModePicker, ReviewModeProvider } from "./reviewMode";
import DeskSearch from "./DeskSearch";
import {
  rotationTab,
  sectorTabs,
} from "../core-observation/pulse/SectorNavigation";
import { DeskSlotContext, type SlotUpdate } from "./DeskSlotContext";

type Shell = AppShellProps & {
  mainRef: RefObject<HTMLElement | null>;
  selectedPage: string;
  entries: (typeof navigation)[number]["items"];
};
const icons = [
  ChartNoAxesCombined,
  ChartCandlestick,
  Star,
  Workflow,
  BookOpen,
  Database,
];
const reviewRoutes = ["market", "intraday", "noon", "auction"];
type Dialog =
  "pages" | "search" | "outline" | "date" | "guide" | "sources" | null;

// The shell owns the trading day. During replay its time axis changes the cutoff in place.
function useReviewTool(date: string) {
  const [state, set] = useState(() => ({ hash: location.hash, at: "" }));
  useLayoutEffect(() => {
    function read(e?: Event) {
      const detail = e instanceof CustomEvent ? e.detail : null;
      set({
        hash: location.hash,
        at: detail?.date === date ? detail.slot || "" : "",
      });
    }
    read();
    window.addEventListener("hashchange", read);
    window.addEventListener("market-tool-position", read);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("market-tool-position", read);
    };
  }, [date]);
  const tool = marketTool(state.hash);
  return {
    tool,
    at: state.at || point(hashParts(state.hash).q),
    hash: state.hash,
  };
}

function Timeline({
  date,
  stage,
  replay,
}: {
  date: string;
  stage?: string;
  replay?: string;
}) {
  const href = (slot: Stage) => {
    if (!replay || slot === "auction" || !date) return stageHref(date, slot);
    const { q } = hashParts(replay);
    q.set("slot", slot);
    q.set("date", date);
    return "#market?" + q;
  };
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const current = bar.current?.querySelector<HTMLElement>(
      '[aria-current="step"]',
    );
    const node = bar.current;
    if (!current || !node) return;
    const reveal = () => {
      node.scrollLeft =
        current.offsetLeft - (node.clientWidth - current.offsetWidth) / 2;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    return () => observer.disconnect();
  }, [date, stage]);
  const index = stages.indexOf(stage as Stage);
  return (
    <div
      className="desk-timeline"
      ref={bar}
      role="navigation"
      aria-label="交易时间轴"
    >
      {stages.map((slot, i) => (
        <a
          key={slot}
          href={href(slot) || undefined}
          aria-disabled={!date || undefined}
          aria-current={stage === slot ? "step" : undefined}
          data-past={i < index}
          title={
            date +
            " · " +
            stageLabel(slot) +
            " · 查看该时点，留档以实际返回为准"
          }
          onClick={(event) => {
            if (
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            )
              return;
            if (!date || window.location.hash === href(slot)) {
              event.preventDefault();
              return;
            }
            // A time-point is always bound to the day the user was looking at.
            window.dispatchEvent(new Event("workbench-before-route"));
          }}
        >
          <i />
          {stageLabel(slot)}
        </a>
      ))}
    </div>
  );
}

function ReviewBar({
  scope,
  selected,
  showDate,
}: {
  scope: Shell;
  selected: SlotUpdate | null;
  showDate: () => void;
}) {
  const {
    date,
    dates,
    today,
    onDate,
    onResetDate,
    dateFixed,
    datePublished,
    route,
    dataDate,
  } = scope;
  const createId = useAIIdentifier();
  const selection = selected?.date === date ? selected : null;
  const tool = useReviewTool(date);
  const replay = route === "market" && tool.tool === "replay";
  const stage =
    route === "market"
      ? replay
        ? tool.at
        : "close"
      : route === "intraday"
        ? selection?.slot
        : route;
  const day = date
    ? ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][
        new Date(date + "T12:00:00").getDay()
      ]
    : "";
  const automaticReplay =
    route !== "market" &&
    date === scope.reviewDay &&
    date < today &&
    !dateFixed;
  const status = !date
    ? "读取中"
    : replay
      ? "大盘回顾"
      : route === "market"
        ? !datePublished
          ? "收盘未发布"
          : date === dataDate
            ? "收盘存档"
            : "历史回看"
        : date === today
          ? "今日观察"
          : automaticReplay
            ? "最近留档"
            : "日内回放";
  const aiScope =
    route === "market"
      ? {
          kind: "market" as const,
          asOf: date,
          marketScope: "full_review" as const,
        }
      : {
          kind: "market" as const,
          asOf: date,
          marketStage: aiMarketStage(stage),
        };
  const canOpen =
    date &&
    (route === "market"
      ? datePublished
      : aiScope.marketStage && (route !== "intraday" || selection?.verified));
  return (
    <section className="desk-stage" aria-label="复盘日期和时点">
      <div className="desk-date">
        <MarketDatePicker
          value={date}
          dates={dates}
          onChange={onDate}
          onLatest={onResetDate}
          fixed={dateFixed}
          headline
        />
        <button
          type="button"
          className="desk-asof"
          onClick={showDate}
          title={
            automaticReplay
              ? `今天（${today}）休市，正在回看 ${date} 的留档。点击查看日期说明。`
              : "查看日期口径或恢复默认日期"
          }
        >
          {day}
          <i />
          {status}
          {dateFixed ? " · 已固定" : ""}
        </button>
      </div>
      <Timeline
        date={date}
        stage={stage}
        replay={replay ? tool.hash : undefined}
      />
      {!replay && (
        <>
          <ReviewModePicker />
          <div className="desk-time-actions">
            {route === "intraday" && selection?.slot && (
              <MarketToolEntry
                tool="replay"
                date={date}
                slot={selection.slot}
                compact
              />
            )}
            {route === "intraday" && selection?.showStatus && (
              <button
                type="button"
                className="desk-time-status"
                onClick={selection.showStatus}
                title="各档状态与留存时间 · 采集设置"
                aria-label="盘中采集与状态"
              >
                <CalendarDays size={17} />
              </button>
            )}
            <a
              className="desk-ai"
              href={canOpen ? aiEntryLocation(aiScope) : undefined}
              aria-disabled={!canOpen || undefined}
              title={
                canOpen
                  ? "带入所选日期和时点，不自动发送"
                  : "等待可核验的日期和时点"
              }
              onClick={(e) => {
                if (
                  !canOpen ||
                  e.metaKey ||
                  e.ctrlKey ||
                  e.altKey ||
                  e.shiftKey
                )
                  return;
                e.preventDefault();
                const id = createId();
                if (id) window.location.hash = aiEntryLocation(aiScope, id);
              }}
            >
              <Sparkles size={17} />
              AI 复盘
            </a>
          </div>
        </>
      )}
    </section>
  );
}
export default function DeskShell(props: Shell) {
  const {
    route,
    marketHref,
    date,
    dates,
    dataDate,
    dataLoading,
    dataError,
    onNavigate,
    onTheme,
    theme,
    today,
    children,
    mainRef,
    entries,
    dateFixed,
    datePublished,
    onDate,
    onResetDate,
  } = props;
  const session = useContext(DeskSessionContext);
  const [musicSlot, mountMusic] = useState<HTMLDivElement | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [selected, setSelected] = useState<SlotUpdate | null>(null);
  const receiveSlot = useCallback(
    (scope: SlotUpdate) => setSelected(scope),
    [],
  );
  const [{ entries: outline, current }, setOutline] = useState<{
    entries: ReturnType<typeof collectSections>;
    current: number;
  }>({ entries: [], current: -1 });
  const subnav = useRef<HTMLElement>(null);
  const activeIndex = Math.max(
    0,
    groups.findIndex((group) => group.ids.includes(route)),
  );
  const group = groups[activeIndex];
  const market = activeIndex <= 1;
  const review = reviewRoutes.includes(route);
  const entry = (id: string) => entries.find((item) => item.id === id)!;
  const selectedPage = props.selectedPage;
  const pageEntry = (id: string) =>
    id === "rotation" ? rotationTab : entry(id);
  const active = pageEntry(selectedPage);
  const workspace = market
    ? "market"
    : activeIndex === 5
      ? "data"
      : activeIndex === 4
        ? "research"
        : "strategy";
  function go(id: string) {
    setDialog(null);
    if (selectedPage === id) {
      window.scrollTo({ top: 0, behavior: "instant" });
    } else onNavigate(id);
  }
  const lastJump = useRef<{ node: HTMLElement; y: number } | null>(null);
  const readOutline = useCallback(() => {
    const main = mainRef.current;
    const entries = main ? collectSections(main) : [];
    const top =
      (main?.querySelector(".desk-top")?.getBoundingClientRect().bottom || 0) +
      24;
    // Read the current page when invoked. Hidden workspaces never track scrolling.
    let current = entries.length ? 0 : -1;
    for (const [i, { node }] of entries.entries()) {
      const rect = node.getBoundingClientRect();
      if (rect.top <= top) current = i;
      const anchor = lastJump.current;
      if (
        anchor?.node === node &&
        Math.abs(rect.top - anchor.y) < 1 &&
        rect.top >= top - 28 &&
        rect.top < window.innerHeight
      ) {
        current = i;
        break;
      }
    }
    return { entries, current };
  }, [mainRef]);
  function openOutline() {
    setOutline(readOutline());
    setDialog("outline");
  }
  const jump = useCallback((node: HTMLElement | undefined) => {
    if (!node) return;
    setDialog(null);
    requestAnimationFrame(() => {
      if (!node.isConnected || node.closest("[hidden]")) return;
      if (node.parentElement instanceof HTMLDetailsElement)
        node.parentElement.open = true;
      if (
        !node.hasAttribute("tabindex") &&
        !node.matches("button,a,summary,input")
      )
        node.tabIndex = -1;
      node.scrollIntoView({
        block: "start",
        inline: "nearest",
        behavior: "instant",
      });
      node.focus({ preventScroll: true });
      lastJump.current = { node, y: node.getBoundingClientRect().top };
    });
  }, []);
  const close = useCallback(() => setDialog(null), []);
  useEffect(() => {
    setDialog(null);
  }, [selectedPage]);
  useEffect(() => {
    setDialog((dialog) =>
      dialog === "date" || dialog === "outline" ? null : dialog,
    );
  }, [date]);
  function edge(bottom: boolean) {
    close();
    requestAnimationFrame(() => {
      const main = mainRef.current;
      if (main)
        main.scrollTo({
          top: bottom ? main.scrollHeight : 0,
          behavior: "instant",
        });
      window.scrollTo({
        top: bottom ? document.documentElement.scrollHeight : 0,
        behavior: "instant",
      });
    });
  }
  useLayoutEffect(() => {
    const item = subnav.current?.querySelector<HTMLElement>(
      '[aria-current="page"]',
    );
    if (item && subnav.current)
      subnav.current.scrollLeft =
        item.offsetLeft - (subnav.current.clientWidth - item.offsetWidth) / 2;
  }, [selectedPage]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.shiftKey ||
        dialog ||
        target?.closest?.(
          'input,textarea,select,[contenteditable="true"],[role="dialog"]',
        ) ||
        document.querySelector(
          '[aria-modal="true"],.stock-drawer,.line-alert-notice-popover,.market-date-popup',
        )
      )
        return;
      if (event.altKey) {
        if (
          !event.ctrlKey &&
          !event.metaKey &&
          (event.key === "PageUp" || event.key === "PageDown")
        ) {
          const { entries, current } = readOutline();
          if (entries.length) {
            event.preventDefault();
            jump(entries[current + (event.key === "PageUp" ? -1 : 1)]?.node);
          }
        }
        return;
      }
      if (
        (event.key === "/" && !event.metaKey && !event.ctrlKey) ||
        (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey))
      ) {
        event.preventDefault();
        setDialog("search");
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [dialog, readOutline, jump]);
  const connection = dataError
    ? "本机服务读取失败"
    : dataLoading
      ? "连接中"
      : !dataDate
        ? "已连接 · 暂无已发布行情"
        : "已连接";
  const environment =
    import.meta.env.VITE_READONLY_PREVIEW === "1"
      ? "只读验收预览"
      : import.meta.env.VITE_DESK_PREVIEW === "1"
        ? "独立联调副本"
        : hosted
          ? "公开工作台"
          : "本地个人工作台";
  const currentDate =
    dataDate || (dataLoading ? "读取中…" : dataError ? "读取失败" : "未初始化");
  const pageButton = (id: string) => {
    const item = pageEntry(id);
    return (
      <button
        key={id}
        type="button"
        onClick={() => go(id)}
        aria-current={selectedPage === id ? "page" : undefined}
        title={pageHints[id]}
      >
        <item.icon size={17} />
        <span>
          {item.name}
          <small>{pageHints[id]}</small>
        </span>
      </button>
    );
  };
  const pageButtons = (ids: string[]) =>
    sectorTabs(ids, (id) => id, rotationTab.id).map(pageButton);
  const dateNotice = (
    <MarketDateNotice
      date={date}
      today={today}
      reviewDay={props.reviewDay}
      latest={dataDate || ""}
      intraday={route === "auction" || route === "noon" || route === "intraday"}
      fixed={dateFixed}
      published={datePublished}
      onReset={() => {
        close();
        onResetDate();
      }}
    />
  );
  return (
    <ReviewModeProvider>
      <div
        className="app-layout desk-layout"
        data-workspace={workspace}
        data-route={route}
      >
        <main ref={mainRef} className="app-main">
          <header className="topbar desk-top">
            <div className="desk-boundary desk-header">
              <a
                className="desk-logo"
                href={marketHref}
                aria-label="冒险的梦想家 · 返回盘面总览"
                onClick={(e) => {
                  if (e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
                  e.preventDefault();
                  go("market");
                }}
              >
                <Logo />
                冒险的梦想家
              </a>
              <nav className="desk-groups" aria-label="任务导航">
                {groups.map((g, i) => (
                  <button
                    type="button"
                    key={g.name}
                    aria-current={i === activeIndex ? "true" : undefined}
                    onClick={() => go(g.ids[0])}
                  >
                    {g.name}
                  </button>
                ))}
              </nav>
              <div className="desk-actions">
                <button
                  type="button"
                  className="desk-find"
                  onClick={() => setDialog("search")}
                  aria-label="搜标的、板块、功能"
                  aria-keyshortcuts="Meta+K Control+K /"
                >
                  <Search size={17} />
                  <span>搜标的、板块、功能</span>
                  <kbd>⌘ K</kbd>
                </button>
                {(dataDate || !dataLoading) && (
                  <LineAlertNotice
                    businessDate={dataDate}
                    today={today}
                    onNavigate={onNavigate}
                  />
                )}
                <button
                  type="button"
                  className="desk-icon desk-all"
                  aria-label={`全部 ${entries.length} 个入口`}
                  title="全部入口"
                  onClick={() => setDialog("pages")}
                >
                  <LayoutGrid size={18} />
                </button>
                <BackgroundMusic
                  route={route}
                  desk
                  mount={
                    route === "ai" && musicSlot && session
                      ? (node) => session.createPortal(node, musicSlot)
                      : undefined
                  }
                />
                <button
                  type="button"
                  className="desk-icon"
                  aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
                  title={theme === "dark" ? "切换浅色" : "切换深色"}
                  onClick={onTheme}
                >
                  {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
                </button>
                <AuthorContact iconClass="desk-icon desk-contact" />
                <button
                  type="button"
                  className="desk-outline"
                  onClick={openOutline}
                  title="本页目录"
                  aria-label="本页目录"
                >
                  <ListTree size={17} />
                  <span>本页目录</span>
                </button>
              </div>
            </div>
          </header>
          <div className="page-container desk-boundary">
            <h1 className="desk-sr">{active.name}</h1>
            <PostCloseStatus
              date={market && dateFixed ? date : undefined}
              onLatest={onResetDate}
              onTask={(id) => {
                location.hash = "#data?task=" + encodeURIComponent(id);
              }}
            />
            <ActiveTaskBanner
              onNavigate={onNavigate}
              onTask={(id) => {
                const hash = "#data?task=" + encodeURIComponent(id);
                if (location.hash === hash)
                  window.dispatchEvent(new HashChangeEvent("hashchange"));
                else location.hash = hash;
              }}
            />
            {review ? (
              <ReviewBar
                scope={props}
                selected={selected}
                showDate={() => setDialog("date")}
              />
            ) : (
              <>
                <div className="desk-page-line">
                  <nav ref={subnav} aria-label={group.name + "页面"}>
                    {pageButtons(group.ids)}
                  </nav>
                  {market ? (
                    <div className="desk-page-day">
                      <button
                        type="button"
                        className="desk-day-info"
                        onClick={() => setDialog("date")}
                        aria-label="当前盘面日期说明"
                      >
                        {route === "stock-popularity"
                          ? "热榜日期"
                          : route === "news-events"
                            ? "消息日期"
                            : !datePublished
                              ? "收盘待核"
                              : dateFixed || date < today
                                ? "存档收盘"
                                : "最新收盘"}
                      </button>
                      <MarketDatePicker
                        scope={
                          route === "stock-popularity"
                            ? "popularity"
                            : route === "news-events"
                              ? "news"
                              : "market"
                        }
                        dateCopy={
                          route === "stock-popularity"
                            ? {
                                title: "热榜观察日",
                                label: "热榜观察日期",
                                help: "按北京时间查看当日留档。股价和个股图截止到当时已收盘的交易日。",
                              }
                            : route === "news-events"
                              ? {
                                  label: "消息观察日期",
                                  title: "消息观察日",
                                  help: "最近 30 个自然日可选周末与休市日。按原文发布日期查看，盘面共用观察日。",
                                }
                              : undefined
                        }
                        value={date}
                        dates={dates}
                        onChange={onDate}
                        onLatest={onResetDate}
                        fixed={dateFixed}
                      />
                    </div>
                  ) : (
                    <span className="desk-cutoff">
                      <CalendarDays size={15} />
                      行情截止 <strong>{currentDate}</strong>
                    </span>
                  )}
                </div>
                {market &&
                  route !== "news-events" &&
                  route !== "stock-popularity" &&
                  !datePublished &&
                  dateNotice}
              </>
            )}
            <DeskSlotContext.Provider value={receiveSlot}>
              <AIShell.Provider
                value={
                  route === "ai"
                    ? {
                        theme,
                        onTheme,
                        mountMusic,
                        menu: () => setDialog("pages"),
                        find: () => setDialog("search"),
                        guide: () => setDialog("guide"),
                        home: marketHref,
                      }
                    : null
                }
              >
                {children}
              </AIShell.Provider>
            </DeskSlotContext.Provider>
            {route !== "ai" && (
              <footer className="desk-footer">
                <span>
                  {import.meta.env.VITE_DESK_PREVIEW === "1"
                    ? "独立联调 · 本机副本 · 采集与外发已关闭"
                    : hosted
                      ? "公开工作台 · 已发布快照"
                      : "本地工作台 · 已发布快照"}
                </span>
                <button type="button" onClick={openOutline}>
                  本页目录
                </button>
                <button type="button" onClick={() => setDialog("guide")}>
                  使用说明
                </button>
                <button type="button" onClick={() => setDialog("sources")}>
                  数据口径
                </button>
              </footer>
            )}
          </div>
          <nav className="desk-dock" aria-label="移动任务导航">
            {groups.slice(0, 4).map((g, i) => {
              const Icon = icons[i];
              return (
                <button
                  type="button"
                  key={g.name}
                  aria-current={activeIndex === i ? "true" : undefined}
                  onClick={() => go(g.ids[0])}
                >
                  <span>
                    <Icon size={18} />
                  </span>
                  {g.name}
                </button>
              );
            })}
            <button
              type="button"
              aria-current={activeIndex >= 4 ? "true" : undefined}
              onClick={() => setDialog("pages")}
            >
              <span>
                <LayoutGrid size={18} />
              </span>
              全部
            </button>
          </nav>
        </main>
        {dialog === "search" && (
          <DeskSearch
            entries={entries}
            onClose={close}
            onNavigate={go}
            onStock={props.onStock}
            onSector={props.onSector}
            date={market ? date : dataDate}
          />
        )}
        {dialog === "guide" && (
          <Modal title="使用说明" onClose={close}>
            <div className="modal-body desk-date-help">
              <div className="desk-instance">
                <strong>{props.instanceLabel || environment}</strong>
                <span>
                  {connection}
                  {props.version && " · v" + props.version}
                </span>
                <small>
                  {props.instanceLabel && environment + " · "}行情截止{" "}
                  {currentDate}
                </small>
              </div>
              <h3>从复盘台开始</h3>
              <p>
                按时间轴选择竞价、盘中、午评或收盘。「速览」先看当档变化和主线，切到「完整」可展开详细图表与核对入口。两种视图共用日期和时点。按
                ⌘ K 或 Ctrl K
                查找股票、板块和功能。“本页目录”可以跳到当前页面的章节。
              </p>
              <p>
                点股票名称核对所选时点的证据，收盘资料单独查看。在个股图里点“划线”可打开右侧工具，按
                Esc 逐层返回。
              </p>
              {import.meta.env.VITE_DESK_PREVIEW === "1" && (
                <p>
                  当前使用独立本机副本。记录只保留在副本内，采集、任务执行、外发和配置变更已关闭。
                </p>
              )}
              <div className="desk-directory-foot">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setDialog("pages")}
                >
                  全部入口
                </button>
                <a className="btn" href={"?ui=classic" + window.location.hash}>
                  经典界面 <ArrowUpRight size={13} />
                </a>
                <AuthorContact />
              </div>
            </div>
          </Modal>
        )}
        {dialog === "sources" && (
          <Modal title="数据口径" onClose={close}>
            <div className="modal-body desk-date-help">
              <p>
                行情截止 {currentDate} · 服务日期 {today || "核验中"}。
                {market
                  ? "当前盘面日期 " + (date || "读取中")
                  : "当前功能保留独立日期范围。"}
              </p>
              <h3>留档与观察日</h3>
              <p>
                开盘、分时、午评和收盘分别留档。折线只连接相邻的实采点，缺失档位不补值。盘中暂封需等收盘另行核对。
              </p>
              <h3>行情与成员</h3>
              <p>
                指数用来源原始点位，成交额按人民币展示。成员采集日、归档日和股票报价日分开标明。指数成交额不能当作资金净流入。
              </p>
              <h3>指标与策略</h3>
              <p>
                图表的复权方式、报价连续性和形成中周期试算只作用于看图。策略、跟踪、回测按各自的冻结条件计算。
              </p>
              <button type="button" className="btn" onClick={() => go("data")}>
                查看数据中心
              </button>
            </div>
          </Modal>
        )}
        {dialog === "date" && (
          <Modal title="观察日期" onClose={close}>
            <div className="modal-body desk-date-help">
              {route === "stock-popularity" ? (
                <>
                  <p>
                    热榜观察日为 {date}。启用计划后，交易日从 09:00 到 15:00
                    各留一份整点榜。其他手动取样按采集时间单列。
                  </p>
                  <p>
                    15:00
                    前仅查看此前已经收盘的行情。缺档不跨时段或跨日计算涨分。
                  </p>
                  {dateFixed && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        close();
                        onResetDate();
                      }}
                    >
                      回到今天
                    </button>
                  )}
                </>
              ) : route === "news-events" ? (
                <>
                  <p>
                    当前消息日期为 {date}，按北京时间查看当天发布的快讯。最近 30
                    个自然日可选周末与休市日。
                  </p>
                  <p>
                    历史默认只显示当天结束前已留存的内容。「含事后补收」还会显示之后才收录的消息和更正。
                  </p>
                  {dateFixed && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        close();
                        onResetDate();
                      }}
                    >
                      回到今天
                    </button>
                  )}
                </>
              ) : (
                dateNotice
              )}
              {route === "intraday" && selected?.showStatus && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    close();
                    selected.showStatus?.();
                  }}
                >
                  盘中采集与状态
                </button>
              )}
              {route !== "news-events" && route !== "stock-popularity" && (
                <p>
                  沿时间轴切换会保留所选日期。竞价、午评和盘中各档只展示对应时点的留档。无留档的时点仍可打开核对原因。
                </p>
              )}
              <p>
                盘面共用观察日，观察池、策略、题材、研究、回测和配置各自保留日期。
              </p>
              <p>
                行情截止 {currentDate} · 服务日期 {today || "核验中"}
              </p>
            </div>
          </Modal>
        )}
        {dialog === "pages" && (
          <Modal title="全部入口" onClose={close} wide>
            <div className="modal-body desk-catalog">
              {groups.map((g, i) => {
                const Icon = icons[i];
                return (
                  <section key={g.name}>
                    <h3>
                      <Icon size={17} />
                      {g.name}
                    </h3>
                    {pageButtons(g.ids)}
                  </section>
                );
              })}
            </div>
          </Modal>
        )}
        {dialog === "outline" && (
          <Modal title={active.name + " · 本页目录"} onClose={close}>
            <div className="modal-body desk-index">
              <div className="desk-outline-context">
                <strong>
                  {market ? date || "日期读取中" : "行情截止 " + currentDate}
                  {route === "intraday" &&
                    selected?.date === date &&
                    selected?.slot &&
                    " · " + stageLabel(selected.slot as Stage)}
                </strong>
                <button type="button" onClick={() => setDialog("guide")}>
                  使用说明
                </button>
                <button type="button" onClick={() => setDialog("sources")}>
                  数据口径
                </button>
              </div>
              <div className="desk-index-group">{pageButtons(group.ids)}</div>
              {route === "intraday" && selected?.showStatus && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    close();
                    selected.showStatus?.();
                  }}
                >
                  各档状态与留存时间 · 采集设置
                </button>
              )}
              {outline.length > 1 && (
                <div className="desk-outline-steps">
                  <button
                    type="button"
                    className="btn"
                    disabled={current <= 0}
                    onClick={() => jump(outline[current - 1]?.node)}
                  >
                    <ArrowUp size={14} />
                    上一节
                  </button>
                  <span>
                    第 {current + 1} / {outline.length} 节
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={current >= outline.length - 1}
                    onClick={() => jump(outline[current + 1]?.node)}
                  >
                    下一节
                    <ArrowDown size={14} />
                  </button>
                </div>
              )}
              {outline.length > 0 ? (
                <div className="desk-sections">
                  {outline.map(({ node, title, description }, i) => (
                    <button
                      type="button"
                      key={i}
                      aria-current={i === current ? "location" : undefined}
                      onClick={() => jump(node)}
                    >
                      <small>{String(i + 1).padStart(2, "0")}</small>
                      {title}
                      {description && <span>{description}</span>}
                    </button>
                  ))}
                </div>
              ) : (
                <p>
                  <CircleHelp size={16} />
                  本页的操作随当前数据和选择显示。
                </p>
              )}
              {outline.length > 1 && (
                <small className="desk-page-keys">
                  在页面按 Alt + PageUp 或 PageDown 切换章节。
                </small>
              )}
              <div className="desk-directory-foot">
                <button className="btn" onClick={() => setDialog("pages")}>
                  <LayoutGrid size={16} />
                  全部 {entries.length} 个入口
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => edge(false)}
                >
                  <ArrowUp size={15} />
                  页首
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => edge(true)}
                >
                  <ArrowDown size={15} />
                  页尾
                </button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    </ReviewModeProvider>
  );
}
