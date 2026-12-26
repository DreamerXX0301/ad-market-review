/** Pin a shortcut to the original quote, independent of the page's current tab. */
export type TrendTarget = {
  symbol: string;
  name?: string;
  date?: string;
  through?: string;
  alert?: boolean;
  trigger?: {
    at: number;
    price: number;
    change: number | null;
    title?: string;
  };
  samples?: boolean;
};
const dateKey = /^\d{4}-\d{2}-\d{2}$/;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function validTarget(t: TrendTarget) {
  return (
    /^[0-9]{6}\.(SH|SZ|BJ)$/.test(t.symbol) &&
    (t.date === undefined || dateKey.test(t.date)) &&
    (t.through === undefined || (!!t.date && clock.test(t.through))) &&
    (!t.alert || !!t.through) &&
    (!t.trigger ||
      (t.alert &&
        !!t.date &&
        alertCutoff(t.date, t.trigger.at) === t.through &&
        Number.isFinite(t.trigger.price) &&
        t.trigger.price > 0))
  );
}
export function slotCutoff(
  date: string,
  slot: string,
  observed?: string | null,
) {
  if (!dateKey.test(date) || typeof slot !== "string") return null;
  let time =
    slot === "noon"
      ? "11:30"
      : slot === "close"
        ? "15:00"
        : /^\d{4}$/.test(slot)
          ? slot.slice(0, 2) + ":" + slot.slice(2)
          : slot;
  if (!clock.test(time) || time < "09:30" || time > "15:00") return null;
  if (observed != null) {
    if (
      !observed.startsWith(date + "T") ||
      !Number.isFinite(Date.parse(observed))
    )
      return null;
    const cn = /([+-]\d\d:\d\d|Z)$/.test(observed)
      ? new Date(Date.parse(observed) + 8 * 3_600_000).toISOString()
      : observed;
    if (!cn.startsWith(date + "T")) return null;
    if (cn.slice(11, 16) < time) time = cn.slice(11, 16);
  }
  return time >= "09:30" ? time : null;
}
export function alertCutoff(day: string, first: number | null) {
  if (
    !dateKey.test(day) ||
    first == null ||
    !Number.isSafeInteger(first) ||
    first <= 0 ||
    first > 8e15
  )
    return null;
  const cn = new Date(first + 8 * 3_600_000).toISOString();
  if (!cn.startsWith(day + "T")) return null;
  const time = cn.slice(11, 16);
  return time < "09:30" ? null : time > "15:00" ? "15:00" : time;
}
export function sessionPath(target: TrendTarget) {
  if (!validTarget(target)) throw new Error("分时的证券、日期或时段无效");
  const params = new URLSearchParams({ instrument_id: target.symbol });
  if (target.date) params.set("date", target.date);
  if (target.through) params.set("through", target.through);
  return "/market/stock-tape/session?" + params;
}
