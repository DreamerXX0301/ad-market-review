import { useEffect, useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity,
  Bell,
  ArrowLeft,
  ArrowUpRight,
  ChartNoAxesCombined,
  FileClock,
  RefreshCw,
  ShieldCheck,
  Target,
} from "lucide-react";
import MarketDatePicker from "../../components/MarketDatePicker";
import { isCalendarDate } from "../../components/marketDate";
import CopyStockCode from "../../components/CopyStockCode";
import { lazyView } from "../../components/LazyView";
import { Empty, ErrorBox, Loading, Modal } from "../../components/UI";
import { useApi, usePageActive } from "../../lib/api";
import { dateTime, num, percent, tone } from "../../lib/format";
import CorePoolEditor from "./CorePoolEditor";
import CoreObservationOverview, {
  CoreJudgmentConditions,
  CoreSourceFacts,
  corePublishedTime,
} from "./CoreObservationOverview";
import CoreDiscoverySuggestions from "./CoreDiscoverySuggestions";
import { CoreSamplingSettingsReader } from "./CoreSamplingSettings";
import CoreSamplingStatus, {
  coreSamplingExecution,
  coreSamplingReason,
} from "./CoreSamplingStatus";
import {
  CoreClassificationTags,
  CoreClassificationDetails,
} from "./CoreClassification";
import { CoreSemanticText, CoreStatusMark } from "./CoreSemanticText";
import {
  CoreAuctionDisclosure,
  CoreAuctionSettingsReader,
  CoreCandidateAuction,
  CoreCloseSummary,
} from "./CoreAuctionPanel";
import CoreObservationBriefs, {
  CoreCandidateBrief,
  systemObservationFor,
} from "./CoreObservationBriefs";
import { useCoreRevisionRefresh } from "./useCoreRevisionRefresh";
import { coreViewChartDate } from "./coreObservationNavigation";
import { coreObservationPath } from "./coreObservationApi";
import { primaryJudgmentFor, primaryJudgmentTone } from "./corePrimaryJudgment";
import type {
  Candidate,
  DiscoveryItem,
  CoreObservationView,
  CoreOverviewItem,
  CoreBriefingPeriod,
  CoreRecord,
  CoreIntradayItem,
  Lifecycle,
  PoolHistory,
} from "./coreObservationApi";
import type {
  CoreDetailTab,
  CorePoolStatus,
  CoreTone,
} from "./coreObservationPresentation";
import {
  candidateQuote,
  candidateStage,
  coreBackgroundCandidate,
  coreResearchBackground,
  coreChartNavigation,
  coreDetailTabs,
  datedDiscoveries,
  focusedCandidates,
  finite,
  lifecycleLabels,
  lines,
  observationMetrics,
  observationPriority,
  orderedCandidates,
  pathLabels,
  record,
  rows,
  safeSourceLink,
  stageTone,
  shortDirection,
  text,
  visibleEvidence,
} from "./coreObservationPresentation";
import { CoreAlertReader, openCoreAlert } from "./CoreAlertFeed";
import type {
  CoreAlert,
  CoreAlertNavigationTarget,
} from "./coreAlertPresentation";
import type { CoreEvidence } from "./CoreObservationOverview";
import {
  coreArchiveCandidates,
  CoreCurrentPool,
  CoreHistoricalPool,
  corePoolInitial,
} from "./CoreResearchReading";
import { useCoreReadingNavigation } from "./coreReadingNavigation";
import type { CoreReadingPage } from "./coreReadingNavigation";
import "./CoreObservation.css";
import "./CoreWorkspace.css";

const StockReading = lazyView(() =>
  import("../../components/Charts").then(({ StockDrawer }) => ({
    default: StockDrawer,
  })),
);

export type CoreObservationProps = {
  date: string;
  dates?: string[];
  onDate?: (date: string) => void;
  onServerToday?: (date: string) => void;
};

function ReadingLines({
  value,
  empty = "资料尚未核验。",
  tone = "info",
}: {
  value: unknown;
  empty?: string;
  tone?: CoreTone;
}) {
  const items = lines(value);
  return items.length ? (
    <ul className="core-reading-lines">
      {items.map((line, i) => (
        <li key={i}>
          <CoreSemanticText value={line} tone={tone} />
        </li>
      ))}
    </ul>
  ) : (
    <p className="core-note">{empty}</p>
  );
}
function ResearchBlock({
  title,
  children,
  className = "",
}: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`core-research-block ${className}`}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}
function ClosingBoardBadge({
  candidate,
  date,
}: {
  candidate: Candidate;
  date: string;
}) {
  const state =
    candidate.board_status?.date === date
      ? text(candidate.board_status.state)
      : "";
  const labels: Record<string, string> = {
    sealed: "收盘涨停",
    limit_down: "收盘跌停",
    broken: "触板未封",
  };
  if (!Object.hasOwn(labels, state)) return null;
  return (
    <span
      className="core-board-status"
      data-state={state}
      title={text(candidate.board_status?.reason)}
    >
      {labels[state]}
    </span>
  );
}
function CandidateMetrics({
  candidate,
  date,
  extra = false,
}: {
  candidate: Candidate;
  date: string;
  extra?: boolean;
}) {
  const metrics = observationMetrics(candidate, date);
  const height =
    candidate.board_status?.date === date
      ? candidate.board_status?.consecutive
      : null;
  const sourceText = record(candidate.board_status?.source_text);
  const reportedText =
    candidate.board_status?.date === date &&
    sourceText.source_date === date &&
    sourceText.state === "reported";
  const values = [
    {
      label: candidate.background_only ? "依据日涨幅" : "观察日涨幅",
      ...metrics.daily,
    },
    { label: "近30交易日", ...metrics.thirty },
    { label: "年内涨幅", ...metrics.ytd },
    { label: "年内收盘涨停", ...metrics.annual, tone: "muted" },
    { label: "最近确认涨停", ...metrics.recent, tone: "muted" },
    {
      label: "连续涨停",
      value: finite(height)
        ? height === 1
          ? "首板"
          : `${height}连板`
        : "待核验",
      tone: "muted",
      note:
        text(candidate.board_status?.reason) || "按同日来源与严格交易日核验",
      reason: text(candidate.board_status?.reason),
    },
    {
      label: "来源涨停统计",
      value: reportedText ? text(sourceText.label) || "待核验" : "待核验",
      tone: "muted",
      note: "N天M板来源描述，独立于连续高度",
      reason: text(sourceText.reason) || "同日来源描述缺档，不从连续高度推算",
    },
  ];
  const renderMetric = (metric: (typeof values)[number]) => (
    <div key={metric.label} title={metric.reason}>
      <span>{metric.label}</span>
      <strong className={metric.tone}>{metric.value}</strong>
      <small>{metric.note}</small>
    </div>
  );
  const summaryMetrics = values.slice(1, 4);
  const availableMetrics = summaryMetrics.filter(
    (metric) => metric.value !== "待核验",
  );
  const missingMetrics = summaryMetrics.filter(
    (metric) => metric.value === "待核验",
  );
  return extra ? (
    <details className="core-extra-metrics">
      <summary>板况、连板与最近确认日期</summary>
      <div className="core-metrics">
        {[values[0], ...values.slice(4)].map(renderMetric)}
      </div>
    </details>
  ) : (
    <details className="core-extra-metrics core-metric-summary">
      <summary>
        收益与年内板况
        {missingMetrics.length > 0 && ` · ${missingMetrics.length}项待核验`}
      </summary>
      {!!availableMetrics.length && (
        <div className="core-metrics">{availableMetrics.map(renderMetric)}</div>
      )}
      {!!missingMetrics.length && (
        <p className="core-note">
          {missingMetrics
            .map(
              (metric) => `${metric.label} · ${metric.note || metric.reason}`,
            )
            .join(" / ")}
        </p>
      )}
    </details>
  );
}

