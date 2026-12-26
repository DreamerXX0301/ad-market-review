import type { Row } from "../../lib/api";
import { percent, tone } from "../../lib/format";

export const sourceName = (source: string) =>
  source === "sse_main" || source === "sse_star"
    ? "上交所"
    : source === "eastmoney_lhb"
      ? "东财龙虎榜"
      : source === "cninfo"
        ? "公司公告"
        : "来源待核";

export function DisclosureSource({ event }: { event: Row }) {
  const source = sourceName(event.source);
  let url = "";
  if (
    event.source === "cninfo" &&
    /^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d{8,16}\.PDF$/.test(
      event.document_url,
    )
  ) {
    url = event.document_url;
  } else if (event.source === "sse_star" || event.source === "sse_main") {
    const params = new URLSearchParams({
      secCode: event.code,
      secAbbr: event.name,
      refType: event.source_type,
      tradeDate: event.trigger_date.replaceAll("-", ""),
    });
    url =
      "https://www.sse.com.cn/disclosure/diclosure/ycjyxx/" +
      (event.source === "sse_star" ? "star" : "main") +
      "/detail.shtml?" +
      params;
  }
  return url ? (
    <a
      className="ab-source"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title={
        "查看" +
        event.name +
        " " +
        event.trigger_date +
        " " +
        event.label +
        " · " +
        source
      }
      aria-label={
        event.name +
        " " +
        event.trigger_date +
        " " +
        event.label +
        " · " +
        source
      }
    >
      {source} ↗
    </a>
  ) : (
    <span title={event.source_type}>{source}</span>
  );
}

export function RuleTag({ event }: { event: Row }) {
  const title = [
    event.period_start && event.period_start + " 至 " + event.trigger_date,
    event.measured_pct != null && "披露偏离 " + percent(event.measured_pct),
    sourceName(event.source),
    event.source_type,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className="ab-rule" data-direction={event.direction} title={title}>
      {event.label}
    </span>
  );
}

export function MeasuredDeviation({ event }: { event: Row }) {
  if (event.measured_pct == null) return null;
  return (
    <>
      {" · 实际 "}
      <span data-tone={tone(event.measured_pct)}>
        {percent(event.measured_pct)}
      </span>
    </>
  );
}

export function TriggerCell({ row }: { row: Row }) {
  const rules: Row[] = row.trigger_rules || [];
  if (
    !rules.length &&
    /^(?:11\d{4}\.SH|12\d{4}\.SZ)$/.test(row.instrument_id) &&
    /转债$/.test(row.name)
  )
    return <span className="ab-muted">转债 · 未核对转债规则</span>;
  if (!rules.length)
    return (
      <span className="ab-muted">
        {row.event_type === "严重异动" ? "具体规则待核" : "未披露具体规则"}
      </span>
    );
  return (
    <span className="ab-trigger">
      {rules.map((event) => (
        <RuleTag key={event.rule} event={event} />
      ))}
      <small>
        {row.trigger_date} ·{" "}
        {rules.length === 1 ? (
          <DisclosureSource event={rules[0]} />
        ) : (
          rules.map((event, i) => (
            <span key={event.rule}>
              {i > 0 && " / "}
              <DisclosureSource event={event} />
            </span>
          ))
        )}
        {rules.length === 1 && <MeasuredDeviation event={rules[0]} />}
        {row.trigger_direction === "unknown" && " · 方向待核"}
      </small>
    </span>
  );
}

export function SupplierCell({ row }: { row: Row }) {
  return (
    <span className="ab-supplier">
      {row.event_type || "标签待核"}
      {row.provider_count > 1 && (
        <small title="合并相同证券、规则和监控区间的重复记录">
          ×{row.provider_count}
        </small>
      )}
      {row.risk_marker && (
        <span title="仅为来源简称中的风险警示标识">{row.risk_marker}</span>
      )}
    </span>
  );
}

export const directions = [
  ["all", "全部"],
  ["up", "向上"],
  ["down", "向下"],
  ["unknown", "方向待核"],
] as const;

export function inDirection(row: Row, selected: string, field: string) {
  return selected === "all" || (row[field] || "unknown") === selected;
}

export function DirectionFilter({
  rows,
  value,
  change,
  field,
  label,
}: {
  rows: Row[];
  value: string;
  change: (value: string) => void;
  field: string;
  label: string;
}) {
  return (
    <div className="ab-direction" role="group" aria-label={label}>
      {directions.map(([key, text]) => (
        <button
          type="button"
          key={key}
          aria-pressed={value === key}
          data-direction={key}
          onClick={() => change(key)}
        >
          {text} <b>{rows.filter((r) => inDirection(r, key, field)).length}</b>
        </button>
      ))}
    </div>
  );
}

export function MonitorFilters({
  rows,
  direction,
  change,
  marker,
  choose,
}: {
  rows: Row[];
  direction: string;
  change: (value: string) => void;
  marker: string;
  choose: (value: string) => void;
}) {
  return (
    <div className="ab-filters">
      <DirectionFilter
        rows={rows}
        value={direction}
        change={change}
        field="trigger_direction"
        label="名单异动方向"
      />
      <div className="ab-markers" role="group" aria-label="来源简称标识">
        <button
          type="button"
          aria-pressed={marker === "st"}
          onClick={() => choose(marker === "st" ? "" : "st")}
        >
          带 ST 标识 {rows.filter((r) => r.risk_marker).length}
        </button>
        <button
          type="button"
          aria-pressed={marker === "plain"}
          onClick={() => choose(marker === "plain" ? "" : "plain")}
        >
          隐藏 ST
        </button>
      </div>
    </div>
  );
}

export function matchesMonitor(row: Row, direction: string, marker: string) {
  return (
    inDirection(row, direction, "trigger_direction") &&
    (!marker || (marker === "st" ? !!row.risk_marker : !row.risk_marker))
  );
}

// Keep the API's raw counts and order. One identical interval can represent
// simultaneous rules, and showing the same set of labels twice is misleading.
export function monitorIntervals(rows: Row[]) {
  const output: Row[] = [];
  const seen = new Map<string, Row>();
  for (const row of rows) {
    if (!row.instrument_id || !row.start_date || !row.end_date) {
      output.push(row);
      continue;
    }
    const key = JSON.stringify([
      row.instrument_id,
      row.name,
      row.observed_date,
      row.event_type,
      row.start_date,
      row.end_date,
      row.trigger_label,
    ]);
    const earlier = seen.get(key);
    if (earlier) {
      earlier.provider_count++;
    } else {
      const entry = { ...row, provider_count: 1 };
      output.push(entry);
      seen.set(key, entry);
    }
  }
  return output;
}
