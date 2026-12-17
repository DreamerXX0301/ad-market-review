import type { IncrementSession } from "./incrementSession";

type Receipt = Record<string, any>;

const retryClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function sourceBatchLabel(key: string) {
  const steps: Record<string, string> = {
    "master.json": "证券目录",
    "daily-k-10d.parquet": "个股近十日行情",
    "daily-k.parquet": "个股历史日线",
    "adjustment-factors.parquet": "复权因子",
  };
  const index = /^index-(\d{6}\.(?:SH|SZ|BJ))\.json$/.exec(key);
  return index ? `指数日线（${index[1]}）` : steps[key] || `行情批次 ${key}`;
}

export function incrementSourceRetryView(task?: Receipt) {
  const waiting =
    task?.status === "queued" && task.stage === "increment_source_retry_wait";
  if (
    !task ||
    (!waiting &&
      !(
        task.status === "failed" &&
        task.stage === "increment_source_retry_exhausted"
      ))
  )
    return null;
  const retry = task.source_retry || {};
  const source = retry.source_id === "fuyao" ? "扶摇" : retry.source_id;
  const code = retry.code == null ? "" : String(retry.code);
  const cause =
    code === "5002" ? "请求超时" : code === "5003" ? "数据源不可用" : "";
  const evidence = [
    source,
    retry.batch_key && sourceBatchLabel(retry.batch_key),
    code && `错误码 ${code}${cause ? `（${cause}）` : ""}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const date = retry.target_date || task.target_date;
  const count =
    Number.isInteger(retry.attempt) &&
    retry.attempt > 0 &&
    Number.isInteger(retry.max_attempts) &&
    retry.attempt <= retry.max_attempts
      ? `${retry.attempt}/${retry.max_attempts}`
      : "";
  if (waiting) {
    const hasDue =
      typeof retry.due_ms === "number" &&
      retry.due_ms > 0 &&
      Number.isFinite(new Date(retry.due_ms).getTime());
    const attempt = count ? `第 ${count} 次重试` : "重试";
    return {
      waiting,
      title: "等待行情源恢复",
      evidence,
      next: hasDue
        ? `${attempt}，最早可重试时间为 ${retryClock.format(retry.due_ms)}（北京时间）。后台领取任务后从断点继续。`
        : "等待后台核验重试时间，再从断点继续。",
    };
  }
  const reasons: Record<string, string> = {
    day_expired: date
      ? `已超出目标交易日 ${date} 的重试窗口。`
      : "已超出目标交易日的重试窗口。",
    missing_receipt: "缺少可核验的重试回执。",
    attempt_limit: count
      ? `已用完自动重试次数（${count}）。`
      : "已用完自动重试次数。",
  };
  const reason = reasons[retry.reason] || "后台已停止自动重试。";
  return {
    waiting,
    title: "增量自动重试已停止",
    evidence,
    next: `${reason}请核对数据中心的阶段日志。来源恢复后，可在北京时间 17:00 后手动创建重试任务。`,
  };
}
export function sameIncrementSession(
  a: IncrementSession | null,
  b: IncrementSession | null,
) {
  return (
    a?.requestKey === b?.requestKey &&
    a?.taskId === b?.taskId &&
    a?.createdAt === b?.createdAt &&
    a?.epoch === b?.epoch
  );
}

export function incrementReceiptForSession(
  data: Receipt | null,
  session: { requestKey: string; taskId?: string; epoch?: string } | null,
) {
  // Only a confirmed release no longer carries the locked session's epoch.
  return session &&
    data?.request_key === session.requestKey &&
    (!session.epoch ||
      data.session_epoch === session.epoch ||
      (!data.session_epoch &&
        data.acknowledged === true &&
        data.locked === false)) &&
    (!session.taskId || data.root_task_id === session.taskId)
    ? data
    : null;
}

const results: Record<string, string> = {
  succeeded: "盘后增量已完成",
  no_change: "本次增量无新增",
  partial: "增量已结束，部分数据仍有缺口",
  failed: "增量任务失败",
  cancelled: "增量任务已取消",
  paused: "增量任务已暂停",
  blocked: "后续任务未能完成排队",
};
const retryResults: Record<string, string> = {
  succeeded: "本次重试步骤已完成",
  no_change: "本次重试步骤无需更新",
  partial: "本次重试步骤已结束，仍有缺口",
  failed: "本次重试步骤失败",
  paused: "本次重试步骤已暂停",
  cancelled: "本次重试步骤已取消",
  blocked: "本次重试分支未能完成排队",
};

export function incrementProgressView(data: Receipt | null) {
  const tasks: Receipt[] = Array.isArray(data?.tasks) ? data.tasks : [];
  const currentTasks = tasks.filter((task) => !task.historical_attempt);
  const active =
    currentTasks.find((task) => task.status === "running") ||
    currentTasks.find((task) => task.status === "queued");
  const status = data?.status;
  const stopping = status === "stopping" || !!data?.draining_task_ids?.length;
  const done =
    data?.can_acknowledge === true &&
    !active &&
    !stopping &&
    Object.hasOwn(results, status);
  const sourceRetry = active
    ? incrementSourceRetryView(active)
    : currentTasks.map(incrementSourceRetryView).find(Boolean);
  const finished = currentTasks.filter((task) =>
    Object.hasOwn(results, task.status),
  ).length;
  const problem =
    currentTasks.find((task) =>
      ["failed", "paused", "cancelled", "blocked"].includes(task.status),
    ) || currentTasks.find((task) => task.status === "partial");
  const queued = active?.status === "queued";
  const followup =
    !active &&
    !done &&
    (status === "awaiting_followup" ||
      (data?.waiting_followup && data?.workspace?.state !== "running"));
  const unknown = status === "unknown";
  const waiting = !!(queued || followup || stopping);
  const target =
    currentTasks.find((task) => task.job_id === data?.root_task_id)
      ?.target_date ||
    active?.target_date ||
    currentTasks.find((task) => task.target_date)?.target_date;
  function title() {
    if (stopping) return "正在安全停止本次更新";
    if (unknown) return "任务记录待核验";
    if (sourceRetry) return sourceRetry.title;
    if (done) return (data?.attempt_task_id ? retryResults : results)[status];
    if (active?.waiting_for_worker && queued) return "等待工作进程恢复";
    if (queued) return "盘后任务等待执行";
    if (followup) return "等待后续步骤排队";
    return data?.attempt_task_id ? "正在处理本次重试步骤" : "正在更新盘后数据";
  }
  const estimate = data?.estimate;
  const showEstimate =
    !done &&
    !unknown &&
    !stopping &&
    !sourceRetry?.waiting &&
    !(queued && active?.waiting_for_worker);
  return {
    tasks,
    done,
    active,
    problem,
    waiting,
    unknown,
    target,
    sourceRetry,
    title: title(),
    completedLabel: currentTasks.length
      ? `本次排入 ${currentTasks.length} 项，已结束 ${finished} 项`
      : "本次暂无排队记录",
    progress:
      !waiting &&
      !unknown &&
      active?.status === "running" &&
      typeof active.progress === "number" &&
      Number.isFinite(active.progress) &&
      active.progress >= 0 &&
      active.progress <= 100
        ? active.progress
        : null,
    showEstimate,
    estimate:
      showEstimate &&
      Number.isFinite(estimate?.remaining_min_ms) &&
      estimate.remaining_min_ms >= 0 &&
      Number.isFinite(estimate.remaining_max_ms) &&
      estimate.remaining_max_ms > 0 &&
      estimate.remaining_max_ms >= estimate.remaining_min_ms &&
      Number.isInteger(estimate.sample_count) &&
      estimate.sample_count >= 3 &&
      Number.isFinite(estimate.expected_finish_at_ms) &&
      estimate.expected_finish_at_ms > 0
        ? estimate
        : null,
  };
}
