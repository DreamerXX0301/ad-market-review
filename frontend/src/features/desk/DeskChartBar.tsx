import ChartAction from "./ChartAction";
import {
  ChartNoAxesCombined,
  Ellipsis,
  Eye,
  EyeOff,
  Layers,
  Layers2,
  PencilLine,
  Ruler,
  SlidersHorizontal,
  TrendingUp,
  Waves,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import type { Period } from "./deskData";
import { periods } from "./deskData";
import "./DeskChart.css";
import "./DeskInspector.css";

const tools = {
  layers: ["图层", "图层与标注", Layers],
  trend: ["趋势", "自动趋势线", TrendingUp],
  ma: ["价托", "价托 / 价压与金蜘蛛", Layers2],
  wave: ["波浪", "波浪结构", Waves],
  volume: ["量价", "量价参考", ChartNoAxesCombined],
  draw: ["划线", "划线与提醒", PencilLine],
  settings: ["偏好", "图表偏好", SlidersHorizontal],
  tools: ["更多", "行情与证据", Ellipsis],
} as const;
const more = {
  quote: "本根行情",
  event: "事件与标记",
  signals: "指标与背离",
  gaps: "数据缺口",
  chip: "筹码分布",
  list: "同组标的",
  range: "区间测量",
} as const;
export type ToolView = keyof typeof tools | keyof typeof more | null;
export function editsMainPlot(view: ToolView) {
  return (
    view !== null &&
    ((view in tools && view !== "tools") ||
      view === "event" ||
      view === "range")
  );
}
export function DeskToolHeading({
  view,
  close,
}: {
  view: NonNullable<ToolView>;
  close: () => void;
}) {
  const title =
    view in more
      ? more[view as keyof typeof more]
      : tools[view as keyof typeof tools][1];
  return (
    <header className="desk-tool-heading">
      <strong>{title}</strong>
      <button
        className="icon-btn"
        type="button"
        aria-label={"收起" + title}
        onClick={close}
      >
        <X size={17} />
      </button>
    </header>
  );
}
type Props = {
  period: Period;
  onPeriodChange?: (p: Period) => void;
  tape?: ReactNode;
  minute?: boolean;
  basis: ReactNode;
  zoom: ReactNode;
  annotations: boolean;
  clean: boolean;
  cleanBlocked: string;
  toggleClean: () => void;
  view: ToolView;
  change: (v: ToolView) => void;
  lines: number;
  trend: boolean;
  ma?: boolean;
  wave: boolean;
  volume: boolean;
  canMeasure: boolean;
  measuring: boolean;
  measure: () => void;
};
export default function DeskChartBar({
  period,
  onPeriodChange,
  tape,
  minute,
  basis,
  zoom,
  annotations,
  clean,
  cleanBlocked,
  toggleClean,
  view,
  change,
  lines,
  trend,
  ma,
  wave,
  volume,
  canMeasure,
  measuring,
  measure,
}: Props) {
  const toggle = (next: ToolView) => change(view === next ? null : next);
  const chartTools = minute ? null : (
    <>
      <div className="desk-canvas-tools" role="group" aria-label="看图工具">
        <ChartAction
          type="button"
          data-control="clean"
          aria-label={clean ? "恢复原图" : "净图"}
          aria-pressed={clean}
          aria-keyshortcuts="C"
          disabled={!!cleanBlocked}
          hint={
            cleanBlocked ||
            (clean
              ? "恢复图层、划线和读数浮窗。快捷键 C"
              : "暂藏分析标注、划线和浮窗，保留均线、涨跌停与副图。再点还原，快捷键 C")
          }
          onClick={toggleClean}
        >
          {clean ? <Eye size={16} /> : <EyeOff size={16} />}
          <span className="desk-clean-label">{clean ? "还原" : "净图"}</span>
        </ChartAction>
        {(Object.keys(tools) as (keyof typeof tools)[]).map((key) => {
          if (
            (key === "draw" && !annotations) ||
            (key === "trend" && !trend) ||
            (key === "ma" && ma === undefined) ||
            (key === "wave" && !wave) ||
            (key === "volume" && !volume)
          )
            return null;
          const [label, description, Icon] = tools[key];
          return (
            <button
              key={key}
              data-control={key}
              aria-label={label}
              type="button"
              aria-expanded={view === key}
              aria-pressed={key === "ma" ? !clean && ma : undefined}
              title={
                description +
                (clean && editsMainPlot(key) ? " · 打开将退出净图" : "")
              }
              onClick={() => toggle(key)}
            >
              <Icon size={16} />
              <span className="desk-control-label">{label}</span>
              {key === "layers" && (
                <span className="desk-layer-count" aria-hidden={clean}>
                  {lines}
                </span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          data-control="range"
          aria-label={measuring ? "退出测量" : "测量"}
          aria-expanded={view === "range"}
          aria-pressed={measuring}
          disabled={!canMeasure}
          title="选择两根完整 K 线测量区间"
          onClick={measure}
        >
          <Ruler size={15} />
          <span className="desk-control-label">
            {measuring ? "退出测量" : "测量"}
          </span>
        </button>
      </div>
      {zoom}
    </>
  );
  return (
    <div className="desk-canvas-bar">
      <div className="desk-canvas-basis">
        {onPeriodChange && (
          <div className="segmented" role="group" aria-label="K线周期">
            {(Object.keys(periods) as Period[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={!minute && key === period}
                className={!minute && key === period ? "active" : ""}
                onClick={() => onPeriodChange(key)}
              >
                {periods[key]}
              </button>
            ))}
          </div>
        )}
        {tape}
        {!minute && basis}
      </div>
      {chartTools}
    </div>
  );
}
