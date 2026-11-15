type CaptureWindow = { start_at?: unknown; end_at?: unknown };
type CaptureDay = {
  date?: string;
  today?: string;
  now?: unknown;
  session_state?: string;
  capture_window?: CaptureWindow;
};

function receiptTime(value: unknown, date: string) {
  return typeof value === "string" &&
    value.startsWith(`${date}T`) &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value)
    : NaN;
}

/** Compare scheduled bounds against the server receipt, without using the browser clock. */
export function reviewCapturePhase(
  view: CaptureDay | null | undefined,
  date: string,
  window = view?.capture_window,
) {
  if (!view || view.date !== date || !view.today) return "unverified";
  if (date > view.today) return "future";
  if (view.session_state === "non_trading") return "non_trading";
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (view.session_state !== "trading" && (weekday === 0 || weekday === 6))
    return "weekend";
  if (date < view.today) return "historical";
  const now = receiptTime(view.now, date);
  const start = receiptTime(window?.start_at, date);
  const end = receiptTime(window?.end_at, date);
  if (!Number.isFinite(now) || !(start < end)) return "unverified";
  return now < start ? "before" : now >= end ? "expired" : "open";
}

export function reviewCaptureTransitionDelay(
  view: CaptureDay | null,
  date: string,
) {
  const phase = reviewCapturePhase(view, date);
  const window = view?.capture_window;
  if (!window || (phase !== "before" && phase !== "open")) return null;
  const boundary = phase === "before" ? window.start_at : window.end_at;
  return receiptTime(boundary, date) - receiptTime(view.now, date);
}

export function recentRetainedReviewDate(
  value: unknown,
  selected: string,
  today?: string,
) {
  if (!today || !Array.isArray(value)) return "";
  return value.reduce<string>((latest, item) => {
    const date = item?.date;
    return item?.state === "available" &&
      typeof date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      date !== selected &&
      date <= today &&
      date > latest
      ? date
      : latest;
  }, "");
}
