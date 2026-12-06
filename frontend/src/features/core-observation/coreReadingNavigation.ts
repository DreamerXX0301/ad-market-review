import { useLayoutEffect, useRef, useState } from "react";
import type { CoreBriefingPeriod } from "./coreObservationApi";
import { coreAlertTarget } from "./coreAlertPresentation";
import type { CoreDetailTab } from "./coreObservationPresentation";

export type CoreReadingPage =
  | { kind: "work" }
  | { kind: "pool"; group?: string; archiveGroup?: boolean; direction?: string }
  | { kind: "archive"; symbol: string; tab?: CoreDetailTab; frozen?: boolean }
  | { kind: "discovery"; symbol?: string }
  | { kind: "maintenance" }
  | { kind: "edit"; id?: string; discovery?: string }
  | { kind: "sessions"; period: CoreBriefingPeriod }
  | { kind: "alerts"; symbol?: string; event?: string }
  | { kind: "settings" }
  | { kind: "chart"; symbol: string; frozen?: boolean }
  | { kind: "manual-chart"; symbol: string };

function readPage(date: string, hash: string): CoreReadingPage {
  if (!hash.startsWith("#core-observation?")) return { kind: "work" };
  const params = new URLSearchParams(hash.split("?")[1]);
  if (params.get("date") !== date) return { kind: "work" };
  const symbol = params.get("instrument_id") || "";
  const instrument = /^\d{6}\.(SH|SZ)$/.test(symbol) ? symbol : undefined;
  const event = coreAlertTarget(hash);
  if (event)
    return { kind: "alerts", symbol: instrument, event: event.event_id };
  switch (params.get("view")) {
    case "pool":
      return {
        kind: "pool",
        group: instrument,
        archiveGroup: params.get("group_basis") === "archive",
        direction: params.get("direction") || undefined,
      };
    case "archive": {
      const tab = params.get("tab") as CoreDetailTab;
      if (instrument)
        return {
          kind: "archive",
          symbol: instrument,
          frozen: params.get("frozen") === "1",
          tab: [
            "judgment",
            "chart",
            "plan",
            "process",
            "levels",
            "history",
          ].includes(tab)
            ? tab
            : undefined,
        };
      break;
    }
    case "discovery":
      return { kind: "discovery", symbol: instrument };
    case "maintenance":
      return { kind: "maintenance" };
    case "edit":
      return {
        kind: "edit",
        id: params.get("id") || undefined,
        discovery: instrument,
      };
    case "sessions": {
      const period = params.get("period");
      return {
        kind: "sessions",
        period:
          period === "intraday" || period === "next_session"
            ? period
            : "after_close",
      };
    }
    case "alerts":
      return { kind: "alerts", symbol: instrument };
    case "settings":
      return { kind: "settings" };
    case "manual-chart":
      if (/^\d{6}\.(SH|SZ|BJ)$/.test(symbol))
        return { kind: "manual-chart", symbol };
      break;
    case "chart":
      if (instrument)
        return {
          kind: "chart",
          symbol: instrument,
          frozen: params.get("frozen") === "1",
        };
      break;
  }
  return { kind: "work" };
}

function pageHash(date: string, page: CoreReadingPage) {
  const params = new URLSearchParams({ date });
  if (page.kind !== "work") params.set("view", page.kind);
  if ("symbol" in page && page.symbol) params.set("instrument_id", page.symbol);
  if (page.kind === "pool") {
    if (page.group) params.set("instrument_id", page.group);
    if (page.archiveGroup) params.set("group_basis", "archive");
    if (page.direction) params.set("direction", page.direction);
  }
  if (page.kind === "archive" && page.tab) params.set("tab", page.tab);
  if (page.kind === "edit") {
    if (page.id) params.set("id", page.id);
    if (page.discovery) params.set("instrument_id", page.discovery);
  }
  if (page.kind === "sessions") params.set("period", page.period);
  if (page.kind === "alerts" && page.event) params.set("alert", page.event);
  if ((page.kind === "chart" || page.kind === "archive") && page.frozen)
    params.set("frozen", "1");
  return `#core-observation?${params}`;
}

type ReadingPosition = {
  scroll: number;
  windowScroll: number;
  focus?: string;
  details: boolean[];
};
type ReadingEntry = {
  hash: string;
  id?: number;
  from?: number;
  fromHash?: string;
};

