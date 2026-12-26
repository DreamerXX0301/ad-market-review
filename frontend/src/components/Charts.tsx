import { StudioIceRecords } from "../features/desk/StudioIceRecords";
import StudioCanvas from "../features/desk/StudioCanvas";
import { StudioBarDetails } from "../features/desk/StudioQuote";
import {
  colors as studioColors,
  trendColor,
  trendDash,
  labels as studioLabels,
  type StudioCommands,
  type Range as StudioRange,
  type Scene,
  type Subplot,
  type Zoom,
} from "../features/desk/studioGeometry";
import {
  StudioSwitch,
  StudioTrend,
  StudioVolume,
  StudioList,
  StudioMore,
  StudioZoom,
  type StockActions,
  type StudioGroup,
} from "../features/desk/StudioControls";
import { studioEvents } from "../features/desk/studioEvents";
import DeskStockProfile from "../features/desk/DeskStockProfile";
import CompanyEvidence from "../features/company/CompanyEvidence";
import { StudyAsk } from "../features/desk/StudyAsk";
import {
  useStockFirstPaint,
  StockFirstPaint,
} from "../features/desk/StockFirstPaint";
import { useStockTape } from "../features/desk/useStockTape";
import { StockFacts, TapeToolbar } from "../features/desk/StockTapeTools";
import { PendingChips } from "../features/desk/StockChips";
import { StockMinutes } from "../features/desk/StockMinutes";
import { DeskSessionContext } from "../features/desk/DeskSession";
import { replayPreview } from "../features/desk/replayData";
import DeskChartTable from "../features/desk/DeskChartTable";
import DeskChartLayers, {
  DeskChartEvidenceList,
  type DeskChartLayer,
} from "../features/desk/DeskChartLayers";
import DeskDrawing from "../features/desk/DeskDrawing";
import { type AnnotationPanelProps } from "./ChartDrawingTools";
import DeskChartBar, {
  DeskToolHeading,
  editsMainPlot,
  type ToolView,
} from "../features/desk/DeskChartBar";
import { inDesk } from "../features/desk/navigation";
import { useContext, useEffect, useRef, useState, useMemo } from "react";
import type { ReactNode } from "react";
import {
  focusEntrySection,
  useSinglePageEntry,
  singlePagePaneLayout,
  singlePageDefaultWindow,
} from "./SinglePageEntry";
import "./SinglePageEntry.css";
import * as echarts from "echarts/core";
import type { EChartsOption } from "echarts";
import {
  BarChart,
  CandlestickChart,
  CustomChart,
  HeatmapChart,
  LineChart,
  ScatterChart,
} from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Focus,
  Moon,
  MoveHorizontal,
  Sun,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Ruler,
  Settings2,
  X,
} from "lucide-react";
import { useApi } from "../lib/api";
import type { Row } from "../lib/api";
import {
  amount,
  compactQuantity,
  num,
  percent,
  tone,
  textValue,
} from "../lib/format";
import { chartAutomaticTrendlines } from "./chartAutomaticTrendlines";
import ChartMaZones from "./ChartMaZones";
import {
  chartMaZones,
  maWindow,
  maZoneOverlay,
} from "./chartMaZonePresentation";
import type { MaRecord } from "./chartMaZonePresentation";
import ChartPriceVolume from "./ChartPriceVolume";
import AutomaticPriceAlertSettings from "./AutomaticPriceAlertSettings";
import { LINE_ALERTS_OPEN } from "../features/watchlist/lineAlertNotification";
import {
  chartPriceVolume,
  priceVolumeLineLabels,
} from "./chartPriceVolumePresentation";
import type { PriceVolumeProfile } from "./chartPriceVolumePresentation";
import { candleChange } from "./candleChange";
import { candleExtremeChange } from "./candleExtremeChange";
import { bollCandleValues, chartBoll } from "./chartBoll";
import {
  chartHoverSummaryHeight,
  chartPaneLayout,
  chartTextSizes,
} from "./chartPaneLayout";
import { chartSinceReturn } from "./chartSinceReturn";
import { chartSessionDistance } from "./chartSessionDistance";
import { chartPriceBasis } from "./chartPriceBasis";
import { chartVolumeMarkers } from "./chartVolumeMarkers";
import { axisPosition, chartDivergences } from "./chartDivergence";
import { chartIndicatorCrosses } from "./chartIndicatorCrosses";
import { chartRangeStats, rangeEndpoint } from "./chartRangeStats";
import {
  chartProvisionalIndicators,
  displayIndicatorBars,
} from "./chartProvisionalIndicators";
import { EChart } from "./EChart";
import MarketDatePicker, { ChartMarketDatesContext } from "./MarketDatePicker";
import { chartPalette } from "./chartPalette";
export { EChart } from "./EChart";
import type { ChartPeriod } from "./candleChange";
import {
  Badge,
  Empty,
  ErrorBox,
  Loading,
  Modal,
  Panel,
  STOCK_DRAWER_VISIBILITY_EVENT,
  Warning,
} from "./UI";
import { modalLayers, modalTabStops, ownsModalShortcut } from "./modalLayers";
import DataNotes from "./DataNotes";
import { chartDataNotes } from "./dataNotePresentation";
import {
  barLimitMarker,
  barBrokenMarker,
  barLimitDownPriceReference,
  LIMIT_DOWN_REFERENCE_LABEL,
  LimitStatus,
  PatternStatus,
  limitCoverageText,
  limitTooltipHtml,
} from "./CandleLimitEvents";
import "./Charts.css";
import "./StockNavigation.css";
import StockLimitSummary from "./StockLimitSummary";
import BoardTags from "../features/market/BoardTags";
import StockHeaderQuote from "./StockHeaderQuote";
import type { IntradayReplayPoint } from "./intradayChartNavigation";
import StockCompactMetrics from "./StockCompactMetrics";
import {
  noonCollectionTime,
  provisionalNoonBar,
  type NoonChartPreview,
} from "./noonChartPreview";
import StockChipDistribution from "./StockChipDistribution";
import { stockPatternHeader } from "./stockPatternHeader";
import StockCurrentTopics from "./StockCurrentTopics";
import WatchlistButton from "../features/watchlist/WatchlistButton";
import StockEventBaseline, {
  useStockEventBaseline,
} from "./StockEventBaseline";
import CopyStockCode from "./CopyStockCode";
import { ChartSelect, ChartToggle } from "./ChartControls";
import {
  ChartAnnotationButton,
  ChartAnnotationPanel,
  useChartAnnotations,
} from "./ChartDrawingTools";
import {
  annotationColors,
  lineLabel,
  savedLineSettings,
  levelOriginLabel,
} from "./chartAnnotations";
import type { ChartLine } from "./chartAnnotations";
import { ChartLineControls, ChartLineRail } from "./ChartLineLabels";
import {
  candlePriceAxis,
  chartLineRailWidth,
  readableChartWindow,
  visibleChartLineLabels,
} from "./chartLineLabelLayout";
import type { ChartLineLabel } from "./chartLineLabelLayout";
import {
  stockNavigationPosition,
  stockChartDates,
  stockPayloadMatches,
  trackingEntryEvidence,
} from "./stockNavigation";
import type { StockChartTool, StockNavigation } from "./stockNavigation";
import {
  effectiveChartBoll,
  effectiveChartMas,
  effectiveChartPanels,
  effectiveChartPriceBasis,
  effectiveChartWaves,
  CHART_INDICATOR_ORDER,
  MA_WINDOWS,
  normalizeChartPreferences,
} from "./chartPreferences";
import type { ChartPanel } from "./chartPreferences";
import { useChartPreferences } from "./useChartPreferences";
import { projectEventBaseline } from "./chartDisplay";
import { candleChartEndpoint } from "./chartEndpoint";
import SectorChartCoverage from "../features/market/SectorChartCoverage";
import {
  chartIndicatorAvailability,
  chartIndicatorLabel,
} from "./chartIndicatorPresentation";
import type { ChartEventBaseline } from "./chartDisplay";
import {
  waveCandidates,
  wavePatterns,
  waveTurningPoints,
  selectedWavePatterns,
  wavePlotSeries,
  wavePatternWindow,
} from "./wavePresentation";
import type { WaveMode } from "./wavePresentation";
import DeskWave from "../features/desk/DeskWave";
import DeskMeasure from "../features/desk/DeskMeasure";
import {
  historicalChartEvents,
  projectHistoricalChartEvent,
  eventPriceNames,
} from "./historicalChartEvents";
export type { ChartEventBaseline } from "./chartDisplay";
echarts.use([
  BarChart,
  CandlestickChart,
  CustomChart,
  HeatmapChart,
  LineChart,
  ScatterChart,
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  VisualMapComponent,
  LabelLayout,
  CanvasRenderer,
]);
const EMPTY_LINE_IDS = new Set<string>();
export function CandleChart({
  instrumentId,
  asOf,
  height = 650,
  compact = false,
  onLoad,
  instrumentKind,
  eventBaseline,
  historicalChecks,
  historicalChecksReason,
  dataEndpoint,
  sectorRead,
  showStockSummary = true,
  showDataNotes = true,
  frozenChartsByPeriod,
  deskTools = false,
  eventPicker,
  deskStockActions,
  deskDetail,
  onTapeMask,
  deskGroup,
  deskListRequest,
  clearSummaryOverride,
  entryFocus = false,
  mobileChartPanels = false,
  controlledPeriod,
  showPeriodControl = false,
  onPeriodChange,
  onBoardPresentation,
  onViewPriceAlerts,
  initialChartTool,
  initialPriceBasis,
  onScopedPriceBasisChange,
  dateControls,
  noonPreview,
  noonMode = Boolean(noonPreview),
}: {
  instrumentId: string;
  asOf?: string;
  height?: number;
  compact?: boolean;
  onLoad?: (data: Row) => void;
  instrumentKind?: string;
  eventBaseline?: ChartEventBaseline;
  historicalChecks?: unknown;
  historicalChecksReason?: string;
  dataEndpoint?: string;
  sectorRead?: Pick<
    ReturnType<typeof useApi<Row>>,
    "data" | "loading" | "error" | "reload"
  >;
  showStockSummary?: boolean;
  showDataNotes?: boolean;
  frozenChartsByPeriod?: Partial<Record<ChartPeriod, Row>>;
  deskTools?: boolean;
  eventPicker?: ReactNode;
  deskStockActions?: StockActions;
  deskDetail?: Row | null;
  onTapeMask?: (value: boolean) => void;
  deskGroup?: StudioGroup;
  deskListRequest?: number;
  clearSummaryOverride?: () => void;
  entryFocus?: boolean;
  mobileChartPanels?: boolean;
  controlledPeriod?: ChartPeriod;
  showPeriodControl?: boolean;
  onPeriodChange?: (period: ChartPeriod) => void;
  noonPreview?: NoonChartPreview;
  noonMode?: boolean;
  onBoardPresentation?: (value: { row: Row; date: string } | null) => void;
  onViewPriceAlerts?: () => void;
  initialChartTool?: StockChartTool;
  initialPriceBasis?: "none" | "forward";
  onScopedPriceBasisChange?: (value: "none" | "forward") => void;
  dateControls?: ReactNode;
}) {
  const {
    preferences,
    persistent,
    update,
    reset,
    hasStockPriceBasis,
    hasStockBoll,
    hasIndexBoll,
  } = useChartPreferences();
  const [deskView, setDeskView] = useState<ToolView>(
    !deskTools
      ? null
      : initialChartTool === "automatic-alerts"
        ? "volume"
        : initialChartTool === "annotations"
          ? "draw"
          : null,
  );
  const studioController = useRef<StudioCommands | null>(null);
  const [studioRange, setStudioRange] = useState<StudioRange | null>(null);
  const [showFacts, setShowFacts] = useState(false);
  const [hoverReadout, setHoverReadout] = useState(true);
  const [heldReadout, setHeldReadout] = useState<string | null>(null);
  const readoutPin = useRef(heldReadout);
  readoutPin.current = heldReadout;
  const [table, setTable] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<"tools" | "quote" | null>(
    initialChartTool ? "tools" : null,
  );
  const panelId = `core-chart-${instrumentId}`;
  const plotRoot = useRef<HTMLDivElement>(null);
  const [{ width: plotWidth, wideViewport }, setPlotSize] = useState({
    width: 0,
    wideViewport: false,
  });
  const [railChart, setRailChart] = useState<echarts.ECharts | null>(null);
  const [lineControlsOpen, setLineControlsOpen] = useState(false);
  const [hiddenLineState, setHiddenLineState] = useState<{
    scope: string;
    ids: Set<string>;
  }>({ scope: "", ids: new Set() });
  const [deskHorizontalVisibility, setDeskHorizontalVisibility] = useState<{
    scope: string;
    overrides: Map<string, boolean>;
  }>({ scope: "", overrides: new Map() });
  const [priceVolumeVisibility, setPriceVolumeVisibility] = useState<{
    scope: string;
    overrides: Map<string, boolean>;
  }>({ scope: "", overrides: new Map() });
  const [priceVolumeChoice, setPriceVolumeChoice] =
    useState<PriceVolumeProfile>("short_week_v1");
  const defaultAdapted = useRef(false);
  const userZoomed = useRef(false);
  const entryRoot = useRef<HTMLDivElement>(null);
  const entryStage = useRef<HTMLElement>(null);
  const entryControls = useRef<HTMLElement>(null);
  const entryNotes = useRef<HTMLDivElement>(null);
  const [entryCanvasReadyKey, setEntryCanvasReadyKey] = useState("");
  const [entryLocateNonce, setEntryLocateNonce] = useState(0);
  const [fitPanesToWindow, setFitPanesToWindow] = useState(true);
  const [mainOnly, setMainOnly] = useState(false);
  // The full chart is keyed by instrument. This visual override stays local
  // to that visit, including period changes, and never enters preferences.
  const [cleanView, setCleanView] = useState<{ suspended: ToolView } | null>(
    null,
  );
  const clean = cleanView !== null;
  const visibleTool = cleanView?.suspended === deskView ? null : deskView;
  const [entryPanels, setEntryPanels] = useState([
    "volume",
    "boll",
    "kdj",
    "macd",
    ...(deskTools && !dataEndpoint ? ["breadth"] : []),
  ]);
  const knownIndex = [
    "000001.SH",
    "399001.SZ",
    "399006.SZ",
    "000688.SH",
  ].includes(instrumentId.toUpperCase());
  const [localPeriod, setLocalPeriod] = useState<ChartPeriod>("D"),
    [indicatorContinuity, setIndicatorContinuity] = useState<
      "quotes" | "market_sessions"
    >("quotes"),
    [preferencesOpen, setPreferencesOpen] = useState(false),
    [resolvedKind, setResolvedKind] = useState<{
      id: string;
      kind: string;
    } | null>(null),
    [activeDate, setActiveDate] = useState<string | null>(null),
    [wavePatternKey, setWavePatternKey] = useState("latest"),
    [themeTick, setThemeTick] = useState(0);
  const period = controlledPeriod ?? localPeriod;
  const [showHistoricalEvents, setShowHistoricalEvents] = useState(true);
  const isIndex =
    knownIndex ||
    instrumentKind === "index" ||
    (resolvedKind?.id === instrumentId && resolvedKind.kind === "index");
  const defaultAutomaticTrendlines = isIndex
    ? preferences.indexShowAutomaticTrendlines
    : preferences.stockShowAutomaticTrendlines;
  const [automaticTrendlineOverride, setAutomaticTrendlineOverride] = useState<
    boolean | null
  >(null);
  useEffect(() => {
    setAutomaticTrendlineOverride(null);
  }, [instrumentId, isIndex, defaultAutomaticTrendlines]);
  const showAutomaticTrendlines =
    automaticTrendlineOverride ?? defaultAutomaticTrendlines;
  const defaultShowAllTrendHistory = isIndex
    ? preferences.indexShowAllTrendHistory
    : preferences.stockShowAllTrendHistory;
  const [showAllTrendHistoryOverride, setShowAllTrendHistoryOverride] =
    useState<boolean | null>(null);
  useEffect(
    () => setShowAllTrendHistoryOverride(null),
    [instrumentId, isIndex, defaultShowAllTrendHistory],
  );
  const showAllTrendHistory =
    showAllTrendHistoryOverride ?? defaultShowAllTrendHistory;
  const [trendLayers, setTrendLayers] = useState({
    main: true,
    near: true,
    zones: true,
    events: true,
  });
  const [selectedTrendEvent, setSelectedTrendEvent] = useState<number | null>(
    null,
  );
  const [oldTrendOverrides, setOldTrendOverrides] = useState<
    Map<number, boolean>
  >(new Map());
  const trendHistoryDisclosure = useRef<HTMLDetailsElement>(null);
  const showTrendEvent = (index: number) => {
    if (deskTools) {
      setOldTrendVisible(index, true);
      changeDeskView("trend");
      setSelectedTrendEvent(index);
      requestAnimationFrame(() => {
        entryControls.current
          ?.querySelector<HTMLElement>(`[data-trend-event="${index}"]`)
          ?.focus();
      });
      return;
    }
    const disclosure = trendHistoryDisclosure.current;
    if (!disclosure) return;
    disclosure.open = true;
    setSelectedTrendEvent(index);
    disclosure
      .querySelector<HTMLElement>(`[data-trend-event="${index}"]`)
      ?.focus({ preventScroll: true });
  };
  const openTrendEvent = useRef(showTrendEvent);
  openTrendEvent.current = showTrendEvent;
  useEffect(() => {
    setSelectedTrendEvent(null);
    if (trendHistoryDisclosure.current)
      trendHistoryDisclosure.current.open = false;
  }, [instrumentId, asOf, period]);
  const setTrendLayer = (layer: keyof typeof trendLayers, value: boolean) =>
    setTrendLayers((previous) => ({ ...previous, [layer]: value }));
  const [scopedPriceBasis, setScopedPriceBasis] = useState(initialPriceBasis);
  const priceBasis = isIndex
    ? "none"
    : (scopedPriceBasis ??
      (deskTools && !noonMode && !hasStockPriceBasis
        ? "forward"
        : effectiveChartPriceBasis(preferences, isIndex)));
  const [hiddenTrendItems, setHiddenTrendItems] = useState(EMPTY_LINE_IDS);
  useEffect(
    () => setHiddenTrendItems(EMPTY_LINE_IDS),
    [instrumentId, asOf, period, priceBasis],
  );
  const toggleTrendItem = (id: string) =>
    setHiddenTrendItems((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const cycleLabel = period === "D" ? "日" : period === "W" ? "周" : "月";
  const mas = effectiveChartMas(preferences, isIndex);
  const sessionPanels = entryFocus && !deskTools;
  const panels = sessionPanels
    ? entryPanels.filter((key) => key !== "boll")
    : effectiveChartPanels(preferences, isIndex);
  const showBoll = sessionPanels
    ? entryPanels.includes("boll")
    : deskTools && !(isIndex ? hasIndexBoll : hasStockBoll)
      ? true
      : effectiveChartBoll(preferences, isIndex);
  const setShowBoll = (value: boolean) => {
    if (sessionPanels)
      setEntryPanels((current) =>
        value
          ? [...new Set([...current, "boll"])]
          : current.filter((key) => key !== "boll"),
      );
    else update(isIndex ? { indexShowBoll: value } : { stockShowBoll: value });
  };
  const { showWaves: defaultShowWaves, waveMode: defaultWaveMode } =
    effectiveChartWaves(preferences, isIndex);
  const [waveVisibilityOverride, setWaveVisibilityOverride] = useState<
    boolean | null
  >(null);
  const [waveModeOverride, setWaveModeOverride] = useState<WaveMode | null>(
    null,
  );
  useEffect(
    () => setWaveVisibilityOverride(null),
    [instrumentId, isIndex, defaultShowWaves],
  );
  useEffect(
    () => setWaveModeOverride(null),
    [instrumentId, isIndex, defaultWaveMode],
  );
  const showWaves = waveVisibilityOverride ?? defaultShowWaves;
  const waveMode = waveModeOverride ?? defaultWaveMode;
  const changeWaveMode = (value: WaveMode) => {
    setWaveModeOverride(value);
    setWavePatternKey("latest");
  };
  const [limitVisibilityOverride, setLimitVisibilityOverride] = useState<
    boolean | null
  >(null);
  useEffect(
    () => setLimitVisibilityOverride(null),
    [instrumentId, preferences.showLimits],
  );
  const showLimits = limitVisibilityOverride ?? preferences.showLimits;
  const { showEventBaseline } = preferences;
  const setPriceBasis = (value: string) => {
    if (!isIndex) {
      const next = value === "forward" ? "forward" : "none";
      if (initialPriceBasis) {
        setScopedPriceBasis(next);
        onScopedPriceBasisChange?.(next);
      } else update({ stockPriceBasis: next });
    }
  };
  const instance = useRef<echarts.ECharts | null>(null);
  const zoomWindow = useRef({ start: 0, end: 100 });
  const zoomContext = useRef("");
  function zoomTo(start: number, end: number) {
    userZoomed.current = true;
    zoomWindow.current = { start, end };
    instance.current?.dispatchAction({
      type: "dataZoom",
      dataZoomIndex: 0,
      start,
      end,
    });
  }
  function locateDeskChartDate(date: string, other?: string) {
    studioController.current?.locate(date, other);
    setActiveDate(date);
    if (window.matchMedia("(max-width: 920px)").matches) changeDeskView(null);
  }
  function zoomBy(delta: number) {
    const current = zoomWindow.current;
    const width = Math.min(
      100,
      Math.max(5, current.end - current.start + delta),
    );
    const center = (current.start + current.end) / 2;
    const start = Math.min(100 - width, Math.max(0, center - width / 2));
    zoomTo(start, start + width);
  }
  function zoomRecent() {
    const barsToShow = period === "D" ? 35 : period === "W" ? 24 : 18;
    const start =
      ((bars.length - barsToShow) / Math.max(1, bars.length - 1)) * 100;
    zoomTo(Math.max(0, start), 100);
  }
  const frozenMode = frozenChartsByPeriod !== undefined;
  const chartRequestPath = frozenMode
    ? null
    : candleChartEndpoint({
        instrumentId,
        period,
        priceBasis,
        indicatorContinuity,
        asOf,
        dataEndpoint,
      });
  const entryCanvasKey =
    chartRequestPath || `frozen|${instrumentId}|${asOf || ""}|${period}`;
  // SectorChartDialog owns its selected period, refresh and cache status.
  // A supplied read must never fall through to a second chart or stock GET.
  const tapeEnabled =
    deskTools &&
    deskDetail !== undefined &&
    !isIndex &&
    !sectorRead &&
    !noonMode &&
    !dataEndpoint &&
    !frozenMode;
  const {
    read: ownRead,
    prices,
    previous,
  } = useStockFirstPaint(
    sectorRead ? null : chartRequestPath,
    tapeEnabled && period === "D" && !initialChartTool,
  );
  const firstPrices =
    prices?.view === "prices" &&
    prices.instrument?.instrument_id === instrumentId &&
    prices.instrument?.kind === "stock" &&
    prices.period === "D" &&
    prices.snapshot_id &&
    (!asOf || prices.as_of === asOf) &&
    prices.requested_price_basis === priceBasis &&
    prices.requested_indicator_continuity === indicatorContinuity &&
    (!deskDetail || deskDetail.snapshot_id === prices.snapshot_id) &&
    Array.isArray(prices.bars) &&
    prices.bars.length > 0 &&
    prices.bars.every(
      (q: Row) => q.date <= prices.as_of && typeof q.close === "number",
    )
      ? prices
      : null;
  const read = sectorRead ?? ownRead;
  const response = read.data;
  const mismatch =
    !frozenMode &&
    !sectorRead &&
    !dataEndpoint &&
    response &&
    (response.instrument?.instrument_id !== instrumentId.toUpperCase() ||
      response.period !== period ||
      !response.as_of ||
      (asOf && response.as_of !== asOf) ||
      // Keep later closes and replay overlays out of the official history
      // used for indicators and measurements.
      (asOf &&
        response.instrument.kind === "stock" &&
        Array.isArray(response.bars) &&
        response.bars.some(
          (bar: Row) => bar?.date > asOf || bar?.noon_provisional === true,
        )) ||
      (response.requested_price_basis &&
        response.requested_price_basis !== priceBasis) ||
      (response.requested_indicator_continuity &&
        response.requested_indicator_continuity !== indicatorContinuity));
  const result = mismatch
    ? {
        ...read,
        data: null,
        error: "图表证券、观察日、周期或请求口径不匹配，已隔离该响应。",
      }
    : read;
  const data = frozenMode ? frozenChartsByPeriod[period] || null : result.data;
  // A previous identity is a read hint for an explicit day only. It must
  // never authorize a write or reveal a response before the chart is current.
  const returning =
    previous && previous.symbol === instrumentId && previous.as_of === asOf
      ? previous
      : null;
  const tapeBinding =
    data ?? (result.error ? null : (firstPrices ?? returning));
  const tape = useStockTape(
    tapeEnabled,
    instrumentId,
    asOf || tapeBinding?.as_of,
    tapeBinding?.snapshot_id,
    onTapeMask,
    !!data && !result.error,
  );
  const completedBars = useMemo<Row[]>(() => data?.bars || [], [data]);
  const provisional = useMemo(
    () => (frozenMode ? null : chartProvisionalIndicators(data)),
    [data, frozenMode],
  );
  const indicatorBars = useMemo(
    () => displayIndicatorBars(completedBars, period, provisional),
    [completedBars, period, provisional],
  );
  const [measurement, setMeasurement] = useState<{
    start?: string;
    end?: string;
    invalid?: boolean;
  } | null>(null);
  useEffect(() => {
    setMeasurement(null);
    setDeskView((view) => (view === "range" ? null : view));
  }, [
    instrumentId,
    asOf,
    period,
    data?.snapshot_id,
    data?.as_of,
    data?.price_basis,
  ]);
  const noonBar = useMemo(
    () => provisionalNoonBar(noonPreview, data, period),
    [noonPreview, data, period],
  );
  const bars = useMemo<Row[]>(
    () => (noonBar ? [...indicatorBars, noonBar] : indicatorBars),
    [indicatorBars, noonBar],
  );
  const automaticTrendlines = useMemo(
    () => chartAutomaticTrendlines(data, instrumentId, period, asOf),
    [data, instrumentId, period, asOf],
  );
  useEffect(() => {
    setOldTrendOverrides(new Map());
    if (dataEndpoint) setSelectedTrendEvent(null);
  }, [automaticTrendlines, dataEndpoint]);
  const oldTrendVisible = (index: number) =>
    oldTrendOverrides.get(index) ??
    (selectedTrendEvent === index || showAllTrendHistory);
  const setOldTrendVisible = (index: number, visible: boolean) => {
    setOldTrendOverrides((old) => {
      const next = new Map(old);
      if (visible && (!showAutomaticTrendlines || !trendLayers.events))
        automaticTrendlines.events.forEach((_, item) => next.set(item, false));
      return next.set(index, visible);
    });
    if (visible) {
      if (!showAutomaticTrendlines)
        setHiddenTrendItems(
          new Set(
            [...automaticTrendlines.lines, ...automaticTrendlines.zones].map(
              (item) => item.id,
            ),
          ),
        );
      setAutomaticTrendlineOverride(true);
      setTrendLayer("events", true);
    }
  };
  const [showMaZones, setShowMaZones] = useState(false);
  const [maSelection, setMaSelection] = useState<{
    scope: string;
    id: string;
  } | null>(null);
  const maZones = useMemo(
    () =>
      !frozenMode && !result.loading && !result.error && data?.ma_zones
        ? chartMaZones(data, instrumentId, period, asOf)
        : null,
    [
      data,
      instrumentId,
      period,
      asOf,
      frozenMode,
      result.loading,
      result.error,
    ],
  );
  const selectedMaRecord =
    maZones && maSelection?.scope === maZones.scope
      ? maZones.records.find((r) => r.id === maSelection.id)
      : undefined;
  const maOverlay = useMemo(
    () =>
      showMaZones && maZones ? maZoneOverlay(maZones, selectedMaRecord) : null,
    [showMaZones, maZones, selectedMaRecord],
  );
  useEffect(() => setMaSelection(null), [maZones?.scope]);
  const trendMarkers = useRef<typeof automaticTrendlines.events>([]);
  trendMarkers.current =
    showAutomaticTrendlines && trendLayers.events
      ? automaticTrendlines.events
      : [];
  const supportsShortVolume =
    period === "D" && data?.instrument?.kind === "stock";
  const priceVolumeProfile = supportsShortVolume
    ? priceVolumeChoice
    : "structure";
  const priceVolume = useMemo(
    () =>
      !frozenMode && !result.loading && !result.error
        ? chartPriceVolume(data, instrumentId, period, asOf, priceVolumeProfile)
        : null,
    [
      data,
      instrumentId,
      period,
      asOf,
      frozenMode,
      result.loading,
      result.error,
      priceVolumeProfile,
    ],
  );
  useEffect(() => {
    const node = plotRoot.current;
    if (!node) return;
    const wideScreen = window.matchMedia("(min-width: 1600px)");
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      const wideViewport = wideScreen.matches;
      setPlotSize((size) =>
        size.width === width && size.wideViewport === wideViewport
          ? size
          : { width, wideViewport },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    wideScreen.addEventListener("change", measure);
    measure();
    return () => {
      observer.disconnect();
      wideScreen.removeEventListener("change", measure);
    };
  }, [!!bars.length, result.loading, result.error, frozenMode]);
  const { height: entryHeight, activeSection } = useSinglePageEntry(
    entryRoot,
    entryControls,
    entryStage,
    entryNotes,
    `${instrumentId}|${asOf || ""}|${controlledPeriod === undefined ? period : ""}|${entryLocateNonce}`,
    entryFocus && !deskTools,
    !result.loading &&
      (!!data || !!result.error) &&
      (!bars.length || entryCanvasReadyKey === entryCanvasKey),
    initialChartTool === "annotations",
    deskTools,
    initialChartTool === "profile",
  );
  const annotations = useChartAnnotations(
    instrumentId,
    data,
    !frozenMode &&
      !(deskTools && noonMode) &&
      !dataEndpoint &&
      (isIndex ||
        instrumentKind === "stock" ||
        data?.instrument?.kind === "stock"),
    initialChartTool === "annotations",
    deskTools,
    isIndex,
  );
  const changeDeskView = (view: ToolView) => {
    if (deskView === "draw" && annotations.busy) return;
    if (editsMainPlot(view)) setCleanView(null);
    else if (cleanView?.suspended) setCleanView({ suspended: null });
    if (deskView === "draw" && view !== "draw") {
      annotations.setDrawing(false);
      annotations.setPreview(null);
      annotations.setSelectedCandidates([]);
      annotations.setError("");
    }
    if (view === "ma" && maZones) setShowMaZones(true);
    if (view && view !== "range") setMeasurement(null);
    setDeskView(view);
  };
  const groupRequest = useRef(deskListRequest);
  useEffect(() => {
    if (deskTools && deskGroup && deskListRequest !== groupRequest.current)
      changeDeskView("list");
    groupRequest.current = deskListRequest;
  }, [deskListRequest]);
  useEffect(() => {
    if (!deskTools || !deskGroup) return;
    const step = (e: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      const drawer = entryRoot.current?.closest(".stock-drawer");
      if (
        !ownsModalShortcut(entryRoot.current, e) ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        annotations.drawing ||
        annotations.busy ||
        measurement ||
        studioController.current?.keyBusy() ||
        document.querySelector(".chart-choice-menu,.market-date-popup") ||
        !(e.target instanceof Element) ||
        !drawer?.contains(e.target) ||
        e.target.closest(
          "input,textarea,select,[contenteditable],.studio-plots,[role=slider],.studio-track,[role=group],[role=tablist],[role=listbox],[role=menu]",
        )
      )
        return;
      const index = deskGroup.items.findIndex((i) => i.id === instrumentId);
      const item =
        index >= 0 && deskGroup.items[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (item) {
        e.preventDefault();
        // The restored metric unmounts on a stock change. Keep the next
        // arrow key on the same stable control as the group buttons.
        if (e.target.closest(".stock-limit-metric"))
          drawer
            .querySelector<HTMLElement>(".studio-position")
            ?.focus({ preventScroll: true });
        deskGroup.select(item.id);
      }
    };
    document.addEventListener("keydown", step);
    return () => document.removeEventListener("keydown", step);
  }, [
    deskTools,
    deskGroup,
    instrumentId,
    annotations.drawing,
    annotations.busy,
    measurement,
  ]);
  useEffect(() => {
    if (!deskTools || !deskView) return;
    const node = entryControls.current;
    if (node) {
      node.scrollTop = 0;
      if (!node.querySelector('.modal[aria-modal="true"]'))
        node.focus({ preventScroll: true });
    }
  }, [deskTools, deskView]);
  useEffect(() => {
    if (!deskTools || annotations.drawing || measurement || table) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !ownsModalShortcut(entryRoot.current, event) ||
        document.querySelector(
          '.chart-choice-menu,[role="listbox"]:not([hidden])',
        )
      )
        return;
      const held = studioController.current?.unpin();
      if (!held && !deskView && (!clean || tape.minute)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (held) return;
      if (clean && !visibleTool) {
        setCleanView(null);
        return;
      }
      const prior = entryRoot.current?.querySelector<HTMLElement>(
        '.desk-canvas-tools [aria-expanded="true"]',
      );
      changeDeskView(null);
      prior?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", close, true);
    return () => document.removeEventListener("keydown", close, true);
  }, [
    deskTools,
    deskView,
    clean,
    visibleTool,
    tape.minute,
    annotations.drawing,
    annotations.busy,
    measurement,
    table,
  ]);
  const annotationPick = useRef<((price: number) => void) | null>(null);
  annotationPick.current = annotations.drawing ? annotations.picked : null;
  const rangePicking =
    !!measurement && !measurement.end && !annotations.drawing;
  const rangePicker = useRef<{
    period: ChartPeriod;
    from?: string;
  } | null>(null);
  const rangePreview = useRef<HTMLDivElement>(null);
  const rangeButton = useRef<HTMLButtonElement>(null);
  const cancelMeasurement = () => {
    if (dataEndpoint && deskTools) studioController.current?.unpin();
    setMeasurement(null);
    setDeskView((view) => (view === "range" ? null : view));
  };
  const measureBetween = (first: string, second: string) => {
    const [start, end] = [first, second].sort();
    setMeasurement({ start, end });
  };
  const touchChartPan = useRef<{
    x: number;
    y: number;
    start: number;
    end: number;
    startedAt: number;
    mode: "pan" | "read" | null;
  } | null>(null);
  rangePicker.current = rangePicking
    ? { period, from: measurement?.start }
    : null;
  useEffect(() => {
    if (annotations.drawing) cancelMeasurement();
  }, [annotations.drawing]);
  useEffect(() => {
    if (deskTools && measurement?.end) setDeskView("range");
  }, [deskTools, measurement?.end]);
  useEffect(() => {
    if (!measurement && !annotations.drawing) return;
    const cancel = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !ownsModalShortcut(entryRoot.current, event) ||
        (!annotations.drawing &&
          !entryRoot.current?.contains(document.activeElement))
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (annotations.drawing) {
        annotations.setDrawing(false);
        return;
      }
      cancelMeasurement();
      if (deskTools)
        entryRoot.current
          ?.querySelector<HTMLElement>('[data-control="range"]')
          ?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [!!measurement, annotations.drawing, deskTools]);
  const rangeStats = useMemo(
    () =>
      data && measurement?.start && measurement.end
        ? chartRangeStats(data, [measurement.start, measurement.end], period)
        : null,
    [data, measurement?.start, measurement?.end, period],
  );
  const measurementDates = useMemo(
    () =>
      deskView === "range" || (deskTools && dataEndpoint)
        ? completedBars
            .filter((bar) => rangeEndpoint(bar, period))
            .map((bar) => bar.date)
        : [],
    [deskView, deskTools, dataEndpoint, completedBars, period],
  );
  const entryWindow = useMemo(
    () => singlePageDefaultWindow(period, completedBars, data),
    [period, completedBars, data],
  );
  const nextZoomContext = JSON.stringify([
    instrumentId,
    asOf || null,
    period,
    dataEndpoint || null,
    data?.as_of || null,
  ]);
  const baselineView = projectEventBaseline(
    isIndex ? undefined : eventBaseline,
    data,
  );
  const baselinePrice = showEventBaseline ? baselineView.price : null;
  const baselineLabel = eventBaseline?.label || "入池事件价";
  const historyEvents = useMemo(
    () => historicalChartEvents(isIndex ? undefined : historicalChecks),
    [historicalChecks, isIndex],
  );
  const historyViews = useMemo(
    () =>
      historyEvents.map((event) => projectHistoricalChartEvent(event, data)),
    [historyEvents, data],
  );
  const lineScope = `${instrumentId}|${dataEndpoint || ""}|${frozenMode ? "frozen" : "live"}`;
  const showPriceVolumeByDefault = isIndex
    ? preferences.indexShowPriceVolumeLines
    : preferences.stockShowPriceVolumeLines;
  const priceVolumeScope = `${instrumentId}|${data?.as_of || asOf || ""}|${period}|${data?.price_basis || ""}|${data?.snapshot_id || ""}|${dataEndpoint || ""}|${priceVolumeProfile}|${showPriceVolumeByDefault}`;
  const priceVolumeOverrides =
    priceVolumeVisibility.scope === priceVolumeScope
      ? priceVolumeVisibility.overrides
      : undefined;
  useEffect(() => setLineControlsOpen(false), [lineScope]);
  const hiddenLineIds =
    hiddenLineState.scope === lineScope ? hiddenLineState.ids : EMPTY_LINE_IDS;
  const linePreview =
    !deskTools || deskView === "draw" ? annotations.preview : null;
  const allAnnotationViews = useMemo(
    () => [
      ...annotations.views.filter((view) => view.price != null),
      ...(linePreview?.items || [])
        .filter(
          (item: Row) =>
            !item.saved &&
            annotations.selectedCandidates.includes(item.candidate_id),
        )
        .map((item: Row) => ({
          line: {
            ...item,
            annotation_id: `preview:${item.candidate_id}`,
            instrument_id: instrumentId,
            label: item.line_type === "support" ? "候选支撑" : "候选压力",
            color: item.line_type === "support" ? "green" : "red",
          } as ChartLine,
          price: item.price,
          converted: false,
          anchor: item.anchor_date,
          reason: "尚未保存的本次候选",
        })),
    ],
    [
      annotations.views,
      linePreview,
      annotations.selectedCandidates,
      instrumentId,
    ],
  );
  const allLineLabels = useMemo<ChartLineLabel[]>(() => {
    const lines: ChartLineLabel[] = allAnnotationViews
      .filter((view) => Number.isFinite(view.price) && view.price! > 0)
      .map((view) => ({
        id: `annotation:${view.line.annotation_id}`,
        kind: savedLineSettings(view.line).line_type,
        group: "annotation",
        price: view.price!,
        color: annotationColors[view.line.color] || "#79a9ff",
        enabled:
          annotations.show ||
          (deskTools && view.line.annotation_id.startsWith("preview:")),
        detail: `${lineLabel(view.line, view.price!)} · ${levelOriginLabel(view.line)} · ${view.reason}`,
      }));
    if (baselineView.price != null)
      lines.push({
        id: `baseline:${eventBaseline?.date}:${eventBaseline?.roundId || baselineLabel}`,
        kind: "event",
        group: "baseline",
        price: baselineView.price,
        color: "#c79136",
        enabled: showEventBaseline,
        detail: `${baselineLabel} · ${eventBaseline?.date} · 本图 ${num(baselineView.price, 4)} · 原始收盘 ${num(eventBaseline?.rawClose, 4)} · ${baselineView.reason}`,
      });
    historyViews.forEach((view, index) => {
      if (view.price == null || view.closePrice == null || !view.slot) return;
      lines.push({
        id: `history:${view.event.key}:${view.event.date}`,
        kind: "event",
        group: "history",
        price: view.price,
        color: ["#bd96f3", "#4cbbe3", "#e8c16b"][index % 3],
        enabled: showHistoricalEvents,
        detail: `${view.event.label} · ${view.event.date} ${eventPriceNames[view.event.priceField]} · 本图 ${num(view.price, 4)} · 原价 ${num(view.event.rawPrice, 4)} · ${view.event.match} · 绑定观察日 ${view.event.observed}${view.converted ? " · 已按本图复权锚换算，原始事件保持不变" : ""}`,
      });
    });
    return [
      ...lines,
      ...priceVolumeLineLabels(priceVolume).map((line) => ({
        ...line,
        enabled: priceVolumeOverrides?.get(line.id) ?? showPriceVolumeByDefault,
      })),
    ];
  }, [
    allAnnotationViews,
    annotations.show,
    deskTools,
    baselineView.price,
    baselineView.reason,
    baselineLabel,
    eventBaseline,
    showEventBaseline,
    historyViews,
    showHistoricalEvents,
    priceVolume,
    priceVolumeOverrides,
    showPriceVolumeByDefault,
  ]);
  const visibleLineLabels = useMemo(
    () =>
      !deskTools || deskHorizontalVisibility.scope !== lineScope
        ? visibleChartLineLabels(allLineLabels, hiddenLineIds)
        : allLineLabels.filter(
            (line) =>
              (line.group === "price-volume"
                ? undefined
                : deskHorizontalVisibility.overrides.get(line.id)) ??
              (line.enabled && !hiddenLineIds.has(line.id)),
          ),
    [
      allLineLabels,
      hiddenLineIds,
      deskTools,
      deskHorizontalVisibility,
      lineScope,
    ],
  );
  const visibleLineIds = new Set(visibleLineLabels.map((line) => line.id));
  const priceVolumeLines = allLineLabels.filter(
    (line) => line.group === "price-volume",
  );
  const lineRailWidth = visibleLineLabels.length
    ? chartLineRailWidth(plotWidth, entryFocus)
    : 0;
  const plotRight = lineRailWidth ? lineRailWidth + 8 : 20;
  const plotLeft = entryFocus && plotWidth > 0 && plotWidth < 560 ? 44 : 62;
  const readableWindow = readableChartWindow(
    entryWindow,
    period,
    bars,
    plotWidth - plotLeft - plotRight,
    deskTools
      ? Math.max(12, (plotWidth - plotLeft - plotRight) / 98)
      : undefined,
  );
  const selectMaRecord = (record?: MaRecord) => {
    if (!maZones) return;
    setMaSelection(record ? { scope: maZones.scope, id: record.id } : null);
    if (deskTools) {
      const controller = studioController.current;
      if (record) {
        const start = record.crosses.reduce(
          (day, point) => (point.date < day ? point.date : day),
          record.confirmed_on,
        );
        const end =
          record.kind === "spider" ? record.confirmed_on : record.end_date;
        const through = record.follow_up?.through;
        controller?.locate(
          start,
          through && through > end ? through : end,
          false,
        );
        if (window.matchMedia("(max-width: 920px)").matches)
          changeDeskView(null);
      } else {
        controller?.unpin();
        controller?.zoom("default");
      }
      return;
    }
    const target = record ? maWindow(bars, record) : readableWindow;
    zoomTo(target.start, target.end);
  };
  function toggleMaZones(value: boolean) {
    if (!value && selectedMaRecord) selectMaRecord();
    setShowMaZones(value);
  }
  const maPanel =
    showMaZones && maZones ? (
      <ChartMaZones
        key={maZones.scope}
        view={maZones}
        horizontal={automaticTrendlines.zones}
        selected={selectedMaRecord}
        onSelect={selectMaRecord}
      />
    ) : null;
  if (bars.length && zoomContext.current !== nextZoomContext) {
    zoomWindow.current = {
      start: readableWindow.start,
      end: readableWindow.end,
    };
    zoomContext.current = nextZoomContext;
    defaultAdapted.current = plotWidth > 0 && !annotations.result.loading;
    userZoomed.current = false;
  } else if (
    bars.length &&
    plotWidth > 0 &&
    !defaultAdapted.current &&
    !userZoomed.current
  ) {
    zoomWindow.current = {
      start: readableWindow.start,
      end: readableWindow.end,
    };
    defaultAdapted.current = !annotations.result.loading;
  }
  const toggleLine = (id: string, checked: boolean) => {
    const line = allLineLabels.find((item) => item.id === id);
    if (!line) return;
    if (line.group === "price-volume") {
      setPriceVolumeVisibility((old) => {
        const overrides = new Map(
          old.scope === priceVolumeScope ? old.overrides : [],
        );
        overrides.set(id, checked);
        return { scope: priceVolumeScope, overrides };
      });
      return;
    }
    if (deskTools) {
      setDeskHorizontalLines([id], checked);
      return;
    }
    setHiddenLineState((old) => {
      const ids = new Set(old.scope === lineScope ? old.ids : []);
      if (checked && !line.enabled)
        allLineLabels
          .filter((item) => item.group === line.group)
          .forEach((item) => ids.add(item.id));
      checked ? ids.delete(id) : ids.add(id);
      return { scope: lineScope, ids };
    });
    if (checked && !line.enabled) {
      if (line.group === "annotation") annotations.setShow(true);
      else if (line.group === "baseline") update({ showEventBaseline: true });
      else if (line.group === "history") setShowHistoricalEvents(true);
    }
  };
  function setDeskHorizontalLines(ids: string[], visible: boolean) {
    setDeskHorizontalVisibility((old) => {
      const overrides = new Map(old.scope === lineScope ? old.overrides : []);
      for (const id of ids) overrides.set(id, visible);
      return { scope: lineScope, overrides };
    });
  }
  const togglePriceVolumeLines = (show: boolean) => {
    setPriceVolumeVisibility({
      scope: priceVolumeScope,
      overrides: new Map(priceVolumeLines.map((line) => [line.id, show])),
    });
  };
  const toggleAllLines = (show: boolean) => {
    togglePriceVolumeLines(show);
    setHiddenLineState({
      scope: lineScope,
      ids: show
        ? new Set()
        : new Set(
            allLineLabels
              .filter((line) => line.group !== "price-volume")
              .map((line) => line.id),
          ),
    });
    if (show && allLineLabels.some((line) => line.group !== "price-volume")) {
      annotations.setShow(true);
      update({ showEventBaseline: true });
      setShowHistoricalEvents(true);
    }
  };
  const latestBars = useRef(bars);
  latestBars.current = bars;
  useEffect(() => {
    setActiveDate(null);
    setHeldReadout(null);
  }, [instrumentId, asOf, period]);
  useEffect(() => setWavePatternKey("latest"), [instrumentId, asOf, period]);
  useEffect(() => {
    setWavePatternKey("latest");
  }, [instrumentId, isIndex, waveMode]);
  useEffect(() => {
    if (data) {
      if (data.instrument?.kind)
        setResolvedKind({ id: instrumentId, kind: data.instrument.kind });
      onLoad?.(data);
    }
  }, [data]);
  useEffect(() => {
    const f = () => setThemeTick((x) => x + 1);
    window.addEventListener("workbench-theme", f);
    return () => window.removeEventListener("workbench-theme", f);
  }, []);
  const toggleMA = (n: number) =>
    update({
      [isIndex ? "indexMas" : "stockMas"]: mas.includes(n)
        ? mas.filter((x) => x !== n)
        : [...mas, n],
    });
  const togglePanel = (key: ChartPanel) => {
    if (sessionPanels)
      setEntryPanels((current) =>
        current.includes(key)
          ? current.filter((value) => value !== key)
          : [...current, key],
      );
    else
      update({
        [isIndex ? "indexPanels" : "stockPanels"]: panels.includes(key)
          ? panels.filter((value) => value !== key)
          : [...panels, key],
      });
  };
  // Hidden overlays should not scan the entire five-year response on open.
  // Re-enabling one still computes from this chart's current dated payload.
  const boll = useMemo(
    () => (showBoll || deskTools ? chartBoll(data, !frozenMode) : []),
    [data, showBoll, frozenMode, deskTools],
  );
  const last = bars.at(-1);
  const currentIndexCrossing =
    isIndex &&
    showAutomaticTrendlines &&
    trendLayers.events &&
    priceVolume?.signal.state === "watching"
      ? automaticTrendlines.events.findIndex(
          (event) =>
            event.date === priceVolume.referenceDate ||
            event.confirmedOn === priceVolume.referenceDate,
        )
      : -1;
  const activeBar = bars.find((b) => b.date === activeDate) || last;
  const activeProvisional =
    !!provisional && activeBar?.date === provisional.date;
  const activeBoll = boll.find((point) => point.date === activeBar?.date);
  const snapshotPeriod = activeBar?.noon_provisional
    ? activeBar.intraday_provisional
      ? "盘中"
      : "午间"
    : null;
  const activeChange = snapshotPeriod
    ? {
        label: snapshotPeriod + "涨跌幅",
        value: activeBar?.change_pct,
        reason: snapshotPeriod + "快照记录的涨跌幅",
      }
    : candleChange(activeBar, period);
  const activeExtremes = candleExtremeChange(activeBar, period);
  const activeSinceReturn = chartSinceReturn(activeBar, data);
  const activeSessionDistance = chartSessionDistance(activeBar, data);
  const actualPriceBasis = chartPriceBasis(data, isIndex);
  const activeMAState = chartIndicatorAvailability(
    activeBar,
    mas.map((window) => "ma" + window),
    period,
  );
  const valueAt = (field: string) =>
    activeBar?.[field] ?? activeBar?.indicators?.[field] ?? null;
  const broad = bars.some((x) => x.advancers != null || x.up_count != null);
  const chosen = CHART_INDICATOR_ORDER.filter((key) =>
    key === "boll"
      ? showBoll
      : panels.includes(key) &&
        (key !== "breadth" || (deskTools ? isIndex && !dataEndpoint : broad)),
  );
  const defaultShowVolumeMarkers = isIndex
    ? preferences.indexShowVolumeMarkers
    : preferences.stockShowVolumeMarkers;
  const [showCrosses, setShowCrosses] = useState(true);
  const [volumeMarkersOverride, setVolumeMarkersOverride] = useState<
    boolean | null
  >(null);
  const [divergencesOverride, setDivergencesOverride] = useState<
    boolean | null
  >(null);
  const showVolumeMarkers = volumeMarkersOverride ?? defaultShowVolumeMarkers;
  const showDivergences =
    divergencesOverride ?? preferences.showIndicatorDivergences;
  const showSignalEvidence = deskView === "signals";
  const volumePanelVisible = chosen.includes("volume");
  const volumeEvidence = useMemo(
    () =>
      (showVolumeMarkers && volumePanelVisible) || deskTools
        ? chartVolumeMarkers(completedBars, period, data?.quote_gaps)
        : null,
    [
      completedBars,
      data?.quote_gaps,
      period,
      showVolumeMarkers,
      volumePanelVisible,
      deskTools,
    ],
  );
  const volumeMarkers =
    showVolumeMarkers && volumePanelVisible ? volumeEvidence : null;
  const showMacd = chosen.includes("macd");
  const showKdj = chosen.includes("kdj");
  const oscillatorGaps = useMemo(
    () =>
      new Set<string>(
        data?.quote_gaps?.map((gap: Row) => gap.resume_quote_date),
      ),
    [data?.quote_gaps],
  );
  const indicatorCrosses = useMemo(
    () => ({
      macd:
        (showMacd && showCrosses) || showSignalEvidence
          ? chartIndicatorCrosses(completedBars, oscillatorGaps, period, "macd")
          : [],
      kdj:
        (showKdj && showCrosses) || showSignalEvidence
          ? chartIndicatorCrosses(completedBars, oscillatorGaps, period, "kdj")
          : [],
    }),
    [
      completedBars,
      oscillatorGaps,
      period,
      showMacd,
      showKdj,
      showCrosses,
      showSignalEvidence,
    ],
  );
  const divergences = useMemo(() => {
    if (!showSignalEvidence && (!showDivergences || (!showMacd && !showKdj)))
      return null;
    return {
      macd:
        showMacd || showSignalEvidence
          ? chartDivergences(completedBars, oscillatorGaps, period, "macd")
          : null,
      kdj:
        showKdj || showSignalEvidence
          ? chartDivergences(completedBars, oscillatorGaps, period, "kdj")
          : null,
    };
  }, [
    completedBars,
    oscillatorGaps,
    period,
    showDivergences,
    showMacd,
    showKdj,
    showSignalEvidence,
  ]);
  const palette = chartPalette();
  const maColors = palette.movingAverages;
  const { actualHeight, mainHeight, paneHeights, paneTops } = entryFocus
    ? singlePagePaneLayout(
        entryHeight,
        chosen,
        fitPanesToWindow,
        mobileChartPanels && plotWidth > 0 && plotWidth < 480 ? 220 : undefined,
      )
    : chartPaneLayout(
        height,
        chosen.length,
        compact,
        chosen.map((key) => (key === "boll" ? 140 : 55)),
      );
  const waves = data?.waves;
  const waveAsOf = data?.as_of || asOf || last?.date || "";
  const inspectWaves =
    showWaves ||
    (deskTools &&
      (deskView === "wave" || (!!dataEndpoint && deskView === "layers")));
  const patterns = useMemo(
    () =>
      inspectWaves && waveMode !== "turning"
        ? wavePatterns(
            waves,
            completedBars.map((bar) => bar.date),
            waveAsOf,
          )
        : [],
    [waves, completedBars, waveAsOf, inspectWaves, waveMode],
  );
  const turns = useMemo(
    () =>
      inspectWaves && waveMode === "turning"
        ? waveTurningPoints(
            waves,
            completedBars.map((bar) => bar.date),
            waveAsOf,
          )
        : [],
    [waves, completedBars, waveAsOf, inspectWaves, waveMode],
  );
  const candidates = useMemo(
    () => waveCandidates(patterns, waveMode),
    [patterns, waveMode],
  );
  const effectivePatternKey = candidates.some(
    (pattern) => pattern.pattern_id === wavePatternKey,
  )
    ? wavePatternKey
    : "latest";
  const selectedPatterns = useMemo(
    () => selectedWavePatterns(candidates, effectivePatternKey, waveMode),
    [candidates, effectivePatternKey, waveMode],
  );
  const waveWindow = useMemo(
    () =>
      selectedPatterns.length === 1
        ? wavePatternWindow(
            selectedPatterns[0],
            bars.map((bar) => bar.date),
          )
        : null,
    [selectedPatterns, bars],
  );
  const supportsLimits =
    !frozenMode &&
    data?.instrument?.kind === "stock" &&
    data?.limit_event_coverage?.applicable !== false;
  const marksByBar = useMemo(
    () =>
      deskTools && supportsLimits
        ? studioEvents(completedBars, period, instrumentId)
        : new Map(),
    [deskTools, completedBars, supportsLimits, period, instrumentId],
  );
  const boardEventRows = useMemo(
    () => [...marksByBar.values()].flat(),
    [marksByBar],
  );
  const waveAvailable =
    !dataEndpoint ||
    (waveMode === "turning" ? !!turns.length : !!selectedPatterns.length);
  const deskLayers: DeskChartLayer[] = deskTools
    ? [
        ...(maZones
          ? [
              {
                id: "ma-zones",
                name: "价托 / 价压",
                detail: "MA5/10/20 · 金蜘蛛与首触复核",
                color: "#148d85",
                shape: "band" as const,
                visible: showMaZones,
                setVisible: toggleMaZones,
              },
            ]
          : []),
        ...(boardEventRows.length
          ? [
              {
                id: "board-events",
                name: "涨跌停与板型",
                detail: `${boardEventRows.length} 项已留存事件`,
                color: palette.up,
                visible: showLimits,
                setVisible: (value: boolean) =>
                  setLimitVisibilityOverride(value),
              },
            ]
          : []),
        ...(waves && waveAvailable
          ? [
              {
                id: "wave",
                name: "波浪结构",
                detail:
                  waveMode === "turning"
                    ? "仅转折"
                    : selectedPatterns[0]?.label || "已确认转折与五浪候选",
                color: palette.waveTurning,
                visible: showWaves,
                setVisible: setWaveVisibilityOverride,
              },
            ]
          : []),
        ...automaticTrendlines.lines.map((line) => ({
          id: line.id,
          name: line.label,
          detail:
            `${num(line.endPrice)}${dataEndpoint ? " 点" : ""} · ${line.endDate}` +
            (automaticTrendlines.reference
              ? " · 距收盘 " +
                percent(
                  (line.endPrice / automaticTrendlines.reference.price - 1) *
                    100,
                )
              : ""),
          shape: "line" as const,
          dash: trendDash(line),
          color: trendColor(line.kind),
          visible:
            showAutomaticTrendlines &&
            trendLayers[line.scope] &&
            !hiddenTrendItems.has(line.id),
          setVisible: (value: boolean) =>
            setDeskTrendItem(line.id, line.scope, value),
        })),
        ...automaticTrendlines.zones.map((zone) => ({
          id: zone.id,
          name: zone.label,
          detail: `${num(zone.low)} – ${num(zone.high)} · ${zone.touches} 个转折日`,
          shape: "band" as const,
          color: trendColor(zone.inside ? "observation" : zone.kind),
          visible:
            showAutomaticTrendlines &&
            trendLayers.zones &&
            !hiddenTrendItems.has(zone.id),
          setVisible: (value: boolean) =>
            setDeskTrendItem(zone.id, "zones", value),
        })),
        ...(dataEndpoint && automaticTrendlines.events.length
          ? [
              {
                id: "trend-markers",
                name: "穿线记录",
                detail: `${automaticTrendlines.events.length} 条 · 原位标记及所选旧线`,
                color: palette.waveTurning,
                visible: showAutomaticTrendlines && trendLayers.events,
                setVisible: (on: boolean) =>
                  setDeskTrendItem("trend-markers", "events", on),
              },
            ]
          : []),
        ...automaticTrendlines.events.map((event, index) => ({
          id: `trend-event:${index}`,
          name: `旧线 · ${event.date}`,
          detail:
            event.label +
            (event.confirmedOn ? ` · ${event.confirmedOn} 确认` : ""),
          color: trendColor(event.line.kind),
          visible:
            showAutomaticTrendlines &&
            trendLayers.events &&
            oldTrendVisible(index),
          setVisible: (value: boolean) => setOldTrendVisible(index, value),
        })),
        ...allLineLabels.map((line) => ({
          id: line.id,
          name: line.label || line.detail.split(" · ", 1)[0],
          detail:
            line.group === "price-volume"
              ? `${num(line.price)} ${priceVolume?.unit || ""} · ${line.distancePct == null ? "距收盘待核" : percent(line.distancePct)}`
              : line.detail.slice(line.detail.indexOf(" · ") + 3),
          note: line.group === "price-volume" ? line.detail : undefined,
          color: line.color,
          visible: visibleLineIds.has(line.id),
          setVisible: (value: boolean) => toggleLine(line.id, value),
        })),
      ]
    : [];
  function setDeskTrendItem(
    id: string,
    group: keyof typeof trendLayers,
    visible: boolean,
  ) {
    if (group === "events" && !visible) {
      setTrendLayer("events", false);
      return;
    }
    setHiddenTrendItems((old) => {
      const next = new Set(old);
      if (visible) {
        if (!showAutomaticTrendlines || !trendLayers[group]) {
          for (const item of automaticTrendlines.lines)
            if (!showAutomaticTrendlines || item.scope === group)
              next.add(item.id);
          if (!showAutomaticTrendlines || group === "zones")
            for (const zone of automaticTrendlines.zones) next.add(zone.id);
        }
        next.delete(id);
      } else next.add(id);
      return next;
    });
    if (visible) {
      if (!showAutomaticTrendlines)
        setOldTrendOverrides(
          new Map(automaticTrendlines.events.map((_, index) => [index, false])),
        );
      if (dataEndpoint && !showAutomaticTrendlines && group !== "events")
        setTrendLayer("events", false);
      setAutomaticTrendlineOverride(true);
      setTrendLayer(group, true);
    }
  }
  function toggleDeskLayers(visible: boolean) {
    if (maZones) toggleMaZones(visible);
    if (boardEventRows.length) setLimitVisibilityOverride(visible);
    if (waves && waveAvailable) setWaveVisibilityOverride(visible);
    setHiddenTrendItems(
      visible || dataEndpoint
        ? new Set()
        : new Set(
            [...automaticTrendlines.lines, ...automaticTrendlines.zones].map(
              (item) => item.id,
            ),
          ),
    );
    setAutomaticTrendlineOverride(visible);
    if (visible || dataEndpoint)
      setTrendLayers({ main: true, near: true, zones: true, events: true });
    setOldTrendOverrides(
      new Map(automaticTrendlines.events.map((_, index) => [index, visible])),
    );
    setDeskHorizontalLines(
      allLineLabels
        .filter((line) => line.group !== "price-volume")
        .map((line) => line.id),
      visible,
    );
    togglePriceVolumeLines(visible);
  }
  const forwardOption = data?.price_basis_options?.find(
    (item: Row) => item.value === "forward",
  );
  const {
    wide: widePlot,
    axis: baseAxisFont,
    tooltip: tooltipFontSize,
  } = chartTextSizes(plotWidth, wideViewport);
  const axisFontSize = deskTools
    ? plotWidth < 600
      ? 10.5
      : 11.5
    : baseAxisFont;
  const option = useMemo(() => {
    if (deskTools) return {};
    const pal = chartPalette(),
      dates = bars.map((b) => b.date);
    const axisColor = widePlot ? pal.axisText : pal.text;
    const grids: any[] = [
        { left: plotLeft, right: plotRight, top: 24, height: mainHeight },
      ],
      xaxes: any[] = [],
      yaxes: any[] = [],
      series: any[] = [];
    chosen.forEach((k, i) =>
      grids.push({
        left: plotLeft,
        right: plotRight,
        top: paneTops[i],
        height: paneHeights[i],
      }),
    );
    grids.forEach((_, i) => {
      xaxes.push({
        type: "category",
        data: dates,
        gridIndex: i,
        boundaryGap: true,
        axisLine: { lineStyle: { color: pal.line } },
        axisLabel: {
          color: axisColor,
          fontSize: axisFontSize,
          show: i === grids.length - 1,
          formatter: (v: string) => v.slice(5),
        },
        axisTick: { show: false },
        splitLine: { show: false },
        axisPointer: { label: { backgroundColor: "#435d7d" } },
      });
      yaxes.push({
        type: "value",
        gridIndex: i,
        scale: true,
        ...(i === 0 ? candlePriceAxis(bars, zoomWindow.current) : {}),
        ...(i > 0 && chosen[i - 1] === "volume" && volumeMarkers
          ? { min: 0, boundaryGap: [0, "24%"] }
          : {}),
        ...(chosen[i - 1] === "macd" ? { scale: false } : {}),
        ...(chosen[i - 1] === "kdj" ? { min: 0, max: 100 } : {}),
        splitNumber: i === 0 ? 4 : 2,
        axisLabel: {
          color: axisColor,
          fontSize: axisFontSize,
          formatter: (v: number) =>
            Math.abs(v) >= 1e8
              ? (v / 1e8).toFixed(1) + "亿"
              : Math.abs(v) >= 1e4
                ? (v / 1e4).toFixed(0) + "万"
                : num(v, Math.abs(v) > 50 ? 0 : 2),
        },
        splitLine: { lineStyle: { color: pal.line, type: "dashed" } },
        axisLine: { show: false },
      });
    });
    series.push({
      name: "K线",
      type: "candlestick",
      data: bars.map((b) => [b.open, b.close, b.low, b.high]),
      xAxisIndex: 0,
      yAxisIndex: 0,
      itemStyle: {
        color: "#ed6865",
        color0: "#39bd9b",
        borderColor: "#ed6865",
        borderColor0: "#39bd9b",
      },
      barMaxWidth: 22,
      ...(measurement?.start &&
        (rangeStats
          ? {
              markArea: {
                silent: true,
                itemStyle: {
                  color: "rgba(102,155,241,.13)",
                  borderColor: "#669bf1",
                  borderWidth: 1,
                },
                data: [
                  [{ xAxis: rangeStats.start }, { xAxis: rangeStats.end }],
                ],
              },
            }
          : {
              markLine: {
                silent: true,
                symbol: "none",
                label: { show: false },
                lineStyle: { color: "#669bf1", type: "dashed", width: 1 },
                data: [{ xAxis: measurement.start }],
              },
            })),
    });
    if (maOverlay) series.push(...maOverlay.series);
    if (showAutomaticTrendlines) {
      const plotTrend = (line: (typeof automaticTrendlines.lines)[number]) => ({
        name: line.label,
        type: "line",
        data: line.values,
        xAxisIndex: 0,
        yAxisIndex: 0,
        z: 6,
        silent: true,
        clip: true,
        showSymbol: false,
        animation: false,
        tooltip: { show: false },
        lineStyle: {
          color: line.color,
          width: line.scope === "near" ? 2.7 : 3.2,
          opacity: trendLayers.events && selectedTrendEvent != null ? 0.65 : 1,
          type: line.stroke,
        },
      });
      for (const line of automaticTrendlines.lines)
        if (trendLayers[line.scope] && !hiddenTrendItems.has(line.id))
          series.push(plotTrend(line));
      const zones = automaticTrendlines.zones.filter(
        (zone) => !hiddenTrendItems.has(zone.id),
      );
      if (trendLayers.zones && zones.length)
        series.push({
          name: "水平观察区",
          type: "line",
          data: [],
          xAxisIndex: 0,
          yAxisIndex: 0,
          z: 0,
          silent: true,
          tooltip: { show: false },
          markArea: {
            silent: true,
            animation: false,
            label: { show: false },
            data: zones.map((zone) => [
              {
                coord: [zone.startDate, zone.low],
                itemStyle: {
                  color: `${zone.color}40`,
                  borderColor: zone.color,
                  borderWidth: 1,
                },
              },
              { coord: [zone.endDate, zone.high] },
            ]),
          },
        });
      if (trendLayers.events)
        for (const [index, event] of automaticTrendlines.events.entries()) {
          const selected = selectedTrendEvent === index;
          series.push({
            ...plotTrend(event.line),
            id: `trend-event:${index}`,
            name: event.label,
            data: oldTrendVisible(index) ? event.line.values : [],
            z: selected ? 12 : 5,
            lineStyle: {
              color: selected ? pal.trendFocus : event.line.color,
              width: selected ? 4.5 : 2.4,
              opacity: selected ? 1 : 0.7,
              type: "dotted",
              shadowColor: pal.bg,
              shadowBlur: selected ? 3 : 0,
            },
            markPoint: {
              silent: true,
              symbol: "diamond",
              symbolSize: selected ? 29 : 23,
              itemStyle: {
                color: selected ? pal.trendFocus : event.line.color,
                borderColor: pal.bg,
                borderWidth: 2,
              },
              label: {
                show: true,
                formatter: String(index + 1),
                color: selected ? pal.trendFocusText : "#fff",
                fontSize: 10,
              },
              data: [{ coord: [event.date, event.price], name: event.label }],
            },
          });
        }
    }
    historyViews.forEach((view, index) => {
      if (view.price == null || view.closePrice == null || !view.slot) return;
      if (!visibleLineIds.has(`history:${view.event.key}:${view.event.date}`))
        return;
      const color = ["#bd96f3", "#4cbbe3", "#e8c16b"][index % 3];
      const event = view.event;
      series.push({
        name: `${event.label} ${event.date}`,
        type: "line",
        data: [],
        xAxisIndex: 0,
        yAxisIndex: 0,
        silent: true,
        tooltip: { show: false },
        markLine: {
          silent: true,
          symbol: "none",
          animation: false,
          lineStyle: { color, width: 1, type: "dashed" },
          label: { show: false },
          data: [
            {
              xAxis: view.slot,
              lineStyle: { opacity: 0.45, type: "dotted" },
              label: { show: false },
            },
          ],
        },
        markPoint: {
          silent: true,
          symbol: "pin",
          symbolSize: 24,
          itemStyle: { color },
          label: { show: true, formatter: "事", color: pal.bg, fontSize: 9 },
          data: [{ coord: [view.slot, view.closePrice], name: event.label }],
        },
      });
    });
    if (visibleLineLabels.length)
      series.push({
        name: "支撑压力与事件参照",
        type: "line",
        data: [],
        xAxisIndex: 0,
        yAxisIndex: 0,
        silent: true,
        tooltip: { show: false },
        markLine: {
          silent: true,
          symbol: "none",
          animation: false,
          label: { show: false },
          data: visibleLineLabels.map((line) => ({
            name: line.detail,
            yAxis: line.price,
            lineStyle: {
              color: line.color,
              width: 1,
              type: line.group === "price-volume" ? "dotted" : "dashed",
              opacity: 0.75,
            },
            label: { show: false },
          })),
        },
      });
    if (supportsLimits && showLimits && period === "D") {
      for (const kind of ["limit_up", "limit_down"] as const) {
        const up = kind === "limit_up";
        series.push({
          name: up ? "收盘涨停" : "收盘跌停",
          type: "scatter",
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: bars.flatMap((bar) => {
            const marker = barLimitMarker(bar, kind);
            return marker
              ? [
                  {
                    value: [bar.date, up ? bar.high : bar.low],
                    name: marker.name,
                    label: { formatter: marker.text },
                  },
                ]
              : [];
          }),
          symbol: "triangle",
          symbolRotate: up ? 180 : 0,
          symbolSize: 5,
          symbolOffset: [0, up ? -7 : 7],
          itemStyle: { color: up ? pal.up : pal.down, opacity: 1 },
          label: {
            show: true,
            formatter: up ? "涨" : "跌",
            position: up ? "top" : "bottom",
            distance: 1,
            fontSize: 9,
            color: up ? pal.up : pal.down,
          },
          labelLayout: { hideOverlap: true },
          tooltip: { show: false },
          emphasis: { scale: 1.5 },
          clip: false,
          z: 8,
        });
      }
      const broken = bars.flatMap((bar) => {
        const marker = barBrokenMarker(bar);
        return marker
          ? [
              {
                value: [bar.date, bar.high],
                name: marker.name,
                label: { formatter: marker.text },
              },
            ]
          : [];
      });
      if (broken.length)
        series.push({
          name: "炸板",
          type: "scatter",
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: broken,
          symbol: "diamond",
          symbolSize: 7,
          symbolOffset: [0, -8],
          itemStyle: { color: pal.provisional, opacity: 1 },
          label: {
            show: true,
            position: "top",
            distance: 2,
            fontSize: 10,
            fontWeight: 600,
            color: pal.provisional,
          },
          labelLayout: { hideOverlap: true },
          tooltip: { show: false },
          clip: false,
          z: 8,
        });
      const priceReferences = bars.flatMap((bar) =>
        barLimitDownPriceReference(bar) ? [[bar.date, bar.low]] : [],
      );
      if (priceReferences.length)
        series.push({
          name: LIMIT_DOWN_REFERENCE_LABEL,
          type: "scatter",
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: priceReferences,
          symbol: "emptyCircle",
          symbolSize: 7,
          symbolOffset: [0, 8],
          itemStyle: { color: pal.reference, opacity: 1 },
          label: {
            show: true,
            formatter: "跌?",
            position: "bottom",
            distance: 2,
            fontSize: 10,
            fontWeight: 600,
            color: pal.reference,
          },
          labelLayout: { hideOverlap: true },
          tooltip: { show: false },
          clip: false,
          z: 8,
        });
    }
    mas.forEach((n) => {
      const color = maColors[MA_WINDOWS.findIndex((window) => window === n)];
      series.push({
        name: "MA" + n,
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: bars.map((b) => b["ma" + n] ?? b.indicators?.["ma" + n] ?? null),
        symbol: "none",
        connectNulls: false,
        lineStyle: {
          width: 1.35,
          color,
        },
        itemStyle: { color },
      });
    });
    if (showWaves)
      series.push(
        ...wavePlotSeries(selectedPatterns, turns, waveMode, {
          up: pal.up,
          down: pal.down,
          correction: pal.waveCorrection,
          turning: pal.waveTurning,
        }),
      );
    chosen.forEach((key, i) => {
      const ix = i + 1;
      const line = (name: string, field: string, color: string, options = {}) =>
        series.push({
          name,
          type: "line",
          xAxisIndex: ix,
          yAxisIndex: ix,
          data: bars.map((b) => b[field] ?? b.indicators?.[field] ?? null),
          symbol: "none",
          lineStyle: { width: 1.6, color },
          itemStyle: { color },
          ...options,
        });
      const oscillator = key === "macd" || key === "kdj" ? key : null;
      const center = oscillator === "macd" ? 0 : 50;
      const guide = oscillator
        ? {
            markLine: {
              silent: true,
              symbol: "none",
              lineStyle: {
                color: pal.oscillatorAxis,
                type: "solid",
                width: 1.2,
              },
              label: {
                show: true,
                color: pal.oscillatorAxis,
                position: "insideEndTop",
                fontSize: 10,
                formatter: "{b}",
              },
              data: [
                {
                  yAxis: center,
                  name: oscillator === "macd" ? "0 零轴" : "50 中轴",
                },
                ...(oscillator === "kdj"
                  ? [20, 80].map((yAxis) => ({
                      yAxis,
                      name: yAxis === 80 ? "80 超买" : "20 超卖",
                      lineStyle: {
                        color: pal.oscillatorAxis,
                        opacity: 0.55,
                        type: "dashed",
                      },
                    }))
                  : []),
              ],
            },
            ...(oscillator === "kdj" && {
              markArea: {
                silent: true,
                data: [
                  [
                    {
                      yAxis: 80,
                      itemStyle: { color: pal.oscillatorUpperZone },
                    },
                    { yAxis: 100 },
                  ],
                  [
                    { yAxis: 0, itemStyle: { color: pal.oscillatorLowerZone } },
                    { yAxis: 20 },
                  ],
                ],
              },
            }),
          }
        : {};
      if (key === "boll") {
        series.push({
          name: "BOLL K线",
          type: "candlestick",
          xAxisIndex: ix,
          yAxisIndex: ix,
          data: completedBars.map(bollCandleValues),
          itemStyle: {
            color: "transparent",
            color0: pal.down,
            borderColor: pal.up,
            borderColor0: pal.down,
            borderWidth: 1,
          },
          barMaxWidth: 9,
          z: 2,
        });
        (
          [
            ["upper", "BOLL 上轨", pal.bollUpper],
            ["middle", "BOLL 中轨", pal.bollMiddle],
            ["lower", "BOLL 下轨", pal.bollLower],
          ] as const
        ).forEach(([field, name, color]) => {
          series.push({
            name,
            type: "line",
            xAxisIndex: ix,
            yAxisIndex: ix,
            data: boll.map((point) => point[field]),
            symbol: "none",
            connectNulls: false,
            lineStyle: { color, width: field === "middle" ? 1.35 : 1.6 },
            itemStyle: { color },
            z: 3,
          });
        });
      }
      if (key === "volume")
        series.push({
          name: "成交量",
          type: "bar",
          xAxisIndex: ix,
          yAxisIndex: ix,
          data: bars.map((b) => {
            const point = volumeMarkers?.get(b.date);
            return {
              value: b.volume,
              itemStyle: { color: b.close >= b.open ? "#ed6865" : "#39bd9b" },
              ...(point?.label && {
                label: {
                  show: true,
                  formatter: point.label,
                  color: point.kind === "low" ? pal.volumeLow : pal.provisional,
                },
              }),
            };
          }),
          label: {
            position: "top",
            distance: 3,
            fontSize: widePlot ? 11 : 10,
            fontWeight: 600,
            textBorderColor: pal.bg,
            textBorderWidth: 2,
          },
          labelLayout: { hideOverlap: true },
          barMaxWidth: 10,
        });
      if (key === "macd") {
        series.push({
          name: "MACD",
          type: "bar",
          xAxisIndex: ix,
          yAxisIndex: ix,
          data: bars.map((b) => ({
            value: b.macd_hist,
            itemStyle: { color: b.macd_hist >= 0 ? "#ed6865" : "#39bd9b" },
          })),
          barMaxWidth: 9,
        });
        line("DIF", "macd_dif", pal.oscillatorFirst, guide);
        line("DEA", "macd_dea", pal.oscillatorSecond);
      }
      if (key === "kdj") {
        line("K", "kdj_k", pal.oscillatorFirst, guide);
        line("D", "kdj_d", pal.oscillatorSecond);
      }
      const crosses =
        oscillator && showCrosses ? indicatorCrosses[oscillator] : undefined;
      if (crosses?.length) {
        series.push({
          id: `indicator-cross:${oscillator}`,
          type: "scatter",
          xAxisIndex: ix,
          yAxisIndex: ix,
          data: crosses.map(({ date, value, rising }) => ({
            value: [date, value],
            symbolRotate: rising ? 0 : 180,
            itemStyle: { color: rising ? pal.up : pal.down },
          })),
          symbol: "triangle",
          symbolSize: 9,
          label: { show: false },
          itemStyle: { opacity: 1, borderColor: pal.bg, borderWidth: 1 },
          tooltip: { show: false },
          silent: true,
          z: 7,
        });
      }
      const turns =
        oscillator && showDivergences ? divergences?.[oscillator] : null;
      if (turns?.size) {
        for (const kind of ["top", "bottom"] as const) {
          const turnLabel = kind === "top" ? "顶背离" : "底背离";
          const color = kind === "top" ? pal.provisional : pal.volumeLow;
          series.push({
            name: turnLabel,
            type: "scatter",
            xAxisIndex: ix,
            yAxisIndex: ix,
            data: [...turns.values()].flatMap((points) =>
              points
                .filter((point) => point.kind === kind)
                .map((point) => [point.current.date, point.current.indicator]),
            ),
            symbol: "diamond",
            symbolSize: 9,
            itemStyle: { color, opacity: 1 },
            label: {
              show: true,
              formatter: turnLabel,
              position: kind === "top" ? "bottom" : "top",
              distance: 4,
              fontSize: 11,
              fontWeight: 600,
              color,
              backgroundColor: pal.tooltip,
              padding: [2, 4],
              borderRadius: 3,
            },
            labelLayout: { hideOverlap: true },
            z: 8,
          });
        }
      }
      if (key === "breadth") {
        line("上涨家数", "advancers", "#ed6865");
        series[series.length - 1].markLine = {
          symbol: "none",
          silent: true,
          label: {
            show: true,
            color: pal.text,
            fontSize: 9,
            position: "insideEndTop",
          },
          lineStyle: { type: "dashed", color: "#536078" },
          data: [
            { yAxis: 500, name: "普跌参考" },
            { yAxis: 3000, name: "普涨参考" },
          ],
        };
      }
    });
    return {
      animation: false,
      backgroundColor: "transparent",
      grid: grids,
      axisPointer: {
        link: [{ xAxisIndex: "all" }],
        lineStyle: { color: "#61758e", type: "dashed" },
      },
      tooltip: {
        ...(deskTools
          ? {
              triggerOn: heldReadout
                ? "none"
                : hoverReadout
                  ? "mousemove|click"
                  : "click",
            }
          : {}),
        trigger: "axis",
        axisPointer: { type: "cross" },
        backgroundColor: pal.tooltip,
        borderColor: pal.line,
        textStyle: {
          color: widePlot ? pal.tooltipText : pal.text,
          fontSize: tooltipFontSize,
        },
        confine: true,
        formatter: (params: any) => {
          const entries = Array.isArray(params) ? params : [params],
            candle = entries.find((entry: any) => entry.seriesName === "K线"),
            b =
              bars.find((bar) => bar.date === entries[0]?.axisValue) ||
              bars[candle?.dataIndex ?? entries[0]?.dataIndex];
          if (!b) return "";
          if (b.noon_provisional) {
            const snapshotLabel = b.intraday_provisional ? "盘中" : "午间";
            const changeColor =
              b.change_pct > 0
                ? pal.up
                : b.change_pct < 0
                  ? pal.down
                  : pal.tooltipText;
            return (
              `<div style="color:${pal.tooltipText}"><strong>${b.date}</strong> <strong style="color:${pal.provisional}">· ${snapshotLabel}未收盘</strong>` +
              `<div>开 ${num(b.open)}　${snapshotLabel}价 <strong>${num(b.close)}</strong></div>` +
              `<div>高 ${num(b.high)}　低 ${num(b.low)}</div>` +
              `<div>${snapshotLabel}涨跌幅 <strong style="color:${changeColor}">${percent(b.change_pct)}</strong></div>` +
              limitTooltipHtml(b, period, {
                up: pal.up,
                down: pal.down,
                text: pal.tooltipText,
                warning: pal.provisional,
                reference: pal.reference,
              }) +
              "</div>"
            );
          }
          const change = candleChange(b, period);
          const extremes = candleExtremeChange(b, period);
          const since = chartSinceReturn(b, data);
          const sessionDistance = chartSessionDistance(b, data);
          const volumePoint = volumeMarkers?.get(b.date);
          const divergenceExplanation = (["macd", "kdj"] as const)
            .flatMap((indicator) =>
              (
                (showDivergences &&
                  (indicator === "macd" ? showMacd : showKdj) &&
                  divergences?.[indicator]?.get(b.date)) ||
                []
              ).map(
                (point) =>
                  `<div><strong>${indicator === "macd" ? "MACD" : "KDJ"} ${point.kind === "top" ? "顶背离" : "底背离"}</strong> · ${point.confirmedOn} 确认</div>` +
                  `<div>${point.previous.date.slice(5)} → ${point.current.date.slice(5)} · ${point.kind === "top" ? "高点" : "低点"} ${num(point.previous.price)} → ${num(point.current.price)}</div>` +
                  `<div>${indicator === "macd" ? "DIF" : "K"} ${num(point.previous.indicator)} → ${num(point.current.indicator)}</div>`,
              ),
            )
            .join("");
          const previousVolumeRatio = volumePoint?.previousRatio;
          const previousVolumeText =
            previousVolumeRatio == null
              ? "—"
              : Math.floor(Number(previousVolumeRatio.toFixed(2))) >
                  Math.floor(previousVolumeRatio)
                ? `接近 ${num(previousVolumeRatio)} 倍`
                : `${num(previousVolumeRatio)} 倍`;
          const volumeComparison =
            volumePoint &&
            (volumePoint.previousRatio != null ||
              volumePoint.averageRatio != null)
              ? `<div style="margin-top:5px"><strong>成交量${volumePoint.label ? ` · ${volumePoint.label === "3倍+" ? "三倍及以上" : volumePoint.label}` : ""}</strong></div>` +
                `<div>较${period === "D" ? "前一交易日" : period === "W" ? "前一完整周" : "前一完整月"}　${previousVolumeText}</div>` +
                `<div>较前 20 ${period === "D" ? "日" : period === "W" ? "周" : "月"}均量　${volumePoint.averageRatio == null ? "—" : num(volumePoint.averageRatio) + " 倍"}</div>`
              : "";
          // Axis filtering may reindex individual series after zooming. Use
          // the selected date's source values for every price overlay.
          const point = boll.find((point) => point.date === b.date);
          const priceIndicators = [
            ...mas.map((window) => ({
              name: "MA" + window,
              value: b["ma" + window] ?? b.indicators?.["ma" + window] ?? null,
              color:
                maColors[MA_WINDOWS.findIndex((value) => value === window)],
            })),
            ...(showBoll
              ? [
                  {
                    name: "BOLL副图 上轨",
                    value: point?.upper,
                    color: pal.bollUpper,
                  },
                  {
                    name: "BOLL副图 中轨",
                    value: point?.middle,
                    color: pal.bollMiddle,
                  },
                  {
                    name: "BOLL副图 下轨",
                    value: point?.lower,
                    color: pal.bollLower,
                  },
                ]
              : []),
          ];
          const color =
            change.value == null
              ? pal.text
              : change.value > 0
                ? pal.up
                : change.value < 0
                  ? pal.down
                  : pal.text;
          const escape = (value: string) =>
            value.replace(
              /[&<>"']/g,
              (char) =>
                ({
                  "&": "&amp;",
                  "<": "&lt;",
                  ">": "&gt;",
                  '"': "&quot;",
                  "'": "&#39;",
                })[char] || char,
            );
          const extremeHtml = (side: "high" | "low") => {
            const view = extremes[side];
            const color =
              view.value == null || view.value === 0
                ? pal.text
                : view.value > 0
                  ? pal.up
                  : pal.down;
            return `<span style="color:${color}" title="${escape(view.reason)}">（${view.label} ${percent(view.value)}${view.value == null ? " · 待核验" : ""}）</span>`;
          };
          return (
            `<div style="font-weight:700;margin-bottom:6px;color:${pal.text}">${b.date}${period !== "D" && b.complete === false && (period === "W" ? b.week_closed === false : b.month_closed === false) ? " · 形成中" : ""}</div>` +
            `<div style="margin-bottom:6px;color:${pal.text}" title="${escape(sessionDistance.reason)}">${escape(sessionDistance.label)}</div>` +
            `<div>开 ${num(b.open)}　${b.noon_provisional ? "午间价" : "收"} ${num(b.close)}</div>` +
            `<div>高 ${num(b.high)} ${extremeHtml("high")}</div>` +
            `<div>低 ${num(b.low)} ${extremeHtml("low")}</div>` +
            `<div style="color:${color}" title="${escape(change.reason)}">${change.label}　${percent(change.value)}</div>` +
            (change.value == null
              ? `<div style="max-width:260px;white-space:normal;font-size:10px">${escape(change.reason)}</div>`
              : "") +
            `<div title="${escape(since.reason)}">至${since.end || "观察日"}涨跌幅　<span style="color:${since.value == null || since.value === 0 ? pal.text : since.value > 0 ? pal.up : pal.down}">${percent(since.value)}</span></div>` +
            priceIndicators
              .filter(
                (indicator) =>
                  typeof indicator.value === "number" &&
                  Number.isFinite(indicator.value),
              )
              .map(
                (indicator) =>
                  `<div><span style="display:inline-block;margin-right:4px;border-radius:50%;width:8px;height:8px;background-color:${indicator.color}"></span>${indicator.name}　${num(indicator.value)}</div>`,
              )
              .join("") +
            (maOverlay?.notes
              .get(b.date)
              ?.map((note) => `<div>${note}</div>`)
              .join("") || "") +
            volumeComparison +
            divergenceExplanation +
            (supportsLimits ? limitTooltipHtml(b, period, pal) : "")
          );
        },
      },
      xAxis: xaxes,
      yAxis: yaxes,
      dataZoom: [
        {
          type: "inside",
          xAxisIndex: grids.map((_, i) => i),
          start: zoomWindow.current.start,
          end: zoomWindow.current.end,
          zoomOnMouseWheel: entryFocus ? "ctrl" : true,
          moveOnMouseMove: !rangePicking,
          moveOnMouseWheel: false,
          preventDefaultMouseMove: true,
          filterMode: "filter",
        },
        {
          type: "slider",
          xAxisIndex: grids.map((_, i) => i),
          bottom: 3,
          height: 17,
          borderColor: "transparent",
          backgroundColor: pal.line,
          fillerColor: "rgba(79,142,247,.15)",
          handleStyle: { color: "#5b90dc" },
          textStyle: { color: pal.text },
          showDetail: false,
          start: zoomWindow.current.start,
          end: zoomWindow.current.end,
          filterMode: "filter",
        },
      ],
      series,
    } as EChartsOption;
  }, [
    bars,
    data?.as_of,
    data?.trading_day_distance,
    automaticTrendlines,
    maOverlay,
    hiddenTrendItems,
    showAutomaticTrendlines,
    trendLayers,
    selectedTrendEvent,
    showAllTrendHistory,
    oldTrendOverrides,
    mas.join(","),
    boll,
    showBoll,
    volumeMarkers,
    indicatorCrosses,
    divergences,
    showCrosses,
    showDivergences,
    showMacd,
    showKdj,
    deskTools,
    hoverReadout,
    heldReadout,
    rangePicking,
    measurement?.start,
    rangeStats,
    chosen.join(","),
    actualHeight,
    mainHeight,
    paneHeights.join(","),
    paneTops.join(","),
    themeTick,
    waves,
    showWaves,
    waveMode,
    effectivePatternKey,
    selectedPatterns,
    turns,
    supportsLimits,
    showLimits,
    period,
    baselinePrice,
    baselineLabel,
    eventBaseline?.date,
    historyViews,
    showHistoricalEvents,
    annotations.visible,
    visibleLineLabels,
    plotLeft,
    plotRight,
    plotWidth,
    widePlot,
    entryFocus,
    axisFontSize,
    tooltipFontSize,
  ]);
  const basisControls = (
    <div className="chart-toolbar-group" role="group" aria-label="图表口径">
      {frozenMode ? (
        <span
          className="chart-index-basis"
          title="报告内留存行情；不读取当前行情，不随个股复权偏好重算"
        >
          报告冻结图 · 未复权
        </span>
      ) : isIndex ? (
        <span
          className="chart-index-basis"
          title="指数显示原始点位，不使用或修改个股默认复权口径"
        >
          {deskTools && dataEndpoint ? "板块原始点位" : "指数原始点位"}
        </span>
      ) : (
        <ChartSelect
          label="K线复权口径"
          value={priceBasis}
          onChange={setPriceBasis}
          options={[
            {
              value: "none",
              label: "未复权",
              description: "来源原始价格",
            },
            {
              value: "forward",
              label: "本地前复权",
              description:
                forwardOption?.available === false
                  ? "公司行动条件不足，暂不可用"
                  : "以当前观察日为锚换算历史价格",
              disabled: forwardOption?.available === false,
            },
          ]}
        />
      )}
      {data &&
        !frozenMode &&
        !isIndex &&
        actualPriceBasis.label !==
          (priceBasis === "forward" ? "本地前复权" : "未复权") && (
          <span className="chart-index-basis" title={actualPriceBasis.reason}>
            图表价格：{actualPriceBasis.label}
          </span>
        )}
      {period === "D" && !dataEndpoint && !frozenMode ? (
        <ChartSelect
          label="图表指标连续口径"
          value={indicatorContinuity}
          title="仅切换图表MA/MACD/KDJ/BOLL；不填停牌或缺失K线，策略与回测仍按严格市场交易日"
          onChange={(value) =>
            setIndicatorContinuity(value as "quotes" | "market_sessions")
          }
          options={[
            {
              value: "quotes",
              label: deskTools ? "报价序列" : "指标：报价序列",
              description: "按有效报价连续计算，缺失日不补K线",
            },
            {
              value: "market_sessions",
              label: deskTools ? "严格交易日" : "指标：严格交易日",
              description: "报价缺口中断指标预热；策略保持此口径",
            },
          ]}
        />
      ) : (
        <span
          className="chart-index-basis"
          title={
            period === "D"
              ? "板块日K指标采用严格市场交易日口径"
              : "周/月指标保留完整周期与报价覆盖约束"
          }
        >
          {!deskTools && "指标："}
          {period === "D" ? "严格交易日" : "完整周期"}
        </span>
      )}
    </div>
  );
  const zoomControls = (
    <div className="chart-zoom">
      {entryFocus && (
        <button
          type="button"
          className={deskTools ? "icon-btn desk-zoom-fit" : "btn small"}
          aria-label={fitPanesToWindow ? "恢复大图" : "适配一屏"}
          aria-pressed={fitPanesToWindow}
          title="压缩主图和副图，尽量在当前窗口内一起展示"
          onClick={() => setFitPanesToWindow((fit) => !fit)}
        >
          {deskTools ? (
            <Maximize2 size={15} />
          ) : fitPanesToWindow ? (
            "恢复大图"
          ) : (
            "适配一屏"
          )}
        </button>
      )}
      <button
        type="button"
        className={deskTools ? "icon-btn desk-zoom-recent" : "btn small"}
        disabled={!bars.length}
        aria-label="聚焦近期"
        title="放大图表右侧最近的K线"
        onClick={zoomRecent}
      >
        {deskTools ? <Focus size={15} /> : "聚焦近期"}
      </button>
      <button className="icon-btn" title="缩小" onClick={() => zoomBy(15)}>
        <Minus size={14} />
      </button>
      <button className="icon-btn" title="放大" onClick={() => zoomBy(-15)}>
        <Plus size={14} />
      </button>
      <button
        className="icon-btn"
        title="恢复默认可读范围"
        onClick={() => zoomTo(readableWindow.start, readableWindow.end)}
      >
        <RotateCcw size={13} />
      </button>
      <button
        className="icon-btn"
        title="显示全部"
        onClick={() => zoomTo(0, 100)}
      >
        {deskTools ? <MoveHorizontal size={15} /> : <Maximize2 size={13} />}
      </button>
    </div>
  );
  const drawingProps: AnnotationPanelProps = {
    state: annotations,
    displayedIds: new Set(
      visibleLineLabels
        .filter((line) => line.group === "annotation")
        .map((line) => line.id.slice("annotation:".length)),
    ),
    onDisplayChange: (id, checked) => toggleLine("annotation:" + id, checked),
    onDisplayAllChange: (show) => {
      if (deskTools) {
        const savedIds = annotations.views
          .filter((view) => view.price != null)
          .map((view) => `annotation:${view.line.annotation_id}`);
        setDeskHorizontalLines(savedIds, show);
        annotations.setShow(show);
        return;
      }
      setHiddenLineState((old) => {
        const ids = new Set(old.scope === lineScope ? old.ids : []);
        allLineLabels
          .filter((line) => line.group === "annotation")
          .forEach((line) => (show ? ids.delete(line.id) : ids.add(line.id)));
        return { scope: lineScope, ids };
      });
      annotations.setShow(show);
    },
  };
  const resetDeskPreferences = () => {
    const defaults = normalizeChartPreferences(null);
    update(
      isIndex
        ? {
            indexMas: defaults.indexMas,
            indexPanels:
              dataEndpoint && !panels.includes("breadth")
                ? defaults.indexPanels.filter((k) => k !== "breadth")
                : defaults.indexPanels,
            indexShowBoll: true,
            ...(!dataEndpoint && {
              showIndicatorDivergences: defaults.showIndicatorDivergences,
            }),
            indexShowAutomaticTrendlines: defaults.indexShowAutomaticTrendlines,
            indexShowAllTrendHistory: defaults.indexShowAllTrendHistory,
            indexShowWaves: defaults.indexShowWaves,
            indexWaveMode: defaults.indexWaveMode,
            indexShowPriceVolumeLines: defaults.indexShowPriceVolumeLines,
            indexShowVolumeMarkers: defaults.indexShowVolumeMarkers,
          }
        : {
            stockMas: defaults.stockMas,
            stockPanels: defaults.stockPanels,
            stockShowBoll: true,
            showIndicatorDivergences: defaults.showIndicatorDivergences,
            stockShowAutomaticTrendlines: defaults.stockShowAutomaticTrendlines,
            stockShowAllTrendHistory: defaults.stockShowAllTrendHistory,
            stockShowWaves: defaults.stockShowWaves,
            stockWaveMode: defaults.stockWaveMode,
            stockShowPriceVolumeLines: defaults.stockShowPriceVolumeLines,
            stockShowVolumeMarkers: defaults.stockShowVolumeMarkers,
            stockSummaryCollapsed: defaults.stockSummaryCollapsed,
            stockPriceBasis: noonMode ? defaults.stockPriceBasis : "forward",
            showLimits: defaults.showLimits,
            showEventBaseline: defaults.showEventBaseline,
          },
    );
    setMainOnly(false);
    setHoverReadout(true);
    setHeldReadout(null);
    setFitPanesToWindow(true);
    setEntryPanels([
      "volume",
      "boll",
      "kdj",
      "macd",
      ...(isIndex && !dataEndpoint ? ["breadth"] : []),
    ]);
    setShowCrosses(true);
    setVolumeMarkersOverride(null);
    setDivergencesOverride(null);
    setLimitVisibilityOverride(null);
    setWaveVisibilityOverride(null);
    setWaveModeOverride(null);
    setAutomaticTrendlineOverride(null);
    setShowAllTrendHistoryOverride(null);
    setOldTrendOverrides(new Map());
    setHiddenTrendItems(new Set());
    setTrendLayers({ main: true, near: true, zones: true, events: true });
    setDeskHorizontalVisibility({ scope: "", overrides: new Map() });
    setPriceVolumeVisibility({ scope: "", overrides: new Map() });
    clearSummaryOverride?.();
  };
  const signalRows = showSignalEvidence
    ? [
        ...(["kdj", "macd"] as const).flatMap((key) => [
          ...indicatorCrosses[key].map((event) => ({
            date: event.date,
            name: key.toUpperCase() + (event.rising ? " · 金叉" : " · 死叉"),
          })),
          ...[...(divergences?.[key]?.values() || [])].flat().map((event) => ({
            date: event.current.date,
            name:
              key.toUpperCase() +
              (event.kind === "top" ? " · 顶背离" : " · 底背离"),
            detail: `${event.previous.date} → ${event.current.date} · ${event.confirmedOn} 确认`,
          })),
        ]),
        ...[...(volumeEvidence || [])].flatMap(([date, point]) =>
          point.label ? [{ date, name: `${point.label} · 成交量` }] : [],
        ),
      ].sort((left, right) => right.date.localeCompare(left.date))
    : [];
  if (deskTools) {
    const kind = dataEndpoint ? "板块" : isIndex ? "指数" : "个股";
    const stock = !isIndex && !dataEndpoint;
    const minute = tapeEnabled && !deskView ? tape.minute : null;
    const railOpen =
      tapeEnabled &&
      tape.showRail &&
      !deskView &&
      !annotations.drawing &&
      !measurement;
    const chipOpen =
      tapeEnabled &&
      tape.showChips &&
      period === "D" &&
      !deskView &&
      !measurement &&
      !annotations.drawing;
    const switchPeriod = (value: ChartPeriod) => {
      if (tape.minute) tape.selectMinute(null);
      (onPeriodChange ?? setLocalPeriod)(value);
    };
    const onPane = (pane: Subplot) => {
      setMainOnly(false);
      if (pane === "boll") setShowBoll(!showBoll);
      else togglePanel(pane);
    };
    const zoom = (key: Zoom) => studioController.current?.zoom(key);
    const ready = !!bars.length && !result.loading && !result.error;
    const cleanBlocked = annotations.busy
      ? "划线处理中，请稍后切换净图"
      : annotations.drawing
        ? "完成或取消取价后可切换净图"
        : measurement
          ? "退出测量后可切换净图"
          : !ready && !clean
            ? "有可用行情后可开启净图"
            : "";
    const toggleClean = () => {
      if (cleanBlocked) return;
      if (deskView) studioController.current?.keepWindow();
      // Leave the inspector mounted. Closing it through changeDeskView would
      // discard candidate selections and an unfinished drawing.
      setCleanView((current) => (current ? null : { suspended: deskView }));
    };
    const readingSector =
      !!dataEndpoint &&
      result.loading &&
      deskView !== "settings" &&
      deskView !== "tools";
    const inspectedView = readingSector ? null : deskView;
    const sectorGroups =
      dataEndpoint && deskView === "trend"
        ? {
            main: automaticTrendlines.lines
              .filter((line) => line.scope === "main")
              .map((line) => line.id),
            near: automaticTrendlines.lines
              .filter((line) => line.scope === "near")
              .map((line) => line.id),
            zones: automaticTrendlines.zones.map((zone) => zone.id),
            events: automaticTrendlines.events.length ? ["trend-markers"] : [],
          }
        : undefined;
    const zoomProps = {
      zoom,
      fit: fitPanesToWindow,
      setFit: setFitPanesToWindow,
      disabled: !ready,
    };
    const s: Scene = {
      clean,
      bars,
      data: data || {},
      period,
      basis: actualPriceBasis.label,
      isIndex,
      sector: !!dataEndpoint,
      compactFit: tapeEnabled,
      fit: fitPanesToWindow,
      mas,
      panes: chosen,
      boll: new Map(boll.map((point) => [point.date, point])),
      markers: volumeEvidence,
      showVolumeMarkers,
      crosses: indicatorCrosses,
      showCrosses,
      divergences,
      showDivergences,
      trend: automaticTrendlines,
      maOverlay,
      trendEvents: showAutomaticTrendlines && trendLayers.events,
      visible: new Set(
        deskLayers.filter((layer) => layer.visible).map((layer) => layer.id),
      ),
      lines: visibleLineLabels,
      wave: showWaves
        ? waveMode === "turning"
          ? turns
          : selectedPatterns[0]?.points || []
        : [],
      turning: waveMode === "turning",
      marks: supportsLimits && showLimits,
      marksByBar,
      reference: historyViews
        .filter((v) =>
          visibleLineIds.has("history:" + v.event.key + ":" + v.event.date),
        )
        .map((v) => ({ date: v.event.date, name: v.event.label })),
    };
    const quoteGaps: Row[] = data?.quote_gaps || [],
      indicatorGaps: Row[] = data?.indicator_gaps || [];
    const selectedRange =
      studioRange && studioRange.first < bars.length
        ? studioRange
        : { first: 0, count: bars.length };
    const lastIdx = Math.max(1, bars.length - 1);
    const windowPct = {
      start: (100 * selectedRange.first) / lastIdx,
      end: (100 * (selectedRange.first + selectedRange.count - 1)) / lastIdx,
    };
    const closePanel = () => {
      if (deskView === "range") cancelMeasurement();
      else changeDeskView(null);
    };
    const pressMeasure = () => {
      if (measurement) return cancelMeasurement();
      if (deskView === "draw" && annotations.busy) return;
      changeDeskView(
        window.matchMedia("(max-width: 920px)").matches ? null : "range",
      );
      setCleanView(null);
      setMeasurement({});
    };
    return (
      <div
        ref={entryRoot}
        className="candle-chart entry-single-chart studio"
        data-desk-tool={visibleTool || "chart"}
        data-clean={(clean && !minute) || undefined}
        data-tape={tapeEnabled ? (minute ? "minutes" : "daily") : undefined}
        data-tape-blind={tape.masked || undefined}
        data-facts={(railOpen && !tape.sidebarsFolded) || undefined}
        data-sidebars-folded={tape.sidebarsFolded || undefined}
        data-desk-picking={annotations.drawing || undefined}
        data-chart-kind={kind}
        data-default-window-start={bars[selectedRange.first]?.date}
        data-default-window-sessions={entryWindow.sessions}
      >
        {showStockSummary &&
          stock &&
          !frozenMode &&
          !noonMode &&
          !tape.masked &&
          (!tapeEnabled || !!data || !!result.error) && (
            <StockLimitSummary
              key={instrumentId + "|" + (asOf || data?.as_of || "")}
              studio
              instrumentId={instrumentId}
              snapshotId={data?.snapshot_id}
              asOf={asOf || data?.as_of}
              showBoardTags={false}
              onBoardData={onBoardPresentation}
              resolveLimit={(day, snapshot) => {
                if (!snapshot || snapshot !== data?.snapshot_id) return null;
                const mark = boardEventRows.find(
                  (event) => event.side === "up" && event.sourceDay === day,
                );
                return mark
                  ? {
                      label: "定位到 " + mark.date + " " + cycleLabel + "K",
                      locate: () => locateDeskChartDate(mark.date),
                    }
                  : null;
              }}
            />
          )}
        <DeskChartBar
          period={period}
          onPeriodChange={switchPeriod}
          minute={!!minute}
          tape={
            tapeEnabled && (
              <TapeToolbar
                state={tape}
                locked={
                  !!measurement || annotations.drawing || annotations.busy
                }
                chipOpen={chipOpen}
                railOpen={railOpen}
                toggleSidebars={() => {
                  studioController.current?.keepWindow();
                  tape.toggleSidebars();
                }}
                openChips={() => {
                  studioController.current?.keepWindow();
                  changeDeskView(null);
                  if (minute || period !== "D") switchPeriod("D");
                  tape.toggleChips(tape.sidebarsFolded || !chipOpen);
                }}
                openRail={() => {
                  studioController.current?.keepWindow();
                  changeDeskView(null);
                  tape.toggleRail(tape.sidebarsFolded || !railOpen);
                }}
                select={(mode) => {
                  changeDeskView(null);
                  tape.selectMinute(mode);
                }}
              />
            )
          }
          basis={basisControls}
          zoom={<StudioZoom {...zoomProps} />}
          annotations={annotations.enabled && !noonMode}
          clean={clean}
          cleanBlocked={cleanBlocked}
          toggleClean={toggleClean}
          view={visibleTool}
          change={changeDeskView}
          lines={s.visible.size}
          ma={maZones ? showMaZones : undefined}
          trend
          wave
          volume
          measuring={!!measurement}
          canMeasure={
            (s.sector ? measurementDates : completedBars).length >= 2 &&
            !annotations.drawing
          }
          measure={pressMeasure}
        />
        <div className="studio-notices">
          {dateControls && (
            <div className="chart-stage-date">{dateControls}</div>
          )}
          {annotations.drawing && (
            <div className="desk-pick-notice" role="status">
              点价格主图选价{" "}
              <button
                type="button"
                className="link"
                onClick={() => annotations.setDrawing(false)}
              >
                取消取价
              </button>
            </div>
          )}
          {measurement && deskView !== "range" && (
            <div className="desk-pick-notice">
              <span>
                {measurement.invalid
                  ? "请选择另一根完整 K 线"
                  : measurement.end
                    ? measurement.start + " → " + measurement.end
                    : measurement.start
                      ? measurement.start + " · 选择终点"
                      : "点两根完整 K 线或拖选"}
              </span>
              <button
                type="button"
                className="link"
                onClick={() => changeDeskView("range")}
              >
                测量详情
              </button>
              <button
                type="button"
                className="link"
                onClick={cancelMeasurement}
              >
                退出
              </button>
            </div>
          )}
          {noonMode && noonPreview && (
            <div
              className="ohlc-strip noon-chart-summary"
              role="region"
              aria-label={noonPreview.slot_label ? "盘中快照" : "午间快照"}
            >
              <strong>
                {noonPreview.trade_date} {noonPreview.slot_label || "午间快照"}
              </strong>
              {noonPreview.quote && (
                <span>
                  {noonPreview.slot_label ? "盘中" : "午间"}
                  {isIndex ? "点位" : "价"}{" "}
                  <b>{num(noonPreview.quote.latest_price)}</b>
                </span>
              )}
              {noonCollectionTime(noonPreview) && (
                <span>采集完成 {noonCollectionTime(noonPreview)}</span>
              )}
              <span>
                {period !== "D"
                  ? "周K、月K显示观察日前已发布的行情"
                  : noonBar
                    ? "末根日 K 为快照临时柱，趋势线基于已发布日 K"
                    : noonPreview.reason ||
                      "前收或价格口径未能核对，快照报价单独显示"}
              </span>
            </div>
          )}
        </div>
        {railOpen && (
          <StockFacts
            key={"facts|" + instrumentId + "|" + asOf}
            state={tape}
            detail={deskDetail}
            chart={data}
            marks={boardEventRows}
            locate={locateDeskChartDate}
            actions={deskStockActions}
            close={() => tape.toggleRail(false)}
          />
        )}
        <section
          ref={entryStage}
          tabIndex={-1}
          data-chart-period={minute || period}
          data-chip-book={(chipOpen && !tape.sidebarsFolded) || undefined}
          data-chip-preview={
            (chipOpen && !ready && !tape.sidebarsFolded) || undefined
          }
          data-zoom-start={windowPct.start}
          data-zoom-end={windowPct.end}
          className="studio-stage"
          aria-label={minute ? "分时与分钟 K" : "K线与全部技术副图"}
        >
          {chipOpen && !ready && !tape.sidebarsFolded && (
            <PendingChips state={tape} loading={result.loading} />
          )}
          {minute ? (
            <StockMinutes key={entryCanvasKey} state={tape} mode={minute} />
          ) : ready ? (
            <StudioCanvas
              chipTape={chipOpen ? tape : undefined}
              key={entryCanvasKey}
              scene={s}
              focused={mainOnly}
              setFocused={setMainOnly}
              controller={studioController}
              readout={hoverReadout}
              drawing={annotations.drawing}
              measurement={measurement}
              view={visibleTool}
              toggleClean={toggleClean}
              pickPrice={annotations.picked}
              measure={setMeasurement}
              selectTrend={showTrendEvent}
              toggleMA={toggleMA}
              togglePane={onPane}
              open={changeDeskView}
              showTable={(r) => {
                setStudioRange(r);
                setTable(true);
              }}
              selected={setActiveDate}
              onWindow={setStudioRange}
            />
          ) : firstPrices && result.loading && !result.error ? (
            <StockFirstPaint data={firstPrices} mas={mas} />
          ) : (
            <div className="studio-empty" role="status">
              {result.loading
                ? "正在读取行情…"
                : result.error || data?.reason || "该日期与周期没有可用报价。"}
              {!result.loading && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => changeDeskView("gaps")}
                >
                  数据缺口
                </button>
              )}
            </div>
          )}
        </section>
        <section
          ref={entryControls}
          className="entry-chart-controls"
          tabIndex={-1}
          hidden={!visibleTool}
          aria-label={s.sector ? "板块图表工具" : "图表设置与划线"}
        >
          {deskView && <DeskToolHeading view={deskView} close={closePanel} />}
          {readingSector && deskView && (
            <p role="status">正在核对板块{cycleLabel} K…</p>
          )}
          {deskView === "tools" && (
            <StudioMore
              zoom={<StudioZoom {...zoomProps} more />}
              open={changeDeskView}
              stock={stock}
              sector={s.sector}
              actions={deskStockActions}
              group={deskGroup}
              replay={noonMode}
              hasBars={ready}
              example={() => {
                changeDeskView(null);
                setCleanView(null);
                studioController.current?.example();
              }}
            />
          )}
          {deskView === "list" && (
            <StudioList
              group={deskGroup}
              id={instrumentId}
              name={data?.instrument?.name || instrumentId}
            />
          )}
          {inspectedView === "layers" && (
            <DeskChartLayers
              layers={deskLayers}
              onAll={toggleDeskLayers}
              events={s.sector ? undefined : () => changeDeskView("event")}
              indicators={() => changeDeskView("signals")}
            />
          )}
          {inspectedView === "ma" && (
            <div className="desk-tool-stack">
              {maZones ? (
                <>
                  <StudioSwitch
                    label="价托 / 价压"
                    checked={showMaZones}
                    note="显示均线价带、金蜘蛛与首触后五期复核"
                    onChange={toggleMaZones}
                  />
                  {maPanel}
                </>
              ) : (
                <p role="status">
                  {result.loading
                    ? "正在核对价带…"
                    : "当前行情暂无可核验的均线价带。"}
                </p>
              )}
            </div>
          )}
          {inspectedView === "trend" && (
            <StudioTrend
              trend={automaticTrendlines}
              locateConfirmation={locateDeskChartDate}
              layers={deskLayers}
              visible={showAutomaticTrendlines}
              show={(on) => {
                if (on && sectorGroups && showAutomaticTrendlines) {
                  setHiddenTrendItems(new Set());
                  setTrendLayers({
                    main: true,
                    near: true,
                    zones: true,
                    events: true,
                  });
                }
                setAutomaticTrendlineOverride(on);
              }}
              groups={trendLayers}
              groupItems={sectorGroups}
              setGroup={(key, on) => {
                if (on && sectorGroups) {
                  setHiddenTrendItems((old) => {
                    const next = new Set(old);
                    sectorGroups[key].forEach((id) => next.delete(id));
                    return next;
                  });
                  if (!showAutomaticTrendlines) {
                    setTrendLayers({
                      main: false,
                      near: false,
                      zones: false,
                      events: false,
                      [key]: true,
                    });
                    return;
                  }
                }
                setTrendLayer(key, on);
              }}
              old={oldTrendVisible}
              toggleOld={setOldTrendVisible}
              allOld={(visible) =>
                setOldTrendOverrides(
                  new Map(
                    automaticTrendlines.events.map((_, i) => [i, visible]),
                  ),
                )
              }
              locate={(i) => {
                const event = automaticTrendlines.events[i];
                setOldTrendVisible(i, true);
                setSelectedTrendEvent(i);
                locateDeskChartDate(event.date, event.confirmedOn);
              }}
              selected={selectedTrendEvent}
            />
          )}
          {inspectedView === "volume" && (
            <StudioVolume
              value={priceVolume}
              sector={s.sector}
              profile={priceVolumeProfile}
              loading={result.loading}
              switchMode={
                supportsShortVolume
                  ? (v) => {
                      setPriceVolumeChoice(v);
                      setPriceVolumeVisibility({
                        scope: "",
                        overrides: new Map(),
                      });
                    }
                  : undefined
              }
              lines={deskLayers.filter((l) => l.id.startsWith("price-volume:"))}
              toggle={togglePriceVolumeLines}
              actions={
                !noonMode &&
                !frozenMode &&
                stock &&
                data?.instrument?.kind === "stock" &&
                data.instrument.instrument_id === instrumentId ? (
                  <AutomaticPriceAlertSettings
                    key={instrumentId}
                    instrumentId={instrumentId}
                    name={data.instrument.name}
                    onViewAlerts={onViewPriceAlerts}
                    initialOpen={initialChartTool === "automatic-alerts"}
                  />
                ) : undefined
              }
            />
          )}
          {deskView === "draw" && annotations.enabled && !noonMode && (
            <DeskDrawing
              key={instrumentId}
              {...drawingProps}
              period={cycleLabel}
              last={last}
            />
          )}
          {inspectedView === "wave" &&
            (waves ? (
              <DeskWave
                kind={kind}
                available={waveAvailable}
                visible={showWaves}
                setVisible={setWaveVisibilityOverride}
                mode={waveMode}
                changeMode={changeWaveMode}
                candidates={candidates}
                selected={selectedPatterns[0]}
                selectedKey={effectivePatternKey}
                select={setWavePatternKey}
                turns={turns}
                notice={waves.notice}
                locate={(day) => locateDeskChartDate(day)}
                locateStructure={() => {
                  const selected = selectedPatterns[0];
                  if (!selected) return;
                  setWaveVisibilityOverride(true);
                  locateDeskChartDate(selected.end_date, selected.start_date);
                }}
              />
            ) : (
              <div className="desk-tool-stack">
                <p>本期未留存可核验的转折与波浪结构。</p>
              </div>
            ))}
          {inspectedView === "range" && measurement && (
            <DeskMeasure
              dates={measurementDates}
              start={measurement.start}
              end={measurement.end}
              invalid={measurement.invalid}
              stats={rangeStats}
              basis={actualPriceBasis.label}
              unit={data?.volume_unit || ""}
              chooseStart={(day) => {
                setMeasurement({ start: day });
                studioController.current?.locate(day);
              }}
              chooseEnd={(day) => {
                const start = measurement.start;
                if (!start || start === day) return;
                studioController.current?.showRange(start, day);
                measureBetween(start, day);
              }}
              showPlot={() => {
                changeDeskView(null);
                entryStage.current
                  ?.querySelector<HTMLElement>(".studio-plots")
                  ?.focus({ preventScroll: true });
              }}
              restart={() => {
                setMeasurement({});
                studioController.current?.unpin();
                if (window.matchMedia("(max-width: 920px)").matches)
                  changeDeskView(null);
              }}
              close={cancelMeasurement}
            />
          )}
          {inspectedView === "quote" && activeBar && (
            <div className="desk-tool-stack">
              <p>
                鼠标悬停、长按滑动或用方向键逐根查看。点一下固定，再点同一根解除。
              </p>
              <StudioBarDetails scene={s} bar={activeBar} />
            </div>
          )}
          {stock && !noonMode && typeof data?.as_of === "string" && (
            <div hidden={deskView !== "chip"}>
              <StockChipDistribution
                inline
                instrumentId={instrumentId}
                date={data.as_of}
              />
            </div>
          )}
          {inspectedView === "signals" && (
            <div className="desk-tool-stack">
              <StudioSwitch
                label="金叉 / 死叉"
                note="K、D 与 DIF、DEA 的交叉"
                checked={showCrosses}
                onChange={setShowCrosses}
              />
              <StudioSwitch
                label="顶背离 / 底背离"
                note="保留两端日期与确认日期"
                checked={showDivergences}
                onChange={setDivergencesOverride}
              />
              <StudioSwitch
                label="倍量与地量"
                note="相对前期成交量与前 20 期最低量"
                checked={showVolumeMarkers}
                onChange={setVolumeMarkersOverride}
              />
              <StudioIceRecords
                scene={s}
                locate={(day) => {
                  setMainOnly(false);
                  if (!panels.includes("breadth")) togglePanel("breadth");
                  locateDeskChartDate(day);
                }}
              />
              <details>
                <summary>副图口径</summary>
                <p>
                  BOLL 使用
                  {s.sector ? "同周期板块指数点位" : "同周期同复权的开高低收"}
                  ，以 20 周期均线为中轴，上下各两倍总体标准差。KDJ 为
                  9、3、3，MACD 为 12、26、9。指标缺口保留空值。
                </p>
                <p>
                  倍量与前一完整周期相比，地量低于前 20
                  个完整周期的最低量。背离标注以确认日为准。
                </p>
              </details>
              <DeskChartEvidenceList
                key={entryCanvasKey}
                rows={signalRows}
                locate={(day) => locateDeskChartDate(day)}
                empty="当前报价序列没有可定位的确认信号。"
              />
            </div>
          )}
          {deskView === "event" && (
            <div className="desk-tool-stack">
              {stock && (
                <StudioSwitch
                  label="标记涨跌停与板型"
                  checked={showLimits}
                  onChange={setLimitVisibilityOverride}
                />
              )}
              {stock && (
                <details>
                  <summary>基准与策略事件</summary>
                  {eventPicker}
                  {historicalChecksReason && <p>{historicalChecksReason}</p>}
                  {!historyViews.length && !eventBaseline && (
                    <p>本次查看没有绑定可核验的基准及策略事件。</p>
                  )}
                  {historyViews.map(({ event, price, reason, converted }) => (
                    <article className="studio-record" key={event.key}>
                      <strong>
                        {event.label} · {event.match}
                      </strong>
                      <small>
                        {event.date} · 冻结原始
                        {eventPriceNames[event.priceField]}{" "}
                        {num(event.rawPrice)} 元
                      </small>
                      <p>
                        {price == null
                          ? reason
                          : (converted ? "同图前复权 " : "同图未复权 ") +
                            num(price) +
                            " 元"}
                      </p>
                      {bars.some((b) => b.date === event.date) && (
                        <button
                          className="btn small"
                          type="button"
                          onClick={() => locateDeskChartDate(event.date)}
                        >
                          定位事件
                        </button>
                      )}
                    </article>
                  ))}
                </details>
              )}
              <DeskChartEvidenceList
                key={entryCanvasKey}
                rows={[...boardEventRows].reverse()}
                locate={(day) => locateDeskChartDate(day)}
                empty={
                  isIndex
                    ? "个股涨跌停和板型标记仅适用于股票。"
                    : period === "D"
                      ? "当前报价序列没有已核验的板型记录。"
                      : "当前周期内没有可核验的单日板型记录。"
                }
              />
              <p>
                {period !== "D" && "周、月标记汇总对应周期内的原始日线事件。"}
                只列当前图组内已核验的真实来源事件。未留存的日期不能推断为未触板。
              </p>
              {stock && (
                <p>
                  文字放不下时，▲ 涨停、▼ 跌停、◆ 回封、× 炸板、■ 一字、★
                  地天板，沙漏表示周期内多种板型。空心▽只表示跌停参考价。移动十字线或打开本根行情核对。
                </p>
              )}
            </div>
          )}
          {inspectedView === "gaps" && (
            <div className="desk-tool-stack">
              <strong>报价与指标口径</strong>
              <div className="desk-tool-row">
                <span>标的</span>
                <strong>{instrumentId}</strong>
              </div>
              <div className="desk-tool-row">
                <span>观察日</span>
                <strong>{asOf || data?.as_of || "—"}</strong>
              </div>
              <div className="desk-tool-row">
                <span>窗口</span>
                <strong>
                  {completedBars.length} 根{cycleLabel} K
                </strong>
              </div>
              <div className="desk-tool-row">
                <span>价格口径</span>
                <strong>{actualPriceBasis.label}</strong>
              </div>
              <div className="desk-tool-row">
                <span>指标口径</span>
                <strong>
                  {period !== "D"
                    ? "完整周期"
                    : dataEndpoint || indicatorContinuity === "market_sessions"
                      ? "严格交易日"
                      : "报价序列"}
                </strong>
              </div>
              {!s.sector && actualPriceBasis.reason && (
                <p>{actualPriceBasis.reason}</p>
              )}
              {!s.sector &&
                data?.price_basis === "forward_event_affine" &&
                data?.adjustment?.anchor && (
                  <p>复权锚点 {data.adjustment.anchor}</p>
                )}
              {last?.complete === false && (
                <p className="studio-note">
                  {last?.week_closed === false || last?.month_closed === false
                    ? "当前周或月仍未结束。"
                    : "末根报价尚未完整。"}
                </p>
              )}
              {supportsLimits && (
                <p>{limitCoverageText(data?.limit_event_coverage)}</p>
              )}
              {data?.breadth_scope && <p>{data.breadth_scope}</p>}
              {s.sector ? (
                <SectorChartCoverage data={s.data} />
              ) : (
                <>
                  <div className="desk-tool-row">
                    <strong>无报价区间</strong>
                    <small>
                      {Array.isArray(data?.quote_gaps)
                        ? quoteGaps.length + " 段"
                        : "覆盖待核验"}
                    </small>
                  </div>
                  {quoteGaps.map((item, i) => (
                    <article key={i} className="studio-record">
                      <strong>
                        {item.start_date} → {item.end_date}
                      </strong>
                      <small>
                        恢复报价 {item.resume_quote_date || "未知"} · 缺{" "}
                        {item.missing_market_sessions ?? "—"} 个市场交易日
                      </small>
                    </article>
                  ))}
                </>
              )}
              <div className="desk-tool-row">
                <strong>MACD / KDJ 预热与断层</strong>
                <small>
                  {Array.isArray(data?.indicator_gaps)
                    ? indicatorGaps.length + " 段"
                    : "覆盖待核验"}
                </small>
              </div>
              <p>
                MA 按所选根数，BOLL 需 20 根，MACD 与 KDJ 需 35 根。
                {period === "D"
                  ? "报价序列不补停牌或缺失日，严格交易日模式遇缺口重新预热。"
                  : "只统计连续完整" +
                    cycleLabel +
                    "K，缺报价或未复权公司行动会重新预热。形成中的末根仅在核验后预览。"}
                选中断线处，在「本根行情」核对原因。空白不代表零值。
              </p>
              {indicatorGaps.map((item, i) => (
                <article key={i} className="studio-record">
                  <strong>
                    {item.start_date} → {item.end_date || item.start_date}
                  </strong>
                  <small>{item.reason}</small>
                  <small>
                    {item.affected_fields
                      ?.map(chartIndicatorLabel)
                      .filter(Boolean)
                      .join("、")}
                  </small>
                </article>
              ))}
              {stock &&
                !frozenMode &&
                priceBasis === "none" &&
                forwardOption?.available && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setPriceBasis("forward")}
                  >
                    切换本地前复权
                  </button>
                )}
              <p>
                {s.sector
                  ? "按交易日核验，缺报价不补 K 线。形成中周、月仅供观察，不参与确认。"
                  : "不插值，不补造 K 线。日线连续显示仅供浏览。策略、跟踪和回测仍使用严格信号。未完成周期不会作为确认依据。"}
              </p>
              <DataNotes items={chartDataNotes(data?.warnings)} />
            </div>
          )}
          {deskView === "settings" && (
            <div className="desk-tool-stack">
              <div className="desk-tool-row">
                <strong>{kind}偏好</strong>
                <small>{persistent ? "自动保存" : "此会话"}</small>
              </div>
              <p>
                {s.sector
                  ? "板块和市场指数共用均线、副图及辅助标记偏好。滑动读数、适配一屏、金叉与死叉仅本次生效。图层临时显隐不改默认偏好。"
                  : "均线、波浪和副图按图种保存。图层临时显隐、查看范围和读数只影响当前图表。"}
              </p>
              <p>
                净图只在本次看图暂藏分析标注、划线和读数浮窗。均线沿用你的选择，可在下方单独调整。
              </p>
              <strong>主图均线</strong>
              <div className="studio-pills">
                {MA_WINDOWS.map((n) => (
                  <button
                    key={n}
                    data-ma-window={n}
                    type="button"
                    aria-pressed={mas.includes(n)}
                    onClick={() => toggleMA(n)}
                  >
                    <i style={{ background: "var(--ma" + n + ")" }} />
                    MA{n}
                  </button>
                ))}
              </div>
              <strong>副图</strong>
              {CHART_INDICATOR_ORDER.filter(
                (k) => k !== "breadth" || (isIndex && !dataEndpoint),
              ).map((k) => (
                <StudioSwitch
                  key={k}
                  label={studioLabels[k]}
                  checked={chosen.includes(k)}
                  onChange={() => onPane(k)}
                />
              ))}
              <strong>查看方式</strong>
              <StudioSwitch
                label="滑动显示读数"
                note="鼠标悬停，触屏长按滑动"
                checked={hoverReadout}
                onChange={setHoverReadout}
              />
              <StudioSwitch
                label="适配一屏"
                checked={fitPanesToWindow}
                onChange={setFitPanesToWindow}
              />
              {clearSummaryOverride && (
                <StudioSwitch
                  label="默认收起五项摘要"
                  note="关闭则默认展开。顶部按钮只影响本次查看。"
                  checked={preferences.stockSummaryCollapsed}
                  onChange={(value) => {
                    clearSummaryOverride();
                    update({ stockSummaryCollapsed: value });
                  }}
                />
              )}
              <strong>辅助标记</strong>
              {stock && (
                <StudioSwitch
                  label="涨跌停与板型标记"
                  checked={preferences.showLimits}
                  onChange={(value) => {
                    setLimitVisibilityOverride(null);
                    update({ showLimits: value });
                  }}
                />
              )}
              <StudioSwitch
                label="自动趋势线"
                checked={defaultAutomaticTrendlines}
                onChange={(value) => {
                  setAutomaticTrendlineOverride(null);
                  update(
                    isIndex
                      ? { indexShowAutomaticTrendlines: value }
                      : { stockShowAutomaticTrendlines: value },
                  );
                }}
              />
              <StudioSwitch
                label="默认显示全部旧线"
                checked={defaultShowAllTrendHistory}
                onChange={(value) => {
                  setShowAllTrendHistoryOverride(null);
                  setOldTrendOverrides(new Map());
                  update(
                    isIndex
                      ? { indexShowAllTrendHistory: value }
                      : { stockShowAllTrendHistory: value },
                  );
                }}
              />
              <StudioSwitch
                label="波浪结构"
                checked={defaultShowWaves}
                onChange={(value) => {
                  setWaveVisibilityOverride(null);
                  update(
                    isIndex
                      ? { indexShowWaves: value }
                      : { stockShowWaves: value },
                  );
                }}
              />
              <div className="desk-tool-row">
                <span>默认显示范围</span>
                <ChartSelect
                  label="默认波浪结构显示范围"
                  value={defaultWaveMode}
                  onChange={(v) => {
                    setWaveModeOverride(null);
                    setWavePatternKey("latest");
                    update(
                      isIndex
                        ? { indexWaveMode: v as WaveMode }
                        : { stockWaveMode: v as WaveMode },
                    );
                  }}
                  options={[
                    { value: "latest", label: "最新结构" },
                    { value: "turning", label: "仅转折" },
                  ]}
                />
              </div>
              <StudioSwitch
                label="量价参考线"
                checked={showPriceVolumeByDefault}
                onChange={(value) => {
                  setPriceVolumeVisibility({ scope: "", overrides: new Map() });
                  update(
                    isIndex
                      ? { indexShowPriceVolumeLines: value }
                      : { stockShowPriceVolumeLines: value },
                  );
                }}
              />
              <StudioSwitch
                label="金叉与死叉"
                checked={showCrosses}
                onChange={setShowCrosses}
              />
              <StudioSwitch
                label="顶背离与底背离"
                note={s.sector ? "全部图表共用" : undefined}
                checked={preferences.showIndicatorDivergences}
                onChange={(value) => {
                  setDivergencesOverride(null);
                  update({ showIndicatorDivergences: value });
                }}
              />
              <StudioSwitch
                label="倍量与地量"
                checked={defaultShowVolumeMarkers}
                onChange={(value) => {
                  setVolumeMarkersOverride(null);
                  update(
                    isIndex
                      ? { indexShowVolumeMarkers: value }
                      : { stockShowVolumeMarkers: value },
                  );
                }}
              />
              {stock && (
                <>
                  <StudioSwitch
                    label="跟踪图事件基准线"
                    checked={showEventBaseline}
                    onChange={(value) => update({ showEventBaseline: value })}
                  />
                  <div className="desk-tool-row">
                    <span>个股默认价格口径</span>
                    <ChartSelect
                      label="全局个股复权口径"
                      value={
                        noonMode || hasStockPriceBasis
                          ? preferences.stockPriceBasis
                          : "forward"
                      }
                      onChange={(v) =>
                        update({
                          stockPriceBasis: v === "forward" ? "forward" : "none",
                        })
                      }
                      options={[
                        { value: "none", label: "未复权" },
                        { value: "forward", label: "本地前复权" },
                      ]}
                    />
                  </div>
                </>
              )}
              {!persistent && <p>浏览器未允许保存偏好，刷新后可能恢复默认。</p>}
              <div className="desk-layer-actions">
                <button
                  type="button"
                  className="btn small"
                  onClick={resetDeskPreferences}
                >
                  {s.sector ? "恢复板块与指数默认偏好" : "恢复本类默认偏好"}
                </button>
                {!s.sector && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      resetDeskPreferences();
                      reset();
                    }}
                  >
                    恢复全部默认
                  </button>
                )}
                <button
                  type="button"
                  className="btn small primary"
                  onClick={closePanel}
                >
                  完成
                </button>
              </div>
            </div>
          )}
        </section>
        {table && ready && (
          <DeskChartTable
            bars={bars}
            data={data}
            period={period}
            window={windowPct}
            boll={boll}
            showForming={!frozenMode}
            label={
              (data?.instrument?.name || instrumentId) +
              " · " +
              cycleLabel +
              " K"
            }
            basis={actualPriceBasis.label}
            onClose={() => setTable(false)}
            locate={(i) => {
              setTable(false);
              locateDeskChartDate(bars[i].date);
            }}
          />
        )}
      </div>
    );
  }
  const preferenceForm = preferencesOpen && (
    <div className="modal-body chart-preferences-form">
      <p className="muted">
        同类图表共用显示偏好，修改即时生效并自动保存。周期和缩放范围由各张图独立设置。
      </p>
      <fieldset>
        <legend>均线</legend>
        <div className="chart-preferences-mas">
          {MA_WINDOWS.map((n, i) => (
            <ChartToggle
              key={n}
              label={`MA${n}`}
              color={maColors[i]}
              checked={mas.includes(n)}
              onChange={() => toggleMA(n)}
            />
          ))}
        </div>
      </fieldset>
      {deskTools && (
        <fieldset>
          <legend>查看方式</legend>
          <div className="chart-preferences-mas">
            <ChartToggle
              label="滑动显示读数"
              checked={hoverReadout}
              onChange={setHoverReadout}
            />
            <ChartToggle
              label="适配一屏"
              checked={fitPanesToWindow}
              onChange={setFitPanesToWindow}
            />
            <ChartToggle
              label="金叉与死叉"
              checked={showCrosses}
              onChange={setShowCrosses}
            />
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend>副图指标</legend>
        <div className="chart-preferences-mas">
          {CHART_INDICATOR_ORDER.filter(
            (key) => key !== "breadth" || isIndex,
          ).map((key) => (
            <ChartToggle
              key={key}
              label={
                {
                  volume: "成交量",
                  boll: "BOLL 布林带",
                  kdj: "KDJ",
                  macd: "MACD",
                  breadth: "上涨家数",
                }[key]
              }
              color={key === "boll" ? palette.bollMiddle : undefined}
              checked={key === "boll" ? showBoll : panels.includes(key)}
              onChange={() =>
                key === "boll" ? setShowBoll(!showBoll) : togglePanel(key)
              }
            />
          ))}
          <ChartToggle
            label="成交量标记"
            checked={deskTools ? defaultShowVolumeMarkers : showVolumeMarkers}
            onChange={(value) => {
              setVolumeMarkersOverride(null);
              update(
                isIndex
                  ? { indexShowVolumeMarkers: value }
                  : { stockShowVolumeMarkers: value },
              );
            }}
          />
          <ChartToggle
            label="MACD／KDJ 背离标记"
            checked={preferences.showIndicatorDivergences}
            onChange={(value) => {
              setDivergencesOverride(null);
              update({ showIndicatorDivergences: value });
            }}
          />
        </div>
        <p className="muted">
          倍量与前一完整周期相比，地量低于前 20 个完整周期的最低量。
        </p>
      </fieldset>
      <fieldset>
        <legend>参考线与结构</legend>
        <div className="chart-preferences-mas">
          <ChartToggle
            label="默认显示量价参考线"
            checked={showPriceVolumeByDefault}
            onChange={(value) => {
              setPriceVolumeVisibility({
                scope: "",
                overrides: new Map(),
              });
              update(
                isIndex
                  ? { indexShowPriceVolumeLines: value }
                  : { stockShowPriceVolumeLines: value },
              );
            }}
          />
          <ChartToggle
            label="默认显示自动趋势线"
            checked={
              isIndex
                ? preferences.indexShowAutomaticTrendlines
                : preferences.stockShowAutomaticTrendlines
            }
            onChange={(value) =>
              update(
                isIndex
                  ? { indexShowAutomaticTrendlines: value }
                  : { stockShowAutomaticTrendlines: value },
              )
            }
          />
          <ChartToggle
            label="默认显示全部穿线旧线"
            checked={defaultShowAllTrendHistory}
            onChange={(value) =>
              update(
                isIndex
                  ? { indexShowAllTrendHistory: value }
                  : { stockShowAllTrendHistory: value },
              )
            }
          />
          <ChartToggle
            label="默认显示波浪结构"
            checked={defaultShowWaves}
            onChange={(value) => {
              setWaveVisibilityOverride(null);
              update(
                isIndex ? { indexShowWaves: value } : { stockShowWaves: value },
              );
            }}
            color="#b292f0"
          />
          <label>
            默认显示范围
            <ChartSelect
              label="默认波浪结构显示范围"
              value={defaultWaveMode}
              onChange={(value) => {
                setWaveModeOverride(null);
                setWavePatternKey("latest");
                update(
                  isIndex
                    ? { indexWaveMode: value as WaveMode }
                    : { stockWaveMode: value as WaveMode },
                );
              }}
              options={[
                { value: "latest", label: "最新结构" },
                { value: "turning", label: "仅转折" },
              ]}
            />
          </label>
        </div>
        <p className="muted">
          工具栏可临时切换当前图的趋势线与波浪结构。具体结构日期由各张图选择。
        </p>
      </fieldset>
      {(!deskTools || !isIndex) && (
        <fieldset>
          <legend>个股价格与标记</legend>
          <div className="chart-preferences-mas">
            <label>
              个股默认价格口径
              <ChartSelect
                label="全局个股复权口径"
                value={preferences.stockPriceBasis}
                onChange={(value) =>
                  update({
                    stockPriceBasis: value === "forward" ? "forward" : "none",
                  })
                }
                options={[
                  { value: "none", label: "未复权" },
                  { value: "forward", label: "本地前复权" },
                ]}
              />
            </label>
            <ChartToggle
              label="默认显示个股日K涨跌停及日形态标记"
              checked={preferences.showLimits}
              onChange={(value) => {
                setLimitVisibilityOverride(null);
                update({ showLimits: value });
              }}
            />
            <ChartToggle
              label="默认显示跟踪图事件基准线"
              checked={showEventBaseline}
              color="#c79136"
              onChange={(value) => update({ showEventBaseline: value })}
            />
          </div>
          <p className="muted">
            指数使用原始点位。个股的本地前复权证据不足时，图表显示原始价格。
          </p>
        </fieldset>
      )}
      <p className="muted">这些设置只影响图表显示。</p>
      {!persistent && (
        <Warning>
          浏览器未允许保存偏好，当前窗口内仍已同步；刷新后可能恢复默认。
        </Warning>
      )}
    </div>
  );
  return (
    <div
      ref={entryRoot}
      data-desk-tool={deskTools ? deskView || "chart" : undefined}
      data-desk-quote={deskTools ? (showFacts ? "full" : "brief") : undefined}
      data-desk-picking={(deskTools && annotations.drawing) || undefined}
      data-default-window-start={
        entryFocus ? readableWindow.firstDate || undefined : undefined
      }
      data-default-window-sessions={
        entryFocus ? entryWindow.sessions : undefined
      }
      data-wide-plot={widePlot || undefined}
      data-mobile-chart-panel={
        mobileChartPanels ? mobilePanel || "chart" : undefined
      }
      className={"candle-chart" + (entryFocus ? " entry-single-chart" : "")}
    >
      {showStockSummary &&
        !frozenMode &&
        !isIndex &&
        !dataEndpoint &&
        (instrumentKind === "stock" || data?.instrument?.kind === "stock") && (
          <StockLimitSummary
            instrumentId={instrumentId}
            asOf={asOf || data?.as_of}
            showBoardTags={!entryFocus}
            showCloseDate={noonMode}
            onBoardData={onBoardPresentation}
          />
        )}
      {mobileChartPanels && (
        <div
          className="core-chart-panel-switch"
          role="group"
          aria-label="图表辅助面板"
        >
          <button
            className="btn small"
            type="button"
            aria-expanded={mobilePanel === "tools"}
            aria-controls={panelId + "-tools"}
            onClick={() =>
              setMobilePanel(mobilePanel === "tools" ? null : "tools")
            }
          >
            <Settings2 size={14} aria-hidden="true" /> 图表工具与量价
          </button>
          <button
            className="btn small"
            type="button"
            aria-expanded={mobilePanel === "quote"}
            aria-controls={panelId + "-quote"}
            onClick={() =>
              setMobilePanel(mobilePanel === "quote" ? null : "quote")
            }
          >
            <Ruler size={14} aria-hidden="true" /> 行情与测量
          </button>
          <button
            className="link"
            type="button"
            onClick={() => focusEntrySection(entryNotes.current)}
          >
            指标说明
          </button>
        </div>
      )}
      <section
        id={mobileChartPanels ? panelId + "-tools" : undefined}
        ref={entryControls}
        tabIndex={entryFocus ? -1 : undefined}
        className={entryFocus ? "entry-chart-controls" : undefined}
        aria-label={entryFocus ? "图表设置与划线" : undefined}
      >
        <div className="chart-toolbar">
          {(controlledPeriod === undefined || showPeriodControl) && (
            <div
              className="chart-toolbar-group"
              role="group"
              aria-label="K 线周期"
            >
              <div className="segmented">
                {(["D", "W", "M"] as const).map((v) => (
                  <button
                    key={v}
                    className={period === v ? "active" : ""}
                    aria-pressed={period === v}
                    onClick={() => {
                      (onPeriodChange ?? setLocalPeriod)(v);
                      if (entryFocus) setEntryLocateNonce((value) => value + 1);
                    }}
                  >
                    {v === "D" ? "日 K" : v === "W" ? "周 K" : "月 K"}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div
            className="chart-toolbar-group"
            role="group"
            aria-label="常用工具"
          >
            {!deskTools && priceVolumeLines.length > 0 && (
              <ChartToggle
                label="量价参考线"
                checked={priceVolumeLines.some((line) =>
                  visibleLineIds.has(line.id),
                )}
                onChange={togglePriceVolumeLines}
                title="切换当前图的量价参考线，默认显示可在图表偏好中设置"
              />
            )}
            {maZones && (
              <ChartToggle
                label="价托 / 价压"
                title="显示 MA5/10/20 价带、金蜘蛛和首触后五期复核"
                checked={showMaZones}
                color="#148d85"
                onChange={toggleMaZones}
              />
            )}
            {!deskTools && supportsLimits && period === "D" && (
              <ChartToggle
                label="涨跌停标记"
                title="显示已核验收盘涨跌停及地天、一字日形态；同日合并标注，不按涨幅或图上价格猜测"
                checked={showLimits}
                onChange={(value) => update({ showLimits: value })}
              />
            )}
            {(!deskTools || deskView === "trend") &&
              automaticTrendlines.available && (
                <ChartToggle
                  label="自动趋势线"
                  checked={showAutomaticTrendlines}
                  onChange={setAutomaticTrendlineOverride}
                  title={automaticTrendlines.reason}
                />
              )}
            {!deskTools && <ChartAnnotationButton state={annotations} />}
            {!deskTools && waves && (
              <div className="chart-wave-selectors">
                <ChartToggle
                  label="波浪结构"
                  title={waves.notice}
                  checked={showWaves}
                  onChange={setWaveVisibilityOverride}
                  color="#b292f0"
                />
                {showWaves && (
                  <>
                    <ChartSelect
                      label="波浪结构显示范围"
                      value={waveMode}
                      onChange={(value) => changeWaveMode(value as WaveMode)}
                      options={[
                        { value: "latest", label: "最新结构" },
                        { value: "turning", label: "仅转折" },
                      ]}
                    />
                    {waveMode !== "turning" && (
                      <label>
                        结构日期
                        <ChartSelect
                          label="选择波浪结构日期"
                          value={effectivePatternKey}
                          onChange={setWavePatternKey}
                          disabled={!candidates.length}
                          options={[
                            {
                              value: "latest",
                              label: candidates.length
                                ? "最新已识别结构"
                                : "尚未识别",
                            },
                            ...candidates.map((pattern) => ({
                              value: pattern.pattern_id,
                              label: `${pattern.direction === "up" ? "↑" : "↓"} ${pattern.start_date} → ${pattern.end_date}`,
                              description: pattern.has_correction
                                ? "含 ABC 修正"
                                : "五浪候选",
                            })),
                          ]}
                        />
                      </label>
                    )}
                    {waveMode !== "turning" && (
                      <button
                        className="btn small"
                        disabled={!waveWindow}
                        onClick={() => {
                          if (waveWindow)
                            zoomTo(waveWindow.start, waveWindow.end);
                        }}
                        title={
                          waveWindow
                            ? "缩放到选中结构起止，并保留两端边距"
                            : "选择一个已识别结构后可定位"
                        }
                      >
                        <Maximize2 size={12} />
                        定位结构
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          <div
            className="chart-toolbar-group ma-controls"
            role="group"
            aria-label="均线"
          >
            {MA_WINDOWS.map((n, i) => (
              <ChartToggle
                key={n}
                label={`MA${n}`}
                color={maColors[i]}
                checked={mas.includes(n)}
                onChange={() => toggleMA(n)}
                title={
                  last?.["ma" + n] == null
                    ? `MA${n} 需要${n}根连续有效${cycleLabel}K，当前预热不足`
                    : `MA${n} ${num(last["ma" + n])}`
                }
              />
            ))}
          </div>
          {!deskTools && basisControls}
          <div
            className="chart-toolbar-group"
            role="group"
            aria-label="显示设置"
          >
            {!deskTools && (
              <ChartLineControls
                lines={allLineLabels}
                visible={visibleLineLabels}
                open={lineControlsOpen}
                onOpen={setLineControlsOpen}
                onToggle={toggleLine}
                onAll={toggleAllLines}
              />
            )}
            {(!deskTools || deskView === "trend") &&
              automaticTrendlines.available && (
                <details
                  className="chart-auto-trend-layers"
                  open={deskTools || undefined}
                >
                  <summary className="btn small">趋势图层</summary>
                  <div className="chart-auto-trend-layer-menu">
                    {(
                      [
                        ["main", "主线"],
                        ["near", "近端线"],
                        ["zones", "水平区"],
                        ["events", "穿线记录"],
                      ] as const
                    ).map(([key, label]) => (
                      <ChartToggle
                        key={key}
                        label={label}
                        checked={
                          trendLayers[key] &&
                          (!deskTools || showAutomaticTrendlines)
                        }
                        onChange={(value) => {
                          if (deskTools && value && !showAutomaticTrendlines)
                            setAutomaticTrendlineOverride(true);
                          setTrendLayer(key, value);
                        }}
                      />
                    ))}
                  </div>
                </details>
              )}
            {!deskTools && (
              <button
                className="btn small chart-preferences-button"
                title="指数与个股的均线、波浪显示分别保存；修改后自动保存"
                onClick={() => setPreferencesOpen(true)}
              >
                <Settings2 size={13} />
                图表偏好
              </button>
            )}
          </div>
        </div>
        <div className="chart-view-bar">
          {automaticTrendlines.available && (
            <div
              className="chart-auto-trend-key"
              tabIndex={0}
              aria-label="自动趋势线图例"
            >
              <strong className="chart-auto-trend-heading">当前价位</strong>
              {showAutomaticTrendlines &&
                automaticTrendlines.lines
                  .filter((line) => trendLayers[line.scope])
                  .map((line) => (
                    <button
                      type="button"
                      key={line.id}
                      className="chart-auto-trend-key-item"
                      aria-pressed={!hiddenTrendItems.has(line.id)}
                      onClick={() => toggleTrendItem(line.id)}
                      title={`点击显示或隐藏 · ${line.endDate} · ${line.kind === "support" ? "观察回踩能否守住" : "观察反弹能否突破"}`}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: 18,
                          borderTop: `2px ${line.stroke} ${line.color}`,
                        }}
                      />
                      {line.label}
                      <strong>{num(line.endPrice)}</strong>
                    </button>
                  ))}
              {showAutomaticTrendlines &&
                trendLayers.zones &&
                automaticTrendlines.zones.map((zone) => (
                  <button
                    type="button"
                    key={zone.id}
                    className={
                      "chart-auto-trend-key-item" +
                      (deskTools ? " desk-trend-zone" : "")
                    }
                    aria-pressed={!hiddenTrendItems.has(zone.id)}
                    onClick={() => toggleTrendItem(zone.id)}
                    title={`点击显示或隐藏 · ${zone.touches} 次拐点反应`}
                  >
                    <span
                      aria-hidden="true"
                      className="chart-auto-trend-zone-swatch"
                      style={{
                        borderColor: zone.color,
                        backgroundColor: `${zone.color}40`,
                      }}
                    />
                    {zone.label}{" "}
                    <strong>
                      {num(zone.low)}–{num(zone.high)}
                    </strong>
                    {deskTools && (
                      <small>
                        {zone.touches} 次触及 · {zone.startDate} 至{" "}
                        {zone.endDate}
                      </small>
                    )}
                  </button>
                ))}
              {(!showAutomaticTrendlines ||
                (!automaticTrendlines.lines.some(
                  (line) => trendLayers[line.scope],
                ) &&
                  (!trendLayers.zones ||
                    !automaticTrendlines.zones.length))) && (
                <span
                  className="chart-auto-trend-empty"
                  title={automaticTrendlines.reason}
                >
                  {!showAutomaticTrendlines
                    ? "自动趋势线已关闭"
                    : automaticTrendlines.lines.length ||
                        automaticTrendlines.zones.length
                      ? "线与水平区已隐藏"
                      : "暂无可核验线"}
                </span>
              )}
            </div>
          )}
          {showAutomaticTrendlines &&
            trendLayers.events &&
            automaticTrendlines.events.length > 0 && (
              <>
                <details
                  className="chart-trend-history"
                  ref={trendHistoryDisclosure}
                >
                  <summary className="btn small">
                    穿线记录{" "}
                    <span
                      aria-label={`${automaticTrendlines.events.length} 条`}
                    >
                      {automaticTrendlines.events.length}
                    </span>
                  </summary>
                  <div className="chart-trend-history-panel">
                    <div
                      className="chart-auto-trend-events"
                      aria-label="穿线记录"
                    >
                      {automaticTrendlines.events.map((event, index) =>
                        deskTools ? (
                          <article
                            className="chart-auto-trend-event desk-trend-event"
                            key={`${event.date}:${event.line.scope}:${event.line.kind}`}
                            style={
                              selectedTrendEvent === index
                                ? { borderColor: palette.trendFocus }
                                : undefined
                            }
                          >
                            <strong>{event.label}</strong>
                            <span>
                              事件日 {event.date} · 穿线价 {num(event.price)}
                            </span>
                            <span>
                              确认日 {event.confirmedOn || "待核验"} · 原
                              {event.line.label}
                            </span>
                            <div className="desk-trend-event-actions">
                              <button
                                type="button"
                                className="btn small"
                                data-trend-event={index}
                                onClick={() => {
                                  setOldTrendVisible(index, true);
                                  setSelectedTrendEvent(index);
                                  locateDeskChartDate(event.date);
                                  if (
                                    window.matchMedia("(max-width: 920px)")
                                      .matches
                                  )
                                    changeDeskView(null);
                                }}
                              >
                                定位穿线
                              </button>
                              <button
                                type="button"
                                className="btn small"
                                aria-label={`旧线 ${event.date} ${event.line.label}`}
                                aria-pressed={oldTrendVisible(index)}
                                onClick={() => {
                                  const visible = oldTrendVisible(index);
                                  setOldTrendVisible(index, !visible);
                                  if (visible && selectedTrendEvent === index)
                                    setSelectedTrendEvent(null);
                                }}
                              >
                                {oldTrendVisible(index)
                                  ? "隐藏旧线"
                                  : "显示旧线"}
                              </button>
                            </div>
                          </article>
                        ) : (
                          <button
                            type="button"
                            className="chart-auto-trend-event"
                            key={`${event.date}:${event.line.scope}:${event.line.kind}`}
                            data-trend-event={index}
                            aria-pressed={selectedTrendEvent === index}
                            style={
                              selectedTrendEvent === index
                                ? { borderColor: palette.trendFocus }
                                : undefined
                            }
                            onClick={() =>
                              setSelectedTrendEvent(
                                selectedTrendEvent === index ? null : index,
                              )
                            }
                          >
                            <strong
                              style={
                                selectedTrendEvent === index
                                  ? { color: palette.trendFocus }
                                  : undefined
                              }
                            >
                              {index + 1} · {event.label}
                            </strong>
                            <span>
                              {event.date.slice(5)} · 原{event.line.label}{" "}
                              {num(event.price)}
                              {event.confirmedOn &&
                                ` · ${event.confirmedOn.slice(5)} 确认`}
                            </span>
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                </details>
                <ChartToggle
                  label="全部旧线"
                  title="显示或隐藏穿线记录对应的全部旧线"
                  checked={
                    deskTools
                      ? automaticTrendlines.events.every((_, index) =>
                          oldTrendVisible(index),
                        )
                      : showAllTrendHistory
                  }
                  onChange={(value) => {
                    if (deskTools) setOldTrendOverrides(new Map());
                    setShowAllTrendHistoryOverride(value);
                    setSelectedTrendEvent(null);
                  }}
                />
              </>
            )}
          {deskTools &&
            showAutomaticTrendlines &&
            trendLayers.events &&
            !automaticTrendlines.events.length && (
              <p className="desk-tool-explain">当前图没有已确认的穿线记录。</p>
            )}
          {currentIndexCrossing >= 0 && (
            <button
              type="button"
              className="chart-index-crossing"
              data-direction={
                automaticTrendlines.events[currentIndexCrossing].line.kind
              }
              onClick={() => showTrendEvent(currentIndexCrossing)}
            >
              {automaticTrendlines.events[currentIndexCrossing].label}
            </button>
          )}
          {!deskTools && zoomControls}
        </div>
        <ChartPriceVolume
          view={priceVolume}
          pressureZone={automaticTrendlines.zones.find(
            (zone) =>
              zone.kind === "resistance" &&
              priceVolume?.referencePrice != null &&
              zone.endDate === priceVolume.referenceDate &&
              priceVolume.referencePrice < zone.low,
          )}
          onProfileChange={
            supportsShortVolume
              ? (profile) => {
                  setPriceVolumeChoice(profile);
                  setPriceVolumeVisibility({ scope: "", overrides: new Map() });
                }
              : undefined
          }
          visibleIds={visibleLineIds}
          onToggle={toggleLine}
          onToggleAll={deskTools ? togglePriceVolumeLines : undefined}
          actions={
            !frozenMode &&
            !dataEndpoint &&
            !isIndex &&
            (deskTools || period === "D") &&
            data?.instrument?.kind === "stock" &&
            data.instrument.instrument_id === instrumentId ? (
              <AutomaticPriceAlertSettings
                key={instrumentId}
                instrumentId={instrumentId}
                name={data.instrument.name}
                onViewAlerts={onViewPriceAlerts}
                initialOpen={initialChartTool === "automatic-alerts"}
              />
            ) : undefined
          }
        />
        {maPanel}
        <ChartAnnotationPanel {...drawingProps} />
      </section>
      <section
        ref={entryStage}
        tabIndex={entryFocus ? -1 : undefined}
        data-chart-period={entryFocus ? period : undefined}
        data-zoom-start={entryFocus ? zoomWindow.current.start : undefined}
        data-zoom-end={entryFocus ? zoomWindow.current.end : undefined}
        className={entryFocus ? "entry-single-stage" : undefined}
        aria-label={entryFocus ? "K线与全部技术副图" : undefined}
      >
        {deskTools && annotations.drawing && (
          <div className="desk-pick-notice" role="status">
            点价格主图选价{" "}
            <button
              type="button"
              className="link"
              onClick={() => annotations.setDrawing(false)}
            >
              取消取价
            </button>
          </div>
        )}
        {dateControls && <div className="chart-stage-date">{dateControls}</div>}
        {noonMode && noonPreview && (
          <div
            className="ohlc-strip noon-chart-summary"
            role="region"
            aria-label={noonPreview.slot_label ? "盘中快照" : "午间快照"}
          >
            <strong>
              {noonPreview.trade_date} {noonPreview.slot_label || "午间快照"}
            </strong>
            {noonPreview.quote && (
              <span>
                {noonPreview.slot_label ? "盘中" : "午间"}
                {isIndex ? "点位" : "价"}{" "}
                <b>{num(noonPreview.quote.latest_price)}</b>
              </span>
            )}
            {noonCollectionTime(noonPreview) && (
              <span>采集完成 {noonCollectionTime(noonPreview)}</span>
            )}
            <span>
              {period !== "D"
                ? "周K、月K显示观察日前已发布的行情"
                : noonBar
                  ? "末根日 K 为快照临时柱，趋势线基于已发布日 K"
                  : noonPreview.reason ||
                    "前收或价格口径未能核对，快照报价单独显示"}
            </span>
          </div>
        )}
        <div
          id={mobileChartPanels ? panelId + "-quote" : undefined}
          className="candle-hover-summary"
          role="region"
          aria-label="当前K线行情与数据说明"
          tabIndex={0}
          style={{
            height:
              bars.length && !deskTools
                ? chartHoverSummaryHeight(plotWidth, widePlot) -
                  (entryFocus && plotWidth > 0 && plotWidth < 480 ? 24 : 0)
                : undefined,
          }}
        >
          {deskTools && measurement && deskView !== "range" && (
            <div className="desk-range-banner" role="status">
              {rangeStats
                ? `${rangeStats.start} 至 ${rangeStats.end} · ${percent(rangeStats.change.value)}`
                : measurement.invalid
                  ? "请选择两根不同的已完成 K 线。"
                  : measurement.start
                    ? `已选 ${measurement.start}，再点另一根 K 线`
                    : "在主图拖选或点两根完整 K 线"}
              <button
                className="link"
                type="button"
                onClick={() => changeDeskView("range")}
              >
                看明细
              </button>
              <button
                className="link"
                type="button"
                onClick={cancelMeasurement}
              >
                退出测量
              </button>
            </div>
          )}
          {!deskTools && completedBars.length >= 2 && (
            <div className="chart-range-tools">
              <button
                type="button"
                ref={rangeButton}
                className="btn small chart-range-button"
                aria-pressed={!!measurement}
                disabled={annotations.drawing}
                onClick={() =>
                  setMeasurement((current) => (current ? null : {}))
                }
              >
                <Ruler size={13} />
                {measurement ? "退出测量" : "区间测量"}
              </button>
              {measurement && (
                <div
                  className="chart-range-result"
                  role="status"
                  aria-label="区间测量结果"
                >
                  {rangeStats ? (
                    <>
                      <strong>
                        {rangeStats.start} — {rangeStats.end}
                      </strong>
                      <span
                        className={tone(rangeStats.change.value)}
                        title={rangeStats.change.reason}
                      >
                        涨跌幅 <b>{percent(rangeStats.change.value)}</b>
                      </span>
                      <span>
                        最高 {num(rangeStats.high)} · 最低 {num(rangeStats.low)}
                      </span>
                      <span>
                        总量{" "}
                        {compactQuantity(
                          rangeStats.volume,
                          data?.volume_unit || "",
                        )}{" "}
                        · 总额 {amount(rangeStats.turnover)}
                      </span>
                      <span>
                        {rangeStats.count} 根 K 线
                        {rangeStats.sessions != null &&
                          ` · 跨 ${rangeStats.sessions} 个交易日`}
                      </span>
                      <span>{actualPriceBasis.label}</span>
                      {rangeStats.gaps && <span>区间有缺档</span>}
                      {rangeStats.change.value == null && (
                        <span>{rangeStats.change.reason}</span>
                      )}
                      <button
                        type="button"
                        className="btn small chart-range-button"
                        onClick={() => setMeasurement({})}
                      >
                        重选
                      </button>
                    </>
                  ) : measurement.invalid ? (
                    <span>请选择两根不同的已完成 K 线。</span>
                  ) : measurement.start ? (
                    <span>已选 {measurement.start}，再点另一根 K 线</span>
                  ) : (
                    <span>在主图拖选，或点两根 K 线</span>
                  )}
                </div>
              )}
            </div>
          )}
          {deskTools && activeBar && (
            <div className="desk-ohlc-line">
              <time>{activeBar.date}</time>
              {activeBar.noon_provisional && (
                <small>
                  {activeBar.intraday_provisional ? "盘中未收盘" : "午间未收盘"}
                </small>
              )}
              {activeProvisional && (
                <small>本{cycleLabel}形成中 · 指标暂算</small>
              )}
              {period !== "D" &&
                activeBar.complete === false &&
                !activeProvisional && <small>周期未完成或覆盖不足</small>}
              <span>
                开 <b>{num(activeBar.open)}</b>
              </span>
              <span>
                高 <b>{num(activeBar.high)}</b>
              </span>
              <span>
                低 <b>{num(activeBar.low)}</b>
              </span>
              <span>
                {activeBar.noon_provisional ? "现" : "收"}{" "}
                <b>{num(activeBar.close)}</b>
              </span>
              <strong
                className={tone(activeChange.value)}
                title={activeChange.reason}
              >
                {percent(activeChange.value)}
              </strong>
              {data?.price_basis === "forward_event_affine" && (
                <span>原始收盘 {num(activeBar.raw_close)}</span>
              )}
              {MA_WINDOWS.map((n, i) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={mas.includes(n)}
                  onClick={() => toggleMA(n)}
                  title={
                    n +
                    " 根" +
                    cycleLabel +
                    "K均线" +
                    (activeBar["ma" + n] == null ? " · 预热不足" : "")
                  }
                >
                  <i style={{ background: maColors[i] }} />
                  MA{n}
                  {mas.includes(n) && <span> {num(activeBar["ma" + n])}</span>}
                </button>
              ))}
              {heldReadout && (
                <button type="button" onClick={() => setHeldReadout(null)}>
                  解除固定读数
                </button>
              )}
              <button
                type="button"
                aria-expanded={showFacts}
                onClick={() => setShowFacts(!showFacts)}
              >
                {showFacts ? "收起本根" : "本根详情"}
              </button>
            </div>
          )}
          {activeBar && (
            <div className="ohlc-strip">
              <span>
                {activeBar.date}
                {snapshotPeriod && " · " + snapshotPeriod + "未收盘"}
              </span>
              {activeProvisional && (
                <span
                  className="entry-provisional-period"
                  title="按截至观察日的已发布日 K 计算，随本周期行情更新"
                >
                  本{cycleLabel}形成中 · 指标暂算
                </span>
              )}
              {!activeBar.noon_provisional && (
                <span title={activeSessionDistance.reason}>
                  {activeSessionDistance.label}
                </span>
              )}
              <span>
                开 <b>{num(activeBar.open)}</b>
              </span>
              <span>
                高 <b>{num(activeBar.high)}</b>{" "}
                <small
                  className={tone(activeExtremes.high.value)}
                  title={activeExtremes.high.reason}
                >
                  （最高 {percent(activeExtremes.high.value)}
                  {activeExtremes.high.value == null ? " · 待核验" : ""}）
                </small>
              </span>
              <span>
                低 <b>{num(activeBar.low)}</b>{" "}
                <small
                  className={tone(activeExtremes.low.value)}
                  title={activeExtremes.low.reason}
                >
                  （最低 {percent(activeExtremes.low.value)}
                  {activeExtremes.low.value == null ? " · 待核验" : ""}）
                </small>
              </span>
              <span>
                {snapshotPeriod ? snapshotPeriod + "价" : "收"}{" "}
                <b className={tone(activeBar.close - activeBar.open)}>
                  {num(activeBar.close)}
                </b>
              </span>
              <span>
                成交额 <b>{amount(activeBar.amount)}</b>
              </span>
              <span title={activeChange.reason}>
                {activeChange.label}{" "}
                <b className={tone(activeChange.value)}>
                  {percent(activeChange.value)}
                </b>
                {activeChange.value == null && (
                  <small className="muted">（待核验）</small>
                )}
              </span>
              {data?.price_basis === "forward_event_affine" &&
                activeBar.raw_close != null && (
                  <span>
                    原始收盘 <b>{num(activeBar.raw_close)}</b>
                  </span>
                )}
              {!activeBar.noon_provisional && (
                <span title={activeSinceReturn.reason}>
                  至{activeSinceReturn.end || "观察日"}涨跌幅{" "}
                  <b className={tone(activeSinceReturn.value)}>
                    {percent(activeSinceReturn.value)}
                  </b>
                  {activeSinceReturn.value == null && (
                    <small className="muted">（待核验）</small>
                  )}
                </span>
              )}
              <span className="muted">
                {period !== "D" && activeBar.complete === false
                  ? (period === "M"
                      ? activeBar.monthly_quote_coverage_complete
                      : activeBar.weekly_quote_coverage_complete) === false
                    ? `${cycleLabel}内报价不完整`
                    : (period === "M"
                          ? activeBar.month_closed
                          : activeBar.week_closed) === false
                      ? activeProvisional
                        ? ""
                        : `本${cycleLabel}形成中`
                      : `${cycleLabel}K未完整`
                  : ""}
              </span>
              {supportsLimits && !activeBar.noon_provisional && (
                <LimitStatus bar={activeBar} period={period} />
              )}
              {supportsLimits && (
                <PatternStatus bar={activeBar} period={period} />
              )}
            </div>
          )}
          {data?.indicator_continuity_notice && (
            <div className="source-line chart-continuity-note">
              {data.indicator_continuity_notice}
            </div>
          )}
          {!snapshotPeriod && activeMAState.missing.length > 0 && (
            <div className="source-line" title={activeMAState.reason}>
              {activeBar?.date} ·{" "}
              {activeMAState.missing.map(chartIndicatorLabel).join("、")}{" "}
              {activeMAState.label} · {activeMAState.reason}
            </div>
          )}
        </div>
        {!frozenMode && result.loading ? (
          <div
            style={controlledPeriod ? { minHeight: actualHeight } : undefined}
          >
            <Loading />
          </div>
        ) : !frozenMode && result.error ? (
          <ErrorBox message={result.error} retry={result.reload} />
        ) : !bars.length ? (
          <Empty
            title={frozenMode ? "报告中没有留存该周期K线" : "该区间暂无K线"}
            description={
              frozenMode
                ? "本图仅读取报告冻结数据，不回退到当前行情；所需周期与预热不足时保留缺口。"
                : "请先初始化行情，或选择有覆盖的日期。"
            }
          />
        ) : (
          <div
            ref={plotRoot}
            tabIndex={deskTools ? 0 : undefined}
            aria-label={deskTools ? "K 线主图，方向键读取报价" : undefined}
            className={`candle-plot${entryFocus ? " candle-plot-touch-pan" : ""}${annotations.drawing || rangePicking ? " drawing-line" : ""}`}
            onKeyDown={
              deskTools
                ? (event) => {
                    if (
                      event.target !== event.currentTarget ||
                      rangePicking ||
                      annotations.drawing ||
                      event.ctrlKey ||
                      event.metaKey ||
                      event.altKey
                    )
                      return;
                    if (event.key.toLowerCase() === "i") {
                      event.preventDefault();
                      setShowFacts(true);
                      focusEntrySection(entryStage.current);
                      return;
                    }
                    const edge = bars.length - 1;
                    const start = Math.round(
                      (zoomWindow.current.start / 100) * edge,
                    );
                    const end = Math.round(
                      (zoomWindow.current.end / 100) * edge,
                    );
                    const current = bars.findIndex(
                      (bar) => bar.date === activeBar?.date,
                    );
                    const target =
                      event.key === "Home"
                        ? start
                        : event.key === "End"
                          ? end
                          : event.key === "ArrowLeft"
                            ? Math.max(start, Math.min(end, current - 1))
                            : event.key === "ArrowRight"
                              ? Math.max(start, Math.min(end, current + 1))
                              : null;
                    if (target == null || !bars[target]) return;
                    event.preventDefault();
                    setHeldReadout(null);
                    setActiveDate(bars[target].date);
                    instance.current?.dispatchAction({
                      type: "showTip",
                      seriesIndex: 0,
                      dataIndex: target,
                    });
                  }
                : undefined
            }
            onTouchStartCapture={
              entryFocus
                ? (event) => {
                    touchChartPan.current = null;
                    const touch = event.touches[0];
                    if (
                      event.touches.length !== 1 ||
                      rangePicking ||
                      annotations.drawing ||
                      !(event.target instanceof HTMLCanvasElement)
                    )
                      return;
                    const plot = event.currentTarget.getBoundingClientRect();
                    if (
                      touch.clientX < plot.left + plotLeft ||
                      touch.clientX > plot.right - plotRight ||
                      touch.clientY >= plot.top + actualHeight - 38
                    )
                      return;
                    touchChartPan.current = {
                      x: touch.clientX,
                      y: touch.clientY,
                      ...zoomWindow.current,
                      startedAt: performance.now(),
                      mode: null,
                    };
                  }
                : undefined
            }
            onTouchMoveCapture={
              entryFocus
                ? (event) => {
                    const drag = touchChartPan.current;
                    if (!drag || event.touches.length !== 1) return;
                    const touch = event.touches[0];
                    const dx = touch.clientX - drag.x;
                    const dy = touch.clientY - drag.y;
                    if (!drag.mode) {
                      if (
                        deskTools &&
                        hoverReadout &&
                        performance.now() - drag.startedAt >= 300
                      ) {
                        drag.mode = "read";
                      } else {
                        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
                        if (Math.abs(dy) >= Math.abs(dx)) {
                          touchChartPan.current = null;
                          return;
                        }
                        drag.mode = "pan";
                      }
                    }
                    if (drag.mode === "read") {
                      event.stopPropagation();
                      const chart = instance.current;
                      const frame = chart?.getDom().getBoundingClientRect();
                      if (frame)
                        chart?.dispatchAction({
                          type: "updateAxisPointer",
                          x: touch.clientX - frame.left,
                          y: touch.clientY - frame.top,
                        });
                      return;
                    }
                    event.stopPropagation();
                    const width = drag.end - drag.start;
                    const plotWidth = Math.max(
                      1,
                      event.currentTarget.clientWidth - plotLeft - plotRight,
                    );
                    const start = Math.max(
                      0,
                      Math.min(
                        100 - width,
                        drag.start - (dx * width) / plotWidth,
                      ),
                    );
                    zoomTo(start, start + width);
                  }
                : undefined
            }
            onTouchEndCapture={() => {
              touchChartPan.current = null;
            }}
            onTouchCancelCapture={() => {
              touchChartPan.current = null;
            }}
            onWheelCapture={
              entryFocus
                ? (event) => {
                    if (deskTools && event.shiftKey && !event.ctrlKey) {
                      event.stopPropagation();
                      const { start, end } = zoomWindow.current;
                      const width = end - start;
                      const direction = Math.sign(event.deltaY || event.deltaX);
                      const moved = Math.min(
                        100 - width,
                        Math.max(
                          0,
                          start + direction * Math.max(1, width / 12),
                        ),
                      );
                      zoomTo(moved, moved + width);
                      return;
                    }
                    // ECharts stops native canvas wheel events before exposing
                    // modifier filtering, so plain scrolling must bypass it.
                    if (!event.ctrlKey) event.stopPropagation();
                  }
                : undefined
            }
          >
            <EChart
              key={entryFocus ? entryCanvasKey : undefined}
              option={option}
              height={actualHeight}
              onReady={(c) => {
                instance.current = c;
                setRailChart(c);
                if (entryFocus) {
                  setEntryCanvasReadyKey(entryCanvasKey);
                }
                const grid = { gridIndex: 0 };
                const barAtPoint = (point: number[]) => {
                  if (!c.containPixel(grid, point)) return undefined;
                  const axes = c.convertFromPixel(grid, point);
                  if (!Array.isArray(axes)) return undefined;
                  return typeof axes[0] === "number"
                    ? latestBars.current[axes[0]]
                    : latestBars.current.find((bar) => bar.date === axes[0]);
                };
                let dragStart: number[] | null = null;
                c.getZr().on("mousedown", (event) => {
                  const point = [event.offsetX, event.offsetY];
                  dragStart =
                    rangePicker.current && c.containPixel(grid, point)
                      ? point
                      : null;
                  if (dragStart)
                    (rangeButton.current || entryStage.current)?.focus({
                      preventScroll: true,
                    });
                });
                c.getZr().on("mousemove", (event) => {
                  const preview = rangePreview.current;
                  if (!dragStart || !rangePicker.current || !preview) return;
                  const point = [event.offsetX, event.offsetY];
                  if (!c.containPixel(grid, point)) return;
                  const width = Math.abs(point[0] - dragStart[0]);
                  if (width <= 5) {
                    preview.hidden = true;
                    return;
                  }
                  preview.style.left = `${Math.min(point[0], dragStart[0])}px`;
                  preview.style.width = `${width}px`;
                  preview.hidden = false;
                });
                c.getZr().on("mouseup", (event) => {
                  const start = dragStart;
                  dragStart = null;
                  if (rangePreview.current) rangePreview.current.hidden = true;
                  const picker = rangePicker.current;
                  if (
                    !start ||
                    !picker ||
                    Math.abs(event.offsetX - start[0]) <= 5
                  )
                    return;
                  const first = barAtPoint(start);
                  const last = barAtPoint([event.offsetX, event.offsetY]);
                  if (!first || !last) return;
                  if (
                    first.date === last.date ||
                    !rangeEndpoint(first, picker.period) ||
                    !rangeEndpoint(last, picker.period)
                  ) {
                    setMeasurement({ start: picker.from, invalid: true });
                    return;
                  }
                  measureBetween(first.date, last.date);
                });
                c.getZr().on("globalout", () => {
                  dragStart = null;
                  if (rangePreview.current) rangePreview.current.hidden = true;
                });
                c.getZr().on("click", (event: any) => {
                  const pick = annotationPick.current;
                  const point = [event.offsetX, event.offsetY];
                  if (!c.containPixel(grid, point)) return;
                  if (pick) {
                    const value = c.convertFromPixel(grid, point);
                    if (Array.isArray(value)) pick(value[1]);
                    return;
                  }
                  const picker = rangePicker.current;
                  if (picker) {
                    const bar = barAtPoint(point);
                    if (
                      !bar ||
                      bar.date === picker.from ||
                      !rangeEndpoint(bar, picker.period)
                    ) {
                      setMeasurement({ start: picker.from, invalid: true });
                    } else if (picker.from) {
                      measureBetween(picker.from, bar.date);
                    } else {
                      setMeasurement({ start: bar.date });
                    }
                    return;
                  }
                  let nearest = -1;
                  let limit = 13;
                  for (const [
                    index,
                    marker,
                  ] of trendMarkers.current.entries()) {
                    const position = c.convertToPixel(grid, [
                      marker.date,
                      marker.price,
                    ]);
                    if (
                      !Array.isArray(position) ||
                      !c.containPixel(grid, position)
                    )
                      continue;
                    const distance = Math.hypot(
                      point[0] - position[0],
                      point[1] - position[1],
                    );
                    if (distance < limit) {
                      nearest = index;
                      limit = distance;
                    }
                  }
                  if (nearest !== -1) openTrendEvent.current(nearest);
                  else if (deskTools) {
                    const bar = barAtPoint(point);
                    if (bar) {
                      if (readoutPin.current) setHeldReadout(null);
                      else {
                        setActiveDate(bar.date);
                        setHeldReadout(bar.date);
                      }
                    }
                  }
                });
                c.on("datazoom", () => {
                  userZoomed.current = true;
                  const current = (c.getOption().dataZoom as any[])?.[0];
                  if (current)
                    zoomWindow.current = {
                      start: current.start ?? 0,
                      end: current.end ?? 100,
                    };
                  if (current)
                    c.setOption(
                      {
                        yAxis: [
                          candlePriceAxis(
                            latestBars.current,
                            zoomWindow.current,
                          ),
                        ],
                      },
                      { silent: true },
                    );
                  if (entryFocus && entryStage.current && current) {
                    entryStage.current.dataset.zoomStart = String(
                      zoomWindow.current.start,
                    );
                    entryStage.current.dataset.zoomEnd = String(
                      zoomWindow.current.end,
                    );
                  }
                });
                c.on("updateAxisPointer", (event: any) => {
                  if (readoutPin.current) return;
                  const axis = event.axesInfo?.find(
                    (item: any) => item.axisDim === "x",
                  );
                  if (!axis) return;
                  const record =
                    typeof axis.value === "number"
                      ? latestBars.current[axis.value]
                      : latestBars.current.find(
                          (bar) => bar.date === axis.value,
                        ) || latestBars.current[Number(axis.value)];
                  if (record) setActiveDate(record.date);
                });
              }}
            />
            {rangePicking && (
              <div
                ref={rangePreview}
                className="chart-range-preview"
                style={{ height: mainHeight }}
                hidden
              />
            )}
            <ChartLineRail
              key={lineScope}
              chart={railChart}
              lines={visibleLineLabels}
              top={24}
              height={mainHeight}
              width={lineRailWidth}
              onMore={() => {
                if (mobileChartPanels) setMobilePanel("tools");
                if (deskTools) changeDeskView("layers");
                setLineControlsOpen(true);
              }}
            />
            {chosen.map((key, i) => (
              <div
                key={key}
                className={`candle-pane-value${key === "boll" ? " candle-pane-boll" : ""}`}
                style={{
                  top: paneTops[i] - 18,
                  left: plotLeft + 2,
                  right: entryFocus ? 16 : plotRight,
                }}
                aria-label={key + "副图当前值"}
              >
                <strong>
                  {
                    (
                      {
                        boll: "BOLL",
                        volume: "成交量",
                        macd: "MACD",
                        kdj: "KDJ",
                        breadth:
                          period === "D"
                            ? "沪深样本上涨家数"
                            : "周期末沪深样本上涨家数",
                      } as Record<string, string>
                    )[key]
                  }
                  {key === "boll" || key === "kdj" || key === "macd" ? (
                    <span className="candle-pane-params">
                      {key === "boll"
                        ? " 20 · 2"
                        : key === "kdj"
                          ? " 9 · 3 · 3"
                          : " 12 · 26 · 9"}
                    </span>
                  ) : null}
                </strong>
                {key === "boll" && (
                  <>
                    <span className="candle-boll-close">
                      {snapshotPeriod ? snapshotPeriod + "价" : "收"}{" "}
                      {num(activeBar?.close)}
                    </span>
                    <span style={{ color: palette.bollUpper }}>
                      上轨 {num(activeBoll?.upper)}
                    </span>
                    <span style={{ color: palette.bollMiddle }}>
                      中轨 {num(activeBoll?.middle)}
                    </span>
                    <span style={{ color: palette.bollLower }}>
                      下轨 {num(activeBoll?.lower)}
                    </span>
                    {activeBoll?.middle == null && (
                      <span
                        className="candle-pane-reason"
                        title={activeBoll?.reason}
                      >
                        {snapshotPeriod
                          ? "临时柱不计指标"
                          : activeBoll?.reason || "BOLL预热依据待核验"}
                      </span>
                    )}
                  </>
                )}
                {key === "volume" && (
                  <>
                    <span>
                      量{" "}
                      <b>
                        {compactQuantity(
                          valueAt("volume"),
                          data?.volume_unit || "股",
                        )}
                      </b>
                    </span>
                    <span>
                      额 <b>{amount(valueAt("amount"))}</b>
                    </span>
                  </>
                )}
                {key === "macd" && (
                  <>
                    <span style={{ color: palette.oscillatorFirst }}>
                      DIF {num(valueAt("macd_dif"))}{" "}
                      <small>{axisPosition(valueAt("macd_dif"), 0)}</small>
                    </span>
                    <span style={{ color: palette.oscillatorSecond }}>
                      DEA {num(valueAt("macd_dea"))}{" "}
                      <small>{axisPosition(valueAt("macd_dea"), 0)}</small>
                    </span>
                    <span className={tone(valueAt("macd_hist"))}>
                      MACD {num(valueAt("macd_hist"))}
                    </span>
                  </>
                )}
                {key === "kdj" && (
                  <>
                    <span style={{ color: palette.oscillatorFirst }}>
                      K {num(valueAt("kdj_k"))}{" "}
                      <small>{axisPosition(valueAt("kdj_k"), 50)}</small>
                    </span>
                    <span style={{ color: palette.oscillatorSecond }}>
                      D {num(valueAt("kdj_d"))}{" "}
                      <small>{axisPosition(valueAt("kdj_d"), 50)}</small>
                    </span>
                    {typeof valueAt("kdj_k") === "number" &&
                      (valueAt("kdj_k") >= 80 || valueAt("kdj_k") <= 20) && (
                        <span className="candle-oscillator-state">
                          {valueAt("kdj_k") >= 80
                            ? "K 超买区 ≥80"
                            : "K 超卖区 ≤20"}
                        </span>
                      )}
                  </>
                )}
                {key === "breadth" && (
                  <span className="up">
                    上涨 {num(valueAt("advancers"), 0)} 家
                  </span>
                )}
                {(key === "macd" || key === "kdj") &&
                  (() => {
                    const state = chartIndicatorAvailability(
                      activeBar,
                      key === "macd"
                        ? ["macd_dif", "macd_dea", "macd_hist"]
                        : ["kdj_k", "kdj_d"],
                      period,
                    );
                    return state.missing.length > 0 ? (
                      <span className="muted" title={state.reason}>
                        {snapshotPeriod ? "临时柱不计指标" : state.label}
                      </span>
                    ) : null;
                  })()}
                <time>{activeBar?.date}</time>
              </div>
            ))}
          </div>
        )}
      </section>
      <div
        ref={entryNotes}
        tabIndex={entryFocus ? -1 : undefined}
        className={entryFocus ? "entry-chart-notes" : undefined}
      >
        <div className="chart-bottom">
          <div className="indicator-controls">
            {CHART_INDICATOR_ORDER.filter(
              (key) => key !== "breadth" || broad,
            ).map((key) => (
              <ChartToggle
                key={key}
                label={
                  {
                    volume: "成交量",
                    boll: "BOLL",
                    kdj: "KDJ",
                    macd: "MACD",
                    breadth: "上涨家数",
                  }[key]
                }
                title={
                  key === "boll"
                    ? "独立副图K线与布林带 · 20周期 · 2倍标准差"
                    : undefined
                }
                color={key === "boll" ? palette.bollMiddle : undefined}
                checked={key === "boll" ? showBoll : panels.includes(key)}
                onChange={() =>
                  key === "boll" ? setShowBoll(!showBoll) : togglePanel(key)
                }
              />
            ))}
          </div>
          {deskTools && (
            <div className="desk-canvas-links">
              <button
                type="button"
                onClick={() => {
                  setShowFacts(true);
                  focusEntrySection(entryStage.current);
                }}
              >
                本根行情
              </button>
              <button
                type="button"
                onClick={() => {
                  const gaps =
                    entryNotes.current?.querySelector<HTMLDetailsElement>(
                      ".chart-gap-explanation",
                    );
                  if (gaps) gaps.open = true;
                  focusEntrySection(gaps || entryNotes.current);
                }}
              >
                {data?.indicator_gaps?.length || data?.quote_gaps?.length
                  ? "预热与缺口"
                  : "指标说明"}
              </button>
              <button
                type="button"
                disabled={!bars.length}
                onClick={() => setTable(true)}
              >
                数据表
              </button>
            </div>
          )}
          <span>
            {entryWindow.label}
            {readableWindow.widthAdapted
              ? ` · 依绘图区宽度初始收窄至${readableWindow.visibleBars}根`
              : ""}{" "}
            ·{" "}
            {entryFocus
              ? "滚轮滚动页面 · Ctrl + 滚轮 / 双指缩放"
              : "滚轮 / 双指缩放"}
            · 拖拽平移 · 联动十字线
          </span>
        </div>
        {(!!historyViews.length || historicalChecksReason) && (
          <div className="chart-history-events" aria-label="策略历史事件参照">
            <strong>历史事件 · 实际规则绑定</strong>
            {historicalChecksReason && (
              <span className="unavailable">{historicalChecksReason}</span>
            )}
            {historyViews.map((view) => (
              <div
                key={view.event.key}
                className={view.price == null ? "unavailable" : ""}
              >
                <span>
                  {view.event.label} · {view.event.match} · {view.event.date}
                </span>
                <span>
                  冻结原始{eventPriceNames[view.event.priceField]}{" "}
                  {num(view.event.rawPrice)} 元
                </span>
                <span>
                  {view.price == null
                    ? view.reason
                    : `${view.converted ? "同图前复权" : "同图未复权"} ${num(view.price)} 元 · ${visibleLineIds.has(`history:${view.event.key}:${view.event.date}`) ? "事件日与横线已显示" : "标记已隐藏"}`}
                </span>
                {view.price != null && (
                  <button
                    className="btn small"
                    onClick={() => {
                      const index = bars.findIndex(
                        (bar) => bar.date === view.slot,
                      );
                      if (index >= 0) {
                        zoomTo(
                          Math.max(
                            0,
                            ((index - 5) / Math.max(1, bars.length - 1)) * 100,
                          ),
                          100,
                        );
                        setActiveDate(view.slot);
                      }
                    }}
                  >
                    定位事件
                  </button>
                )}
              </div>
            ))}
            <small>
              历史条件的事件价与入池/自选基准分别保存；仅作规则参照，非成交价。
              {period !== "D"
                ? "周/月K标在事件所属周期，具体事件日期仍按日K。"
                : ""}
            </small>
          </div>
        )}
        {!isIndex && eventBaseline && (
          <div
            className={`chart-baseline-note${baselineView.price == null ? " unavailable" : ""}`}
            title={baselineView.reason}
          >
            <strong>{baselineLabel}</strong>
            <span>
              {eventBaseline.date} · 冻结原始收盘 {num(eventBaseline.rawClose)}{" "}
              元
            </span>
            {baselineView.price != null ? (
              <span>
                {baselineView.converted
                  ? `同图前复权 ${num(baselineView.price)} 元 · 锚定日 ${baselineView.anchor}`
                  : "同图未复权价"}{" "}
                ·{" "}
                {visibleLineLabels.some((line) => line.group === "baseline")
                  ? "横线已显示"
                  : "横线已隐藏"}
              </span>
            ) : (
              <span>{baselineView.reason}</span>
            )}
            <span>入池参照，非成交买价</span>
          </div>
        )}
        {supportsLimits && (
          <div className="chart-limit-legend">
            {period === "D" ? (
              <>
                <span className="up">▼ 收盘涨停</span>
                <span className="down">▲ 收盘跌停</span>
                <span className="chart-limit-reference">
                  ○ 跌? · {LIMIT_DOWN_REFERENCE_LABEL}
                </span>
                <span className="chart-broken-legend">◆ 炸板</span>
                <span className="up">▼ 回封</span>
                <span>同日形态合并标注：地天 / 一字涨 / 一字跌</span>
                <span>{showLimits ? "标记已显示" : "标记已隐藏"}</span>
              </>
            ) : (
              <span>
                {cycleLabel}K仅汇总{cycleLabel}内具体交易日事件，不将整根
                {cycleLabel}K称为涨跌停。
              </span>
            )}
            <span>{limitCoverageText(data?.limit_event_coverage)}</span>
            <span>
              涨跌停按收盘池核验；炸板、回封按同日来源证据另行标记，盘中状态不代表收盘。
            </span>
            <span>
              形态只用原始日K与来源证据；无标记不等于未涨跌停或没有形态。
            </span>
          </div>
        )}
        {data && (
          <div className="source-line">
            {data.price_basis === "none"
              ? "未复权"
              : ["forward", "forward_event_affine"].includes(data.price_basis)
                ? "本地前复权"
                : data.price_basis || "价格口径待核验"}{" "}
            · {completedBars.length} 根{cycleLabel}K
            {noonBar
              ? noonBar.intraday_provisional
                ? " + 1 根盘中临时柱"
                : " + 1 根午间临时柱"
              : ""}{" "}
            ·{" "}
            {broad
              ? (data.breadth_scope || "上涨家数：沪深已留存可比样本") + " · "
              : ""}
            量：{data.volume_unit || "以源字段为准"} · 额：人民币元 ·{" "}
            {asOf ? "截止 " + asOf : "当前已发布行情"}
          </div>
        )}
        {period === "M" && bars.length > 0 && bars.length < 35 && (
          <div className="source-line">
            当前仅展示已留存的 {bars.length} 根月K；MACD / KDJ
            需要35根连续可比月K，未满足时保持未知，均线按各自月数预热。此处不代表初始化历史已完整。
          </div>
        )}
        {data?.adjustment && priceBasis === "forward" && (
          <div className="source-line">
            前复权模型 {data.adjustment.version || "公司行动仿射换算"} · 锚定日{" "}
            {data.adjustment.anchor || data.as_of || asOf || "待核验"} ·
            {data.price_basis === "none"
              ? "未通过复权校验，本图保留未复权价格"
              : "仅使用已核验公司行动，策略与回测口径独立"}
          </div>
        )}
        {!isIndex &&
          priceBasis === "none" &&
          forwardOption?.available === false && (
            <div className="source-line">
              本地前复权：{forwardOption.reason || "复权材料尚未通过校验"}
            </div>
          )}
        {waves && showWaves && (
          <div className="chart-wave-summary">
            {waveMode === "turning" ? (
              <p>
                {turns.length
                  ? `仅展示${turns.length}个已确认高低点，不为普通转折添加浪号。`
                  : "当前区间暂无已确认转折。"}
              </p>
            ) : selectedPatterns.length ? (
              <div className="chart-wave-patterns">
                {selectedPatterns.map((pattern) => (
                  <div
                    key={pattern.pattern_id}
                    className={
                      "chart-wave-pattern direction-" + pattern.direction
                    }
                  >
                    <strong>
                      {pattern.direction === "up" ? "↑" : "↓"} {pattern.label}
                      {pattern.has_correction ? " + ABC候选" : ""}
                    </strong>
                    <span>
                      {pattern.start_date} → {pattern.end_date}
                    </span>
                    <span>确认于 {pattern.confirmed_at}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p>尚未识别五浪候选。切换“仅转折”可查看已确认高低点。</p>
            )}
            <details>
              <summary>候选口径与规则</summary>
              <div>
                <p>
                  {waves.notice ||
                    "仅检验转折价格骨架，非确定艾略特数浪或买卖点。"}
                </p>
                <p>
                  转折需后续 {waves.confirmation_bars ?? 2} 根{cycleLabel}
                  K确认，未确认末端不连线。向上和向下推进均使用1—5，ABC仅接在对应五浪之后。
                </p>
                {selectedPatterns.map((pattern) => (
                  <p key={pattern.pattern_id}>
                    <strong>
                      {pattern.start_date} ·{" "}
                      {pattern.direction === "up" ? "↑" : "↓"}
                    </strong>{" "}
                    {pattern.rules.join("；")}。{pattern.scope}
                  </p>
                ))}
              </div>
            </details>
          </div>
        )}
        {!isIndex &&
          priceBasis === "none" &&
          forwardOption?.available &&
          data?.indicator_gaps?.some((item: Row) =>
            /公司行动|除权/.test(item.reason || ""),
          ) && (
            <div className="chart-gap-repair">
              <span>
                当前未复权，公司行动后指标需重新预热。已核验事件可用本地前复权研究；无报价区间仍独立披露，不补造K线。
              </span>
              <button
                className="btn small"
                onClick={() => setPriceBasis("forward")}
              >
                切换本地前复权
              </button>
            </div>
          )}
        {data && data.indicator_gaps?.length > 0 && (
          <details className="chart-gap-explanation">
            <summary>指标断层说明 · {data.indicator_gaps.length} 段</summary>
            <ul>
              {data.indicator_gaps.map((item: Row, index: number) => (
                <li key={index}>
                  {item.start_date}
                  {item.end_date && item.end_date !== item.start_date
                    ? " ～ " + item.end_date
                    : ""}
                  ：{item.reason}{" "}
                  {item.affected_fields
                    ?.map(chartIndicatorLabel)
                    .filter(Boolean).length
                    ? "（" +
                      item.affected_fields
                        .map(chartIndicatorLabel)
                        .filter(Boolean)
                        .join("、") +
                      "）"
                    : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
        {data && data.quote_gaps?.length > 0 && (
          <details className="chart-gap-explanation">
            <summary>
              无报价区间 ·{" "}
              {data.quote_gaps.reduce(
                (sum: number, gap: Row) => sum + gap.missing_market_sessions,
                0,
              )}{" "}
              个市场交易日 · 停牌或缺数需独立核验
            </summary>
            <ul>
              {data.quote_gaps.map((gap: Row, index: number) => (
                <li key={index}>
                  {gap.start_date} ～ {gap.end_date}：
                  {gap.missing_market_sessions} 个市场交易日无报价；前一报价{" "}
                  {gap.previous_quote_date}，下次报价 {gap.resume_quote_date}
                  。未填造K线。
                </li>
              ))}
            </ul>
          </details>
        )}
        {showDataNotes && <DataNotes items={chartDataNotes(data?.warnings)} />}
      </div>
      {entryFocus && !deskTools && (
        <nav className="entry-chart-navigation" aria-label="图表位置">
          {(
            [
              ["顶部资料与图表设置", entryControls],
              ["K线与副图", entryStage],
              ["指标说明", entryNotes],
            ] as const
          ).map(([label, target], index) => (
            <button
              key={label}
              type="button"
              aria-label={`${index + 1} · ${label}`}
              aria-current={index === activeSection ? "location" : undefined}
              title={label}
              onClick={() => {
                if (mobileChartPanels && index === 0) {
                  setMobilePanel("tools");
                  requestAnimationFrame(() =>
                    focusEntrySection(target.current, "smooth", true),
                  );
                } else {
                  focusEntrySection(target.current, "smooth", index === 0);
                }
              }}
            >
              {index + 1}
            </button>
          ))}
        </nav>
      )}
      {preferencesOpen && (
        <Modal
          title={`图表偏好 · ${isIndex ? "指数" : "个股"}`}
          onClose={() => setPreferencesOpen(false)}
        >
          {preferenceForm}
          <div className="modal-footer">
            <button className="btn" onClick={reset}>
              恢复全部默认偏好
            </button>
            <button
              className="btn primary"
              onClick={() => setPreferencesOpen(false)}
            >
              完成
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
export type StockDrawerView = {
  date?: string;
  period: ChartPeriod;
  profile?: boolean;
};

export function StockDrawer({
  id,
  asOf: openedAsOf,
  sourceDate,
  latestMarketDate,
  noonSnapshotId,
  intradaySnapshotId,
  replayPoint,
  onClose,
  onResearch,
  eventBaseline,
  navigation,
  onStep,
  onSelectFromGroup,
  initialChartTool,
  initialView,
  embedded = false,
}: {
  id: string;
  asOf?: string;
  sourceDate?: string;
  latestMarketDate?: string;
  noonSnapshotId?: string;
  intradaySnapshotId?: string;
  replayPoint?: IntradayReplayPoint;
  onClose: () => void;
  onResearch?: (id: string, name: string, view: StockDrawerView) => void;
  eventBaseline?: ChartEventBaseline;
  navigation?: StockNavigation;
  onStep?: (direction: -1 | 1) => void;
  onSelectFromGroup?: (id: string) => void;
  initialChartTool?: StockChartTool;
  initialView?: StockDrawerView;
  embedded?: boolean | "chart-first";
}) {
  const deskStock = inDesk() && !embedded;
  const session = useContext(DeskSessionContext);
  const [summaryOverride, setSummaryOverride] = useState<{
    id: string;
    compact: boolean;
  } | null>(null);
  const chartFirst = embedded === "chart-first" || deskStock;
  const [loaded, setLoaded] = useState<{
    id: string;
    asOf?: string;
    data: Row;
  } | null>(null);
  const [entryHeaderBoard, setEntryHeaderBoard] = useState<{
    row: Row;
    date: string;
  } | null>(null);
  const [periodSelection, setPeriodSelection] = useState<{
    id: string;
    value: ChartPeriod;
  } | null>(initialView ? { id, value: initialView.period } : null);
  const [dateSelection, setDateSelection] = useState<{
    id: string;
    openedAsOf?: string;
    value: string;
  } | null>(
    initialView?.date ? { id, openedAsOf, value: initialView.date } : null,
  );
  const [stage, setStage] = useState<"profile" | "chart" | null>(null);
  const [tapeMasked, setTapeMasked] = useState(false);
  const marketDates = useContext(ChartMarketDatesContext);
  const position = stockNavigationPosition(navigation, id);
  const replayThrough =
    replayPoint || intradaySnapshotId || noonSnapshotId
      ? openedAsOf || ""
      : undefined;
  const availableChartDates = stockChartDates(
    marketDates,
    navigation,
    id,
    latestMarketDate,
    replayThrough,
  );
  useEffect(() => {
    setDateSelection((current) =>
      current?.id === id && current.openedAsOf === openedAsOf ? current : null,
    );
  }, [id, openedAsOf]);
  const chartDate =
    dateSelection?.id === id &&
    dateSelection.openedAsOf === openedAsOf &&
    (marketDates.length === 0 ||
      availableChartDates.includes(dateSelection.value))
      ? dateSelection.value
      : undefined;
  const cutoff = [
    position && navigation?.maxChartDate,
    replayThrough,
    latestMarketDate,
  ]
    .filter((value): value is string => !!value)
    .sort()[0];
  const selectedDay =
    chartDate || openedAsOf || (deskStock ? latestMarketDate : undefined);
  const asOf =
    cutoff &&
    (selectedDay
      ? selectedDay > cutoff
      : !!(position && navigation?.maxChartDate))
      ? cutoff
      : selectedDay;
  const selectedSnapshot =
    asOf && asOf !== (openedAsOf || latestMarketDate)
      ? undefined
      : intradaySnapshotId || noonSnapshotId;
  const replay = selectedSnapshot ? replayPoint : undefined;
  const drawerPeriod = periodSelection?.id === id ? periodSelection.value : "D";
  const showCompanyEvidence =
    !selectedSnapshot &&
    replayThrough === undefined &&
    !navigation?.observationDate;
  const allowTape =
    deskStock &&
    !replayThrough &&
    !navigation?.observationDate &&
    !selectedSnapshot;
  const setDrawerPeriod = (value: ChartPeriod) =>
    setPeriodSelection({ id, value });
  useEffect(() => {
    setPeriodSelection((previous) => (previous?.id === id ? previous : null));
  }, [id]);
  const drawerRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const capturedFocusRef = useRef(false);
  const currentRequest = useRef({ id, asOf });
  if (currentRequest.current.id !== id || currentRequest.current.asOf !== asOf)
    currentRequest.current = { id, asOf };
  const request = currentRequest.current;
  const detail = useApi<Row>(
    `/instruments/${encodeURIComponent(id)}${asOf ? "?as_of=" + encodeURIComponent(asOf) : ""}` +
      (allowTape ? (asOf ? "&" : "?") + "include_source_memberships=true" : ""),
  );
  const noon = useApi<NoonChartPreview>(
    selectedSnapshot && intradaySnapshotId
      ? `/market/intraday/quotes/${encodeURIComponent(intradaySnapshotId)}/${encodeURIComponent(id)}`
      : selectedSnapshot && noonSnapshotId
        ? `/market/noon/${encodeURIComponent(noonSnapshotId)}/stocks/${encodeURIComponent(id)}/quote`
        : null,
  );
  const snapshotLabel = intradaySnapshotId ? "盘中" : "午间";
  const noonPreview =
    deskStock && replay && selectedSnapshot
      ? (replayPreview(
          noon.data,
          { ...replay, snapshot_id: selectedSnapshot },
          id,
        ) ?? undefined)
      : selectedSnapshot &&
          noon.data &&
          noon.data.snapshot_id === selectedSnapshot &&
          (!replay || noon.data.trade_date === replay.date) &&
          (!noon.data.quote || noon.data.quote.instrument_id === id)
        ? noon.data
        : undefined;
  const data =
    loaded?.id === id &&
    loaded.asOf === asOf &&
    stockPayloadMatches(loaded.data, id, asOf)
      ? loaded.data
      : null;
  const detailData = stockPayloadMatches(detail.data, id, asOf)
    ? detail.data
    : null;
  const meta = data?.instrument || detailData?.instrument || detailData || {};
  // A group may specify its own price basis. Keep that override on the two
  // views of this instrument without changing the user's saved default.
  const {
    preferences: chartPrefs,
    hasStockPriceBasis,
    update: updateChartPrefs,
  } = useChartPreferences();
  const [basisChoice, setBasisChoice] = useState<{
    id: string;
    group: typeof navigation;
    value: "none" | "forward";
  }>();
  const localBasis =
    position && navigation?.initialPriceBasis
      ? basisChoice?.id === id && basisChoice.group === navigation
        ? basisChoice.value
        : navigation.initialPriceBasis
      : undefined;
  const changeDrawerBasis = (value: "none" | "forward") => {
    if (localBasis) setBasisChoice({ id, group: navigation, value });
    else updateChartPrefs({ stockPriceBasis: value });
  };
  // Profile and studio share one selection, including the chosen event. A direct
  // chart action (drawing or alert) bypasses the profile and returns to its caller.
  const fromProfile =
    deskStock &&
    !selectedSnapshot &&
    meta.kind !== "index" &&
    (initialView?.profile ??
      (initialChartTool === "profile" ||
        (!initialChartTool && navigation?.entry === "profile")));
  const showProfile = deskStock && (stage ? stage === "profile" : fromProfile);
  const backToProfile = fromProfile || stage !== null;
  // A temporary override belongs to this open stock chart. Changing the
  // trading day, period or price basis stays in the same visit.
  const compactHeader =
    summaryOverride?.id === id
      ? summaryOverride.compact
      : chartPrefs.stockSummaryCollapsed;
  const hasDeskSummary =
    deskStock && meta.kind === "stock" && !selectedSnapshot;
  useEffect(() => {
    setSummaryOverride(null);
  }, [
    id,
    openedAsOf,
    navigation?.scopeKey,
    showProfile,
    chartPrefs.stockSummaryCollapsed,
  ]);
  const [deskListRequest, requestGroup] = useState(0);
  const sourceBaseline =
    position?.current.eventBaseline ?? (position ? undefined : eventBaseline);
  const explicitBaseline =
    sourceBaseline && (!asOf || sourceBaseline.date <= asOf)
      ? sourceBaseline
      : undefined;
  const hasNavigationChecks =
    !asOf || asOf === (openedAsOf || latestMarketDate);
  const entryRoundId =
    hasNavigationChecks &&
    navigation?.source === "tracking" &&
    position?.current.historicalChecks === undefined
      ? explicitBaseline?.roundId
      : undefined;
  const entryEvidence = useApi<Row>(
    entryRoundId && asOf
      ? `/tracking-rounds/${encodeURIComponent(entryRoundId)}/entry-evidence?as_of=${encodeURIComponent(asOf)}`
      : null,
  );
  const exactEntryChecks =
    entryRoundId && asOf && explicitBaseline
      ? entryEvidence.data
        ? trackingEntryEvidence(entryEvidence.data, id, explicitBaseline, asOf)
        : {
            checks: [],
            reason: entryEvidence.error
              ? "原入池检查暂不可读取"
              : "正在读取原入池检查",
          }
      : undefined;
  const eventReference = useStockEventBaseline(
    id,
    asOf,
    ["stock", "equity", "a_share", "A"].includes(meta.kind || meta.asset_type),
    explicitBaseline,
    hasNavigationChecks
      ? (exactEntryChecks?.checks ?? position?.current.historicalChecks)
      : undefined,
    position ? navigation?.scopeKey : undefined,
    exactEntryChecks?.reason,
  );
  useEffect(() => {
    if (embedded) return;
    if (!capturedFocusRef.current) {
      capturedFocusRef.current = true;
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    window.dispatchEvent(
      new CustomEvent(STOCK_DRAWER_VISIBILITY_EVENT, {
        detail: { open: true },
      }),
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent(STOCK_DRAWER_VISIBILITY_EVENT, {
          detail: { open: false },
        }),
      );
      requestAnimationFrame(() => {
        // A replacement drawer (or StrictMode's effect replay) owns focus now.
        if (document.querySelector(".stock-drawer")) return;
        const opener = returnFocusRef.current;
        if (
          opener?.isConnected &&
          opener !== document.body &&
          opener.getClientRects().length
        ) {
          opener.focus({ preventScroll: true });
        } else {
          const main = document.querySelector<HTMLElement>("main");
          if (!main) return;
          const previousTabIndex = main.getAttribute("tabindex");
          main.tabIndex = -1;
          main.focus({ preventScroll: true });
          if (previousTabIndex === null) main.removeAttribute("tabindex");
          else main.setAttribute("tabindex", previousTabIndex);
        }
      });
    };
  }, [embedded]);
  const deskReplay = deskStock && !!replayPoint;
  const [replayCovered, setReplayCovered] = useState(false);
  useEffect(() => {
    if (embedded || showProfile) return;
    const focusDrawer = () =>
      closeButtonRef.current?.focus({ preventScroll: true });
    if (!deskReplay) return focusDrawer();
    // The replay and its parent still trap focus until they yield the stack.
    // Focus once on handoff. Later tools restore their own trigger on close.
    let entering = true;
    const syncLayer = () => {
      const covered = modalLayers.top() !== null;
      setReplayCovered(covered);
      if (covered || !entering) return;
      entering = false;
      if (!drawerRef.current?.contains(document.activeElement)) focusDrawer();
    };
    syncLayer();
    return modalLayers.subscribe(syncLayer);
  }, [embedded, showProfile, deskReplay]);
  useEffect(() => {
    if (embedded || showProfile) return;
    const f = (e: KeyboardEvent) => {
      const drawer = drawerRef.current;
      if (
        deskReplay &&
        e.key === "Tab" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        drawer?.contains(document.activeElement) &&
        modalLayers.isTopForEvent(null, e)
      ) {
        // Leave normal tab order and portaled pickers alone. Wrap at the
        // boundaries so the underlying workspace never takes the next Tab.
        const stops = modalTabStops(drawer, null);
        const edge = e.shiftKey ? stops[0] : stops.at(-1);
        if (document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
        }
      }
      if (e.key === "Escape" && ownsModalShortcut(drawerRef.current, e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (backToProfile) setStage("profile");
        else onClose();
      }
    };
    document.addEventListener("keydown", f);
    return () => document.removeEventListener("keydown", f);
  }, [embedded, onClose, showProfile, backToProfile, deskReplay]);
  const headerSummary =
    entryHeaderBoard &&
    entryHeaderBoard.row.instrument_id === id.toUpperCase() &&
    entryHeaderBoard.date === (asOf || detailData?.data_date) &&
    entryHeaderBoard.row.snapshot_id === detailData?.snapshot_id
      ? entryHeaderBoard.row
      : null;
  if (showProfile) {
    const day = asOf || detailData?.data_date || latestMarketDate || "";
    const hasBaseline =
      eventReference.loading ||
      eventReference.error ||
      eventReference.items.length ||
      eventReference.explicit;
    return (
      <section
        className="stock-drawer desk-profile-host"
        ref={drawerRef}
        onKeyDown={(e) => {
          if (
            !position ||
            !onStep ||
            e.defaultPrevented ||
            e.repeat ||
            e.nativeEvent.isComposing ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey
          )
            return;
          const node = e.target as HTMLElement;
          if (
            node.closest(".modal") !==
              drawerRef.current?.querySelector(".modal") ||
            node.closest(
              "input,textarea,select,[contenteditable],.desk-chart,[role=slider],[role=tablist],[role=listbox],[role=menu],.market-date-popup",
            )
          )
            return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            if (
              !(e.key === "ArrowLeft" ? position.previousId : position.nextId)
            )
              return;
            e.preventDefault();
            e.stopPropagation();
            onStep(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <DeskStockProfile
          key={id + "|" + day}
          id={id}
          name={meta.name || position?.current.name || id}
          day={day}
          detail={detailData}
          showCompanyEvidence={showCompanyEvidence}
          group={navigation?.label}
          observed={sourceDate || navigation?.observationDate}
          position={position}
          step={onStep}
          period={drawerPeriod}
          priceBasis={
            localBasis ??
            (hasStockPriceBasis ? chartPrefs.stockPriceBasis : "forward")
          }
          changePriceBasis={changeDrawerBasis}
          changePeriod={setDrawerPeriod}
          study={onResearch}
          close={onClose}
          error={detail.error}
          reload={detail.reload}
          full={() => setStage("chart")}
          roundId={eventReference.sourceBaseline?.roundId}
          eventPicker={
            hasBaseline ? (
              <StockEventBaseline state={eventReference} />
            ) : (
              <p>截至 {day} 没有可核验的跟踪事件。图中不显示事件参照线。</p>
            )
          }
        />
      </section>
    );
  }
  const Frame = embedded ? "section" : "aside";
  const Details = embedded || deskStock ? "details" : "div";
  const datePicker = availableChartDates.length > 0 && (
    <MarketDatePicker
      dates={availableChartDates}
      value={asOf || detailData?.data_date || latestMarketDate || ""}
      onChange={(value) => {
        if (availableChartDates.includes(value))
          setDateSelection({ id, openedAsOf, value });
      }}
      scope="chart"
      stepKeys={deskStock}
    />
  );
  const showDeskBrowse = deskStock && (!selectedSnapshot || !!replay);
  const navigationControls = (!deskStock || position) && (
    <div
      className="stock-navigation-controls entry-header-navigation"
      role="group"
      aria-label="按当前结果浏览股票"
      onKeyDown={(event) => {
        if (
          !position ||
          !onStep ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const previous = event.key === "ArrowLeft";
        if (event.repeat || !(previous ? position.previousId : position.nextId))
          return;
        event.currentTarget
          .querySelector<HTMLElement>(".studio-position")
          ?.focus({ preventScroll: true });
        onStep(previous ? -1 : 1);
      }}
      title={
        position
          ? "按打开时的筛选与排序浏览全部已加载结果"
          : "从榜单、策略、跟踪、自选、生肖观察池或成员列表打开后可按原顺序浏览"
      }
    >
      <button
        type="button"
        className="btn small"
        disabled={!position?.previousId || !onStep}
        onClick={() => position?.previousId && onStep?.(-1)}
        title={
          position?.previousId
            ? "上一只股票 " + position.previousId
            : "已到列表第一只"
        }
        aria-label="上一只股票"
      >
        <ChevronLeft size={15} />
        <span>上一只</span>
      </button>
      {position && deskStock ? (
        <button
          className="studio-position"
          type="button"
          title={navigation?.label + " · 同组标的"}
          aria-live="polite"
          aria-label={
            "同组标的，第 " +
            position.position +
            " 只，共 " +
            position.total +
            " 只"
          }
          onClick={() => requestGroup((n) => n + 1)}
        >
          {position.position} / {position.total}
        </button>
      ) : (
        position && (
          <output aria-live="polite" aria-atomic="true">
            {position.position} / {position.total}
          </output>
        )
      )}
      <button
        type="button"
        className="btn small"
        disabled={!position?.nextId || !onStep}
        onClick={() => position?.nextId && onStep?.(1)}
        title={
          position?.nextId
            ? "下一只股票 " + position.nextId
            : "已到列表最后一只"
        }
        aria-label="下一只股票"
      >
        <span>下一只</span>
        <ChevronRight size={15} />
      </button>
    </div>
  );
  const summaryAction = compactHeader ? "本次展开" : "本次收起";
  const stockDetails = (
    <Details
      className={
        "drawer-heading" + (position && onStep ? " with-stock-navigation" : "")
      }
    >
      {(embedded || deskStock) && <summary>个股资料与自选</summary>}
      <div>
        <div className="eyebrow">
          {replay
            ? `个股回放 · ${replay.date} ${replay.time} · 正式行情截至 ${asOf}`
            : "个股行情详情"}
        </div>
        <div className="stock-title-row">
          <h2>
            {meta.name || position?.current.name || id}{" "}
            <CopyStockCode
              code={meta.code || position?.current.code || id.slice(0, 6)}
              instrumentId={id}
            />
          </h2>
          <StockHeaderQuote data={detailData} instrumentId={id} asOf={asOf} />
        </div>
        {position && !navigation?.observationDate && (
          <div className="stock-navigation-scope">
            <span>{navigation?.label}</span>
            <span>
              {navigation?.source === "tracking"
                ? "跟踪观察日"
                : navigation?.source === "watchlist"
                  ? "自选观察日"
                  : navigation?.source === "market"
                    ? "盘面观察日"
                    : navigation?.source === "members"
                      ? "成员报价日"
                      : navigation?.source === "zodiac"
                        ? "生肖观察日"
                        : "选股观察日"}{" "}
              {openedAsOf || latestMarketDate || "未指定"}
            </span>
          </div>
        )}
        <StockCurrentTopics data={detailData} instrumentId={id} />
        <div className="tags">
          {(detailData?.risk_labels || []).map((t: any, i: number) => (
            <Badge key={i} tone="warn">
              {textValue(t)}
            </Badge>
          ))}
        </div>
      </div>
      <div className="stock-heading-actions">
        <div className="button-group">
          {["stock", "equity", "a_share", "A"].includes(
            meta.kind || meta.asset_type,
          ) && (
            <WatchlistButton
              instrumentId={id}
              trackingRoundId={eventReference.sourceBaseline?.roundId}
              sourceKind={
                eventReference.sourceBaseline?.roundId ? "tracking" : "stock"
              }
              observedDate={asOf || detailData?.data_date}
            />
          )}
          {onResearch && (
            <button
              className="btn"
              onClick={() =>
                onResearch(id, meta.name || position?.current.name || id, {
                  date: asOf || latestMarketDate || detailData?.data_date,
                  period: drawerPeriod,
                })
              }
            >
              个股研究
            </button>
          )}
          {!embedded && !deskStock && (
            <button
              ref={closeButtonRef}
              className="icon-btn"
              aria-label="关闭个股详情"
              onClick={onClose}
            >
              <X size={22} />
            </button>
          )}
        </div>
      </div>
      {embedded && !selectedSnapshot && meta.kind === "stock" && (
        <StockLimitSummary
          instrumentId={id}
          asOf={asOf}
          showBoardTags={false}
          onBoardData={setEntryHeaderBoard}
        />
      )}
    </Details>
  );
  return (
    <div
      className={embedded ? undefined : "drawer-backdrop"}
      onMouseDown={
        embedded ? undefined : (e) => e.target === e.currentTarget && onClose()
      }
    >
      <Frame
        ref={drawerRef}
        className={
          embedded
            ? "core-chart-reader single-page-stock-frame"
            : "stock-drawer single-page-stock-frame"
        }
        data-chart-first={chartFirst ? "" : undefined}
        data-desk-frame={deskStock ? "stock" : undefined}
        data-desk-folded={(deskStock && compactHeader) || undefined}
        role={embedded ? undefined : "dialog"}
        aria-modal={
          embedded || (deskReplay && replayCovered) ? undefined : true
        }
        aria-label="个股行情详情"
        data-core-replay={navigation?.observationDate ? "" : undefined}
      >
        {navigation?.observationDate && (
          <div className="core-chart-context">
            <span>
              {navigation.scopeKey.startsWith("core-observation")
                ? "核心观察"
                : navigation.label}
            </span>
            <span>
              观察日 <time>{navigation.observationDate}</time>
            </span>
            <span>
              图表截至 <time>{asOf}</time>
            </span>
          </div>
        )}
        <div className="entry-page-bar">
          <div className="entry-header-identity">
            {deskStock && (
              <button
                type="button"
                aria-label={backToProfile ? "返回个股详情" : "返回原页面"}
                className="icon-btn desk-chart-back"
                onClick={() =>
                  backToProfile ? setStage("profile") : onClose()
                }
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <strong>
              {meta.name || position?.current.name || id}{" "}
              <CopyStockCode
                code={meta.code || position?.current.code || id.slice(0, 6)}
                instrumentId={id}
                variant={deskStock ? "full" : "short"}
              />
            </strong>
            {showCompanyEvidence &&
              !tapeMasked &&
              meta.kind === "stock" &&
              detailData?.snapshot_id &&
              (asOf || detailData.data_date) && (
                <CompanyEvidence
                  key={[
                    id,
                    asOf || detailData.data_date,
                    detailData.snapshot_id,
                  ].join("|")}
                  id={id}
                  name={meta.name || id}
                  day={asOf || detailData.data_date}
                  snapshot={detailData.snapshot_id}
                  study={
                    onResearch &&
                    (() =>
                      onResearch(id, meta.name || id, {
                        date: asOf || detailData.data_date,
                        period: drawerPeriod,
                      }))
                  }
                />
              )}
            {!replay && !deskStock && (
              <div className="entry-header-board" aria-label="观察日板况">
                {headerSummary && (
                  <BoardTags
                    row={headerSummary}
                    date={entryHeaderBoard!.date}
                    snapshotId={headerSummary.snapshot_id}
                    height
                    boardText
                    typeCodes={[
                      "broken_board",
                      "broken_pool_source",
                      "rebound_board",
                    ]}
                    volume={false}
                    feedback={false}
                  />
                )}
                <PatternStatus bar={stockPatternHeader(detailData, asOf)} />
              </div>
            )}
            {!deskStock && (
              <div
                className="segmented entry-header-period"
                role="group"
                aria-label="K线周期"
              >
                {(["D", "W", "M"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={drawerPeriod === value ? "active" : ""}
                    aria-pressed={drawerPeriod === value}
                    onClick={() => setDrawerPeriod(value)}
                  >
                    {value === "D" ? "日 K" : value === "W" ? "周 K" : "月 K"}
                  </button>
                ))}
              </div>
            )}
          </div>
          {tapeMasked ? (
            <span className="tape-blind-label">分时视图 · 隐藏收盘结果</span>
          ) : selectedSnapshot ? (
            <div className="entry-header-metrics">
              {replay && (
                <div
                  className="entry-header-metric"
                  style={{ gridColumn: "span 2" }}
                >
                  <span>回放时点</span>
                  <b>
                    {replay.date.slice(5)} {replay.time}
                  </b>
                </div>
              )}
              <div className="entry-header-metric">
                <span>{snapshotLabel}价</span>
                <b>
                  {noonPreview?.quote
                    ? `${num(noonPreview.quote.latest_price)} 元`
                    : "—"}
                </b>
              </div>
              <div className="entry-header-metric">
                <span>{snapshotLabel}涨幅</span>
                <b className={tone(noonPreview?.quote?.change_pct)}>
                  {percent(noonPreview?.quote?.change_pct)}
                </b>
              </div>
              {replay && asOf && !deskStock && (
                <div className="entry-header-metric">
                  <span>正式行情至</span>
                  <b>{asOf.slice(5)}</b>
                </div>
              )}
            </div>
          ) : (
            <StockCompactMetrics
              priceOnly={deskStock}
              summary={headerSummary}
              detail={detailData}
              instrumentId={id}
              asOf={asOf || detailData?.data_date}
              isIndex={meta.kind === "index"}
              showDatedLabels={navigation?.scopeKey.startsWith(
                "core-observation:",
              )}
            />
          )}
          {showDeskBrowse && (
            <div className="studio-stock-browse">
              <div className="studio-heading-date">
                {datePicker || (
                  <span>{asOf || detailData?.data_date || "待核验"}</span>
                )}
                <small>
                  {replay ? (
                    "正式行情截止日"
                  ) : meta.kind === "index" ? (
                    "收盘点位 · 存档"
                  ) : (
                    <span title="顶部报价为当日未复权收盘价，K 线按下方选择的复权方式显示">
                      收盘原价 · 存档
                    </span>
                  )}
                </small>
              </div>
              {navigationControls}
              {hasDeskSummary && !tapeMasked && (
                <button
                  type="button"
                  className="desk-chart-fold"
                  aria-label={summaryAction + "五项摘要"}
                  aria-expanded={!compactHeader}
                  title={
                    summaryAction +
                    "五项摘要，换股或重开后恢复默认" +
                    (chartPrefs.stockSummaryCollapsed ? "收起" : "展开")
                  }
                  onClick={() =>
                    setSummaryOverride({ id, compact: !compactHeader })
                  }
                >
                  {compactHeader ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronUp size={15} />
                  )}
                  <span>
                    {summaryAction}
                    <span>摘要</span>
                  </span>
                </button>
              )}
            </div>
          )}
          <div className="entry-header-actions">
            {allowTape &&
              !tapeMasked &&
              meta.kind === "stock" &&
              (asOf || detailData?.data_date) && (
                <div className="tape-ask">
                  <StudyAsk
                    label="AI 分析"
                    id={id}
                    name={meta.name || id}
                    day={asOf || detailData?.data_date}
                    index={false}
                    period={drawerPeriod}
                    onOpen={onClose}
                  />
                </div>
              )}
            {deskStock &&
              !tapeMasked &&
              !selectedSnapshot &&
              meta.kind === "stock" && (
                <WatchlistButton
                  compact
                  instrumentId={id}
                  trackingRoundId={eventReference.sourceBaseline?.roundId}
                  sourceKind={
                    eventReference.sourceBaseline?.roundId
                      ? "tracking"
                      : "stock"
                  }
                  observedDate={asOf || detailData?.data_date}
                />
              )}
            {deskStock &&
              !tapeMasked &&
              !selectedSnapshot &&
              meta.kind === "stock" && (
                <div className="desk-chart-alerts">
                  <AutomaticPriceAlertSettings
                    key={id}
                    instrumentId={id}
                    name={meta.name}
                    onViewAlerts={onClose}
                  />
                </div>
              )}
            {deskStock && session && (
              <>
                <button
                  type="button"
                  className="icon-btn desk-chart-theme"
                  title={session.theme === "dark" ? "切换浅色" : "切换深色"}
                  aria-label={
                    session.theme === "dark" ? "切换浅色" : "切换深色"
                  }
                  onClick={session.toggleTheme}
                >
                  {session.theme === "dark" ? (
                    <Sun size={17} />
                  ) : (
                    <Moon size={17} />
                  )}
                </button>
                {!selectedSnapshot && (
                  <div className="desk-chart-bell" ref={session.mountBell} />
                )}
              </>
            )}
            {!deskStock && datePicker}
            {!showDeskBrowse && navigationControls}
            {deskStock ? null : chartFirst ? (
              <button
                type="button"
                className="link"
                onClick={() => {
                  const details =
                    drawerRef.current?.querySelector<HTMLDetailsElement>(
                      "details.drawer-heading",
                    );
                  if (!details) return;
                  details.open = true;
                  focusEntrySection(details.querySelector("summary"));
                }}
              >
                资料与自选
              </button>
            ) : (
              <>
                <button
                  className="link"
                  aria-label="查看顶部资料"
                  onClick={() =>
                    embedded
                      ? drawerRef.current?.scrollIntoView({
                          block: "start",
                          behavior: "smooth",
                        })
                      : drawerRef.current
                          ?.querySelector(".entry-page-scroll")
                          ?.scrollTo({ top: 0, behavior: "smooth" })
                  }
                >
                  <span className="entry-action-text">↑ 顶部资料</span>
                  <span className="entry-action-short" aria-hidden="true">
                    ↑ 资料
                  </span>
                </button>
                <button
                  className="link"
                  aria-label="定位图表"
                  onClick={() =>
                    focusEntrySection(
                      drawerRef.current?.querySelector(".entry-single-stage") ||
                        null,
                    )
                  }
                >
                  <span className="entry-action-text">定位图表</span>
                  <span className="entry-action-short" aria-hidden="true">
                    图表
                  </span>
                </button>
              </>
            )}
            {!embedded && (
              <button
                className="icon-btn"
                ref={deskStock ? closeButtonRef : undefined}
                aria-label="关闭当前详情"
                onClick={onClose}
              >
                <X size={19} />
              </button>
            )}
          </div>
        </div>
        <div
          className="entry-page-scroll"
          data-document-scroll={embedded ? "" : undefined}
          data-detail-loading={detail.loading || eventReference.loading}
        >
          {!chartFirst && stockDetails}
          <div className="drawer-body">
            {!deskStock && <StockEventBaseline state={eventReference} />}
            {selectedSnapshot && !noonPreview && (
              <p className="muted">
                {noon.loading
                  ? `正在读取${snapshotLabel}快照…`
                  : deskReplay
                    ? `${snapshotLabel}快照的档位、采集时间或个股报价未能核验，仅显示截至 ${asOf} 的正式行情。`
                    : `${snapshotLabel}快照暂不可用。`}
              </p>
            )}
            <CandleChart
              noonPreview={noonPreview}
              noonMode={Boolean(selectedSnapshot)}
              key={`${id}:${position ? navigation?.initialPriceBasis || "saved" : "saved"}`}
              instrumentId={id}
              initialPriceBasis={localBasis}
              onScopedPriceBasisChange={changeDrawerBasis}
              instrumentKind={meta.kind}
              asOf={asOf}
              height={660}
              entryFocus
              deskTools={deskStock}
              deskDetail={allowTape ? detailData : undefined}
              onTapeMask={allowTape ? setTapeMasked : undefined}
              eventPicker={
                deskStock && !selectedSnapshot ? (
                  <StockEventBaseline state={eventReference} />
                ) : undefined
              }
              clearSummaryOverride={
                hasDeskSummary ? () => setSummaryOverride(null) : undefined
              }
              deskGroup={
                deskStock && position && navigation && onSelectFromGroup
                  ? {
                      title: navigation.label,
                      items: navigation.items.map((item) => ({
                        id: item.id,
                        name: item.name || item.id,
                      })),
                      select: onSelectFromGroup,
                    }
                  : undefined
              }
              deskListRequest={deskListRequest}
              deskStockActions={
                deskStock && meta.kind === "stock" && !selectedSnapshot
                  ? {
                      profile: () => setStage("profile"),
                      closeForSettings: embedded ? undefined : onClose,
                      alerts: () => {
                        onClose();
                        window.location.hash = "watchlist?alerts=today";
                        window.dispatchEvent(new Event(LINE_ALERTS_OPEN));
                      },
                      research: onResearch
                        ? () =>
                            onResearch(
                              id,
                              meta.name || position?.current.name || id,
                              {
                                date:
                                  asOf ||
                                  latestMarketDate ||
                                  detailData?.data_date,
                                period: drawerPeriod,
                              },
                            )
                        : undefined,
                    }
                  : undefined
              }
              mobileChartPanels={chartFirst && !deskStock}
              controlledPeriod={drawerPeriod}
              onPeriodChange={setDrawerPeriod}
              showStockSummary={
                !embedded &&
                !tapeMasked &&
                (!deskStock || (hasDeskSummary && !compactHeader))
              }
              onBoardPresentation={embedded ? undefined : setEntryHeaderBoard}
              onViewPriceAlerts={onClose}
              initialChartTool={
                deskStock && initialChartTool === "profile"
                  ? undefined
                  : initialChartTool
              }
              onLoad={(next) => {
                if (
                  currentRequest.current === request &&
                  stockPayloadMatches(next, id, asOf)
                )
                  setLoaded({ id, asOf, data: next });
              }}
              eventBaseline={eventReference.baseline}
              historicalChecks={eventReference.historicalChecks}
              historicalChecksReason={eventReference.historicalChecksReason}
              showDataNotes={false}
            />
            {chartFirst && !deskStock && stockDetails}
            {!deskStock &&
              ["stock", "equity", "a_share", "A"].includes(
                meta.kind || meta.asset_type,
              ) &&
              typeof data?.as_of === "string" &&
              !!data.bars?.length && (
                <StockChipDistribution
                  instrumentId={id.toUpperCase()}
                  date={data.as_of}
                />
              )}
            {!deskStock && (
              <Panel title="资料与风险">
                <div className="detail-list">
                  <p>
                    数据截止{" "}
                    <strong>
                      {data?.as_of || asOf || data?.bars?.at(-1)?.date || "—"}
                    </strong>
                  </p>
                  <p>
                    最新换手率{" "}
                    <strong>
                      {percent(
                        detailData?.turnover_rate ??
                          data?.bars?.at(-1)?.turnover_rate,
                      )}
                    </strong>
                  </p>
                  <p>
                    真实盘口时序 <Badge tone="warn">未提供</Badge>
                  </p>
                </div>
                <DataNotes
                  items={chartDataNotes(data?.warnings, detailData?.warnings)}
                />
                <p className="footnote">
                  缺失字段保持未知。行情详情不自动触发公告研究。
                </p>
              </Panel>
            )}
          </div>
        </div>
      </Frame>
    </div>
  );
}
