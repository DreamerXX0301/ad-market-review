import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { chartSessionDistance } from "./chartSessionDistance";
import { stockMetricDate } from "./stockExtraMetrics";

export function focusEntrySection(
  target: HTMLElement | null,
  behavior: ScrollBehavior = "smooth",
  toTop = false,
) {
  if (!target) return;
  if (behavior === "smooth") target.focus({ preventScroll: true });
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    behavior = "auto";
  const scroller = target.closest<HTMLElement>(
    ".entry-page-scroll:not([data-document-scroll])",
  );
  if (scroller) {
    const top = toTop
      ? 0
      : scroller.scrollTop +
        target.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top;
    scroller.scrollTo({ top: Math.max(0, top), behavior });
    return;
  }
  const header = target
    .closest(".app-main")
    ?.querySelector<HTMLElement>(".topbar");
  const top = toTop
    ? 0
    : window.scrollY +
      target.getBoundingClientRect().top -
      (header?.offsetHeight || 0);
  window.scrollTo({ top: Math.max(0, top), behavior });
}

/** Single scroll page: place the first settled view at the chart, never after user input. */
export function useSinglePageEntry(
  root: RefObject<HTMLDivElement | null>,
  controls: RefObject<HTMLElement | null>,
  stage: RefObject<HTMLElement | null>,
  notes: RefObject<HTMLElement | null>,
  token: string,
  enabled: boolean,
  ready: boolean,
  showToolsInitially = false,
  chartFirst = false,
  showProfile = false,
) {
  const [height, setHeight] = useState(620);
  const [activeSection, setActiveSection] = useState(1);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const checkRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled || !root.current || !stage.current) return;
    const chart = root.current,
      anchor = stage.current;
    const scroller = chart.closest<HTMLElement>(
      ".entry-page-scroll:not([data-document-scroll])",
    );
    const header =
      !scroller &&
      chart.closest(".app-main")?.querySelector<HTMLElement>(".topbar");
    const interactionRoot =
      scroller?.closest<HTMLElement>(".stock-drawer,.modal") ||
      scroller ||
      chart.closest(".workspace-page") ||
      chart;
    const scrollOwner = scroller || window;
    let done = false,
      userMoved = false,
      disposed = false;
    let firstFrame = 0,
      secondFrame = 0,
      scrollFrame = 0;
    anchor.dataset.entryAnchor = "waiting";
    setActiveSection(showToolsInitially ? 0 : 1);
    const markPosition = () => {
      scrollFrame = 0;
      if (!done && !userMoved) return;
      const viewportTop =
        scroller?.getBoundingClientRect().top ??
        (header ? header.offsetHeight : 0);
      const viewportBottom =
        scroller?.getBoundingClientRect().bottom ?? window.innerHeight;
      const notesPassed =
        (notes.current?.getBoundingClientRect().top ?? Infinity) <=
        viewportTop + 26;
      const chartPassed =
        anchor.getBoundingClientRect().top <= viewportTop + 26;
      const notesTop = notes.current?.getBoundingClientRect().top ?? Infinity;
      setActiveSection(
        notesPassed || notesTop < viewportBottom - 100
          ? 2
          : chartPassed
            ? 1
            : 0,
      );
    };
    const trackScroll = () => {
      if (!scrollFrame) scrollFrame = requestAnimationFrame(markPosition);
    };
    const settled = () =>
      readyRef.current &&
      scroller?.dataset.detailLoading !== "true" &&
      !chart.querySelector('[data-summary-loading="true"]');
    const stop = () => {
      userMoved = true;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      anchor.dataset.entryAnchor = "manual";
    };
    const key = (event: KeyboardEvent) => {
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
          "Tab",
        ].includes(event.key)
      )
        stop();
    };
    const align = () => {
      if (disposed || done || userMoved || !settled()) return;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => {
          if (disposed || done || userMoved || !settled()) return;
          const profile = showProfile
            ? scroller?.querySelector<HTMLDetailsElement>(
                "details.drawer-heading",
              )
            : null;
          if (profile) {
            profile.open = true;
            focusEntrySection(profile.querySelector("summary"), "auto");
          } else if (chartFirst && scroller)
            scroller.scrollTo({ top: 0, behavior: "instant" });
          else if (!chart.closest("[data-document-scroll]"))
            focusEntrySection(
              showToolsInitially ? controls.current || anchor : anchor,
              "auto",
            );
          done = true;
          anchor.dataset.entryAnchor = "positioned";
          trackScroll();
        });
      });
    };
    const measure = () => {
      if (disposed) return;
      const plot = anchor.querySelector<HTMLElement>(".candle-plot");
      const overhead =
        anchor.getBoundingClientRect().height -
        (plot?.getBoundingClientRect().height || 0);
      const viewportHeight =
        scroller?.clientHeight ??
        window.innerHeight - (header ? header.offsetHeight : 0);
      const previewHeight = chartFirst
        ? Math.max(
            0,
            anchor.getBoundingClientRect().top -
              chart.getBoundingClientRect().top,
          ) + 42
        : 0;
      const next = Math.max(
        480,
        Math.min(
          1400,
          Math.floor(viewportHeight - overhead - previewHeight - 12),
        ),
      );
      setHeight((previous) => (previous === next ? previous : next));
      align();
    };
    checkRef.current = measure;
    const resize = new ResizeObserver(measure);
    if (scroller) resize.observe(scroller);
    if (header) resize.observe(header);
    resize.observe(chart);
    resize.observe(anchor);
    const attributes = new MutationObserver(measure);
    attributes.observe(scroller || chart, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-summary-loading", "data-detail-loading"],
    });
    interactionRoot.addEventListener("wheel", stop, {
      capture: true,
      passive: true,
    });
    interactionRoot.addEventListener("touchstart", stop, {
      capture: true,
      passive: true,
    });
    interactionRoot.addEventListener("pointerdown", stop, true);
    interactionRoot.addEventListener("keydown", key, true);
    scrollOwner.addEventListener("scroll", trackScroll, { passive: true });
    window.addEventListener("resize", measure);
    measure();
    return () => {
      disposed = true;
      checkRef.current = null;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      cancelAnimationFrame(scrollFrame);
      resize.disconnect();
      attributes.disconnect();
      interactionRoot.removeEventListener("wheel", stop, true);
      interactionRoot.removeEventListener("touchstart", stop, true);
      interactionRoot.removeEventListener("pointerdown", stop, true);
      interactionRoot.removeEventListener("keydown", key, true);
      scrollOwner.removeEventListener("scroll", trackScroll);
      window.removeEventListener("resize", measure);
    };
  }, [
    root,
    controls,
    stage,
    notes,
    enabled,
    token,
    showToolsInitially,
    chartFirst,
    showProfile,
  ]);
  useEffect(() => {
    checkRef.current?.();
  }, [ready, height]);
  return { height, activeSection };
}

