import { isCalendarDate } from "../../components/marketDate";
import { createStockNavigation } from "../../components/stockNavigation";
import { stockExtraMetrics } from "../../components/stockExtraMetrics";
import type {
  Candidate,
  DiscoveryItem,
  DiscoverySeed,
  CoreRecord,
  CoreObservationView,
  Evidence,
  Lifecycle,
  PoolItem,
  ResearchInput,
  ResearchPath,
} from "./coreObservationApi";

export const lifecycleLabels: Record<Lifecycle, string> = {
  trial: "初期试错",
  focus: "重点观察",
  divergence: "分歧观察",
  repair: "修复观察",
  acceleration: "加速",
  negative_feedback: "负反馈",
  ebb: "退潮观察",
  archived: "退出重点，档案保留",
};
export const pathLabels: Record<ResearchPath, string> = {
  trend: "趋势型",
  emotion: "情绪接力型",
};
export const coreDetailTabs = [
  { id: "judgment", label: "判断与证伪" },
  { id: "chart", label: "K线与指标" },
  { id: "plan", label: "次日计划" },
  { id: "process", label: "盘中处理" },
  { id: "levels", label: "价位对照" },
  { id: "history", label: "历史路径" },
] as const;
export type CoreDetailTab = (typeof coreDetailTabs)[number]["id"];

/** Today's research can use an explicitly dated close without rewriting that day's pool. */
export function coreResearchBackground(
  view: CoreObservationView | undefined,
  selected = view?.date,
) {
  const background = view?.research_background;
  if (
    !view ||
    view.kind !== "no_snapshot" ||
    view.snapshot ||
    !isCalendarDate(view.date) ||
    view.date !== view.today ||
    selected !== view.date ||
    !background ||
    background.date !== view.date ||
    !isCalendarDate(background.basis_date) ||
    background.basis_date > view.date ||
    !Array.isArray(background.candidates)
  )
    return null;
  return background;
}

export function coreBackgroundCandidate(
  view: CoreObservationView | undefined,
  candidate: Candidate,
  selected = view?.date,
) {
  const background = coreResearchBackground(view, selected);
  return (
    background?.candidates.find(
      (item) =>
        item.background_only === true &&
        item.candidate_id === candidate.candidate_id &&
        item.instrument_id === candidate.instrument_id &&
        item.revision === candidate.revision &&
        (!item.quote || item.quote.date === background.basis_date) &&
        isCalendarDate(item.knowledge_date) &&
        item.knowledge_date <= view!.date &&
        isCalendarDate(item.effective_date) &&
        item.effective_date <= view!.date,
    ) || null
  );
}

/** Discard an untrusted background before it can become a displayed current summary. */
export function coreBriefingForView(view: CoreObservationView | undefined) {
  const briefing = view?.briefing;
  if (
    !view ||
    !briefing ||
    briefing.date !== view.date ||
    (briefing.basis_date &&
      (!isCalendarDate(briefing.basis_date) ||
        briefing.basis_date > view.date)) ||
    (view.kind === "no_snapshot" &&
      view.research_background &&
      !coreResearchBackground(view))
  )
    return undefined;
  return briefing;
}

/** Unknown automatic evidence must never fall back to a manually saved strong stage. */
export function candidateStage(candidate: Candidate) {
  const stage = record(record(candidate.analysis).stage);
  if (text(stage.code))
    return {
      code: text(stage.code),
      label: text(stage.label) || "待核验",
      basis: text(stage.basis_date),
      reason: lines(stage.reasons).join("；"),
    };
  return {
    code: candidate.lifecycle,
    label: lifecycleLabels[candidate.lifecycle] || "待核验",
    basis: "",
    reason: "人工研究阶段；系统阶段尚未核验。",
  };
}

/** Keep the worker's frozen order; retained failures remain reachable without filling the focus list. */
export function focusedCandidates(candidates: Candidate[], limit = 5) {
  return candidates
    .filter((candidate) => candidate.lifecycle !== "archived")
    .filter((candidate) => candidate.observation_priority !== "retained")
    .slice(0, limit);
}
export const record = (value: unknown): CoreRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as CoreRecord)
    : {};
export const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
export const rows = (value: unknown): CoreRecord[] =>
  Array.isArray(value) ? value.map(record) : [];