export function CoreFalsification({ candidate }: { candidate: Candidate }) {
  const analysis = record(candidate.analysis);
  const conditions = rows(analysis.falsification);
  const priority = ["原失败修复", "修复", "结构", "趋势", "突破"];
  const highlights = conditions
    .map((condition, index) => ({ condition, index }))
    .sort((a, b) => {
      const rank = (item: CoreRecord) => {
        const p = priority.indexOf(text(item.scope));
        return (
          (finite(item.price) && item.price > 0 ? 0 : 20) + (p < 0 ? 10 : p)
        );
      };
      return rank(a.condition) - rank(b.condition) || a.index - b.index;
    })
    .slice(0, 3);
  const fallback = lines(candidate.falsification);
  const fullCondition = (condition: CoreRecord, index: number) => (
    <article key={index}>
      <div>
        <strong>{text(condition.scope) || "研究假设"}</strong>
        <span>{text(condition.status)}</span>
      </div>
      <p>
        <CoreSemanticText
          value={text(condition.condition) || "具体条件待核验"}
          tone="negative"
        />
      </p>
      <footer>
        {text(condition.reference_date) && (
          <span>
            参照 {text(condition.reference_date)}
            {finite(condition.price) ? ` · ${num(condition.price)}元` : ""}
          </span>
        )}
        <CoreStatusMark tone="negative">
          {text(condition.consequence) || "核对分支失效"}
        </CoreStatusMark>
      </footer>
      {text(condition.confirmation) && (
        <small>{text(condition.confirmation)}</small>
      )}
    </article>
  );
  return (
    <ResearchBlock
      title={
        <>
          <ShieldCheck size={16} />
          证伪条件{" "}
          <small className="core-condition-count">
            {conditions.length || fallback.length} 项
          </small>
        </>
      }
      className="core-falsification"
    >
      {conditions.length ? (
        <>
          <ol className="core-falsification-summary" aria-label="关键证伪参照">
            {highlights.map(({ condition, index }) => (
              <li key={index}>
                <div className="core-condition-summary-top">
                  <CoreStatusMark tone="negative">
                    {text(condition.scope) || "研究假设"}
                  </CoreStatusMark>
                  <b className="core-key-number" data-tone="negative">
                    {finite(condition.price) && condition.price > 0
                      ? `${num(condition.price)} 元`
                      : "—"}
                  </b>
                  <CoreStatusMark tone="caution">
                    {text(condition.status) || "待核验"}
                  </CoreStatusMark>
                </div>
                <p>
                  <CoreSemanticText
                    value={text(condition.condition) || "具体条件待核验"}
                    tone="negative"
                  />
                </p>
              </li>
            ))}
          </ol>
          <details className="core-falsification-details">
            <summary>
              查看全部 {conditions.length} 项依据
              {conditions.length > highlights.length
                ? ` · 另 ${conditions.length - highlights.length} 项`
                : "与确认条件"}
            </summary>
            <p className="core-note">
              核对哪条假设被推翻，以及影响哪一参与分支；原参照、后果与确认条件分别保留。
            </p>
            <div className="core-falsification-list">
              {conditions.map(fullCondition)}
            </div>
          </details>
        </>
      ) : fallback.length ? (
        <>
          <ul className="core-falsification-fallback">
            {fallback.slice(0, 2).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
          {fallback.length > 2 && (
            <details className="core-falsification-details">
              <summary>查看全部 {fallback.length} 项研究证伪</summary>
              <ReadingLines value={fallback} />
            </details>
          )}
        </>
      ) : (
        <p className="core-note">尚无明确证伪依据。</p>
      )}
      {candidate.lifecycle === "archived" && (
        <p className="core-warning">
          原参与假设已经撤销；保留档案用于核对失败与后续新修复。局部均线未破、价格反弹均不自动恢复原资格。
        </p>
      )}
    </ResearchBlock>
  );
}

export function CoreNextPlan({
  plan,
  candidate,
}: {
  plan: CoreRecord;
  candidate?: Candidate;
}) {
  const scenarios = rows(plan.scenarios);
  const generated = text(plan.generated_date),
    target = text(plan.target_date);
  return (
    <ResearchBlock
      title={
        <>
          <Target size={16} />
          下一交易日条件计划
        </>
      }
      className="core-next-plan"
    >
      <div className="core-plan-heading">
        <strong>{target || "目标交易日待日历核验"}</strong>
        <span>{generated && `生成日 ${generated}`}</span>
      </div>
      <p>
        {text(plan.handling) ||
          text(plan.summary) ||
          text(plan.reason) ||
          candidate?.participation_reason ||
          "尚无冻结的条件计划。"}
      </p>
      <span className="core-plan-status">
        {text(plan.action) || "条件研究 · 信号未核验"}
      </span>
      {scenarios.length > 0 && (
        <div className="core-scenarios">
          {scenarios.map((scenario, i) => (
            <article key={i}>
              <h4>
                {text(scenario.label) || text(scenario.name) || `情景 ${i + 1}`}
              </h4>
              <p>
                <CoreStatusMark tone="caution">触发条件</CoreStatusMark>{" "}
                <CoreSemanticText
                  value={
                    text(scenario.condition) ||
                    lines(scenario.conditions).join("；")
                  }
                  tone="caution"
                />
              </p>
              <CoreStatusMark tone="caution">后续确认</CoreStatusMark>
              <ReadingLines
                value={scenario.confirmation}
                empty="开盘后保持与同档对照待真实采样确认。"
              />
              {lines(scenario.invalidation).length > 0 && (
                <div className="core-warning">
                  <CoreStatusMark tone="negative">分支失效</CoreStatusMark>
                  <ReadingLines value={scenario.invalidation} tone="negative" />
                </div>
              )}
              <strong>{lines(scenario.handling).join("；")}</strong>
            </article>
          ))}
        </div>
      )}
      <ReadingLines value={plan.confirm} empty="" />
      <ReadingLines value={plan.deny} empty="" />
      <div className="core-execution-boundary">
        <ReadingLines
          value={plan.position_boundary}
          empty="未连接个人持仓，不分配个性化仓位。"
        />
        <ReadingLines
          value={plan.execution_boundary}
          empty="A股T+1；价格参照不是已执行订单，涨跌停与停牌不假设能够成交。"
        />
      </div>
    </ResearchBlock>
  );
}

function CoreCandidateHistory({
  candidate,
  date,
}: {
  candidate: Candidate;
  date: string;
}) {
  const history = useApi<PoolHistory>(
    `/core-observation/pool/${encodeURIComponent(candidate.candidate_id)}/history`,
  );
  const events =
    history.data?.candidate_id === candidate.candidate_id
      ? history.data.items.filter((event) => {
          const known = text(event.knowledge_date);
          const effective = text(event.effective_date);
          return (
            isCalendarDate(known) &&
            isCalendarDate(effective) &&
            known <= date &&
            effective <= date
          );
        })
      : [];
  return (
    <div className="core-timeline">
      {history.loading && <Loading />}
      {history.error && (
        <ErrorBox message={history.error} retry={history.reload} />
      )}
      {events.map((event, index) => {
        const research = record(event.research);
        return (
          <article key={index}>
            <span>
              {text(event.effective_date)} · 修订{" "}
              {String(event.revision ?? "—")}
            </span>
            <strong>
              {lifecycleLabels[text(research.lifecycle) as Lifecycle] ||
                "待核验"}
            </strong>
            <p>{text(research.reason)}</p>
            <small>应用已知日 {text(event.knowledge_date)}</small>
          </article>
        );
      })}
      {!history.loading && !events.length && !history.error && (
        <p className="core-note">尚无所选日当时已知的变化记录。</p>
      )}
    </div>
  );
}

function candidateJudgment(
  view: CoreObservationView | undefined,
  candidate: Candidate,
  factDate: string,
) {
  const judgment = [
    candidate,
    systemObservationFor(view, candidate.instrument_id, "after_close"),
  ]
    .map((item) => primaryJudgmentFor(item, factDate))
    .find((value) => value?.basis_date === factDate);
  return judgment ?? null;
}

export function CoreCandidateDetails({
  candidate: inputCandidate,
  date,
  basisDate,
  onChart,
  onMaintain,
  view,
  chartDate,
  initialTab = "judgment",
  onTabChange,
}: {
  candidate: Candidate;
  date: string;
  basisDate?: string;
  onChart?: () => void;
  onMaintain?: () => void;
  view?: CoreObservationView;
  chartDate?: string;
  initialTab?: CoreDetailTab;
  onTabChange?: (value: CoreDetailTab) => void;
}) {
  const [tab, updateTab] = useState<CoreDetailTab>(initialTab);
  const setTab = (value: CoreDetailTab) => {
    updateTab(value);
    onTabChange?.(value);
  };
  const tabId = useId();
  const background = coreResearchBackground(view, date);
  const backgroundCandidate = coreBackgroundCandidate(
    view,
    inputCandidate,
    date,
  );
  if (inputCandidate.background_only && !backgroundCandidate)
    return (
      <Empty
        title="当前研究背景待核验"
        description="背景日期或对象修订不匹配，不沿用报价、指标或阶段。"
      />
    );
  const candidate = backgroundCandidate || inputCandidate;
  const factDate = backgroundCandidate
    ? background!.basis_date
    : basisDate || date;
  const basisAnalysis = record(candidate.basis_analysis);
  const analysis =
      backgroundCandidate &&
      basisAnalysis.basis_date === factDate &&
      record(basisAnalysis.stage).basis_date === factDate
        ? basisAnalysis
        : record(candidate.analysis),
    selection = record(analysis.selection),
    retention = record(analysis.retention);
  const process = record(analysis.process);
  const quote = candidateQuote(candidate, factDate);
  const metricCandidate =
    backgroundCandidate && candidate.facts?.basis_date !== factDate
      ? { ...candidate, facts: {} }
      : candidate;
  const metrics = observationMetrics(metricCandidate, factDate);
  const analysisCandidate = { ...candidate, analysis };
  const systemObservation = systemObservationFor(view, candidate.instrument_id);
  const primary = candidateJudgment(view, candidate, factDate);
  const thesis =
    text(systemObservation.why_watch) ||
    text(selection.thesis) ||
    text(analysis.thesis) ||
    candidate.reason;
  const evidence = visibleEvidence(candidate.evidence, date);
  const basisStage = candidateStage(analysisCandidate);
  const stage = backgroundCandidate
    ? {
        ...basisStage,
        label: `${basisStage.label}（${factDate.slice(5).replace("-", "/")}依据）`,
      }
    : basisStage;
  const levels = rows(analysis.falsification).filter((condition) =>
    finite(condition.price),
  );
  function panel(id: CoreDetailTab, children: ReactNode) {
    return (
      <section
        className="core-detail-panel"
        role="tabpanel"
        id={`${tabId}-${id}-panel`}
        aria-labelledby={`${tabId}-${id}-tab`}
        hidden={tab !== id}
      >
        {children}
      </section>
    );
  }
  return (
    <div className="core-detail" aria-label={`${candidate.name}研究详情`}>
      <header className="core-detail-heading">
        <div className="core-stock-identity">
          {candidate.scope === "growth_arbitrage" && (
            <div className="core-eyebrow">创业板套利观察 · 不列主板核心</div>
          )}
          <h2
            title={
              candidate.management === "automatic"
                ? "系统持续观察"
                : "人工补充观察"
            }
          >
            {candidate.name}
          </h2>
          <div className="core-stock-code-line">
            <CopyStockCode
              instrumentId={candidate.instrument_id}
              variant="full"
            />
            <span>
              ·{" "}
              {backgroundCandidate
                ? `${factDate}收盘依据 · ${date}观察`
                : quote
                  ? quote.date
                  : `${date} 观察`}
            </span>
          </div>
          <div className="core-tags">
            <ClosingBoardBadge candidate={candidate} date={factDate} />
            <span
              className="core-stage"
              data-stage={stage.code}
              title={stage.reason}
            >
              <CoreStatusMark tone={stageTone(stage.code)}>
                {stage.label}
              </CoreStatusMark>
            </span>
            {backgroundCandidate && <span>当日强弱待核验</span>}
            <span>{shortDirection(candidate.direction)}</span>
            {candidate.paths.map((path) => (
              <span key={path}>{pathLabels[path]}</span>
            ))}
          </div>
          <div className="core-detail-classification">
            <CoreClassificationTags candidate={candidate} basis={factDate} />
            <CoreClassificationDetails candidate={candidate} basis={factDate} />
          </div>
          {candidate.board_status?.date === factDate && (
            <div className="core-tags core-board-tags">
              {finite(candidate.board_status.consecutive) && (
                <span>
                  {candidate.board_status.consecutive === 1
                    ? "首板"
                    : `${candidate.board_status.consecutive}连板`}
                </span>
              )}
              {record(candidate.board_status.source_text).source_date ===
                factDate &&
                record(candidate.board_status.source_text).state ===
                  "reported" &&
                text(record(candidate.board_status.source_text).label) && (
                  <span
                    title={text(
                      record(candidate.board_status.source_text).reason,
                    )}
                  >
                    {text(record(candidate.board_status.source_text).label)} ·
                    来源描述
                  </span>
                )}
            </div>
          )}
        </div>
        <div className="core-detail-quote">
          <div className="core-detail-price-line">
            <strong className={metrics.daily.tone}>
              {quote ? num(quote.close) : "报价未知"}
            </strong>
            <span className={metrics.daily.tone}>{metrics.daily.value}</span>
          </div>
          <small>
            {quote
              ? `${quote.date} ${backgroundCandidate || basisDate ? "依据日收盘" : "收盘"} · 元`
              : "不沿用前一条可见报价"}
          </small>
        </div>
      </header>
      <CandidateMetrics candidate={metricCandidate} date={factDate} />
      <div
        className="core-metrics core-conclusions"
        aria-label="主判断与关键价位"
      >
        <div>
          <span>主判断</span>
          <strong>
            <CoreStatusMark
              tone={primary ? primaryJudgmentTone(primary) : "unknown"}
            >
              {primary?.label || "待核验"}
            </CoreStatusMark>
          </strong>
          {primary && <small title={primary.summary}>{primary.summary}</small>}
        </div>
        {primary && <CoreJudgmentConditions judgment={primary} />}
      </div>
      <div
        className="core-detail-tabs"
        role="tablist"
        aria-label="核心观察详情"
      >
        {coreDetailTabs.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${tabId}-${item.id}-tab`}
            aria-selected={tab === item.id}
            aria-controls={`${tabId}-${item.id}-panel`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % coreDetailTabs.length
                  : event.key === "ArrowLeft"
                    ? (index - 1 + coreDetailTabs.length) %
                      coreDetailTabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? coreDetailTabs.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              setTab(coreDetailTabs[next].id);
              const buttons =
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  "[role=tab]",
                );
              buttons?.[next].focus();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {panel(
        "judgment",
        <>
          <ResearchBlock title="判断依据" className="core-thesis">
            <p className="core-thesis-line">
              <CoreSemanticText
                value={primary?.reason || thesis || stage.reason}
                tone={stageTone(stage.code)}
              />
            </p>
          </ResearchBlock>
          <details className="core-detail-evidence">
            <summary>收盘事实、证伪与原始依据</summary>
            <CoreCloseSummary
              value={candidate.close_summary}
              basis={factDate}
            />
            <CoreFalsification candidate={analysisCandidate} />
            <ReadingLines value={analysis.counter} empty="" />
            {view && (
              <CoreCandidateBrief
                view={view}
                instrumentId={candidate.instrument_id}
                period="after_close"
                showSummary={false}
              />
            )}
          </details>
        </>,
      )}
      {panel(
        "chart",
        <>
          <div className="core-detail-actions">
            <button
              className="btn"
              type="button"
              id="core-archive-chart-tab"
              aria-label="打开完整K线"
              disabled={!onChart}
              title={
                chartDate
                  ? `图表依据 ${chartDate}；所选日指标仍按自身来源核验`
                  : "缺少已核验的图表收盘依据"
              }
              onClick={onChart}
            >
              <ChartNoAxesCombined size={15} />
              打开完整K线 <ArrowUpRight size={13} />
            </button>
            <span>本地前复权 · 日 / 周 / 月 · MA、MACD、KDJ、BOLL</span>
          </div>
        </>,
      )}
      {panel(
        "plan",
        <>
          <ResearchBlock title="下一步观察">
            <p>
              {text(record(candidate.close_summary).next_session_bias) ||
                text(candidate.plan?.action) ||
                primary?.summary ||
                "暂无冻结的次日计划。"}
            </p>
          </ResearchBlock>
          {view && (
            <details
              className="core-detail-evidence"
              open={initialTab === "plan" || undefined}
            >
              <summary>冻结竞价预案与 09:25 对照</summary>
              <CoreCandidateAuction
                view={view}
                instrumentId={candidate.instrument_id}
              />
            </details>
          )}
          <details className="core-detail-evidence">
            <summary>完整次日情景</summary>
            <CoreNextPlan plan={record(candidate.plan)} candidate={candidate} />
          </details>
        </>,
      )}
      {panel(
        "process",
        <>
          <ResearchBlock title="盘中处理">
            <strong>{text(process.label) || "分钟过程待核验"}</strong>
            <ReadingLines
              value={lines(process.evidence).slice(0, 1)}
              empty=""
            />
          </ResearchBlock>
          {view && (
            <details className="core-detail-evidence">
              <summary>采样记录与收盘回执</summary>
              <CoreCandidateBrief
                view={view}
                instrumentId={candidate.instrument_id}
                period="intraday"
              />
              <CoreProcessAndClose
                view={{
                  ...view,
                  sampling: {
                    ...view.sampling,
                    samples: rows(view.sampling?.samples).filter(
                      (sample) =>
                        text(record(sample.quote).instrument_id) ===
                        candidate.instrument_id,
                    ),
                  },
                }}
              />
            </details>
          )}
        </>,
      )}
      {panel(
        "levels",
        <ResearchBlock title="冻结价位与失效影响">
          <p className="core-note">
            按生成日及当时价格口径冻结；不随后来的行情下移原参照，不把触价当作成交。
          </p>
          {levels.length ? (
            <div className="core-price-levels">
              <table>
                <thead>
                  <tr>
                    <th>参照</th>
                    <th>价格 / 元</th>
                    <th>形成日期</th>
                    <th>当前核验</th>
                  </tr>
                </thead>
                <tbody>
                  {levels.map((condition, index) => (
                    <tr key={index}>
                      <th>{text(condition.scope)}</th>
                      <td>{num(condition.price)}</td>
                      <td>{text(condition.reference_date)}</td>
                      <td>{text(condition.status) || "待核验"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="core-note">价格可比来源不足，暂无明确数值参照。</p>
          )}
          <CoreFalsification candidate={analysisCandidate} />
        </ResearchBlock>,
      )}
      {panel(
        "history",
        <>
          <ResearchBlock title="持续跟踪与变化">
            <p>
              {text(retention.why) ||
                (candidate.lifecycle === "archived"
                  ? "保留原假设失效档案，等待独立的新修复证据。"
                  : "保留候选档案；是否继续重点观察与能否新参与分别核验。")}
            </p>
            <ReadingLines
              value={retention.what_changed}
              empty="本快照没有更多已核实的变化记录。"
            />
            <small>
              初次观察 {candidate.first_observed_date} · 资料有效日{" "}
              {candidate.effective_date} · 应用已知日 {candidate.knowledge_date}{" "}
              · 修订 {candidate.revision}
            </small>
            {tab === "history" && (
              <CoreCandidateHistory candidate={candidate} date={date} />
            )}
          </ResearchBlock>
          <ResearchBlock title="当时可知的来源与证据">
            {evidence.length ? (
              <div className="core-source-list">
                {evidence.map((entry, i) => (
                  <article key={i}>
                    <span>{entry.date}</span>
                    <strong>{entry.title}</strong>
                    <p>{entry.detail}</p>
                    {safeSourceLink(entry.url) && (
                      <a
                        href={safeSourceLink(entry.url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        查看原始来源 <ArrowUpRight size={12} />
                      </a>
                    )}
                  </article>
                ))}
              </div>
            ) : (
              <p className="core-note">
                没有观察日之前的已核资料，未知不填补。
              </p>
            )}
          </ResearchBlock>
          {onMaintain && (
            <details className="core-optional-correction">
              <summary>人工补充与纠正（可选）</summary>
              <p className="core-note">
                自动发现与阶段判断不依赖手工设置；补充会留下新的修订和真实已知时间。
              </p>
              <button
                id="core-archive-append-event"
                className="btn"
                type="button"
                onClick={onMaintain}
              >
                <FileClock size={14} />
                追加研究事件
              </button>
            </details>
          )}
        </>,
      )}
      {["judgment", "plan", "process"].includes(tab) && (
        <p className="core-note core-detail-note">
          {quote ? `行情依据 ${factDate}` : "行情依据日待核验"} ·
          完整收盘与分钟确认分别核验。
        </p>
      )}
      <CandidateMetrics candidate={metricCandidate} date={factDate} extra />
    </div>
  );
}

export function CoreDirectionOverview({ view }: { view: CoreObservationView }) {
  const background = coreResearchBackground(view);
  const market = record(background?.market || view.market);
  const stage = record(market.stage);
  const events = record(market.event_counts);
  const seal = record(market.seal_rate);
  const basis =
    background?.basis_date ||
    view.basis_date ||
    text(view.snapshot?.basis_date) ||
    view.date;
  return (
    <section
      className="core-market-strip"
      aria-label="市场环境概览"
      title={text(market.scope_notice) || text(events.scope)}
    >
      <div>
        <strong>市场环境</strong>
        <small>{basis} 收盘依据</small>
      </div>
      {(["up", "down"] as const).map((kind) => {
        const count = record(events[kind]);
        const known =
          events.date === basis &&
          finite(count.confirmed_count) &&
          Number.isInteger(count.confirmed_count) &&
          count.confirmed_count >= 0;
        return (
          <div
            key={kind}
            title={[
              text(count.reason) || text(events.scope) || "同日来源池覆盖不足",
              known && count.complete !== true && finite(count.candidate_count)
                ? `${count.candidate_count}个来源候选`
                : "",
              known && count.complete !== true && finite(count.unknown_count)
                ? `${count.unknown_count}个未核`
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <small>{kind === "up" ? "涨停" : "跌停"}</small>
            <strong className={kind === "up" ? "up" : "down"}>
              {known
                ? `${count.complete === true ? "" : "已核 "}${count.confirmed_count}`
                : "待核验"}
            </strong>
          </div>
        );
      })}
      <div title={text(seal.scope) || "涨停与炸板须具备同日同范围核验结果"}>
        <small>封板率</small>
        <strong>
          {seal.date === basis && finite(seal.value_pct)
            ? `${num(seal.value_pct, 1)}%`
            : "待核验"}
        </strong>
      </div>
      <span
        className="core-pill"
        title={text(stage.summary) || text(market.reason)}
      >
        {text(stage.label) || "市场阶段待核验"}
      </span>
    </section>
  );
}

export function CoreDirectionGroups({
  view,
  candidates = view.candidates,
  factDate = view.basis_date || view.date,
  onSelect,
}: {
  view: CoreObservationView;
  candidates?: Candidate[];
  factDate?: string;
  onSelect?: (symbol: string) => void;
}) {
  const evidence = new Map(
    rows(view.directions).map((item) => [
      `${text(item.scope)}:${text(item.name)}`,
      item,
    ]),
  );
  const byDirection = new Map<string, Candidate[]>();
  for (const candidate of orderedCandidates(candidates)) {
    const name = shortDirection(candidate.direction);
    if (!name) continue;
    const key = `${candidate.scope}:${name}`;
    const group = byDirection.get(key);
    if (group) group.push(candidate);
    else byDirection.set(key, [candidate]);
  }
  if (!byDirection.size)
    return <p className="core-note">所选日暂无方向样本。</p>;
  function chips(items: Candidate[]) {
    return items.map((candidate) => {
      const stage = candidateStage(candidate);
      return (
        <button
          key={candidate.candidate_id}
          type="button"
          id={`core-direction-${candidate.candidate_id}`}
          className="core-direction-chip"
          disabled={!onSelect}
          onClick={() => onSelect?.(candidate.instrument_id)}
        >
          <strong>{candidate.name}</strong>
          <span>{stage.label}</span>
        </button>
      );
    });
  }
  return (
    <>
      <div className="core-direction-grid">
        {[...byDirection].map(([key, items]) => {
          const source = evidence.get(
            `${items[0].scope}:${items[0].direction}`,
          );
          const counts = { up: 0, flat: 0, down: 0, unknown: 0 };
          const highlights: Candidate[] = [],
            risk: Candidate[] = [];
          for (const candidate of items) {
            const quote = candidateQuote(candidate, factDate);
            const value = quote
              ? (quote.change_pct ?? candidate.facts?.change_pct)
              : null;
            counts[
              !finite(value)
                ? "unknown"
                : value > 0
                  ? "up"
                  : value < 0
                    ? "down"
                    : "flat"
            ]++;
            const stage = candidateStage(candidate).code;
            if (
              ["divergence", "negative_feedback", "ebb", "archived"].includes(
                stage,
              ) ||
              observationPriority(candidate) === "retained"
            )
              risk.push(candidate);
            else if (
              ["focus", "acceleration", "repair"].includes(stage) ||
              observationPriority(candidate) === "focus"
            )
              highlights.push(candidate);
          }
          return (
            <section key={key}>
              <header>
                <h3>{shortDirection(items[0].direction)}</h3>
                <span>
                  {items[0].scope === "growth_arbitrage" ? "创业板 · " : ""}
                  {items.length}只
                </span>
              </header>
              <div className="core-direction-counts">
                <span className="up">{counts.up} 涨</span>
                <span>{counts.flat} 平</span>
                <span className="down">{counts.down} 跌</span>
                {!!counts.unknown && <span>{counts.unknown} 未知</span>}
              </div>
              <div className="core-direction-breadth" aria-hidden="true">
                {Object.entries(counts).map(
                  ([tone, count]) =>
                    count > 0 && (
                      <span
                        key={tone}
                        data-breadth={tone}
                        style={{ flexGrow: count }}
                      />
                    ),
                )}
              </div>
              {!!highlights.length && (
                <div className="core-direction-chips">{chips(highlights)}</div>
              )}
              {!!risk.length && (
                <div className="core-direction-risk">
                  <small>分歧 / 退潮观察 · {risk.length}只</small>
                  <div className="core-direction-chips">{chips(risk)}</div>
                </div>
              )}
              <details>
                <summary>观察与否定要点</summary>
                <ReadingLines
                  value={source?.confirm}
                  empty="核对同日个股结构与相关样本能否保持。"
                />
                <ReadingLines
                  value={source?.deny}
                  empty="原保持位失守时复核该股的失败记录。"
                />
                <div className="core-direction-chips">
                  {chips(
                    items.filter(
                      (item) =>
                        !highlights.includes(item) && !risk.includes(item),
                    ),
                  )}
                </div>
              </details>
            </section>
          );
        })}
      </div>
      <p className="core-note">
        强弱统计覆盖已列样本。市场、题材和个股阶段分别核验，新批次与旧轮次修复分别留档。
      </p>
    </>
  );
}

export function CoreProcessAndClose({ view }: { view: CoreObservationView }) {
  const execution = coreSamplingExecution(view.sampling, view.date);
  const sampling = execution.sampling,
    closing = record(view.close_result);
  const settings = record(sampling.settings);
  const samples = execution.samples;
  return (
    <div className="core-process-grid">
      <ResearchBlock
        title={
          <>
            <Activity size={16} />
            盘中观察过程
          </>
        }
      >
        <div className="core-process-sampling-state">
          <CoreStatusMark tone={execution.statusTone}>
            {execution.label}
          </CoreStatusMark>
          <CoreStatusMark tone="unknown">信号未核验</CoreStatusMark>
        </div>
        {execution.sampleCount !== null && (
          <p className="core-note">
            全池当日有效样本（按当时核验）{num(execution.validSamples, 0)} /{" "}
            {num(execution.sampleCount, 0)} 条
          </p>
        )}
        <p>
          {text(sampling.reason) ||
            (settings.enabled === true
              ? "采样已开启。"
              : "尚未启用本模块分钟采样；日线无法重建盘中先后顺序。")}
        </p>
        {text(record(sampling.freshness).label) && (
          <p className="core-note">
            当前采样新鲜度：{text(record(sampling.freshness).label)}
          </p>
        )}
        {samples.length > 0 && (
          <div className="core-sampling-list">
            {samples.map((sample, i) => {
              const quote = record(sample.quote),
                state = record(sample.state);
              return (
                <article key={i}>
                  <strong>
                    {text(quote.instrument_id) ||
                      text(sample.label) ||
                      "已接收样本"}{" "}
                    ·{" "}
                    {sample.current_valid === true
                      ? "最近窗口内样本有效"
                      : "当前样本待核验"}
                  </strong>
                  <p
                    title={
                      text(sample.current_reason) ||
                      text(state.reason) ||
                      text(quote.reason) ||
                      undefined
                    }
                  >
                    {coreSamplingReason(sample.current_reason) ||
                      coreSamplingReason(state.reason) ||
                      coreSamplingReason(quote.reason) ||
                      text(sample.detail) ||
                      (state.valid === true
                        ? "已通过当时采样核验"
                        : "当时采样有效性与具体原因待核验。")}
                  </p>
                  <small>
                    原留存核验：
                    {state.valid === true ? "当时批次通过" : "当时待核验"}。
                  </small>
                  <small>
                    应用接收 {dateTime(quote.received_at_ms)} · 批次来源{" "}
                    {dateTime(quote.source_time_ms)}
                  </small>
                  <small>
                    逐股报价时刻{" "}
                    {quote.quote_time_ms
                      ? dateTime(quote.quote_time_ms)
                      : "未核验"}{" "}
                    · 原留存连续性{" "}
                    {state.continuity === "continuous_batch_samples"
                      ? "连续批次"
                      : state.continuity === "reseeded"
                        ? "已重新计样"
                        : "待核验"}
                  </small>
                </article>
              );
            })}
          </div>
        )}
        <small>
          核心1分钟 /
          关联5分钟是独立采样设计；未取得有效分钟来源时，不将“曾反抽、收盘失败”标成已确认的盘中买点。
        </small>
      </ResearchBlock>
      <ResearchBlock
        title={
          <>
            <FileClock size={16} />
            收盘结果
          </>
        }
      >
        <span className="core-process-state">
          {closing.date === view.date ? "所选日收盘事实" : "收盘回执待核验"}
        </span>
        <p>
          {text(closing.reason) ||
            "没有所选日核验过的收盘结果，不使用其他日期替代。"}
        </p>
        {text(closing.source) && <small>来源 {text(closing.source)}</small>}
        <p className="core-note">
          收盘涨停不证明盘中修复已保持；收盘跌停也不能据日线断言发生于尾盘。盘中判断与最终结果分别留存。
        </p>
      </ResearchBlock>
    </div>
  );
}

const intradayStatus: Record<CoreIntradayItem["state"], [string, CoreTone]> = {
  waiting: ["等待", "info"],
  triggered: ["已触发", "positive"],
  invalidated_today: ["今日走弱", "negative"],
  unverified: ["待核验", "unknown"],
};

export function CoreIntradayBoard({
  data,
  selectedId,
  onSelect,
  basisDate,
  recap = false,
}: {
  data: NonNullable<CoreObservationView["intraday_5m"]>;
  selectedId?: string;
  onSelect: (item: CoreIntradayItem) => void;
  basisDate?: string;
  recap?: boolean;
}) {
  if (!data.items.length && !basisDate) return null;
  const states = {
    waiting: 0,
    triggered: 0,
    invalidated_today: 0,
    unverified: 0,
  };
  for (const item of data.items) states[item.state]++;
  const sampled = recap
    ? data.items.filter((item) => item.latest_sample).length
    : 0;
  const confirmed = recap
    ? data.items.filter(
        (item) => item.confirmation || item.state === "triggered",
      ).length
    : 0;
  return (
    <section
      className="core-intraday-board"
      aria-label={recap ? "当日盘中 5 分钟采样复盘" : "今日重点 5 分钟看板"}
    >
      <header>
        <h2>{recap ? "当日盘中 5 分钟采样复盘" : "今日重点 5 分钟看板"}</h2>
        <div className="core-intraday-meta">
          {recap && (
            <span className="core-pill">
              采样 {sampled} 只 · 曾触发 {confirmed} 只
            </span>
          )}
          {!!data.items.length && (
            <span className="core-pill">
              已触发 {states.triggered} · 等待 {states.waiting} · 今日走弱{" "}
              {states.invalidated_today}
              {!!states.unverified && ` · 待核验 ${states.unverified}`}
            </span>
          )}
          {(data.latest_window_end || basisDate) && (
            <span
              className="core-pill"
              title={basisDate ? `日线与图表依据 ${basisDate} 收盘` : undefined}
            >
              {data.latest_window_end && `${data.latest_window_end} 窗口已收口`}
              {data.latest_window_end && basisDate && " · "}
              {basisDate && `依据 ${basisDate.slice(5)} 收盘`}
            </span>
          )}
        </div>
      </header>
      {!!data.items.length && (
        <div className="core-intraday-grid">
          {data.items.map((item) => {
            const [label, statusTone] = intradayStatus[item.state];
            const level = item.key_level;
            const defense = item.defense_level;
            const price = item.latest_sample?.latest_price;
            const previous = item.latest_sample?.previous_close;
            const change =
              item.action_verification &&
              finite(price) &&
              finite(previous) &&
              previous > 0
                ? (price / previous - 1) * 100
                : null;
            const second =
              item.mode === "holding" &&
              item.prior_high &&
              (!defense || defense.price === level?.price)
                ? item.prior_high
                : defense;
            const secondLabel = second === item.prior_high ? "前高" : "防守";
            return (
              <button
                key={item.candidate_id}
                type="button"
                id={`core-session-stock-${item.instrument_id}`}
                className="core-intraday-card"
                data-selected={selectedId === item.candidate_id}
                aria-pressed={selectedId === item.candidate_id}
                onClick={() => onSelect(item)}
              >
                <span className="core-intraday-card-head">
                  <span>
                    <strong>{item.name}</strong>
                    <small>{item.instrument_id.slice(0, 6)}</small>
                  </span>
                  <CoreStatusMark tone={statusTone}>{label}</CoreStatusMark>
                </span>
                <span
                  className="core-intraday-card-quote"
                  title={
                    item.latest_sample
                      ? `留存分钟 ${item.latest_sample.slot_key}`
                      : "尚无有效分钟样本"
                  }
                >
                  <b>{num(price, 2)}</b>
                  {change != null && (
                    <small className={tone(change)} title="较可核验前收">
                      {percent(change)}
                    </small>
                  )}
                  {item.primary_judgment && (
                    <span title="主判断">{item.primary_judgment}</span>
                  )}
                </span>
                <span className="core-intraday-anchors">
                  {level && (
                    <span
                      title={[
                        level.source,
                        level.reference_date,
                        finite(item.distance_pct) &&
                          `距关键位 ${percent(item.distance_pct)}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      {item.mode === "holding" ? "保持" : "突破"}{" "}
                      <b>{num(level.price)}</b>
                    </span>
                  )}
                  {second && (
                    <span title={`${second.source} · ${second.reference_date}`}>
                      {secondLabel} <b>{num(second.price)}</b>
                    </span>
                  )}
                  {!level && !second && <small>关键位待核验</small>}
                </span>
                {item.reason && (
                  <small className="core-intraday-reason" title={item.reason}>
                    {item.reason}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function CoreSessionArchive({
  view,
  period,
  onPeriod,
  onSelect,
}: {
  view: CoreObservationView;
  period: CoreBriefingPeriod;
  onPeriod: (period: CoreBriefingPeriod) => void;
  onSelect: (instrumentId: string, tab?: CoreDetailTab) => void;
}) {
  const focus = view.overview?.items.map((item) => item.basis_candidate) || [];
  const basis = view.basis_snapshot;
  const snapshotId = text(view.snapshot?.snapshot_id);
  const basisId = text(basis?.snapshot?.snapshot_id);
  const published = corePublishedTime(view.snapshot?.published_at_ms);
  const data = view.intraday_5m;
  return (
    <div className="core-reading-body">
      <p className="core-note">
        {view.kind === "daily_close"
          ? "当日正式收盘投影"
          : view.kind === "session_plan"
            ? "当日观察计划"
            : view.reason || "暂无当日核心投影"}
        {published && ` · ${published} 发布（北京时间）`}
      </p>
      <CoreObservationBriefs
        view={view}
        period={period}
        onPeriod={onPeriod}
        onSelect={(symbol) =>
          onSelect(
            symbol,
            period === "intraday"
              ? "process"
              : period === "next_session"
                ? "plan"
                : "judgment",
          )
        }
      />
      {period === "intraday" && (
        <>
          {data?.date === view.date && (
            <CoreIntradayBoard
              data={data}
              recap={view.kind === "daily_close" || !!data.replay}
              basisDate={
                view.overview?.basis_date || view.basis_date || view.date
              }
              onSelect={(item) => onSelect(item.instrument_id, "process")}
            />
          )}
          <details className="core-reading-disclosure">
            <summary>采样与执行回执</summary>
            <CoreSamplingStatus view={view} />
            <CoreProcessAndClose view={view} />
          </details>
        </>
      )}
      {period === "after_close" && <CoreDirectionOverview view={view} />}
      {period === "next_session" && (
        <CoreAuctionDisclosure
          view={view}
          focus={focus.length ? focus : focusedCandidates(view.candidates)}
          basisDate={view.overview?.basis_date || view.basis_date || view.date}
          nextFocus={focusedCandidates(view.candidates)}
          onSelect={(symbol) => onSelect(symbol, "plan")}
        />
      )}
      <details className="core-reading-disclosure">
        <summary>留存快照与前日资料</summary>
        <CoreSourceFacts
          facts={[
            ["所选日投影", snapshotId],
            ["冻结名单依据", view.overview?.basis_date],
            ["冻结名单投影", view.overview?.basis_snapshot_id],
            [
              "冻结名单发布",
              corePublishedTime(view.overview?.basis_published_at_ms),
            ],
            ["行情来源", view.snapshot?.primary_snapshot_id],
          ]}
        />
        {basis &&
          basisId &&
          basis.date < view.date &&
          basisId !== snapshotId && (
            <section>
              <h3>{basis.date} 收盘投影</h3>
              <p className="core-note">
                {corePublishedTime(basis.snapshot?.published_at_ms) ||
                  "发布时间待核"}
              </p>
              <CoreSourceFacts facts={[["前日投影", basisId]]} />
              <CoreDirectionOverview view={basis} />
              <CoreObservationBriefs view={basis} initialPeriod="after_close" />
            </section>
          )}
      </details>
    </div>
  );
}

function CoreCurrentDiagnostics({
  currentDate,
  view,
}: {
  currentDate?: string;
  view: CoreObservationView | null;
}) {
  const current = useApi<CoreObservationView>(
    currentDate && view?.date !== currentDate
      ? coreObservationPath(currentDate)
      : null,
  );
  const source = view?.date === currentDate ? view : current.data;
  if (current.error)
    return <ErrorBox message={current.error} retry={current.reload} />;
  if (!source || source.date !== currentDate)
    return current.loading ? (
      <Loading />
    ) : (
      <p className="core-note">服务当前日期与运行回执待核。</p>
    );
  return (
    <>
      <CoreSamplingStatus view={source} />
      {source.preparation?.date === currentDate && (
        <section>
          <h4>本机档案准备</h4>
          <CoreSourceFacts
            facts={[
              ["核对时间", corePublishedTime(source.preparation.checked_at_ms)],
              ["行情依据日", source.preparation.basis_date],
              ["盘前计划缺口", record(source.preparation.session).reason],
              [
                "档案自动评估回执",
                record(source.preparation.automatic_observation).reason,
              ],
            ]}
          />
        </section>
      )}
    </>
  );
}

export default function CoreObservation({
  date,
  dates = [],
  onDate,
  onServerToday,
}: CoreObservationProps) {
  const view = useApi<CoreObservationView>(
    date ? coreObservationPath(date) : null,
  );
  const active = usePageActive();
  const bound = view.data?.date === date ? view.data : null;
  const revision = useCoreRevisionRefresh({
    date,
    active,
    loading: view.loading,
    onChanged: view.reload,
    viewRevision: bound?.revision,
  });
  useEffect(() => {
    const serverDay = text(bound?.today) || text(bound?.today_pool_date);
    if (serverDay) onServerToday?.(serverDay);
  }, [bound?.today, bound?.today_pool_date, onServerToday]);

  return (
    <CoreObservationPage
      date={date}
      dates={dates}
      onDate={onDate}
      view={bound}
      reload={view.reload}
      loading={view.loading}
      error={view.error}
      refreshStatus={
        <>
          本机版本检查{" "}
          {revision.checkedAtMs
            ? corePublishedTime(revision.checkedAtMs)
            : "尚未完成"}
          {revision.checking ? " · 检查中" : ""}
          {revision.error ? ` · ${revision.error}` : ""}
        </>
      }
    />
  );
}

const headings: Record<CoreReadingPage["kind"], string> = {
  work: "观察工作台",
  pool: "研究池与档案",
  archive: "历史个股档案",
  discovery: "研究池与档案",
  maintenance: "研究池与档案",
  edit: "维护研究档案",
  sessions: "时段资料与快照",
  alerts: "当日提醒",
  settings: "当前采集设置",
  chart: "个股日 K",
  "manual-chart": "个股日 K",
};

export function CoreObservationPage({
  date,
  dates = [],
  onDate,
  view,
  reload,
  loading,
  error,
  refreshStatus,
}: CoreObservationProps & {
  view: CoreObservationView | null;
  reload: () => void;
  loading?: boolean;
  error?: string;
  refreshStatus?: ReactNode;
}) {
  const active = usePageActive();
  const { page, go, back, root, previous } = useCoreReadingNavigation(
    date,
    active,
  );
  const [selectedId, setSelectedId] = useState("");
  const [evidence, setEvidence] = useState<CoreEvidence | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [original, setOriginal] = useState<CoreAlert | null>(null);
  const [alertNote, setAlertNote] = useState("");
  const [filters, setFilters] = useState(corePoolInitial);
  const [groupFilters, setGroupFilters] = useState({
    ...corePoolInitial,
    status: "all" as CorePoolStatus,
  });
  const [discoveryFilters, setDiscoveryFilters] = useState<
    Record<string, { query?: string; selected?: string }>
  >({});
  const [currentQuery, setCurrentQuery] = useState("");
  const [currentStatus, setCurrentStatus] = useState<CorePoolStatus | "any">(
    "any",
  );
  const [diagnostics, setDiagnostics] = useState(false);
  const [archiveTabs, setArchiveTabs] = useState<Record<string, CoreDetailTab>>(
    {},
  );
  const calendar = useMemo(
    () => [...new Set([...dates, ...(view?.available_dates || [])])].sort(),
    [dates, view?.available_dates],
  );
  const candidates = useMemo(
    () => (view?.date === date ? coreArchiveCandidates(view) : []),
    [view, date],
  );
  const overview = view?.overview?.date === date ? view.overview : null;
  const basis = overview?.basis_date;
  const frozen = overview?.items.slice(0, 5) || [];
  const current = view?.today_pool_date || view?.today;
  const historical = !!current && date < current;
  const scope =
    page.kind === "edit" ||
    page.kind === "maintenance" ||
    page.kind === "settings"
      ? `当前本机 · ${current || "服务今日"} · 页面观察日 ${date}`
      : `${historical ? "历史回放" : "观察日"} · ${date}`;
  const symbol = "symbol" in page ? page.symbol : undefined;
  const candidate = candidates.find((row) => row.instrument_id === symbol);
  const frozenMatch = frozen.find((row) => row.instrument_id === symbol);
  const bodyKey = page.kind === "sessions" ? page.period : page.kind;
  const exactEvent = page.kind === "alerts" ? page.event : undefined;
  useEffect(() => setAlertNote(""), [exactEvent]);

  function openArchive(symbol: string, tab?: CoreDetailTab, origin?: string) {
    if (tab) setArchiveTabs((value) => ({ ...value, [symbol]: tab }));
    go({ kind: "archive", symbol, tab }, origin);
  }
  function openFrozen(item: CoreOverviewItem, open?: CoreEvidence) {
    setSelectedId(item.candidate_id);
    setEvidence(open || null);
    go({ kind: "work" });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const control = document.getElementById(
          open ? `core-proof-${open}` : `core-roster-${item.candidate_id}`,
        );
        (control?.getClientRects().length
          ? control
          : document.getElementById("core-work-stock-heading")
        )?.focus();
      }),
    );
  }
  function handleAlert(event: CoreAlertNavigationTarget, exact?: string) {
    if (event.trade_date !== date) {
      openCoreAlert(event);
      return;
    }
    if (event.event_id !== exact) {
      go({
        kind: "alerts",
        symbol: event.instrument_id || undefined,
        event: event.event_id,
      });
      return;
    }
    const item = frozen.find(
      (row) => row.instrument_id === event.instrument_id,
    );
    if (item) openFrozen(item);
    else if (
      event.instrument_id &&
      candidates.some((row) => row.instrument_id === event.instrument_id)
    )
      openArchive(event.instrument_id);
    else
      setAlertNote(
        event.instrument_id
          ? `所选日没有 ${event.instrument_id} 的可见研究对象。`
          : "这条提醒对应观察日整体状态。",
      );
  }
  function sources(item: CoreOverviewItem) {
    const daily = view?.kind === "daily_close" ? view.snapshot : null;
    const output = record(view?.source);
    const close = view?.candidates.find(
      (row) =>
        row.instrument_id === item.instrument_id &&
        row.close?.date === date &&
        row.close.price === item.next.close?.price,
    )?.close;
    const published = text(close?.published_at);
    const marketPublished = published.endsWith("+08:00")
      ? published.slice(0, -6).replace("T", " ")
      : corePublishedTime(Date.parse(published));
    return (
      <>
        <p className="core-note">
          依据日与实际发布时间分别留存，时刻为北京时间。
        </p>
        {item.next.judgment?.basis_date === date &&
          item.next.judgment.reason && (
            <p className="core-note core-source-judgment">
              {item.next.judgment.reason}
            </p>
          )}
        <CoreSourceFacts
          facts={[
            [
              `${item.quote.date} 冻结名单发布`,
              corePublishedTime(overview?.basis_published_at_ms),
            ],
            ["冻结名单投影", overview?.basis_snapshot_id],
            [`${date} 主行情发布`, marketPublished],
            ["主行情快照", daily?.primary_snapshot_id],
            [`${date} 核心投影发布`, corePublishedTime(daily?.published_at_ms)],
            ["所选日核心投影", daily?.snapshot_id],
            [
              "个股正式结果留档",
              item.next.snapshot_id !== daily?.snapshot_id
                ? item.next.snapshot_id
                : null,
            ],
            ["核心投影指纹", daily?.input_sha256 || output.input_sha256],
            ["盘中计划", item.intraday.session_plan_id],
            ["采样编号", item.intraday.sample_id],
            ["采样指纹", item.intraday.source_sha256],
            ["竞价预案", item.auction.plan_id],
            ["竞价终态", item.auction.source_snapshot_id],
            ["竞价指纹", item.auction.source_sha256],
          ]}
        />
        <button
          id="core-frozen-archive"
          className="core-text-button"
          type="button"
          onClick={() =>
            go(
              { kind: "archive", symbol: item.instrument_id, frozen: true },
              "core-frozen-archive",
            )
          }
        >
          查看依据日档案 <ArrowUpRight size={13} />
        </button>
      </>
    );
  }
  function reading() {
    if (page.kind === "alerts")
      return (
        <div className="core-reading-body">
          {page.event && (
            <button
              id="core-alert-list"
              className="core-text-button"
              type="button"
              onClick={() => {
                const list = { kind: "alerts", symbol: page.symbol } as const;
                if (previous.kind === "alerts" && !previous.event) back(list);
                else go(list);
              }}
            >
              当日提醒列表
            </button>
          )}
          {page.symbol && (
            <p className="core-note">
              证券 {page.symbol}
              {!page.event && (
                <>
                  {" "}
                  ·{" "}
                  <button
                    className="core-text-button"
                    type="button"
                    onClick={() => go({ kind: "alerts" })}
                  >
                    查看当日全部
                  </button>
                </>
              )}
            </p>
          )}
          {alertNote && <p role="status">{alertNote}</p>}
          <CoreAlertReader
            key={`${page.symbol}:${page.event}`}
            date={date}
            instrumentId={page.symbol}
            eventId={page.event}
            locateAvailable={!!view}
            onOpen={(event) => handleAlert(event, page.event)}
          />
        </div>
      );
    if (page.kind === "settings")
      return (
        <div className="core-reading-body core-settings-reading">
          <section>
            <h3>盘中自动观察</h3>
            <CoreSamplingSettingsReader
              viewDate={date}
              onSaved={reload}
              offerAuction
            />
          </section>
          <section>
            <h3>每日 09:25 核心竞价采集</h3>
            <CoreAuctionSettingsReader
              onSaved={reload}
              revision={view?.auction?.settings?.revision}
            />
          </section>
          <details
            className="core-reading-disclosure"
            onToggle={(event) => setDiagnostics(event.currentTarget.open)}
          >
            <summary>运行诊断</summary>
            <p className="core-note" role="status">
              {refreshStatus}
            </p>
            {diagnostics && (
              <CoreCurrentDiagnostics currentDate={current} view={view} />
            )}
          </details>
        </div>
      );
    if (page.kind === "maintenance")
      return (
        <CoreCurrentPool
          query={currentQuery}
          onQuery={setCurrentQuery}
          status={currentStatus}
          onStatus={setCurrentStatus}
          onEdit={(id) =>
            go(
              { kind: "edit", id },
              id ? `core-current-${id}` : "core-current-add",
            )
          }
        />
      );
    if (page.kind === "edit") {
      const item = page.discovery
        ? datedDiscoveries(
            view?.discovery?.suggestions || view?.discovery?.items,
            date,
          ).find((row) => row.instrument_id === page.discovery)
        : undefined;
      if (page.discovery && !view && loading) return <Loading />;
      if (page.discovery && !item) return <Empty title="缺所选日的发现原档" />;
      return (
        <CorePoolEditor
          key={`${page.id || ""}:${page.discovery || ""}`}
          initialId={page.id}
          initialDiscovery={item}
          onSaved={reload}
        />
      );
    }
    if (!view) return null;
    if (page.kind === "pool") {
      const item = page.archiveGroup
        ? undefined
        : frozen.find((row) => row.instrument_id === page.group);
      const archive = page.archiveGroup
        ? candidates.find((row) => row.instrument_id === page.group)
        : undefined;
      const group = item
        ? {
            name: item.name,
            basis: item.quote.date,
            plan: item.basis_candidate.plan,
            direction: item.basis_candidate.direction,
          }
        : archive
          ? {
              name: archive.name,
              basis: date,
              plan: archive.plan,
              direction: archive.direction,
            }
          : undefined;
      if (page.group && !group)
        return <Empty title="所选日未留存该证券的计划" />;
      return (
        <>
          <CoreHistoricalPool
            view={view}
            candidates={candidates}
            filters={page.direction ? groupFilters : filters}
            onFilters={page.direction ? setGroupFilters : setFilters}
            group={group}
            direction={page.direction}
            onArchive={(id, origin) => openArchive(id, undefined, origin)}
            onShowDirection={(direction) =>
              go({ kind: "pool", direction }, "core-broad-group")
            }
            onShowPool={() => go({ kind: "pool" }, "core-clear-direction")}
          />
          {!page.group && !page.direction && (
            <details className="core-reading-disclosure">
              <summary>方向观察队列</summary>
              <CoreDirectionGroups
                view={view}
                candidates={candidates}
                factDate={date}
                onSelect={(id) => openArchive(id)}
              />
            </details>
          )}
        </>
      );
    }
    if (page.kind === "discovery") {
      const key = page.symbol || "";
      const filter = discoveryFilters[key];
      const update = (value: { query?: string; selected?: string }) =>
        setDiscoveryFilters((previous) => ({
          ...previous,
          [key]: { ...previous[key], ...value },
        }));
      return (
        <CoreDiscoverySuggestions
          view={view}
          date={date}
          historicalIds={new Set(candidates.map((item) => item.instrument_id))}
          query={filter?.query || ""}
          onQuery={(query) => update({ query })}
          selected={filter?.selected ?? page.symbol ?? ""}
          onSelect={(selected) => update({ selected })}
          onArchive={(id) =>
            openArchive(id, "history", `core-found-${id}-history`)
          }
          onMaintain={(id) => go({ kind: "edit", id })}
          onAdopt={(item) =>
            go(
              { kind: "edit", discovery: item.instrument_id },
              `core-found-${item.instrument_id}-adopt`,
            )
          }
        />
      );
    }
    if (page.kind === "sessions")
      return (
        <CoreSessionArchive
          view={view}
          period={page.period}
          onPeriod={(period) =>
            go({ kind: "sessions", period }, undefined, true)
          }
          onSelect={(id, tab) => openArchive(id, tab)}
        />
      );
    if (page.kind === "archive" && page.frozen) {
      if (!frozenMatch || !basis || frozenMatch.quote.date !== basis)
        return <Empty title="所选日暂无该证券原冻结档案" />;
      return (
        <div className="core-reading-body core-archive-reading">
          <div className="core-reading-links">
            <span>
              {date} 观察日 · {basis} 原冻结修订 {frozenMatch.revision}
            </span>
            <button
              id="core-basis-chart"
              type="button"
              className="core-text-button"
              onClick={() =>
                go(
                  {
                    kind: "chart",
                    symbol: frozenMatch.instrument_id,
                    frozen: true,
                  },
                  "core-basis-chart",
                )
              }
            >
              日 K 至 {basis.slice(5)} <ArrowUpRight size={13} />
            </button>
            <button
              id="core-basis-auction"
              type="button"
              className="core-text-button"
              onClick={() =>
                go(
                  { kind: "sessions", period: "next_session" },
                  "core-basis-auction",
                )
              }
            >
              核对留存竞价资料 <ArrowUpRight size={13} />
            </button>
          </div>
          <CoreCandidateDetails
            candidate={frozenMatch.basis_candidate}
            date={basis}
            basisDate={basis}
            chartDate={basis}
            initialTab={archiveTabs[`frozen:${frozenMatch.instrument_id}`]}
            onTabChange={(tab) =>
              setArchiveTabs((value) => ({
                ...value,
                [`frozen:${frozenMatch.instrument_id}`]: tab,
              }))
            }
            onChart={() =>
              go(
                {
                  kind: "chart",
                  symbol: frozenMatch.instrument_id,
                  frozen: true,
                },
                "core-archive-chart-tab",
              )
            }
          />
        </div>
      );
    }
    if (page.kind === "archive") {
      if (!candidate)
        return (
          <Empty
            title="所选日未留存该证券的研究档案"
            description="可回到历史池核对当时已知的修订。"
          />
        );
      const stock = candidate.instrument_id;
      const chartDate = coreViewChartDate(view, date, dates) || undefined;
      const sessionBasis =
        view.kind === "session_plan" ? text(view.snapshot?.basis_date) : "";
      const basisDate = candidateQuote(candidate, sessionBasis)
        ? sessionBasis
        : undefined;
      const discovery = datedDiscoveries(
        view.discovery?.suggestions || view.discovery?.items,
        date,
      ).some((row) => row.instrument_id === stock);
      const editable = view.today_pool?.find(
        (item) => item.candidate_id === candidate.candidate_id,
      );
      const openChart = (origin: string) =>
        go({ kind: "chart", symbol: stock }, origin);
      return (
        <div className="core-reading-body core-archive-reading">
          <div className="core-reading-links">
            <span>
              {basis
                ? `${basis} 冻结名单 · ${frozenMatch ? "已列入" : "未列入"}`
                : "冻结名单关系待核"}
            </span>
            {frozenMatch && (
              <button
                id="core-archive-original"
                type="button"
                className="core-text-button"
                onClick={() => openFrozen(frozenMatch, "condition")}
              >
                查看原冻结条件
              </button>
            )}
            {chartDate && (
              <button
                id="core-archive-chart"
                type="button"
                className="core-text-button"
                onClick={() => openChart("core-archive-chart")}
              >
                日 K 至 {chartDate.slice(5)} <ArrowUpRight size={13} />
              </button>
            )}
            {discovery && (
              <button
                id="core-archive-discovery"
                type="button"
                className="core-text-button"
                onClick={() => {
                  setDiscoveryFilters((value) => ({
                    ...value,
                    [stock]: { selected: stock },
                  }));
                  go(
                    { kind: "discovery", symbol: stock },
                    "core-archive-discovery",
                  );
                }}
              >
                查看发现记录 <ArrowUpRight size={13} />
              </button>
            )}
            {shortDirection(candidate.direction) && (
              <button
                id="core-archive-group"
                type="button"
                className="core-text-button"
                onClick={() =>
                  go(
                    { kind: "pool", group: stock, archiveGroup: true },
                    "core-archive-group",
                  )
                }
              >
                同组对照 <ArrowUpRight size={13} />
              </button>
            )}
            {editable && (
              <button
                id="core-archive-maintain"
                type="button"
                className="core-text-button"
                onClick={() =>
                  go(
                    { kind: "edit", id: editable.candidate_id },
                    "core-archive-maintain",
                  )
                }
              >
                打开当前维护 <ArrowUpRight size={13} />
              </button>
            )}
          </div>
          <CoreCandidateDetails
            key={stock}
            candidate={candidate}
            date={date}
            basisDate={basisDate}
            view={view}
            chartDate={chartDate}
            initialTab={archiveTabs[stock] || page.tab}
            onTabChange={(tab) =>
              setArchiveTabs((previous) => ({ ...previous, [stock]: tab }))
            }
            onChart={
              chartDate ? () => openChart("core-archive-chart-tab") : undefined
            }
            onMaintain={
              editable
                ? () => go({ kind: "edit", id: editable.candidate_id })
                : undefined
            }
          />
        </div>
      );
    }
    if (page.kind === "chart") {
      const cutoff = page.frozen
        ? frozenMatch?.quote.date === basis
          ? basis
          : null
        : coreViewChartDate(view, date, dates);
      const results = page.frozen
        ? frozen.map((item) => item.basis_candidate)
        : candidates;
      const id = page.symbol;
      if (!cutoff || !results.some((row) => row.instrument_id === id))
        return (
          <Empty
            title="尚无已核验的图表依据日"
            description="请返回原档案核对名单与日期。"
          />
        );
      const navigation = coreChartNavigation(results, cutoff, date);
      const step = (direction: -1 | 1) => {
        const neighbor =
          results[
            results.findIndex((row) => row.instrument_id === id) + direction
          ];
        if (neighbor)
          go({ ...page, symbol: neighbor.instrument_id }, undefined, true);
      };
      return (
        <StockReading
          id={id}
          asOf={cutoff}
          navigation={navigation}
          embedded
          onStep={step}
          onClose={() =>
            back(
              page.frozen ? { kind: "work" } : { kind: "archive", symbol: id },
            )
          }
        />
      );
    }
    return null;
  }

  const research = [
    "pool",
    "archive",
    "discovery",
    "maintenance",
    "edit",
  ].includes(page.kind);
  const fallback: CoreReadingPage =
    page.kind === "alerts" && page.event
      ? { kind: "alerts", symbol: page.symbol }
      : page.kind === "edit"
        ? { kind: "maintenance" }
        : page.kind === "archive"
          ? { kind: "pool" }
          : page.kind === "chart" && !page.frozen
            ? { kind: "archive", symbol: page.symbol }
            : { kind: "work" };
  return (
    <div ref={root} className="core-observation-page core-workspace">
      <nav className="core-reading-nav" aria-label="核心观察分区">
        <button
          id="core-nav-work"
          type="button"
          aria-current={
            !research && page.kind !== "settings" ? "page" : undefined
          }
          onClick={() => go({ kind: "work" }, "core-nav-work")}
        >
          观察工作台
        </button>
        <button
          id="core-nav-pool"
          type="button"
          aria-current={research ? "page" : undefined}
          onClick={() => go({ kind: "pool" }, "core-nav-pool")}
        >
          研究池与档案
        </button>
        <button
          id="core-nav-settings"
          type="button"
          aria-current={page.kind === "settings" ? "page" : undefined}
          onClick={() => go({ kind: "settings" }, "core-nav-settings")}
        >
          采集设置
        </button>
      </nav>
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && !view && <Loading />}
      {page.kind === "work" ? (
        <section
          className="core-work-frame"
          tabIndex={-1}
          data-core-reading-heading
          aria-label="观察工作台"
        >
          <header className="core-workspace-header">
            <div className="core-workspace-context">
              <span className="core-date-label">
                {historical ? "历史回放" : "观察日"}
              </span>
              <MarketDatePicker
                value={date}
                dates={calendar}
                onChange={(day) => onDate?.(day)}
                dateCopy={{
                  label: "核心观察日期",
                  title: "核心观察日",
                  help: "选择已留存交易日，仅切换核心观察日期",
                }}
              />
              <button
                className="btn small core-workspace-reload"
                type="button"
                onClick={reload}
                disabled={loading}
                aria-label="重新读取核心观察"
                title="重新读取核心观察"
              >
                <RefreshCw size={15} aria-hidden="true" />
              </button>
              <span className="core-workspace-basis">
                {basis ? (
                  <>
                    冻结依据 <time dateTime={basis}>{basis}</time>
                  </>
                ) : (
                  "前一交易日依据待核"
                )}
              </span>
            </div>
            <div className="core-workspace-tools">
              <button
                id="core-work-alerts"
                type="button"
                className="core-text-button"
                onClick={() => go({ kind: "alerts" }, "core-work-alerts")}
              >
                <Bell size={14} /> 当日提醒
              </button>
              <button
                id="core-work-sessions"
                type="button"
                className="core-text-button"
                onClick={() =>
                  go(
                    {
                      kind: "sessions",
                      period:
                        view?.kind === "daily_close"
                          ? "after_close"
                          : "intraday",
                    },
                    "core-work-sessions",
                  )
                }
              >
                时段资料与快照
              </button>
              {current && date !== current && onDate && (
                <button
                  type="button"
                  className="core-text-button"
                  onClick={() => onDate(current)}
                >
                  回到今日
                </button>
              )}
            </div>
          </header>
          {view && (
            <CoreObservationOverview
              overview={
                overview || {
                  version: "core-observation-overview-v1",
                  date,
                  state: "missing_basis",
                  basis_date: null,
                  next_trade_date: null,
                  basis_snapshot_id: null,
                  basis_published_at_ms: null,
                  items: [],
                  reason: view.reason || "尚无可核验的前一交易日冻结名单。",
                }
              }
              view={view}
              sampling={view.sampling}
              historical={historical}
              selectedId={selectedId}
              onSelect={setSelectedId}
              evidence={evidence}
              onEvidence={setEvidence}
              mobileOpen={mobileOpen}
              onMobileOpen={setMobileOpen}
              sources={sources}
              emptyAction={
                <button
                  className="core-text-button"
                  type="button"
                  onClick={() => go({ kind: "pool" })}
                >
                  打开研究池与档案
                </button>
              }
              actions={{
                chart: (item) =>
                  go(
                    { kind: "chart", symbol: item.instrument_id, frozen: true },
                    "core-frozen-chart",
                  ),
                group: (item) =>
                  go(
                    { kind: "pool", group: item.instrument_id },
                    "core-frozen-group",
                  ),
                alerts: (item) =>
                  go(
                    { kind: "alerts", symbol: item.instrument_id },
                    "core-stock-alert",
                  ),
                openAlert: setOriginal,
                sessions: (period) =>
                  go({ kind: "sessions", period }, "core-next-session"),
              }}
            />
          )}
        </section>
      ) : (
        <section className={`core-reading core-reading-${page.kind}`}>
          <button
            id="core-reading-back"
            className="core-text-button core-reading-back"
            type="button"
            onClick={() => back(fallback)}
          >
            <ArrowLeft size={15} /> 返回
          </button>
          <header className="core-reading-header">
            <span>{scope}</span>
            <h2 tabIndex={-1} data-core-reading-heading>
              {exactEvent
                ? "原提醒"
                : page.kind === "archive" && page.frozen
                  ? "依据日个股档案"
                  : headings[page.kind]}
            </h2>
          </header>
          {research && (
            <nav
              className="core-reading-nav core-reading-subnav"
              aria-label="研究池分区"
            >
              {(
                [
                  ["pool", "历史研究池"],
                  ["discovery", "自动发现"],
                  ["maintenance", "当前维护"],
                ] as const
              ).map(([kind, title]) => (
                <button
                  key={kind}
                  id={`core-pool-${kind}`}
                  type="button"
                  aria-current={
                    kind === page.kind ||
                    (kind === "pool" && page.kind === "archive") ||
                    (kind === "maintenance" && page.kind === "edit")
                      ? "page"
                      : undefined
                  }
                  onClick={() => go({ kind }, `core-pool-${kind}`)}
                >
                  {title}
                </button>
              ))}
            </nav>
          )}
          <div key={bodyKey}>{reading()}</div>
        </section>
      )}
      {original && (
        <Modal title="原提醒" onClose={() => setOriginal(null)}>
          <div className="modal-body core-short-alert">
            <small>
              {corePublishedTime(original.created_at_ms)}（北京时间）
            </small>
            <h3>{original.title}</h3>
            <p>{original.detail}</p>
            {!!original.watch_next.length && (
              <ReadingLines value={original.watch_next} />
            )}
            <button
              className="btn"
              type="button"
              onClick={() => {
                go(
                  {
                    kind: "alerts",
                    symbol: original.instrument_id || undefined,
                    event: original.event_id,
                  },
                  "core-stock-alert",
                );
                setOriginal(null);
              }}
            >
              查看原记录与依据 <ArrowUpRight size={14} />
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
