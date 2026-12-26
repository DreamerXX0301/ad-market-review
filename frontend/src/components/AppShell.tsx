import DeskShell from "../features/desk/DeskShell";
import { inDesk } from "../features/desk/navigation";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Boxes,
  CalendarDays,
  ChartCandlestick,
  ChevronRight,
  Database,
  FlaskConical,
  Flame,
  Layers3,
  Menu,
  MessageSquare,
  Moon,
  Network,
  Newspaper,
  Settings2,
  Search,
  ShieldAlert,
  Sun,
  Sunrise,
  Star,
  Target,
  TrendingUp,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Row } from "../lib/api";
import InstrumentSearch from "./InstrumentSearch";
import MarketDatePicker from "./MarketDatePicker";
import MarketDateNotice from "./MarketDateNotice";
import PostCloseStatus from "./PostCloseStatus";
import ActiveTaskBanner from "./ActiveTaskBanner";
import AuthorContact from "./AuthorContact";
import BackgroundMusic from "../features/music/BackgroundMusic";
import { hosted } from "../lib/deployment";
import "./Brand.css";
import "./AppShell.css";
import LineAlertNotice from "../features/watchlist/LineAlertNotice";
import {
  sectorTabs,
  rotationTab,
  SectorScope,
  useMarketNavigation,
} from "../features/core-observation/pulse/SectorNavigation";
export const navigation = [
  {
    label: "盘面研究",
    items: [
      { id: "market", name: "盘面总览", icon: BarChart3 },
      {
        id: "auction",
        name: "盘前竞价",
        icon: Sunrise,
      },
      { id: "intraday", name: "盘中观察", icon: TrendingUp },
      { id: "noon", name: "午评快照", icon: Sun },
      { id: "news-events", name: "消息与事件", icon: Newspaper },
      { id: "indices", name: "指数行情", icon: ChartCandlestick },
      { id: "emotion", name: "市场情绪", icon: Activity },
      { id: "sectors", name: "行业与概念", icon: Layers3 },
      { id: "ladder", name: "涨停梯队", icon: Boxes },
      { id: "dragon-tiger", name: "龙虎榜", icon: ArrowLeftRight },
      { id: "gainers", name: "30日涨幅榜", icon: TrendingUp },
      ...(hosted
        ? []
        : [{ id: "stock-popularity", name: "个股热榜", icon: Flame }]),
      { id: "abnormal", name: "异动与监管", icon: ShieldAlert },
    ],
  },
  {
    label: "自定义研究",
    items: [
      { id: "topics", name: "题材库", icon: Network },
      { id: "strategy", name: "策略管理", icon: Settings2 },
      { id: "tracking", name: "策略跟踪", icon: Target },
      { id: "monitor", name: "盘中监控", icon: Activity },
      { id: "core-observation", name: "核心观察", icon: Target },
      { id: "watchlist", name: "我的自选", icon: Star },
      { id: "zodiac", name: "生肖跟踪", icon: CalendarDays },
      { id: "research", name: "个股研究", icon: BookOpen },
      { id: "ai", name: "AI 助手", icon: MessageSquare },
      { id: "backtest", name: "策略回测", icon: FlaskConical },
    ],
  },
  {
    label: "管理",
    items: [
      { id: "data", name: "数据中心", icon: Database },
      ...(hosted ? [] : [{ id: "sources", name: "数据源", icon: Settings2 }]),
    ],
  },
];
export const marketRoutes = new Set(navigation[0].items.map((x) => x.id));
export const routeTitles = Object.fromEntries(
  navigation.flatMap((g) => g.items.map((x) => [x.id, x.name])),
);
export type AppShellProps = {
  route: string;
  marketHref: string;
  onNavigate: (route: string) => void;
  date: string;
  onDate: (date: string) => void;
  onResetDate: () => void;
  today: string;
  reviewDay?: string;
  dateFixed: boolean;
  datePublished: boolean;
  dates: string[];
  dataDate?: string;
  dataLoading?: boolean;
  dataError?: boolean;
  version?: string;
  instanceLabel?: string;
  theme: string;
  onTheme: () => void;
  onStock: (id: string) => void;
  onSector: (row: Row) => void;
  children: ReactNode;
};
export default function AppShell(props: AppShellProps) {
  const {
    route,
    marketHref,
    onNavigate,
    date,
    onDate,
    onResetDate,
    today,
    dateFixed,
    datePublished,
    dates,
    dataDate,
    dataLoading = false,
    dataError = false,
    theme,
    onTheme,
    onStock,
    onSector,
    children,
  } = props;

  const { page, scope, navigate } = useMarketNavigation(
    route,
    date,
    dateFixed,
    onNavigate,
  );
  const mainRef = useRef<HTMLElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const navigationWasOpen = useRef(false);
  const routeScroll = useRef(
    new Map<string, [number, number, number, number]>(),
  );
  useLayoutEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    return () => {
      history.scrollRestoration = previous;
    };
  }, []);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const [left, top, mainLeft, mainTop] = routeScroll.current.get(page) ?? [
      0, 0, 0, 0,
    ];
    window.scrollTo({ left, top, behavior: "instant" });
    main?.scrollTo({ left: mainLeft, top: mainTop, behavior: "instant" });
    function rememberScroll() {
      routeScroll.current.set(page, [
        window.scrollX,
        window.scrollY,
        main?.scrollLeft ?? 0,
        main?.scrollTop ?? 0,
      ]);
    }
    window.addEventListener("scroll", rememberScroll, { passive: true });
    main?.addEventListener("scroll", rememberScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", rememberScroll);
      main?.removeEventListener("scroll", rememberScroll);
    };
  }, [page]);
  const [mobileOpen, setMobileOpen] = useState(false),
    [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  useLayoutEffect(() => {
    if (mobileOpen) {
      (
        sidebar.current?.querySelector<HTMLElement>("[aria-current=page]") ||
        sidebar.current?.querySelector<HTMLElement>(".brand")
      )?.focus();
    } else if (
      navigationWasOpen.current &&
      window.matchMedia("(max-width: 760px)").matches
    ) {
      menuButton.current?.focus({ preventScroll: true });
    }
    navigationWasOpen.current = mobileOpen;
  }, [mobileOpen]);
  useEffect(() => {
    const onResize = () => {
      if (!window.matchMedia("(max-width: 760px)").matches)
        setMobileOpen(false);
      if (!window.matchMedia("(max-width: 600px)").matches)
        setMobileSearchOpen(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  function closeMobileSearch() {
    setMobileSearchOpen(false);
    searchButton.current?.focus({ preventScroll: true });
  }
  if (inDesk())
    return (
      <SectorScope.Provider value={scope}>
        <DeskShell
          {...props}
          selectedPage={page}
          onNavigate={navigate}
          mainRef={mainRef}
          entries={navigation.flatMap((group) => group.items)}
        />
      </SectorScope.Provider>
    );
  const isMarket = marketRoutes.has(route);
  const workspace = isMarket
    ? "market"
    : ["data", "sources"].includes(route)
      ? "data"
      : route === "research" || route === "ai"
        ? "research"
        : "strategy";
  const currentNavigation = navigation
    .flatMap((group) => group.items)
    .find((item) => item.id === route);
  const PageIcon =
    page === "rotation"
      ? rotationTab.icon
      : currentNavigation?.icon || BarChart3;
  const displayedDataDate =
    dataDate || (dataLoading ? "读取中…" : dataError ? "读取失败" : "未初始化");
  return (
    <div className="app-layout" data-workspace={workspace} data-route={route}>
      <button
        className={"mobile-overlay " + (mobileOpen ? "visible" : "")}
        aria-label="关闭导航"
        tabIndex={-1}
        onClick={() => setMobileOpen(false)}
      />
      <aside
        id="workspace-navigation"
        className={"sidebar " + (mobileOpen ? "mobile-open" : "")}
        ref={sidebar}
        role={mobileOpen ? "dialog" : undefined}
        aria-modal={mobileOpen ? true : undefined}
        aria-label={mobileOpen ? "页面导航" : undefined}
        onKeyDown={(event) => {
          if (
            !mobileOpen ||
            !event.currentTarget.contains(event.target as Node)
          )
            return;
          if (event.key === "Escape") {
            event.preventDefault();
            setMobileOpen(false);
          }
          if (event.key !== "Tab") return;
          const controls = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              "a[href], button:not([disabled])",
            ),
          ).filter((item) => item.getClientRects().length > 0);
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && event.target === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <a
          className="brand brand--dreamer"
          href={marketHref}
          aria-label="冒险的梦想家 · 返回盘面总览"
          onClick={(event) => {
            if (
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            )
              return;
            event.preventDefault();
            onNavigate("market");
            setMobileOpen(false);
          }}
        >
          <div className="brand-mark">
            <svg width="25" height="25" viewBox="0 0 25 25" aria-hidden="true">
              <path
                d="M3 18V12M9 21V7M15 17V3M21 13V6"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div className="brand-copy">
            <strong>冒险的梦想家</strong>
            <span>行情 · 策略 · 研究</span>
          </div>
        </a>
        <div className="sidebar-workspace">
          <span className="status-dot good" />
          本地研究工作台<span className="local-tag">本地</span>
        </div>
        <nav aria-label="工作台页面">
          {navigation.map((group) => (
            <div
              className="nav-group"
              key={group.label}
              data-tone={
                group.label === "盘面研究"
                  ? "market"
                  : group.label === "管理"
                    ? "data"
                    : "strategy"
              }
            >
              <div className="nav-group-title">{group.label}</div>
              {sectorTabs(group.items, (item) => item.id, rotationTab).map(
                (item) => (
                  <button
                    className={
                      page === item.id ? "nav-item active" : "nav-item"
                    }
                    key={item.id}
                    aria-current={page === item.id ? "page" : undefined}
                    onClick={() => {
                      navigate(item.id);
                      setMobileOpen(false);
                    }}
                  >
                    <item.icon size={16} />
                    <span>{item.name}</span>
                    {item.id === "backtest" && (
                      <span className="nav-new">研究</span>
                    )}
                  </button>
                ),
              )}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div>
            <span className="status-dot good" />
            本机数据服务
          </div>
          <p>盘后可自动或手动更新</p>
          <button className="theme-toggle" onClick={onTheme}>
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === "dark" ? "切换浅色" : "切换深色"}</span>
            <kbd>◐</kbd>
          </button>
        </div>
      </aside>
      <main className="app-main" ref={mainRef} inert={mobileOpen}>
        <header className="topbar">
          <div className="topbar-title">
            <button
              className="icon-btn mobile-menu"
              aria-label="打开导航"
              aria-controls="workspace-navigation"
              aria-expanded={mobileOpen}
              ref={menuButton}
              onClick={() => {
                setMobileSearchOpen(false);
                setMobileOpen(true);
              }}
            >
              <Menu size={20} />
            </button>
            <div className="page-heading-icon">
              <PageIcon size={23} strokeWidth={1.7} />
            </div>
            <div>
              <div className="breadcrumb dreamer-breadcrumb">
                <span className="breadcrumb-product">冒险的梦想家</span>
                <ChevronRight size={11} />{" "}
                {isMarket
                  ? "盘面研究"
                  : route === "data" || route === "sources"
                    ? "数据管理"
                    : "自定义研究"}
              </div>
              <h1>
                {page === "rotation"
                  ? rotationTab.name
                  : routeTitles[route] || "盘面总览"}
              </h1>
            </div>
          </div>
          <div className="topbar-controls">
            <button
              className="icon-btn mobile-search-toggle"
              aria-label="搜索股票、指数、行业和概念"
              aria-controls="workspace-search"
              aria-expanded={mobileSearchOpen}
              ref={searchButton}
              onClick={() => {
                if (mobileSearchOpen) closeMobileSearch();
                else setMobileSearchOpen(true);
              }}
            >
              <Search size={17} />
            </button>
            <InstrumentSearch
              compact
              includeSectors
              recentStocks
              placeholder="名称 / 代码 / 拼音 / 首字母"
              onSelect={(id) => onStock(id)}
              onSector={onSector}
            />
            {isMarket ? (
              <MarketDatePicker
                value={date}
                dates={dates}
                onChange={onDate}
                onLatest={onResetDate}
                scope={route === "stock-popularity" ? "popularity" : "market"}
                fixed={dateFixed}
              />
            ) : route === "ai" ? (
              <div className="current-business-date">股票研究 · 行情复盘</div>
            ) : (
              <div className="current-business-date">
                <span
                  className={`status-dot${dataDate ? " good" : ""}`}
                  aria-hidden="true"
                />
                <span className="topbar-date-label">行情截止</span>
                {dataDate ? (
                  <time className="topbar-date-value" dateTime={dataDate}>
                    {displayedDataDate}
                  </time>
                ) : (
                  <span className="topbar-date-value">{displayedDataDate}</span>
                )}
              </div>
            )}
            <LineAlertNotice
              businessDate={dataDate}
              today={today}
              onNavigate={onNavigate}
            />
            <BackgroundMusic route={route} />
            <AuthorContact iconClass="icon-btn author-contact-trigger" />
          </div>
        </header>
        {mobileSearchOpen && (
          <div
            id="workspace-search"
            className="mobile-global-search"
            role="search"
            aria-label="全局搜索"
            onKeyDownCapture={(event) => {
              if (
                event.key === "Escape" &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                closeMobileSearch();
              }
            }}
          >
            <InstrumentSearch
              autoFocus
              includeSectors
              recentStocks
              placeholder="名称 / 代码 / 拼音 / 首字母"
              onSector={(row) => {
                setMobileSearchOpen(false);
                onSector(row);
              }}
              onSelect={(id) => {
                setMobileSearchOpen(false);
                onStock(id);
              }}
            />
            <button
              className="icon-btn"
              aria-label="关闭搜索"
              onClick={closeMobileSearch}
            >
              <X size={18} />
            </button>
          </div>
        )}
        <div className="page-container">
          <PostCloseStatus
            date={dateFixed ? date : undefined}
            onLatest={onResetDate}
            onTask={(id) => {
              location.hash = "#data?task=" + encodeURIComponent(id);
            }}
          />
          <ActiveTaskBanner onNavigate={onNavigate} />
          {isMarket &&
            route !== "intraday" &&
            route !== "news-events" &&
            route !== "stock-popularity" && (
              <MarketDateNotice
                date={date}
                today={today}
                reviewDay={props.reviewDay}
                latest={dataDate || ""}
                intraday={route === "noon" || route === "auction"}
                fixed={dateFixed}
                published={datePublished}
                onReset={onResetDate}
              />
            )}
          <SectorScope.Provider value={scope}>{children}</SectorScope.Provider>
          {route !== "ai" && (
            <footer className="workspace-footer dreamer-footer">
              <span>
                <strong>冒险的梦想家</strong>
                <span className="footer-product-description">
                  {" "}
                  · 本地 A股研究工作台
                </span>
              </span>
              <span>
                数据来自已发布快照 · 未知数据不补零 · 研究结果不代表交易指令
              </span>
            </footer>
          )}
        </div>
      </main>
    </div>
  );
}
