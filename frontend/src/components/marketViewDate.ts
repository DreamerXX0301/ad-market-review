import { isCalendarDate } from "./marketDate";

export type MarketDateChoice = {
  date: string;
  mode: "manual" | "result";
} | null;

export const isIntradayReview = (route: string) =>
  route === "auction" || route === "noon" || route === "intraday";

const usesCurrentDate = (route: string) =>
  isIntradayReview(route) || route === "news-events";

/** An explicit selection is shared; automatic defaults follow each page's data scope. */
export function marketViewDate(
  route: string,
  choice: MarketDateChoice,
  latest: string,
  today: string,
): string {
  if (choice && (choice.mode === "manual" || usesCurrentDate(route)))
    return choice.date;
  const value = usesCurrentDate(route) ? today : latest;
  return isCalendarDate(value) ? value : "";
}

/** Completing a task must not overwrite a date the user deliberately selected. */
export function completedReviewDate(
  choice: MarketDateChoice,
  target: unknown,
  today = "",
): MarketDateChoice {
  if (choice?.mode === "manual") return choice;
  if (target === today) return null;
  return typeof target === "string" && isCalendarDate(target)
    ? { date: target, mode: "result" }
    : choice;
}

export type LadderView = "height" | "theme" | "mainlines" | "nodes";

export function linkedLadderView(hash: string): LadderView {
  const [route, query] = hash.split("?", 2);
  const view = route === "#ladder" && new URLSearchParams(query).get("view");
  return view === "theme" || view === "mainlines" || view === "nodes"
    ? view
    : "height";
}

/** Only registered market routes share an explicitly selected date. */
export function linkedMarketDate(hash: string, routes: ReadonlySet<string>) {
  const [route, query] = hash.replace(/^#/, "").split("?", 2);
  if (!routes.has(route === "flow" ? "sectors" : route || "market"))
    return null;
  const date = new URLSearchParams(query).get("date");
  return date && isCalendarDate(date) ? date : null;
}

export function marketPageLink(
  route: string,
  date?: string,
  view?: LadderView,
) {
  const search = new URLSearchParams();
  if (date) search.set("date", date);
  if (route === "ladder" && view && view !== "height") search.set("view", view);
  return `#${route}${search.size ? `?${search}` : ""}`;
}
