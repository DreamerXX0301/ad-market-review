import {
  MONITOR_SETUPS,
  MONITOR_SIGNAL_FILTERS,
  matchesMonitorEventType,
  monitorType,
  monitorTypeOptions,
} from "./monitorTypes";
import type { MonitorTypeDomain } from "./monitorTypes";
import type { Row } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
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

export function MonitorSignalPrice({
  row,
  historical = false,
}: {
  row: Row;
  historical?: boolean;
}) {
  const status = row.signal_status;
  const priceKnown =
    typeof row.today_price === "number" && Number.isFinite(row.today_price);
  const stateLabel =
    status === "quiet"
      ? "观察留档"
      : status === "faded"
        ? "已回落"
        : status === "pending"
          ? historical
            ? "后续待核验"
            : "保持待核验"
          : status === "active"
            ? historical
              ? "原日留档"
              : priceKnown
                ? "当前确认"
                : "当下报价待核验"
            : null;
  const stateTone =
    status === "faded"
      ? "down"
      : status === "pending"
        ? "warn"
        : status === "active" && priceKnown
          ? "up"
          : "info";
  return (
    <div className="monitor-signal-price">
      <span>
        触发 <strong>{num(row.latest_price, 2)}</strong>{" "}
        <b className={tone(row.change_pct)}>({percent(row.change_pct)})</b>
      </span>
      <span title={row.today_quote_reason || "当日最新留存采样"}>
        → {historical ? "当日留存" : "现"}{" "}
        <strong>{num(row.today_price, 2)}</strong>{" "}
        <b className={tone(row.today_change_pct)}>
          ({percent(row.today_change_pct)})
        </b>
      </span>
      {stateLabel && (
        <span
          className={`monitor-type-badge monitor-type-tone-${stateTone}`}
          title={row.signal_status_reason || undefined}
        >
          {stateLabel}
        </span>
      )}
    </div>
  );
}

export function MonitorSetupFilter({
  value,
  onChange,
  rows,
  availableOnly = false,
}: {
  value: string;
  onChange: (value: string) => void;
  rows: Row[];
  availableOnly?: boolean;
}) {
  const stockIds = new Set<string>();
  const bySetup = new Map<string, Set<string>>();
  for (const row of rows) {
    stockIds.add(row.instrument_id);
    const stageIds = bySetup.get(row.setup_stage) ?? new Set<string>();
    stageIds.add(row.instrument_id);
    bySetup.set(row.setup_stage, stageIds);
  }
  return (
    <div
      className="monitor-type-filter-options monitor-setup-filter"
      role="group"
      aria-label="战术形态"
    >
      {[
        { key: "all", label: "全部形态", tone: "neutral" },
        ...MONITOR_SETUPS.filter(
          ({ key }) => !availableOnly || bySetup.has(key) || key === value,
        ),
      ].map((item) => {
        const count =
          item.key === "all"
            ? stockIds.size
            : (bySetup.get(item.key)?.size ?? 0);
        return (
          <button
            type="button"
            key={item.key}
            className={`monitor-type-option monitor-type-tone-${item.tone}`}
            aria-pressed={value === item.key}
            disabled={!count && item.key !== "all" && value !== item.key}
            onClick={() => onChange(item.key)}
          >
            {item.label} <span className="monitor-type-count">{count}</span>
          </button>
        );
      })}
    </div>
  );
}

export function MonitorTypeFilter({
  domain,
  value,
  onChange,
  values,
  counts,
  signalCounts,
  label,
  scopeLabel = "仅筛选当前已加载列表",
}: {
  domain: MonitorTypeDomain;
  value: string;
  onChange: (value: string) => void;
  values: unknown[];
  counts?: Record<string, number>;
  signalCounts?: Record<string, number>;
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
  const options =
    domain === "event"
      ? MONITOR_SIGNAL_FILTERS.map((item) => ({
          ...item,
          count:
            signalCounts?.[item.key] ??
            counted.reduce(
              (total, type) =>
                total +
                (matchesMonitorEventType(type.key, item.key) ? type.count : 0),
              0,
            ),
        })).filter(
          (item) =>
            item.key !== "faded_or_weak" ||
            item.count > 0 ||
            value === item.key,
        )
      : [
          {
            key: "all",
            label: "全部",
            tone: "neutral",
            count: counted.reduce((total, item) => total + item.count, 0),
          },
          ...counted.filter(
            (item) =>
              domain !== "stock" || item.count > 0 || item.key === value,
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
