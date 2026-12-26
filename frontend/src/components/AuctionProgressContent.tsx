import CollectionEstimate from "./CollectionEstimate";
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { api, post } from "../lib/api";
import { useVisibleReceipt, type ReceiptClock } from "../lib/useVisibleReceipt";
import type { Row } from "../lib/api";
import { dateTime, duration } from "../lib/format";
import { refreshTaskActivity, useTaskActivity } from "./taskActivity";
import {
  AUCTION_RUN_EVENT,
  AUCTION_RUN_KEY,
  isTerminalAuctionTask,
  auctionSessionFromTask,
  readAuctionRun,
  reconcileAuctionRun,
  releaseAuctionRun,
  restoreAuctionRun,
} from "./auctionRunLock";
import type { AuctionRunSession } from "./auctionRunLock";
import { auctionDiscoveryDelay } from "./auctionDiscoveryDelay";

/** Runs outside page-activity gating; it only reads the existing local task. */
export function useAuctionRunProgress(onFinished?: (task: Row) => void) {
  const activity = useTaskActivity();
  const [session, setSession] = useState(readAuctionRun);
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const previous = useRef<AuctionRunSession | null>(session);
  const currentSession = useRef(session);
  currentSession.current = session;
  const finishedTasks = useRef(new Map<string, unknown>());
  const latestActivity = useRef(activity);
  latestActivity.current = activity;
  const revision = useRef(0);
  const [automation, setAutomation] = useState<Row | null>(null);
  const finishedRequests = useRef(new Set<string>());
  const latestData = useRef<Row | null>(null);
  const previewClock = useRef<ReceiptClock | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  useEffect(() => {
    const changed = (event: Event) => {
      revision.current += 1;
      const value = (event as CustomEvent<AuctionRunSession | null>).detail;
      if (value) {
        finishedRequests.current.delete(value.requestKey);
        if (value.taskId) finishedTasks.current.delete(value.taskId);
      } else if (currentSession.current) {
        finishedRequests.current.add(currentSession.current.requestKey);
        if (currentSession.current.taskId)
          finishedTasks.current.set(
            currentSession.current.taskId,
            latestActivity.current.clock,
          );
        while (finishedRequests.current.size > 64)
          finishedRequests.current.delete(
            finishedRequests.current.values().next().value!,
          );
        while (finishedTasks.current.size > 64)
          finishedTasks.current.delete(
            finishedTasks.current.keys().next().value!,
          );
      }
      setSession(value);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === AUCTION_RUN_KEY || event.key === null) {
        revision.current += 1;
        setSession(readAuctionRun());
      }
    };
    window.addEventListener(AUCTION_RUN_EVENT, changed);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(AUCTION_RUN_EVENT, changed);
      window.removeEventListener("storage", storage);
    };
  }, []);
  const discoverable = activity.tasks.find(
    (task) =>
      auctionSessionFromTask(task) &&
      (!finishedTasks.current.has(task.task_id || task.job_id) ||
        finishedTasks.current.get(task.task_id || task.job_id) !==
          activity.clock) &&
      (!finishedRequests.current.has(task.request_key) ||
        !finishedTasks.current.has(task.task_id || task.job_id) ||
        finishedTasks.current.get(task.task_id || task.job_id) !==
          activity.clock),
  );
  useEffect(() => {
    if (
      discoverable &&
      (!session || discoverable.request_key === session.requestKey)
    )
      restoreAuctionRun(discoverable);
  }, [activity.tasks, session?.requestKey, session?.taskId]);
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function readAutomatic() {
      const startedRevision = revision.current;
      let accepted: Row | null = null;
      try {
        const value = await api<Row>("/market/auction/automation", {
          signal: controller.signal,
        });
        if (stopped) return;
        if (startedRevision !== revision.current)
          throw Error("已发生更新，忽略旧自动状态");
        if (value.version !== "auction-automation-v1")
          throw Error("自动竞价设置版本不符");
        setAutomation(value);
        accepted = value;
        const run = value.last_run;
        if (
          !currentSession.current &&
          run?.date === value.today &&
          ["queued", "running", "waiting_retry"].includes(run.state) &&
          typeof run.job_id === "string"
        ) {
          const task = await api<Row>(
            `/tasks/${encodeURIComponent(run.job_id)}`,
            { signal: controller.signal },
          );
          if (stopped) return;
          if (startedRevision !== revision.current || currentSession.current)
            throw Error("已有新会话，忽略旧自动发现");
          if (
            (task.task_id || task.job_id) !== run.job_id ||
            task.target_date !== run.date ||
            task.kind !== "source_check" ||
            (task.operation || task.parameters?.operation) !==
              "auction_snapshot"
          )
            throw Error("自动竞价任务身份未通过核验");
          restoreAuctionRun(task, run.state === "waiting_retry");
        }
      } catch (cause: any) {
        // A settings read alone never locks the workbench or invents an active task.
        if (stopped || cause.name === "AbortError") return;
      }
      if (!stopped)
        timer = setTimeout(
          readAutomatic,
          auctionDiscoveryDelay(accepted, document.hidden),
        );
    }
    void readAutomatic();
    const visible = () => {
      if (!document.hidden) setRefresh((value) => value + 1);
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  useEffect(() => {
    if (session) previous.current = session;
    else if (previous.current) {
      const last = previous.current;
      previous.current = null;
      const value = latestData.current;
      finished.current?.(
        value && (value.task_id || value.job_id) === last.taskId
          ? value
          : { target_date: last.date },
      );
    }
  }, [session]);
  useEffect(() => {
    if (!session) {
      setData(null);
      setError("");
      return;
    }
    const controller = new AbortController();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (session!.taskId) {
          const requestStarted = performance.now();
          const value = await api<Row>(
            `/tasks/${encodeURIComponent(session!.taskId)}`,
            { signal: controller.signal },
          );
          if (stopped) return;
          if (
            (value.task_id || value.job_id) !== session!.taskId ||
            value.kind !== "source_check" ||
            value.parameters?.operation !== "auction_snapshot" ||
            value.target_date !== session!.date
          )
            throw new Error("返回的任务身份与本次竞价不一致，请重新读取");
          const primary = auctionPrimary(value, session!);
          previewClock.current = primary
            ? {
                requestStarted,
                responseEnded: performance.now(),
                anchorMs: Date.parse(primary.scheduled_at),
                serverMs: primary.observed_at_ms,
              }
            : null;
          setData(value);
          latestData.current = value;
          setError("");
          if (isTerminalAuctionTask(value)) {
            if (
              value.status === "failed" &&
              (value.parameters?.automatic === true || value.automatic === true)
            ) {
              const settings = await api<Row>("/market/auction/automation", {
                signal: controller.signal,
              });
              if (stopped) return;
              if (settings.version !== "auction-automation-v1")
                throw Error("自动竞价状态尚未核验");
              setAutomation(settings);
              const run = settings.last_run;
              if (
                settings.enabled === true &&
                run?.automatic_control === true &&
                run?.date === session!.date &&
                run.job_id === session!.taskId &&
                ["queued", "running", "waiting_retry"].includes(run.state)
              ) {
                setData({
                  ...value,
                  status: "waiting_retry",
                  message: run.reason || "来源尚未就绪，等待窗口内有限重试。",
                  automatic_run: run,
                });
              } else {
                releaseAuctionRun(session!.requestKey);
                return;
              }
            } else {
              releaseAuctionRun(session!.requestKey);
              return;
            }
          }
          if (!["queued", "running", "failed"].includes(value.status))
            throw new Error("竞价任务状态尚未通过核验");
        } else {
          // Resolve a lost POST response without resubmitting or treating a
          // network failure as completion. This path stops after identity binds.
          const value = await api<Row>(
            `/market/auction?date=${encodeURIComponent(session!.date)}`,
            { signal: controller.signal },
          );
          if (stopped) return;
          if (value.date !== session!.date)
            throw new Error("竞价日期不一致，请重新读取");
          if (value.task) latestData.current = value.task;
          if (reconcileAuctionRun(session!.requestKey, value)) return;
          setError("正在确认服务端是否已接收竞价请求，不会重复提交。");
        }
      } catch (cause: any) {
        if (stopped || cause.name === "AbortError") return;
        setError(
          `暂时无法读取竞价进度：${cause.message}。保留锁定，连接恢复后继续确认。`,
        );
      }
      if (!stopped) timer = setTimeout(poll, document.hidden ? 10000 : 1800);
    }
    void poll();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [session?.requestKey, session?.taskId, session?.date, refresh]);
  const currentData =
    session?.taskId && (data?.task_id || data?.job_id) === session.taskId
      ? data
      : null;
  return {
    session,
    checking: false,
    automation,
    data: currentData,
    previewClock: previewClock.current,
    error: error || activity.error,
    retry: () => {
      setRefresh((value) => value + 1);
      refreshTaskActivity();
    },
  };
}

