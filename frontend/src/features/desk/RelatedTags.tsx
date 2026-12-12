import { useState } from "react";
import type { Row } from "../../lib/api";
import {
  relatedTopics,
  relationshipSample,
  sourceReason,
  type RelationshipScope,
} from "./relatedTopics";
import "./RelatedTags.css";

const labels = {
  industry: "行业",
  concept: "概念",
  manual: "人工题材",
  related: "关联题材",
};
const labelsByScope = {
  current: "当前归属",
  dated: "列表归属",
  frozen: "本次留档",
};
export default function RelatedTags({
  row,
  date,
  scope = "frozen",
  limit = 3,
  empty,
  compact = false,
  history,
  historyDay,
}: {
  history?: Row | null;
  historyDay?: string;
  row?: Row | null;
  date: string;
  scope?: RelationshipScope;
  limit?: number;
  empty?: string;
  compact?: boolean;
}) {
  const [opened, setOpened] = useState("");
  const items = relatedTopics(row, date, scope);
  const prior = sourceReason(history, historyDay, row?.instrument_id);
  if (!items.length && !prior)
    return (
      <span
        className="related-unknown"
        title={empty || "没有可核验的行业或题材记录，未用其他日期的名单替代"}
      >
        {empty || "归属待核"}
      </span>
    );
  const summary = relationshipSample(items, limit);
  const first = summary.filter((r) => r.kind === "industry").slice(0, 1);
  const visible = prior ? first : summary;
  const key = [
    scope,
    date,
    row?.instrument_id,
    prior?.date,
    prior?.reason,
    ...items.map((r) => [r.kind, r.name, r.date].join("·")),
  ].join("|");
  const open = opened === key;
  const omitted =
    Number.isSafeInteger(row?.omitted_count) && row && row.omitted_count > 0
      ? row.omitted_count
      : 0;
  const explain = prior ? prior.date + " · 来源涨停原因 · " + prior.reason : "";
  const title = [
    explain,
    ...items.map(
      (r) =>
        labels[r.kind] +
        " · " +
        r.name +
        (r.kind === "manual" ? " · 当前人工归属 · 核验日 " : " · 名单日期 ") +
        (r.date || "待核验"),
    ),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={"related-tags" + (compact ? " tight" : "")}>
      <button
        type="button"
        className="related-toggle"
        title={title}
        aria-expanded={open}
        aria-label={
          (open ? "收起" : "展开") +
          "行业与题材 · " +
          visible.map((r) => r.name).join("、") +
          (prior ? " · " + explain : "") +
          " · " +
          items.length +
          " 项"
        }
        onClick={(e) => {
          e.stopPropagation();
          setOpened(open ? "" : key);
        }}
      >
        {visible.map((r) => (
          <span key={r.kind + r.name} data-relation={r.kind}>
            {r.name}
          </span>
        ))}
        {prior && (
          <span data-relation="reason">
            <small>{prior.date.slice(5)} 涨停</small>
            {prior.head}
          </span>
        )}
        {items.length + omitted > visible.length && (
          <span className="related-more">
            +{items.length + omitted - visible.length}
          </span>
        )}
      </button>
      {open && (
        <span className="related-detail" onClick={(e) => e.stopPropagation()}>
          {prior && (
            <span className="related-evidence">
              <b>
                {prior.date} · 涨停原因
                {prior.height
                  ? prior.height === 1
                    ? " · 首板"
                    : " · " + prior.height + " 连板"
                  : ""}
              </b>{" "}
              {prior.reason}
              <small>来源涨停池原文，区别于行业与概念归属</small>
            </span>
          )}
          {!!items.length && (
            <strong>
              {labelsByScope[scope]} · {date}
            </strong>
          )}
          {items.map((r) => (
            <span key={r.kind + r.name}>
              <b>{labels[r.kind]}</b> {r.name}
              <small>
                {r.source === "fuyao" ? "扶摇 · " : ""}
                {r.kind === "manual"
                  ? "当前人工归属 · 核验日"
                  : "名单日期"}{" "}
                {r.date || "待核验"}
              </small>
            </span>
          ))}
          {omitted > 0 && <small>另有 {omitted} 项未载入</small>}
        </span>
      )}
    </span>
  );
}
