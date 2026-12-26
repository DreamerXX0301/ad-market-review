import type { Row } from "../../lib/api";
import { chartIndicatorAvailability } from "../../components/chartIndicatorPresentation";
import { BOLL_PERIOD } from "../../components/chartBoll";
import { finite, type Scene, type Subplot } from "./studioGeometry";

/** Use the BOLL window actually returned to the browser. The oscillator
 * warm-up counter can include earlier closes that are absent from this chart. */
export function paneIndicatorGap(scene: Scene, bar: Row, pane: Subplot) {
  if (
    (bar.noon_provisional || bar.intraday_provisional) &&
    (pane === "boll" || pane === "kdj" || pane === "macd")
  ) {
    return { label: "快照", reason: "正式行情截至 " + scene.data.as_of };
  }
  if (pane === "boll") {
    const point = scene.boll.get(bar.date);
    if (!point || [point.upper, point.middle, point.lower].every(finite))
      return null;
    const forming = bar.week_closed === false || bar.month_closed === false;
    const label =
      point.warmupBars > 0 && point.warmupBars < BOLL_PERIOD
        ? `预热 ${point.warmupBars}/${BOLL_PERIOD}`
        : forming
          ? "形成中"
          : bar.complete === false
            ? "覆盖不足"
            : "待核验";
    return { label, reason: point.reason || "轨道缺少连续可比收盘价" };
  }
  if (pane !== "macd" && pane !== "kdj") return null;
  const fields =
    pane === "macd"
      ? ["macd_dif", "macd_dea", "macd_hist"]
      : ["kdj_k", "kdj_d"];
  const gap = chartIndicatorAvailability(bar, fields, scene.period);
  return gap.missing.length ? gap : null;
}
