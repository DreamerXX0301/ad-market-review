import { inDesk } from "./features/desk/navigation";
import { hosted } from "./lib/deployment";
import DeskSession from "./features/desk/DeskSession";
import {
  refreshTaskActivity,
  setTaskActivityReviewDate,
} from "./components/taskActivity";
import {
  drawerListLocation,
  readDrawerReturn,
  restoreAIScroll,
  withoutReturnParams,
} from "./features/ai/aiNavigation";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiPageActivity, prepareDeskHome, useApi } from "./lib/api";
import type { Row } from "./lib/api";
import { lazyView } from "./components/LazyView";
import MarketToolHost from "./features/core-observation/MarketToolHost";
import { ChartBridge } from "./features/core-observation/pulse/ChartBridge";
import {
  legacyTool,
  manualDateLink,
  toolDateLink,
} from "./features/core-observation/pulse/routes";
import AppShell, { marketRoutes, routeTitles } from "./components/AppShell";
import { migrateMonitorUrl } from "./features/monitor/monitorRoute";
import { monitorEventFilter } from "./features/monitor/monitorTypes";
const IntradayMonitor = lazyView(
  () => import("./features/monitor/IntradayMonitor"),
);
const CoreObservation = lazyView(
  () => import("./features/core-observation/CoreWorkbench"),
);
import {
  coreStockSelection,
  coreServerDay,
  coreWorkspaceDate,
} from "./features/core-observation/coreObservationNavigation";
import { isCalendarDate } from "./components/marketDate";
import { plainReviewStage } from "./features/market/reviewNavigation";
import { manualPoolPath } from "./features/core-observation/coreManualApi";
import type { ManualPool } from "./features/core-observation/coreManualApi";
import { ChartMarketDatesContext } from "./components/MarketDatePicker";
import {
  intradayChartSelection,
  type IntradayReplayPoint,
} from "./components/intradayChartNavigation";
import {
  completedReviewDate,
  defaultReviewDate,
  isIntradayReview,
  marketViewDate,
  newsCalendarDates,
  linkedLadderView,
  linkedMarketDate,
  marketPageLink,
} from "./components/marketViewDate";
import type { LadderView, MarketDateChoice } from "./components/marketViewDate";
import {
  Empty,
  ErrorBox,
  Toast,
  ToastProvider,
  Loading,
  Panel,
} from "./components/UI";
const StockDrawer = lazyView(() =>
  import("./components/Charts").then((m) => ({ default: m.StockDrawer })),
);
import type { ChartEventBaseline, StockDrawerView } from "./components/Charts";
import {
  createStockNavigation,
  stockSelectionForOpen,
  stepStockSelection,
  selectStockNavigationItem,
  trackingEventBaseline,
} from "./components/stockNavigation";
import type {
  StockChartTool,
  StockNavigation,
  StockSelection,
} from "./components/stockNavigation";
const MarketOverview = lazyView(() =>
  import("./features/market/Market").then((m) => ({
    default: m.MarketOverview,
  })),
);
const MarketPage = lazyView(() =>
  import("./features/market/Market").then((m) => ({ default: m.MarketPage })),
);
const StockPopularity = lazyView(
  () => import("./features/market/popularity/StockPopularity"),
);
const DeskDragon = lazyView(() => import("./features/desk/DeskDragon"));
const DragonTiger = lazyView(() => import("./features/market/DragonTiger"));
const IntradayObservation = lazyView(
  () => import("./features/market/IntradayObservation"),
);
const NoonReview = lazyView(() => import("./features/market/NoonReview"));
const NewsEvents = lazyView(() => import("./features/market/NewsEvents"));
const AuctionReview = lazyView(() => import("./features/market/AuctionReview"));
import {
  noonCalendarDates,
  noonChartDate,
  noonSectorSelection,
} from "./features/market/noonPresentation";
import {
  noonCloseChartDate,
  noonCloseSectorSelection,
} from "./features/market/noonCloseNavigation";
import {
  MarketPrefetchContext,
  marketPrimaryReadPath,
  sameDayMarketPaths,
} from "./features/market/useHistoricalPrefetch";
const Topics = lazyView(() => import("./features/topics/Topics"));
const Strategies = lazyView(() => import("./features/strategies/Strategies"));
const Tracking = lazyView(() => import("./features/tracking/Tracking"));
const Watchlist = lazyView(() => import("./features/watchlist/Watchlist"));
const Zodiac = lazyView(() => import("./features/zodiac/Zodiac"));
const Backtests = lazyView(() => import("./features/backtests/Backtests"));
const DataCenter = lazyView(() => import("./features/data/DataCenter"));
const Sources = lazyView(() => import("./features/sources/Sources"));
const Research = lazyView(() => import("./features/research/Research"));
import type { ResearchOrigin } from "./features/research/Research";
const AIHub = lazyView(() => import("./features/ai/AIHub"));
import { upgradeChatLocation } from "./features/ai/aiNavigation";
import ReadonlyPreviewBanner from "./components/ReadonlyPreviewBanner";
import { WorkspacePageVisibility } from "./components/workspacePageVisibility";
const SectorChartDialog = lazyView(
  () => import("./features/market/SectorChartDialog"),
);
const SectorMembersDialog = lazyView(
  () => import("./features/sector/SectorMembersDialog"),
);
const NoonSectorDialog = lazyView(
  () => import("./features/market/NoonSectorDialog"),
);
import { globalSectorSelection } from "./components/searchPresentation";
import { marketInstallationState } from "./components/marketInstallation";
import IncrementProgressDialog from "./components/IncrementProgressDialog";
type SectorSelection = NonNullable<ReturnType<typeof globalSectorSelection>> & {
  topic: {
    noon_scope_notice?: string;
    noon_snapshot_date?: string;
    noon_chart_as_of?: string;
    noon_members_snapshot_id?: string;
  };
};
type StockDetailSelection = StockSelection & {
  noonSnapshotId?: string;
  intradaySnapshotId?: string;
  replayPoint?: IntradayReplayPoint;
  eventBaseline?: ChartEventBaseline;
  initialView?: StockDrawerView;
  withoutOriginalList?: boolean;
};

