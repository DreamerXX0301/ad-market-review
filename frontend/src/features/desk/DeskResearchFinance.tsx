import { useState } from "react";
import type { Row } from "../../lib/api";
import { amount, percent } from "../../lib/format";
import { isCalendarDate } from "../../components/marketDate";
import { researchFinancialComparison } from "../research/researchFinancialComparison";
import { researchRows } from "../research/researchEvidencePresentation";
import { finite } from "./deskData";

const statements = [
  {
    key: "income",
    title: "利润表",
    fields: [
      ["operating_income", "营业收入"],
      ["parent_holder_net_profit", "归母净利润"],
      ["net_profit", "净利润"],
      ["basic_eps", "基本每股收益"],
    ],
  },
  {
    key: "balance",
    title: "资产负债表",
    fields: [
      ["assets_total", "总资产"],
      ["total_debt", "总负债"],
      ["holder_equity_total", "股东权益"],
    ],
  },
  {
    key: "cashflow",
    title: "现金流量表",
    fields: [
      ["act_cash_flow_net", "经营净现金流"],
      ["invest_cash_flow_net", "投资净现金流"],
      ["financing_cash_flow_net", "筹资净现金流"],
    ],
  },
] as const;

const disclosureDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});

export function checkedStatements(report: Row) {
  const source = report.financials?.statements;
  const result: Record<string, Row[]> = {};
  let excluded = 0;
  for (const { key } of statements) {
    const rows = researchRows(source?.[key]);
    result[key] = rows.filter(
      (row) =>
        !!report.instrument?.instrument_id &&
        isCalendarDate(row.report_period) &&
        row.thscode === report.instrument?.instrument_id &&
        row.currency === "CNY" &&
        row.unit === "CNY；basic_eps为元/股" &&
        typeof row.source === "string" &&
        row.source.trim() &&
        Number.isSafeInteger(row.published_at_ms) &&
        row.published_at_ms === row.report_date_ms &&
        row.period_end_ms ===
          Date.parse(row.report_period + "T00:00:00+08:00") &&
        row.published_at_ms >= row.period_end_ms &&
        finite(new Date(row.published_at_ms).getTime()) &&
        Number.isSafeInteger(report.research_as_of_ms) &&
        row.published_at_ms <= report.research_as_of_ms,
    );
    excluded += rows.length - result[key].length;
  }
  const dates = [
    ...new Set<string>(
      Object.values(result)
        .flat()
        .map((r) => r.report_period),
    ),
  ]
    .sort()
    .reverse();
  return { statements: result, dates, excluded };
}

const tone = (value: unknown) =>
  !finite(value) || value === 0 ? "flat" : value > 0 ? "up" : "dn";

function valueText(field: string, value: unknown) {
  if (!finite(value)) return "—";
  // A small non-zero EPS must not turn into “-0.00” in a sign comparison.
  if (field === "basic_eps") {
    if (value !== 0 && Math.abs(value) < 0.000001)
      return value.toExponential(2) + " 元/股";
    return (
      value.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      }) + " 元/股"
    );
  }
  return amount(value);
}

export default function DeskResearchFinance({
  data,
  onMaterial,
  onDetails,
}: {
  data: ReturnType<typeof checkedStatements>;
  onMaterial: (row: Row) => void;
  onDetails?: () => void;
}) {
  const [chosen, setChosen] = useState("");
  const period = data.dates.includes(chosen) ? chosen : data.dates[0];
  return (
    <section className="study-finance" aria-label="按报告期核对三张报表">
      <div className="spread">
        <div className="wrap">
          <h2>财务核对表</h2>
          {onDetails && (
            <button type="button" className="link" onClick={onDetails}>
              估值与历期明细 ↓
            </button>
          )}
        </div>
        {period && (
          <label className="wrap">
            报告期末
            <select
              className="select"
              value={period}
              onChange={(e) => setChosen(e.target.value)}
            >
              {data.dates.map((day) => (
                <option key={day}>{day}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {!!data.excluded && (
        <p className="study-caution">
          {data.excluded}{" "}
          条记录的证券、来源、单位、报告期或披露时间未通过核对，未参与比较。
        </p>
      )}
      {!period ? (
        <p className="study-caution">
          本报告没有可核验的合并报表，未从其他日期或报告补值。
        </p>
      ) : (
        <>
          <p>
            上年同期 {Number(period.slice(0, 4)) - 1}
            {period.slice(4)} ·
            金额为人民币，沿用来源期间，不拆单季。红增绿减，利润与净现金流红正绿负。切换报告期只影响本表，下方估值仍按原快照核对。
          </p>
          {data.statements.income.some(
            (r) =>
              finite(r.basic_eps) &&
              r.basic_eps !== 0 &&
              Math.abs(r.basic_eps) < 0.005,
          ) && (
            <p className="study-caution">
              有每股收益的绝对值小于 0.005
              元。旧版明细只显示两位小数，请用本表或原始字段核对。
            </p>
          )}
          <table aria-label="本期与上年同期财务对照">
            <thead>
              <tr>
                <th scope="col">项目</th>
                <th scope="col">本期</th>
                <th scope="col">上年同期</th>
                <th scope="col">差额</th>
                <th scope="col">同比与可比性</th>
              </tr>
            </thead>
            {statements.map(({ key, title, fields }) => {
              const rows = data.statements[key];
              const current = rows.filter((r) => r.report_period === period);
              const row = current.length === 1 ? current[0] : null;
              return (
                <tbody key={key}>
                  <tr className="study-group">
                    <th scope="rowgroup" colSpan={5}>
                      <div className="spread">
                        <strong>{title}</strong>
                        {row ? (
                          <div className="wrap">
                            <small>
                              {row.source === "fuyao" ? "扶摇" : row.source} ·
                              披露 {disclosureDay.format(row.published_at_ms)}
                            </small>
                            <button
                              type="button"
                              className="link"
                              onClick={() =>
                                onMaterial({
                                  title: period + " · " + title,
                                  data: row,
                                })
                              }
                            >
                              核对原始字段
                            </button>
                          </div>
                        ) : (
                          <span>
                            {current.length
                              ? "同一报告期有重复记录，待核验"
                              : "未取得该期报表"}
                          </span>
                        )}
                      </div>
                    </th>
                  </tr>
                  {row &&
                    fields.map(([field, label]) => {
                      const change = researchFinancialComparison(
                        rows,
                        row,
                        field,
                      );
                      const prior =
                        change.delta == null
                          ? null
                          : rows.find(
                              (r) => r.report_period === change.previousDate,
                            )?.[field];
                      const signed =
                        key === "cashflow" ||
                        (key === "income" && field !== "operating_income");
                      return (
                        <tr className="study-fact" key={field}>
                          <th scope="row">{label}</th>
                          <td
                            data-label="本期"
                            className={signed ? tone(row[field]) : ""}
                          >
                            {valueText(field, row[field])}
                          </td>
                          <td
                            data-label="上年同期"
                            className={signed ? tone(prior) : ""}
                          >
                            {valueText(field, prior)}
                          </td>
                          <td data-label="差额" className={tone(change.delta)}>
                            {change.delta != null && change.delta > 0
                              ? "+"
                              : ""}
                            {valueText(field, change.delta)}
                          </td>
                          <td data-label="同比">
                            <b className={tone(change.delta)}>
                              {[
                                change.label,
                                change.percent != null
                                  ? percent(change.percent)
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </b>
                            {change.reason && <small>{change.reason}</small>}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              );
            })}
          </table>
        </>
      )}
    </section>
  );
}
