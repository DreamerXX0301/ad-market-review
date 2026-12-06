import { Fragment, useId, useState } from "react";
import { CoreSemanticText, CoreStatusMark } from "./CoreSemanticText";
import { CoreBriefEvidence, CorePrimarySummary } from "./CoreBriefJudgment";
import { primaryJudgmentFor, primaryJudgmentTone } from "./corePrimaryJudgment";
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
  shortDirection,
  text,
} from "./coreObservationPresentation";
import "./CoreObservationBriefs.css";

const periods = [
  { id: "intraday", label: "盘中应对" },
  { id: "after_close", label: "盘后定性" },
  { id: "next_session", label: "次日预案" },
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
        <span>{evidenceDate ? `原始依据 ${evidenceDate}` : "依据待核验"}</span>
      </header>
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

function BriefMatrix({
  group,
  items,
  date,
  onSelect,
}: {
  group: "main" | "growth" | "retained";
  items: CoreRecord[];
  date: string;
  onSelect?: (symbol: string) => void;
}) {
  const [expanded, setExpanded] = useState("");
  const id = useId();
  return (
    <div className="core-matrix-scroll">
      <table className="core-brief-matrix">
        <thead>
          <tr>
            <th scope="col">股票</th>
            <th scope="col">方向</th>
            <th scope="col">定性结论</th>
            <th scope="col">走强 / 保持条件</th>
            <th scope="col">走弱 / 放弃条件</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const symbol = text(item.instrument_id);
            const name = text(item.name) || symbol;
            const primary = primaryJudgmentFor(item, date);
            const rowId = `${id}-${index}`;
            const open = expanded === rowId;
            const evidenceDate = text(item.evidence_date);
            return (
              <Fragment key={symbol || index}>
                <tr>
                  <th scope="row">
                    {onSelect && symbol ? (
                      <button
                        type="button"
                        id={`core-brief-${date}-${group}-${symbol}`}
                        className="core-text-button"
                        onClick={() => onSelect(symbol)}
                      >
                        {name}
                      </button>
                    ) : (
                      <strong>{name}</strong>
                    )}
                    <small>{symbol}</small>
                  </th>
                  <td>{shortDirection(text(item.direction)) || "—"}</td>
                  <td>
                    <CoreStatusMark
                      tone={primary ? primaryJudgmentTone(primary) : "unknown"}
                      title={primary?.summary}
                    >
                      {primary?.label || "依据待核验"}
                    </CoreStatusMark>
                    {evidenceDate &&
                      (date !== evidenceDate ||
                        item.current_evidence !== true) && (
                        <small>依据 {evidenceDate}</small>
                      )}
                    <button
                      className="core-text-button core-matrix-expand"
                      type="button"
                      aria-label={`${name}判断依据`}
                      aria-expanded={open}
                      aria-controls={rowId}
                      onClick={() => setExpanded(open ? "" : rowId)}
                    >
                      {open ? "收起依据" : "展开依据"}
                    </button>
                  </td>
                  {[primary?.key_condition, primary?.invalidation].map(
                    (condition, column) => (
                      <td key={column} title={condition?.text}>
                        {condition ? (
                          <CoreSemanticText
                            value={condition.text.split(/[；。]/)[0]}
                            tone={column === 0 ? "info" : "negative"}
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                    ),
                  )}
                </tr>
                <tr
                  id={rowId}
                  className="core-brief-evidence-row"
                  hidden={!open}
                >
                  <td colSpan={5}>
                    {open && <CoreBriefEvidence item={item} date={date} />}
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function CoreObservationBriefs({
  view,
  initialPeriod,
  period: controlledPeriod,
  onPeriod,
  onSelect,
}: {
  view: CoreObservationView;
  initialPeriod?: CoreBriefingPeriod;
  period?: CoreBriefingPeriod;
  onPeriod?: (period: CoreBriefingPeriod) => void;
  onSelect?: (symbol: string) => void;
}) {
  const [localPeriod, setLocalPeriod] = useState<CoreBriefingPeriod>(
    initialPeriod ||
      (view.kind === "daily_close"
        ? "after_close"
        : view.kind === "session_plan"
          ? "intraday"
          : "next_session"),
  );
  const period = controlledPeriod || localPeriod;
  const setPeriod = onPeriod || setLocalPeriod;
  const id = useId();
  const briefing = coreBriefingForView(view);
  const section = briefing?.sections[period];
  function dated(item: CoreRecord) {
    return !text(item.evidence_date) || text(item.evidence_date) <= view.date;
  }
  const items = (section?.items || []).filter(dated);
  const mainboard = items.filter((item) => item.scope === "mainboard_core");
  const growth = items.filter((item) => item.scope === "growth_arbitrage");
  const retained = rows(record(briefing).retained_risks).filter(dated);
  const gaps = [
    ...new Set([...lines(section?.gaps), ...lines(briefing?.gaps)]),
  ];
  const basis = section?.basis_date || briefing?.basis_date;
  return (
    <section className="core-system-briefing" aria-label="系统观察与预案">
      <header className="core-brief-header">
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
        <span className="core-pill">
          {basis
            ? `${briefing?.state === "data_gap" ? "旧来源依据" : "行情依据"} ${basis}`
            : "行情依据待核验"}
          {section?.target_date && ` · 观察 ${section.target_date}`}
        </span>
      </header>
      <div
        className="core-brief-panel"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${period}-tab`}
      >
        {!items.length && (
          <p className="core-note">
            {section?.summary || "暂无所选时段的冻结观察。"}
          </p>
        )}
        {section?.status === "awaiting_close" && (
          <p className="core-note">所选日收盘尚未形成，以下为依据日方案。</p>
        )}
        {!!mainboard.length && (
          <BriefMatrix
            key={period}
            group="main"
            items={mainboard}
            date={view.date}
            onSelect={onSelect}
          />
        )}
        {!!growth.length && (
          <details className="core-brief-growth">
            <summary>创业板套利独立观察 · {growth.length}只</summary>
            <BriefMatrix
              key={period}
              group="growth"
              items={growth}
              date={view.date}
              onSelect={onSelect}
            />
          </details>
        )}
        {!!retained.length && (
          <details className="core-brief-retained">
            <summary>已降级核心 · 风险复核 · {retained.length}只</summary>
            <BriefMatrix
              group="retained"
              items={retained}
              date={view.date}
              onSelect={onSelect}
            />
          </details>
        )}
        {(!!gaps.length || !!briefing?.source_notice) && (
          <details className="core-brief-gaps">
            <summary>依据与资料缺口</summary>
            {briefing?.source_notice && (
              <p className="core-note">{briefing.source_notice}</p>
            )}
            <BriefLines value={gaps} />
          </details>
        )}
      </div>
    </section>
  );
}

export { CoreObservationBriefs as CoreObservationBriefsDisclosure };
