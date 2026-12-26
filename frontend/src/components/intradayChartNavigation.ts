export type IntradayReplayPoint = {
  date: string;
  time: string;
  observed_at?: string | null;
  available_at?: string | null;
};

type Selection = {
  slot: string;
  snapshotId?: string;
  closingDate?: string;
  retainObservation?: boolean;
};

const validDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
};

type Observation = {
  date: string;
  slot: string;
  snapshot_id: string;
  available_at?: string | null;
  observed_at?: string | null;
};

/** Only an explicitly selected formal close can add a same-day chart.
 * Never infer it from the latest date in the app or change the source proof. */
export function sameDayReviewClose<T extends Observation>(
  origin: Observation,
  selected?: T | null,
): T | null {
  if (
    selected?.slot !== "close" ||
    !validDay(selected.date) ||
    origin.date !== selected.date ||
    !/^(0935|0945|1000|1030|1100|noon|1330|1400|1430)$/.test(origin.slot) ||
    !(origin.slot === "noon" ? /^noon_[\w-]+$/ : /^intraday_[\w-]+$/).test(
      origin.snapshot_id,
    ) ||
    !/^[\w-]+$/.test(selected.snapshot_id || "") ||
    /^(intraday|noon)_/.test(selected.snapshot_id) ||
    !origin.available_at ||
    !selected.available_at ||
    !(Date.parse(origin.available_at) <= Date.parse(selected.available_at))
  )
    return null;
  for (const p of [origin, selected]) {
    if (
      !p.available_at?.startsWith(p.date + "T") ||
      (p.observed_at != null &&
        (!p.observed_at.startsWith(p.date + "T") ||
          !(Date.parse(p.observed_at) <= Date.parse(p.available_at))))
    )
      return null;
  }
  return selected;
}

/** 主线回放只叠加原档。普通表格仍优先打开观察日的正式收盘。 */
export function intradayChartSelection(
  day: string,
  published: string[],
  previousClose: string | null,
  selection?: Selection,
) {
  if (!validDay(day)) return null;
  const closed =
    published.includes(day) ||
    selection?.closingDate === day ||
    selection?.slot === "close";
  if (closed && (!selection?.retainObservation || selection.slot === "close"))
    return { asOf: day };
  if (!previousClose || !validDay(previousClose) || previousClose >= day)
    return null;
  const snapshot = selection?.snapshotId;
  if (selection?.retainObservation) {
    const noon = selection.slot === "noon";
    if (!snapshot?.startsWith(noon ? "noon_" : "intraday_")) return null;
    const time = noon
      ? "午评"
      : /^([01]\d|2[0-3])[0-5]\d$/.test(selection.slot)
        ? selection.slot.slice(0, 2) + ":" + selection.slot.slice(2)
        : "盘中";
    return {
      asOf: previousClose,
      replayPoint: { date: day, time },
      ...(noon
        ? { noonSnapshotId: snapshot }
        : { intradaySnapshotId: snapshot }),
    };
  }
  return {
    asOf: previousClose,
    ...(selection?.slot === "noon" && snapshot
      ? { noonSnapshotId: snapshot }
      : {}),
    ...(snapshot?.startsWith("intraday_")
      ? { intradaySnapshotId: snapshot }
      : {}),
  };
}
