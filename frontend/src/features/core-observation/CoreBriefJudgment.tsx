import { num } from "../../lib/format";
import { isCalendarDate } from "../../components/marketDate";
import type { CoreBriefingPeriod, CoreRecord } from "./coreObservationApi";
import { CoreSemanticText, CoreStatusMark } from "./CoreSemanticText";
import {
  finite,
  lines,
  record,
  rows,
  signalTone,
  text,
} from "./coreObservationPresentation";
import {
  conditionTone,
  primaryJudgmentFor,
  primaryJudgmentTone,
} from "./corePrimaryJudgment";

const signals = [
  { key: "repair", title: "修复核验" },
  { key: "downside", title: "风险核验" },
  { key: "stabilization", title: "止跌核验" },
] as const;

/** One explicit judgment, with the observations that support or invalidate it. */
export function CorePrimarySummary({
  item,
  date,
  period,
}: {
  item: CoreRecord;
  date: string;
  period: CoreBriefingPeriod;
}) {
  const primary = primaryJudgmentFor(item, date);
  const sampledPrice = record(item.sample).latest_price;
  if (!primary)
    return (
      <div className="core-primary-summary" data-scenario="unverified">
        <p className="core-primary-conclusion">
          <CoreStatusMark tone="unknown">原记录摘要</CoreStatusMark>
          {text(item.summary) || text(item.assessment) || "当前证据待核验。"}
        </p>
        <small>本记录尚无可用的单一主判断，具体条件见展开依据。</small>
      </div>
    );
  const conditionLabels = {
    after_close: "后续重点",
    next_session: "次日重点看",
    intraday: "观察条件",
  };
  return (
    <div className="core-primary-summary" data-scenario={primary.scenario}>
      <p className="core-primary-conclusion">
        <CoreStatusMark tone={primaryJudgmentTone(primary)}>
          {primary.label}
        </CoreStatusMark>
        <CoreSemanticText
          value={primary.summary}
          tone={primaryJudgmentTone(primary)}
        />
      </p>
      {primary.evidence_state !== "verified_daily" && (
        <small className="core-primary-basis-note">
          {primary.basis_date
            ? `仅有 ${primary.basis_date} 留存依据，当前状态待核验`
            : "尚缺可核验的当期依据"}
        </small>
      )}
      <dl className="core-primary-conditions">
        {(
          [
            ["key_condition", conditionLabels[period]],
            ["invalidation", "失效条件"],
          ] as const
        ).map(([key, label]) => {
          const condition = primary[key];
          return (
            <div key={key} data-kind={key} data-state={condition.state}>
              <dt>{label}</dt>
              <dd>
                <CoreSemanticText
                  value={condition.text}
                  tone={conditionTone(
                    primary,
                    condition,
                    key === "invalidation",
                  )}
                />
                {condition.reference_date && (
                  <small>参照形成于 {condition.reference_date}</small>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {period === "intraday" && (
        <p className="core-primary-live-state">
          <b>盘中核验：</b>
          {finite(sampledPrice) && sampledPrice > 0 ? (
            <>有效采样 {num(sampledPrice)} 元；持续条件尚未核验。</>
          ) : (
            "暂无有效当期样本，未确认上述条件触发。"
          )}
        </p>
      )}
    </div>
  );
}

/** Keep the original branches available as evidence, below the main judgment. */
export function CoreBriefEvidence({
  item,
  date,
}: {
  item: CoreRecord;
  date: string;
}) {
  const primary = primaryJudgmentFor(item, date);
  const evidenceDate = text(item.evidence_date);
  const levels = rows(item.levels).filter(
    (level) =>
      finite(level.price) &&
      isCalendarDate(text(level.reference_date)) &&
      isCalendarDate(evidenceDate) &&
      text(level.reference_date) <= evidenceDate &&
      evidenceDate <= date,
  );
  const peers = rows(item.peers);
  return (
    <div className="core-brief-explanation">
      {primary?.reason && (
        <p className="core-brief-why">
          <b>判断依据：</b>
          <CoreSemanticText value={primary.reason} />
        </p>
      )}
      {primary?.interpretation === "retained_evidence" && (
        <p className="core-brief-source">
          主判断按本条留存证据整理，原始总结保留在下方。
        </p>
      )}
      {levels.length > 0 && (
        <div className="core-brief-levels" aria-label="冻结观察价位">
          {levels.map((level, index) => (
            <div key={index}>
              <span>{text(level.scope) || "观察参照"}</span>
              <strong>{num(level.price)} 元</strong>
              <small>
                {text(level.reference_date)} · {text(level.status) || "待核验"}
              </small>
            </div>
          ))}
        </div>
      )}
      {peers.length > 0 && (
        <section className="core-brief-peers">
          <h4>同方向对照</h4>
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
      <details className="core-brief-original">
        <summary>其他情形与原始观察记录</summary>
        {(text(item.assessment) || text(item.why_watch)) && (
          <p>{text(item.assessment) || text(item.why_watch)}</p>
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
                {text(signal.reason) && <p>{text(signal.reason)}</p>}
                {!!lines(signal.confirm).length && (
                  <ul>
                    {lines(signal.confirm).map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
        {!!lines(item.watch_next).length && (
          <ul>
            {lines(item.watch_next).map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
