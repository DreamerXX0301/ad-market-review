import type { Row } from "../../lib/api";
import { sectorCoverage } from "./sectorChartPresentation";

/** Daily archive coverage is independent of the number of weekly/monthly bars. */
export default function SectorChartCoverage({ data }: { data: Row }) {
  const coverage = sectorCoverage(data);
  const count = (value: number | null) =>
    value == null ? "待核验" : value + " 日";
  return (
    <div className="desk-tool-stack sector-chart-coverage">
      <strong>板块日行情覆盖</strong>
      <div className="desk-tool-row">
        <span>计划窗口</span>
        <strong>{coverage.window}</strong>
      </div>
      <div className="desk-tool-row">
        <span>实际报价</span>
        <strong>{coverage.observed}</strong>
      </div>
      <div className="desk-tool-row">
        <span>有报价 / 计划交易日</span>
        <strong>
          {count(coverage.observedCount)} / {count(coverage.expectedCount)}
        </strong>
      </div>
      <div className="desk-tool-row">
        <span>缓存截至</span>
        <strong>{coverage.cacheDay}</strong>
      </div>
      {coverage.projected && <p>已从较晚缓存截到观察日，再计算本图指标。</p>}
      <div className="desk-tool-row">
        <span>缺少日行情</span>
        <strong>{count(coverage.missing)}</strong>
      </div>
      {coverage.dates.length > 0 && (
        <details>
          <summary>查看缺报价日期</summary>
          <p>{coverage.dates.join("、")}</p>
        </details>
      )}
      <div className="desk-tool-row">
        <span>成交量未知</span>
        <strong>{count(coverage.volumeUnknown)}</strong>
      </div>
      <div className="desk-tool-row">
        <span>成交额未知</span>
        <strong>{count(coverage.amountUnknown)}</strong>
      </div>
      <p>
        同花顺板块指数 ·
        原始点位。缺报价可能来自可获取历史的边界，无法据此推断板块设立日。成员档案单独判断。成交量沿用来源单位，成交额为人民币元。
      </p>
    </div>
  );
}
