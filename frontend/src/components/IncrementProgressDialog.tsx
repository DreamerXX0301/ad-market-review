import WorkspaceTaskSummary from "./WorkspaceTaskSummary";
import IncrementDailyPreview from "./IncrementDailyPreview";
import type { ReceiptClock } from "../lib/useVisibleReceipt";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  LoaderCircle,
  RefreshCw,
  X,
} from "lucide-react";
import { api, post } from "../lib/api";
import { hosted } from "../lib/deployment";
import type { Row } from "../lib/api";
import { dateTime, duration, statusText } from "../lib/format";
import {
  acknowledgeIncrementSession,
  INCREMENT_SESSION_EVENT,
  INCREMENT_SESSION_KEY,
  readIncrementSession,
  restoreIncrementSession,
} from "./incrementSession";
import type { IncrementSession } from "./incrementSession";
import {
  incrementProgressView,
  incrementReceiptForSession,
  sameIncrementSession,
} from "./incrementProgress";
import "./IncrementProgressDialog.css";
import NoonProgressContent, { useNoonRunProgress } from "./NoonProgressContent";
import AuctionProgressContent, {
  useAuctionRunProgress,
} from "./AuctionProgressContent";

export default function IncrementProgressDialog({
  onFinished,
  onBlockedChange,
  onNoonFinished,
  onAuctionFinished,
  hasContent = false,
}: {
  onFinished: () => void;
  onBlockedChange?: (blocked: boolean) => void;
  onNoonFinished?: (task: Row) => void;
  onAuctionFinished?: (task: Row) => void;
  hasContent?: boolean;
}) {
  const [session, setSession] = useState(readIncrementSession);
  const [savedData, setData] = useState<Row | null>(null);
  const [failure, setFailure] = useState<{
    identifier: string;
    error: string;
    missing: boolean;
  } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [checking, setChecking] = useState(true);
  const [discoveryError, setDiscoveryError] = useState("");
  const [actionBusy, setActionBusy] = useState("");
  const [, tick] = useState(0);
  const receivedAt = useRef(performance.now());
  const sessionClock = useRef<ReceiptClock | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  // Ignore responses that started before a local accept/ack/storage change.
  // Otherwise a slow discovery GET can restore an already dismissed dialog.
  const sessionRevision = useRef(0);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const previousSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (session) previousSession.current = session.requestKey;
    else if (!checking && previousSession.current) {
      previousSession.current = undefined;
      finished.current();
    }
  }, [session?.requestKey, checking]);
  const discoveryRetry = hosted || !session ? refresh : 0;
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function discover() {
      const revision = sessionRevision.current;
      const pending = readIncrementSession();
      try {
        const value = await api<Row>("/sync/session", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (stopped) return;
        if (
          revision === sessionRevision.current &&
          sameIncrementSession(pending, readIncrementSession())
        ) {
          if (value?.active !== null) {
            if (
              !value?.active ||
              !restoreIncrementSession(value.active, "receipt")
            )
              throw new Error("工作台状态未确认");
          } else if (hosted && (pending || previousSession.current)) {
            // The public gateway hides the active receipt even while locked.
            // A fresh business read still passes through the durable gate.
            const activity = await api<Row>("/tasks/activity", {
              signal: controller.signal,
              cache: "no-store",
            });
            if (stopped) return;
            if (
              !Array.isArray(activity?.items) ||
              activity.read_revisions?.market_locked === true
            )
              throw new Error("工作台状态未确认");
            const current = readIncrementSession();
            if (
              revision !== sessionRevision.current ||
              !sameIncrementSession(current, pending)
            )
              throw new Error("正在核对更新后的工作台状态");
            if (pending) acknowledgeIncrementSession(pending.requestKey);
          }
          setDiscoveryError("");
          setChecking(false);
        }
      } catch (cause: any) {
        if (stopped || cause.name === "AbortError") return;
        if (revision === sessionRevision.current)
          setDiscoveryError(
            hosted && cause.incrementLocked
              ? ""
              : `暂时无法确认工作台状态：${cause.message}`,
          );
      }
      if (!stopped)
        timer = setTimeout(discover, document.hidden ? 10000 : 3000);
    }
    void discover();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [discoveryRetry]);
  useEffect(() => {
    const changed = (event: Event) => {
      sessionRevision.current += 1;
      setSession((event as CustomEvent<IncrementSession | null>).detail);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === INCREMENT_SESSION_KEY || event.key === null) {
        sessionRevision.current += 1;
        const current = readIncrementSession();
        if (!current) setChecking(true);
        setSession(current);
      }
    };
    window.addEventListener(INCREMENT_SESSION_EVENT, changed);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(INCREMENT_SESSION_EVENT, changed);
      window.removeEventListener("storage", storage);
    };
  }, []);
  const identifier = session?.taskId
    ? JSON.stringify([session.taskId, session.epoch, session.createdAt])
    : session?.requestKey;
  const data = incrementReceiptForSession(savedData, session);
  const error =
    failure && failure.identifier === identifier ? failure.error : "";
  const missing =
    !!failure && failure.identifier === identifier && failure.missing;
  useEffect(() => {
    setData(null);
    setFailure(null);
  }, [session?.requestKey]);
  useEffect(() => {
    if (!session || hosted) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function poll() {
      const revision = sessionRevision.current;
      try {
        const path = session!.taskId
          ? `task_id=${encodeURIComponent(session!.taskId)}`
          : `request_key=${encodeURIComponent(session!.requestKey)}`;
        const requestStarted = performance.now();
        const value = await api<Row>(`/sync/session?${path}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (stopped || !sameIncrementSession(session, readIncrementSession()))
          return;
        if (revision !== sessionRevision.current)
          throw new Error("正在重新核对任务状态");
        if (!incrementReceiptForSession(value, session))
          throw new Error("进度返回的任务标识不一致，请重新读取");
        if (value.locked === true && !restoreIncrementSession(value, "receipt"))
          throw new Error("更新会话标识无效，请重新读取");
        setChecking(false);
        if (value.acknowledged === true && value.locked === false) {
          acknowledgeIncrementSession(session!.requestKey);
          return;
        }
        setData(value);
        setFailure(null);
        receivedAt.current = performance.now();
        sessionClock.current = {
          anchorMs: value.created_at_ms,
          serverMs: value.observed_at_ms,
          requestStarted,
          responseEnded: receivedAt.current,
        };
      } catch (cause: any) {
        if (
          stopped ||
          cause.name === "AbortError" ||
          !sameIncrementSession(session, readIncrementSession())
        )
          return;
        setFailure({
          identifier: identifier!,
          missing: cause.status === 404,
          error:
            cause.status === 404
              ? session!.taskId
                ? "未找到已接收的任务，请核查服务端存档。"
                : session!.rejection || "正在确认服务端是否已接收本次请求…"
              : `暂时无法读取进度：${cause.message}`,
        });
      }
      if (!stopped) timer = setTimeout(poll, document.hidden ? 10000 : 2000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    identifier,
    refresh,
    session?.requestKey,
    session?.epoch,
    session?.createdAt,
    session?.rejection,
  ]);
  // One portal owns the workbench lock. Increment discovery/session wins the
  // content branch; switching to noon must not restore inert or keyboard state.
  const noon = useNoonRunProgress(onNoonFinished);
  const auction = useAuctionRunProgress(onAuctionFinished);
  // Dismissing the hosted notice never clears a server lock. Keep reads
  // paused and discovery running, with a fresh notice for the next epoch.
  const [notice, setNotice] = useState<{ key: string; open: boolean } | null>(
    null,
  );
  const increment = !!session || checking;
  const publicKey =
    hosted && increment
      ? session
        ? JSON.stringify([
            session.requestKey,
            session.taskId,
            session.createdAt,
            session.epoch,
          ])
        : ""
      : null;
  useEffect(() => {
    if (publicKey === null) setNotice(null);
    // A visitor can close the initial check before the 409 identifies it.
    else if (notice?.key === "" && publicKey)
      setNotice({ ...notice, key: publicKey });
  }, [publicKey, notice]);
  // A public reader who already has a page should not lose it to a modal.
  const collapsed =
    publicKey !== null &&
    (notice?.key === publicKey || notice?.key === ""
      ? !notice.open
      : hasContent || !session);
  const otherTask = !!noon.session || noon.checking || !!auction.session;
  const blocked = increment || otherTask;
  const modal = (increment && !collapsed) || otherTask;
  const closeKey = collapsed ? null : publicKey;
  useEffect(() => {
    onBlockedChange?.(blocked);
  }, [blocked, onBlockedChange]);
  useEffect(() => {
    if (!modal) return;
    const interval = setInterval(() => tick((value) => value + 1), 1000);
    const root = document.getElementById("root");
    const previousInert = root?.inert;
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement as HTMLElement | null;
    if (root) root.inert = true;
    // Business dialogs also use document.body portals. Guard those siblings,
    // including portals mounted after this overlay, rather than only #root.
    const previous = new Map<HTMLElement, boolean>();
    const guardPortals = () => {
      for (const element of document.body.children) {
        if (
          !(element instanceof HTMLElement) ||
          element.contains(dialog.current)
        )
          continue;
        if (!previous.has(element)) previous.set(element, element.inert);
        element.inert = true;
      }
    };
    guardPortals();
    const observer = new MutationObserver(guardPortals);
    observer.observe(document.body, { childList: true });
    document.body.style.overflow = "hidden";
    dialog.current?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (closeKey !== null) setNotice({ key: closeKey, open: false });
        return;
      }
      if (!dialog.current?.contains(event.target as Node)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        dialog.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const buttons = [
        ...(dialog.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), summary, [tabindex='0']",
        ) || []),
      ];
      if (!buttons.length) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey &&
        (document.activeElement === buttons[0] ||
          document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        buttons.at(-1)?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === buttons.at(-1) ||
          document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        buttons[0].focus();
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      clearInterval(interval);
      document.removeEventListener("keydown", keys, true);
      observer.disconnect();
      for (const [element, inert] of previous)
        if (element.isConnected) element.inert = inert;
      if (root) root.inert = previousInert || false;
      document.body.style.overflow = previousOverflow;
      // The inline opener unmounts while the portal is open, so the active
      // element captured by the effect can already be the document body.
      if (previousFocus?.isConnected && previousFocus !== document.body)
        previousFocus.focus();
      else reopen.current?.focus({ preventScroll: true });
    };
  }, [modal, closeKey]);
  useEffect(() => {
    if (!modal || !dialog.current) return;
    const active = document.activeElement;
    if (
      !dialog.current.contains(active) ||
      (active instanceof HTMLButtonElement && active.disabled)
    )
      dialog.current.focus();
  }, [
    modal,
    data?.status,
    actionBusy,
    noon.data?.status,
    auction.data?.status,
  ]);
  if (!blocked) return null;
  if (collapsed && !otherTask)
    return (
      <div className="increment-public-notice">
        <span role="status">
          {discoveryError
            ? "暂时无法读取工作台状态，正在自动重试。"
            : session
              ? hasContent
                ? "盘后更新尚未解锁，可继续查看已加载内容。"
                : "盘后更新尚未解锁，维护方确认后会在本页读取。"
              : "正在核对工作台状态…"}
        </span>
        <button
          className="btn small"
          type="button"
          ref={reopen}
          onClick={() => {
            setNotice({ key: publicKey, open: true });
            setRefresh((value) => value + 1);
          }}
        >
          查看状态
        </button>
      </div>
    );
  const view = incrementProgressView(data);
  const unconfirmed = !!session && !session.taskId && missing;
  const readError = session ? error : discoveryError;
  // A client request timestamp cannot establish how long the worker ran.
  const elapsed =
    data && Number.isFinite(data.elapsed_ms) && data.elapsed_ms >= 0
      ? data.elapsed_ms +
        (view.done || view.unknown || readError
          ? 0
          : Math.max(0, performance.now() - receivedAt.current))
      : null;
  const elapsedLabel = readError
    ? "上次回执用时"
    : view.done
      ? "用时"
      : view.unknown
        ? "回执用时"
        : "已耗时";
  const confirmable = view.done && !missing && !readError;
  const acknowledge = async () => {
    if (
      hosted ||
      !session ||
      actionBusy ||
      !(confirmable || unconfirmed) ||
      !sameIncrementSession(session, readIncrementSession())
    )
      return;
    const revision = sessionRevision.current;
    setActionBusy("acknowledge");
    try {
      const result = await post<Row>("/sync/session/acknowledge", {
        request_key: session.requestKey,
        task_id: session.taskId,
        session_epoch: session.epoch,
      });
      if (
        revision !== sessionRevision.current ||
        !sameIncrementSession(session, readIncrementSession())
      )
        return;
      if (
        result?.acknowledged !== true ||
        result.locked === true ||
        result.request_key !== session.requestKey ||
        (session.taskId
          ? result.root_task_id !== session.taskId
          : result.status !== "not_received")
      )
        throw new Error("确认回执与本轮更新不一致，正在重新核对。");
      acknowledgeIncrementSession(session.requestKey);
    } catch (cause: any) {
      if (
        revision !== sessionRevision.current ||
        !sameIncrementSession(session, readIncrementSession())
      )
        return;
      setFailure({ identifier: identifier!, missing, error: cause.message });
      setRefresh((value) => value + 1);
    } finally {
      setActionBusy("");
    }
  };
  const success = data?.status === "succeeded" || data?.status === "no_change";
  const warning = !!readError || view.unknown || (view.done && !success);
  const step = view.active || view.problem;
  const describeTask = (task: Row) =>
    [task.title, task.strategy_name].filter(Boolean).join(" · ");
  const watchLabel = unconfirmed
    ? "本次请求尚未确认"
    : readError
      ? "更新状态待核对"
      : !session
        ? "正在确认工作台状态"
        : !data
          ? "正在核对盘后请求"
          : view.title;
  const summary =
    view.sourceRetry?.evidence ||
    (step && describeTask(step)) ||
    (!view.done && data?.message);
  const info =
    view.sourceRetry?.next || step?.coverage_summary || step?.message;
  return createPortal(
    <div className="increment-progress-backdrop">
      <div
        className="increment-progress-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="increment-progress-title"
        ref={dialog}
        tabIndex={-1}
      >
        {(!increment || collapsed) && (noon.session || noon.checking) ? (
          <NoonProgressContent value={noon} />
        ) : (!increment || collapsed) && auction.session ? (
          <AuctionProgressContent value={auction} />
        ) : hosted ? (
          <>
            <header className="increment-public-heading">
              <LoaderCircle size={22} className="spin" />
              <h2 id="increment-progress-title">
                {session ? "盘后更新尚未解锁" : "正在确认工作台状态"}
              </h2>
              <button
                className="btn small"
                type="button"
                onClick={() =>
                  publicKey !== null &&
                  setNotice({ key: publicKey, open: false })
                }
              >
                <X size={16} aria-hidden="true" />
                关闭
              </button>
            </header>
            <p>
              {hasContent
                ? "可关闭提示，继续浏览已加载内容。维护方确认后，本页会重新读取。"
                : "可先收起提示。维护方确认后，本页会自动读取。"}
            </p>
            {discoveryError && (
              <div className="increment-progress-error" role="alert">
                {discoveryError}
                <button
                  className="btn small"
                  onClick={() => setRefresh((value) => value + 1)}
                >
                  <RefreshCw size={14} />
                  重新读取
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <header>
              {warning ? (
                <CircleAlert size={24} className="increment-caution" />
              ) : view.done ? (
                <CheckCircle2 size={24} className="increment-success" />
              ) : view.waiting ? (
                <Clock3 size={24} />
              ) : (
                <LoaderCircle size={24} className="spin" />
              )}
              <div>
                <h2 id="increment-progress-title" role="status">
                  {watchLabel}
                </h2>
                <p>
                  {confirmable
                    ? "确认本次结果后即可继续操作"
                    : readError
                      ? "仍保持锁定，自动重读不会重新提交任务。"
                      : session
                        ? "工作台暂时锁定，关闭浏览器不影响后台任务。"
                        : "正在读取服务端会话…"}
                </p>
              </div>
            </header>
            {readError && (
              <div className="increment-progress-error" role="alert">
                {readError}
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRefresh((value) => value + 1)}
                >
                  <RefreshCw size={14} />
                  重新读取
                </button>
              </div>
            )}
            {data && (summary || info) && (
              <div className="increment-progress-current" aria-live="polite">
                <div className="increment-progress-stage-heading">
                  <strong>
                    {readError
                      ? "上次回执 · "
                      : view.active
                        ? "当前步骤 · "
                        : view.done && step
                          ? "需留意 · "
                          : ""}
                    {summary}
                  </strong>
                  {!readError && view.progress !== null && (
                    <b>{view.progress}%</b>
                  )}
                </div>
                {!readError && view.progress !== null && (
                  <progress
                    aria-label="当前阶段进度"
                    max={100}
                    value={view.progress}
                  />
                )}
                {info && info !== summary && <span>{info}</span>}
                {view.progress !== null && !readError && (
                  <small>进度仅指当前步骤，后续任务按实际排队增加。</small>
                )}
              </div>
            )}
            {session && (
              <div className="increment-progress-time">
                {view.target && <strong>目标日 {view.target}</strong>}
                <span>
                  {data || session.epoch ? "开始于" : "请求于"}{" "}
                  {dateTime(data?.created_at_ms ?? session.createdAt)}
                </span>
                <strong>
                  {elapsed == null
                    ? "耗时待核"
                    : elapsedLabel + " " + duration(elapsed)}
                </strong>
              </div>
            )}
            {data?.locked &&
              session?.taskId &&
              session.epoch &&
              !readError &&
              data.daily_publication?.token &&
              data.daily_publication?.generation && (
                <IncrementDailyPreview
                  key={"daily-" + identifier}
                  receipt={data}
                  clock={sessionClock.current}
                />
              )}
            {data && !readError && view.showEstimate && (
              <div className="increment-progress-estimate">
                {view.estimate ? (
                  <>
                    预计还需 {duration(view.estimate.remaining_min_ms)}～
                    {duration(view.estimate.remaining_max_ms)}
                    <small>
                      参考结束时间{" "}
                      {dateTime(view.estimate.expected_finish_at_ms)} · 基于{" "}
                      {view.estimate.sample_count} 次同类完整任务
                    </small>
                  </>
                ) : (
                  data.estimate?.reason || "剩余时间暂无法估计"
                )}
              </div>
            )}
            {!!data?.issues?.length && (
              <div className="increment-progress-error">
                {data.issues.join("；")}
              </div>
            )}
            {data?.attempt_task_id && (
              <p className="increment-progress-result">
                本次只核对重试步骤和已授权分支。原增量的历史失败与其他未完成步骤仍保留。
              </p>
            )}
            {confirmable && !view.sourceRetry && (
              <p className="increment-progress-result">
                {data?.status === "partial"
                  ? "仍有来源缺口，可在数据中心查看覆盖范围。"
                  : !success
                    ? "保留此前发布的数据。可在数据中心核查原因，暂停或取消的任务不会自行继续。"
                    : "确认后重新核对已发布的行情日期，保留手动选择的回看日期。"}
              </p>
            )}
            {!!view.tasks.length && (
              <details
                className="increment-progress-detail"
                key={"stages-" + identifier}
              >
                <summary>
                  {readError ? "上次阶段明细" : "阶段明细"} ·{" "}
                  {view.completedLabel}
                </summary>
                <ol className="increment-progress-tasks">
                  {view.tasks.map((task) => (
                    <li key={task.job_id}>
                      <div>
                        <strong>{describeTask(task)}</strong>
                        <span>
                          {task.historical_attempt ? "历史尝试 · " : ""}
                          {statusText[task.status] || task.status}
                          {!readError &&
                          task.status === "running" &&
                          Number.isFinite(task.progress) &&
                          task.progress >= 0 &&
                          task.progress <= 100
                            ? ` · ${task.progress}%`
                            : ""}
                        </span>
                      </div>
                      {task.message && <small>{task.message}</small>}
                      {task.coverage_summary &&
                        task.coverage_summary !== task.message && (
                          <small>{task.coverage_summary}</small>
                        )}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {data?.workspace && data.workspace.state !== "unknown" && (
              <details
                className="increment-progress-detail"
                key={"workspace-" + identifier}
              >
                <summary>
                  策略与跟踪 · {data.workspace.message || "查看执行结果"}
                </summary>
                <WorkspaceTaskSummary workspace={data.workspace} />
              </details>
            )}
            {unconfirmed && (
              <p className="increment-progress-result">
                仅当服务端核实未接收时才会关闭并拒绝迟到的请求。已有任务继续保持锁定。
              </p>
            )}
            {(confirmable || unconfirmed) && (
              <footer>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!!actionBusy}
                  onClick={acknowledge}
                >
                  {actionBusy === "acknowledge"
                    ? "服务端确认中…"
                    : unconfirmed
                      ? "核查并关闭未接收请求"
                      : "确认结果，继续使用"}
                </button>
              </footer>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
