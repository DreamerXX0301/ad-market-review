import { isCalendarDate } from "../../components/marketDate";
import { createStockNavigation } from "../../components/stockNavigation";
import { stockExtraMetrics } from "../../components/stockExtraMetrics";
import type {
  Candidate,
  CoreClassificationItem,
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
    code: candidate.management === "manual" ? "unknown" : candidate.lifecycle,
    label:
      candidate.management === "manual"
        ? "待系统评估"
        : lifecycleLabels[candidate.lifecycle] || "待核验",
    basis: "",
    reason: "人工研究阶段；系统阶段尚未核验。",
  };
}

export type CoreTone = "positive" | "negative" | "caution" | "unknown" | "info";
export type CorePoolStatus =
  "all" | "focus" | "candidate" | "risk" | "insufficient" | "archived";
export function attentionAssessment(candidate: Candidate) {
  const value = record(candidate.attention_assessment);
  const assessment = text(value.state)
    ? value
    : candidate.management === "automatic"
      ? record(record(candidate.automation).assessment)
      : {};
  const state = ["focus", "candidate", "risk", "insufficient"].includes(
    text(assessment.state),
  )
    ? text(assessment.state)
    : "insufficient";
  return {
    ...assessment,
    state,
    basis_date: text(assessment.basis_date),
    label:
      text(assessment.label) ||
      (candidate.management === "automatic" ? "结构资料待核验" : "待系统评估"),
    reasons: lines(assessment.reasons),
    tone: (state === "risk"
      ? "negative"
      : state === "focus"
        ? "positive"
        : state === "candidate"
          ? "caution"
          : "unknown") as CoreTone,
  };
}
export function observationPriority(candidate: Candidate) {
  return (
    candidate.system_observation_priority ||
    candidate.observation_priority ||
    (candidate.management === "manual" ? "retained" : "focus")
  );
}
/** A worker-provided order is deterministic; the browser does not score stocks. */
export function orderedCandidates(candidates: Candidate[]) {
  if (
    !candidates.every(
      (item) =>
        Array.isArray(item.attention_order) &&
        item.attention_order.length > 0 &&
        item.attention_order.every(
          (part) => typeof part === "string" || finite(part),
        ),
    )
  )
    return [...candidates];
  return candidates
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const left = a.item.attention_order,
        right = b.item.attention_order;
      if (!Array.isArray(left) || !Array.isArray(right))
        return a.index - b.index;
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        if (left[i] === right[i]) continue;
        if (typeof left[i] === "number" && typeof right[i] === "number")
          return (left[i] as number) - (right[i] as number);
        return String(left[i] ?? "").localeCompare(String(right[i] ?? ""));
      }
      return a.index - b.index;
    })
    .map(({ item }) => item);
}
/** Homepage length is presentation only, independent of qualification/sampling. */
export function focusedCandidates(candidates: Candidate[], limit = 5) {
  return orderedCandidates(candidates)
    .filter((candidate) => candidate.lifecycle !== "archived")
    .filter((candidate) => observationPriority(candidate) === "focus")
    .slice(0, limit);
}
export function attentionMatches(candidate: Candidate, status: CorePoolStatus) {
  if (status === "archived") return candidate.lifecycle === "archived";
  return (
    status === "all" ||
    (status === "focus"
      ? candidate.lifecycle !== "archived" &&
        observationPriority(candidate) === "focus"
      : attentionAssessment(candidate).state === status)
  );
}

