import {
  latestManualSlot,
  type ManualGroup,
  type ManualItem,
  type ManualMember,
  type ManualQuote,
  type ManualSession,
  type ManualSlot,
} from "../coreManualApi";

// Optional fields are present on the minute archive. Older five-minute captures omit them.
type Sample = ManualSlot & {
  received_at?: string | null;
  interval_minutes?: number;
};
type Group = ManualGroup & { automatic?: boolean };
type DatedItem = ManualItem & {
  roster_reading?: {
    slot: string;
    label?: string;
    step_pct?: number | null;
    previous_slot?: string | null;
  } | null;
  related?: {
    topics: { kind: string; name: string; membership_date: string }[];
  };
  hot?: { first_slot: string; origins: { name: string; id?: string }[] } | null;
};
export type RosterSource = "all" | "hand" | "hot" | "day" | "past";
export type RosterRow = {
  id: string;
  member: ManualMember;
  current?: ManualMember;
  archived?: DatedItem;
  dayGroups: Group[];
  hot: boolean;
  hotSince?: string;
  sample?: { slot: string; price: number; pct?: number | null };
  fresh: boolean;
  step: number | null;
  pullback: number | null;
  close: ManualItem["close"];
  label?: string;
};
const filled = (s: Sample) =>
  s.status === "succeeded" || s.status === "partial";
const priceKnown = (r?: ManualQuote) =>
  r?.price != null && r.price > 0 && Number.isFinite(r.price);
function cutoff(day: string, key: string) {
  const time = key === "noon" ? "11:30" : key.slice(0, 2) + ":" + key.slice(2);
  return { time, end: Date.parse(day + "T" + time + ":00+08:00") + 60000 };
}
function minutes(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  return 60 * h + m;
}
function adjacent(older: Sample, newer: Sample) {
  const step = newer.interval_minutes ?? 5;
  return (
    filled(older) &&
    filled(newer) &&
    step === (older.interval_minutes ?? 5) &&
    minutes(newer.slot) - minutes(older.slot) === step &&
    !(older.slot < "13:00" && newer.slot >= "13:00")
  );
}
export function fromSource(row: RosterRow, source: RosterSource) {
  switch (source) {
    case "hand":
      return !!row.current;
    case "hot":
      return row.hot;
    case "day":
      return !!row.archived;
    case "past":
      return !!row.archived && !row.current && !row.hot;
    default:
      return true;
  }
}

/** An unpinned watchlist follows its own collection cadence. A pinned replay
 * reconstructs membership from the frozen slots and never reads end-of-day facts. */
