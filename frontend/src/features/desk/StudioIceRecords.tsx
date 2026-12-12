import { integer, num } from "../../lib/format";
import { DeskChartEvidenceList } from "./DeskChartLayers";
import { iceRule, isBreadthIce } from "./studioBreadth";
import type { Scene } from "./studioGeometry";

export function StudioIceRecords({
  scene,
  locate,
}: {
  scene: Scene;
  locate: (date: string) => void;
}) {
  if (
    !scene.isIndex ||
    scene.sector ||
    scene.data.instrument?.instrument_id !== "000001.SH"
  )
    return null;
  const rows = scene.bars
    .filter(isBreadthIce)
    .reverse()
    .map((bar) => ({
      date: bar.date,
      name: bar.date + " · 冰点 · 上涨 " + integer(bar.advancers) + " 家",
      detail:
        "广度温度 " +
        num(bar.breadth_temperature) +
        " · 可比率 " +
        num(bar.breadth_coverage_pct) +
        "%",
    }));
  return (
    <details className="studio-ice-records">
      <summary>
        沪深上涨家数 · 冰点{rows.length > 0 && " " + rows.length + " 次"}
      </summary>
      <p>
        {iceRule}
        广度温度为上涨家数占可比家数的百分比，可比家数含上涨、下跌和平盘。可比率以留存沪深个股主表数量作为保守上界核验。
      </p>
      <p>
        {scene.period !== "D" &&
          "周月 K 只显示每根柱最后一个实际报价日的读数。"}
        日期密集时保留圆点，放大后可逐日查看。冰点不代表已见底。
      </p>
      <DeskChartEvidenceList
        rows={rows}
        locate={locate}
        empty="本图没有已核验的冰点记录。"
      />
    </details>
  );
}
