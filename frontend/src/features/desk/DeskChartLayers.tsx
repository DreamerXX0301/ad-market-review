import { Activity, Crosshair, Eye, EyeOff, History } from "lucide-react";
import { useState } from "react";
import { Destination } from "./StudioControls";

export type DeskChartLayer = {
  id: string;
  name: string;
  detail: string;
  note?: string;
  color: string;
  visible: boolean;
  setVisible: (visible: boolean) => void;
};

export type DeskChartEvidence = { date: string; name: string; detail?: string };

export function DeskChartEvidenceList({
  rows,
  empty,
  locate,
}: {
  rows: DeskChartEvidence[];
  empty: string;
  locate: (date: string) => void;
}) {
  const [limit, setLimit] = useState(20);
  if (!rows.length) return <p>{empty}</p>;
  return (
    <>
      <div className="desk-tool-row">
        <strong>可定位记录</strong>
        <small>{rows.length} 条</small>
      </div>
      <div>
        {rows.slice(0, limit).map((row) => (
          <button
            key={row.date + row.name + row.detail}
            type="button"
            className="desk-chart-layer"
            onClick={() => locate(row.date)}
          >
            <Crosshair size={15} />
            <span>
              <strong>{row.name}</strong>
              <small>{row.detail || row.date}</small>
            </span>
          </button>
        ))}
      </div>
      {rows.length > limit && (
        <button
          type="button"
          className="btn small"
          onClick={() => setLimit(limit + 20)}
        >
          显示更多记录
        </button>
      )}
    </>
  );
}

export default function DeskChartLayers({
  layers,
  onAll,
  events,
  indicators,
}: {
  layers: DeskChartLayer[];
  onAll: (visible: boolean) => void;
  events?: () => void;
  indicators: () => void;
}) {
  const visible = layers.filter((layer) => layer.visible).length;
  return (
    <div className="desk-tool-stack desk-chart-layers">
      <div className="desk-tool-row">
        <strong>逐条标注</strong>
        <small role="status">
          {visible} / {layers.length} 已显示
        </small>
      </div>
      {layers.length ? (
        <>
          <div className="desk-layer-actions">
            <button
              type="button"
              className="btn small"
              disabled={visible === layers.length}
              onClick={() => onAll(true)}
            >
              <Eye size={14} /> 全部显示
            </button>
            <button
              type="button"
              className="btn small"
              disabled={!visible}
              onClick={() => onAll(false)}
            >
              <EyeOff size={14} /> 全部隐藏
            </button>
          </div>
          <div role="group" aria-label="逐条标注">
            {layers.map((layer) => (
              <button
                key={layer.id}
                type="button"
                className="desk-chart-layer"
                aria-pressed={layer.visible}
                title={layer.note}
                onClick={() => layer.setVisible(!layer.visible)}
              >
                <i
                  aria-hidden="true"
                  style={{
                    backgroundColor: layer.visible
                      ? layer.color
                      : "var(--muted)",
                  }}
                />
                <span>
                  <strong>{layer.name}</strong>
                  <small>{layer.detail}</small>
                </span>
                {layer.visible ? (
                  <Eye size={16} aria-hidden="true" />
                ) : (
                  <EyeOff size={16} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          <p>
            {events
              ? "显示设置仅作用于本图。已保存的划线、事件依据和提醒保持原样。"
              : "显隐仅影响当前板块图。穿线记录可在「趋势」中核对。"}
          </p>
        </>
      ) : (
        <p>当前图没有可核验的标注。</p>
      )}
      {events && (
        <Destination
          icon={History}
          title="事件与标记"
          note="日线事件、入池、自选和历史策略锚点"
          action={events}
        />
      )}
      <Destination
        icon={Activity}
        title="指标与背离"
        note="金叉、死叉、顶底背离与量能标记"
        action={indicators}
      />
    </div>
  );
}