export function rosterAt(
  current: ManualMember[],
  archive: ManualSession | null,
  day: string,
  slot: string,
) {
  const session = archive?.date === day ? archive : null;
  const bound =
    slot === "close" || slot === "latest" ? null : cutoff(day, slot);
  const atClose =
    !bound && (slot === "close" || session?.summary?.state === "closed");
  const frozen: Sample[] = session?.slots ?? [];
  // Keep gaps in the timeline. Both the row and its evidence dialog must
  // observe the same cutoff, even for a batch received after the minute.
  const slots: Sample[] = bound
    ? frozen
        .filter((s) => s.slot <= bound.time)
        .map((s) => {
          if (
            [s.received_at, s.observed_at].some(
              (t) => t && !(Date.parse(t) < bound.end),
            )
          )
            return {
              slot: s.slot,
              status: "unavailable",
              groups: [],
              items: [],
            };
          const items = s.items.filter(
            (q: ManualQuote & { received_at_ms?: number | null }) =>
              (!q.sampled_at || Date.parse(q.sampled_at) < bound.end) &&
              (q.received_at_ms == null || q.received_at_ms < bound.end),
          );
          if (s.items.length && !items.length)
            return {
              slot: s.slot,
              status: "unavailable",
              groups: [],
              items: [],
            };
          return items.length === s.items.length ? s : { ...s, items };
        })
    : frozen;
  const active: Sample | undefined = latestManualSlot(slots);
  const rows = new Map<string, RosterRow>();
  const add = (m: ManualMember): RosterRow => {
    const row: RosterRow = {
      id: m.instrument_id,
      member: m,
      dayGroups: [],
      hot: false,
      fresh: false,
      step: null,
      pullback: null,
      close: null,
    };
    rows.set(row.id, row);
    return row;
  };
  for (const member of current)
    (rows.get(member.instrument_id) ?? add(member)).current = member;
  const names = new Map(session?.items.map((m) => [m.instrument_id, m]));
  const groups = new Map<string, Group>();
  // Compact slots carry group_ids, while the names of automatic sources are in
  // the session directory. Only resolve ids actually seen in a retained slot.
  const directory = new Map<string, Group>(
    session?.groups.map((g) => [g.id, g]),
  );
  const present = new Map<string, ManualMember>();
  const firstHot = new Map<string, string>();
  let previous: Sample | undefined;
  let priorSlot: string | undefined;
  for (const s of slots) {
    if (!filled(s)) {
      previous = undefined;
      continue;
    }
    if (s === active && previous && adjacent(previous, s))
      priorSlot = previous.slot;
    for (const g of s.groups) groups.set(g.id, g);
    for (const quote of s.items) {
      const id = quote.instrument_id;
      const m = names.get(id);
      if (!m) continue;
      const member = {
        instrument_id: id,
        name: quote.name || m.name,
        group_ids: quote.group_ids || [],
      };
      for (const key of member.group_ids) {
        const g = directory.get(key);
        if (!groups.has(key) && g?.automatic) groups.set(key, g);
        if (!firstHot.has(id) && groups.get(key)?.automatic)
          firstHot.set(id, s.slot);
      }
      present.set(id, member);
      if (!priceKnown(quote)) continue;
      const row = rows.get(id) ?? add(member);
      const continuity = (quote as ManualQuote & { continuity?: string })
        .continuity;
      if (
        s === active &&
        priorSlot &&
        row.sample?.slot === priorSlot &&
        (!continuity || continuity === "continuous_batch_samples")
      ) {
        row.step = (quote.price! / row.sample.price - 1) * 100;
      }
      row.sample = { slot: s.slot, price: quote.price!, pct: quote.change_pct };
      row.fresh = active === s;
    }
    previous = s;
  }
  if (!bound) for (const g of session?.groups ?? []) groups.set(g.id, g);
  const dated: DatedItem[] = bound
    ? Array.from(present.values())
    : (session?.items ?? []);
  for (const m of dated) {
    const row = rows.get(m.instrument_id) ?? add(m);
    row.archived = m;
    row.dayGroups = m.group_ids.flatMap((id) =>
      groups.has(id) ? [groups.get(id)!] : [],
    );
    row.hot = !!m.hot || row.dayGroups.some((g) => g.automatic);
    if (row.hot) row.hotSince = m.hot?.first_slot ?? firstHot.get(row.id);
    if (bound) continue;
    const latest = (m.roster_reading ?? m.session_reading?.latest) as
      | {
          slot: string;
          label?: string;
          step_pct?: number | null;
          previous_slot?: string | null;
        }
      | null
      | undefined;
    if (latest && latest.slot === active?.slot && row.fresh) {
      row.label = latest.label;
      if ("step_pct" in latest)
        row.step =
          row.step != null && latest.previous_slot === priorSlot
            ? (latest.step_pct ?? null)
            : null;
    }
    row.pullback = m.pullback?.change_pct ?? null;
    if (
      atClose &&
      m.close?.date === day &&
      m.close.price != null &&
      m.close.price > 0
    )
      row.close = m.close;
  }
  return {
    rows: [...rows.values()],
    active,
    slots,
    groups: [...groups.values()],
    atClose,
    limited: !!bound,
    saved: slots.filter(filled).length,
  };
}
