import { useId, useState } from "react";
import { CoreSemanticText } from "./CoreSemanticText";
import { CoreBriefEvidence, CorePrimarySummary } from "./CoreBriefJudgment";
import { primaryOverview } from "./corePrimaryJudgment";
import type {
  CoreBriefingPeriod,
  CoreObservationView,
  CoreRecord,
} from "./coreObservationApi";
import {
  coreBriefingForView,
  lines,
  record,
  rows,
  text,
} from "./coreObservationPresentation";
import "./CoreObservationBriefs.css";

const periods = [
  { id: "intraday", label: "盘中观察" },
  { id: "after_close", label: "盘后总结" },
  { id: "next_session", label: "下一交易日预案" },
] as const;

/** Only the selected observation's server-written summary can replace old notes. */
export function systemObservationFor(
  view: CoreObservationView | undefined,
  symbol: string,
  period?: CoreBriefingPeriod,
) {
  const briefing = coreBriefingForView(view);
  if (!view || !briefing) return {};
  const sections = briefing.sections;
  return (
    (period ? [period] : ["next_session", "after_close", "intraday"])
      .flatMap((key) => sections[key as CoreBriefingPeriod]?.items || [])
      .find(
        (item) =>
          item.instrument_id === symbol &&
          (!text(item.evidence_date) || text(item.evidence_date) <= view.date),
      ) ||
    rows(record(briefing).retained_risks).find(
      (item) =>
        item.instrument_id === symbol &&
        (!text(item.evidence_date) || text(item.evidence_date) <= view.date),
    ) ||
    {}
  );
}

function BriefLines({
  value,
  tone = "info",
}: {
  value: unknown;
  tone?: import("./coreObservationPresentation").CoreTone;
}) {
  const values = lines(value);
  return values.length ? (
    <ul>
      {values.map((item, index) => (
        <li key={index}>
          <CoreSemanticText value={item} tone={tone} />
        </li>
      ))}
    </ul>
  ) : null;
}

/** Per-stock conclusions stay beside the selected stock, not above the list. */
export function CoreCandidateBrief({
  view,
  instrumentId,
  period,
  showSummary = true,
}: {
  view: CoreObservationView;
  instrumentId: string;
  period: CoreBriefingPeriod;
  showSummary?: boolean;
}) {
  const item = systemObservationFor(view, instrumentId, period);
  if (!text(item.instrument_id)) return null;
  const evidenceDate = text(item.evidence_date);
  const current = item.current_evidence === true && evidenceDate === view.date;
  const section = coreBriefingForView(view)?.sections[period];
  return (
    <section
      className="core-selected-brief"
      data-period={period}
      aria-label={`${text(item.name) || instrumentId}${periods.find((entry) => entry.id === period)?.label}系统总结`}
    >
      <header>
        <h3>
          {periods.find((entry) => entry.id === period)?.label} · 系统总结
        </h3>
        <span>
          {current
            ? `${evidenceDate} 所选日依据`
            : evidenceDate
              ? `原始依据 ${evidenceDate} · 当前待核验`
              : "所选日依据待核验"}
        </span>
      </header>
      {section?.status === "awaiting_close" && (
        <p className="core-selected-risk-note">
          所选日收盘尚未形成，下列仍是依据日观察方案。
        </p>
      )}
      {item.observation_role === "retained_risk" && (
        <p className="core-selected-risk-note">
          已降级或退出重点，继续复核原失败与风险；不恢复重点身份。
        </p>
      )}
      {showSummary && (
        <CorePrimarySummary item={item} date={view.date} period={period} />
      )}
      <details className="core-selected-evidence">
        <summary>展开判断依据与原始观察记录</summary>
        <CoreBriefEvidence item={item} date={view.date} />
      </details>
    </section>
  );
}