export function lines(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (Array.isArray(value))
    return value.flatMap((item) => {
      if (typeof item === "string") return item.trim() ? [item] : [];
      const row = record(item);
      return (
        [
          row.label,
          row.condition,
          row.detail,
          row.reason,
          row.handling,
          row.summary,
        ]
          .filter(
            (part): part is string => typeof part === "string" && !!part.trim(),
          )
          .join("；") || []
      );
    });
  return [];
}
export function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
export function scopeOf(instrument: string) {
  if (
    /^(?:000|001|002|003)\d{3}\.SZ$|^(?:600|601|603|605)\d{3}\.SH$/.test(
      instrument,
    )
  )
    return "mainboard_core";
  if (/^(?:300|301)\d{3}\.SZ$/.test(instrument)) return "growth_arbitrage";
  return null;
}
export function visibleEvidence(
  evidence: Evidence[] | undefined,
  date: string,
) {
  return (evidence || []).filter(
    (item) => item.date <= date && /^\d{4}-\d{2}-\d{2}$/.test(item.date),
  );
}
export function safeSourceLink(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export function observationMetrics(candidate: Candidate, date: string) {
  const quote = candidate.quote?.date === date ? candidate.quote : null;
  return stockExtraMetrics(
    {
      ...candidate.facts,
      instrument_id: candidate.instrument_id,
      data_date: date,
      quote_available: !!quote,
      quote_date: quote?.date,
      close: quote?.close,
      change_pct: quote?.change_pct ?? candidate.facts?.change_pct,
      change_pct_date: date,
    },
    candidate.instrument_id,
    date,
  );
}
export function filterCandidates(
  candidates: Candidate[],
  filters: {
    direction: string;
    path: string;
    archived: boolean;
    query: string;
  },
) {
  const query = filters.query.trim().toLocaleLowerCase();
  return candidates.filter(
    (row) =>
      (!filters.direction || row.direction === filters.direction) &&
      (!filters.path || row.paths.includes(filters.path as ResearchPath)) &&
      (filters.archived || row.lifecycle !== "archived") &&
      (!query ||
        `${row.name} ${row.instrument_id} ${row.direction} ${row.batch}`
          .toLocaleLowerCase()
          .includes(query)),
  );
}
export function coreChartNavigation(candidates: Candidate[], date: string) {
  return createStockNavigation(candidates, {
    source: "market",
    asOf: date,
    maxChartDate: date,
    initialPriceBasis: "forward",
    scopeKey: `core-observation:${date}`,
    label: "核心观察",
  });
}
export function validateResearch(
  input: ResearchInput,
  instrumentId: string,
): string {
  if (!scopeOf(instrumentId)) return "请从本地搜索选择沪深主板或创业板股票。";
  if (
    !input.name.trim() ||
    !input.direction.trim() ||
    !input.batch.trim() ||
    !input.reason.trim()
  )
    return "请补齐名称、研究方向、批次和当时观察理由。";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.observed_date))
    return "请填写观察日期。";
  if (!input.paths.length) return "请至少选择一条研究路径。";
  if (
    !input.evidence.length ||
    input.evidence.some(
      (e) =>
        !e.date ||
        e.date > input.observed_date ||
        !e.title.trim() ||
        !e.detail.trim(),
    )
  )
    return "每条证据需要不晚于观察日的日期、标题和事实详情。";
  if (input.evidence.some((e) => e.url && !safeSourceLink(e.url)))
    return "来源链接仅接受有效的 HTTP 或 HTTPS 地址。";
  if (
    !input.falsification.length ||
    input.falsification.some((s) => !s.trim()) ||
    input.falsification.length > 8
  )
    return "请填写1至8条具体证伪条件，每行一条。";
  return "";
}
export function researchInput(item: PoolItem): ResearchInput {
  return {
    name: item.name,
    observed_date: item.observed_date,
    direction: item.direction,
    batch: item.batch,
    paths: [...item.paths],
    lifecycle: item.lifecycle,
    reason: item.reason,
    evidence: item.evidence.map((e) => ({ ...e })),
    falsification: [...item.falsification],
  };
}

/** Discoveries remain suggestions. Admission records today's knowledge, not a historical plan. */
export function discoverySeed(
  item: DiscoveryItem,
  today: string,
): DiscoverySeed | null {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(today) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(item.source_date) ||
    item.source_date > today ||
    scopeOf(item.instrument_id) !== item.scope
  )
    return null;
  return {
    instrument_id: item.instrument_id,
    source_date: item.source_date,
    source_fingerprint: item.source_fingerprint,
    research: {
      name: item.name,
      observed_date: today,
      direction: item.direction,
      batch: item.batch || `待复核队列（来源 ${item.source_date}）`,
      paths: [...item.paths],
      lifecycle: "trial",
      reason: item.selection_reason,
      evidence: item.evidence.map((entry) => ({ ...entry })),
      falsification: [...item.falsification],
    },
  };
}

export function datedDiscoveries(
  items: DiscoveryItem[] | undefined,
  date: string,
): DiscoveryItem[] {
  return (items || []).filter(
    (item) =>
      /^\d{4}-\d{2}-\d{2}$/.test(item.source_date) && item.source_date <= date,
  );
}
