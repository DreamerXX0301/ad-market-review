import {
  CheckCircle2,
  CircleAlert,
  ChevronDown,
  Clock3,
  ExternalLink,
  LoaderCircle,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { usePageActive, type Row } from "../lib/api";
import {
  activityPresentation,
  activityClockNow,
  nextActivityNoticeDelay,
  visibleActivity,
} from "./taskActivityPresentation";
import { useTaskActivity } from "./taskActivity";
import "./ActiveTaskBanner.css";

const storageKey = "workbench-dismissed-task-notices";
function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(storageKey) || "[]"));
  } catch {
    return new Set();
  }
}
export default function ActiveTaskBanner({
  onNavigate,
  onTask,
}: {
  onNavigate: (route: string) => void;
  onTask?: (id: string) => void;
}) {
  const activity = useTaskActivity();
  const [dismissed, setDismissed] = useState(readDismissed);
  const activePage = usePageActive();
  const [openTask, setOpenTask] = useState("");
  const [clockTick, setClockTick] = useState(0);
  const now = activityClockNow(activity.clock, Date.now(), performance.now());
  useEffect(() => {
    const delay = nextActivityNoticeDelay(activity.tasks, dismissed, now);
    const timer =
      delay === null
        ? null
        : window.setTimeout(
            () => setClockTick((tick) => tick + 1),
            Math.max(
              1,
              now +
                delay -
                activityClockNow(activity.clock, Date.now(), performance.now()),
            ),
          );
    const visible = () => {
      if (!document.hidden) setClockTick((tick) => tick + 1);
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [activity.tasks, activity.clock, dismissed, clockTick]);
  const pending = activity.pending.filter(
    (task) =>
      !activity.tasks.some((known) => known.request_key === task.request_key),
  );
  const grouped = new Set(activity.postClose?.ids ?? []);
  const rows = [
    ...pending,
    ...visibleActivity(activity.tasks, dismissed, now),
  ].filter((row) => !grouped.has(row.job_id));
  if (!activePage || !rows.length) return null;
  const firstId = rows[0].job_id || rows[0].request_key;
  const expanded = !!firstId && openTask === firstId;
  const alerts = rows.slice(1).filter((task) => {
    const { tone } = activityPresentation(task);
    return tone === "warn" || tone === "danger";
  }).length;
  const stale = !!activity.error;
  function dismiss(task: Row) {
    const next = new Set([...dismissed, task.job_id].slice(-50));
    setDismissed(next);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      /* UI preference only. */
    }
  }
  return (
    <section className="active-task-banner" aria-label="当前任务与最近结果">
      {(expanded ? rows : rows.slice(0, 1)).map((task, index) => {
        const view = activityPresentation(task);
        const running = !stale && task.status === "running";
        const detail = view.waiting
          ? view.stage
          : task.coverage_summary ||
            (task.status === "submitting"
              ? "等待服务端确认"
              : task.message || (view.active ? view.stage : ""));
        return (
          <div
            className={`active-task-row ${stale ? "warn" : view.tone}`}
            key={task.job_id || task.request_key}
          >
            <span className="active-task-symbol" aria-hidden="true">
              {stale ? (
                <CircleAlert size={17} />
              ) : view.waiting ? (
                <Clock3 size={17} />
              ) : view.active ? (
                <LoaderCircle className="active-task-spinner" size={17} />
              ) : view.tone === "good" ? (
                <CheckCircle2 size={17} />
              ) : (
                <CircleAlert size={17} />
              )}
            </span>
            <div className="active-task-copy">
              <div className="active-task-heading" role="status">
                <strong>{view.title}</strong>
                <span>
                  {stale ? "上次 · " : ""}
                  {view.statusLabel}
                </span>
                {task.target_date && <time>{task.target_date}</time>}
              </div>
              {detail && (
                <span className="active-task-brief" title={detail}>
                  {detail}
                </span>
              )}
              {running && (
                <span className="active-task-meter">
                  {view.countLabel && <span>{view.countLabel}</span>}
                  {view.progress !== null && (
                    <progress
                      aria-label={`${view.title}当前阶段进度`}
                      max={100}
                      value={view.progress}
                    />
                  )}
                  <b>{view.progressLabel}</b>
                </span>
              )}
            </div>
            <div className="active-task-actions">
              {index === 0 && (
                <button
                  type="button"
                  className="active-task-more"
                  aria-expanded={expanded}
                  onClick={() => setOpenTask(expanded ? "" : firstId)}
                >
                  {expanded
                    ? "收起明细"
                    : rows.length > 1
                      ? `展开 ${rows.length} 项`
                      : "详情"}
                  {!expanded && alerts > 0 && <span> · {alerts} 项需留意</span>}
                  <ChevronDown size={15} aria-hidden />
                </button>
              )}
              {!view.active && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => dismiss(task)}
                  aria-label={`收起${view.title}任务结果`}
                >
                  <X size={15} />
                </button>
              )}
            </div>
            {expanded && (
              <div className="active-task-detail">
                <span>
                  {[
                    view.active && view.stage,
                    task.message,
                    !running && view.countLabel,
                    task.kind === "increment" &&
                      "主行情步骤，发布日以行情页为准",
                  ]
                    .filter((item) => item && item !== detail)
                    .join(" · ")}
                </span>
                {task.job_id && (
                  <button
                    type="button"
                    className="active-task-details"
                    onClick={() =>
                      onTask ? onTask(task.job_id) : onNavigate("data")
                    }
                    aria-label={`查看${view.title}任务记录`}
                  >
                    任务记录 <ExternalLink size={14} aria-hidden />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {stale && (
        <small className="active-task-read-error" role="status">
          状态读取中断，保留上次回执，稍后自动重读。
          {expanded && activity.error}
        </small>
      )}
    </section>
  );
}
