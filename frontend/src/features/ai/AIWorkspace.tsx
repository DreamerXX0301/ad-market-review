import DeskAI from "../desk/DeskAI";
import AIMaterials from "./AIMaterials";
import { aiLaunchLocation, type AILaunchContext } from "./aiNavigation";
import {
  questionAnchor,
  questionSource,
  questionTitle,
  type Questions,
} from "../desk/aiQuestions";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  History,
  Pin,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  PenSquare,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Paperclip,
  FileText,
  X,
} from "lucide-react";
import { requestKey, useApi, usePageActive } from "../../lib/api";
import { dateTime } from "../../lib/format";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import {
  AIToolProgress,
  AIComposerNotice,
  AIComposerError,
  AIMessageView,
  AIHistorySelection,
} from "./AIContent";
import { aiWrite, useAITask } from "./aiApi";
import { useAIStream } from "./useAIStream";
import { publishAIChange, subscribeAIChanges } from "./aiTabSync";
import type { AIChange } from "./aiTabSync";
import { useAIChatFollow } from "./useAIChatFollow";
import { chatLocation, readChatLocation } from "./aiChatLocation";
import {
  attachmentAccept,
  attachmentIssue,
  attachmentSize,
  readAttachmentFiles,
} from "./aiAttachments";
import type { AIDraftAttachment } from "./aiAttachments";
import {
  aiModelSetupGuide,
  aiReason,
  pendingSubmission,
  rememberSubmission,
  clearSubmission,
  validSubmission,
  type SubmissionResult,
  taskLabel,
  activeTask,
  advanceTask,
  shortHistoryTime,
  historyMatch,
  historyProjection,
  type AIHistoryStatus,
  type HistoryView,
  canGenerate,
  composerModelLabel,
  chatSessionTitle,
  failedTask,
  sessionMatches,
  terminalTask,
} from "./aiState";
import type {
  AIKind,
  AIMarketScope,
  AIMessage,
  AINewsContext,
  MaterialOptions,
  MaterialPreview,
  HistoryFileRef,
  AIProvider,
  AISession,
} from "./aiTypes";
import "./AI.css";
import "./AIFeedback.css";

const newsDraftLabels = {
  day: "已留存消息",
  news: "所选消息",
  event: "所选日历事件",
};

const continuationDraft =
  "请从上次未写完的地方接着回答。先补全断句，再完成余下内容，注明资料日期和缺口。";

export interface AIWorkspaceProps extends AILaunchContext {
  desk?: Questions;
  questions?: Questions;
  kind: AIKind;
  reportId?: string;
  instrumentId?: string;
  asOf?: string;
  marketScope?: AIMarketScope;
  newsContext?: AINewsContext;
  initialQuestion?: string;
  onConfigure?: () => void;
  onBusyChange?: (busy: boolean) => void;
  allHistory?: boolean;
  pageRoute?: "ai";
  pageLaunchId?: string;
}

