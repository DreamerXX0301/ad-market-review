import { isCalendarDate } from "./marketDate";

export type MarketDateChoice = {
  date: string;
  mode: "manual" | "result";
} | null;

export const isIntradayReview = (route: string) =>
  route === "auction" || route === "noon" || route === "intraday";

const usesCurrentDate = (route: string) =>
  isIntradayReview(route) ||
  route === "news-events" ||
  route === "stock-popularity";

type ReviewCalendar = {
  today_session?: string;
  latest_review_date?: string | null;
};

/** Keep the Beijing clock separate from the day displayed on the shared review timeline. */
export function defaultReviewDate(
  latest: string,
  today: string,
  calendar?: ReviewCalendar | null,
) {
  if (!isCalendarDate(today)) return "";
  const retained = calendar?.latest_review_date;
  if (
    latest === today ||
    retained === today ||
    calendar?.today_session === "trading"
  )
    return today;
  // Older date directories have no calendar field. Missing snapshots alone never prove a holiday.
  const weekday = new Date(today + "T00:00:00Z").getUTCDay();
  if (
    weekday !== 0 &&
    weekday !== 6 &&
    calendar?.today_session !== "non_trading" &&
    calendar?.today_session !== "weekend"
  )
    return today;
  return (
    [latest, retained]
      .filter(
        (day): day is string => !!day && isCalendarDate(day) && day < today,
      )
      .sort()
      .at(-1) || today
  );
}

/** An explicit selection is shared; automatic defaults follow each page's data scope. */
export function marketViewDate(
  route: string,
  choice: MarketDateChoice,
  latest: string,
  today: string,
  reviewDay = defaultReviewDate(latest, today),
): string {
  if (choice && (choice.mode === "manual" || usesCurrentDate(route)))
    return choice.date;
  const value = isIntradayReview(route)
    ? reviewDay
    : usesCurrentDate(route)
      ? today
      : latest;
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

/** News and popularity can have weekend archives. Natural days never enter price series. */
export function newsCalendarDates(published: string[], today: string) {
  if (!isCalendarDate(today)) return published;
  const base = Date.parse(today + "T00:00:00Z");
  const days = Array.from({ length: 30 }, (_, i) =>
    new Date(base - i * 86400000).toISOString().slice(0, 10),
  );
  return [...new Set([...published, ...days])].sort();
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