// The date manually selected on the chart is a starting point, not the
// monitoring replay boundary. Rebuild the latter even after a page reload.
function monitorReturnSelection(
  id: string,
  observed: string,
  published: string[],
  latest: string,
  cached?: StockDetailSelection,
): StockDetailSelection | null {
  const nav = cached?.navigation;
  const through = published
    .filter(
      (day) =>
        day <= observed &&
        day <= latest &&
        (!nav?.maxChartDate || day <= nav.maxChartDate),
    )
    .at(-1);
  if (!through) return null;
  if (nav && cached) {
    const asOf = nav.asOf && nav.asOf <= through ? nav.asOf : through;
    if (nav.maxChartDate === through && cached.asOf === asOf) return cached;
    return {
      ...cached,
      asOf,
      navigation: { ...nav, asOf, maxChartDate: through },
    };
  }
  const single = createStockNavigation([{ instrument_id: id }], {
    source: "market",
    scopeKey: `monitor:return:${observed}:${id}`,
    label: "盘中监控 · 原提醒标的",
    observationDate: observed,
    asOf: through,
    maxChartDate: through,
  });
  return { ...stockSelectionForOpen(id, single), withoutOriginalList: true };
}

type ResearchEntry = ResearchOrigin & {
  visit: number;
  route: string;
  hash: string;
  dateChoice: MarketDateChoice;
  stock: StockDetailSelection;
  sector: SectorSelection | null;
};
// Opening a stock drawer keeps the active market list's inputs unchanged.
const MemoMarketPage = memo(MarketPage);
const currentRoute = () => {
  if (location.search?.includes("monitor_")) {
    const url = new URL(location.href);
    if (migrateMonitorUrl(url))
      window.history.replaceState(window.history.state, "", url);
  }
  const upgraded = upgradeChatLocation(location.hash);
  if (upgraded !== location.hash)
    window.history.replaceState(window.history.state, "", upgraded);
  const hash = location.hash.slice(1).split("?")[0];
  if (hosted && hash === "sources") {
    history.replaceState(history.state, "", "#data");
    return "data";
  }
  if (hash === "flow") return "sectors";
  return routeTitles[hash] ? hash : "market";
};