export function auctionPrimary(
  task: Row | null,
  session: AuctionRunSession | null,
) {
  const row = task?.auction_primary;
  if (
    !row ||
    !session?.taskId ||
    task?.status !== "running" ||
    session.taskId !== row.job_id ||
    session.date !== row.date ||
    task.job_id !== row.job_id ||
    task.target_date !== row.date ||
    task.parameters?.operation !== "auction_snapshot" ||
    task.parameters?.window_start_at !== row.scheduled_at ||
    !/^auction_[0-9a-f]{32}$/.test(row.snapshot_id) ||
    !["complete", "partial"].includes(row.quality) ||
    ![row.requested, row.valid, row.missing, row.up, row.flat, row.down].every(
      (v) => Number.isInteger(v) && v >= 0,
    ) ||
    !row.valid ||
    row.requested > 100 ||
    row.valid + row.missing !== row.requested ||
    row.up + row.down + row.flat !== row.valid ||
    !Number.isFinite(row.median_pct)
  )
    return null;
  const start = Date.parse(row.scheduled_at),
    received = Date.parse(row.received_at);
  if (
    ![start, received, row.recorded_at_ms, row.observed_at_ms].every(
      Number.isFinite,
    ) ||
    start > received ||
    received > row.recorded_at_ms ||
    row.recorded_at_ms > row.observed_at_ms ||
    row.observed_at_ms >= Date.parse(row.date + "T09:30:00+08:00")
  )
    return null;
  return row;
}

