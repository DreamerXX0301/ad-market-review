import { useId, useState } from "react";
import { num } from "../../lib/format";
import { CoreSemanticText, CoreStatusMark } from "./CoreSemanticText";
import type {
  CoreBriefingPeriod,
  CoreObservationView,
  CoreRecord,
} from "./coreObservationApi";
import {
  coreBriefingForView,
  finite,
  lines,
  record,
  rows,
  signalTone,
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
}: {
  view: CoreObservationView;
  instrumentId: string;
  period: CoreBriefingPeriod;
}) {
  const item = systemObservationFor(view, instrumentId, period);
  if (!text(item.instrument_id)) return null;
  const evidenceDate = text(item.evidence_date);
  const current = item.current_evidence === true && evidenceDate === view.date;
  const section = coreBriefingForView(view)?.sections[period];
  const signals = [
    { key: "repair", title: "修复预期" },
    { key: "downside", title: "下跌风险" },
    { key: "stabilization", title: "止跌迹象" },
  ] as const;
  const levels = rows(item.levels).filter((level) => finite(level.price));
  const peers = rows(item.peers);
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
          所选日收盘尚未形成；下列按原始依据列观察条件，不是当日收盘结论。
        </p>
      )}
      <p className="core-selected-assessment">
        <CoreSemanticText value={text(item.assessment) || text(item.summary)} />
      </p>
      {item.observation_role === "retained_risk" && (
        <p className="core-selected-risk-note">
          已降级或退出重点，继续复核原失败与风险；不恢复重点身份。
        </p>
      )}
      <div className="core-selected-signals">
        {signals.map(({ key, title }) => {
          const signal = record(item[key]);
          return (
            <section key={key} data-kind={key} data-state={text(signal.state)}>
              <h4>{title}</h4>
              <CoreStatusMark tone={signalTone(key, text(signal.state))}>
                {text(signal.label) || "待核验"}
              </CoreStatusMark>
              {text(signal.reason) && (
                <p>
                  <CoreSemanticText
                    value={text(signal.reason)}
                    tone={signalTone(key, text(signal.state))}
                  />
                </p>
              )}
            </section>
          );
        })}
      </div>
      <section className="core-selected-next">
        <h4>接下来观察什么</h4>
        <BriefLines value={item.watch_next} />
      </section>
      <details className="core-selected-evidence">
        <summary>展开确认条件、参照价位与方向对照</summary>
        <div className="core-brief-evidence-grid">
          {signals.map(({ key, title }) => (
            <section key={key} data-kind={key}>
              <h4>{title}确认条件</h4>
              <BriefLines
                value={record(item[key]).confirm}
                tone={key === "downside" ? "negative" : "caution"}
              />
            </section>
          ))}
        </div>
        {levels.length > 0 && (
          <div className="core-brief-levels" aria-label="冻结观察价位">
            {levels.map((level, index) => (
              <div key={index}>
                <span>{text(level.scope) || "观察参照"}</span>
                <strong>{num(level.price)} 元</strong>
                <small>
                  {text(level.reference_date)} ·{" "}
                  {text(level.status) || "待核验"}
                </small>
              </div>
            ))}
          </div>
        )}
        {peers.length > 0 && (
          <section className="core-brief-peers">
            <h4>同方向与核心对照</h4>
            <ul>
              {peers.map((peer, index) => (
                <li key={index}>
                  <b>{text(peer.name) || text(peer.instrument_id)}</b>
                  {text(peer.relation) && `：${text(peer.relation)}`}
                </li>
              ))}
            </ul>
          </section>
        )}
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
          {next?.summary ||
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
  risk = false,
}: {
  item: CoreRecord;
  date: string;
  risk?: boolean;
}) {
  const signals = [
    { key: "repair", title: "修复预期" },
    { key: "downside", title: "下跌风险" },
    { key: "stabilization", title: "止跌迹象" },
  ] as const;
  const evidenceDate = text(item.evidence_date);
  const current = item.current_evidence === true && evidenceDate === date;
  const levels = rows(item.levels).filter((level) => finite(level.price));
  const peers = rows(item.peers);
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
        {!risk && text(item.why_watch) && (
          <p className="core-brief-why-preview">{text(item.why_watch)}</p>
        )}
        <p className="core-brief-assessment">
          {(risk ? text(item.summary) : "") ||
            text(item.assessment) ||
            text(item.why_watch) ||
            "当前证据待核验。"}
        </p>
        {!risk && (
          <div className="core-brief-signal-tags">
            {signals.map(({ key, title }) => {
              const signal = record(item[key]);
              return (
                <span key={key} data-kind={key} data-state={text(signal.state)}>
                  <CoreStatusMark tone={signalTone(key, text(signal.state))}>
                    {title}：{text(signal.label) || "待核验"}
                  </CoreStatusMark>
                </span>
              );
            })}
          </div>
        )}
        {!!lines(item.watch_next).length && (
          <p className="core-brief-next-preview">
            <b>下一步看：</b>
            {lines(item.watch_next)[0]}
          </p>
        )}
        <span className="core-brief-expand">
          {risk ? "展开风险复核依据与失效价位" : "展开判断依据与下一观察条件"}
        </span>
      </summary>
      <div className="core-brief-item-body">
        {text(item.why_watch) && (
          <p className="core-brief-why">
            <b>为什么继续观察：</b>
            {text(item.why_watch)}
          </p>
        )}
        <div className="core-brief-evidence-grid">
          {signals.map(({ key, title }) => {
            const signal = record(item[key]);
            return (
              <section
                key={key}
                data-kind={key}
                data-state={text(signal.state)}
              >
                <h4>
                  <CoreStatusMark tone={signalTone(key, text(signal.state))}>
                    {title} · {text(signal.label) || "待核验"}
                  </CoreStatusMark>
                </h4>
                {text(signal.reason) && (
                  <p>
                    <CoreSemanticText
                      value={text(signal.reason)}
                      tone={signalTone(key, text(signal.state))}
                    />
                  </p>
                )}
                <BriefLines
                  value={signal.confirm}
                  tone={key === "downside" ? "negative" : "caution"}
                />
              </section>
            );
          })}
        </div>
        <section className="core-brief-watch-next">
          <h4>接下来具体看什么</h4>
          <BriefLines value={item.watch_next} />
        </section>
        {levels.length > 0 && (
          <div className="core-brief-levels" aria-label="冻结观察价位">
            {levels.map((level, index) => (
              <div key={index}>
                <span>{text(level.scope) || "观察参照"}</span>
                <strong>{num(level.price)} 元</strong>
                <small>
                  {text(level.reference_date)} ·{" "}
                  {text(level.status) || "待核验"}
                </small>
              </div>
            ))}
          </div>
        )}
        {peers.length > 0 && (
          <section className="core-brief-peers">
            <h4>同方向与核心对照</h4>
            <ul>
              {peers.map((peer, index) => (
                <li key={index}>
                  <b>{text(peer.name) || text(peer.instrument_id)}</b>
                  {text(peer.relation)
                    ? `：${text(peer.relation)}`
                    : " · 比较各自结构及同档反馈"}
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="core-brief-source">
          {current
            ? `已核依据 ${evidenceDate}`
            : evidenceDate
              ? `原始依据 ${evidenceDate} · 所选日仍需核验`
              : "所选日依据待核验"}
          ；价格条件、盘中过程与最终收盘分别确认。
        </p>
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
            {section?.summary ||
              briefing?.headline ||
              "尚无已发布的自动总结；资料更新后由系统生成，观察内容不需要你填写。"}
          </p>
          {briefing?.source_notice && <small>{briefing.source_notice}</small>}
        </div>
        {directions.length > 0 && (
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
                  risk
                />
              ))}
            </div>
          </div>
        )}
        {!!briefing?.gaps?.length && (
          <details className="core-brief-gaps">
            <summary>当前证据缺口与下一步核验</summary>
            <BriefLines value={briefing.gaps} />
          </details>
        )}
      </div>
    </section>
  );
}
