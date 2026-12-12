import type { Row } from "../lib/api";

/** Only a validated server clock may relax discovery outside the auction window. */
export function auctionDiscoveryDelay(value: Row | null, hidden: boolean) {
  const fast = hidden ? 15_000 : 5_000;
  if (
    !value ||
    value.version !== "auction-automation-v1" ||
    value.timezone !== "Asia/Shanghai" ||
    typeof value.now !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.today || "") ||
    !/^\d{2}:\d{2}:\d{2}$/.test(value.start_time || "") ||
    !/^\d{2}:\d{2}:\d{2}$/.test(value.end_time || "")
  )
    return fast;
  const run = value.last_run;
  if (
    ["queued", "running", "waiting_retry"].includes(run?.state) &&
    (run?.date === value.today || !/^\d{4}-\d{2}-\d{2}$/.test(run?.date || ""))
  )
    return fast;
  const now = Date.parse(value.now);
  const start = Date.parse(`${value.today}T${value.start_time}+08:00`);
  const end = Date.parse(`${value.today}T${value.end_time}+08:00`);
  if (![now, start, end].every(Number.isFinite) || end <= start) return fast;
  if (new Date(now + 8 * 3_600_000).toISOString().slice(0, 10) !== value.today)
    return fast;
  if (now >= start - 60_000 && now <= end) return fast;
  // Even a currently disabled plan is checked quickly around its fixed window.
  const idle = hidden ? 60_000 : 30_000;
  return now < start - 60_000 ? Math.min(idle, start - 60_000 - now) : idle;
}
