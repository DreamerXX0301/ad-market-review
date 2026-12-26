import { useMemo, useState } from "react";
import type { Row } from "../../lib/api";
import {
  checkDate,
  checkDetails,
  checkLabel,
  decisionLabel,
} from "./strategyEvidence";
import { isHiddenConditionRule } from "./historicalRules";
import "./StrategyWhy.css";

type Proof = {
  value?: Row;
  sector: boolean;
  fields: Row[];
  eventClose?: number;
};

function Branch({
  value,
  sector,
  fields,
  eventClose,
  chosen = false,
}: Proof & { chosen?: boolean }) {
  if (!value) return null;
  const parts = Array.isArray(value) ? value : value.checks;
  const children = Array.isArray(parts) && !value.type ? parts : null;
  const state = decisionLabel(value.result);
  const any = ["ANY", "OR"].includes(value.logic);
  if (children?.length) {
    return (
      <div className="why-group" data-chosen={chosen || undefined}>
        <div className="why-relation">
          {any
            ? "任一满足即可"
            : ["ALL", "AND"].includes(value.logic)
              ? "需全部满足"
              : "判断明细"}
          {Object.hasOwn(value, "result") &&
            " · " +
              (value.result === true
                ? "已通过"
                : value.result === false
                  ? "未通过"
                  : "待核验")}
          {chosen && " · 命中分支"}
        </div>
        {children.map((child: Row, i: number) => (
          <Branch
            key={i}
            value={child}
            fields={fields}
            sector={sector}
            eventClose={eventClose}
            chosen={any && value.result === true && child.result === true}
          />
        ))}
      </div>
    );
  }
  if (isHiddenConditionRule(value))
    return <div className="why-check">{checkLabel(value, fields, sector)}</div>;
  const info = checkDetails(value, sector, eventClose);
  const observed = checkDate(value);
  return (
    <div className="why-check" data-chosen={chosen || undefined}>
      <div>
        <span className="why-state" data-outcome={String(value.result)}>
          {state}
        </span>
        <b>{checkLabel(value, fields, sector)}</b>
        {chosen && <em>命中分支</em>}
      </div>
      {(observed || info.length > 0) && (
        <small>{[observed, ...info].filter(Boolean).join(" · ")}</small>
      )}
    </div>
  );
}

export default function StrategyWhy({
  title,
  ...props
}: Proof & { title: string }) {
  const value = props.value;
  const present =
    value && (Array.isArray(value) ? value.length : Object.keys(value).length);
  return (
    <section className="strategy-why">
      <h3>{title}</h3>
      {present ? (
        <Branch {...props} />
      ) : (
        <small>未留存逐项依据，无法还原当时的判断。</small>
      )}
    </section>
  );
}

export function conditionFrequencies(
  rows: Row[],
  sector: boolean,
  fields: Row[],
) {
  const map = new Map<
    string,
    { name: string; failed: number; unknown: number }
  >();
  let absent = 0;
  for (const row of rows) {
    const found = new Set<string>();
    const visit = (item: Row, path: string) => {
      if (!item || typeof item !== "object") return;
      const children = Array.isArray(item) ? item : item.checks;
      if (!item.type && Array.isArray(children)) {
        children.forEach((child: Row, i: number) =>
          visit(child, path ? path + "." + (i + 1) : String(i + 1)),
        );
        return;
      }
      if (
        (!item.field && !item.type) ||
        !Object.hasOwn(item, "result") ||
        isHiddenConditionRule(item)
      )
        return;
      const name =
        (path || "1") +
        " · " +
        [
          checkDate({
            period:
              item.observation_period || item.period || item.indicator_period,
          }),
          checkLabel(item, fields, sector),
        ]
          .filter(Boolean)
          .join(" · ");
      if (found.has(name)) return;
      found.add(name);
      const bucket = map.get(name) || { name, failed: 0, unknown: 0 };
      if (item.result === false) bucket.failed++;
      else if (item.result == null) bucket.unknown++;
      map.set(name, bucket);
    };
    visit(row.checks, "");
    if (!found.size) absent++;
  }
  return {
    absent,
    items: [...map.values()].sort(
      (a, b) => b.failed - a.failed || b.unknown - a.unknown,
    ),
  };
}

export function ResultBreakdown({
  rows,
  sector,
  fields,
}: {
  rows: Row[];
  sector: boolean;
  fields: Row[];
}) {
  const [open, show] = useState(false);
  const stats = useMemo(
    () => (open ? conditionFrequencies(rows, sector, fields) : null),
    [open, rows, fields, sector],
  );
  if (!rows.length) return null;
  return (
    <details className="why-stats" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>哪些条件未通过 · 当前分类 {rows.length} 项</summary>
      {stats && (
        <div>
          <p>
            按已载入的当前分类逐项统计，搜索不改变统计范围。一次判断可有多条未满足，任一满足组还可能由其他分支命中，不能相加当作淘汰总数。
          </p>
          {stats.items.map((item) => (
            <div className="why-bucket" key={item.name}>
              <span>{item.name}</span>
              <span>未满足 {item.failed}</span>
              <span>待核验 {item.unknown}</span>
            </div>
          ))}
          {!!stats.absent && (
            <p>{stats.absent} 项没有可展示的逐项依据，未计入条件次数。</p>
          )}
        </div>
      )}
    </details>
  );
}
