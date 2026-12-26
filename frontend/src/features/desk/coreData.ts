import {
  knownNumber,
  memberInGroup,
  manualTime,
  type ManualGroupSelection,
  type ManualItem,
  type ManualSession,
  type ManualSlot,
} from "../core-observation/coreManualApi";
export const coreTabs = (cadence: string) =>
  [
    ["members", "观察名单"],
    ["auction", "核心竞价"],
    ["intraday", cadence],
    ["close", "盘后总结"],
    ["suggestions", "系统候选组"],
    ["settings", "采集设置"],
  ] as const;
export function official(r?: ManualItem, day?: string) {
  return r?.close &&
    r.close.date === day &&
    knownNumber(r.close.price) &&
    r.close.price > 0
    ? r.close
    : null;
}
export function coreSnapshot(rows: ManualItem[], day: string) {
  const data = rows.map((r) => ({
    name: r.name,
    value: official(r, day)?.change_pct,
  }));
  const full = data
    .filter((r): r is { name: string; value: number } => knownNumber(r.value))
    .sort((a, b) => b.value - a.value);
  return {
    count: full.length,
    up: full.filter((r) => r.value > 0).length,
    flat: full.filter((r) => r.value === 0).length,
    down: full.filter((r) => r.value < 0).length,
    best: full[0],
    worst: full.at(-1),
  };
}
export function dropFromHigh(r: ManualItem, day: string) {
  const close = official(r, day),
    obs = r.close_observation;
  if (
    obs?.state !== "official" ||
    !close ||
    !knownNumber(close.price) ||
    !knownNumber(obs.high) ||
    obs.high <= 0 ||
    obs.high < close.price
  )
    return null;
  return (close.price / obs.high - 1) * 100;
}
export function orderCore(rows: ManualItem[], day: string, sort: string) {
  const key = (r: ManualItem) =>
    sort === "gain"
      ? official(r, day)?.change_pct
      : sort === "high"
        ? dropFromHigh(r, day)
        : r.pullback?.change_pct;
  return [...rows].sort((a, b) => {
    const x = key(a),
      y = key(b);
    if (!knownNumber(x) || !knownNumber(y))
      return Number(!knownNumber(x)) - Number(!knownNumber(y));
    if (sort === "gain") return y - x;
    return (
      (sort === "pullback"
        ? Number(b.pullback?.basis === "official_close") -
          Number(a.pullback?.basis === "official_close")
        : 0) || x - y
    );
  });
}
export function slotStatus(slot: ManualSlot) {
  if (
    [
      "partial",
      "succeeded",
      "recorded",
      "available",
      "observed",
      "complete",
    ].includes(slot.status)
  )
    return "saved";
  if (
    [
      "disabled",
      "closed",
      "holiday",
      "market_closed",
      "non_trading_day",
      "empty_pool",
      "off",
      "calendar_unknown",
      "waiting_calendar",
    ].includes(slot.status)
  )
    return "off";
  return "missing";
}
export function scopedSlots(
  session: ManualSession,
  group: ManualGroupSelection,
) {
  return [...session.slots]
    .sort((a, b) => manualTime(a.slot).localeCompare(manualTime(b.slot)))
    .map((slot) => {
      const rows = slot.items.filter((r) => memberInGroup(r, group));
      const observed = rows.filter(
        (r) => knownNumber(r.price) && r.price > 0,
      ).length;
      const expected =
        group.kind === "all" ? slot.coverage?.expected : rows.length || null;
      const state = slotStatus(slot);
      return {
        slot,
        rows,
        observed,
        expected,
        state,
        hasGap:
          state === "missing" ||
          (state === "saved" &&
            ((slot.status === "partial" && group.kind === "all") ||
              (expected != null && observed < expected))),
      };
    });
}
export function reasonText(value?: string | null) {
  const labels: Record<string, string> = {
    stale_or_future_source: "来源时刻过早或晚于本档",
    missing_quote: "未留存有效报价",
    invalid_price: "报价待核验",
    missing: "缺少来源",
    unknown: "待核验",
  };
  return value ? labels[value] || value : "";
}

/** 同档比较只使用该档及紧邻原档。旧价不会成为最新变化。 */
export type FocusFilter = "all" | "hot" | "up" | "down" | "gap";
export function coreFocus(
  item: ManualItem | undefined,
  slot: ManualSlot | undefined,
) {
  const latest = item?.session_reading?.latest ?? item?.roster_reading;
  const fresh =
    !!slot &&
    !!latest &&
    latest.slot === slot.slot &&
    ["succeeded", "partial"].includes(slot.status);
  const step =
    fresh && latest.previous_slot && knownNumber(latest.step_pct)
      ? latest.step_pct
      : null;
  const turnover = step != null && step > 0;
  const falling = step != null && step < 0;
  const hot = !!item?.hot;
  return {
    step,
    latest,
    fresh,
    hot,
    up: turnover,
    down: falling,
    gap: !fresh,
    all: true,
  };
}
export function hotTopics(row?: ManualItem | null) {
  const source = row?.related?.topics?.length ? row.related : row?.hot;
  const items =
    source?.topics?.map((t) => ({ ...t, observed_date: t.membership_date })) ||
    [];
  return {
    instrument_id: row?.instrument_id,
    themes: items,
    omitted_count: Math.max(0, (source?.total ?? 0) - items.length),
  };
}
export function slotWindow<T>(
  values: T[],
  selected: T | undefined,
  limit = 11,
) {
  if (values.length <= 48) return values;
  const start = Math.min(
    values.length - limit,
    Math.max(0, values.indexOf(selected!) - Math.floor(limit / 2)),
  );
  return values.slice(start, start + limit);
}

/** 只比较同一留档、同一来源和名单日期的可核成员，不把本池当作整个板块。 */
export function corePeers(
  anchor: ManualItem,
  rows: ManualItem[],
  slot: ManualSlot | undefined,
) {
  if (
    !slot ||
    !coreFocus(anchor, slot).fresh ||
    !knownNumber(anchor.change_pct)
  )
    return [];
  const keys = (item: ManualItem) => {
    const list = hotTopics(item).themes.filter(
      (t) => t.source && t.code && t.membership_date,
    );
    const data = new Map(
      list.map((t) => [
        [t.source, t.kind, t.code, t.membership_date].join("|"),
        t.name,
      ]),
    );
    for (const event of item.hot?.origins || []) {
      if (
        event.kind === "topic" &&
        event.source_sha256 &&
        event.topic_id &&
        event.round_id
      )
        data.set(
          [event.source_sha256, event.topic_id, event.round_id].join("|"),
          event.name,
        );
    }
    return data;
  };
  const pivot = keys(anchor);
  const result = [];
  for (const item of rows) {
    if (
      item.instrument_id === anchor.instrument_id ||
      !coreFocus(item, slot).fresh ||
      !knownNumber(item.change_pct)
    )
      continue;
    const matching = [...keys(item)]
      .filter(([key, name]) => pivot.get(key) === name)
      .map(([, name]) => name);
    if (matching.length)
      result.push({
        item,
        names: [...new Set(matching)],
        gap: item.change_pct - anchor.change_pct,
      });
  }
  return result.sort((a, b) => b.gap - a.gap);
}
