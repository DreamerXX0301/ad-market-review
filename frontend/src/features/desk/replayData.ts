import {
  intradayChartSelection,
  sameDayReviewClose,
} from "../../components/intradayChartNavigation";
import {
  provisionalNoonBar,
  type NoonChartPreview,
} from "../../components/noonChartPreview";
import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { noonChartDate } from "../market/noonPresentation";
import { type Period, type PlotData, finite, indexNames } from "./deskData";
import { stages } from "./navigation";

export type ReplayAnchor = {
  date: string;
  slot: string;
  snapshot_id: string;
  available_at?: string | null;
  observed_at?: string | null;
};
export type ReplaySelection = NonNullable<ReturnType<typeof replaySelection>>;

function validTime(day: string, t: unknown): t is string {
  return (
    typeof t === "string" &&
    t.startsWith(day + "T") &&
    Number.isFinite(Date.parse(t))
  );
}
export function replaySelection(
  day: ReplayAnchor,
  id: string,
  dates: string[],
  comparison?: "close",
) {
  const {
    date,
    slot,
    snapshot_id: snapshotId,
    observed_at,
    available_at,
  } = day;
  if (
    !isCalendarDate(date) ||
    !/^\d{6}\.(SH|SZ|BJ)$/.test(id) ||
    id in indexNames ||
    !stages.some((s) => s !== "auction" && s === slot) ||
    typeof snapshotId !== "string" ||
    !/^[-a-z\d_]+$/i.test(snapshotId) ||
    (slot === "close"
      ? /^(intraday|noon)_/.test(snapshotId)
      : !/^(intraday|noon)_[a-z\d]/i.test(snapshotId)) ||
    (observed_at != null && !validTime(date, observed_at)) ||
    (available_at != null && !validTime(date, available_at)) ||
    (observed_at &&
      available_at &&
      Date.parse(observed_at) > Date.parse(available_at))
  )
    return null;
  const selection = intradayChartSelection(
    date,
    dates,
    noonChartDate(dates, date),
    {
      slot,
      snapshotId,
      retainObservation: true,
    },
  );
  if (!selection) return null;
  // A published date is the authority for an explicit close comparison. It
  // has no intraday quote ID, but still caps this drawer's local calendar.
  if (slot === "close" || comparison === "close")
    return dates.includes(date)
      ? { asOf: date, replayPoint: { date, time: "收盘" } }
      : null;
  if (!("replayPoint" in selection)) return null;
  return {
    ...selection,
    replayPoint: {
      ...selection.replayPoint,
      ...(observed_at && { observed_at }),
      ...(available_at && { available_at }),
    },
  };
}

/** A review may cite an earlier observation. Only the selected, published
 * close for the same day can add a separate formal chart to the evidence. */
export function reviewCloseSelection(
  origin: ReplayAnchor,
  selected: ReplayAnchor | undefined,
  id: string,
  dates: string[],
) {
  const close = sameDayReviewClose(origin, selected);
  return close && replaySelection(origin, id, dates)
    ? replaySelection(close, id, dates)
    : null;
}

export function replayFrames(origin: ReplayAnchor, timeline: Row | null) {
  const allowed = new Map<string, ReplayAnchor>();
  allowed.set(origin.slot, origin);
  if (timeline?.date !== origin.date || origin.slot === "close") return allowed;
  const all = [timeline.snapshots, timeline.anchors].flatMap((rows) =>
    Array.isArray(rows) ? rows : [],
  );
  for (const slot of stages) {
    if (slot === "auction" || slot === "close" || slot === origin.slot)
      continue;
    const matches = all.filter(
      (r) => r?.date === origin.date && r.slot === slot,
    );
    const copy = matches[0];
    if (
      matches.length !== 1 ||
      typeof copy.id !== "string" ||
      copy.id === origin.snapshot_id ||
      all.some((row) => row?.id === copy.id && row.slot !== slot) ||
      !validTime(origin.date, copy.collected_end_at) ||
      !copy.id.startsWith(slot === "noon" ? "noon_" : "intraday_")
    )
      continue;
    allowed.set(slot, {
      date: origin.date,
      slot,
      snapshot_id: copy.id,
      observed_at: copy.collected_end_at,
    });
  }
  return allowed;
}
export function replayPreview(
  data: NoonChartPreview | null,
  at: Omit<ReplayAnchor, "slot">,
  id: string,
) {
  if (
    data?.snapshot_id !== at.snapshot_id ||
    data.trade_date !== at.date ||
    !validTime(at.date, data.collected_end_at) ||
    (at.available_at &&
      (!validTime(at.date, at.available_at) ||
        Date.parse(data.collected_end_at) > Date.parse(at.available_at))) ||
    (at.observed_at &&
      (!validTime(at.date, at.observed_at) ||
        Date.parse(data.collected_end_at) !== Date.parse(at.observed_at)))
  )
    return null;
  const q = data.quote;
  // A verified missing quote may still carry a suspension or coverage reason.
  if (q === null) return data;
  if (
    !q ||
    q.instrument_id !== id ||
    ![q.open, q.high, q.low, q.latest_price].every((v) => finite(v) && v > 0) ||
    q.low > Math.min(q.open, q.latest_price) ||
    q.high < Math.max(q.open, q.latest_price) ||
    [q.volume, q.amount].some((v) => v != null && (!finite(v) || v < 0))
  )
    return null;
  return data;
}
export function checkedFrame(
  data: NoonChartPreview | null,
  at: ReplayAnchor,
  id: string,
) {
  const preview = replayPreview(data, at, id);
  return preview?.quote ? preview : null;
}
export function replayBars(
  chart: PlotData,
  id: string,
  period: Period,
  preview: NoonChartPreview | null,
) {
  const official = period === "D" ? chart.bars.slice(-60) : chart.bars;
  const temp = provisionalNoonBar(
    preview ?? undefined,
    { ...chart, instrument: { kind: "stock", instrument_id: id } },
    period,
  );
  // The temporary quote isn't a closed session. Never give it formal indicators.
  return { ...chart, bars: temp ? [...official, temp] : official } as PlotData;
}
