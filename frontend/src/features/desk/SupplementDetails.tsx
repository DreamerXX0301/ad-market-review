import type { Row } from "../../lib/api";
import { supplementCoverageView } from "../data/dataPresentation";
import { Metrics, Note } from "./Prototype";

// Shared by the data center and private source settings. Keep this module
// independent of configuration components and their dedicated assets.
export function SupplementDetails({ data: d }: { data?: Row }) {
  const c = supplementCoverageView(d);
  if (!d || !c.date) return <Note>暂无已核验的公开补充档案。</Note>;
  const range = (v: typeof c.up) =>
    [
      v.label,
      v.covered != null && v.total != null ? v.covered + " / " + v.total : "—",
      v.gapLabel,
    ] as [string, string, string];
  return (
    <div className="stack">
      <h3>
        {c.date} · {d.name || "公开接口与历史池"}
      </h3>
      <Metrics
        rows={[
          [
            "封板明细",
            Number.isInteger(d.seal_rows) ? d.seal_rows + " 条" : "—",
            d.seal_complete ? "已验收" : "待核验",
          ],
          range(c.sector),
          [
            "板块资金",
            c.fundLabel,
            d.fund_flow_complete && Number.isInteger(d.fund_flow_rows)
              ? d.fund_flow_rows + " 条"
              : "无净流入读数",
          ],
        ]}
      />
      <Metrics rows={[range(c.up), range(c.down)]} />
      {c.rolling ? (
        <>
          <h3>
            近一年 · {c.rolling.start} 至 {c.rolling.end}
          </h3>
          <Metrics rows={c.rolling.pools.map(range)} />
        </>
      ) : (
        <Note>近一年覆盖未核验，不能借用年内统计。</Note>
      )}
      <p>
        {d.seal_sequence_available
          ? "存在封单时序资料，需分别核对时间和范围。"
          : "封单快照无法说明盘中稳定性。"}
        指数成交额与净流入分别统计，日行情和历史成员分开核验。
      </p>
      {c.missing && <Note warm>{c.missing}</Note>}
      {d.description && <p className="sub">{d.description}</p>}
      {d.failure_reason && <Note warm>{d.failure_reason}</Note>}
    </div>
  );
}
