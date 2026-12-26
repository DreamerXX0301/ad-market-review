import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { dateTime, statusText, textValue } from "../../lib/format";
import type { Row } from "../../lib/api";
import { activityStage } from "../../components/taskActivityPresentation";
import "./TaskTimeline.css";

const stages: Record<string, string> = {
  starting: "开始处理",
  queued: "已排队",
  partial: "部分完成",
  succeeded: "已完成",
  "stock-turnover-v1": "换手核验",
  "stock-market-turnover-v1": "逐股核对",
  "stock-market-turnover-v1-hold": "来源保护",
  "stock-market-turnover-v1-retry": "自动重试",
  "stock-market-turnover-v1-day": "整日核验",
  "stock-turnover-lookup-v1": "查询索引",
  "stock-turnover-v1-gap": "换手缺口",
  "stock-study-v1": "指标预热",
  "stock-tape-v1": "图表留存",
  "stock-rate-day-v1-valuation": "当日估值",
  "stock-rate-day-v1-group": "分批核对",
  "stock-rate-day-v1-review": "个股复核",
  "stock-rate-day-v1-stop": "来源保护",
  "stock-rate-day-v1-sina-hold": "暂停新浪复核",
  "stock-rate-day-v1-result": "当日结果",
  "stock-rate-close-v1": "收盘换手",
  "stock-rate-close-v1-stopped": "停止核对",
  "stock-focus-v1": "重点股核验",
  "company-verification-v1": "公司资料",
};
export function stageLabel(stage?: string) {
  if (!stage) return "任务进度";
  return (
    stages[stage.split(":")[0]] ||
    statusText[stage] ||
    activityStage(stage, "任务进度")
  );
}
export function timelineEntries(logs: (Row | string)[]) {
  return logs
    .slice(-100)
    .map((log, i) => {
      const row = typeof log === "string" ? { message: log } : log;
      const message = row.message || row.content || "";
      const stage = String(row.stage || "");
      const tone =
        row.level === "error" || stage === "failed"
          ? "error"
          : row.level === "warning" || stage === "partial"
            ? "warn"
            : stage === "succeeded"
              ? "ok"
              : "";
      return {
        key: row.seq ?? i,
        label: stageLabel(stage),
        message: textValue(message),
        time: dateTime(
          row.time || row.created_at || row.recorded_at || row.occurred_at_ms,
        ),
        dispatch:
          !tone && stage === "starting" && message === "工作进程已领取任务",
        tone,
      };
    })
    .reverse();
}

export default function TaskTimeline({
  active,
  logs,
  total,
}: {
  active: boolean;
  logs: (Row | string)[];
  total?: number;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [showAll, show] = useState(false);
  const events = timelineEntries(logs);
  const hidden = events.filter((e) => e.dispatch).length;
  const compact = hidden > 0 && hidden < events.length;
  const visible =
    showAll || !compact ? events : events.filter((e) => !e.dispatch);
  const sameDay =
    events.length > 0 &&
    events.every((e) => e.time.split(" ")[0] === events[0].time.split(" ")[0]);
  return (
    <details className="job-timeline" open={expanded ?? active}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          setExpanded(!(expanded ?? active));
        }}
      >
        <b>阶段日志</b>
        <span>
          {total && total > events.length
            ? "最近 " + events.length + " / 共 " + total + " 条"
            : "共 " + events.length + " 条"}
        </span>
        <ChevronDown size={15} />
      </summary>
      <div className="job-timeline-tools">
        <span>
          {sameDay && events[0].time.includes(" ")
            ? events[0].time.split(" ")[0] + " · "
            : ""}
          最新在前
        </span>
        {compact && (
          <button
            type="button"
            className="link"
            aria-pressed={showAll}
            onClick={() => show(!showAll)}
          >
            {showAll ? "收起" : "显示"} {hidden} 条调度记录
          </button>
        )}
      </div>
      <ol>
        {visible.map((e) => (
          <li key={e.key} data-tone={e.tone}>
            <time title={e.time}>
              {sameDay ? e.time.split(" ")[1] || e.time : e.time}
            </time>
            <span>{e.label}</span>
            <div>{e.message === e.label ? "" : e.message}</div>
          </li>
        ))}
      </ol>
      {!events.length && <p>当前阶段还没有记录。</p>}
    </details>
  );
}