/** All requested panes stay in one canvas; short windows can still scroll the same page. */
export function singlePagePaneLayout(
  height: number,
  chosen: readonly string[],
  fitToWindow = false,
  minimumPriceHeight = 0,
) {
  const gap = 22;
  const plotInsets = fitToWindow ? 70 : 75;
  const minimumMainHeight = Math.max(
    fitToWindow ? 135 : 300,
    minimumPriceHeight,
  );
  const hasOscillator = chosen.some((key) => key === "kdj" || key === "macd");
  const oscillatorMinimum = Math.min(72, Math.max(53, (height - 480) / 8 + 53));
  const minimums = chosen.map((key) => {
    if (key === "kdj" || key === "macd")
      return fitToWindow ? oscillatorMinimum : 140;
    if (fitToWindow) {
      return key === "boll" ? 68 : key === "volume" ? 39 : 34;
    }
    return key === "boll" ? 145 : key === "volume" ? 96 : 104;
  });
  const paneMinimum = minimums.reduce((sum, value) => sum + value, 0);
  const actualHeight = Math.max(
    480,
    Math.floor(height),
    plotInsets + gap * chosen.length + paneMinimum + minimumMainHeight,
  );
  const available = actualHeight - plotInsets - gap * chosen.length;
  const compactMainShare =
    0.34 + 0.045 * Math.min(1, Math.max(0, (height - 620) / 110));
  const mainShare = fitToWindow
    ? hasOscillator
      ? compactMainShare
      : 0.48
    : 0.62;
  const mainHeight = chosen.length
    ? Math.min(
        available - paneMinimum,
        Math.max(minimumMainHeight, available * mainShare),
      )
    : available;
  const extra = Math.max(0, available - mainHeight - paneMinimum);
  const weights = chosen.map((key) => {
    if (fitToWindow) {
      if (key === "kdj" || key === "macd") return 3.6;
      return key === "boll" ? 2 : key === "volume" ? 1.65 : 1;
    }
    return key === "boll" ? 2 : 1;
  });
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const paneHeights = minimums.map(
    (value, i) => value + (extra * weights[i]) / (totalWeight || 1),
  );
  let top = 24 + mainHeight + gap;
  const paneTops = paneHeights.map((value) => {
    const previous = top;
    top += value + gap;
    return previous;
  });
  return { actualHeight, mainHeight, paneHeights, paneTops };
}