/** Price and percentage must share the caller's verified market basis. */
export function candidateQuote(candidate: Candidate, basis: string) {
  const quote = candidate.quote;
  return isCalendarDate(basis) &&
    quote?.date === basis &&
    finite(quote.close) &&
    quote.close > 0
    ? quote
    : null;
}
export function classificationItems(
  candidate: Candidate,
  basis: string,
): CoreClassificationItem[] {
  const value = candidate.classification;
  if (
    !value ||
    value.version !== "core-observation-classification-v1" ||
    value.state !== "known" ||
    value.date !== basis ||
    value.quote_date !== basis ||
    !isCalendarDate(basis) ||
    value.source_snapshot_day !== basis ||
    !Array.isArray(value.items)
  )
    return [];
  return value.items.filter(
    (item) =>
      ["industry", "concept"].includes(item.kind) &&
      !!item.name &&
      !!item.source_code &&
      isCalendarDate(item.source_observed_date) &&
      item.source_observed_date <= basis,
  );
}
export function featuredClassifications(items: CoreClassificationItem[]) {
  const concepts = items.filter(
    (item) =>
      item.kind === "concept" &&
      !(
        item.source === "fuyao" &&
        ["融资融券", "深股通", "沪股通"].includes(item.name)
      ),
  );
  return [
    ...items.filter((item) => item.kind === "industry").slice(0, 1),
    ...concepts.slice(0, 2),
  ];
}
export function stageTone(code: string): CoreTone {
  return ["focus", "repair", "acceleration"].includes(code)
    ? "positive"
    : ["negative_feedback", "ebb", "archived"].includes(code)
      ? "negative"
      : ["trial", "divergence", "pending"].includes(code)
        ? "caution"
        : "unknown";
}
export function signalTone(kind: string, state: string): CoreTone {
  if (
    ["unknown", "unavailable", "data_gap", "insufficient", ""].includes(state)
  )
    return "unknown";
  if (state === "not_observed") return "negative";
  if (
    ["pending", "waiting", "conditional", "unconfirmed", "candidate"].includes(
      state,
    )
  )
    return "caution";
  return kind === "downside" ? "negative" : "positive";
}
export function samplingStatus(
  candidate: Candidate,
  sampling: CoreRecord | undefined,
  date: string,
) {
  const value = record(sampling),
    selection = record(value.selection);
  if (value.state === "historical") {
    const retained = rows(value.samples).some(
      (item) => record(item.quote).instrument_id === candidate.instrument_id,
    );
    return {
      label: retained ? "已有历史分钟样本" : "历史分钟未留存",
      reason: "仅查询所选日已留存证据；当前分钟配置不回填历史名单或行情。",
      tone: "unknown" as CoreTone,
    };
  }
  const selectionDate =
    text(value.selection_date) ||
    text(selection.selection_date) ||
    text(selection.date);
  const symbols = Array.isArray(value.effective_instrument_ids)
    ? value.effective_instrument_ids
    : Array.isArray(selection.effective_instrument_ids)
      ? selection.effective_instrument_ids
      : [];
  const members = rows(
    value.selection_members || selection.selection_members || value.members,
  );
  const selected =
    symbols.includes(candidate.instrument_id) ||
    members.some((item) => item.instrument_id === candidate.instrument_id);
  const exclusions = rows(
    value.selection_exclusions || value.exclusions || selection.exclusions,
  );
  const excluded = exclusions.find(
    (item) => item.instrument_id === candidate.instrument_id,
  );
  if (selectionDate && selectionDate !== date)
    return {
      label: "分钟名单待刷新",
      reason: `当前名单日期 ${selectionDate}，不能作为${date}采样资格。`,
      tone: "unknown" as CoreTone,
    };
  if (selected)
    return {
      label:
        record(value.settings).enabled === false
          ? "已列名单 · 采样关闭"
          : "已列分钟名单",
      reason:
        text(value.reason) ||
        text(value.selection_reason) ||
        "有效采样窗口内按独立分钟开关运行。",
      tone: "info" as CoreTone,
    };
  if (excluded)
    return {
      label: "未入分钟名单",
      reason: text(excluded.reason) || "本档未列入分钟采样。",
      tone: "caution" as CoreTone,
    };
  if (candidate.scope !== "mainboard_core")
    return {
      label: "独立套利观察",
      reason: "当前分钟采样仅覆盖主板重点，套利对象保留独立研究。",
      tone: "info" as CoreTone,
    };
  if (
    observationPriority(candidate) !== "focus" ||
    candidate.lifecycle === "archived"
  )
    return {
      label: "未入分钟名单",
      reason: "保留候选/风险评估；当前未取得系统重点条件。",
      tone: "unknown" as CoreTone,
    };
  return {
    label: "分钟名单待核验",
    reason:
      "重点资格与分钟上限分开；以服务端本档名单和原因核验，未列名不代表未评估。",
    tone: "unknown" as CoreTone,
  };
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
export function shortDirection(value: string) {
  return value
    .replace(/(?:（题材归属待核验）|\s*·\s*归属待核验|（旧依据待更新）)+$/g, "")
    .trim();
}

export function directionOptions(candidates: Candidate[]) {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const name = shortDirection(candidate.direction);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b, "zh-CN"));
}

export function filterCandidates(
  candidates: Candidate[],
  filters: {
    direction: string;
    path: string;
    archived: boolean;
    query: string;
    basis?: string;
  },
) {
  const query = filters.query.trim().toLocaleLowerCase();
  return candidates.filter(
    (row) =>
      (!filters.direction ||
        shortDirection(row.direction) === filters.direction) &&
      (!filters.path || row.paths.includes(filters.path as ResearchPath)) &&
      (filters.archived || row.lifecycle !== "archived") &&
      (!query ||
        `${row.name} ${row.instrument_id} ${row.direction} ${row.batch} ${(filters.basis ? classificationItems(row, filters.basis) : []).map((item) => item.name).join(" ")}`
          .toLocaleLowerCase()
          .includes(query)),
  );
}
export function coreChartNavigation(
  candidates: Candidate[],
  date: string,
  observationDate?: string,
) {
  return createStockNavigation(candidates, {
    source: "market",
    asOf: date,
    maxChartDate: date,
    initialPriceBasis: "forward",
    scopeKey: `core-observation:${observationDate || date}`,
    label: "核心观察",
    observationDate,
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
