import { post } from "../../lib/api";

export type ResearchPath = "trend" | "emotion";
export type Lifecycle =
  | "trial"
  | "focus"
  | "divergence"
  | "repair"
  | "acceleration"
  | "negative_feedback"
  | "ebb"
  | "archived";
export type CoreRecord = Record<string, unknown>;
export type CoreAttentionAssessment = {
  version: string;
  state: "focus" | "candidate" | "risk" | "insufficient";
  label: string;
  basis_date: string;
  reasons: string[];
  evidence?: CoreRecord[];
  core_status: "unverified";
  priority_held?: boolean;
};
export type CoreClassificationItem = {
  topic_id: string;
  name: string;
  kind: "industry" | "concept";
  source: string | null;
  source_code: string;
  source_observed_date: string;
  members_complete: boolean | null;
  historical_membership: boolean | null;
  classification_level?: number;
};
export type CoreClassification = {
  version: string;
  date: string;
  quote_date: string;
  state: "known" | "unknown";
  source_snapshot_id?: string | null;
  source_snapshot_day?: string | null;
  source_sha256?: string | null;
  source_descriptor_sha256?: string | null;
  content_sha256?: string;
  items: CoreClassificationItem[];
  total_count?: number;
  truncated?: boolean;
  reason?: string;
  scope?: string;
};
export type CoreBriefingPeriod = "intraday" | "after_close" | "next_session";
export type CorePrimaryCondition = {
  state: "conditional" | "unavailable";
  text: string;
  price: number | null;
  reference_date: string | null;
  confirmation: "daily_close" | "evidence_required";
};
export type CorePrimaryJudgment = {
  version: "core-primary-judgment-v1";
  scenario:
    | "repair_holding"
    | "strength_continuation"
    | "risk_defense"
    | "stabilization_watch"
    | "unverified";
  label: string;
  summary: string;
  reason: string;
  basis_date: string | null;
  evidence_state: "verified_daily" | "background_only" | "unknown";
  interpretation: "frozen_evidence" | "retained_evidence";
  key_condition: CorePrimaryCondition;
  invalidation: CorePrimaryCondition;
};
export type CoreBriefingSection = {
  title: string;
  status: string;
  summary: string;
  items: CoreRecord[];
  target_date?: string | null;
  basis_date?: string | null;
  gaps?: string[];
};
export type CoreBriefing = {
  version: string;
  date: string;
  basis_date?: string | null;
  state: string;
  headline: string;
  focus?: CoreRecord[];
  directions?: CoreRecord[];
  sections: Partial<Record<CoreBriefingPeriod, CoreBriefingSection>>;
  gaps?: string[];
  source_notice?: string;
};
export type Evidence = {
  date: string;
  title: string;
  detail: string;
  url?: string;
};
export type ResearchInput = {
  name: string;
  observed_date: string;
  direction: string;
  batch: string;
  paths: ResearchPath[];
  lifecycle: Lifecycle;
  reason: string;
  evidence: Evidence[];
  falsification: string[];
};
export type PoolItem = ResearchInput & {
  candidate_id: string;
  instrument_id: string;
  scope: "mainboard_core" | "growth_arbitrage";
  revision: number;
  first_observed_date: string;
  effective_date: string;
  knowledge_date: string;
  recorded_at_ms: number;
  retrospective?: boolean;
  management?: "automatic" | "manual";
  automation?: CoreRecord;
  observation_priority?: "focus" | "retained";
  system_observation_priority?: "focus" | "retained";
  attention_assessment?: CoreAttentionAssessment;
  attention_order?: (number | string)[];
};
export type DiscoveryItem = {
  instrument_id: string;
  name: string;
  scope: "mainboard_core" | "growth_arbitrage";
  direction: string;
  paths: ResearchPath[];
  selection_reason: string;
  evidence: Evidence[];
  falsification: string[];
  source_date: string;
  source_fingerprint: string;
  batch?: string;
  suggestion_id?: string;
  maintained_candidate_id?: string;
};
export type DiscoverySeed = {
  instrument_id: string;
  source_date: string;
  source_fingerprint: string;
  research: ResearchInput;
};
export type Candidate = PoolItem & {
  summary_only?: boolean;
  background_only?: boolean;
  basis_analysis?: CoreRecord;
  identity?: CoreRecord;
  quote?:
    | (CoreRecord & { date: string; close: number; change_pct?: number | null })
    | null;
  facts?: CoreRecord;
  history?: CoreRecord[];
  analysis?: CoreRecord;
  plan?: CoreRecord;
  board_status?: CoreRecord;
  participation_eligible?: boolean;
  participation_reason?: string;
  close?: CoreRecord | null;
  close_summary?: CoreRecord | null;
  classification?: CoreClassification;
};
export type CoreAuctionSettings = {
  version: string;
  enabled: boolean;
  revision: number;
  max_stocks: number;
  auction_revision: number;
  auction_enabled: boolean;
  instrument_ids: string[];
  scope?: string;
};
export type CoreAuctionView = {
  version: string;
  date: string;
  settings: CoreAuctionSettings;
  plans: CoreRecord[];
  next_target_date?: string | null;
  next_plans: CoreRecord[];
  results: CoreRecord[];
  run?: CoreRecord | null;
  reason?: string;
};
export type CoreIntradayItem = {
  candidate_id: string;
  instrument_id: string;
  name: string;
  primary_judgment: string | null;
  mode: "breakout" | "holding" | null;
  key_level: { price: number; source: string; reference_date: string } | null;
  defense_level: {
    price: number;
    source: string;
    reference_date: string;
  } | null;
  prior_high: CoreIntradayItem["key_level"];
  window_end: string | null;
  action_verification:
    "previous_close_agreement" | "company_action_coverage" | null;
  confirmation?: CoreRecord | null;
  latest_sample: {
    latest_price: number;
    previous_close?: number | null;
    slot_key: string;
  } | null;
  distance_pct: number | null;
  state: "waiting" | "triggered" | "invalidated_today" | "unverified";
  reason: string | null;
};
export type CoreOverviewQuote = {
  date: string;
  price: number;
  change_pct: number | null;
};
export type CoreOverviewItem = {
  instrument_id: string;
  candidate_id: string;
  name: string;
  revision: number;
  quote: CoreOverviewQuote;
  label: string;
  reason: string;
  basis_candidate: Candidate;
  setup?: CoreRecord | null;
  board_state?: string | null;
  board_count?: number | null;
  volume_ratio_median5?: number | null;
  auction: {
    state:
      | "no_plan"
      | "no_sample"
      | "disabled"
      | "waiting"
      | "not_comparable"
      | "compared";
    label: string;
    reason?: string | null;
    price?: number;
    change_pct?: number;
    lower_pct?: number | null;
    upper_pct?: number | null;
    sample_count?: number;
    reference_state?: string;
    generated_date?: string;
    generated_at_ms?: number;
    plan_id?: string;
    source_snapshot_id?: string;
    source_sha256?: string;
  };
  intraday: {
    state: "missing" | "watching" | "review" | "invalidated";
    label: string;
    reason?: string | null;
    price?: number;
    change_pct?: number | null;
    slot?: string;
    window_end?: string | null;
    confirmed_window?: string | null;
    clock_quality?: string;
    session_plan_id?: string;
    sample_id?: string;
    source_sha256?: string;
    reference?: CoreIntradayItem["key_level"];
    confirmation?: CoreRecord | null;
  };
  next: {
    state:
      | "waiting_close"
      | "missing_projection"
      | "missing_quote"
      | "suspended"
      | "calendar_unknown"
      | "ready";
    date: string | null;
    basis_date: string;
    close: CoreOverviewQuote | null;
    snapshot_id: string | null;
    judgment: CorePrimaryJudgment | null;
    conditional: CorePrimaryJudgment | null;
  };
};
export type CoreObservationOverview = {
  version: "core-observation-overview-v1";
  date: string;
  state: "ready" | "missing_basis" | "empty";
  reason: string | null;
  basis_date: string | null;
  next_trade_date: string | null;
  basis_snapshot_id: string | null;
  basis_published_at_ms: number | null;
  items: CoreOverviewItem[];
};
export type CoreObservationView = {
  version: string;
  date: string;
  basis_date?: string;
  today?: string;
  revision?: string;
  kind?: "daily_close" | "session_plan" | "no_snapshot";
  available_dates?: string[];
  snapshot?: CoreRecord | null;
  candidates: Candidate[];
  research_pool?: PoolItem[];
  observation_summary?: Candidate[];
  today_pool?: PoolItem[];
  today_pool_date?: string;
  discovery?: {
    items?: DiscoveryItem[];
    suggestions?: DiscoveryItem[];
    state?: string;
    total?: number;
    limit?: number;
    reason?: string;
    known_time_notice?: string;
    truncated?: boolean;
    eligible_unique_count?: number;
    returned_count?: number;
    source_fingerprint?: string;
    basis_date?: string;
    discovery_id?: string;
    created_at_ms?: number;
  };
  research_background?: {
    date: string;
    basis_date: string;
    candidates: Candidate[];
    next_session_plan?: CoreRecord | null;
    market?: CoreRecord;
    briefing?: CoreBriefing;
    source?: CoreRecord;
  } | null;
  basis_snapshot?: CoreObservationView | null;
  session_plan?: CoreRecord | null;
  mainboard_core?: string[];
  growth_arbitrage?: string[];
  market?: CoreRecord;
  directions?: CoreRecord[];
  next_session_plan?: CoreRecord | null;
  sampling?: CoreRecord;
  preparation?: CoreRecord | null;
  close_result?: CoreRecord | null;
  source?: CoreRecord;
  reason?: string;
  briefing?: CoreBriefing;
  overview?: CoreObservationOverview;
  intraday_5m?: {
    date: string;
    replay?: boolean;
    latest_window_end: string | null;
    items: CoreIntradayItem[];
  };
  auction?: CoreAuctionView;
};
export type PoolResponse = {
  date: string;
  items: PoolItem[];
  total: number;
  reason?: string;
};
export type PoolHistory = {
  candidate_id: string;
  total: number;
  items: CoreRecord[];
};
export type CoreSamplingSettingsValue = {
  enabled: boolean;
  mode: "validation_only";
  revision: number;
  interval_seconds: 60;
  instrument_ids: string[];
  selection_mode?: "fixed" | "automatic_focus";
  effective_instrument_ids?: string[];
  selection_members?: CoreRecord[];
  selection_date?: string;
  selection_state?: string;
  selection_reason?: string;
  acceptance?: CoreRecord;
};
export type CoreSamplingSettingsPayload = {
  expected_revision: number;
  enabled: boolean;
  mode: "validation_only";
  instrument_ids: string[];
  selection_mode?: "fixed" | "automatic_focus";
};

export const coreObservationPath = (date: string) =>
  `/core-observation?${new URLSearchParams({ date })}`;

export const saveResearchCandidate = (
  instrumentId: string,
  research: ResearchInput,
) =>
  post("/core-observation/pool", { instrument_id: instrumentId, ...research });

export const appendResearchEvent = (item: PoolItem, research: ResearchInput) =>
  post(
    `/core-observation/pool/${encodeURIComponent(item.candidate_id)}/events`,
    {
      ...research,
      expected_revision: item.revision,
    },
  );
