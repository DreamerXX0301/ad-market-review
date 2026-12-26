import { useLayoutEffect, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { useChartPreferences } from "../../../components/useChartPreferences";
import { MinuteReplay } from "../../desk/MinuteReplay";
import {
  AmountToggle,
  MinutePlot,
  TrendReadout,
  type PlotSettings,
} from "../../desk/MinutePlot";
import type { StrengthWindow } from "./comparisonMinutes";
import type { Line } from "./comparisonGrid";
import "../../desk/StockTape.css";
import "./strengthMinutes.css";

/** Render the desk's own chart without mounting a second data-fetching hook. */
export default function StrengthMinutes({
  row,
  view,
  compare,
  mask,
}: {
  row: Line;
  view: StrengthWindow;
  compare: () => void;
  mask: (value: boolean) => void;
}) {
  const { preferences } = useChartPreferences();
  const [settings, change] = useState<PlotSettings>(() => ({
    metric: preferences.stockMinuteMetric,
    kd: null,
    macd: false,
  }));
  const [cutoff, seek] = useState<string | null>(null);
  const [focus, read] = useState<number | null>(null);
  const replaying = cutoff !== null;
  useLayoutEffect(() => {
    mask(replaying);
    return () => mask(false);
  }, [mask, replaying]);
  const { tape } = row;
  const last = tape.points.at(-1)!;
  const missing = tape.receipt?.missing_times?.length ?? 0;
  const caption =
    view.kind === "live"
      ? "盘中留存至 " + last.time
      : tape.step === 5
        ? tape.points.length + " 根 5 分钟柱 · 按收盘价绘制"
        : tape.receipt?.line_only
          ? tape.points.length + " 个分时点 · 收盘留档"
          : tape.points.length +
            " 根 1 分钟柱" +
            (missing ? " · 缺 " + missing + " 分钟留空" : "");
  return (
    <section
      className="stock-minutes cp-st-minutes"
      aria-label={row.name + "分时走势"}
    >
      <header className="minute-header">
        <strong>{tape.step === 5 ? "5 分钟走势" : "分时走势"}</strong>
        <span className="cp-st-proof">{caption}</span>
        <AmountToggle settings={settings} change={change} />
        <button
          type="button"
          className="cp-st-range"
          onClick={compare}
          title="切换至区间统计，可设定起点并查看回落、反弹和封板记录"
        >
          <ChartNoAxesCombined size={14} />
          区间统计
        </button>
      </header>
      {view.kind === "close" ? (
        <MinuteReplay
          key={tape.receipt?.sha256}
          mode="line"
          windowData={view.data}
          cutoff={cutoff}
          seek={seek}
          settings={settings}
        />
      ) : (
        <>
          <TrendReadout
            previous
            row={view.rows[focus ?? -1] ?? view.rows.at(-1)!}
          />
          <MinutePlot
            line
            multi={false}
            settings={settings}
            rows={view.rows}
            total={241}
            focus={focus}
            read={read}
          />
          <div className="minute-meta">
            <span>昨收 {row.base?.toFixed(2)}</span>
            {tape.issue && <span>{tape.issue}</span>}
            <span>
              {tape.provider} · 未复权 · 采集 {tape.received?.slice(11, 19)}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
