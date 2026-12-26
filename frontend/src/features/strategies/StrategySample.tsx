import type { Row } from "../../lib/api";
import {
  compareSample,
  pinSample,
  useSample,
  type Sample,
} from "./sampleReference";
import { checkLabel, checkDetails, decisionLabel } from "./strategyEvidence";
import "./StrategyWhy.css";

export function SelectSample({ sample }: { sample: Sample | null }) {
  const reference = useSample(sample?.target || "sector");
  if (!sample)
    return (
      <small className="sub">
        缺少同日可比原值或价格口径，无法用作策略对照。
      </small>
    );
  const selected =
    reference?.receipt === sample.receipt && reference.code === sample.code;
  return (
    <div className="why-select-sample">
      <button
        type="button"
        className="btn small"
        aria-pressed={selected}
        onClick={() => pinSample(sample.target, selected ? undefined : sample)}
      >
        {selected
          ? "移除对照样本"
          : reference
            ? "改用这条记录对照"
            : "选作策略对照"}
      </button>
      <small role="status">
        {selected
          ? "已选中 " +
            sample.date +
            " 的记录。回到策略编辑可逐项对照，刷新后清空。"
          : "只取本条记录的日线原值，在编辑器对照新门槛。"}
      </small>
    </div>
  );
}

export function SampleComparison({
  base,
  fields,
}: {
  base: Row;
  fields: Row[];
}) {
  const sector = !!base.sector_kind;
  const reference = useSample(sector ? "sector" : "stock");
  if (!reference) return null;
  const { rows, reason } = compareSample(reference, base);
  return (
    <section className="why-sample">
      <div>
        <b>旧样本对照</b>
        <button
          type="button"
          className="btn small"
          onClick={() => pinSample(reference.target)}
        >
          移除
        </button>
      </div>
      <small>
        {reference.name} · {reference.code} · {reference.date}{" "}
        {reference.source}
      </small>
      {reason && <span>{reason}</span>}
      {rows?.map(({ path, rule, actual, result, reason }) => (
        <div key={path}>
          <span>
            {checkLabel(rule, fields, sector)}
            <small>
              {reason ||
                checkDetails({ ...rule, actual, result }, sector).join(" · ")}
            </small>
          </span>
          <b className="why-state" data-outcome={String(result)}>
            {result == null ? "无法对照" : decisionLabel(result)}
          </b>
        </div>
      ))}
      <small>
        仅比较这条记录的日线数值条件，未重新筛选，不代表整体入选。样本不发送给模型。
      </small>
    </section>
  );
}
