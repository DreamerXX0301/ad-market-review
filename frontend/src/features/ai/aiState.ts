import type { AIItem, AIProvider, AISession } from "./aiTypes";

export function chatSessionTitle(session: AISession) {
  const title = typeof session.title === "string" ? session.title.trim() : "";
  if (title === "请解读这份冻结证据。") {
    const label = session.kind === "stock" ? "个股研究" : "行情复盘";
    const subject =
      session.kind === "stock" ? session.instrument_id : session.as_of;
    return subject ? `${label} · ${subject}` : label;
  }
  return plainText(
    title || session.instrument_id || session.as_of,
    session.kind === "stock" ? "个股研究对话" : "行情复盘对话",
  );
}

const reasons: Record<string, string> = {
  authentication_failed: "Key 未通过认证（401），请核对或替换凭据。",
  invalid_api_key: "Key 未通过认证（401），请核对或替换凭据。",
  insufficient_quota: "供应商额度或余额不足，请到官方账户核对。",
  quota_exceeded: "供应商额度或余额不足，请到官方账户核对。",
  quota_exhausted: "供应商额度或余额不足，请到官方账户核对。",
  rate_limited: "供应商请求受限（429），请稍后手动重试。",
  rate_limit_exceeded: "供应商请求受限（429），请稍后手动重试。",
  timeout: "本次回答超时，可能已计费。请核对用量后手动重试。",
  request_timeout: "模型等待超时；请求可能已产生费用，请手动核对后重试。",
  invalid_response: "模型响应未满足格式要求，本次未发布结果。",
  schema_validation_failed: "模型响应未满足结构化格式要求，本次未发布结果。",
  reference_validation_failed: "模型引用未通过核验，本次未发布结果。",
  output_truncated: "本次回答达到模型输出上限，尚未写完。",
  archive_limit: "本轮资料超过归档上限，已保留收到的正文，来源记录不完整。",
  cancelled: "本轮已停止，不会自动重发。",
  continuation_unavailable: "当前断点已失效，请重新读取会话并核对最新回答。",
  refusal: "供应商拒绝了本次请求。",
  unknown_price: "该模型的单价尚未核验，付费验证与生成暂不可用。",
  unsupported_model: "请选择受支持的常用GPT模型，并验证后启用。",
  model_unavailable: "当前账号尚未确认所选模型可用，请核对模型 ID。",
  incompatible_parameters: "模型参数或结构化输出能力不兼容，请查看逐项验证。",
  unsupported_parameters: "模型参数或结构化输出能力不兼容，请查看逐项验证。",
  invalid_output: "模型响应未满足结构化格式要求，本次未发布结果。",
  invalid_reference: "模型引用超出本次证据范围，本次未发布结果。",
  ungrounded_number: "模型文字含未核验数值或日期，本次未发布结果。",
  incomplete_response: "模型未完整完成响应，本次未发布结果。",
  response_too_large: "模型响应超过大小限制，本次未发布结果。",
  provider_unavailable: "供应商暂时不可用，请稍后手动重试。",
  provider_error: "供应商未完成请求，请核对用量后手动重试。",
  internal_error: "本次结果未能通过本地核验。",
  credential_unavailable: "凭据或外置主密钥不可用，请重新配置。",
  verification_required: "须先验证并启用当前模型与 Key。",
  configuration_changed: "模型或凭据配置已变化，请新建会话。",
  context_changed: "资料已更新，请重新发送问题。",
  context_unavailable: "暂时无法取得相关资料，请稍后重试。",
  input_too_large: "问题或相关资料较多，请缩小问题后再试。",
  context_ineligible: "暂时无法取得所需资料，请稍后重试。",
  session_capacity: "本地会话已达 200 条，请删除不再需要的会话。",
  message_capacity: "该会话已达 40 条双方消息上限，请新建会话。",
  session_busy: "该会话仍有未结束的请求，请等待或手动取消。",
  session_deleted: "原会话已删除，请新建会话。",
  consent_required: "请重新发送这条问题。",
  request_key_conflict: "请求标识对应的参数已变化，请新建一次操作。",
  web_search_unavailable: "这次暂时无法查询网络资料，请稍后再试。",
  invalid_web_source: "网络来源未通过核验，本次未发布结果。",
  invalid_web_citation: "网络引用位置未通过核验，本次未发布结果。",
  web_citations_missing: "网络回答缺少可核验的来源引用。",
  web_limits_exceeded: "网络来源或工具响应超出本次上限。",
  agent_tool_limit: "本轮查询已达上限，请针对需要的部分继续提问。",
  invalid_tool_arguments: "查询参数未通过校验，本次未继续取数。",
  stock_scope_required: "本次问题超出股票研究范围。",
  stream_limit: "本轮输出超出保存上限，已停止生成。",
  budget_exceeded:
    "本次请求超过今日应用额度（含费用预留）。请到“模型设置”查看或调整；调用次数按模型请求计算。",
  request_limit_exceeded: "本实例当日请求次数已用尽。",
  config_changed: "模型设置已更改，请开始新对话。",
  interrupted_manual_retry: "本次调用已中断，可能已计费；不会自动补发。",
  network_error: "网络请求未完成；不会自动重发模型请求。",
};
export function aiReason(code?: string, status?: number) {
  if (code && Object.hasOwn(reasons, code)) return reasons[code];
  if (status === 401) return reasons.authentication_failed;
  if (status === 402) return reasons.insufficient_quota;
  if (status === 409) return "暂时无法完成这次操作，请刷新后重试。";
  if (status === 429) return "请求受到限制，请查看额度或频率状态后手动重试。";
  if (status === 400 || status === 422)
    return "请求条件或模型参数不符合要求，请核对配置与材料。";
  if (status === 404) return "该配置、会话或任务不存在，可能已到期清理。";
  return "本次请求未完成，请查看本地任务状态后手动重试。";
}
export const terminalTask = (state?: string) =>
  !!state &&
  [
    "completed",
    "failed",
    "cancelled",
    "interrupted_manual_retry",
    "stale",
  ].includes(state);
