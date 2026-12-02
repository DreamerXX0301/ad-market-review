import type { Candidate, CoreClassificationItem } from "./coreObservationApi";
import {
  classificationItems,
  featuredClassifications,
} from "./coreObservationPresentation";

const identity = (item: CoreClassificationItem) =>
  `${item.source}:${item.source_code}:${item.kind}`;
const sourceLabel = (source: string | null) =>
  source === "fuyao" ? "扶摇" : source || "来源未标明";

export function CoreClassificationTags({
  candidate,
  basis,
}: {
  candidate: Candidate;
  basis: string;
}) {
  const items = featuredClassifications(classificationItems(candidate, basis));
  return (
    <span className="core-classification-tags" aria-label="行业与概念归属">
      {items.length ? (
        items.map((item) => (
          <span
            key={identity(item)}
            data-kind={item.kind}
            title={`${item.kind === "industry" ? "行业" : "概念"} · ${sourceLabel(item.source)} ${item.source_code} · 采集 ${item.source_observed_date}`}
          >
            <small>{item.kind === "industry" ? "行业" : "概念"}</small>
            {item.name}
          </span>
        ))
      ) : (
        <span data-state="unknown">行业 / 概念待核验</span>
      )}
    </span>
  );
}

export function CoreClassificationDetails({
  candidate,
  basis,
}: {
  candidate: Candidate;
  basis: string;
}) {
  const items = classificationItems(candidate, basis);
  const value = candidate.classification;
  const valid = value?.date === basis && value.quote_date === basis;
  const hiddenCount = items.length - featuredClassifications(items).length;
  return (
    <details className="core-classification-details">
      <summary
        aria-label={
          items.length ? `查看 ${items.length} 项行业与概念归属详情` : undefined
        }
      >
        {hiddenCount
          ? `+${hiddenCount}`
          : items.length
            ? "归属来源"
            : "查看归属来源与缺口"}
      </summary>
      <div className="core-classification-body">
        <p>
          归属依据 {valid ? value.date : "待核验"} · 行情依据{" "}
          {basis || "待核验"}
        </p>
        {valid && value.source_snapshot_day && (
          <p>来源存档日 {value.source_snapshot_day}</p>
        )}
        {items.length ? (
          <ul>
            {items.map((item) => (
              <li key={identity(item)}>
                <strong>
                  {item.kind === "industry" ? "行业" : "概念"} · {item.name}
                </strong>
                <span>
                  {sourceLabel(item.source)} · {item.source_code} · 成员采集{" "}
                  {item.source_observed_date}
                </span>
                <small>
                  {item.members_complete === true
                    ? "该来源成员完整"
                    : "成员覆盖不完整或待核验"}
                  {item.historical_membership === true
                    ? " · 指定日成员记录"
                    : ""}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="core-note">
            {(valid && value?.reason) ||
              "指定日没有通过核验的成员归属；保留报价，不用最新成员补历史。"}
          </p>
        )}
        {valid && value.truncated && (
          <p>
            来源共 {value.total_count ?? "未知"} 项，此处仅显示已留存的{" "}
            {items.length} 项。
          </p>
        )}
        <p className="core-note">
          来源成员归属不代表主线地位、上涨原因或完整概念覆盖。交易资格标签只在此处完整保留。
        </p>
        {valid && value.source_snapshot_id && (
          <small className="core-classification-snapshot">
            来源 {value.source_snapshot_id}
          </small>
        )}
      </div>
    </details>
  );
}
