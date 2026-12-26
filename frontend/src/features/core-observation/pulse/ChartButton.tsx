import { useContext } from "react";
import { ChartCandlestick } from "lucide-react";
import { intradayChartSelection } from "../../../components/intradayChartNavigation";
import { noonChartDate } from "../../market/noonPresentation";
import { ChartBridge, type ChartTarget } from "./ChartBridge";
import type { Stamp } from "./model";

export function chartTarget(
  stamp: Stamp,
  dates: string[],
  id: string,
  peers: string[] = [],
): ChartTarget | null {
  const { date, slot, source, observed, available } = stamp;
  if (
    !stamp.known ||
    !source ||
    !/^[\w.-]+$/.test(source) ||
    !/^\d{6}\.(?:SH|SZ|BJ)$/.test(id)
  )
    return null;
  if (slot === "close") {
    if (!dates.includes(date) || !source.startsWith("market-")) return null;
    const group = Array.from(new Set([id, ...peers]));
    return {
      asOf: date,
      navigation: {
        source: "market",
        label: "核心观察",
        asOf: date,
        maxChartDate: date,
        scopeKey: JSON.stringify(["core", date, group]),
        items: group.map((id) => ({ id })),
      },
    };
  }
  if (
    !/^(0935|0945|1000|1030|1100|noon|1330|1400|1430)$/.test(slot) ||
    !observed?.startsWith(date + "T") ||
    !available?.startsWith(date + "T") ||
    !(Date.parse(observed) <= Date.parse(available))
  )
    return null;
  const pick = intradayChartSelection(date, dates, noonChartDate(dates, date), {
    slot,
    snapshotId: source,
    retainObservation: true,
  });
  if (!pick || !("replayPoint" in pick) || !pick.replayPoint) return null;
  return {
    ...pick,
    replayPoint: {
      ...pick.replayPoint,
      observed_at: observed,
      available_at: available,
    },
  };
}

export default function ChartButton({
  stamp,
  id,
  peers,
  compact = false,
}: {
  stamp: Stamp;
  id: string;
  peers?: string[];
  compact?: boolean;
}) {
  const bridge = useContext(ChartBridge);
  const target = bridge && chartTarget(stamp, bridge.dates, id, peers);
  return (
    <button
      type="button"
      className={compact ? "cp-link cp-fullchart" : "cp-btn cp-fullchart"}
      title={
        !target
          ? "缺少对应的行情日或原始快照"
          : stamp.slot === "close"
            ? "查看完整日、周、月 K 线和已留存的分时"
            : "截至上一交易日，叠加当前盘中快照"
      }
      disabled={!target}
      onClick={(e) => {
        e.stopPropagation();
        if (target) bridge?.open(id, target);
      }}
    >
      <ChartCandlestick size={15} />
      {compact ? "K 线" : "完整 K 线"}
    </button>
  );
}