export default function AuctionProgressContent({
  value,
}: {
  value: ReturnType<typeof useAuctionRunProgress>;
}) {
  const { session, data, error, retry } = value;
  const preview = !error && auctionPrimary(data, session);
  const visible = useVisibleReceipt(
    "auction",
    preview?.snapshot_id || "",
    value.previewClock,
  );
  const progress =
    typeof data?.progress === "number" &&
    Number.isFinite(data.progress) &&
    data.progress >= 0 &&
    data.progress <= 100
      ? data.progress
      : null;
  const waiting = data?.status === "waiting_retry";
  const run = data?.automatic_run;
  const retrySeconds =
    typeof run?.retry_after_at_ms === "number" &&
    Number.isFinite(run.retry_after_at_ms)
      ? Math.max(0, Math.ceil((run.retry_after_at_ms - Date.now()) / 1000))
      : null;
  return (
    <>
      <header>
        <LoaderCircle size={30} className="spin" />
        <div>
          <h2 id="increment-progress-title">
            {preview
              ? "竞价主结果已保存"
              : waiting
                ? "来源未就绪，等待自动重试"
                : "正在采集盘前竞价"}
          </h2>
          <p>采集期间暂时锁定工作台，结果就绪后自动恢复并打开竞价结果。</p>
        </div>
      </header>
      {session && (
        <div className="increment-progress-time">
          <strong>
            已耗时{" "}
            {duration(
              Math.max(
                0,
                Date.now() - (data?.created_at_ms || session.createdAt),
              ),
            )}
          </strong>
          <span>
            {session.date} · 开始于{" "}
            {dateTime(data?.created_at_ms || session.createdAt)}
          </span>
        </div>
      )}
      <CollectionEstimate estimate={data?.estimate} />
      {preview && (
        <div
          ref={visible}
          className="increment-workspace-summary"
          role="status"
        >
          <strong>
            原观察名单 · 有效 {preview.valid} / {preview.requested} 只
          </strong>
          <p>
            高开 {preview.up}　低开 {preview.down}　平开 {preview.flat}　未知{" "}
            {preview.missing}
          </p>
          <p>
            竞价涨幅中位数 {preview.median_pct.toFixed(2)}% ·{" "}
            {dateTime(Date.parse(preview.received_at))} 收到
          </p>
          <small>
            {preview.quality === "partial" && "主结果有缺口。"}{" "}
            后续核验仍在进行，完整结果稍后打开。
          </small>
        </div>
      )}
      <div className="increment-progress-current" aria-live="polite">
        <div className="increment-progress-stage-heading">
          <strong>
            {data?.status === "queued"
              ? "等待唯一工作进程执行"
              : data?.message || "正在确认本日原竞价任务"}
          </strong>
          {!waiting && progress != null && <b>{progress}%</b>}
        </div>
        <span>
          {waiting
            ? `本日原任务，已尝试 ${run?.attempts ?? "未知"} / ${run?.max_attempts ?? "未知"} 次${retrySeconds != null ? (retrySeconds > 0 ? `；约${retrySeconds}秒后自动重试` : "；等待工作进程检查下一次尝试") : ""}`
            : data?.stage || ""}
        </span>
      </div>
      <progress
        aria-label="竞价采集进度"
        max={100}
        {...(waiting || progress == null ? {} : { value: progress })}
      />
      {error && (
        <div className="increment-progress-error" role="alert">
          {error}
          <button className="btn small" onClick={retry}>
            <RefreshCw size={14} />
            重新读取
          </button>
        </div>
      )}
      <p className="increment-progress-result">
        沿用已提交的同日原任务，不重复采集；不提供暂停或取消，避免误触。来源未就绪的旧数值不会当作结果。
      </p>
    </>
  );
}
