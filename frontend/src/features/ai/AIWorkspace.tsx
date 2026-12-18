import DeskAI from "../desk/DeskAI";
import type { AILaunchContext } from "./aiNavigation";
import type { Questions } from "../desk/aiQuestions";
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
import { AIComposerNotice, AIMessageView } from "./AIContent";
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
  canGenerate,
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
  AIProvider,
  AISession,
} from "./aiTypes";
import "./AI.css";

const newsDraftLabels = {
  day: "已留存消息",
  news: "所选消息",
  event: "所选日历事件",
};

const continuationDraft =
  "请从上次未写完的地方接着回答。先补全断句，再完成余下内容，注明资料日期和缺口。";

export interface AIWorkspaceProps {
  desk?: Questions;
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
  kind: launchKind,
  reportId: launchReportId,
  instrumentId: launchInstrumentId,
  asOf: launchAsOf,
  marketScope: launchScope,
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
  const { kind, reportId, instrumentId, asOf, marketScope, newsContext } =
    rebased ?? {
      kind: launchKind,
      reportId: launchReportId,
      instrumentId: launchInstrumentId,
      asOf: launchAsOf,
      marketScope: launchScope,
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
  const [newsDraft, setNewsDraft] = useState(() =>
    sessionId ? undefined : newsContext,
  );
  const [marketScopeDraft, setMarketScopeDraft] = useState(() =>
    sessionId || newsContext || kind !== "market" || !asOf
      ? undefined
      : marketScope,
  );
  const [reviewForecast, setReviewForecast] = useState(false);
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
  const [busyDraft, setBusyDraft] = useState(false);
  const [cursor, setCursor] = useState("");
  const [historyRows, setHistoryRows] = useState<AISession[]>([]);
  const [historyKind, setHistoryKind] = useState<AIKind | "">("");
  const [deleting, setDeleting] = useState<AISession | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const deletePending = useRef(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [optimistic, setOptimistic] = useState<AIMessage | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const detail = useApi<{
    session: AISession;
    messages: AIMessage[];
    active_task_id: string | null;
    config_matches: boolean;
    message_limit?: number;
  }>(sessionId ? `/ai/sessions/${encodeURIComponent(sessionId)}` : null);
  const historyParams = new URLSearchParams({
    limit: "20",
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
  const provider = providers.data?.items.find(
    (item) => item.provider_id === providerId,
  );
  const session = sessionMissing ? undefined : detail.data?.session;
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
  const completedTask = useRef("");
  const submitGuard = useRef(false);
  const mounted = useRef(true);
  const viewGeneration = useRef(0);
  const currentTaskId = useRef(taskId);
  currentTaskId.current = taskId;
  const isCurrentView = (generation: number) =>
    mounted.current && generation === viewGeneration.current;
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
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
  // Consent belongs to exactly this draft, model revision and observation date.
  useLayoutEffect(() => {
    setReviewForecast(false);
  }, [
    offerForecast,
    binding,
    asOf,
    pageLaunchId,
    initialQuestion,
    text,
    attachments,
  ]);
  useEffect(() => {
    if (!active) return;
    const next = chatLocation(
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
    if (next !== window.location.hash)
      window.history.replaceState(window.history.state, "", next);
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
      if (document.visibilityState !== "hidden") detail.reload();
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
  async function addFiles(files: File[]) {
    if (!files.length || pending || fileReadGuard.current) return;
    fileReadGuard.current = true;
    const generation = fileGeneration.current;
    setReadingFiles(true);
    setAttachmentError("");
    try {
      const added = await readAttachmentFiles(files, attachments, provider);
      if (mounted.current && generation === fileGeneration.current)
        setAttachments((old) => [...old, ...added]);
    } catch (e: any) {
      if (mounted.current && generation === fileGeneration.current)
        setAttachmentError(e.message);
    } finally {
      fileReadGuard.current = false;
      if (mounted.current) setReadingFiles(false);
    }
  }
  function newSession(keepDraft = false) {
    if (session && keepDraft && (desk || atCapacity))
      rebase({
        kind: session.kind,
        instrumentId: session.instrument_id,
        asOf: session.as_of,
        reportId: session.report_id,
      });
    viewGeneration.current += 1;
    resetReading();
    setHistoryOpen(false);
    setSessionId("");
    setTaskId("");
    setContinuationId("");
    setReviewForecast(false);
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
    canGenerate(provider) &&
    matches &&
    !atCapacity &&
    (!continuationId || !!continuation) &&
    !providers.loading &&
    !providers.error &&
    !detail.error;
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
  const attachmentProblem = attachmentIssue(attachments, provider);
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
    inputRef.current?.focus();
  }
  function cancelContinuation() {
    if (submitting) return;
    setContinuationId("");
    inputRef.current?.focus();
  }
  async function send() {
    if (
      submitGuard.current ||
      !allowed ||
      pending ||
      readingFiles ||
      !!attachmentProblem ||
      (!text.trim() && !attachments.length) ||
      (sessionId && !session)
    )
      return;
    const question = text.trim() || "请结合附件分析相关股票或盘面。";
    const attachmentPayload = attachments.length
      ? { attachments: attachments.map((item) => item.input) }
      : {};
    const payload = sessionId
      ? {
          text: question,
          consent: true,
          ...attachmentPayload,
          ...(continuation
            ? { continue_from_message_id: continuation.message_id }
            : {}),
        }
      : {
          kind,
          ...(reportId ? { report_id: reportId } : {}),
          ...(instrumentId ? { instrument_id: instrumentId } : {}),
          ...(asOf ? { as_of: asOf } : {}),
          ...(marketScopeDraft ? { market_scope: marketScopeDraft } : {}),
          ...(offerForecast && reviewForecast ? { review_forecast: true } : {}),
          ...(newsDraft ? { news_context: newsDraft } : {}),
          provider_id: providerId,
          expected_config_revision: provider!.config_revision,
          expected_model: provider!.model,
          text: question,
          consent: true,
          ...attachmentPayload,
        };
    const signature = JSON.stringify({ path: sessionId, ...payload });
    // Generate the idempotency key before locking the editor or showing a
    // pending question. Failure here must not trigger a request or a reload.
    try {
      if (attempt.current?.signature !== signature)
        attempt.current = { signature, key: requestKey() };
    } catch (error) {
      setError((error as Error).message);
      return;
    }
    const generation = viewGeneration.current;
    submitGuard.current = true;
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
        { ...payload, request_key: attempt.current.key },
      );
      if (!isCurrentView(generation)) return;
      setOptimistic({
        ...local,
        task_id: response.task_id,
        state: "completed",
      });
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
        if (e.reason === "session_busy") {
          setBusyDraft(true);
          detail.reload();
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
      setText(question.slice(0, 2000));
      inputRef.current?.focus();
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
  const suggestions =
    allHistory && !instrumentId
      ? ["今天市场表现怎么样？", "帮我研究一下贵州茅台", "市盈率高就一定贵吗？"]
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
    attachments,
    setAttachments,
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
    setReviewForecast,
    newsDraft,
    marketScopeDraft,
  };
}
export type AIWorkspaceModel = ReturnType<typeof useAIWorkspace>;
export default function AIWorkspace(props: AIWorkspaceProps) {
  const model = useAIWorkspace(props);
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
    historyRows,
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
    setAttachments,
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
    setReviewForecast,
    newsDraft,
    marketScopeDraft,
  } = model;
  return (
    <div className="ai-workspace ai-chat-workspace">
      <aside
        className={`ai-chat-sidebar ${historyOpen ? "is-open" : ""}`}
        aria-label="历史对话"
      >
        <div className="ai-sidebar-heading">
          <h3 title="对话保存在本机，默认30天；保留后不自动清理。">历史对话</h3>
          <button
            className="ai-history-toggle"
            type="button"
            aria-expanded={historyOpen}
            aria-controls="ai-history-list"
            onClick={() => setHistoryOpen((value) => !value)}
          >
            <History size={15} />
            历史对话
          </button>
          <button
            className="btn small ai-new-chat"
            type="button"
            disabled={submitting || (model.atCapacity && readingFiles)}
            title={model.atCapacity ? "保留输入并新建对话" : undefined}
            onClick={() => newSession(model.atCapacity)}
          >
            <PenSquare size={14} />
            新对话
          </button>
        </div>
        <div className="ai-history-panel" id="ai-history-list">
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
          {history.error && (
            <ErrorBox message={history.error} retry={reloadHistory} />
          )}
          {history.loading && !historyRows.length && <Loading />}
          {!history.error && !history.loading && !historyRows.length && (
            <p className="ai-history-empty">还没有历史对话</p>
          )}
          <ul className="ai-history-list">
            {historyRows.map((item) => (
              <li
                className={item.session_id === sessionId ? "is-selected" : ""}
                key={item.session_id}
              >
                <button
                  className="ai-history-open"
                  disabled={submitting}
                  onClick={() => openHistory(item)}
                >
                  <strong>{chatSessionTitle(item)}</strong>
                  <time>{dateTime(item.updated_at_ms)}</time>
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
                    aria-label={`删除 ${item.session_id} 会话`}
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
          {history.data?.next_cursor && (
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
          {follow.showLatest && (
            <button
              type="button"
              className="ai-scroll-latest"
              aria-label="回到最新"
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
              ? "读取本机记录失败，暂未确认全文。"
              : "正在核对已保存回答，暂未确认全文。"
            : stopping
              ? "正在停止…"
              : pending
                ? live.error ||
                  (live.text && live.status === "正在回答…" ? "" : live.status)
                : terminal === "cancelled"
                  ? "已停止，回答尚未完成"
                  : ""}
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
          <AIComposerNotice model={model} />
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
                    disabled={pending || readingFiles}
                    onClick={() => {
                      setAttachments((old) =>
                        old.filter((entry) => entry.id !== item.id),
                      );
                      setAttachmentError("");
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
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
              maxLength={2000}
              rows={1}
              value={text}
              disabled={submitting}
              placeholder={
                allHistory && !instrumentId
                  ? "输入股票、公司名称，或想了解的行情问题"
                  : kind === "stock"
                    ? "输入你想了解的公司问题"
                    : "输入你想了解的行情问题"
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
                  !event.nativeEvent.isComposing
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
                disabled={
                  !allowed ||
                  readingFiles ||
                  !!attachmentProblem ||
                  (!text.trim() && !attachments.length) ||
                  (!!sessionId && !session)
                }
                title={modelGuide?.title}
              >
                <ArrowUp size={20} aria-hidden="true" />
              </button>
            )}
          </div>
          {(readingFiles || attachmentError || attachmentProblem) && (
            <p
              className="ai-attachment-feedback"
              role={attachmentError || attachmentProblem ? "alert" : "status"}
            >
              {readingFiles
                ? "正在读取附件…"
                : attachmentError || attachmentProblem}
            </p>
          )}
          {!!attachments.length && !attachmentProblem && (
            <p className="ai-attachment-help">
              发送后随对话保存在本机。PDF、DOCX 仅读正文。
              {provider?.capabilities?.images
                ? "扫描件和图表请上传图片。"
                : "当前模型未开放图片输入。"}
            </p>
          )}
          <div className="ai-composer-footer">
            <div className="ai-model-control">
              <span className="ai-model-select">
                <select
                  aria-label="对话模型"
                  title="切换模型会开始新对话，当前对话保留在历史"
                  id={`ai-provider-${kind}`}
                  value={providerId}
                  disabled={
                    pending ||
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
                    <option key={item.provider_id} value={item.provider_id}>
                      {item.name} · {item.model}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} aria-hidden="true" />
              </span>
              {onConfigure && (
                <button
                  className="link ai-model-settings"
                  type="button"
                  onClick={onConfigure}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  模型设置
                </button>
              )}
            </div>
            <span className="ai-input-hint">
              {text.length ? `${text.length}/2000 · ` : ""}
              {model.atCapacity ? "新对话草稿" : "Ctrl / ⌘ + Enter"}
            </span>
          </div>
          {reviewOpening && budgetDay && !offerForecast && (
            <p className="ai-egress-note">
              所选日期仅供回看。只有当天正式收盘榜留档后，才能记录次日预测。
            </p>
          )}
          {offerForecast && (
            <label className="ai-review-forecast">
              <input
                type="checkbox"
                autoComplete="off"
                checked={reviewForecast}
                disabled={!allowed || pending || readingFiles}
                onChange={(event) => setReviewForecast(event.target.checked)}
              />
              <span>
                <strong>预测并记录下一交易日的主线延续概率</strong>
                勾选后随本次提问发送本地 {asOf} 正式收盘榜（最多 3
                条）及同一服务、同一模型近 60
                个收盘日的已核验匿名汇总，不含旧对话或预测原文。以当日首次有效判断为准，记录随对话删除或到期。不会自动发送。
              </span>
            </label>
          )}
          <p className="ai-egress-note">
            {model.continuationId
              ? "续答仅查询站内资料，可能计费。"
              : newsDraft
                ? `随问题引用 ${asOf} 的${newsDraftLabels[newsDraft.kind]}。AI 回答可能计费。`
                : marketScopeDraft
                  ? `随问题引用 ${asOf} 各盘面栏目的已留存资料。AI 回答可能计费。`
                  : "AI 可查询站内及网络资料，可能计费。"}
          </p>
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
          {(error || taskError) && (
            <p className="ai-chat-unavailable" role="alert">
              {error || taskError}
            </p>
          )}
        </form>
      </section>
      {deleting && (
        <Modal
          title="删除本地对话"
          closeDisabled={historyBusy}
          onClose={() => {
            if (!deletePending.current) setDeleting(null);
          }}
        >
          <div className="modal-body">
            <p>删除后将无法在本机继续阅读这段对话。</p>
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