function currentEntry(): ReadingEntry {
  if (typeof window === "undefined") return { hash: "" };
  const hash = window.location.hash;
  const saved = window.history.state?.coreReading as ReadingEntry | undefined;
  return saved?.hash === hash ? saved : { hash };
}

export function useCoreReadingNavigation(date: string, active: boolean) {
  const [entry, setEntry] = useState(currentEntry);
  const root = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<number, ReadingPosition>());
  const nextId = useRef(Date.now());
  const current = useRef(entry);
  current.current = entry;
  const page = readPage(date, entry.hash);

  function capture(id: number, origin?: string) {
    const node = document.activeElement;
    positions.current.set(id, {
      scroll: root.current?.closest("main")?.scrollTop || 0,
      windowScroll: window.scrollY,
      focus:
        origin ||
        (node instanceof HTMLElement && root.current?.contains(node)
          ? node.id
          : undefined),
      details: [...(root.current?.querySelectorAll("details") || [])].map(
        (item) => item.open,
      ),
    });
  }

  useLayoutEffect(() => {
    if (!active) return;
    const read = () => {
      const next = currentEntry();
      const previous = current.current;
      if (previous.hash === next.hash && previous.id === next.id) return;
      if (previous.id) capture(previous.id);
      current.current = next;
      setEntry(next);
    };
    read();
    window.addEventListener("popstate", read);
    window.addEventListener("hashchange", read);
    window.addEventListener("core-observation-alert-open", read);
    return () => {
      window.removeEventListener("popstate", read);
      window.removeEventListener("hashchange", read);
      window.removeEventListener("core-observation-alert-open", read);
    };
  }, [active, date]);

  useLayoutEffect(() => {
    if (!active || (!entry.id && page.kind === "work")) return;
    const position =
      entry.id === undefined ? undefined : positions.current.get(entry.id);
    let observer: MutationObserver | undefined;
    let expiry: number | undefined;
    const frame = requestAnimationFrame(() => {
      const target = root.current;
      if (!target) return;
      const heading = target.querySelector<HTMLElement>(
        "[data-core-reading-heading]",
      );
      const opener = () => {
        const element = position?.focus
          ? document.getElementById(position.focus)
          : null;
        return target.contains(element) && element?.getClientRects().length
          ? element
          : null;
      };
      const restore = (element: HTMLElement | null) => {
        if (position)
          target.querySelectorAll("details").forEach((item, i) => {
            if (position.details[i] !== undefined)
              item.open = position.details[i];
          });
        element?.focus({ preventScroll: true });
        target.closest("main")?.scrollTo(0, position?.scroll || 0);
        window.scrollTo(0, position?.windowScroll || 0);
      };
      const initial = opener();
      restore(initial || heading);
      if (!initial && position?.focus) {
        observer = new MutationObserver(() => {
          const element = opener();
          if (!element) return;
          observer?.disconnect();
          if (
            document.activeElement === heading ||
            document.activeElement === document.body
          )
            restore(element);
        });
        observer.observe(target, { childList: true, subtree: true });
        expiry = window.setTimeout(() => observer?.disconnect(), 2500);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.clearTimeout(expiry);
    };
  }, [active, entry.hash, entry.id, date]);

  function go(next: CoreReadingPage, origin?: string, replace = false) {
    const hash = pageHash(date, next);
    const before = currentEntry();
    if (before.hash === hash) return;
    nextId.current = Math.max(nextId.current, before.id || 0);
    const id = before.id || ++nextId.current;
    if (!replace) {
      capture(id, origin);
      window.history.replaceState(
        { ...window.history.state, coreReading: { ...before, id } },
        "",
      );
    }
    const target = {
      hash,
      id: ++nextId.current,
      from: replace ? before.from : id,
      fromHash: replace ? before.fromHash : before.hash,
    };
    const state = { ...window.history.state, coreReading: target };
    window.history[replace ? "replaceState" : "pushState"](state, "", hash);
    current.current = target;
    setEntry(target);
  }

  function back(fallback: CoreReadingPage) {
    if (entry.from && positions.current.has(entry.from)) window.history.back();
    else go(fallback, undefined, true);
  }

  return {
    page,
    go,
    back,
    root,
    previous: readPage(date, entry.fromHash || ""),
  };
}
