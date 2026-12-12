import { useState } from "react";
import type { Row } from "../../lib/api";
import { integer } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { BreadthBar, DataRows, FindInput, Metrics, Note } from "./Prototype";
import { Pills } from "./DeskControls";
import {
  type QuoteCheck,
  issueName,
  issueGroup,
  issueDetail,
  pair,
} from "./coverageData";
import CopyStockCode from "../../components/CopyStockCode";

export function DeskQuoteCheck({
  breadth: b,
  check,
  quotes,
}: {
  breadth: Row;
  check: QuoteCheck | null;
  quotes: boolean;
}) {
  const [query, search] = useState("");
  const [group, select] = useState(quotes ? "行情对照" : "涨跌家数");
  const matches = makeFuzzyMatcher(query);
  const issues = check?.issues || [];
  const rows = issues.filter(
    (r) =>
      (group === "全部" || issueGroup(r) === group) &&
      matches(r.name, r.instrument_id, issueDetail(r), issueName(r)),
  );
  const groups = ["全部", "涨跌家数", "行情对照"].map(
    (key) =>
      [
        key,
        key +
          " " +
          integer(
            issues.filter((r) => key === "全部" || issueGroup(r) === key)
              .length,
          ),
      ] as const,
  );
  const reasons = new Map<string, number>();
  for (const r of rows)
    reasons.set(issueName(r), (reasons.get(issueName(r)) || 0) + 1);
  const span = pair(b.total - b.unknown, b.total);
  return (
    <>
      <BreadthBar counts={b} />
      <Metrics
        inset
        rows={[
          ["涨跌可比", span, "可比 / 留存"],
          ["涨幅不可比", integer(b.unknown) + " 只", "不计入平盘"],
          [
            "已上市名录",
            check ? pair(check.matched, check.expected) : "—",
            "当日报价 / 名录",
          ],
          [
            "名录内缺报",
            check ? integer(check.missing) + " 只" : "—",
            check?.outside
              ? "另有名录外 " + integer(check.outside) + " 只"
              : "不据此判定停牌",
          ],
        ]}
      />
      <p className="sub">
        {b.scope} ·
        按相邻市场交易日的实际收盘报价比较。名录按当日已核实的上市范围逐股对照。
      </p>
      {!check ? (
        <Note warm>
          未取得与本日行情一致的逐股对照。涨跌统计保留，缺报名单和原因暂不展示。
        </Note>
      ) : !issues.length ? (
        <Note>已核实的上市名录与当日报价一致，留存的涨跌幅均可比。</Note>
      ) : (
        <>
          <div className="spread wrap ui-quote-filter">
            <Pills
              label="核对范围"
              items={groups}
              value={group}
              change={select}
            />
            <FindInput
              label="搜索证券或原因"
              placeholder="名称、代码、拼音或原因"
              value={query}
              change={search}
            />
          </div>
          <div className="elastic ui-issue-totals" role="status">
            <b>{rows.length} 项</b>
            {[...reasons].map(([label, n]) => (
              <span className="tag" key={label}>
                {label} {n}
              </span>
            ))}
          </div>
          {check.omitted > 0 && (
            <Note warm>
              仅列前 {issues.length} 项，另有 {integer(check.omitted)}{" "}
              项没有逐股明细。筛选与排序仅作用于这份明细。
            </Note>
          )}
          <DataRows
            key={group + query}
            caption="逐股核对明细"
            rows={rows}
            size={20}
            heads={["证券", "代码", "核对项目", "原因", "说明"]}
            align={{ 1: "left", 2: "left", 3: "left", 4: "left" }}
            sortBy={[
              (r) => r.name,
              (r) => r.instrument_id,
              issueGroup,
              issueName,
              issueDetail,
            ]}
            rowKey={(r) => r.instrument_id + "-" + r.reason}
            cells={(r) => [
              <b>{r.name}</b>,
              <CopyStockCode instrumentId={r.instrument_id} variant="full" />,
              issueGroup(r),
              <span className="tag">{issueName(r)}</span>,
              <span className="ui-result">{issueDetail(r)}</span>,
            ]}
            empty={
              <Note>
                {query
                  ? "没有匹配的证券或原因。"
                  : check.omitted
                    ? "已列明细没有该类记录。"
                    : "该范围核对完成，没有待核对项。"}
              </Note>
            }
          />
          {check.outside > 0 && (
            <p className="sub">
              名录外报价也可能缺少可比涨幅。两类按核对项分别列示。
            </p>
          )}
        </>
      )}
    </>
  );
}
