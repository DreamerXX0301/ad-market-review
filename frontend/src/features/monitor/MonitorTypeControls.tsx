import {
  MONITOR_LEGACY_TYPES,
  MONITOR_STRENGTH_TYPES,
  monitorType,
  monitorTypeOptions,
} from "./monitorTypes";
import type { MonitorTypeDomain } from "./monitorTypes";
import "./MonitorTypeControls.css";

export function MonitorTypeBadge({
  domain,
  value,
  label,
}: {
  domain: MonitorTypeDomain;
  value: unknown;
  label?: string;
}) {
  const item = monitorType(domain, value, label);
  return (
    <span
      className={`monitor-type-badge monitor-type-tone-${item.tone}`}
      data-monitor-type={item.key}
      title={item.label}
    >
      <span className="monitor-type-dot" aria-hidden="true" />
      <span>{item.label}</span>
    </span>
  );
}

export function MonitorTypeFilter({
  domain,
  value,
  onChange,
  values,
  counts,
  dayCounts,
  label,
  scopeLabel = "仅筛选当前已加载列表",
}: {
  domain: MonitorTypeDomain;
  value: string;
  onChange: (value: string) => void;
  values: unknown[];
  counts?: Record<string, number>;
  dayCounts?: Record<string, number>;
  label: string;
  scopeLabel?: string;
}) {
  const types = monitorTypeOptions(domain, values);
  const validCounts =
    counts &&
    Object.entries(counts).every(
      ([key, count]) =>
        types.some((item) => item.key === key) &&
        Number.isSafeInteger(count) &&
        count >= 0,
    );
  const counted = validCounts
    ? types.map((item) => ({ ...item, count: counts[item.key] ?? 0 }))
    : types;
  const options = [
    ...(domain === "event"
      ? [
          {
            key: "strength",
            label: "今日机会",
            tone: "up",
            count: counted.reduce(
              (total, item) =>
                total +
                (MONITOR_STRENGTH_TYPES.includes(item.key) ? item.count : 0),
              0,
            ),
          },
        ]
      : []),
    {
      key: "all",
      label: "全部",
      tone: "neutral",
      count: counted.reduce((total, item) => total + item.count, 0),
    },
    ...counted.filter(
      (item) =>
        domain !== "event" ||
        !MONITOR_LEGACY_TYPES.includes(item.key) ||
        (dayCounts?.[item.key] ?? item.count) > 0,
    ),
  ];
  return (
    <div className="monitor-type-filter" role="group" aria-label={label}>
      <div className="monitor-type-filter-heading">
        <strong>{label}</strong>
        {scopeLabel && <small>{scopeLabel}</small>}
      </div>
      <div className="monitor-type-filter-options">
        {options.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`monitor-type-option monitor-type-tone-${item.tone}`}
            aria-label={`${item.label}（${item.count}）`}
            aria-pressed={value === item.key}
            onClick={() => onChange(item.key)}
          >
            <span className="monitor-type-choice" aria-hidden="true">
              {value === item.key ? "✓" : <span className="monitor-type-dot" />}
            </span>
            <span className="monitor-type-option-label">{item.label}</span>
            <span className="monitor-type-count">{item.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
