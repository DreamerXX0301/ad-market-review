import { useEffect, useState } from "react";

export const linkKeys = [
  "mainline_date",
  "slot",
  "snapshot_id",
  "topic",
  "round_id",
  "event",
];

export const slotPattern = /^(09[34]5|10[03]0|1100|noon|1330|1400|1430|close)$/;

// An observation link selects a scheduled slot, never an unverified snapshot or event.
export function readObservationSlot(date: string, hash = window.location.hash) {
  const [route, query] = hash.split("?");
  if (route !== "#intraday") return null;
  const args = new URLSearchParams(query);
  const slot = args.get("slot");
  if (
    args.get("date") !== date ||
    !slot ||
    !slotPattern.test(slot) ||
    args.getAll("slot").length !== 1 ||
    args.getAll("date").length !== 1 ||
    linkKeys.some((key) => key !== "slot" && args.has(key))
  )
    return null;
  return slot;
}

/** Only repair old timeline URLs. Evidence, chapters and task links keep their exact date. */
export function plainReviewStage(route: string, hash: string, date: string) {
  if (!["market", "auction", "noon", "intraday"].includes(route)) return null;
  const [path, query] = hash.split("?", 2);
  if (path !== "#" + route) return null;
  const args = new URLSearchParams(query);
  if (args.get("date") !== date) return null;
  if (args.size === 1) return { slot: "" };
  const slot = readObservationSlot(date, hash);
  return args.size === 2 && slot ? { slot } : null;
}

// A return from the assistant selects a saved close chapter, never an
// arbitrary query, snapshot or position in the source records.
export function readCloseReturn(
  date: string,
  hash = typeof window === "undefined" ? "" : window.location?.hash || "",
) {
  const [route, query] = hash.split("?", 2);
  const params = new URLSearchParams(query);
  if (
    params.getAll("date").length !== 1 ||
    params.get("date") !== date ||
    params.getAll("panel").length !== 1 ||
    (route === "#noon"
      ? params.has("slot")
      : readObservationSlot(date, hash) !== "close")
  )
    return;
  const panel = params.get("panel");
  if (
    panel === "focus" ||
    panel === "ledger" ||
    panel === "rotation" ||
    panel === "compare" ||
    panel === "forecast"
  )
    return panel;
}

// Both layouts can follow a review receipt without a simultaneous intraday
// snapshot. Classic displays the two sides together in its focus chapter.
export function readMarketChapter(
  date: string,
  hash = typeof window === "undefined" ? "" : window.location?.hash || "",
) {
  const [route, query] = hash.split("?", 2);
  const params = new URLSearchParams(query);
  if (
    route !== "#market" ||
    params.getAll("date").length !== 1 ||
    params.get("date") !== date ||
    params.getAll("panel").length !== 1 ||
    linkKeys.some((key) => params.has(key))
  )
    return;
  const panel = params.get("panel");
  if (panel === "compare") return "focus";
  if (panel === "branches") return "themes";
  if (
    panel === "focus" ||
    panel === "ledger" ||
    panel === "rotation" ||
    panel === "learning" ||
    panel === "forecast"
  )
    return panel;
}

// Optional anchor inside a dated observation. Never construct a history API key from the URL.
export function readThemeTarget(date: string, slot: string, hash: string) {
  if (readObservationSlot(date, hash) !== slot) return null;
  const args = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
  const keys = args.getAll("theme");
  if (
    ["time", "open", "chart", "case", "point", "demo"].some((k) =>
      args.has(k),
    ) ||
    args.getAll("chapter").length !== 1 ||
    args.get("chapter") !== "themes" ||
    keys.length > 1 ||
    (keys.length === 1 && (!keys[0].trim() || keys[0].length > 128))
  )
    return null;
  const panels = args.getAll("panel");
  return {
    key: keys[0] as string | undefined,
    ...(keys.length === 1 &&
    panels.length === 1 &&
    (panels[0] === "renewal" || panels[0] === "transition")
      ? { panel: panels[0] as "renewal" | "transition" }
      : {}),
  };
}

export function setLinkedTheme(
  date: string,
  slot: string,
  open: boolean,
  key?: string,
) {
  const hash = window.location.hash;
  const [route, query] = hash.split("?");
  const args = new URLSearchParams(query);
  const dated =
    open &&
    route === "#intraday" &&
    args.size === 1 &&
    args.get("date") === date &&
    slotPattern.test(slot);
  if (dated) args.set("slot", slot);
  else if (readObservationSlot(date, hash) !== slot) return;
  if (open) args.set("chapter", "themes");
  else args.delete("chapter");
  if (open && key) args.set("theme", key);
  else args.delete("theme");
  args.delete("panel");
  window.history.replaceState(window.history.state, "", "#intraday?" + args);
}

export function useReviewChapter<K extends string>(date: string, slot: string) {
  function initial() {
    const target =
      typeof window === "undefined"
        ? null
        : readThemeTarget(date, slot, window.location.hash);
    const panel =
      slot === "close" && (readCloseReturn(date) || readMarketChapter(date));
    return {
      chapter: (target
        ? "themes"
        : panel && panel !== "compare"
          ? panel
          : "focus") as K,
      theme: target?.key,
    };
  }
  const [view, update] = useState(initial);
  useEffect(() => {
    function navigate() {
      if (
        readObservationSlot(date) === slot ||
        (slot === "close" && (readCloseReturn(date) || readMarketChapter(date)))
      )
        update(initial());
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [date, slot]);
  function change(chapter: K) {
    if (chapter === view.chapter) return;
    setLinkedTheme(date, slot, chapter === "themes");
    update({ chapter, theme: undefined });
  }
  return [view.chapter, change, view.theme] as const;
}