export const failedTask = (state?: string) =>
  !!state && ["failed", "interrupted_manual_retry", "stale"].includes(state);
export const taskLabel = (state?: string) =>
  ({
    queued: "排队等待",
    running: "正在处理…",
    completed: "已完成",
    failed: "未完成",
    cancelled: "已取消",
    interrupted_manual_retry: "已中断 · 需手动重试",
    stale: "配置已变化",
  })[state || ""] || "正在读取任务状态";
export const verificationPassed = (provider?: AIProvider) =>
  provider?.verification?.state === "passed";
export const canGenerate = (provider?: AIProvider) =>
  !!provider?.configured &&
  !!provider.enabled &&
  verificationPassed(provider) &&
  selectableModel(provider.provider_id, provider.model);
export function aiModelSetupGuide(items: AIProvider[], provider?: AIProvider) {
  const configured = items.find((item) => item.configured);
  const current = provider || items.find(canGenerate) || configured;
  if (!current?.configured)
    return {
      title: configured ? "当前模型尚未配置" : "尚未配置 AI 模型",
      description:
        "在模型设置中选择 OpenAI 或 DeepSeek，填写 API Key，验证通过后启用。",
    };
  if (canGenerate(current)) return null;
  if (!selectableModel(current.provider_id, current.model))
    return {
      title: "当前模型暂不可用",
      description: "请在模型设置中选择受支持的模型，验证通过后启用。",
    };
  if (current.verification?.state === "verifying")
    return {
      title: "正在验证模型",
      description: "可在模型设置查看验证进度。通过后启用即可发送。",
    };
  if (!verificationPassed(current))
    return {
      title: "当前模型需要验证",
      description: "请在模型设置中检查 API Key 和模型，验证通过后启用。",
    };
  return {
    title: "当前模型尚未启用",
    description: "请在模型设置中启用已通过验证的模型。",
  };
}
export function sessionMatches(
  session: AISession,
  provider: AIProvider | undefined,
  configMatches = true,
) {
  return (
    !!provider &&
    configMatches &&
    session.provider_id === provider.provider_id &&
    session.model === provider.model
  );
}
export function plainText(value: unknown, fallback = "待核验"): string {
  return typeof value === "string" && value
    ? value
    : typeof value === "number"
      ? String(value)
      : fallback;
}
export function itemText(item: AIItem) {
  return plainText(
    item.text ||
      item.title ||
      item.label ||
      item.reason ||
      item.message ||
      item.capability,
  );
}
export function aiSourceLabel(value: unknown) {
  const names: Record<string, string> = {
    published_market: "已发布盘面",
    fuyao: "扶摇",
    eastmoney: "东方财富",
    cninfo: "巨潮资讯",
    local_research_technical: "本地研究技术（日 / 周 / 月）",
    sector_index_history: "板块指数历史",
  };
  return typeof value === "string" ? names[value] || value : "待核验";
}
export function metricSummary(metric: AIItem) {
  const labels: Record<string, string> = {
    revenue_ratio: "收入占比",
    gross_margin_ratio: "毛利率",
    revenue_cny: "来源主营收入",
    cost_cny: "来源主营成本",
    profit_cny: "来源主营利润",
    total_market_cap_cny: "总市值",
    float_market_cap_cny: "流通市值",
    total_shares: "总股本",
    float_shares: "流通股本",
  };
  const name = plainText(
    metric.label || metric.metric_id?.split(":").at(-1),
    "来源指标",
  );
  const value =
    typeof metric.value === "number" && !Number.isFinite(metric.value)
      ? "未知"
      : plainText(metric.value, "未知");
  return `${labels[name] || name} · ${value} ${metric.unit === "ratio" ? "原始比率（1代表100%）" : plainText(metric.unit, "单位待核验")}`;
}
export function chatMetricValue(metric: AIItem): string {
  const value = metric.value;
  if (typeof value !== "number")
    return value == null || typeof value === "boolean"
      ? "未知"
      : `${plainText(value, "未知")} ${plainText(metric.unit, "")}`.trim();
  if (!Number.isFinite(value)) return "未知";
  if (metric.unit === "%") return `${value.toFixed(2)}%`;
  if (metric.unit === "ratio") return `${(value * 100).toFixed(2)}%`;
  if (metric.unit === "CNY" || metric.unit === "元") {
    if (Math.abs(value) >= 100000000)
      return `≈${(value / 100000000).toFixed(2)}亿元`;
    if (Math.abs(value) >= 10000) return `≈${(value / 10000).toFixed(2)}万元`;
    return `≈${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}元`;
  }
  const unit = metric.unit === "CNY/股" ? "元/股" : plainText(metric.unit, "");
  return `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ""}`;
}
export function chatAnswerText(block: AIItem, context: AIItem): string {
  return plainText(block.text, "").replace(
    /\{\{metric:([^{}]*)\}\}/g,
    (_token, id: string) => {
      const metric = context.metrics?.find(
        (item: AIItem) => item.metric_id === id,
      );
      const allowed =
        context.allowed_ids?.metric_ids?.includes(id) &&
        block.metric_refs?.includes(id);
      const bound = metric?.evidence_ids?.some(
        (evidenceId: string) =>
          block.evidence_ids?.includes(evidenceId) &&
          context.allowed_ids?.evidence_ids?.includes(evidenceId),
      );
      return allowed && bound
        ? chatMetricValue(metric)
        : "未知（指标引用待核验）";
    },
  );
}
export function safeHttpUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function nativeWebSources(message: AIItem): AIItem[] {
  const web = message.source_context?.web || message.web;
  if (
    message.partial ||
    message.state === "failed" ||
    message.state === "cancelled" ||
    !["web_answer", "agent_answer"].includes(message.response_type) ||
    web?.validation !== "native_citations_only" ||
    web?.allowed !== true ||
    web?.used !== true
  )
    return [];
  return (message.sources || []).filter(
    (source: AIItem) =>
      typeof source.source_id === "string" && safeHttpUrl(source.url),
  );
}
export function archivedNewsSources(message: AIItem) {
  const results = message.source_context?.tool_results;
  const sources = new Map<
    string,
    { url: string; title: string; source: string }
  >();
  if (!Array.isArray(results)) return [];
  for (const result of results) {
    if (
      result?.tool_name !== "read_news_events" ||
      !Array.isArray(result.evidence)
    )
      continue;
    for (const item of result.evidence) {
      const url = safeHttpUrl(item?.data?.url);
      if (!url?.startsWith("https://")) continue;
      const title = plainText(item?.title, "归档原文");
      const key = JSON.stringify([url, title]);
      sources.set(key, { url, title, source: plainText(item?.source, "") });
    }
  }
  return [...sources.values()];
}
export function nativeWebCitations(message: AIItem): AIItem[] {
  const sources = nativeWebSources(message);
  const length = Array.from(plainText(message.text, "")).length;
  return (message.citations || [])
    .flatMap((citation: AIItem) => {
      const url = safeHttpUrl(citation.url);
      const sourceIndex = sources.findIndex(
        (source) =>
          source.source_id === citation.source_id &&
          safeHttpUrl(source.url) === url,
      );
      if (
        !url ||
        sourceIndex < 0 ||
        !Number.isInteger(citation.start_index) ||
        !Number.isInteger(citation.end_index) ||
        citation.start_index < 0 ||
        citation.end_index <= citation.start_index ||
        citation.end_index > length
      )
        return [];
      return [{ ...citation, url, number: sourceIndex + 1 }];
    })
    .sort(
      (a: AIItem, b: AIItem) =>
        a.end_index - b.end_index || a.start_index - b.start_index,
    );
}
const modelMarkdownLink = () => /!?\[([^\]\n]{1,300})\]\(([^)\n]{1,4096})\)/g;
export function webAnswerParts(
  message: AIItem,
): { text?: string; citation?: AIItem }[] {
  const text = plainText(message.text, "");
  if (!message.citations?.length)
    return [{ text: text.replace(modelMarkdownLink(), "$1") }];
  const chars = Array.from(text);
  let from = 0,
    offset = 0;
  const links = [...text.matchAll(modelMarkdownLink())].map((match) => {
    const start = offset + Array.from(text.slice(from, match.index)).length;
    from = match.index + match[0].length;
    offset = start + Array.from(match[0]).length;
    return { start, end: offset };
  });
  // Offset checks always use the original codepoint sequence, before styling.
  const citations = nativeWebCitations(message)
    .map((citation) => {
      const link = links.find(
        (item) =>
          citation.end_index > item.start && citation.end_index < item.end,
      );
      return { ...citation, displayEnd: link?.end ?? citation.end_index };
    })
    .sort((a, b) => a.displayEnd - b.displayEnd);
  const parts: { text?: string; citation?: AIItem }[] = [];
  let position = 0;
  for (const citation of citations) {
    parts.push({
      text: chars
        .slice(position, citation.displayEnd)
        .join("")
        .replace(modelMarkdownLink(), "$1"),
    });
    parts.push({ citation });
    position = citation.displayEnd;
  }
  parts.push({
    text: chars.slice(position).join("").replace(modelMarkdownLink(), "$1"),
  });
  return parts;
}
export const modelChoices: Record<string, { id: string; name: string }[]> = {
  deepseek: [
    { id: "deepseek-flash", name: "Flash" },
    { id: "deepseek-v4-pro", name: "Pro" },
  ],
  openai: [
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { id: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
  ],
};

// Reuse the picker labels instead of repeating the provider twice in a
// narrow composer. Keep unrecognized model IDs intact for manual setups.
export function composerModelLabel(provider: AIProvider) {
  const choice = modelChoices[provider.provider_id]?.find(
    (item) => item.id === provider.model,
  );
  const name = choice
    ? provider.provider_id === "openai"
      ? choice.name
      : `${provider.name} ${choice.name}`
    : `${provider.name} · ${provider.model}`;
  return (
    name +
    (canGenerate(provider)
      ? ""
      : provider.configured
        ? " · 未启用"
        : " · 未配置")
  );
}

export function providerModelChoices(provider: AIProvider) {
  const choices = [...(modelChoices[provider.provider_id] || [])];
  // Account model discovery includes unrelated products and model snapshots.
  // OpenAI keeps the requested common models regardless of that directory.
  if (provider.provider_id === "openai") return choices;
  for (const item of [
    ...(provider.models || []),
    ...(provider.discovered_models || []),
  ]) {
    const id = typeof item === "string" ? item : item.id;
    if (id && !choices.some((choice) => choice.id === id))
      choices.push({ id, name: id });
  }
  return choices;
}

export function selectableModel(providerId: string, model: string) {
  return (
    !!model.trim() &&
    (providerId !== "openai" ||
      modelChoices.openai.some((choice) => choice.id === model))
  );
}

export interface AIHistoryStatus {
  session_id: string;
  latest_task_id?: string;
  latest_state?: string;
  updated_at_ms: number;
  keep: boolean;
}
export type HistoryView = "all" | "active" | "failed" | "kept";
export const activeTask = (state?: string) =>
  state === "queued" || state === "running";
export function historyMatch(row: AISession, view: HistoryView, query: string) {
  if (view === "active" && !activeTask(row.latest_state)) return false;
  if (
    view === "failed" &&
    !(failedTask(row.latest_state) || row.latest_state === "cancelled")
  )
    return false;
  if (view === "kept" && !row.keep) return false;
  const text = query.toLowerCase().trim();
  return (
    !text ||
    [
      chatSessionTitle(row),
      row.as_of,
      row.instrument_id,
      row.model,
      row.provider_id,
    ].some(
      (value) =>
        typeof value === "string" && value.toLowerCase().includes(text),
    )
  );
}
export function advanceTask(previous?: string, next?: string) {
  if (
    !next ||
    terminalTask(previous) ||
    (previous === "running" && next === "queued")
  )
    return previous;
  return next;
}
export function historyProjection(
  rows: AISession[],
  statuses: AIHistoryStatus[],
  current?: {
    sessionId: string;
    taskId: string;
    state?: string;
    stage?: string;
  },
) {
  const byId = new Map(statuses.map((v) => [v.session_id, v]));
  return rows.map((row) => {
    const s = byId.get(row.session_id);
    const live =
      !!row.latest_task_id &&
      row.session_id === current?.sessionId &&
      row.latest_task_id === current.taskId;
    const matches =
      !!row.latest_task_id &&
      row.latest_task_id === s?.latest_task_id &&
      s.updated_at_ms >= row.updated_at_ms;
    let state = advanceTask(
      row.latest_state,
      matches ? s?.latest_state : undefined,
    );
    if (live) state = advanceTask(state, current?.state);
    return {
      ...row,
      latest_state: state,
      stageLabel: live && activeTask(state) ? current?.stage : undefined,
    };
  });
}
export function shortHistoryTime(item: AISession) {
  const t = item.created_at_ms;
  // Use Beijing wall time, independent of the device's current zone.
  const d = new Date(t + 8 * 3600000);
  return t && Number.isFinite(d.valueOf())
    ? d.toISOString().slice(5, 19).replace("T", " ")
    : "";
}

const receiptStorage = "ad-market-review:pending-ack:v1";
const opaqueKey = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** One tab, one pending submission. Exclude signatures, text, files and grants. */
export function pendingSubmission() {
  try {
    const value = JSON.parse(
      window.sessionStorage.getItem(receiptStorage) || "null",
    );
    if (!value) return "";
    if (
      typeof value.key === "string" &&
      opaqueKey.test(value.key) &&
      Number.isSafeInteger(value.at) &&
      Date.now() - value.at >= 0 &&
      Date.now() - value.at < 86400000
    )
      return value.key as string;
    window.sessionStorage.removeItem(receiptStorage);
  } catch {
    /* The in-memory key remains usable if storage is disabled. */
  }
  return "";
}
export function rememberSubmission(key: string) {
  if (!opaqueKey.test(key)) return false;
  try {
    window.sessionStorage.setItem(
      receiptStorage,
      JSON.stringify({ key, at: Date.now() }),
    );
    return true;
  } catch {
    return false;
  }
}
export function clearSubmission(key: string) {
  try {
    if (pendingSubmission() === key)
      window.sessionStorage.removeItem(receiptStorage);
  } catch {
    /* Private browsing. */
  }
}
export type SubmissionResult = {
  session_id: string;
  task_id: string;
  state?: string;
};
export function validSubmission(value: unknown): value is SubmissionResult {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<SubmissionResult>;
  return [row.session_id, row.task_id].every(
    (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(v),
  );
}

const phaseNames: Record<string, string> = {
  before_send: "首次发送前",
  planning: "查询规划",
  validation: "校验工具参数",
  tool: "工具资料回传",
  intermediate: "追加查询或作答",
  search: "网络检索",
  final: "最终生成",
  archive: "保存回答",
  unknown: "历史请求",
};
export const requestPhase = (stage: unknown) =>
  typeof stage === "string" && Object.hasOwn(phaseNames, stage)
    ? phaseNames[stage]
    : "阶段未知";
const readNames: Record<string, string> = {
  read_market_overview: "完整复盘",
  read_market_data: "盘面资料",
  read_market_detail: "盘面明细",
  read_intraday_data: "盘中观察",
  read_news_events: "消息与事件",
  read_stock_research: "个股研究",
  read_stock_trend: "个股 K 线",
  read_index_trend: "指数 K 线",
  read_stock_quote: "个股行情",
  read_node_replay: "节点回放",
  check_data_availability: "资料覆盖",
  read_limit_up_data: "涨停数据",
  web_search: "网页检索",
};
export const readLabel = (name: unknown) =>
  typeof name === "string" && Object.hasOwn(readNames, name)
    ? readNames[name]
    : "本地资料";
export const readState = (item: AIItem) => {
  if (item.state === "reused") return "本轮复用";
  if (item.state === "not_read" || item.state === "scope_denied") return "未读";
  if (item.state === "error") return "读取失败";
  if (item.state === "partial" || item.gaps?.length) return "有缺口";
  return item.state === "available" || item.state === "completed"
    ? "已读"
    : "待核";
};
export const rejectedCitations = (m: AIItem) =>
  [
    "invalid_web_source",
    "invalid_web_citation",
    "web_citations_missing",
    "web_limits_exceeded",
  ].includes(m.reason_code);

export const skippedSearch = (item: AIItem) =>
  item.tool_name === "web_search" &&
  ["not_read", "scope_denied"].includes(item.state);

// The on-read projection affects display only. Never rewrite the saved review or history.
// Only horizontal padding is allowed. Keep the original token and its offsets.
export const localFactToken =
  /[〔【\[][^\S\r\n]*(F\d{1,5})(?:[^\S\r\n]*[-–—至~～][^\S\r\n]*(F\d{1,5})|((?:[^\S\r\n]*[、,，][^\S\r\n]*F\d{1,5}){1,63}))?[^\S\r\n]*[〕】\]]/;

export function answerReview(m: AIItem) {
  const saved = m.source_context?.answer_review || {};
  const readback = m.source_context?.readback_review;
  const eligible =
    m.role === "assistant" &&
    m.state === "completed" &&
    !m.partial &&
    !rejectedCitations(m) &&
    saved.version === "local-facts-v1" &&
    Array.isArray(saved.issues) &&
    saved.issues.length > 0 &&
    saved.issues.every((issue: AIItem) => typeof issue?.code === "string") &&
    ["conflict", "review"].includes(saved.state);
  const metrics = ["close", "amount", "volume", "change_pct"];
  const quote =
    eligible &&
    readback?.policy === "stock-quote-recheck-v1" &&
    readback.state === "limited" &&
    saved.issues.length === 1 &&
    saved.issues[0].code === "reference" &&
    saved.state === "conflict" &&
    Array.isArray(saved.facts) &&
    !saved.facts.length &&
    Array.isArray(saved.referenced_ids) &&
    !saved.referenced_ids.length &&
    Array.isArray(readback.facts) &&
    readback.facts.length === metrics.length &&
    Array.isArray(readback.referenced_ids) &&
    readback.referenced_ids.length === metrics.length &&
    metrics.every((field, index) => {
      const row = readback.facts[index];
      return (
        row?.kind === "stock_quote" &&
        row.field === field &&
        row.id === "F0" + (index + 1) &&
        readback.referenced_ids[index] === row.id &&
        typeof row.symbol === "string" &&
        row.symbol === readback.facts[0].symbol &&
        typeof row.evidence_id === "string" &&
        row.evidence_id === readback.facts[0].evidence_id &&
        typeof row.date === "string" &&
        row.date === m.source_context?.page_anchor?.as_of
      );
    });
  if (quote)
    return {
      ...saved,
      state: readback.state,
      issues: [],
      rechecked: true,
      quoteCheck: true,
      facts: readback.facts,
      referenced_ids: readback.referenced_ids,
    };
  const rechecked =
    eligible &&
    readback?.policy === "full-review-recheck-v1" &&
    saved.issues.every((item: AIItem) =>
      [
        "amount_unit",
        "amount_scope",
        "amount_unmatched",
        "later_day",
        "causal",
      ].includes(item.code),
    ) &&
    ["limited", "linked", "unverified"].includes(readback.state);
  return rechecked
    ? {
        ...saved,
        state: readback.state,
        issues: [],
        rechecked: true,
        quoteCheck: false,
      }
    : { ...saved, rechecked: false, quoteCheck: false };
}

export function reviewWarning(m: AIItem) {
  const { state, issues } = answerReview(m);
  if (rejectedCitations(m))
    return (
      "回答未完成，网页来源或引用未通过核验。" +
      (m.has_fragment === false ? "" : "以下片段仅供核对。")
    );
  if (m.partial || failedTask(m.state) || m.state === "cancelled")
    return m.has_fragment === false
      ? "回答未完成，没有可用片段。"
      : "回答未完成，以下仅为片段，未经完整核验。";
  if (state === "conflict") {
    const flags = new Set(
      Array.isArray(issues) ? issues.map((i) => i?.code) : [],
    );
    const topics = [
      flags.has("later_day") && "资料日期",
      flags.has("amount_scope") && "成交额口径",
      flags.has("amount_sign") && "金额正负方向",
      flags.has("amount_unit") && "金额或单位",
      flags.has("cohort_total") && "晋级与断板家数",
      flags.has("reference") && "引用编号",
      flags.has("stock_quote") && "个股行情与引用",
    ].filter(Boolean);
    if (flags.size === 1 && flags.has("reference"))
      return "引用编号在本轮资料中找不到，相关数字尚未核实。可展开原回答并对照本轮资料。";
    if (topics.length)
      return `请核对${topics.join("、")}。回答中的表述与本轮资料未能对应。`;
    return "回答与本地证据存在冲突，请以原始资料为准。";
  }
  if (
    state === "review" &&
    issues?.length === 1 &&
    issues[0]?.code === "causal"
  )
    return "因果关系待核。仅凭涨跌或同时出现的现象，无法确认带动关系或资金流向。";
  if (state === "review") return "回答中有待核内容，请先核对资料。";
  return "";
}
function sourceDate(value: unknown) {
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
    return value;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    return;
  const d = new Date(value + 8 * 3600_000);
  if (Number.isFinite(d.valueOf()))
    return d.toISOString().slice(0, 19).replace("T", " ") + "（北京）";
}
export function copyAnswer(m: AIItem, withSources = true) {
  const warning = reviewWarning(m);
  const web = nativeWebSources(m);
  const body =
    withSources && web.length
      ? webAnswerParts(m)
          .map((r) => r.text ?? `[${r.citation?.number}]`)
          .join("")
      : plainText(m.text, "").replace(modelMarkdownLink(), "$1");
  const sections = [warning && `【${warning}】`, body];
  if (!withSources && !warning) return body;
  const context = m.source_context || {};
  const refs = web.map(
    (source: AIItem, i: number) =>
      `[${i + 1}] ${plainText(source.title, "网页来源")} ${safeHttpUrl(source.url)} · ${sourceDate(source.published_at) ? "发布于 " + sourceDate(source.published_at) : "发布日期未知"} · 查询时间${sourceDate(source.accessed_at_ms) || "未知"}`,
  );
  const archive = archivedNewsSources(m).map(
    (s) => `${s.title} · ${s.source} ${s.url}`,
  );
  const review = answerReview(m);
  const rows: AIItem[] = review.facts || [];
  const issues: AIItem[] = review.issues || [];
  const cited = new Set([
    ...(review.referenced_ids || []),
    ...issues.flatMap((r) => r.fact_ids || []),
  ]);
  const facts = rows
    .filter((r) => cited.has(r.id))
    .map((r) =>
      [r.id, r.date, r.stage, r.label, r.value, r.evidence_id]
        .filter(Boolean)
        .join(" · "),
    );
  const tools: AIItem[] = context.tool_results || [];
  const searches = tools
    .filter(skippedSearch)
    .map((t) => plainText(t.summary, "本轮未检索网页。"));
  const reads = tools
    .filter((t) => !skippedSearch(t))
    .map((t) =>
      [
        readLabel(t.tool_name),
        t.date,
        readState(t),
        ...(t.evidence || [])
          .slice(0, 3)
          .map((e: AIItem) => e.title || e.evidence_id),
      ]
        .filter(Boolean)
        .join(" · "),
    );
  if (issues.length)
    sections.push("待核事项\n" + issues.map((r) => r.message).join("\n"));
  if (review.quoteCheck)
    sections.push(
      "仅按留存报价补核了个股行情引用，其他分析未核实。原回答未改动。",
    );
  else if (review.rechecked) sections.push("已按原档复核，原回答未改动。");
  if (review.state === "limited")
    sections.push("本轮资料有缺口，请结合原档核对。");
  if (facts.length) sections.push("原始资料核对\n" + facts.join("\n"));
  if (reads.length || archive.length)
    sections.push("站内资料\n" + [...reads, ...archive].join("\n"));
  if (searches.length) sections.push("网页检索\n" + searches.join("\n"));
  if (refs.length) sections.push("网页来源\n" + refs.join("\n"));
  return sections.filter(Boolean).join("\n\n");
}
