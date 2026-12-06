import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity,
  Bell,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronDown,
  FileClock,
  Filter,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Target,
} from "lucide-react";
import MarketDatePicker from "../../components/MarketDatePicker";
import CopyStockCode from "../../components/CopyStockCode";
import { CandleChart } from "../../components/DeferredCharts";
import { Empty, ErrorBox, Loading, Modal } from "../../components/UI";
import type { StockNavigation } from "../../components/stockNavigation";
import { useApi, usePageActive } from "../../lib/api";
import { dateTime, num, percent, tone } from "../../lib/format";
import CorePoolEditor from "./CorePoolEditor";
import CoreObservationOverview, {
  CoreJudgmentConditions,
  CoreFrozenEvidence,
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
  attentionAssessment,
  attentionMatches,
  candidateQuote,
  candidateStage,
  coreBackgroundCandidate,
  coreResearchBackground,
  coreChartNavigation,
  coreDetailTabs,
  datedDiscoveries,
  directionOptions,
  filterCandidates,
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
  samplingStatus,
  stageTone,
  shortDirection,
  text,
  visibleEvidence,
} from "./coreObservationPresentation";
import { CoreAlertReader, openCoreAlert } from "./CoreAlertFeed";
import { coreAlertTarget } from "./coreAlertPresentation";
import type { CoreAlertNavigationTarget } from "./coreAlertPresentation";
import "./CoreObservation.css";
import "./CoreWorkspace.css";

