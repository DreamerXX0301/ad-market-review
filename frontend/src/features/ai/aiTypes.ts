export type AIKind = "stock" | "market";
export type AIMarketScope = "full_review";
export type AINewsContext =
  | { kind: "day" }
  | { kind: "news"; source: string; id: string }
  | { kind: "event"; source: string; id: string; days: 7 | 30 };
export type AIItem = Record<string, any>;
export interface AIModel {
  id: string;
  name?: string;
  native_search?: boolean;
  standard_text_usd_per_million?: {
    input: string;
    cached: string;
    cache_write: string;
    output: string;
  };
}
export interface AIProvider {
  provider_id: string;
  name: string;
  configured: boolean;
  enabled: boolean;
  model: string;
  config_revision: number;
  strategy_source?: string;
  verification?: {
    state: string;
    items?: AIItem[];
    checked_at_ms?: number;
    task_id?: string;
  };
  models?: (string | AIModel)[];
  discovered_models?: (string | { id: string; name?: string })[];
  capabilities?: {
    images: boolean;
    native_search?: boolean;
    pdf: boolean;
    text_files: boolean;
    max_files: number;
    max_file_bytes: number;
    max_total_bytes: number;
    max_session_bytes?: number;
    max_text_bytes?: number;
    max_pdf_pages?: number;
    answer_output_tokens?: number;
    review_output_tokens?: number;
    pdf_mode?: "text_only";
  };
  limits?: {
    daily_budget_usd: string;
    daily_request_limit: number;
    timeout_seconds: number;
  };
}
export interface AIAttachmentInput {
  name: string;
  media_type: string;
  data_base64: string;
}
export interface AIAttachment {
  attachment_id: string;
  name: string;
  media_type: string;
  size: number;
  kind: "image" | "text";
  content_url?: string;
  text_only?: boolean;
  page_count?: number;
}
export interface HistoryFileRef {
  message_id: string;
  attachment_id: string;
}
export type PastAttachment = AIAttachment &
  HistoryFileRef & { eligible: boolean };
export interface MaterialOptions {
  last_message_id: string;
  recent_messages: number;
  excerpted: boolean;
  files: PastAttachment[];
}
export interface MaterialPreview {
  as_of?: string | null;
  through?: string | null;
  input_bytes: number;
  limit_bytes: number;
  fits: boolean;
  remaining_requests: number;
  budget_available_usd: string;
  initial_reservation_usd: string;
  budget_fits: boolean;
  included_messages: number;
  history_excluded_by_date: boolean;
  excerpted: boolean;
  new_file_count: number;
  historical_file_count: number;
  excluded_history_file_bytes: number;
  max_model_requests: number;
  max_output_tokens: number;
  native_search: boolean;
  model: string;
}
export interface AIContext extends AIItem {
  kind?: AIKind | "stock_research" | "market_review";
  subject?: string | AIItem;
  instrument_id?: string;
  as_of?: string;
  data_cutoff?: string;
  evidence?: AIItem[];
  claims?: AIItem[];
  metrics?: AIItem[];
  gaps?: AIItem[];
}
export interface AISession extends AIItem {
  session_id: string;
  instrument_id?: string;
  as_of?: string;
  report_id?: string;
  round_count?: number;
  kind: AIKind;
  provider_id: string;
  model: string;
  context_digest: string;
  context?: AIContext;
  keep: boolean;
  created_at_ms: number;
  updated_at_ms: number;
  expires_at_ms?: number;
  mode?: "local" | "web";
  allow_web?: boolean;
  latest_state?: string;
  latest_task_id?: string;
  message_count?: number;
}
export interface AIWebSource {
  source_id: string;
  url: string;
  title: string;
  published_at?: string | number | null;
  accessed_at_ms?: number;
}
export interface AIWebCitation {
  start_index: number;
  end_index: number;
  url: string;
  title: string;
  source_id: string;
}
export interface AIMessage extends AIItem {
  message_id: string;
  role: string;
  text: string;
  interpretation?: AIItem;
  created_at_ms: number;
  state: string;
  reason_code?: string;
  attachments?: AIAttachment[];
  response_type?: string;
  web?: {
    allowed: boolean;
    used: boolean;
    search_call_count: number;
    queried_at_ms: number;
    requested_as_of: string;
    validation: string;
  };
  citations?: AIWebCitation[];
  sources?: AIWebSource[];
  source_context?: AIItem;
  tool_traces?: AIItem[];
  partial?: boolean;
  has_fragment?: boolean;
  can_continue?: boolean;
  continue_from_message_id?: string;
  task_state?: string;
  task_reason_code?: string;
}
export interface AITask extends AIItem {
  task_id: string;
  state: string;
  reason_code?: string;
  message?: string;
}