/** Crop display only; indicators still consume the full published history. */
export function singlePageDefaultWindow(
  period: "D" | "W" | "M",
  bars: Record<string, any>[],
  data: Record<string, any> | null,
) {
  const sessions = period === "D" ? 120 : period === "W" ? 800 : 1500;
  const fallback = (label: string, reason: string) => ({
    start: 0,
    end: 100,
    firstDate: null as string | null,
    sessions,
    label,
    reason,
    verified: false,
  });
  if (!bars.length)
    return fallback("暂无已留存报价", "没有可展示的报价，不生成K线。");
  const evidence = data?.trading_day_distance;
  if (
    evidence?.state !== "available" ||
    evidence?.basis !== "market_calendar" ||
    evidence?.anchor_date !== data?.as_of ||
    data?.period !== period
  )
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      `本图日历、截止日或周期未核验，不改用自然日或报价根数推算${sessions}交易日。`,
    );
  if (
    !stockMetricDate(data?.as_of) ||
    bars.some((bar) => !stockMetricDate(bar.date) || bar.date > data!.as_of)
  )
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      "报价日期或截止日不是真实有效日期，不能定位窗口。",
    );
  const distances = bars.map((bar) => chartSessionDistance(bar, data).days);
  if (
    bars.some(
      (bar, index) =>
        index > 0 && String(bars[index - 1].date) >= String(bar.date),
    )
  )
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      "报价日期无序或重复，不能定位交易日窗口。",
    );
  const firstKnown = distances.findIndex((value) => value !== null);
  if (
    firstKnown < 0 ||
    distances.slice(firstKnown).some((value) => value === null) ||
    (firstKnown > 0 && distances[firstKnown]! < sessions)
  )
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      "存在无法证明位于窗口之外的未核验报价日期，不以根数或自然日推算。",
    );
  const known = distances.slice(firstKnown) as number[];
  if (known.some((value, index) => index > 0 && known[index - 1] <= value))
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      "交易日距离与报价日期顺序冲突，不能定位窗口。",
    );
  const first = distances.findIndex(
    (value) => value !== null && value >= 0 && value < sessions,
  );
  if (first < 0)
    return fallback(
      `近${sessions}交易日无报价 · 显示留存历史`,
      `未找到距截止日0至${sessions - 1}个交易日的实际报价；停牌不补K，也不向前凑报价根数。`,
    );
  if (
    distances
      .slice(first)
      .some((value) => value === null || value < 0 || value >= sessions)
  )
    return fallback(
      "交易日窗口待核验 · 显示留存范围",
      "窗口内有未核验的交易日距离，不使用自然日或K线根数替代。",
    );
  return {
    start: bars.length > 1 ? (first / (bars.length - 1)) * 100 : 0,
    end: 100,
    firstDate: String(bars[first].date),
    sessions,
    label:
      (period === "D"
        ? `默认最近${sessions}个交易日`
        : `默认近${sessions}交易日涉及的${period === "W" ? "周" : "月"}K`) +
      (known[0] < sessions - 1 ? " · 现有留存不足全窗" : ""),
    reason: `含行情截止日在内，按已核验市场日历的0至${sessions - 1}日距离定位；停牌不补报价，周/月保留完整柱，指标仍用完整历史预热。`,
    verified: true,
  };
}