function useAIWorkspace({
  desk,
  questions,
  kind: launchKind,
  reportId: launchReportId,
  instrumentId: launchInstrumentId,
  asOf: launchAsOf,
  marketScope: launchScope,
  marketStage: launchStage,
  origin: launchOrigin,
  indexId: launchIndex,
  indexPeriod: launchPeriod,
  newsContext: launchNews,
  initialQuestion,
  onConfigure,
  onBusyChange,
  allHistory = false,
  pageRoute,
  pageLaunchId,
}: AIWorkspaceProps) {
  const active = usePageActive();
  // A model switch in an older conversation must not regain unrelated page
  // anchors from the launch that originally opened the chat hub.
  const [rebased, rebase] = useState<AILaunchContext>();
  const {
    kind,
    reportId,
    instrumentId,
    asOf,
    marketScope,
    newsContext,
    marketStage,
    origin,
    indexId,
    indexPeriod,
  } = rebased ?? {
    kind: launchKind,
    reportId: launchReportId,
    instrumentId: launchInstrumentId,
    asOf: launchAsOf,
    marketScope: launchScope,
    marketStage: launchStage,
    origin: launchOrigin,
    indexId: launchIndex,
    indexPeriod: launchPeriod,
    newsContext: launchNews,
  };
  const providers = useApi<{ items: AIProvider[]; usage?: { day: string } }>(
    "/ai/providers",
  );
  const [providerId, setProviderId] = useState("");
  const [sessionId, setSessionId] = useState(() =>
    typeof window !== "undefined"
      ? readChatLocation(window.location.hash, {
          kind,
          pageRoute,
          pageLaunchId,
          instrumentId,
          reportId,
          asOf,
        })
      : "",
  );
  const [taskId, setTaskId] = useState("");
  const [continuationId, setContinuationId] = useState("");
  // Only null denotes the suggested continuation. User input is always a
  // string, even if the user wrote exactly the same words as the suggestion.
  const [draft, setText] = useState<string | null>(() =>
    sessionId ? "" : initialQuestion || "",
  );
  const text = draft ?? (continuationId ? continuationDraft : "");
  const characterCount = Array.from(text).length;
  const overLimit = characterCount > 2000;
  const lengthIssue = overLimit
    ? `超过 2,000 字上限 ${characterCount - 2000} 字，原文已保留。请缩短后发送。`
    : "";
  const [newsDraft, setNewsDraft] = useState(() =>
    sessionId ? undefined : newsContext,
  );
  const [marketScopeDraft, setMarketScopeDraft] = useState(() =>
    sessionId || newsContext || kind !== "market" || !asOf
      ? undefined
      : marketScope,
  );
  const [forecastTargets, setForecastTargets] = useState(false);
  const [forecastStats, setForecastStats] = useState(false);
  const reviewForecast = forecastTargets && forecastStats;
  const forecastInputs = [
    {
      key: "targets",
      title: "带入正式收盘榜中最多 3 条符合条件的判断",
      checked: forecastTargets,
      set: setForecastTargets,
    },
    {
      key: "stats",
      title: "带入同一服务和模型近 60 个收盘日的已核匿名汇总",
      checked: forecastStats,
      set: setForecastStats,
    },
  ];
  function clearForecast() {
    setForecastTargets(false);
    setForecastStats(false);
  }
  const partialForecast =
    !reviewForecast && forecastInputs.some((item) => item.checked);
  const reviewOpening =
    !sessionId &&
    kind === "market" &&
    marketScope === "full_review" &&
    marketScopeDraft === "full_review" &&
    !!asOf &&
    !instrumentId &&
    !reportId &&
    !newsContext &&
    !newsDraft;
  const budgetDay = providers.data?.usage?.day;
  const offerForecast = reviewOpening && asOf === budgetDay;
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState<AIDraftAttachment[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const [historyFiles, setHistoryFiles] = useState<HistoryFileRef[]>([]);
  const [localOnly, setLocalOnly] = useState(false);
  const [preview, setPreview] = useState<MaterialPreview>();
  const [previewError, setPreviewError] = useState("");
  const [checking, setChecking] = useState(false);
  const previewSerial = useRef(0);
  const [busyDraft, setBusyDraft] = useState(false);
  const [cursor, setCursor] = useState("");
  const [historyCache, setHistoryRows] = useState<AISession[]>([]);
  const [historyView, setHistoryView] = useState<HistoryView>("all");
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyKind, setHistoryKind] = useState<AIKind | "">("");
  const [deleting, setDeleting] = useState<AISession | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const deletePending = useRef(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const historySearch = useRef<HTMLInputElement>(null);
  function focusHistory() {
    setReading(false);
    setHistoryOpen(true);
    requestAnimationFrame(() => historySearch.current?.focus());
  }
  function closeHistoryOnEscape(event: React.KeyboardEvent<HTMLElement>) {
    if (
      !historyOpen ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      (event.target as HTMLElement).closest('[role="dialog"]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setHistoryOpen(false);
    requestAnimationFrame(() =>
      historyToggle.current?.focus({ preventScroll: true }),
    );
  }
  const [optimistic, setOptimistic] = useState<AIMessage | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const detail = useApi<{
    session: AISession;
    messages: AIMessage[];
    active_task_id: string | null;
    config_matches: boolean;
    message_limit?: number;
    material_options?: MaterialOptions;
  }>(sessionId ? `/ai/sessions/${encodeURIComponent(sessionId)}` : null);
  const historyParams = new URLSearchParams({
    limit: "50",
    ...(!allHistory ? { kind } : historyKind ? { kind: historyKind } : {}),
    ...(!allHistory && kind === "stock" && instrumentId
      ? { instrument_id: instrumentId }
      : {}),
    ...(!allHistory && kind === "market" && asOf ? { as_of: asOf } : {}),
    ...(cursor ? { cursor } : {}),
  });
  const history = useApi<{ items: AISession[]; next_cursor?: string }>(
    `/ai/sessions?${historyParams}`,
  );
  const statuses = useApi<{ items: AIHistoryStatus[] }>(
    active ? "/ai/sessions/status" : null,
  );
  const sessionMissing = detail.errorStatus === 404;
  const stored = sessionMissing ? [] : detail.data?.messages || [];
  const archived = taskId
    ? stored.find(
        (message) =>
          message.task_id === taskId &&
          (message.role === "assistant" || message.task_state),
      )
    : undefined;
  const task = useAITask(archived ? "" : taskId);
  const live = useAIStream(archived ? "" : taskId, sessionId, task.pending);
  const serverTask = detail.data?.active_task_id;
  const terminal = archived
    ? archived.task_state || archived.state
    : terminalTask(task.data?.state)
      ? task.data!.state
      : live.finished
        ? live.terminalState
        : "";
  const waitingForArchive = !!taskId && !!terminal && !archived;
  const pending =
    submitting ||
    (!!taskId && !archived) ||
    (!!serverTask && serverTask !== taskId);
  const serverRows = statuses.data?.items || [];
  const confirmedState = serverRows.find(
    (r) => r.session_id === sessionId && r.latest_task_id === taskId,
  )?.latest_state;
  const currentState =
    terminal ||
    advanceTask(
      advanceTask(
        task.data?.task_id === taskId ? task.data?.state : undefined,
        confirmedState,
      ),
      live.phase,
    );
  const phaseLabel = waitingForArchive
    ? "核对归档"
    : currentState === "queued"
      ? "排队等待"
      : currentState === "running"
        ? live.text
          ? "正在写回答"
          : live.tools?.some((t) => t.state === "running")
            ? "正在查资料"
            : live.tools?.length
              ? "正在整理资料"
              : "正在规划"
        : "";
  const progressText =
    currentState === "queued"
      ? "排队等待，尚未发送到模型"
      : terminalTask(currentState) && !archived
        ? "正在核对已保存回答…"
        : phaseLabel || live.status;
  const historyRows = historyProjection(historyCache, serverRows, {
    sessionId,
    taskId,
    state: currentState,
    stage: phaseLabel,
  });
  const filteredHistory = historyRows.filter(
    (item) =>
      historyMatch(item, historyView, historyQuery) ||
      !!(
        desk &&
        historyQuery.trim() &&
        historyMatch(
          { ...item, title: desk.title(item) },
          historyView,
          historyQuery,
        )
      ),
  );
  const anyActive =
    pending ||
    historyRows.some((r) => activeTask(r.latest_state)) ||
    serverRows.some((r) => activeTask(r.latest_state));
  const searchingHistory = !!(historyView !== "all" || historyQuery.trim());
  const scanningHistory =
    searchingHistory && !!history.data?.next_cursor && !history.error;
  const provider = providers.data?.items.find(
    (item) => item.provider_id === providerId,
  );
  const session = sessionMissing ? undefined : detail.data?.session;
  const originContext: AILaunchContext =
    questions && session
      ? questionAnchor(questions.launch, session)
      : {
          kind,
          instrumentId,
          asOf,
          reportId,
          marketStage,
          marketScope: marketScopeDraft,
          newsContext: newsDraft,
          indexId,
          indexPeriod,
          origin,
        };
  if (session?.context?.use_latest) {
    const executed = stored.find(
      (m) =>
        m.role === "assistant" && m.source_context?.page_anchor?.use_latest,
    );
    originContext.asOf =
      executed?.source_context?.page_anchor?.as_of || originContext.asOf;
  }
  const messageLimit = detail.data?.message_limit ?? 40;
  const atCapacity = !!session && !pending && stored.length + 2 > messageLimit;
  // Another tab can use the last two slots after a continuation was prepared.
  // Retire that selection without moving focus or erasing the user's draft.
  useLayoutEffect(() => {
    if (atCapacity && continuationId) setContinuationId("");
  }, [atCapacity, continuationId]);
  const last = stored.at(-1);
  const continuation =
    last?.can_continue && last.message_id === continuationId ? last : undefined;
  const materials = detail.data?.material_options;
  const lastMessageId = materials?.last_message_id || last?.message_id;
  const stageBound = !!(sessionId
    ? session?.context?.market_stage
    : marketStage);
  const canSearch =
    provider?.capabilities?.native_search === true &&
    !stageBound &&
    !continuationId;
  const sourceLabel = !provider
    ? "尚未选择服务"
    : !provider.capabilities?.native_search
      ? "当前模型不支持网络检索"
      : stageBound
        ? "时点回放仅查站内"
        : continuationId
          ? "续答仅查站内"
          : localOnly
            ? "本轮仅查站内"
            : "可按授权检索受限网站";
  const completedTask = useRef("");
  const submitGuard = useRef(false);
  const mounted = useRef(true);
  const viewGeneration = useRef(0);
  const currentTaskId = useRef(taskId);
  currentTaskId.current = taskId;
  const isCurrentView = (generation: number) =>
    mounted.current && generation === viewGeneration.current;
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(() => pendingSubmission());
  const [recovered, setRecovered] = useState<SubmissionResult>();
  const [lookupState, setLookupState] = useState<
    "idle" | "checking" | "absent" | "error" | "found"
  >("idle");
  const [storageNeeded, setStorageNeeded] = useState(false);
  const retryKey = useRef("");
  const lookupSerial = useRef(0);
  const lastDraft = useRef<
    { text: string; files: AIDraftAttachment[] } | undefined
  >(undefined);
  async function lookup(key = unconfirmed) {
    if (!key) return;
    const serial = ++lookupSerial.current;
    setLookupState("checking");
    try {
      const result = await aiWrite<{ found: boolean }>("/submissions/lookup", {
        request_key: key,
      });
      if (!mounted.current || serial !== lookupSerial.current) return;
      if (result?.found === false) {
        setLookupState("absent");
        return;
      }
      if (!result?.found || !validSubmission(result)) throw new Error();
      setRecovered(result);
      setLookupState("found");
      reloadHistory();
    } catch {
      if (mounted.current && serial === lookupSerial.current)
        setLookupState("error");
    }
  }
  useEffect(() => {
    if (!active || !unconfirmed) return;
    void lookup(unconfirmed);
    return () => {
      lookupSerial.current++;
    };
  }, [active, unconfirmed]);
  function releaseLookup(reuse = false) {
    lookupSerial.current++;
    clearSubmission(unconfirmed);
    if (reuse) retryKey.current = unconfirmed;
    setUnconfirmed("");
    setRecovered(undefined);
    setLookupState("idle");
    setStorageNeeded(false);
  }
  function resumeTask() {
    if (!recovered) return;
    const proceed = () => {
      releaseLookup();
      viewGeneration.current++;
      resetReading();
      setTaskId(recovered.task_id);
      setSessionId(recovered.session_id);
      setText("");
      clearAttachments();
      setNewsDraft(undefined);
      setMarketScopeDraft(undefined);
      setContinuationId("");
      clearForecast();
      setError("");
      setStopping(false);
      setBusyDraft(false);
      setOptimistic(null);
      setHistoryOpen(false);
      attempt.current = null;
      lastDraft.current = undefined;
      detail.reload();
      reloadHistory();
      providers.reload();
    };
    const unchanged =
      lastDraft.current &&
      lastDraft.current.text === text &&
      lastDraft.current.files === attachments;
    if (!unchanged && questions && (text.trim() || attachments.length))
      questions.guard(proceed);
    else proceed();
  }
  const inputRef = useRef<HTMLTextAreaElement>(null);
  function startReading() {
    setReading(true);
    requestAnimationFrame(() =>
      messagesRef.current?.focus({ preventScroll: true }),
    );
  }
  function restoreEditor() {
    setReading(false);
    setHistoryOpen(false);
    requestAnimationFrame(() =>
      inputRef.current?.focus({ preventScroll: true }),
    );
  }
  useEffect(() => {
    if (questions?.initial == null) return;
    const frame = requestAnimationFrame(() => {
      const editor = inputRef.current;
      if (editor?.getClientRects().length && !editor.disabled)
        editor.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [questions?.initial]);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileGeneration = useRef(0);
  const fileReadGuard = useRef(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const follow = useAIChatFollow(messagesRef, active, sessionId);
  const followingTask = useRef("");
  const scrolledMessage = useRef("");
  const scrolledSession = useRef("");
  const scrolledAnswerTask = useRef("");
  const readingPositions = useRef(
    new Map<string, { top: number; following: boolean }>(),
  );
  const resumeReading = useRef("");
  const partialClock = useRef({ taskId: "", at: 0 });
  if (partialClock.current.taskId !== taskId)
    partialClock.current = { taskId, at: Date.now() };
  const binding = `${providerId}:${provider?.model || ""}:${provider?.config_revision || ""}:${sessionId}`;
  function rememberReading() {
    const box = messagesRef.current;
    // Clearing the previous children can fire a scroll while the selected
    // conversation is still loading. It is not a new reading position.
    if (
      !sessionId ||
      !box?.clientHeight ||
      !box.childElementCount ||
      resumeReading.current === sessionId
    )
      return;
    follow.capture();
    readingPositions.current.set(sessionId, {
      top: box.scrollTop,
      following: follow.following.current,
    });
    if (readingPositions.current.size > 100)
      readingPositions.current.delete(
        readingPositions.current.keys().next().value!,
      );
  }
  useEffect(() => {
    if (!active || !sessionId) return;
    // A route can hide the pane before the browser delivers its queued scroll
    // event. Capture the visible position before navigation handles the event.
    window.addEventListener("hashchange", rememberReading, true);
    window.addEventListener("workbench-before-route", rememberReading);
    document.addEventListener("pointerdown", rememberReading, true);
    document.addEventListener("keydown", rememberReading, true);
    document.addEventListener("visibilitychange", rememberReading, true);
    return () => {
      window.removeEventListener("hashchange", rememberReading, true);
      window.removeEventListener("workbench-before-route", rememberReading);
      document.removeEventListener("pointerdown", rememberReading, true);
      document.removeEventListener("keydown", rememberReading, true);
      document.removeEventListener("visibilitychange", rememberReading, true);
    };
  }, [active, sessionId]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    attempt.current = null;
  }, [binding]);
  useLayoutEffect(() => {
    setHistoryFiles([]);
  }, [binding, onlyCurrent, continuationId, lastMessageId]);
  useLayoutEffect(() => {
    setOnlyCurrent(false);
  }, [sessionId, continuationId]);
  useLayoutEffect(() => {
    previewSerial.current++;
    setChecking(false);
    setPreview(undefined);
    setPreviewError("");
  }, [
    binding,
    text,
    historyFiles,
    onlyCurrent,
    localOnly,
    continuationId,
    attachments,
    lastMessageId,
    reviewForecast,
    newsDraft,
    marketScopeDraft,
    asOf,
  ]);
  useEffect(() => {
    if (!active) return;
    const location = chatLocation(
      window.location.hash,
      {
        kind: session?.kind || kind,
        pageRoute,
        pageLaunchId,
        resolvedSession: !!session,
        hasMarketScopeDraft: !!marketScopeDraft,
        hasNewsDraft: !!newsDraft,
        instrumentId: session ? session.instrument_id : instrumentId,
        reportId: session ? session.report_id : reportId,
        asOf: session ? session.as_of : asOf,
      },
      sessionId,
    );
    const hash = window.location.hash;
    const launchInUrl = new URLSearchParams(hash.split("?")[1]).get(
      "ai_launch",
    );
    if (
      pageRoute === "ai" &&
      (hash.split("?")[0] !== "#ai" ||
        (launchInUrl && launchInUrl !== pageLaunchId))
    )
      return;
    const next =
      rebased && !sessionId && pageRoute === "ai"
        ? aiLaunchLocation(
            {
              ...rebased,
              marketScope: marketScopeDraft,
              newsContext: newsDraft,
            },
            pageLaunchId,
          )
        : location;
    if (next !== hash)
      window.history.replaceState(window.history.state, "", next);
    if (questions?.current.current) questions.current.current.hash = next;
  }, [
    active,
    sessionId,
    kind,
    instrumentId,
    reportId,
    asOf,
    marketScopeDraft,
    newsDraft,
    pageRoute,
    pageLaunchId,
    rebased,
    session?.instrument_id,
    session?.kind,
    session?.report_id,
    session?.as_of,
    !!session,
  ]);
  useEffect(() => {
    if (session?.provider_id) setProviderId(session.provider_id);
  }, [session?.session_id]);
  useEffect(() => {
    onBusyChange?.(pending);
  }, [pending, onBusyChange]);
  useEffect(() => {
    if (providerId || sessionId || !providers.data) return;
    const preferred =
      providers.data.items.find(canGenerate) ||
      providers.data.items.find((item) => item.configured);
    if (preferred) setProviderId(preferred.provider_id);
  }, [providerId, sessionId, providers.data]);
  useEffect(() => {
    if (!history.data) return;
    setHistoryRows((old) => {
      const rows = cursor ? [...old] : [];
      for (const item of history.data!.items) {
        const index = rows.findIndex(
          (entry) => entry.session_id === item.session_id,
        );
        if (index >= 0) rows[index] = item;
        else rows.push(item);
      }
      return rows;
    });
  }, [history.data, cursor]);
  function reloadHistory() {
    setCursor("");
    history.reload();
  }
  useEffect(() => {
    if (
      !active ||
      history.loading ||
      !scanningHistory ||
      cursor === history.data?.next_cursor
    )
      return;
    setCursor(history.data!.next_cursor!);
  }, [
    active,
    history.loading,
    scanningHistory,
    cursor,
    history.data?.next_cursor,
  ]);
  useEffect(() => {
    if (!active || statuses.loading) return;
    const timer = setTimeout(
      statuses.reload,
      statuses.error ? 6000 : anyActive ? 1200 : 20000,
    );
    return () => clearTimeout(timer);
  }, [
    active,
    anyActive,
    statuses.data,
    statuses.loading,
    statuses.error,
    statuses.reload,
  ]);
  useEffect(() => {
    if (!active || !statuses.data || statuses.error) return;
    const snapshot = new Map(serverRows.map((r) => [r.session_id, r]));
    if (
      historyCache.some((row) => {
        const r = snapshot.get(row.session_id);
        return (
          !r ||
          (r.updated_at_ms >= row.updated_at_ms &&
            (r.latest_task_id !== row.latest_task_id ||
              r.keep !== row.keep ||
              (r.updated_at_ms > row.updated_at_ms &&
                terminalTask(r.latest_state))))
        );
      }) ||
      (!historyKind &&
        allHistory &&
        serverRows.some(
          (r) =>
            activeTask(r.latest_state) &&
            !historyCache.some((row) => row.session_id === r.session_id),
        ))
    )
      reloadHistory();
    const current = snapshot.get(sessionId);
    if (
      sessionId &&
      !submitting &&
      !detail.loading &&
      (!current ||
        current.latest_task_id !== session?.latest_task_id ||
        (terminalTask(current.latest_state) &&
          activeTask(session?.latest_state)))
    )
      detail.reload();
  }, [statuses.data]);
  const onTabChange = useRef<(change: AIChange) => void>(null!);
  onTabChange.current = (change) => {
    if (change.scope === "providers") {
      providers.reload();
      if (sessionId) detail.reload();
    } else if (change.scope === "session") {
      reloadHistory();
      if (change.id === sessionId) detail.reload();
      if (change.usageChanged) providers.reload();
    } else if (change.id === taskId) {
      task.reload();
    }
  };
  // Retained pages mark changed reads stale while hidden. useApi waits until
  // the page is active before making the corresponding requests.
  useEffect(
    () => subscribeAIChanges((change) => onTabChange.current(change)),
    [],
  );
  const verifying = providers.data?.items.some(
    (item) => item.verification?.state === "verifying",
  );
  useEffect(() => {
    if (!active || !verifying || providers.loading || providers.error) return;
    const timer = setTimeout(providers.reload, 2000);
    return () => clearTimeout(timer);
  }, [active, verifying, providers.loading, providers.error, providers.reload]);
  function reloadAnswer() {
    if (sessionId) detail.reload();
    if (taskId && !archived) task.reload();
    if (task.pending && !live.finished) live.reconnect();
    reloadHistory();
  }
  const wasActive = useRef(active);
  useEffect(() => {
    const returned = !wasActive.current && active;
    wasActive.current = active;
    if (!active || !sessionId) return;
    // Retained pages normally reuse their data briefly. A different tab or
    // the worker can finish this conversation while it is hidden.
    const refresh = () => {
      if (document.visibilityState !== "hidden") {
        detail.reload();
        statuses.reload();
      }
    };
    if (returned) refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [active, sessionId, detail.reload]);
  useEffect(() => {
    if (!taskId || !terminal || completedTask.current === taskId) return;
    completedTask.current = taskId;
    setStopping(false);
    if (!archived) detail.reload();
    reloadHistory();
    providers.reload();
    if (sessionId)
      publishAIChange({ scope: "session", id: sessionId, usageChanged: true });
  }, [taskId, sessionId, terminal, archived, detail.reload, providers.reload]);
  useEffect(() => {
    if (
      !session ||
      submitting ||
      !serverTask ||
      serverTask === taskId ||
      (taskId && !archived)
    )
      return;
    setTaskId(serverTask);
    setStopping(false);
    setError("");
  }, [session, submitting, serverTask, taskId, archived]);
  useEffect(() => {
    if (!sessionId || !sessionMissing) return;
    newSession(true);
    setError("这段对话已删除或到期，已保留输入，可开始新对话。");
    reloadHistory();
  }, [sessionId, sessionMissing]);
  useEffect(() => {
    if (
      optimistic?.task_id &&
      detail.data?.messages.some(
        (message) =>
          message.role === "user" && message.task_id === optimistic.task_id,
      )
    )
      setOptimistic(null);
  }, [detail.data, optimistic]);
  function resetReading() {
    setReading(false);
    follow.reset();
    followingTask.current = "";
    completedTask.current = "";
    resumeReading.current = "";
    scrolledMessage.current = "";
    scrolledSession.current = "";
    scrolledAnswerTask.current = "";
  }
  function clearAttachments() {
    fileGeneration.current += 1;
    setAttachments([]);
    setAttachmentError("");
  }
  function removeAttachment(id: string, trigger: HTMLButtonElement) {
    if (pending || readingFiles || submitting) return;
    // Removing another file must not acknowledge a failed or partial selection.
    setAttachments((items) => items.filter((item) => item.id !== id));
    const dialog = trigger.closest('[role="dialog"]');
    if (!dialog) {
      restoreEditor();
      return;
    }
    // Keep keyboard focus inside the open dialog when its current button goes away.
    const buttons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("button[data-remove-file]"),
    );
    const index = buttons.indexOf(trigger);
    (
      buttons[index + 1] ??
      buttons[index - 1] ??
      dialog.querySelector<HTMLButtonElement>("[data-return-to-editor]")
    )?.focus();
  }
  async function addFiles(files: File[]) {
    if (!files.length || pending || fileReadGuard.current) return;
    fileReadGuard.current = true;
    const generation = fileGeneration.current;
    setReadingFiles(true);
    setAttachmentError("");
    try {
      const { added, duplicates } = await readAttachmentFiles(
        files,
        attachments,
        provider,
      );
      if (mounted.current && generation === fileGeneration.current) {
        if (added.length) setAttachments((old) => [...old, ...added]);
        setAttachmentError(duplicates.join(" "));
      }
    } catch (e: any) {
      if (mounted.current && generation === fileGeneration.current)
        setAttachmentError(
          (e.message || "未能读取附件。") + " 本次选择的文件未加入。",
        );
    } finally {
      fileReadGuard.current = false;
      if (mounted.current) setReadingFiles(false);
    }
  }
  function newSession(keepDraft = false) {
    if (session && keepDraft) {
      const context: AILaunchContext = questions
        ? originContext
        : {
            kind: session.kind,
            instrumentId: session.instrument_id,
            asOf: session.as_of,
            reportId: session.report_id,
          };
      rebase(context);
      setNewsDraft(context.newsContext);
      setMarketScopeDraft(context.marketScope);
    } else if (!keepDraft && allHistory) rebase({ kind: "market" });
    viewGeneration.current += 1;
    resetReading();
    setHistoryOpen(false);
    setSessionId("");
    setTaskId("");
    setContinuationId("");
    clearForecast();
    if (!keepDraft) {
      setText("");
      setMarketScopeDraft(undefined);
      setNewsDraft(undefined);
      clearAttachments();
    }
    setError("");
    setBusyDraft(false);
    setOptimistic(null);
    setStopping(false);
    setDeleting(null);
    attempt.current = null;
  }
  const matches =
    !session || sessionMatches(session, provider, detail.data?.config_matches);
  const allowed =
    !unconfirmed &&
    canGenerate(provider) &&
    matches &&
    !atCapacity &&
    (!continuationId || !!continuation) &&
    !providers.loading &&
    !providers.error &&
    !detail.error;
  // Consent belongs to exactly this draft, model revision and observation date.
  useLayoutEffect(() => {
    clearForecast();
  }, [
    offerForecast,
    allowed,
    binding,
    asOf,
    pageLaunchId,
    initialQuestion,
    text,
    attachments,
    localOnly,
  ]);
  const modelGuide =
    !pending && !providers.error && providers.data
      ? aiModelSetupGuide(providers.data.items, provider)
      : null;
  const modelPlaceholder = providers.error
    ? "模型状态读取失败"
    : !providers.data
      ? "正在读取模型…"
      : providers.data.items.some((item) => item.configured)
        ? "请选择模型"
        : "暂无已配置模型";
  const chosenFiles = (materials?.files || []).filter((f) =>
    historyFiles.some(
      (h) =>
        h.message_id === f.message_id && h.attachment_id === f.attachment_id,
    ),
  );
  const attachmentProblem = attachmentIssue(
    [
      ...attachments,
      ...chosenFiles.map((f) => ({
        size: f.size,
        input: { media_type: f.media_type },
      })),
    ],
    provider,
  );
  const feedbackRef = useRef<HTMLDivElement>(null);
  // File feedback may arrive when a long options panel was scrolled to its end.
  useLayoutEffect(() => {
    if (feedbackRef.current) feedbackRef.current.scrollTop = 0;
  }, [attachments, attachmentError, attachmentProblem, overLimit]);
  function prepareContinuation(message: AIMessage) {
    if (
      pending ||
      !allowed ||
      readingFiles ||
      !message.can_continue ||
      last?.message_id !== message.message_id ||
      !session
    )
      return;
    setContinuationId(message.message_id);
    if (!text.trim()) setText(null);
    setError("");
    restoreEditor();
  }
  function cancelContinuation() {
    if (submitting) return;
    setContinuationId("");
    restoreEditor();
  }
  const canSubmit = !!(
    allowed &&
    !pending &&
    !readingFiles &&
    !attachmentError &&
    !attachmentProblem &&
    !overLimit &&
    !checking &&
    (text.trim() || attachments.length || historyFiles.length) &&
    (!sessionId || session)
  );
  function preparedPayload() {
    const common = {
      text: text.trim() || "请结合附件分析相关股票或盘面。",
      expected_config_revision: provider!.config_revision,
      expected_model: provider!.model,
      ...(canSearch && localOnly ? { local_sources_only: true } : {}),
      ...(attachments.length
        ? { attachments: attachments.map((item) => item.input) }
        : {}),
    };
    if (sessionId)
      return {
        ...common,
        ...(lastMessageId ? { expected_last_message_id: lastMessageId } : {}),
        ...(continuation
          ? { continue_from_message_id: continuation.message_id }
          : onlyCurrent
            ? { only_current: true }
            : historyFiles.length
              ? { history_files: historyFiles }
              : {}),
      };
    return {
      ...common,
      kind,
      provider_id: providerId,
      ...(reportId ? { report_id: reportId } : {}),
      ...(instrumentId ? { instrument_id: instrumentId } : {}),
      ...(asOf ? { as_of: asOf } : {}),
      ...(marketScopeDraft ? { market_scope: marketScopeDraft } : {}),
      ...(marketStage ? { market_stage: marketStage } : {}),
      ...(indexId && indexPeriod
        ? { index_id: indexId, index_period: indexPeriod }
        : {}),
      ...(origin ? { origin } : {}),
      ...(offerForecast && reviewForecast ? { review_forecast: true } : {}),
      ...(newsDraft ? { news_context: newsDraft } : {}),
    };
  }
  async function previewMaterials() {
    if (!canSubmit || submitGuard.current) return;
    const serial = ++previewSerial.current;
    setPreview(undefined);
    setPreviewError("");
    setChecking(true);
    try {
      const result = await aiWrite<MaterialPreview>(
        sessionId ? `/sessions/${sessionId}/materials` : "/materials",
        preparedPayload(),
      );
      if (mounted.current && serial === previewSerial.current)
        setPreview(result);
    } catch (error: any) {
      if (mounted.current && serial === previewSerial.current) {
        setPreviewError(error.message);
        if (error.reason === "history_changed") detail.reload();
        if (error.reason === "configuration_changed") providers.reload();
      }
    } finally {
      if (mounted.current && serial === previewSerial.current)
        setChecking(false);
    }
  }
  async function send() {
    if (submitGuard.current || !canSubmit) return;
    const payload = { ...preparedPayload(), consent: true };
    const question = payload.text;
    const signature = JSON.stringify({ path: sessionId, ...payload });
    // Generate the idempotency key before locking the editor or showing a
    // pending question. Failure here must not trigger a request or a reload.
    try {
      if (attempt.current?.signature !== signature)
        attempt.current = { signature, key: retryKey.current || requestKey() };
      retryKey.current = "";
    } catch (error) {
      setError((error as Error).message);
      return;
    }
    const generation = viewGeneration.current;
    submitGuard.current = true;
    const key = attempt.current.key;
    const storedKey = rememberSubmission(key);
    lastDraft.current = { text, files: attachments };
    setSubmitting(true);
    setError("");
    setBusyDraft(false);
    setStopping(false);
    follow.resume();
    const local: AIMessage = {
      message_id: `sending-${attempt.current.key}`,
      role: "user",
      text: question,
      state: "sending",
      created_at_ms: Date.now(),
      attachments: attachments.map((item) => ({
        attachment_id: item.id,
        name: item.input.name,
        media_type: item.input.media_type,
        size: item.size,
        kind: item.input.media_type.startsWith("image/") ? "image" : "text",
      })),
    };
    setOptimistic(local);
    try {
      const response = await aiWrite<{ session_id: string; task_id: string }>(
        sessionId ? `/sessions/${sessionId}/messages` : "/sessions",
        { ...payload, request_key: key },
      );
      if (!validSubmission(response)) throw new Error("受理回执不完整");
      if (!isCurrentView(generation)) return;
      clearSubmission(key);
      lastDraft.current = undefined;
      setOptimistic({
        ...local,
        task_id: response.task_id,
        state: "completed",
      });
      setHistoryFiles([]);
      setOnlyCurrent(false);
      setLocalOnly(false);
      setSessionId(response.session_id || sessionId);
      setTaskId(response.task_id);
      setContinuationId("");
      setText("");
      setMarketScopeDraft(undefined);
      setNewsDraft(undefined);
      clearAttachments();
      attempt.current = null;
      detail.reload();
      reloadHistory();
    } catch (e: any) {
      if (isCurrentView(generation)) {
        setOptimistic(null);
        if (
          !e.status ||
          e.status >= 500 ||
          e.status === 408 ||
          e.reason === "request_key_conflict"
        ) {
          setUnconfirmed(key);
          setStorageNeeded(!storedKey);
          return;
        }
        clearSubmission(key);
        lastDraft.current = undefined;
        if (e.reason === "session_busy") {
          setBusyDraft(true);
          detail.reload();
        } else if (e.reason === "forecast_unavailable") {
          clearForecast();
          setError(
            `${e.message}本次未入队，预测授权已关闭。可直接发送普通复盘。`,
          );
        } else {
          setError(e.message);
          if (sessionId) detail.reload();
          reloadHistory();
          providers.reload();
        }
      }
    } finally {
      submitGuard.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }
  async function stop() {
    if (!taskId || stopping || !task.pending || live.finished) return;
    const generation = viewGeneration.current;
    setStopping(true);
    try {
      await aiWrite(`/tasks/${taskId}/cancel`);
      if (isCurrentView(generation) && currentTaskId.current === taskId)
        task.reload();
    } catch (e: any) {
      if (isCurrentView(generation) && currentTaskId.current === taskId) {
        setError(e.message);
        setStopping(false);
      }
    }
  }
  async function keepSession(item: AISession) {
    const generation = viewGeneration.current;
    setHistoryBusy(true);
    setError("");
    try {
      await aiWrite(
        `/sessions/${item.session_id}`,
        { keep: !item.keep },
        "PATCH",
      );
      reloadHistory();
      if (isCurrentView(generation) && item.session_id === sessionId)
        detail.reload();
    } catch (e: any) {
      if (isCurrentView(generation)) setError(e.message);
    } finally {
      if (mounted.current) setHistoryBusy(false);
    }
  }
  function suggest(question: string) {
    if (!pending) {
      setText(text.trim() ? text + "\n" + question : question);
      restoreEditor();
    }
  }
  const displayed = [...stored];
  if (
    !sessionMissing &&
    optimistic &&
    !stored.some(
      (message) =>
        message.role === "user" &&
        optimistic.task_id &&
        message.task_id === optimistic.task_id,
    )
  )
    displayed.push(optimistic);
  const terminalReason =
    (task.data?.task_id === taskId && task.data.reason_code) ||
    live.terminalReason ||
    (terminal === "interrupted_manual_retry" ? terminal : "");
  const taskError =
    !archived && !live.text && failedTask(terminal)
      ? (terminalReason && aiReason(terminalReason)) || "回答未完成。"
      : "";
  if (!sessionMissing && live.text && !archived)
    displayed.push({
      message_id: `live-${taskId}`,
      task_id: taskId,
      role: "assistant",
      text: live.text,
      response_type: "agent_answer",
      partial: terminal === "cancelled" || failedTask(terminal),
      state:
        terminal === "cancelled" || failedTask(terminal)
          ? terminal
          : waitingForArchive
            ? "confirming"
            : "streaming",
      reason_code: terminalReason || undefined,
      created_at_ms: partialClock.current.at,
    });
  const latest = displayed.at(-1);
  function messageActions(message: AIMessage, preview = false) {
    const originalQuestion =
      message === last &&
      message.role === "assistant" &&
      message.partial &&
      !message.can_continue
        ? stored.find(
            (item) => item.role === "user" && item.task_id === message.task_id,
          )?.text
        : undefined;
    return {
      originalQuestion,
      onAsk: atCapacity ? undefined : suggest,
      onContinue: preview || atCapacity ? undefined : prepareContinuation,
      suggestionsDisabled:
        pending ||
        !allowed ||
        readingFiles ||
        !!continuationId ||
        (!message.can_continue && !!text.trim()),
    };
  }
  const lastKey = `${sessionId}:${latest?.message_id || ""}`;
  useEffect(() => {
    if (!active || !pending || !taskId || followingTask.current === taskId)
      return;
    followingTask.current = taskId;
    if (readingPositions.current.get(sessionId)?.following !== false)
      follow.resume();
  }, [active, pending, taskId, follow.resume]);
  useLayoutEffect(() => {
    if (!active) {
      resumeReading.current = sessionId;
      return;
    }
    if (resumeReading.current !== sessionId || !latest) return;
    const position = readingPositions.current.get(sessionId);
    if (
      serverTask &&
      position &&
      !position.following &&
      !live.text &&
      !terminal &&
      position.top >
        (messagesRef.current?.scrollHeight ?? 0) -
          (messagesRef.current?.clientHeight ?? 0)
    )
      return;
    resumeReading.current = "";
    if (position == null || !messagesRef.current) return;
    if (position.following) follow.resume();
    else {
      follow.reset();
      messagesRef.current.scrollTop = position.top;
      scrolledAnswerTask.current = latest.task_id || "";
    }
    scrolledMessage.current = lastKey;
    scrolledSession.current = sessionId;
    follow.schedule();
  }, [active, sessionId, lastKey, serverTask, terminal, live.text]);
  useEffect(() => {
    if (!active || !latest) return;
    if (scrolledMessage.current === lastKey) {
      follow.schedule();
      return;
    }
    const opening = scrolledSession.current !== sessionId;
    scrolledMessage.current = lastKey;
    scrolledSession.current = sessionId;
    const box = messagesRef.current;
    if (!box) return;
    // On the desk the opening question is compact. Show the first exchange as a pair.
    if (
      desk &&
      opening &&
      displayed.length <= 2 &&
      !follow.following.current &&
      box
    ) {
      box.scrollTop = 0;
      scrolledAnswerTask.current =
        latest.role === "assistant" ? latest.task_id || "" : "";
      return;
    }
    const target = opening
      ? [...displayed]
          .reverse()
          .find((message) => message.role === "assistant") || latest
      : latest;
    if (follow.following.current) {
      if (target.role === "assistant")
        scrolledAnswerTask.current = target.task_id || "";
      follow.schedule();
      return;
    }
    if (
      !opening &&
      target.role === "assistant" &&
      target.task_id &&
      scrolledAnswerTask.current === target.task_id
    )
      return;
    const article = Array.from(
      box.querySelectorAll<HTMLElement>("[data-message-id]"),
    ).find((item) => item.dataset.messageId === target.message_id);
    if (target.role === "assistant" && article) {
      scrolledAnswerTask.current = target.task_id || "";
      box.scrollTop = Math.max(
        0,
        article.getBoundingClientRect().top -
          box.getBoundingClientRect().top +
          box.scrollTop -
          10,
      );
    } else box.scrollTop = box.scrollHeight;
  }, [active, lastKey, scrollRequest, live.text, follow.schedule]);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || desk) return;
    const resize = () => {
      input.style.height = "0px";
      input.style.height = `${Math.min(144, Math.max(42, input.scrollHeight))}px`;
    };
    let width = input.clientWidth;
    let frame = 0;
    resize();
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(input);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text, active]);
  const suggestions = indexId
    ? [
        "对照最近的指数成交额和关键点位。",
        "哪些指标还没完成预热？",
        "当前周期是否完整？",
      ]
    : marketStage
      ? [
          "只用截至本档的证据，哪些方向出现变化？",
          "列出目标档和上一个已留存时段的差值与缺口。",
        ]
      : newsDraft
        ? ["按来源和时间梳理已知事实，区分推断。", "有什么重要信息尚待核实？"]
        : instrumentId && !reportId
          ? [
              "结合已有价量核对最近走势和风险。",
              "对照同日已核实的板块指数，缺档请说明。",
              "最近的日、周线信号有没有背离？",
            ]
          : asOf && kind === "market"
            ? [
                `请概括 ${asOf} 的已核实盘面数据。`,
                "主线判断有哪些反证？",
                "哪些结论受样本范围影响？",
              ]
            : allHistory && !instrumentId
              ? [
                  "今天市场表现怎么样？",
                  "帮我研究一下贵州茅台",
                  "市盈率高就一定贵吗？",
                ]
              : kind === "stock"
                ? [
                    "全面研究这家公司，看看主营、业绩、现金流、估值和风险。",
                    "这家公司的营收和利润变化，经营现金流跟得上吗？",
                    "近期走势怎么样？结合量价、涨停和板块看看。",
                  ]
                : [
                    "今天盘前竞价表现怎么样？",
                    "从竞价到午间，市场发生了什么变化？",
                    "当前哪些方向值得继续观察？",
                  ];
  function openHistory(item: AISession) {
    if (item.session_id === sessionId) {
      setHistoryOpen(false);
      return;
    }
    rememberReading();
    viewGeneration.current += 1;
    resetReading();
    resumeReading.current = item.session_id;
    setScrollRequest((value) => value + 1);
    setProviderId(item.provider_id);
    setSessionId(item.session_id);
    setTaskId("");
    setContinuationId("");
    setText("");
    setMarketScopeDraft(undefined);
    setNewsDraft(undefined);
    clearAttachments();
    setError("");
    setBusyDraft(false);
    setDeleting(null);
    setOptimistic(null);
    setStopping(false);
    setHistoryOpen(false);
  }
  async function removeHistory() {
    if (!deleting) return;
    if (historyBusy || deletePending.current) return;
    deletePending.current = true;
    setDeleteError("");
    const generation = viewGeneration.current;
    setHistoryBusy(true);
    try {
      await aiWrite(`/sessions/${deleting.session_id}`, undefined, "DELETE");
      questions?.forget?.(deleting.session_id);
      if (isCurrentView(generation)) {
        if (deleting.session_id === sessionId) newSession(true);
        setDeleting(null);
      }
      reloadHistory();
    } catch (e: any) {
      if (isCurrentView(generation)) {
        setDeleteError(e.message);
        if (e.reason === "session_busy") detail.reload();
      }
    } finally {
      deletePending.current = false;
      if (mounted.current) setHistoryBusy(false);
    }
  }
  return {
    rebased,
    marketStage,
    origin,
    indexId,
    indexPeriod,
    originContext,
    characterCount,
    overLimit,
    lengthIssue,
    canSubmit,
    materials,
    chosenFiles,
    onlyCurrent,
    setOnlyCurrent,
    historyFiles,
    setHistoryFiles,
    localOnly,
    setLocalOnly,
    canSearch,
    sourceLabel,
    checking,
    preview,
    previewError,
    previewMaterials,
    unconfirmed: !!unconfirmed,
    lookupState,
    recovered,
    lookup,
    resumeTask,
    storageNeeded,
    reuseSubmission: () => {
      attempt.current = null;
      releaseLookup(true);
    },
    skipSubmission: () => {
      attempt.current = null;
      lastDraft.current = undefined;
      releaseLookup();
    },
    kind,
    asOf,
    reportId,
    instrumentId,
    onConfigure,
    allHistory,
    active,
    providers,
    provider,
    providerId,
    setProviderId,
    sessionId,
    session,
    detail,
    historyOpen,
    setHistoryOpen,
    historyKind,
    setHistoryKind,
    history,
    historyRows,
    historySearch,
    historyToggle,
    closeHistoryOnEscape,
    focusHistory,
    filteredHistory,
    searchingHistory,
    scanningHistory,
    historyView,
    setHistoryView,
    historyQuery,
    setHistoryQuery,
    progressText,
    phaseLabel,
    currentState,
    statusError: statuses.error,
    setHistoryRows,
    reloadHistory,
    setCursor,
    keepSession,
    deleting,
    setDeleting,
    deleteError,
    setDeleteError,
    deletePending,
    historyBusy,
    submitting,
    newSession,
    openHistory,
    removeHistory,
    messagesRef,
    rememberReading,
    follow,
    displayed,
    messageActions,
    suggest,
    suggestions,
    optimistic,
    pending,
    waitingForArchive,
    reloadAnswer,
    messageLimit,
    atCapacity,
    continuationId,
    continuation,
    prepareContinuation,
    cancelContinuation,
    task,
    live,
    terminal,
    stopping,
    stop,
    send,
    allowed,
    modelGuide,
    modelPlaceholder,
    matches,
    taskError,
    error,
    busyDraft,
    text,
    setText,
    inputRef,
    reading,
    startReading,
    restoreEditor,
    feedbackRef,
    attachments,
    removeAttachment,
    attachmentProblem,
    attachmentError,
    setAttachmentError,
    readingFiles,
    fileRef,
    addFiles,
    budgetDay,
    reviewOpening,
    offerForecast,
    reviewForecast,
    forecastInputs,
    partialForecast,
    newsDraft,
    marketScopeDraft,
  };
}
export type AIWorkspaceModel = ReturnType<typeof useAIWorkspace>;
export default function AIWorkspace(props: AIWorkspaceProps) {
  const model = useAIWorkspace(props);
  const q = props.questions;
  useLayoutEffect(() => {
    if (!q || !model.active || props.desk || q.pending) return;
    const hash = window.location.hash;
    const saved = new URLSearchParams(hash.split("?")[1]).get("ai_launch");
    if (!hash.startsWith("#ai") || (saved && saved !== q.launch.launchId))
      return;
    q.current.current = {
      draft: { context: model.originContext, text: model.text },
      files: model.attachments.length,
      restoreEditor: model.restoreEditor,
      hash,
      busy: model.submitting || model.readingFiles,
    };
  });
  if (props.desk) return <DeskAI model={model} questions={props.desk} />;
  const {
    kind,
    asOf,
    instrumentId,
    onConfigure,
    allHistory,
    providers,
    provider,
    providerId,
    setProviderId,
    sessionId,
    session,
    detail,
    historyOpen,
    setHistoryOpen,
    historyKind,
    setHistoryKind,
    history,
    filteredHistory: historyRows,
    setHistoryRows,
    reloadHistory,
    setCursor,
    keepSession,
    deleting,
    setDeleting,
    deleteError,
    setDeleteError,
    deletePending,
    historyBusy,
    submitting,
    newSession,
    openHistory,
    removeHistory,
    messagesRef,
    rememberReading,
    follow,
    displayed,
    suggest,
    suggestions,
    optimistic,
    pending,
    task,
    live,
    terminal,
    stopping,
    stop,
    send,
    allowed,
    modelGuide,
    modelPlaceholder,
    matches,
    taskError,
    error,
    busyDraft,
    text,
    setText,
    inputRef,
    attachments,
    removeAttachment,
    attachmentProblem,
    attachmentError,
    setAttachmentError,
    readingFiles,
    fileRef,
    addFiles,
    budgetDay,
    reviewOpening,
    offerForecast,
    reviewForecast,
    forecastInputs,
    newsDraft,
    marketScopeDraft,
  } = model;
  const canRead =
    !!sessionId &&
    !pending &&
    !submitting &&
    displayed.some((item) => item.role === "assistant");
  const reading = canRead && model.reading;
  const hasOrigin =
    !!q &&
    (model.originContext.asOf || model.originContext.instrumentId) &&
    (!sessionId || model.session);
  return (
    <div
      className="ai-workspace ai-chat-workspace"
      data-reading={reading ? "" : undefined}
    >
      <aside
        className={`ai-chat-sidebar ${historyOpen ? "is-open" : ""}`}
        aria-label="历史对话"
        onKeyDown={model.closeHistoryOnEscape}
      >
        <div className="ai-sidebar-heading">
          <h3 title="对话在当前实例默认保存 30 天。标记保留后不自动清理。">
            历史对话
          </h3>
          <button
            className="ai-history-toggle"
            ref={model.historyToggle}
            type="button"
            aria-expanded={historyOpen}
            aria-controls="ai-history-list"
            title={q?.saved.length ? "历史对话与本页草稿" : "历史对话"}
            onClick={
              historyOpen ? () => setHistoryOpen(false) : model.focusHistory
            }
          >
            <History size={15} />
            {q?.saved.length ? "历史与草稿" : "历史对话"}
          </button>
          <button
            className="btn small ai-new-chat"
            type="button"
            disabled={submitting || (model.atCapacity && readingFiles)}
            title={model.atCapacity ? "保留输入并新建对话" : undefined}
            onClick={() =>
              model.atCapacity || !q ? newSession(model.atCapacity) : q.open()
            }
          >
            <PenSquare size={14} />
            新对话
          </button>
        </div>
        <div className="ai-history-panel" id="ai-history-list">
          {q && q.saved.length > 0 && (
            <details className="ai-classic-drafts">
              <summary>本页草稿 · {q.saved.length}</summary>
              {q.saved.map((d) => (
                <div key={d.id}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => q.open(d)}
                  >
                    {questionTitle(d.context)} ·{" "}
                    {Array.from(d.text).slice(0, 36).join("")}
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() => q.remove(d.id)}
                  >
                    移除
                  </button>
                </div>
              ))}
            </details>
          )}
          <div className="ai-history-controls">
            {allHistory && (
              <div
                className="ai-history-filters"
                role="group"
                aria-label="历史对话分类"
              >
                {[
                  { value: "", label: "全部" },
                  { value: "stock", label: "个股" },
                  { value: "market", label: "复盘" },
                ].map((item) => (
                  <button
                    className={historyKind === item.value ? "is-selected" : ""}
                    key={item.value}
                    type="button"
                    aria-pressed={historyKind === item.value}
                    onClick={() => {
                      setHistoryKind(item.value as AIKind | "");
                      setCursor("");
                      setHistoryRows([]);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            <button
              className="ai-icon-button"
              type="button"
              aria-label="刷新历史对话"
              title="刷新历史对话"
              disabled={history.loading}
              onClick={reloadHistory}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="ai-history-search-row">
            <input
              className="input"
              type="search"
              aria-label="搜索全部历史"
              ref={model.historySearch}
              placeholder="标题、日期、代码或模型"
              value={model.historyQuery}
              onChange={(e) => model.setHistoryQuery(e.target.value)}
            />
            <select
              className="select"
              aria-label="历史状态"
              value={model.historyView}
              onChange={(e) =>
                model.setHistoryView(e.target.value as HistoryView)
              }
            >
              <option value="all">全部状态</option>
              <option value="active">进行中</option>
              <option value="failed">未成功</option>
              <option value="kept">保留</option>
            </select>
          </div>
          <AIHistorySelection
            model={model}
            onReturn={() => {
              setHistoryOpen(false);
              requestAnimationFrame(() =>
                messagesRef.current?.focus({ preventScroll: true }),
              );
            }}
          />
          {model.statusError && <p role="status">状态同步中断，将自动重试。</p>}
          {model.scanningHistory && <p role="status">正在检索更早的对话…</p>}
          {history.error && (
            <ErrorBox message={history.error} retry={reloadHistory} />
          )}
          {history.loading && !historyRows.length && <Loading />}
          {!history.error &&
            !history.loading &&
            !model.scanningHistory &&
            !historyRows.length && (
              <p className="ai-history-empty">
                {model.searchingHistory
                  ? "没有匹配的历史对话"
                  : "还没有历史对话"}
              </p>
            )}
          <ul className="ai-history-list">
            {historyRows.map((item) => (
              <li
                className={item.session_id === sessionId ? "is-selected" : ""}
                key={item.session_id}
              >
                <button
                  className="ai-history-open"
                  aria-current={item.session_id === sessionId || undefined}
                  disabled={submitting || readingFiles}
                  onClick={() => {
                    const open = () => {
                      openHistory(item);
                      requestAnimationFrame(() =>
                        messagesRef.current?.focus({ preventScroll: true }),
                      );
                    };
                    if (q && item.session_id !== sessionId) q.guard(open);
                    else open();
                  }}
                >
                  <strong>{chatSessionTitle(item)}</strong>
                  <time title={dateTime(item.updated_at_ms)}>
                    {shortHistoryTime(item)} · 第{" "}
                    {item.round_count ||
                      Math.max(
                        1,
                        Math.ceil((item.message_count || 1) / 2),
                      )}{" "}
                    轮
                  </time>
                  <small>
                    {item.stageLabel || taskLabel(item.latest_state)}
                  </small>
                </button>
                <div className="ai-history-actions">
                  <button
                    className={`ai-icon-button ${item.keep ? "is-kept" : ""}`}
                    type="button"
                    aria-label={`${item.keep ? "取消保留" : "保留"} ${chatSessionTitle(item)}`}
                    title={item.keep ? "取消保留" : "保留对话"}
                    disabled={historyBusy}
                    onClick={() => keepSession(item)}
                  >
                    <Pin size={12} />
                  </button>
                  <button
                    className="ai-icon-button"
                    type="button"
                    aria-label={`删除 ${chatSessionTitle(item)} 会话`}
                    title="删除对话"
                    disabled={
                      historyBusy || (pending && item.session_id === sessionId)
                    }
                    onClick={() => {
                      setDeleteError("");
                      setDeleting(item);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {history.data?.next_cursor && !model.scanningHistory && (
            <button
              className="link ai-more-history"
              disabled={history.loading}
              onClick={() => setCursor(history.data!.next_cursor!)}
            >
              更早的对话
            </button>
          )}
        </div>
      </aside>
      <section
        className="ai-conversation"
        aria-label={kind === "stock" ? "个股研究 AI 对话" : "盘面 AI 对话"}
      >
        {(hasOrigin || canRead) && (
          <div className="ai-classic-origin">
            {hasOrigin && (
              <span title={questionTitle(model.originContext)}>
                {questionTitle(model.originContext)} ·{" "}
                {model.originContext.asOf || "最近已发布"}
              </span>
            )}
            {canRead && (
              <button
                type="button"
                className="link"
                aria-pressed={reading}
                onClick={reading ? model.restoreEditor : model.startReading}
              >
                {reading ? "退出专注阅读" : "专注阅读"}
              </button>
            )}
            {hasOrigin && (
              <a className="link" href={questionSource(model.originContext)}>
                返回原位置
              </a>
            )}
          </div>
        )}
        {providers.error && (
          <ErrorBox message={providers.error} retry={providers.reload} />
        )}
        {detail.error && !model.waitingForArchive && (
          <ErrorBox message={detail.error} retry={detail.reload} />
        )}
        {sessionId && detail.loading && !detail.data && <Loading />}
        <div className="ai-chat-scroll-area">
          <div
            className="ai-chat-messages"
            ref={messagesRef}
            tabIndex={0}
            aria-label="对话消息"
            onScroll={rememberReading}
            onWheel={follow.onWheel}
            onTouchStart={follow.onTouchStart}
            onTouchMove={follow.onTouchMove}
            onKeyDown={follow.onKeyDown}
            onPointerDown={follow.onPointerDown}
          >
            {displayed.map((message) => (
              <AIMessageView
                key={message.message_id}
                message={message}
                context={message.source_context || session?.context || {}}
                {...model.messageActions(message)}
              />
            ))}
            {!sessionId && !optimistic && (
              <div className="ai-chat-welcome">
                <div className="ai-welcome-icon" aria-hidden="true">
                  <Sparkles size={25} />
                </div>
                <h3>
                  {allHistory && !instrumentId
                    ? "今天想研究什么？"
                    : kind === "stock"
                      ? instrumentId
                        ? "想了解这家公司的哪一点？"
                        : "想研究哪家公司？"
                      : "想了解市场的哪一点？"}
                </h3>
                <p>
                  {kind === "stock" && instrumentId
                    ? "可以研究主营、财报、行业与估值，也可以从一个问题聊起。"
                    : "股票研究、行情复盘，直接问就好。"}
                </p>
                <div className="ai-suggestions" aria-label="可以这样问">
                  {suggestions.map((question) => (
                    <button
                      type="button"
                      key={question}
                      onClick={() => suggest(question)}
                    >
                      {question}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* Keep the scroll viewport stable while a pointer reaches the last message. */}
          {displayed.length > 0 && (
            <button
              type="button"
              className="ai-scroll-latest"
              aria-label="回到最新"
              aria-hidden={!follow.showLatest}
              disabled={!follow.showLatest}
              onClick={follow.resume}
            >
              <ArrowDown size={14} aria-hidden="true" />
              回到最新
            </button>
          )}
        </div>
        <div className="ai-chat-status" role="status">
          {model.waitingForArchive
            ? detail.error
              ? "读取对话记录失败，暂未确认全文。"
              : "正在核对已保存回答，暂未确认全文。"
            : stopping
              ? "正在停止…"
              : pending
                ? live.error || model.progressText
                : terminal === "cancelled"
                  ? "已停止，回答尚未完成"
                  : ""}
          {pending && !!live.tools?.length && <AIToolProgress model={model} />}
          {pending && (model.waitingForArchive || live.error || task.error) && (
            <button className="link" type="button" onClick={model.reloadAnswer}>
              重新读取
            </button>
          )}
        </div>
        <form
          className="ai-composer"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files"))
              event.preventDefault();
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length) {
              event.preventDefault();
              void addFiles(Array.from(event.dataTransfer.files));
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <div className="ai-composer-top">
            <AIComposerNotice model={model} />
            <div className="ai-classic-scope">
              <AIMaterials model={model} />
              {attachments.length === 1 && (
                <button
                  type="button"
                  className="ai-quick-remove"
                  aria-label={`移除 ${attachments[0].input.name}`}
                  title={`移除 ${attachments[0].input.name}`}
                  disabled={pending || readingFiles || submitting}
                  onClick={(event) =>
                    removeAttachment(attachments[0].id, event.currentTarget)
                  }
                >
                  <X size={17} aria-hidden="true" />
                </button>
              )}
            </div>
            {modelGuide && (
              <div className="ai-model-setup">
                <SlidersHorizontal size={19} aria-hidden="true" />
                <div className="ai-model-setup-copy" role="status">
                  <strong>{modelGuide.title}</strong>
                  <p>{modelGuide.description}</p>
                </div>
                {onConfigure && (
                  <button
                    type="button"
                    className="btn primary small"
                    onClick={onConfigure}
                  >
                    前往模型设置
                  </button>
                )}
              </div>
            )}
            {!!attachments.length && (
              <div className="ai-draft-attachments" aria-label="待发送附件">
                {attachments.map((item) => (
                  <div className="ai-attachment-card" key={item.id}>
                    {item.input.media_type.startsWith("image/") ? (
                      <img
                        src={`data:${item.input.media_type};base64,${item.input.data_base64}`}
                        alt={item.input.name}
                      />
                    ) : (
                      <span className="ai-attachment-icon">
                        <FileText size={21} aria-hidden="true" />
                      </span>
                    )}
                    <span className="ai-attachment-caption">
                      <strong title={item.input.name}>{item.input.name}</strong>
                      <small>
                        {attachmentSize(item.size)}
                        {[
                          "application/pdf",
                          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        ].includes(item.input.media_type)
                          ? " · 读取正文"
                          : ""}
                      </small>
                    </span>
                    <button
                      type="button"
                      className="ai-attachment-remove"
                      aria-label={`移除 ${item.input.name}`}
                      disabled={pending || readingFiles || submitting}
                      onClick={(event) =>
                        removeAttachment(item.id, event.currentTarget)
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="ai-composer-box">
            <input
              ref={fileRef}
              type="file"
              className="ai-file-input"
              accept={attachmentAccept(provider)}
              multiple
              aria-label={
                provider?.capabilities?.images
                  ? "选择图片或文件"
                  : "选择文字附件"
              }
              disabled={pending || readingFiles || !attachmentAccept(provider)}
              onChange={(event) => {
                const files = Array.from(event.target.files || []);
                event.target.value = "";
                void addFiles(files);
              }}
            />
            <button
              type="button"
              className="ai-attach-button"
              aria-label={
                provider?.capabilities?.images
                  ? "添加图片或文件"
                  : "添加文字附件"
              }
              title={
                provider?.capabilities?.images
                  ? "添加图片或文件，也可以拖入或粘贴图片"
                  : "添加文字附件，PDF 和 DOCX 仅读正文"
              }
              disabled={
                pending ||
                readingFiles ||
                !attachmentAccept(provider) ||
                attachments.length >= 3
              }
              onClick={() => fileRef.current?.click()}
            >
              <Paperclip size={20} aria-hidden="true" />
            </button>
            <textarea
              id={`ai-question-${kind}`}
              aria-label={
                model.atCapacity
                  ? "新对话草稿"
                  : sessionId
                    ? "继续提问"
                    : "你的问题"
              }
              ref={inputRef}
              aria-invalid={model.overLimit || undefined}
              aria-describedby={
                model.overLimit ? "ai-classic-length" : undefined
              }
              rows={1}
              value={text}
              disabled={submitting}
              placeholder={
                sessionId && !model.atCapacity
                  ? "继续提问"
                  : allHistory && !instrumentId
                    ? "问个股或盘面"
                    : kind === "stock"
                      ? "输入公司问题"
                      : "输入行情问题"
              }
              onChange={(event) => setText(event.target.value)}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData.files).filter(
                  (file) => file.type.startsWith("image/"),
                );
                if (files.length) {
                  event.preventDefault();
                  void addFiles(files);
                }
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (event.metaKey || event.ctrlKey) &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
                  !event.repeat
                ) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            {pending ? (
              <button
                className="btn ai-send-button"
                type="button"
                aria-label="停止"
                title="停止回答"
                disabled={
                  submitting || stopping || !task.pending || live.finished
                }
                onClick={stop}
              >
                <Square size={15} aria-hidden="true" />
              </button>
            ) : (
              <button
                className="btn primary ai-send-button"
                type="submit"
                aria-label={model.continuationId ? "发送续答" : "发送"}
                disabled={!model.canSubmit}
                title={modelGuide?.title}
              >
                <ArrowUp size={20} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="ai-composer-options" ref={model.feedbackRef}>
            <AIComposerError message={error || taskError} />
            {model.lengthIssue && (
              <p
                role="alert"
                className="ai-attachment-feedback"
                id="ai-classic-length"
              >
                {model.lengthIssue}
              </p>
            )}
            {(readingFiles || attachmentError || attachmentProblem) && (
              <p
                className="ai-attachment-feedback"
                role={attachmentError || attachmentProblem ? "alert" : "status"}
              >
                <span>
                  {readingFiles
                    ? "正在读取附件…"
                    : attachmentError || attachmentProblem}
                </span>
                {!readingFiles && attachmentError && (
                  <button
                    className="link ai-confirm-attachment"
                    type="button"
                    onClick={() => {
                      setAttachmentError("");
                      model.restoreEditor();
                    }}
                  >
                    {attachments.length || model.chosenFiles.length
                      ? "只用已添加的文件"
                      : "不带附件继续"}
                  </button>
                )}
              </p>
            )}
            <div className="ai-composer-footer">
              <div className="ai-model-control">
                <span className="ai-model-select">
                  <select
                    aria-label="对话模型"
                    title={
                      provider
                        ? `${provider.name} · ${provider.model}。切换模型会开始新对话，当前对话保留在历史`
                        : modelPlaceholder
                    }
                    id={`ai-provider-${kind}`}
                    value={providerId}
                    disabled={
                      pending ||
                      readingFiles ||
                      !!model.continuationId ||
                      providers.loading ||
                      !!providers.error ||
                      !providers.data?.items.length
                    }
                    onChange={(event) => {
                      setProviderId(event.target.value);
                      newSession(true);
                    }}
                  >
                    {!providerId && (
                      <option value="" disabled>
                        {modelPlaceholder}
                      </option>
                    )}
                    {(providers.data?.items || []).map((item) => (
                      <option
                        key={item.provider_id}
                        value={item.provider_id}
                        title={`${item.name} · ${item.model}`}
                      >
                        {composerModelLabel(item)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} aria-hidden="true" />
                </span>
                {onConfigure && (
                  <button
                    className="link ai-model-settings"
                    type="button"
                    title="模型设置"
                    aria-label="模型设置"
                    onClick={onConfigure}
                  >
                    <SlidersHorizontal size={16} aria-hidden="true" />
                    <span>模型设置</span>
                  </button>
                )}
                <span className="ai-model-fee">可能计费</span>
              </div>
              <span className="ai-input-hint">
                {model.characterCount ? `${model.characterCount}/2000 · ` : ""}
                {model.atCapacity ? "新对话草稿" : "Ctrl / ⌘ + Enter"}
              </span>
            </div>
            {reviewOpening && budgetDay && !offerForecast && (
              <p className="ai-egress-note">
                所选日期仅供回看。只有当天正式收盘榜留档后，才能记录次日预测。
              </p>
            )}
            {offerForecast && (
              <details className="ai-forecast-options">
                <summary>
                  {reviewForecast
                    ? "次日预测 · 发送后申请登记"
                    : model.partialForecast
                      ? "仅复盘 · 还需确认一项"
                      : "次日预测 · 默认关闭"}
                </summary>
                <p>
                  两项同时勾选后，本次发送才会申请预测并记录下一交易日的主线延续概率。
                </p>
                {forecastInputs.map(({ key, title, checked, set }) => (
                  <label key={key} className="ai-review-forecast">
                    <input
                      type="checkbox"
                      autoComplete="off"
                      checked={checked}
                      disabled={!allowed || pending || readingFiles}
                      onChange={(event) => set(event.target.checked)}
                    />
                    <span>{title}</span>
                  </label>
                ))}
                <p>
                  不含旧对话或预测原文。以当日首次有效判断为准，记录随对话删除或到期。不会自动发送。
                </p>
              </details>
            )}
            <p className="ai-egress-note">
              {model.continuationId
                ? "续答仅查询站内资料。"
                : newsDraft
                  ? `随问题引用 ${asOf} 的${newsDraftLabels[newsDraft.kind]}。`
                  : marketScopeDraft
                    ? `随问题引用 ${asOf} 各盘面栏目的已留存资料。`
                    : `${model.sourceLabel}。发送后由所选服务处理。`}
            </p>
            {!!attachments.length && !attachmentProblem && (
              <p className="ai-attachment-help">
                核对材料会传给当前实例，发送受理后随对话保存。PDF、DOCX
                仅读正文。
                {provider?.capabilities?.images
                  ? "扫描件和图表请上传图片。"
                  : "当前模型未开放图片输入。"}
              </p>
            )}
            {!matches && !providers.loading && provider && (
              <p className="ai-chat-unavailable">
                模型设置已更改，请开始新对话。
              </p>
            )}
            {busyDraft && !model.atCapacity && (
              <p className="ai-chat-unavailable" role="status">
                {pending || detail.loading || detail.error
                  ? "这段对话正在处理另一条提问。草稿已保留，回答结束后可继续发送。"
                  : "草稿已保留，可以继续发送。"}
              </p>
            )}
          </div>
        </form>
      </section>
      {q?.pending && (
        <Modal title="保留上次问题" onClose={() => q.resolve("cancel")}>
          <p>有未发送的内容。草稿只在本页保留文字和出处，刷新后清空。</p>
          {!!q.pending.files && (
            <p>草稿不保存附件，继续后需重新选择这 {q.pending.files} 个文件。</p>
          )}
          <div className="actions">
            <button
              type="button"
              className="btn"
              onClick={() => q.resolve("cancel")}
            >
              取消
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => q.resolve("discard")}
            >
              不保存并继续
            </button>
            {!!q.pending.draft.text.trim() && (
              <button
                type="button"
                className="btn primary"
                onClick={() => q.resolve("store")}
              >
                保存后继续
              </button>
            )}
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal
          title="删除本地对话"
          closeDisabled={historyBusy}
          onClose={() => {
            if (!deletePending.current) setDeleting(null);
          }}
        >
          <div className="modal-body">
            <p>删除后将无法再打开这段对话。</p>
            {deleteError && <ErrorBox message={deleteError} />}
          </div>
          <div className="modal-footer">
            <button
              className="btn"
              disabled={historyBusy}
              onClick={() => setDeleting(null)}
            >
              取消
            </button>
            <button
              className="btn danger"
              disabled={historyBusy}
              onClick={removeHistory}
            >
              <Trash2 size={13} />
              {historyBusy ? "正在删除…" : "删除对话"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
