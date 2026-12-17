import { Crosshair } from "lucide-react";
import { StudioSwitch } from "./StudioControls";
import { ChartSelect } from "../../components/ChartControls";
import type {
  WaveMode,
  WavePattern,
  WavePoint,
} from "../../components/wavePresentation";
import { num } from "../../lib/format";

const ranges = [
  { value: "turning", label: "仅转折" },
  { value: "latest", label: "最新结构" },
  { value: "up", label: "上涨候选" },
  { value: "down", label: "下跌候选" },
];

export default function DeskWave({
  kind,
  available = true,
  visible,
  setVisible,
  mode,
  changeMode,
  candidates,
  selected,
  selectedKey,
  select,
  turns,
  notice,
  locate,
  locateStructure,
}: {
  kind?: string;
  available?: boolean;
  visible: boolean;
  setVisible: (value: boolean) => void;
  mode: WaveMode;
  changeMode: (value: WaveMode) => void;
  candidates: WavePattern[];
  selected: WavePattern | undefined;
  selectedKey: string;
  select: (key: string) => void;
  turns: WavePoint[];
  notice?: string;
  locate: (date: string) => void;
  locateStructure: () => void;
}) {
  const turning = mode === "turning";
  const points = [...(turning ? turns : (selected?.points ?? []))].reverse();
  return (
    <div className="desk-tool-stack">
      <StudioSwitch
        label="波浪结构"
        note={(kind || "个股") + "图 · 仅当前会话"}
        checked={available && visible}
        disabled={!available}
        onChange={setVisible}
      />
      <div
        role="group"
        className="studio-seg studio-wave-mode"
        aria-label="波浪结构显示范围"
      >
        {ranges.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => {
              setVisible(true);
              changeMode(value as WaveMode);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {!turning && selected && (
        <>
          <label>
            结构起止日
            <ChartSelect
              label="选择波浪结构日期"
              value={selectedKey}
              onChange={(value) => {
                setVisible(true);
                select(value);
              }}
              options={[
                { value: "latest", label: "最近确认结构" },
                ...candidates.map((pattern) => ({
                  value: pattern.pattern_id,
                  label: `${pattern.start_date} → ${pattern.end_date}`,
                  description: pattern.has_correction
                    ? "含 ABC 修正"
                    : "五浪候选",
                })),
              ]}
            />
          </label>
          <div>
            <strong>
              {selected.label}
              {selected.has_correction ? " · 含 ABC" : ""}
            </strong>
            <small>确认于 {selected.confirmed_at}</small>
          </div>
          <button type="button" className="btn small" onClick={locateStructure}>
            缩放到选中结构
          </button>
        </>
      )}
      {turning ? (
        <div className="desk-tool-row">
          <strong>已确认转折</strong>
          <small>{points.length} 个</small>
        </div>
      ) : (
        !selected && (
          <p>当前范围没有确认的结构候选。切到「仅转折」可查已确认的高低点。</p>
        )
      )}
      <details>
        <summary>候选口径与规则</summary>
        <p>
          {notice ||
            "只连已确认的转折。上涨与下跌候选分别使用 1–5，ABC 只接在对应五浪后。"}
        </p>
        {selected && (
          <p>
            {selected.rules.join("。")}。{selected.scope}
          </p>
        )}
      </details>
      {turning && points.length === 0 && <p>当前区间没有已确认的转折。</p>}
      {points.map((point) => (
        <button
          key={point.date + ":" + point.label}
          type="button"
          className="desk-chart-layer desk-wave-point"
          onClick={() => {
            setVisible(true);
            locate(point.date);
          }}
        >
          <Crosshair size={17} />
          <span>
            {point.kind === "high" ? "高点" : "低点"} {num(point.price)}
            {!turning && " · " + point.label}
            <small>
              {point.date} · {point.confirmed_at} 确认
            </small>
          </span>
        </button>
      ))}
    </div>
  );
}