/** Keep the reference workbench visible; the complete pool is optional reading. */
export function CoreObservationBriefsDisclosure({
  view,
}: {
  view: CoreObservationView;
}) {
  const briefing = coreBriefingForView(view);
  const next = briefing?.sections.next_session;
  const risks = rows(record(briefing).retained_risks)
    .filter(
      (item) =>
        !text(item.evidence_date) || text(item.evidence_date) <= view.date,
    )
    .slice(0, 3);
  return (
    <details className="core-brief-disclosure">
      <summary>
        <strong>系统三时段总结</strong>
        <span className="core-brief-disclosure-copy">
          {primaryOverview(next?.items || [], view.date) ||
            next?.summary ||
            briefing?.headline ||
            "观察内容由系统生成；当前资料不足，先核验来源与核心对象。"}
        </span>
        <span className="core-brief-disclosure-source">
          {briefing?.basis_date
            ? `${briefing.state === "data_gap" ? "旧依据" : "依据"} ${briefing.basis_date}`
            : "依据待核验"}
          {risks.length > 0 && ` · 降级风险${risks.length}只`}
        </span>
        <span className="core-brief-disclosure-action">
          <span className="core-brief-disclosure-closed">
            展开盘中 / 盘后 / 下一交易日
          </span>
          <span className="core-brief-disclosure-open">收起全部总结</span>
        </span>
      </summary>
      <CoreObservationBriefs view={view} />
    </details>
  );
}

function BriefItem({
  item,
  date,
  period,
  risk = false,
}: {
  item: CoreRecord;
  date: string;
  period: CoreBriefingPeriod;
  risk?: boolean;
}) {
  const evidenceDate = text(item.evidence_date);
  const current = item.current_evidence === true && evidenceDate === date;
  return (
    <details
      className={
        risk ? "core-brief-item core-brief-risk-item" : "core-brief-item"
      }
    >
      <summary>
        <div className="core-brief-identity">
          <strong>{text(item.name) || text(item.instrument_id)}</strong>
          <span>{text(item.instrument_id)}</span>
          <span className="core-brief-direction">
            {text(item.direction) || "方向待核验"}
          </span>
          {item.scope === "growth_arbitrage" && (
            <span className="core-brief-scope">创业板套利 · 独立观察</span>
          )}
          {evidenceDate && (
            <span>
              {evidenceDate} · {current ? "所选日依据" : "原始依据，当前待核验"}
            </span>
          )}
        </div>
        <CorePrimarySummary item={item} date={date} period={period} />
        <span className="core-brief-expand">
          {risk ? "展开风险判断依据" : "展开判断依据"}
        </span>
      </summary>
      <div className="core-brief-item-body">
        <CoreBriefEvidence item={item} date={date} />
      </div>
    </details>
  );
}