function coreWorkspaceHash(day: string) {
  return day ? `#core-observation?date=${day}` : "#core-observation";
}
function readInitialTheme() {
  const fallback =
    typeof document !== "undefined" &&
    document.documentElement?.dataset?.layout === "desk"
      ? "light"
      : "dark";
  try {
    return localStorage.getItem("shixu-theme") || fallback;
  } catch {
    return fallback;
  }
}
function persistTheme(theme: string) {
  try {
    localStorage.setItem("shixu-theme", theme);
  } catch {
    // Restricted browser storage leaves the current in-memory theme usable.
  }
}
// Keep form state while a page is hidden, without sending date changes through
// every previously visited market page and chart. Activation receives fresh props.
const RetainedPage = memo(
  function RetainedPage({
    children,
  }: {
    active: boolean;
    children: ReactNode;
  }) {
    return <>{children}</>;
  },
  (_previous, next) => !next.active,
);
export default function App() {
  const bootstrap = useApi<Row>("/bootstrap?scope=navigation");
  const [visible, setVisible] = useState(() => !document.hidden);
  const [incrementBlocked, setIncrementBlocked] = useState(true);
  const publicUpdate =
    hosted && incrementBlocked && bootstrap.errorStatus === 409;
  const [coreDate, setCoreDate] = useState(() => {
    if (!location.hash.startsWith("#core-observation")) return "";
    const value = new URLSearchParams(location.hash.split("?")[1]).get("date");
    return value && isCalendarDate(value) ? value : "";
  });
  const [monitorVisit, setMonitorVisit] = useState(0);
  const [route, setRoute] = useState(currentRoute),
    [visited, setVisited] = useState<string[]>([currentRoute()]),
    // Hourly attention rankings have a natural-day clock, even on weekends.
    [popularityDay, setPopularityDay] = useState(() =>
      currentRoute() === "stock-popularity"
        ? linkedMarketDate(location.hash, marketRoutes)
        : null,
    ),
    [dateChoice, setDateChoice] = useState<MarketDateChoice>(() => {
      if (currentRoute() === "stock-popularity") return null;
      const day = linkedMarketDate(location.hash, marketRoutes);
      return day ? { date: day, mode: "manual" } : null;
    }),
    [ladderView, setLadderView] = useState(() =>
      linkedLadderView(location.hash),
    ),
    [stock, setStock] = useState<StockDetailSelection | null>(null),
    [researchEntry, setResearchEntry] = useState<ResearchEntry | null>(null),
    [context, setContext] = useState<Record<string, Row>>({}),
    [sector, setSector] = useState<SectorSelection | null>(null),
    [theme, setTheme] = useState(readInitialTheme),
    [toast, setToast] = useState<{ message: string; kind: string } | null>(
      null,
    );
  const noonDates = useApi<Row>(
    visited.some((page) => marketRoutes.has(page) && page !== "auction")
      ? "/market/noon/dates"
      : null,
  );
  const auctionDates = useApi<Row>(
    visited.includes("auction") ? "/market/auction/dates" : null,
  );
  // The core workspace owns its date. Its server clock is a SQLite-only read,
  // not a reason to move the shared market view to today's unpublished close.
  const coreClock = useApi<ManualPool>(
    visited.includes("core-observation") ? manualPoolPath : null,
  );
  const coreToday = coreServerDay(coreClock.data?.today, null);
  const coreWorkspace = coreWorkspaceDate(coreDate, coreClock);
  const reviewDates = route === "auction" ? auctionDates : noonDates;
  const responseToday = reviewDates.data?.today;
  const session = reviewDates.data?.today_session;
  const retainedDate = reviewDates.data?.latest_review_date;
  const directoryClock = useMemo(
    () =>
      typeof responseToday === "string" && isCalendarDate(responseToday)
        ? {
            today: responseToday,
            today_session: session,
            latest_review_date: retainedDate,
          }
        : null,
    [responseToday, session, retainedDate],
  );
  const [knownClock, setKnownClock] = useState(directoryClock);
  // A shared Beijing clock survives a route change while the other directory loads.
  const clock =
    directoryClock && directoryClock.today >= (knownClock?.today || "")
      ? directoryClock
      : knownClock;
  const today = clock?.today || "";
  useEffect(() => {
    if (!today) return;
    setKnownClock(clock);
    setDateChoice((choice) =>
      choice?.mode === "result" && choice.date === today ? null : choice,
    );
  }, [today, clock]);
  const dates = useMemo(
    () => [...(bootstrap.data?.market_dates || [])].sort(),
    [bootstrap.data?.market_dates],
  );
  useEffect(() => {
    if (hosted || !bootstrap.loading || bootstrap.data) return;
    if (route === "market" || route === "indices")
      void MarketOverview.preload();
    else if (
      ["sectors", "emotion", "ladder", "gainers", "abnormal"].includes(route)
    )
      void MarketPage.preload();
  }, [route, bootstrap.loading, bootstrap.data]);
  const latestDate = bootstrap.data?.data_date || dates.at(-1) || "";
  const reviewDay = defaultReviewDate(latestDate, today, clock);
  const stageLink =
    dateChoice?.mode === "manual" && dateChoice.date > latestDate
      ? plainReviewStage(route, location.hash, dateChoice.date)
      : null;
  const correctStage =
    !!stageLink &&
    dateChoice?.date === today &&
    !!reviewDay &&
    reviewDay < today &&
    !!latestDate;
  const waitForCalendar =
    !!stageLink && !today && !reviewDates.error && !reviewDates.data;
  const date =
    waitForCalendar || correctStage
      ? ""
      : route === "stock-popularity"
        ? popularityDay || today
        : marketViewDate(route, dateChoice, latestDate, today, reviewDay);
  // Normalize before mounting the page, so a slot link and its first read agree on the day.
  const correctedSlot = stageLink?.slot;
  useLayoutEffect(() => {
    if (!correctStage) return;
    const hash = correctedSlot
      ? marketPageLink(route, reviewDay) + "&slot=" + correctedSlot
      : marketPageLink(route);
    window.history.replaceState(window.history.state, "", hash);
    setDateChoice(correctedSlot ? { date: reviewDay, mode: "manual" } : null);
  }, [correctStage, correctedSlot, route, reviewDay]);
  const marketSnapshotId = bootstrap.data?.market_snapshot_id;
  const homeVisited = visited.includes("market");
  const closeArchive = bootstrap.data?.review_snapshot_id ?? null;
  useEffect(() => {
    if (
      hosted ||
      !inDesk() ||
      !visible ||
      incrementBlocked ||
      homeVisited ||
      !latestDate ||
      !marketSnapshotId ||
      latestDate !== bootstrap.data?.data_date
    )
      return;
    const controller = new AbortController();
    // A date or slot switch has priority over speculative home reads.
    const interactive = ["core-observation", "intraday", "sectors"].includes(
      route,
    );
    let timer: number;
    // A native selector may commit well after it opened, or without a pointer.
    const events = ["pointerdown", "keydown", "change", "hashchange"];
    const postpone = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(prepare, interactive ? 2500 : 650);
    };
    const detach = () => {
      for (const event of events) window.removeEventListener(event, postpone);
    };
    function prepare() {
      detach();
      void prepareDeskHome(
        latestDate,
        marketSnapshotId,
        closeArchive,
        controller.signal,
      ).catch(() => {
        /* Home remains available through its ordinary readers. */
      });
    }
    if (interactive) {
      for (const event of events) window.addEventListener(event, postpone);
    }
    postpone();
    return () => {
      detach();
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    route,
    visible,
    incrementBlocked,
    homeVisited,
    latestDate,
    marketSnapshotId,
    closeArchive,
    bootstrap.data?.data_date,
  ]);
  const marketPrefetch = useMemo(() => {
    if (
      !today ||
      !date ||
      (date !== today && date !== latestDate) ||
      typeof marketSnapshotId !== "string" ||
      !marketSnapshotId
    )
      return null;
    const sourcePath = marketPrimaryReadPath(route, date);
    if (!sourcePath) return null;
    const currentPaths = sameDayMarketPaths(
      marketRoutes,
      route,
      date,
      (target) => {
        // The desk loads the full overview only when its details are opened.
        if (target === "market" && inDesk()) return "";
        if (
          date !== latestDate &&
          !isIntradayReview(target) &&
          target !== "news-events"
        )
          return "";
        return marketViewDate(target, dateChoice, latestDate, today, reviewDay);
      },
    );
    return { date, sourcePath, currentPaths, marketSnapshotId };
  }, [route, date, dateChoice, latestDate, today, reviewDay, marketSnapshotId]);
  const noonPublishedClose = noonCloseChartDate(dates, date, date);
  const noonSectorDay = sector?.topic.noon_snapshot_date ?? "";
  const noonSectorPublishedClose = noonCloseChartDate(
    dates,
    noonSectorDay,
    noonSectorDay,
  );
  const pinnedDay = dateChoice?.mode === "manual" ? dateChoice.date : undefined;
  const setDate = useCallback((day: string) => {
    if (!isCalendarDate(day)) return;
    if (currentRoute() === "stock-popularity") setPopularityDay(day);
    else setDateChoice({ date: day, mode: "manual" });
    if (linkedMarketDate(location.hash, marketRoutes) === day) return;
    const hash = toolDateLink(
      marketPageLink(currentRoute(), day, linkedLadderView(location.hash)),
      location.hash,
    );
    if (hash !== location.hash) location.hash = hash;
  }, []);
  const resetDate = useCallback(() => {
    if (currentRoute() === "stock-popularity") setPopularityDay(null);
    else setDateChoice(null);
    const hash = toolDateLink(
      marketPageLink(
        currentRoute(),
        undefined,
        linkedLadderView(location.hash),
      ),
      location.hash,
    );
    if (hash !== location.hash) location.hash = hash;
  }, []);
  const selectLadderView = useCallback(
    (view: LadderView) => {
      setLadderView(view);
      const hash = marketPageLink("ladder", pinnedDay, view);
      if (hash !== location.hash) location.hash = hash;
    },
    [pinnedDay],
  );
  useEffect(() => {
    if (marketRoutes.has(route)) setTaskActivityReviewDate(date);
  }, [route, date]);
  // The calendar's current day can advance before a new snapshot is saved.
  const calendarInactive = useRef(false);
  useEffect(() => {
    if (!visible || !marketRoutes.has(route)) {
      calendarInactive.current = true;
      return;
    }
    if (calendarInactive.current && (reviewDates.data || reviewDates.error))
      reviewDates.reload();
    calendarInactive.current = false;
    const timer = window.setInterval(reviewDates.reload, 60000);
    return () => window.clearInterval(timer);
  }, [visible, route, reviewDates.reload, reviewDates.data, reviewDates.error]);
  const notify = useCallback(
    (message: string, kind = "success") => setToast({ message, kind }),
    [],
  );
  const navigate = useCallback(
    (next: string, ctx?: Row) => {
      if (hosted && next === "sources") next = "data";
      if (next === "flow") next = "sectors";
      if (next === "stock-popularity") setPopularityDay(null);
      if (next === "monitor") setMonitorVisit((visit) => visit + 1);
      if (next === "ai" && currentRoute() === "ai" && !ctx) return;
      window.dispatchEvent(new Event("workbench-before-route"));
      if (ctx) setContext((v) => ({ ...v, [next]: ctx }));
      location.hash =
        next === "core-observation"
          ? coreWorkspaceHash(coreDate)
          : marketRoutes.has(next)
            ? marketPageLink(
                next,
                next === "stock-popularity" ? undefined : pinnedDay,
                ladderView,
              )
            : next;
      setRoute(next);
      setVisited((v) => (v.includes(next) ? v : [...v, next]));
    },
    [coreDate, pinnedDay, ladderView],
  );
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    const f = () => {
      window.dispatchEvent(new Event("workbench-before-route"));
      // Convert old saved links before a retained core view can consume a different day.
      const redirected = legacyTool(location.hash);
      if (redirected) history.replaceState(history.state, "", redirected);
      const next = currentRoute();
      if (next === "core-observation") {
        const coreDay = new URLSearchParams(location.hash.split("?")[1]).get(
          "date",
        );
        setCoreDate(coreDay && isCalendarDate(coreDay) ? coreDay : "");
      }
      if (next === "stock-popularity") {
        setPopularityDay(linkedMarketDate(location.hash, marketRoutes));
      } else if (marketRoutes.has(next)) {
        const day = linkedMarketDate(location.hash, marketRoutes);
        setDateChoice((choice) => {
          if (day)
            return choice?.mode === "manual" && choice.date === day
              ? choice
              : { date: day, mode: "manual" };
          return choice?.mode === "result" ? choice : null;
        });
        if (next === "ladder") setLadderView(linkedLadderView(location.hash));
      }
      setRoute(next);
      setVisited((v) => (v.includes(next) ? v : [...v, next]));
    };
    window.addEventListener("hashchange", f, true);
    return () => window.removeEventListener("hashchange", f, true);
  }, []);
  // Keep the browsing order in memory only. A reload can still restore a
  // dated profile, but must never reconstruct a group from unrelated symbols.
  // The calendar of the source list can be newer than the latest published
  // close. Stepping the chart must not silently change that list's date.
  const stockSourceDate =
    route === "core-observation"
      ? coreWorkspace.date
      : marketRoutes.has(route)
        ? date
        : stock?.navigation?.observationDate ||
          (route === "monitor"
            ? new URLSearchParams(location.hash.split("?")[1]).get("date") ||
              undefined
            : undefined);
  const aiPositions = useRef(
    new Map<
      string,
      {
        selection: StockDetailSelection;
        list?: string;
      }
    >(),
  );
  useEffect(() => {
    if (!stock || route === "ai") return;
    const key = [route, stock.id, stockSourceDate || ""].join("|");
    const entries = aiPositions.current;
    entries.delete(key);
    if (!stock.navigation || stock.withoutOriginalList) return;
    entries.set(key, {
      selection: stock,
      list: drawerListLocation(
        location.hash,
        route,
        stock.id,
        stockSourceDate,
        monitorEventFilter,
      ),
    });
    if (entries.size > 12) entries.delete(entries.keys().next().value!);
  }, [stock, route, stockSourceDate]);
  // Restore the list hash before the returning page reads filters in its
  // passive effect. A regular menu visit still follows that page's defaults.
  useLayoutEffect(() => {
    if (route === "ai" || location.hash.slice(1).split("?")[0] !== route)
      return;
    const hash = location.hash;
    const target = readDrawerReturn(hash, route);
    // News and research can wait for their own records before restoring the
    // scroll position. Leave the hash intact until that page consumes it.
    if (
      !target &&
      (route === "research" ||
        (route === "news-events" && hash.includes("ai_news=")))
    )
      return;
    if (target && !bootstrap.data && !bootstrap.error) return;
    if (target) {
      const { id, quote, period, profile, date: observed } = target;
      const cached = aiPositions.current.get(
        [route, id, observed || ""].join("|"),
      );
      const selection =
        route === "core-observation"
          ? coreStockSelection(
              id,
              observed || "",
              coreToday,
              dates,
              cached?.selection.navigation,
            )
          : route === "monitor" && observed
            ? monitorReturnSelection(
                id,
                observed,
                dates,
                latestDate,
                cached?.selection,
              )
            : cached?.selection || stockSelectionForOpen(id, undefined, quote);
      const ceiling = selection?.navigation?.maxChartDate;
      if (
        !selection ||
        !dates.includes(quote) ||
        (ceiling && quote > ceiling)
      ) {
        notify(
          "原行情日已不可用或超出观察范围，已返回来源页，未替换为其他日期。",
          "error",
        );
      } else {
        setStock({
          ...selection,
          initialView: { date: quote, period, profile },
        });
        if (!cached)
          notify(
            "已按原日期打开标的。列表顺序未保留，可关闭资料卡回到来源页。",
          );
      }
      const list = cached?.list || withoutReturnParams(hash);
      if (route === "ladder") setLadderView(linkedLadderView(list));
      window.history.replaceState(window.history.state, "", list);
    } else if (hash.includes("ai_scroll=")) {
      window.history.replaceState(
        window.history.state,
        "",
        withoutReturnParams(hash),
      );
    }
    return restoreAIScroll(hash);
  }, [
    route,
    dates,
    latestDate,
    coreToday,
    bootstrap.data,
    bootstrap.error,
    notify,
  ]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    persistTheme(theme);
    window.dispatchEvent(new Event("workbench-theme"));
  }, [theme]);
  useEffect(() => {
    document.title = `${routeTitles[route]} · 冒险的梦想家`;
  }, [route]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    window.dispatchEvent(
      Object.assign(new CustomEvent("workbench-route", { detail: route }), {
        navigation: true,
      }),
    );
  }, [route]);
  const shellDates =
    (route === "news-events" && inDesk()) || route === "stock-popularity"
      ? newsCalendarDates(dates, today)
      : isIntradayReview(route)
        ? noonCalendarDates(dates, {
            ...reviewDates.data,
            today: reviewDay,
          }).filter((day) => day !== today || reviewDay === today)
        : route === "news-events"
          ? noonCalendarDates(dates, { ...noonDates.data, today })
          : dates;
  const noonChartAsOf = noonChartDate(dates, date);
  const openStock = useCallback(
    (
      id: string,
      navigation?: StockNavigation,
      initialChartTool?: StockChartTool,
    ) => {
      if (route === "core-observation") {
        const selection = coreStockSelection(
          id,
          coreWorkspace.date,
          coreToday,
          dates,
          navigation,
        );
        if (!selection) {
          notify("核心观察日期或可用的已发布收盘依据尚未核验。", "error");
          return;
        }
        setStock({ ...selection, initialChartTool });
        return;
      }
      const chartDay = noonPublishedClose || noonChartAsOf;
      if (isIntradayReview(route) && !chartDay) {
        notify("该观察日期之前没有已发布收盘行情，不能打开历史图表。", "error");
        return;
      }
      setStock({
        ...stockSelectionForOpen(
          id,
          navigation,
          isIntradayReview(route)
            ? chartDay || undefined
            : marketRoutes.has(route)
              ? date || undefined
              : undefined,
        ),
        initialChartTool,
      });
    },
    [
      route,
      date,
      noonChartAsOf,
      noonPublishedClose,
      notify,
      coreWorkspace.date,
      coreToday,
      dates,
    ],
  );
  const openSearchedStock = (id: string) => {
    if (
      !marketRoutes.has(route) ||
      isIntradayReview(route) ||
      dates.includes(date)
    ) {
      openStock(id);
      return;
    }
    // News is available before the market's daily close is published.
    if (
      route === "news-events" &&
      dateChoice?.mode !== "manual" &&
      date === today &&
      latestDate < date &&
      dates.includes(latestDate)
    ) {
      setStock(stockSelectionForOpen(id, undefined, latestDate));
      return;
    }
    notify("当前观察日暂无可用的已发布收盘行情。", "error");
  };
  const openTrackedStock = useCallback(
    (id: string, round: Row | null, navigation?: StockNavigation) => {
      setStock({
        ...stockSelectionForOpen(id, navigation),
        ...(round ? { eventBaseline: trackingEventBaseline(round) } : {}),
      });
    },
    [],
  );
  const openNoonCloseStock = (id: string, closeDay: string) => {
    const asOf = noonCloseChartDate(dates, date, closeDay);
    if (!asOf || route !== "noon") {
      notify(
        "该日收盘行情尚未发布或与当前回看日期不符，暂不能打开图表。",
        "error",
      );
      return;
    }
    setStock(stockSelectionForOpen(id, undefined, asOf));
  };
  const openSectorMemberStock = useCallback(
    (id: string, asOf: string, navigation?: StockNavigation) => {
      // A sector's index entry price must never become a member stock's baseline.
      setStock(stockSelectionForOpen(id, navigation, asOf));
    },
    [],
  );
  function finishReview(kind: "auction" | "noon", task: Row) {
    (kind === "auction" ? auctionDates : noonDates).reload();
    window.dispatchEvent(new Event(`workbench-${kind}-unlocked`));
    if (
      hosted ||
      pinnedDay ||
      !isCalendarDate(task.target_date) ||
      !["succeeded", "partial", "no_change"].includes(task.status)
    )
      return;
    setDateChoice((choice) =>
      completedReviewDate(choice, task.target_date, today),
    );
    navigate(kind);
  }
  function page(key: string) {
    // During a cold hosted visit there is no published page to retain yet.
    if (publicUpdate && !bootstrap.data) return null;
    if (
      marketRoutes.has(key) &&
      key !== "news-events" &&
      key !== "stock-popularity"
    ) {
      const state = marketInstallationState(
        bootstrap.data,
        bootstrap.loading,
        bootstrap.error,
      );
      if (state === "loading")
        return (
          <Panel title="正在连接本机数据服务">
            <Loading />
          </Panel>
        );
      if (state === "empty")
        return (
          <Panel title={routeTitles[key] || "盘面研究"}>
            <Empty
              title="尚未初始化行情"
              description={
                hosted
                  ? "当前还没有已发布行情，可在数据中心查看覆盖情况。"
                  : "配置数据源后，在数据中心手动初始化。完成并发布行情后，这里会显示真实盘面。"
              }
              action={
                <div className="button-group">
                  {!hosted && (
                    <button className="btn" onClick={() => navigate("sources")}>
                      配置数据源
                    </button>
                  )}
                  <button
                    className="btn primary"
                    onClick={() => navigate("data")}
                  >
                    前往数据中心
                  </button>
                </div>
              }
            />
          </Panel>
        );
      if (state === "error" || state === "unavailable")
        return (
          <Panel title="暂时无法读取行情状态">
            <Empty
              title="行情状态尚未确认"
              description={
                state === "error"
                  ? "请检查上方 API 连接错误后重试，数据中心仍可从导航访问。"
                  : "数据服务尚未返回有效的行情日期，请重试读取状态。"
              }
              action={
                <button className="btn" onClick={bootstrap.reload}>
                  重新读取状态
                </button>
              }
            />
          </Panel>
        );
      if (correctStage || waitForCalendar) return <Loading />;
      if (isIntradayReview(key) && !date)
        return (
          <Panel title="正在核验今天的日期">
            {reviewDates.error ? (
              <ErrorBox
                message={reviewDates.error}
                retry={reviewDates.reload}
              />
            ) : reviewDates.loading || !reviewDates.data ? (
              <Loading />
            ) : (
              <ErrorBox
                message="服务尚未返回有效的当天日期，请重新读取。"
                retry={reviewDates.reload}
              />
            )}
          </Panel>
        );
      if (!isIntradayReview(key) && date && !dates.includes(date))
        return (
          <Panel title="该日盘后行情尚未发布">
            <Empty
              title={`${date} 尚无已发布的盘后行情`}
              description="当前共享观察日可能只有竞价或午评快照。盘前、午间报价不会替代收盘价，其他盘面不会悄悄回退到更早一天。"
              action={
                <div className="button-group">
                  <button className="btn" onClick={() => navigate("auction")}>
                    查看当日竞价
                  </button>
                  <button className="btn" onClick={() => navigate("noon")}>
                    查看当日午评
                  </button>
                  <button className="btn primary" onClick={resetDate}>
                    回到已发布盘后日
                  </button>
                </div>
              }
            />
          </Panel>
        );
    }
    switch (key) {
      case "stock-popularity":
      case "news-events":
        if (!date)
          return (
            <Panel title="正在核验观察日期">
              {noonDates.error ? (
                <ErrorBox message={noonDates.error} retry={noonDates.reload} />
              ) : noonDates.loading || !noonDates.data ? (
                <Loading />
              ) : (
                <ErrorBox
                  message="服务尚未返回有效的当天日期，请重新读取。"
                  retry={noonDates.reload}
                />
              )}
            </Panel>
          );
        if (key === "stock-popularity")
          return (
            <StockPopularity
              key={date}
              date={date}
              onDate={setDate}
              onStock={openStock}
            />
          );
        return (
          <NewsEvents
            key={date}
            date={date}
            latestDate={latestDate}
            prefetchDates={bootstrap.data?.market_dates}
            onStock={dates.includes(date) ? openStock : undefined}
            onSectorStock={openSectorMemberStock}
          />
        );
      case "auction":
        return (
          <AuctionReview
            date={date}
            reviewDay={reviewDay}
            latestDate={latestDate}
            prefetchDates={bootstrap.data?.market_dates}
            onDate={resetDate}
            onDatesChanged={auctionDates.reload}
            onStock={openStock}
            chartDate={noonPublishedClose || noonChartAsOf || undefined}
          />
        );
      case "intraday": {
        return (
          <IntradayObservation
            key={date}
            date={date}
            reviewDay={reviewDay}
            latestDate={latestDate}
            prefetchDates={bootstrap.data?.market_dates}
            today={today}
            dateFixed={dateChoice !== null}
            onResetDate={resetDate}
            onStock={(id, selection) => {
              const observationDay = selection?.date || date;
              const chart = intradayChartSelection(
                observationDay,
                dates,
                selection?.date
                  ? noonChartDate(dates, observationDay)
                  : noonChartAsOf,
                selection,
              );
              if (!chart) {
                notify(
                  selection?.retainObservation
                    ? "缺少对应时点的快照或此前已发布的收盘行情。"
                    : "该时点之前没有已发布收盘行情。",
                  "error",
                );
                return;
              }
              setStock({
                ...stockSelectionForOpen(id, undefined, chart.asOf),
                ...chart,
              });
            }}
          />
        );
      }
      case "noon":
        return (
          <NoonReview
            date={date}
            reviewDay={reviewDay}
            latestDate={latestDate}
            prefetchDates={bootstrap.data?.market_dates}
            onDate={resetDate}
            onDatesChanged={noonDates.reload}
            onStock={(id, noonSnapshotId) => {
              if (noonPublishedClose) {
                setStock(
                  stockSelectionForOpen(id, undefined, noonPublishedClose),
                );
                return;
              }
              if (!noonChartAsOf) {
                notify("午评日期之前没有已发布收盘行情。", "error");
                return;
              }
              setStock({ id, asOf: noonChartAsOf, noonSnapshotId });
            }}
            chartDate={noonPublishedClose || noonChartAsOf || undefined}
            onCloseStock={openNoonCloseStock}
            onCloseSector={(row, view, closeDay) => {
              const next = noonCloseSectorSelection(
                row,
                date,
                dates,
                closeDay,
                view,
              );
              if (!next) {
                notify(
                  "收盘回看缺少明确板块来源或同日已发布行情，暂不能打开详情。",
                  "error",
                );
                return;
              }
              setStock(null);
              setSector(next);
            }}
            onSector={(row, view) => {
              const next = noonSectorSelection(row, date, dates, view);
              if (!next) {
                notify(
                  "该板块缺少明确来源代码或午评之前的已发布行情，暂不能打开详情。",
                  "error",
                );
                return;
              }
              setStock(null);
              setSector(next);
            }}
          />
        );
      case "market":
      case "indices":
        return (
          <MarketOverview
            date={date}
            bootstrap={bootstrap.data}
            emotionHref={marketPageLink("emotion", pinnedDay)}
            onStock={openStock}
            indicesOnly={key === "indices"}
          />
        );
      case "emotion":
      case "sectors":
      case "ladder":
      case "gainers":
      case "abnormal":
        return (
          <MemoMarketPage
            route={key}
            ladderView={ladderView}
            onLadderView={selectLadderView}
            date={date}
            latestDate={bootstrap.data?.data_date}
            prefetchDates={bootstrap.data?.market_dates}
            onStock={openStock}
          />
        );
      case "dragon-tiger": {
        const Board = inDesk() ? DeskDragon : DragonTiger;
        return (
          <Board
            date={date}
            latestDate={latestDate}
            prefetchDates={bootstrap.data?.market_dates}
            onStock={openStock}
            onNavigate={navigate}
          />
        );
      }
      case "topics":
        return <Topics onStock={openStock} onNavigate={navigate} />;
      case "strategy":
        return (
          <Strategies
            onStock={openStock}
            onNavigate={navigate}
            dataDate={bootstrap.data?.data_date}
          />
        );
      case "tracking":
        return (
          <Tracking
            onStock={openTrackedStock}
            onMemberStock={openSectorMemberStock}
            initialTargetType={context.tracking?.target_type}
            initialStrategyId={context.tracking?.strategy_id}
          />
        );
      case "monitor":
        return (
          <IntradayMonitor
            ordinaryVisit={monitorVisit}
            onStock={openStock}
            onSector={({ topic_id, topic_code, name, kind }, asOf) => {
              const next = globalSectorSelection(
                { topic_id, topic_code, name, kind },
                undefined,
                asOf,
                false,
              );
              if (!next) return;
              setStock(null);
              setSector(next);
            }}
          />
        );
      case "core-observation":
        if (coreWorkspace.state !== "ready")
          return (
            <Panel title="正在核验核心观察日期">
              {coreWorkspace.state === "loading" ? (
                <Loading />
              ) : (
                <ErrorBox
                  message={coreWorkspace.reason}
                  retry={coreClock.reload}
                />
              )}
            </Panel>
          );
        return (
          <CoreObservation
            date={coreWorkspace.date}
            defaultDate={coreWorkspace.defaultDate}
            fixedDate={!!coreDate}
            today={coreToday}
            poolRead={coreClock}
            dates={dates}
            onDate={(day) => {
              if (day !== null && !isCalendarDate(day)) return;
              setCoreDate(day || "");
              if (
                currentRoute() === "core-observation" &&
                !new URLSearchParams(location.hash.split("?")[1]).has("pulse")
              )
                window.history.replaceState(
                  window.history.state,
                  "",
                  manualDateLink(location.hash, day),
                );
            }}
          />
        );
      case "zodiac":
        return <Zodiac onStock={openStock} />;
      case "watchlist":
        return (
          <Watchlist
            onStock={openStock}
            sectorsHref={marketPageLink("sectors", pinnedDay)}
          />
        );
      case "backtest":
        return (
          <Backtests
            onStock={openStock}
            initialStrategyId={context.backtest?.strategy_id}
            marketDates={dates}
            dataVersion={bootstrap.data?.market_snapshot_id}
          />
        );
      case "data":
        return (
          <DataCenter
            initialTaskId={context.data?.task_id}
            noonHref={marketPageLink("noon", pinnedDay)}
          />
        );
      case "sources":
        return (
          <Sources
            entry={context.sources}
            initialTab={context.sources?.tab === "ai" ? "ai" : "market"}
          />
        );
      case "ai":
        return (
          <AIHub
            onConfigure={
              hosted ? undefined : () => navigate("sources", { tab: "ai" })
            }
          />
        );
      case "research":
        return (
          <Research
            key={researchEntry?.visit ?? 0}
            origin={researchEntry}
            onReturn={() => {
              if (!researchEntry) return;
              if (marketRoutes.has(researchEntry.route))
                setDateChoice(researchEntry.dateChoice);
              location.hash = researchEntry.hash;
              setRoute(researchEntry.route);
              setSector(researchEntry.sector);
              setStock(researchEntry.stock);
            }}
            onStock={(id, asOf) =>
              setStock(stockSelectionForOpen(id, undefined, asOf))
            }
          />
        );
      default:
        return null;
    }
  }
  return (
    <ApiPageActivity.Provider value={!incrementBlocked}>
      <ChartMarketDatesContext.Provider value={dates}>
        <ToastProvider notify={notify}>
          <DeskSession
            createPortal={createPortal}
            theme={theme}
            dates={dates}
            stockOpen={!!stock}
            toggleTheme={() =>
              setTheme((t) => (t === "dark" ? "light" : "dark"))
            }
            onChart={(id, day, nav) => {
              if (dates.includes(day))
                setStock(stockSelectionForOpen(id, nav, day));
            }}
            onReplay={(id, selection) =>
              setStock({
                ...stockSelectionForOpen(id, undefined, selection.asOf),
                ...selection,
              })
            }
            closeChart={() => setStock(null)}
          >
            <AppShell
              route={route}
              marketHref={marketPageLink("market", pinnedDay)}
              onNavigate={navigate}
              date={date}
              onDate={setDate}
              onResetDate={resetDate}
              today={today}
              reviewDay={reviewDay}
              dateFixed={
                route === "stock-popularity"
                  ? !!popularityDay
                  : dateChoice?.mode === "manual" ||
                    ((isIntradayReview(route) || route === "news-events") &&
                      dateChoice !== null)
              }
              datePublished={dates.includes(date)}
              dates={shellDates}
              dataDate={bootstrap.data?.data_date}
              dataLoading={bootstrap.loading || publicUpdate}
              dataError={!!bootstrap.error && !publicUpdate}
              version={bootstrap.data?.version}
              instanceLabel={bootstrap.data?.instance_label}
              theme={theme}
              onTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              onStock={openSearchedStock}
              onSector={(row) => {
                const next = globalSectorSelection(
                  row,
                  date,
                  latestDate,
                  marketRoutes.has(route),
                  today,
                );
                if (!next) {
                  notify("请先完成行情初始化，核验板块观察日期。", "error");
                  return;
                }
                setStock(null);
                setSector(next);
              }}
            >
              <IncrementProgressDialog
                hasContent={!!bootstrap.data}
                onBlockedChange={setIncrementBlocked}
                onAuctionFinished={(task) => finishReview("auction", task)}
                onNoonFinished={(task) => finishReview("noon", task)}
                onFinished={() => {
                  window.dispatchEvent(
                    new Event("workbench-increment-unlocked"),
                  );
                  refreshTaskActivity();
                  if (hosted || route !== "data") return;
                  window.dispatchEvent(
                    new CustomEvent("workbench-route", { detail: "data" }),
                  );
                }}
              />
              <ReadonlyPreviewBanner
                enabled={import.meta.env.VITE_READONLY_PREVIEW === "1"}
              />
              {bootstrap.data?.instance_label && (
                <div className="readonly-preview-banner" role="status">
                  <strong>{bootstrap.data.instance_label}</strong>
                  <span>此环境可验证 AI 配置与会话，使用独立业务库。</span>
                </div>
              )}
              {bootstrap.error && !publicUpdate && (
                <ErrorBox
                  message={"本机 API 暂未就绪：" + bootstrap.error}
                  retry={bootstrap.reload}
                />
              )}{" "}
              {visited
                .filter((key) => key !== "stock-popularity" || key === route)
                .map((key) => (
                  <div
                    className="workspace-page"
                    key={key}
                    hidden={key !== route}
                  >
                    <ApiPageActivity.Provider
                      value={key === route && visible && !incrementBlocked}
                    >
                      <MarketPrefetchContext.Provider
                        value={key === route ? marketPrefetch : null}
                      >
                        <WorkspacePageVisibility.Provider value={key === route}>
                          <RetainedPage active={key === route}>
                            <ChartBridge.Provider
                              value={{
                                dates,
                                stockOpen: !!stock,
                                open: (id, target) =>
                                  setStock({
                                    ...stockSelectionForOpen(
                                      id,
                                      undefined,
                                      target.asOf,
                                    ),
                                    ...target,
                                  }),
                              }}
                            >
                              {key === "market" || key === "sectors" ? (
                                <MarketToolHost
                                  route={key}
                                  date={date}
                                  fixed={!!pinnedDay}
                                  onDate={(day) =>
                                    day ? setDate(day) : resetDate()
                                  }
                                >
                                  {page(key)}
                                </MarketToolHost>
                              ) : (
                                page(key)
                              )}
                            </ChartBridge.Provider>
                          </RetainedPage>
                        </WorkspacePageVisibility.Provider>
                      </MarketPrefetchContext.Provider>
                    </ApiPageActivity.Provider>
                  </div>
                ))}
            </AppShell>
            {sector &&
              (sector.topic.noon_members_snapshot_id ? (
                <NoonSectorDialog
                  key={`${sector.topic.noon_members_snapshot_id}:${sector.topic.topic_code}`}
                  topic={sector.topic}
                  snapshotId={sector.topic.noon_members_snapshot_id}
                  initialView={sector.view}
                  onClose={() => setSector(null)}
                  closeChartDate={noonSectorPublishedClose || undefined}
                  onStock={(id, asOf) => {
                    setStock(
                      noonSectorPublishedClose
                        ? stockSelectionForOpen(
                            id,
                            undefined,
                            noonSectorPublishedClose,
                          )
                        : {
                            id,
                            asOf,
                            noonSnapshotId:
                              sector.topic.noon_members_snapshot_id,
                          },
                    );
                  }}
                />
              ) : sector.view === "chart" ? (
                <SectorChartDialog
                  topic={{
                    topicCode: sector.topic.topic_code,
                    name: sector.topic.name,
                    proxy: false,
                    notice:
                      sector.topic.noon_scope_notice ||
                      `当前目录中的${sector.topic.kind === "industry" ? "行业" : "概念"}板块；历史成分需单独核验`,
                  }}
                  date={sector.date}
                  pendingCloseDay={sector.pendingCloseDay}
                  onClose={() => setSector(null)}
                  onMembers={(chartDate) =>
                    setSector({ ...sector, date: chartDate, view: "members" })
                  }
                />
              ) : (
                <SectorMembersDialog
                  topic={sector.topic}
                  date={sector.date}
                  businessDate={latestDate}
                  publishedDates={dates.length ? dates : undefined}
                  contextNotice={
                    sector.topic.noon_scope_notice ||
                    (sector.pendingCloseDay &&
                    sector.pendingCloseDay !== sector.date
                      ? `从 ${sector.pendingCloseDay} 的盘面打开。下方单独标明成员采集日和已发布行情日。`
                      : undefined)
                  }
                  initialScope={
                    !sector.topic.noon_snapshot_date &&
                    sector.date === latestDate
                      ? "latest"
                      : "historical"
                  }
                  onClose={() => setSector(null)}
                  onChart={(asOf) =>
                    setSector({
                      ...sector,
                      date:
                        sector.topic.noon_chart_as_of &&
                        (asOf || sector.date) > sector.topic.noon_chart_as_of
                          ? sector.topic.noon_chart_as_of
                          : asOf || sector.date,
                      view: "chart",
                    })
                  }
                  onStock={(id, quoteDate, navigation) =>
                    setStock(
                      stockSelectionForOpen(
                        id,
                        navigation,
                        sector.topic.noon_chart_as_of &&
                          quoteDate > sector.topic.noon_chart_as_of
                          ? sector.topic.noon_chart_as_of
                          : quoteDate,
                      ),
                    )
                  }
                />
              ))}
            {stock && (
              <StockDrawer
                id={stock.id}
                asOf={stock.asOf}
                sourceDate={stockSourceDate}
                latestMarketDate={latestDate}
                noonSnapshotId={stock.noonSnapshotId}
                intradaySnapshotId={stock.intradaySnapshotId}
                replayPoint={stock.replayPoint}
                eventBaseline={stock.eventBaseline}
                navigation={stock.navigation}
                initialChartTool={stock.initialChartTool}
                initialView={stock.initialView}
                onStep={(direction) =>
                  setStock((current) =>
                    current ? stepStockSelection(current, direction) : null,
                  )
                }
                onSelectFromGroup={(id) =>
                  setStock((current) =>
                    current ? selectStockNavigationItem(current, id) : null,
                  )
                }
                onClose={() => setStock(null)}
                onResearch={(id, name, view) => {
                  const originHash = location.hash || "#market";
                  setResearchEntry((last) => ({
                    visit: (last?.visit ?? 0) + 1,
                    instrumentId: id,
                    name,
                    label: stock.navigation?.label || routeTitles[route],
                    observationDate: stockSourceDate || stock.navigation?.asOf,
                    chartDate: view.date,
                    chartPeriod: view.period,
                    route,
                    hash: originHash,
                    dateChoice,
                    stock: { ...stock, initialView: view },
                    sector,
                  }));
                  setSector(null);
                  setStock(null);
                  navigate("research");
                }}
              />
            )}
          </DeskSession>
          {toast && (
            <Toast
              createPortal={createPortal}
              kind={toast.kind}
              message={toast.message}
              dismiss={() => setToast(null)}
            />
          )}
        </ToastProvider>
      </ChartMarketDatesContext.Provider>
    </ApiPageActivity.Provider>
  );
}