type OnStock = (instrumentId: string, navigation?: StockNavigation) => void;
export type CoreObservationProps = {
  date: string;
  dates?: string[];
  onDate?: (date: string) => void;
  onStock?: OnStock;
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
export function LifecycleBadge({ value }: { value: Lifecycle }) {
  return (
    <span className="core-life" data-life={value}>
      {lifecycleLabels[value] || "优先级待核验"}
    </span>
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
  const events = (history.data?.items || []).filter(
    (event) =>
      text(event.knowledge_date) <= date && text(event.effective_date) <= date,
  );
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
  onStock,
  navigation,
  onMaintain,
  view,
  chartDate,
  initialTab = "judgment",
}: {
  candidate: Candidate;
  date: string;
  basisDate?: string;
  onStock?: OnStock;
  navigation?: StockNavigation;
  onMaintain?: () => void;
  view?: CoreObservationView;
  chartDate?: string;
  initialTab?: CoreDetailTab;
}) {
  const [tab, setTab] = useState<CoreDetailTab>(initialTab);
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
  const resolvedChartDate =
    chartDate || navigation?.asOf || (quote ? factDate : "");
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
              aria-label="打开完整K线"
              disabled={!onStock}
              title={
                resolvedChartDate
                  ? `图表依据 ${resolvedChartDate}；所选日指标仍按自身来源核验`
                  : "缺少已核验的图表收盘依据"
              }
              onClick={() => onStock?.(candidate.instrument_id, navigation)}
            >
              <ChartNoAxesCombined size={15} />
              打开完整K线 <ArrowUpRight size={13} />
            </button>
            <span>本地前复权 · 日 / 周 / 月 · MA、MACD、KDJ、BOLL</span>
          </div>
          {tab === "chart" &&
            (resolvedChartDate ? (
              <div className="core-inline-chart">
                <CandleChart
                  key={`${candidate.instrument_id}:${resolvedChartDate}`}
                  instrumentId={candidate.instrument_id}
                  asOf={resolvedChartDate}
                  initialPriceBasis="forward"
                  height={560}
                  showStockSummary={false}
                />
              </div>
            ) : (
              <Empty
                title="尚无已核验的图表依据日"
                description="缺口保持未知，不能沿用未来行情。"
              />
            ))}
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
              <button className="btn" type="button" onClick={onMaintain}>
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
  return (
    <section className="core-intraday-board" aria-label="今日重点 5 分钟看板">
      <header>
        {!recap && <h2>今日重点 5 分钟看板</h2>}
        <div className="core-intraday-meta">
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

export function CoreObservationContent({
  view,
  date,
  onStock,
  onMaintain,
  publishedDates = [],
  initialPoolStatus = "focus",
  initialExpandedFocus = false,
  initialSelection,
}: {
  view: CoreObservationView;
  date: string;
  onStock?: OnStock;
  onMaintain?: (id?: string) => void;
  publishedDates?: string[];
  initialPoolStatus?: CorePoolStatus;
  initialExpandedFocus?: boolean;
  initialSelection?: {
    instrumentId?: string;
    direction?: string;
    tab?: CoreDetailTab;
  };
}) {
  const [direction, setDirection] = useState(initialSelection?.direction || ""),
    [path, setPath] = useState(""),
    [query, setQuery] = useState(""),
    [archived, setArchived] = useState(initialPoolStatus !== "focus"),
    [poolStatus, setPoolStatus] = useState<CorePoolStatus>(initialPoolStatus),
    [expandedFocus, setExpandedFocus] = useState(initialExpandedFocus),
    [selectedId, setSelectedId] = useState("");
  const detailId = useId();
  const [detailRequest, setDetailRequest] = useState({
    tab: initialSelection?.tab || "judgment",
    id: 0,
  });
  const background = coreResearchBackground(view, date);
  const knownCandidates: Candidate[] = view.observation_summary?.length
    ? view.observation_summary
    : view.research_pool || [];
  const candidates: Candidate[] = view.snapshot
    ? view.candidates
    : knownCandidates.flatMap((candidate) => {
        const matched = coreBackgroundCandidate(view, candidate, date);
        return matched
          ? [matched]
          : candidate.background_only
            ? []
            : [candidate];
      });
  const basisDate =
    view.kind === "session_plan"
      ? text(view.snapshot?.basis_date)
      : background?.basis_date || "";
  const factDate = basisDate || date;
  const chartDate = coreViewChartDate(view, date, publishedDates);
  const scope = orderedCandidates(
    filterCandidates(candidates, {
      direction: "",
      path,
      archived,
      query,
      basis: factDate,
    }),
  ).filter((candidate) => !archived || attentionMatches(candidate, poolStatus));
  const rankedFocus = focusedCandidates(scope, Number.POSITIVE_INFINITY);
  const directions = directionOptions(archived ? scope : rankedFocus);
  const activeDirection = directions.some(([name]) => name === direction)
    ? direction
    : "";
  useEffect(() => {
    if (direction !== activeDirection) setDirection(activeDirection);
  }, [direction, activeDirection]);
  const matchesDirection = (candidate: Candidate) =>
    !activeDirection || shortDirection(candidate.direction) === activeDirection;
  const allFocus = rankedFocus.filter(
    (candidate) =>
      candidate.scope === "mainboard_core" && matchesDirection(candidate),
  );
  const quotedFocus = allFocus.filter((candidate) =>
    candidateQuote(candidate, factDate),
  );
  const mainboard = archived
    ? scope.filter(
        (candidate) =>
          candidate.scope === "mainboard_core" && matchesDirection(candidate),
      )
    : expandedFocus
      ? quotedFocus
      : quotedFocus.slice(0, 5);
  const growthPool = archived ? scope : rankedFocus;
  const growth = growthPool.filter(
    (candidate) =>
      candidate.scope === "growth_arbitrage" && matchesDirection(candidate),
  );
  const quotedGrowth = growth.filter((candidate) =>
    candidateQuote(candidate, factDate),
  );
  const unquoted = (
    archived ? [...mainboard, ...growth] : [...allFocus, ...growth]
  ).filter((candidate) => !candidateQuote(candidate, factDate));
  const visible = [...mainboard, ...quotedGrowth].filter((candidate) =>
    candidateQuote(candidate, factDate),
  );
  const selected =
    [...visible, ...unquoted].find((row) =>
      selectedId
        ? row.candidate_id === selectedId
        : row.instrument_id === initialSelection?.instrumentId,
    ) || visible[0];
  const navigation = chartDate
    ? coreChartNavigation([...visible, ...unquoted], chartDate)
    : undefined;
  const archivedCount = candidates.filter(
    (row) =>
      row.lifecycle === "archived" || observationPriority(row) === "retained",
  ).length;
  const discoveryCount = datedDiscoveries(
    view.discovery?.suggestions || view.discovery?.items,
    date,
  ).length;
  if (view.date !== date) return <Loading />;
  function selectCandidate(candidate: Candidate) {
    setSelectedId(candidate.candidate_id);
    setDetailRequest((value) => ({ tab: "judgment", id: value.id + 1 }));
    if (window.matchMedia("(max-width: 760px)").matches)
      requestAnimationFrame(() =>
        document.getElementById(detailId)?.scrollIntoView({ block: "start" }),
      );
  }
  function candidateList(items: Candidate[], title: string) {
    if (!items.length) return null;
    return (
      <section className="core-candidate-group" aria-label={title}>
        {items.map((candidate) => {
          const quote = candidateQuote(candidate, factDate);
          const change = quote?.change_pct;
          const primary = candidateJudgment(view, candidate, factDate);
          const assessment = archived ? attentionAssessment(candidate) : null;
          const sample = archived
            ? samplingStatus(candidate, view.sampling, date)
            : null;
          const directionLabel = shortDirection(candidate.direction);
          const basisAnalysis = record(candidate.basis_analysis);
          const useBackground = !!coreBackgroundCandidate(view, candidate);
          const basisStage = candidateStage(
            useBackground &&
              basisAnalysis.basis_date === factDate &&
              record(basisAnalysis.stage).basis_date === factDate
              ? { ...candidate, analysis: basisAnalysis }
              : candidate,
          );
          const stage = useBackground
            ? {
                ...basisStage,
                label: `${basisStage.label}（${factDate.slice(5).replace("-", "/")}依据）`,
              }
            : basisStage;
          return (
            <article
              className="core-candidate-card"
              key={candidate.candidate_id}
            >
              <button
                type="button"
                className="core-candidate-button"
                aria-pressed={selected?.candidate_id === candidate.candidate_id}
                onClick={() => selectCandidate(candidate)}
              >
                <div>
                  <span className="core-candidate-identity">
                    <strong>{candidate.name}</strong>
                    <small title={candidate.instrument_id}>
                      {candidate.instrument_id.split(".")[0]}
                    </small>
                  </span>
                  <span
                    className="core-candidate-quote"
                    title={
                      quote
                        ? `${factDate} ${factDate !== date ? "依据价" : "收盘价"} · 元`
                        : "同日行情待核验"
                    }
                  >
                    <strong
                      className={
                        finite(change)
                          ? change > 0
                            ? "up"
                            : change < 0
                              ? "down"
                              : "muted"
                          : "muted"
                      }
                    >
                      {num(quote?.close)}
                      <small>{quote ? "元" : ""}</small>
                    </strong>
                    <span
                      className={
                        finite(change)
                          ? change > 0
                            ? "up"
                            : change < 0
                              ? "down"
                              : "muted"
                          : "muted"
                      }
                    >
                      {finite(change)
                        ? `${change > 0 ? "+" : ""}${num(change)}%`
                        : "涨幅未知"}
                    </span>
                  </span>
                </div>
                <div className="core-tags">
                  <span
                    className="core-stage"
                    data-stage={stage.code}
                    title={stage.reason}
                  >
                    <CoreStatusMark tone={stageTone(stage.code)}>
                      {stage.label}
                    </CoreStatusMark>
                  </span>
                  <CoreStatusMark
                    tone={
                      primary
                        ? primaryJudgmentTone(primary)
                        : assessment?.tone || "unknown"
                    }
                    title={[
                      primary?.summary || assessment?.reasons[0],
                      sample?.reason,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    {primary?.label || assessment?.label || "主判断待核验"}
                  </CoreStatusMark>
                  {directionLabel && (
                    <span
                      className="core-candidate-direction"
                      title={candidate.direction}
                    >
                      {directionLabel}
                    </span>
                  )}
                </div>
              </button>
            </article>
          );
        })}
      </section>
    );
  }
  const data =
    view.intraday_5m ||
    (view.kind === "session_plan" && basisDate
      ? { date, items: [], latest_window_end: null, replay: false }
      : undefined);
  const recap = view.kind === "daily_close" || data?.replay === true;
  const board =
    data?.date === date &&
    (recap
      ? data.items.length > 0
      : view.today === date || view.kind === "session_plan") ? (
      <CoreIntradayBoard
        data={data}
        recap={recap}
        basisDate={text(view.basis_date) || factDate}
        selectedId={selected?.candidate_id}
        onSelect={(item) => {
          const candidate = candidates.find(
            (row) => row.candidate_id === item.candidate_id,
          );
          if (!candidate) return;
          setArchived(true);
          setPoolStatus("all");
          setDirection("");
          setPath("");
          setQuery("");
          selectCandidate(candidate);
        }}
      />
    ) : null;
  return (
    <>
      {board && recap && data ? (
        <details
          key={date}
          className="core-intraday-recap"
          open={view.today === date}
        >
          <summary>
            <strong>
              {view.today && view.today !== date ? "当日" : "今日"}盘中 5
              分钟采样复盘
            </strong>
            <span>
              采样 {data.items.filter((item) => item.latest_sample).length} 只 ·
              曾触发{" "}
              {
                data.items.filter(
                  (item) => item.confirmation || item.state === "triggered",
                ).length
              }{" "}
              只
            </span>
          </summary>
          {board}
        </details>
      ) : (
        board
      )}
      {!!view.today_pool?.length && view.today_pool_date !== date && (
        <details className="core-today-pool">
          <summary>
            今日维护档案 · {view.today_pool_date} · {view.today_pool.length}只
          </summary>
          <p className="core-note">
            这里是当前维护资料，单独列示；不加入下方历史候选、历史条件计划或当时收益。
          </p>
          <div>
            {view.today_pool.map((item) => (
              <button
                className="btn"
                type="button"
                key={item.candidate_id}
                disabled={!onMaintain}
                onClick={() => onMaintain?.(item.candidate_id)}
              >
                <strong>{item.name}</strong>
                <span>{item.instrument_id}</span>
                <LifecycleBadge value={item.lifecycle} />
              </button>
            ))}
          </div>
        </details>
      )}
      {candidates.length ? (
        <div className="core-workbench">
          <aside className="core-candidate-list" aria-label="持续观察池">
            <section className="core-candidate-group core-focus-group">
              <header className="core-focus-header">
                <h3
                  title={`${background ? `${basisDate}收盘依据 · ${date}观察名单；` : ""}按研究池关注优先级展示。分钟采样另限5只。`}
                >
                  {archived ? "候选评估池" : "重点观察"}
                  <span>
                    {archived ? mainboard.length : allFocus.length}只 / 已纳入
                    {
                      candidates.filter((row) => row.scope === "mainboard_core")
                        .length
                    }
                    只
                  </span>
                </h3>
                {archived && (
                  <div
                    className="core-filter-chips core-pool-status"
                    role="group"
                    aria-label="筛选系统评估状态"
                  >
                    {(
                      [
                        ["all", "全部"],
                        ["focus", "重点"],
                        ["candidate", "候补"],
                        ["risk", "风险"],
                        ["insufficient", "待评估"],
                        ["archived", "退出"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={poolStatus === value}
                        onClick={() => setPoolStatus(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <div className="core-focus-filters">
                  <select
                    aria-label="筛选研究方向"
                    value={activeDirection}
                    onChange={(event) => setDirection(event.target.value)}
                  >
                    <option value="">全部方向</option>
                    {directions.map(([name, count]) => (
                      <option key={name} value={name}>
                        {name} ({count})
                      </option>
                    ))}
                  </select>
                  <div
                    className="core-filter-chips"
                    role="group"
                    aria-label="筛选研究路径"
                  >
                    {[
                      ["", "全部"],
                      ["trend", "趋势"],
                      ["emotion", "情绪"],
                    ].map(([value, label]) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={path === value}
                        onClick={() => setPath(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {archived && (
                  <label className="core-sidebar-search">
                    <Filter size={13} />
                    <input
                      aria-label="搜索持续池"
                      placeholder="名称 / 代码 / 方向"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                )}
              </header>
              {candidateList(
                mainboard.filter((candidate) =>
                  candidateQuote(candidate, factDate),
                ),
                "主板核心观察",
              )}
              {!archived && quotedFocus.length > 5 && (
                <button
                  type="button"
                  className="core-focus-expand"
                  aria-expanded={expandedFocus}
                  onClick={() => setExpandedFocus((value) => !value)}
                >
                  {expandedFocus
                    ? "收起 · 保留前5只重点"
                    : `展开全部${quotedFocus.length}只重点 · 另${quotedFocus.length - 5}只`}
                </button>
              )}
              <button
                type="button"
                className="core-retained-toggle"
                aria-pressed={archived}
                onClick={() => {
                  setArchived((value) => !value);
                  setPoolStatus("all");
                  setQuery("");
                }}
              >
                <FileClock size={14} />
                {archived
                  ? "返回少数重点"
                  : `查看全部候选 / 风险${archivedCount ? ` · 候补及档案${archivedCount}只` : ""}`}
              </button>
            </section>
            {!!quotedGrowth.length && (
              <details className="core-growth-group">
                <summary>
                  创业板套利观察 <span>{quotedGrowth.length}只</span>
                  <ChevronDown size={14} />
                </summary>
                {candidateList(quotedGrowth, "创业板套利观察")}
              </details>
            )}
            {!!unquoted.length && (
              <details className="core-quote-gaps">
                <summary>另有 {unquoted.length} 只缺依据日行情已折叠</summary>
                <ul>
                  {unquoted.map((candidate) => (
                    <li key={candidate.candidate_id}>
                      <button
                        type="button"
                        className="core-text-button"
                        onClick={() => selectCandidate(candidate)}
                      >
                        {candidate.name}{" "}
                        <small>{candidate.instrument_id.slice(0, 6)}</small>
                      </button>
                      <small>
                        {factDate} ·{" "}
                        {text(candidate.facts?.change_pct_reason) ||
                          "未留存当日有效日线，可能停牌或尚未发布"}
                      </small>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </aside>
          {selected ? (
            <div id={detailId}>
              <CoreCandidateDetails
                key={`${selected.candidate_id}:${date}:${detailRequest.id}`}
                initialTab={detailRequest.tab}
                candidate={selected}
                date={date}
                view={view}
                chartDate={chartDate || undefined}
                basisDate={basisDate || undefined}
                navigation={navigation}
                onStock={chartDate ? onStock : undefined}
                onMaintain={
                  onMaintain
                    ? () => onMaintain(selected.candidate_id)
                    : undefined
                }
              />
            </div>
          ) : (
            <Empty
              title={"当前筛选没有候选"}
              description={"调整方向、研究路径或显示退出重点档案。"}
            />
          )}
        </div>
      ) : (
        <Empty
          title={
            view.today_pool?.length
              ? "所选日尚无当时已知的候选"
              : "持续观察池尚为空"
          }
          description={
            discoveryCount
              ? `本地已留存 ${discoveryCount} 只发现记录。唯一worker在正式发布流程中自动筛选、纳入和更新阶段；旧发布结果不会因打开页面而回填。`
              : "系统在真实本地复盘发布后自动发现、纳入并判断阶段；来源不足时允许为空。页面不会预置历史案例，读取不会触发行情采集。"
          }
        />
      )}
    </>
  );
}

type WorkspacePanel =
  | {
      kind: "research";
      instrumentId?: string;
      direction?: string;
      basisCandidateId?: string;
      tab?: CoreDetailTab;
    }
  | { kind: "sessions" }
  | { kind: "settings" }
  | { kind: "evidence"; candidateId: string }
  | { kind: "alerts"; instrumentId?: string };

export function CoreSessionArchive({
  view,
  onSelect,
  dates,
  onStock,
}: {
  view: CoreObservationView;
  onSelect: (instrumentId: string, tab?: CoreDetailTab) => void;
  dates: string[];
  onStock?: OnStock;
}) {
  const focus = view.overview?.items.map((item) => item.basis_candidate) || [];
  const basis = view.basis_snapshot;
  const snapshotId = text(view.snapshot?.snapshot_id);
  const basisId = text(basis?.snapshot?.snapshot_id);
  const published = corePublishedTime(view.snapshot?.published_at_ms);
  const [openBasis, setOpenBasis] = useState(false);
  return (
    <div className="core-evidence-sections">
      <section>
        <h3>{view.date} 所选日留档</h3>
        <p>
          {view.kind === "daily_close"
            ? "当日正式收盘投影"
            : view.kind === "session_plan"
              ? "当日观察计划"
              : view.reason || "暂无当日核心投影"}
          {published && ` · ${published} 发布（北京时间）`}
        </p>
        {snapshotId && <small>{snapshotId}</small>}
        <CoreDirectionOverview view={view} />
        <CoreObservationBriefs view={view} onSelect={onSelect} />
      </section>
      <section>
        <CoreAuctionDisclosure
          view={view}
          focus={focus.length ? focus : focusedCandidates(view.candidates)}
          basisDate={view.overview?.basis_date || view.basis_date || view.date}
          nextFocus={focusedCandidates(view.candidates)}
          onSelect={(symbol) => onSelect(symbol, "plan")}
        />
      </section>
      <section>
        <h3>{view.date} 留存执行回执</h3>
        <CoreSamplingStatus view={view} />
      </section>
      {basis && basisId && basis.date < view.date && basisId !== snapshotId && (
        <details onToggle={(event) => setOpenBasis(event.currentTarget.open)}>
          <summary>回看 {basis.date} 收盘投影</summary>
          <p>
            {corePublishedTime(basis.snapshot?.published_at_ms) ||
              "发布时间待核"}
            {" · "}
            {basisId}。重点名单按页面所列的原冻结版本核验。
          </p>
          {openBasis && (
            <CoreObservationContent
              view={basis}
              date={basis.date}
              publishedDates={dates}
              onStock={onStock}
            />
          )}
        </details>
      )}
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
  return <CoreSamplingStatus view={source} />;
}

export default function CoreObservation({
  date,
  dates = [],
  onDate,
  onStock,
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
      onStock={onStock}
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

export function CoreObservationPage({
  date,
  dates = [],
  onDate,
  onStock,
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
  const [panel, setPanel] = useState<WorkspacePanel | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [editor, setEditor] = useState<{
    id?: string;
    discovery?: DiscoveryItem;
  } | null>(null);
  const [alert, setAlert] = useState<CoreAlertNavigationTarget | null>(null);
  const [alertNote, setAlertNote] = useState("");
  const [locateRequest, setLocateRequest] = useState(0);
  const alertControl = useRef<HTMLButtonElement>(null);
  const readerStart = useRef<HTMLDivElement>(null);
  const panelStart = useRef<HTMLDivElement>(null);
  const alertListReturn = useRef<{
    button: HTMLElement;
    scrollTop: number;
  } | null>(null);

  useEffect(() => {
    function readAlert() {
      const target = coreAlertTarget(window.location.hash);
      setAlert(
        target?.date === date
          ? {
              event_id: target.event_id,
              instrument_id: target.instrument_id,
              trade_date: target.date,
            }
          : null,
      );
      setAlertNote("");
    }
    readAlert();
    window.addEventListener("hashchange", readAlert);
    window.addEventListener("core-observation-alert-open", readAlert);
    return () => {
      window.removeEventListener("hashchange", readAlert);
      window.removeEventListener("core-observation-alert-open", readAlert);
    };
  }, [date]);

  useEffect(() => {
    if (!alert && !panel) return;
    const start = alert ? readerStart.current : panelStart.current;
    start?.focus({ preventScroll: true });
    start?.scrollIntoView({ block: "nearest" });
  }, [alert?.event_id, panel?.kind]);

  const calendar = useMemo(
    () => [...new Set([...dates, ...(view?.available_dates || [])])].sort(),
    [dates, view?.available_dates],
  );
  const overview = view?.overview?.date === date ? view.overview : null;
  const basis = overview?.basis_date;
  const published = corePublishedTime(overview?.basis_published_at_ms);
  const frozenItems = overview?.items.slice(0, 5) || [];
  const evidence =
    panel?.kind === "evidence"
      ? frozenItems.find((item) => item.candidate_id === panel.candidateId)
      : undefined;
  const showAlerts = panel?.kind === "alerts" || !!alert;
  const instrumentId =
    panel?.kind === "alerts" ? panel.instrumentId : undefined;
  const poolDate = view?.today_pool_date || view?.today;
  const historical = !!poolDate && date < poolDate;
  const frozenGroup =
    panel?.kind === "research" && panel.basisCandidateId
      ? frozenItems.find((item) => item.candidate_id === panel.basisCandidateId)
      : undefined;
  const groupPlan = frozenGroup?.basis_candidate.plan;
  const peers =
    groupPlan?.basis_date === frozenGroup?.quote.date
      ? rows(groupPlan?.peers).filter(
          (peer) =>
            /^\d{6}\.(SH|SZ)$/.test(text(peer.instrument_id)) &&
            text(peer.name),
        )
      : [];
  const researchTitle = frozenGroup ? "同组研究" : "研究池与档案";
  const chart =
    onStock && basis
      ? (item: CoreOverviewItem) => {
          if (item.quote.date !== basis) return;
          onStock(
            item.instrument_id,
            coreChartNavigation(
              frozenItems.map((row) => row.basis_candidate),
              basis,
              date,
            ),
          );
        }
      : undefined;

  function clearAlert() {
    if (!alert) return;
    setAlert(null);
    setAlertNote("");
    window.history.replaceState(
      window.history.state,
      "",
      `#core-observation?${new URLSearchParams({ date })}`,
    );
  }

  function returnToAlerts() {
    const origin = alertListReturn.current;
    alertListReturn.current = null;
    clearAlert();
    if (panel?.kind !== "alerts") setPanel({ kind: "alerts" });
    requestAnimationFrame(() => {
      if (origin?.button.isConnected) {
        const body = origin.button.closest(".modal-body");
        if (body) body.scrollTop = origin.scrollTop;
        origin.button.focus({ preventScroll: true });
      } else {
        panelStart.current?.focus({ preventScroll: true });
        panelStart.current?.scrollIntoView({ block: "start" });
      }
    });
  }

  function close() {
    if (alert && alertListReturn.current) {
      returnToAlerts();
      return;
    }
    const directLink = !!alert && !panel;
    clearAlert();
    setPanel(null);
    if (directLink)
      requestAnimationFrame(() =>
        alertControl.current?.focus({
          preventScroll: true,
        }),
      );
  }

  function chooseAlert(event: CoreAlertNavigationTarget) {
    if (
      !alert ||
      event.event_id !== alert.event_id ||
      event.trade_date !== date
    ) {
      const button = document.activeElement;
      if (
        !alert &&
        event.trade_date === date &&
        button instanceof HTMLElement
      ) {
        alertListReturn.current = {
          button,
          scrollTop: button.closest(".modal-body")?.scrollTop || 0,
        };
      }
      openCoreAlert(event);
      return;
    }
    const symbol = event.instrument_id;
    const item = frozenItems.find((row) => row.instrument_id === symbol);
    if (item) {
      setSelectedId(item.candidate_id);
      setLocateRequest((value) => value + 1);
      alertListReturn.current = null;
      clearAlert();
      setPanel(null);
      return;
    }
    const candidate = [
      ...(view?.candidates || []),
      ...(view?.observation_summary || []),
      ...(view?.research_pool || []),
    ].find((row) => row.instrument_id === symbol);
    if (candidate) {
      alertListReturn.current = null;
      clearAlert();
      setPanel({ kind: "research", instrumentId: candidate.instrument_id });
      return;
    }
    setAlertNote(
      symbol
        ? `所选日没有 ${symbol} 的可见研究对象，可继续核对原提醒证据。`
        : "这条提醒对应观察日整体状态。",
    );
  }

  function openResearch(instrumentId?: string, tab?: CoreDetailTab) {
    setPanel({ kind: "research", instrumentId, tab });
  }
  const title = showAlerts
    ? alert
      ? "原提醒"
      : "观察日提醒"
    : panel?.kind === "evidence"
      ? `${evidence?.name || ""}判断依据`
      : panel?.kind === "settings"
        ? "当前采集设置"
        : panel?.kind === "sessions"
          ? "时段资料与快照"
          : researchTitle;

  return (
    <div className="core-observation-page core-workspace">
      <header className="core-workspace-header">
        <div className="core-workspace-controls">
          <span className="core-date-label">观察日</span>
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
        </div>
        <nav aria-label="核心观察工具" className="core-workspace-nav">
          <button
            className="btn small"
            ref={alertControl}
            type="button"
            onClick={() => setPanel({ kind: "alerts" })}
          >
            <Bell size={15} aria-hidden="true" />
            提醒
          </button>
          <button
            className="btn small"
            type="button"
            onClick={() => setPanel({ kind: "settings" })}
          >
            <Settings2 size={15} aria-hidden="true" />
            采集设置
          </button>
          {poolDate && date !== poolDate && onDate && (
            <button
              type="button"
              className="core-text-button core-workspace-today"
              onClick={() => onDate(poolDate)}
            >
              回到今日 <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          )}
        </nav>
        <div className="core-workspace-meta">
          {historical && (
            <span className="core-workspace-history">历史回看</span>
          )}
          <span
            title={published ? `名单发布 ${published}（北京时间）` : undefined}
          >
            {basis ? (
              <>
                冻结依据 <time dateTime={basis}>{basis}</time>
              </>
            ) : (
              "前一交易日依据待核"
            )}
          </span>
        </div>
      </header>
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && !view && <Loading />}
      {view && (
        <CoreObservationOverview
          key={date}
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
          sampling={view.sampling}
          historical={historical}
          selectedId={selectedId}
          locateRequest={locateRequest}
          onSelect={setSelectedId}
          actions={{
            evidence: (item) =>
              setPanel({ kind: "evidence", candidateId: item.candidate_id }),
            chart,
            group: (item) =>
              setPanel({
                kind: "research",
                instrumentId: item.instrument_id,
                direction: shortDirection(item.basis_candidate.direction),
                basisCandidateId: item.candidate_id,
              }),
            alerts: (item) =>
              setPanel({ kind: "alerts", instrumentId: item.instrument_id }),
            openAlert: (item, event) => {
              setPanel({ kind: "alerts", instrumentId: item.instrument_id });
              openCoreAlert(event);
            },
          }}
          tools={
            <>
              <button
                type="button"
                className="core-text-button"
                onClick={() => openResearch()}
              >
                研究池与档案 <ChevronDown size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="core-text-button"
                onClick={() => setPanel({ kind: "sessions" })}
              >
                时段资料与快照 <ChevronDown size={13} aria-hidden="true" />
              </button>
            </>
          }
        />
      )}
      {(panel || alert) && (
        <Modal title={title} wide escapeUnderStock onClose={close}>
          <div className="modal-body core-workspace-panel">
            <div
              ref={panelStart}
              tabIndex={-1}
              className="core-panel-context"
              hidden={!!alert}
            >
              {panel?.kind === "settings"
                ? `当前本机配置 · ${poolDate || "服务今日"} · 页面观察日 ${date}`
                : `观察日 ${date}`}
            </div>
            {showAlerts ? (
              <>
                {panel?.kind === "alerts" &&
                  !alert?.event_id &&
                  instrumentId && (
                    <p className="core-note">证券 {instrumentId}</p>
                  )}
                {panel?.kind === "alerts" && (
                  <div hidden={!!alert}>
                    <CoreAlertReader
                      date={date}
                      instrumentId={instrumentId}
                      onOpen={chooseAlert}
                    />
                  </div>
                )}
                {alert && (
                  <>
                    <div
                      ref={readerStart}
                      tabIndex={-1}
                      className="core-alert-return"
                    >
                      <button
                        type="button"
                        className="core-text-button"
                        onClick={returnToAlerts}
                      >
                        返回提醒列表
                      </button>
                    </div>
                    {alertNote && (
                      <p role="status" className="core-note">
                        {alertNote}
                      </p>
                    )}
                    <CoreAlertReader
                      key={alert.event_id}
                      date={date}
                      eventId={alert.event_id}
                      instrumentId={alert.instrument_id || undefined}
                      onOpen={chooseAlert}
                    />
                  </>
                )}
              </>
            ) : panel?.kind === "settings" ? (
              <div className="core-evidence-sections">
                <section>
                  <h3>盘中自动观察</h3>
                  <CoreSamplingSettingsReader
                    viewDate={date}
                    onSaved={reload}
                  />
                </section>
                <section>
                  <h3>每日 09:25 核心竞价采集</h3>
                  <CoreAuctionSettingsReader
                    onSaved={reload}
                    revision={view?.auction?.settings?.revision}
                  />
                </section>
                <section>
                  <h3>运行诊断</h3>
                  <p className="core-note" role="status">
                    {refreshStatus}
                  </p>
                  <CoreCurrentDiagnostics currentDate={poolDate} view={view} />
                </section>
              </div>
            ) : panel?.kind === "evidence" && view ? (
              evidence ? (
                <CoreFrozenEvidence
                  item={evidence}
                  date={date}
                  publishedAt={overview?.basis_published_at_ms}
                  sampling={view.sampling}
                >
                  <section>
                    <h3>冻结资料与来源</h3>
                    {overview?.basis_snapshot_id && (
                      <p className="core-note">
                        名单投影 {overview.basis_snapshot_id}
                      </p>
                    )}
                    <CoreCloseSummary
                      value={evidence.basis_candidate.close_summary}
                      basis={evidence.quote.date}
                    />
                    <CandidateMetrics
                      candidate={evidence.basis_candidate}
                      date={evidence.quote.date}
                    />
                    <CoreClassificationTags
                      candidate={evidence.basis_candidate}
                      basis={evidence.quote.date}
                    />
                    <CoreClassificationDetails
                      candidate={evidence.basis_candidate}
                      basis={evidence.quote.date}
                    />
                    <details>
                      <summary>冻结竞价预案原文</summary>
                      <CoreCandidateAuction
                        view={view}
                        instrumentId={evidence.instrument_id}
                      />
                    </details>
                    <p className="core-note">
                      日 K 初始为本地前复权；以上判断价位沿用冻结口径。
                    </p>
                  </section>
                </CoreFrozenEvidence>
              ) : (
                <Empty title="所选冻结对象暂无可读资料" />
              )
            ) : panel?.kind === "sessions" && view ? (
              <CoreSessionArchive
                view={view}
                dates={dates}
                onSelect={openResearch}
                onStock={onStock}
              />
            ) : panel?.kind === "research" && view ? (
              <>
                <div className="core-pool-tools">
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setEditor({})}
                  >
                    <Plus size={15} aria-hidden="true" />
                    补充研究档案
                  </button>
                </div>
                {panel.direction && (
                  <p className="core-note">
                    研究分组 · {panel.direction}。行业与概念见个股分类资料。
                  </p>
                )}
                {frozenGroup && peers.length > 0 && (
                  <div className="core-frozen-peers">
                    <span>{frozenGroup.quote.date} 冻结对照</span>
                    {peers.map((peer) => {
                      const symbol = text(peer.instrument_id);
                      const available = (
                        view.snapshot
                          ? view.candidates
                          : view.observation_summary || view.research_pool || []
                      ).some((item) => item.instrument_id === symbol);
                      return available ? (
                        <button
                          className="btn small"
                          type="button"
                          key={symbol}
                          onClick={() =>
                            setPanel({ ...panel, instrumentId: symbol })
                          }
                        >
                          {text(peer.name)}
                        </button>
                      ) : (
                        <span key={symbol} title="所选日研究卡待核">
                          {text(peer.name)}
                        </span>
                      );
                    })}
                  </div>
                )}
                <CoreObservationContent
                  key={panel.instrumentId || "pool"}
                  view={view}
                  date={date}
                  onStock={onStock}
                  publishedDates={dates}
                  initialExpandedFocus={!!panel.instrumentId}
                  initialPoolStatus={panel.instrumentId ? "all" : "focus"}
                  initialSelection={panel.instrumentId ? panel : undefined}
                  onMaintain={(id) => setEditor({ id })}
                />
                <details>
                  <summary>方向观察队列</summary>
                  <CoreDirectionOverview view={view} />
                  <CoreDirectionGroups
                    view={view}
                    candidates={view.candidates}
                    factDate={view.basis_date || date}
                    onSelect={openResearch}
                  />
                </details>
                <details>
                  <summary>发现记录与候选维护</summary>
                  <CoreDiscoverySuggestions
                    view={view}
                    date={date}
                    onMaintain={(id) => setEditor({ id })}
                    onAdopt={(discovery) => setEditor({ discovery })}
                  />
                </details>
              </>
            ) : null}
            {editor && (
              <CorePoolEditor
                date={date}
                initialId={editor.id}
                initialDiscovery={editor.discovery}
                onSaved={reload}
                onClose={() => setEditor(null)}
              />
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