export default function CoreObservationBriefs({
  view,
  initialPeriod,
}: {
  view: CoreObservationView;
  initialPeriod?: CoreBriefingPeriod;
}) {
  const [period, setPeriod] = useState<CoreBriefingPeriod>(
    initialPeriod ||
      (view.kind === "daily_close"
        ? "after_close"
        : view.kind === "session_plan"
          ? "intraday"
          : "next_session"),
  );
  const id = useId();
  const briefing = coreBriefingForView(view);
  const section = briefing?.sections[period];
  const items = (section?.items || []).filter(
    (item) =>
      !text(item.evidence_date) || text(item.evidence_date) <= view.date,
  );
  const mainboard = items.filter((item) => item.scope === "mainboard_core");
  const growth = items
    .filter((item) => item.scope === "growth_arbitrage")
    .slice(0, 2);
  const retained = rows(record(briefing).retained_risks)
    .filter(
      (item) =>
        !text(item.evidence_date) || text(item.evidence_date) <= view.date,
    )
    .slice(0, 3);
  const directions = rows(briefing?.directions).slice(0, 7);
  const overview = primaryOverview(items, view.date);
  const gaps = [
    ...new Set([...lines(section?.gaps), ...lines(briefing?.gaps)]),
  ];
  return (
    <section className="core-system-briefing" aria-label="系统观察与预案">
      <header className="core-brief-header">
        <div>
          <h2>系统观察与预案</h2>
          <p>系统自动总结观察理由、风险与下一步条件；无需手写观察内容。</p>
        </div>
        <span className="core-brief-source-date">
          {briefing?.state === "data_gap"
            ? section?.basis_date
              ? `旧来源依据 ${section.basis_date}`
              : "行情依据待核验"
            : briefing?.basis_date
              ? `行情依据 ${briefing.basis_date}`
              : "行情依据待核验"}
        </span>
      </header>
      <div className="core-brief-tabs" role="tablist" aria-label="观察时段">
        {periods.map((entry, index) => (
          <button
            type="button"
            role="tab"
            key={entry.id}
            id={`${id}-${entry.id}-tab`}
            aria-selected={period === entry.id}
            aria-controls={`${id}-panel`}
            tabIndex={period === entry.id ? 0 : -1}
            onClick={() => setPeriod(entry.id)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % periods.length
                  : event.key === "ArrowLeft"
                    ? (index + periods.length - 1) % periods.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? periods.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              setPeriod(periods[next].id);
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
                [next]?.focus();
            }}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div
        className="core-brief-panel"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${period}-tab`}
      >
        <div
          className="core-brief-summary"
          data-state={briefing?.state || "data_gap"}
        >
          <h3>
            {section?.title ||
              periods.find((entry) => entry.id === period)?.label}
            {section?.target_date && <span>{section.target_date}</span>}
          </h3>
          <p>
            {overview ||
              section?.summary ||
              briefing?.headline ||
              "尚无已发布的自动总结；资料更新后由系统生成，观察内容不需要你填写。"}
          </p>
          {overview && section?.status === "awaiting_close" && (
            <small>所选日收盘尚未形成；下列仅是依据日观察方案。</small>
          )}
        </div>
        {!overview && directions.length > 0 && (
          <div className="core-brief-directions" aria-label="系统观察方向">
            {directions.map((direction, index) => (
              <span
                key={`${text(direction.scope)}:${text(direction.name)}:${index}`}
                title={text(direction.summary)}
              >
                <b>{text(direction.name) || "方向待核验"}</b>
                {direction.scope === "growth_arbitrage" && <em>创业板套利</em>}
                {text(direction.watch)}
              </span>
            ))}
          </div>
        )}
        {mainboard.length > 0 && (
          <div className="core-brief-items">
            {mainboard.slice(0, 2).map((item, index) => (
              <BriefItem
                key={text(item.instrument_id) || index}
                item={item}
                date={view.date}
                period={period}
              />
            ))}
          </div>
        )}
        {mainboard.length > 2 && (
          <details className="core-brief-more">
            <summary>
              <span className="core-brief-more-collapsed">
                展开全部{mainboard.length}只重点 · 另{mainboard.length - 2}只
              </span>
              <span className="core-brief-more-open">
                收起额外重点 · 保留前2只摘要
              </span>
            </summary>
            <div className="core-brief-more-items">
              {mainboard.slice(2).map((item, index) => (
                <BriefItem
                  key={text(item.instrument_id) || index}
                  item={item}
                  date={view.date}
                  period={period}
                />
              ))}
            </div>
          </details>
        )}
        {growth.length > 0 && (
          <details className="core-brief-growth">
            <summary>创业板套利独立观察 · {growth.length}只</summary>
            {growth.map((item, index) => (
              <BriefItem
                key={text(item.instrument_id) || index}
                item={item}
                date={view.date}
                period={period}
              />
            ))}
          </details>
        )}
        {retained.length > 0 && (
          <div className="core-brief-retained">
            <h4>已降级核心 · 风险复核</h4>
            <p className="core-brief-retained-note">
              不占重点名额，继续保留原失败和后续风险。
            </p>
            <div>
              {retained.map((item, index) => (
                <BriefItem
                  key={text(item.instrument_id) || index}
                  item={item}
                  date={view.date}
                  period={period}
                  risk
                />
              ))}
            </div>
          </div>
        )}
        {(!!gaps.length || !!briefing?.source_notice) && (
          <details className="core-brief-gaps">
            <summary>依据与资料缺口</summary>
            {briefing?.source_notice && (
              <p className="core-brief-source">{briefing.source_notice}</p>
            )}
            <BriefLines value={gaps} />
          </details>
        )}
      </div>
    </section>
  );
}
