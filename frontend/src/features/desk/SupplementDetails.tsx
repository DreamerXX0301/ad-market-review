import type { Row } from "../../lib/api";
import { integer } from "../../lib/format";
import { supplementCoverageView } from "../data/dataPresentation";
import { Note } from "./Prototype";
import "./DeskDataEvidence.css";

type Pool = ReturnType<typeof supplementCoverageView>["up"];

function PoolWindow({
  label,
  range,
  pools,
}: {
  label: string;
  range: string;
  pools: Pool[];
}) {
  return (
    <section className="desk-pool-window" aria-label={label + "涨跌停来源池"}>
      <div className="spread">
        <h3>{label}</h3>
        <span className="meta">{range}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">来源池</th>
            <th scope="col">已核 / 应核</th>
            <th scope="col">未验完整</th>
            <th scope="col">未取得</th>
          </tr>
        </thead>
        <tbody>
          {pools.map((pool) => (
            <tr key={pool.label}>
              <th scope="row">{pool.label.replace(/^年内/, "")}</th>
              <td>
                {pool.retained == null ? (
                  "—"
                ) : (
                  <b>
                    {integer(pool.retained)} / {integer(pool.total)}
                  </b>
                )}
                {!pool.complete &&
                (pool.missing === 0 || pool.observed === null) ? (
                  <small>{pool.gapLabel}</small>
                ) : null}
              </td>
              <td>{integer(pool.unverified)}</td>
              <td>{integer(pool.unreceived)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

// The data center and source settings share this read-only view. No file
// expansion or remote check is necessary to open either window.
export function SupplementDetails({ data: d }: { data?: Row }) {
  const c = supplementCoverageView(d);
  if (!d || !c.date)
    return (
      <Note warm={!!d?.failure_reason}>
        {d?.failure_reason ||
          "暂无已核验的盘面补充档案。请先核对业务日和主行情。"}
      </Note>
    );
  const count = (n: unknown) =>
    Number.isSafeInteger(n) && Number(n) >= 0 ? integer(n) + " 条" : "—";
  const incomplete =
    !c.rolling || [c.up, c.down, ...c.rolling.pools].some((p) => !p.complete);
  return (
    <div className="desk-supplement">
      <div className="spread">
        <h3>涨跌停来源池 · 交易日</h3>
        <span className="meta">行情日 {c.date}</span>
      </div>
      <p className="sub">
        {d.description ||
          "来源以各批次的留档为准，板块日行情与历史成员分别核验。"}
      </p>
      <div className="desk-pool-windows">
        <PoolWindow
          label="年内"
          range={c.date.slice(0, 4) + "-01-01 至 " + c.date}
          pools={[c.up, c.down]}
        />
        {c.rolling ? (
          <PoolWindow
            label="近一年"
            range={c.rolling.start + " 至 " + c.rolling.end}
            pools={c.rolling.pools}
          />
        ) : (
          <Note warm>
            近一年日历或统计窗口尚未核实，无法确定分母。年内结果只对应本年。
          </Note>
        )}
      </div>
      <p className="sub">
        已核为通过完整性核验的交易日数，应核为窗口内的市场交易日数。未验完整指已取得但未通过全部核验，未取得指尚无可用的留存批次。两类缺口互斥。年内和近一年有重叠，请勿相加。
      </p>
      {incomplete && (
        <Note warm>
          缺档日的涨跌停家数仍未知。可先在数据中心核验本地数据，按日期查阅缺口处理计划。手动补齐会联网，来源未通过核验的批次仍会保留缺口。
        </Note>
      )}
      <dl className="desk-supplement-facts">
        <div>
          <dt>封板明细</dt>
          <dd>
            {count(d.seal_rows)} · {c.sealKnown ? "已验收" : "待核验"}
          </dd>
        </div>
        <div>
          <dt>板块日行情</dt>
          <dd>
            {c.sector.retained !== null &&
              integer(c.sector.retained) +
                " / " +
                integer(c.sector.total) +
                " 组 · "}
            {c.sector.gapLabel}
          </dd>
        </div>
        <div>
          <dt>板块净流入</dt>
          <dd>
            {c.fundLabel}
            {c.fundLabel === "已核验" && " · " + count(d.fund_flow_rows)}
          </dd>
        </div>
      </dl>
      <p className="sub">
        {d.seal_sequence_available === true
          ? "封单时序需另核对时间和范围。"
          : "封单快照无法说明盘中稳定性。"}
        指数成交额不能代替净流入。
      </p>
      {d.failure_reason && <Note warm>{d.failure_reason}</Note>}
    </div>
  );
}
