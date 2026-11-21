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
export type CoreBriefingPeriod = "intraday" | "after_close" | "next_session";
export type CoreBriefingSection = {
  title: string;
  status: string;
  summary: string;
  items: CoreRecord[];
  target_date?: string | null;
  basis_date?: string | null;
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
  close_result?: CoreRecord | null;
  source?: CoreRecord;
  reason?: string;
  briefing?: CoreBriefing;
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
