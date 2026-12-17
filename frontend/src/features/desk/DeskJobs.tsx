import { useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ErrorBox, Loading, Status } from "../../components/UI";
import { incrementSourceRetryView } from "../../components/incrementProgress";
import WorkspaceTaskSummary from "../../components/WorkspaceTaskSummary";
import type { Row } from "../../lib/api";
import {
  dateTime,
  duration,
  integer,
  statusText,
  textValue,
} from "../../lib/format";
import {
  JobControls,
  taskChainState,
  type DataCenterModel,
} from "../data/DataCenter";
import {
  dataTaskTitle,
  sectorChartsTaskProgress,
} from "../data/dataPresentation";
import {
  historyRows,
  phases,
  taskTypes,
  jobId,
  previewData,
} from "./centerData";
import { Destination, Field } from "./DeskControls";
import { taskProgress as pct } from "./coverageData";
import { DataRows, FindInput, Fold, Head, Metrics, Note } from "./Prototype";

type Props = {
  model: DataCenterModel;
  expand: (v: boolean) => void;
  taskOpen: boolean;
  selectJob: (id: string, follow?: boolean) => void;
};
const extendedTypes = [
  "research",
  "backtest",
  "selection",
  "tracking",
  "other",
];
const submitted = (row: Row) => {
  const value = row.created_at ?? row.created_at_ms;
  return typeof value === "string" ? Date.parse(value) : value;
};
const started = (row: Row) => dateTime(row.created_at ?? row.created_at_ms);
const accepted = (row: Row) => integer(row.row_count ?? row.accepted_rows);
const mark = (row: Row) => (
  <span className="row wrap">
    <Status value={row.display_status || row.status} />
    {row.display_status && row.status !== row.display_status && (
      <small className="meta">
        执行记录 · {statusText[row.status] || row.status}
      </small>
    )}
  </span>
);
const reason = (r: Row) => {
  const retry = incrementSourceRetryView(r);
  return retry
    ? [retry.title, retry.evidence].filter(Boolean).join(" · ")
    : r.coverage_summary || r.message;
};

function TaskDetail({
  m,
  job: r,
  select,
}: {
  m: DataCenterModel;
  job: Row;
  select: (id: string, follow?: boolean) => void;
}) {
  const [cancel, confirm] = useState(false);
  const sectors = sectorChartsTaskProgress(r),
    retry = incrementSourceRetryView(r);
  const logs: Row[] = r.logs || r.events || [];
  const current = jobId(r) === m.selectedId;
  const locked = !!m.busy || !m.active || !current || previewData;
  const act = (id: string, action: string) => {
    if (locked || id !== m.selectedId) return;
    if (action === "cancel" && !cancel) {
      confirm(true);
      return;
    }
    confirm(false);
    void m.taskAction(id, action);
  };
  return (
    <div className="ui-job-body stack">
      <div className="spread wrap">
        <div>
          <h3>{dataTaskTitle(r)}</h3>
          <p className="meta">{jobId(r)}</p>
        </div>
        {mark(r)}
      </div>
      <Metrics
        inset
        rows={[
          [
            "目标日期",
            r.target_date || r.business_date || "—",
            started(r) + " 提交",
          ],
          [
            "总进度",
            pct(r.progress ?? r.progress_pct),
            "总历时 " + duration(r.duration_ms),
          ],
          [
            "阶段进度",
            pct(r.stage_progress),
            "实际批次 " +
              integer(r.actual_completed_batches) +
              " / " +
              integer(r.actual_total_batches),
          ],
          [
            "已接受记录",
            accepted(r),
            m.selectedActive ? "每 2 秒更新" : "以实际回执为准",
          ],
        ]}
      />
      <div className="vlist">
        {typeof r.progress === "number" && (
          <progress
            aria-label="任务总进度"
            max={100}
            value={Math.max(0, Math.min(100, r.progress))}
          />
        )}
        <p>
          {retry?.title || statusText[r.stage] || r.stage || "阶段待读取"} ·{" "}
          {r.message || "等待任务回报"}
        </p>
      </div>
      {m.selectedActive && r.estimate && (
        <p className="meta">
          {r.estimate.remaining_min_ms != null &&
          r.estimate.remaining_max_ms != null
            ? "预计剩余 " +
              duration(r.estimate.remaining_min_ms) +
              " 至 " +
              duration(r.estimate.remaining_max_ms) +
              " · 参考同类任务 " +
              integer(r.estimate.sample_count) +
              " 次"
            : r.estimate.reason || "预计剩余时间待核验"}
        </p>
      )}
      {retry && (
        <Note warm>
          {retry.evidence} {retry.next}
        </Note>
      )}
      <WorkspaceTaskSummary workspace={r.workspace} />
      {r.coverage_summary && <Note>{r.coverage_summary}</Note>}
      {sectors && (
        <div className="report-chunk ui-plan">
          <h3>板块核验</h3>
          <Metrics
            inset
            rows={[
              [
                "已处理",
                integer(sectors.completed) + " / " + integer(sectors.total),
              ],
              ["已接受", integer(sectors.available)],
              ["失败", integer(sectors.failed)],
              ["缓存复验", integer(sectors.cached)],
            ]}
          />
          <p>
            实际请求 {integer(sectors.requested)} · 来源阻断未请求{" "}
            {integer(sectors.unrequested)} · 完整 {integer(sectors.complete)} ·
            历史窗口有缺项 {integer(sectors.partial)}
          </p>
          {sectors.collectionComplete === true &&
            sectors.historyComplete === false && (
              <Note>全库均有可用 K 线，部分历史覆盖受来源滚动边界等限制。</Note>
            )}
        </div>
      )}
      {m.waitingForChild && (
        <Note>
          当前阶段已发布，仍在等待下一阶段排队。按授权链日志继续核对。
        </Note>
      )}
      {m.chain.state === "blocked" && (
        <Note warm>
          后续阶段未排队 · {m.chain.reason}。保留本阶段已发布结果。
        </Note>
      )}
      {m.chain.nextTaskId && (
        <Destination
          title="查看下一阶段"
          sub={m.chain.nextTaskId}
          action={() => select(m.chain.nextTaskId!)}
        />
      )}
      {r.retry_of_job_id && (
        <Destination
          title="原始任务"
          sub={r.retry_of_job_id}
          action={() => select(r.retry_of_job_id)}
        />
      )}
      {(r.error || r.error_summary) && (
        <ErrorBox message={textValue(r.error || r.error_summary)} />
      )}
      <Fold
        title="阶段日志"
        expanded={m.selectedActive}
        meta={
          "最近 " +
          Math.min(100, logs.length) +
          " 条 / 共 " +
          (r.log_count ?? logs.length) +
          " 条"
        }
      >
        <ol className="ui-job-logs">
          {logs.slice(-100).map((log, i) => (
            <li key={log.seq || i}>
              <div className="spread wrap">
                <b>{log.stage || "记录"}</b>
                <time className="meta">
                  {dateTime(
                    log.time ||
                      log.created_at ||
                      log.recorded_at ||
                      log.occurred_at_ms,
                  )}
                </time>
              </div>
              <p>
                {typeof log === "string"
                  ? log
                  : log.message || log.content || textValue(log)}
              </p>
            </li>
          ))}
        </ol>
        {!logs.length && <p className="sub">当前阶段尚无已记录日志。</p>}
      </Fold>
      {cancel && m.selectedActive && (
        <div role="alert" className="report-chunk ui-plan">
          <h3>确认取消此任务？</h3>
          <p>在安全批次边界停止，取消后不会自动继续。</p>
          <div className="elastic">
            <button
              type="button"
              className="btn"
              onClick={() => confirm(false)}
            >
              保留任务
            </button>
            <button
              type="button"
              className="btn gold"
              disabled={locked}
              onClick={() => act(jobId(r), "cancel")}
            >
              确认取消任务
            </button>
          </div>
        </div>
      )}
      <fieldset
        className="ui-job-controls"
        disabled={locked || (cancel && m.selectedActive)}
      >
        <JobControls
          task={r}
          onAction={act}
          noonHref={r.target_date ? "#noon?date=" + r.target_date : m.noonHref}
          initialization={m.data?.initialization}
          sectorInitialization={m.data?.sector_charts?.initialization}
        />
      </fieldset>
      <p className="meta">
        继续沿用原授权范围，重试另建关联任务。显式暂停和取消后不自动继续。
      </p>
    </div>
  );
}

export function DeskJobs({ model: m, taskOpen, expand, selectJob }: Props) {
  const [q, search] = useState(""),
    [phase, setPhase] = useState("all"),
    [kind, setKind] = useState("all");
  const top = useRef<HTMLElement>(null);
  const current =
    m.recent.find((r) => ["running", "pending", "queued"].includes(r.status)) ||
    (m.pendingHistoryChain &&
      m.recent.find(
        (r) =>
          [
            "succeeded",
            "success",
            "completed",
            "no_change",
            "partial",
          ].includes(r.status) && taskChainState(r).state === "pending",
      ));
  const chosen =
    m.task.data && jobId(m.task.data) === m.selectedId ? m.task.data : null;
  const rows = historyRows(m.displayedHistory, phase, kind, q);
  const reset = () => {
    setPhase("all");
    setKind("all");
    search("");
    m.setShowAllJobs(false);
  };
  const pick = (id: string, follow = false) => {
    m.setError("");
    m.setSelectedId(id);
    m.setFollowChain(follow);
    expand(true);
    top.current?.scrollIntoView({ block: "start" });
  };
  const choose = (id: string) => {
    setKind(id);
    if (extendedTypes.includes(id)) m.setShowAllJobs(true);
  };
  const refresh = () => {
    m.history.reload();
    if (m.selectedId) m.task.reload();
    m.result.reload();
  };
  return (
    <div className="stack">
      <section
        className="card ui-active-task"
        ref={top}
        data-desk-section="当前任务"
      >
        <Head
          title={taskOpen ? "任务详情" : "当前任务"}
          side={
            <span className="tag">
              {current ? "有任务运行或等待衔接" : "最近记录"}
            </span>
          }
        >
          <div className="elastic">
            {current && (!m.followChain || jobId(current) !== m.selectedId) && (
              <button
                type="button"
                className="btn small"
                onClick={() => selectJob(jobId(current), true)}
              >
                查看当前运行链
              </button>
            )}
            <button
              type="button"
              className="btn small"
              disabled={m.task.loading || m.history.loading}
              onClick={refresh}
            >
              <RefreshCw size={14} />
              刷新任务
            </button>
            {chosen && (
              <button
                type="button"
                className="link"
                onClick={() => expand(!taskOpen)}
              >
                {taskOpen ? "收起详情" : "阶段详情"}
              </button>
            )}
          </div>
        </Head>
        {m.task.error ? (
          <ErrorBox message={m.task.error} retry={m.task.reload} />
        ) : chosen ? (
          taskOpen ? (
            <TaskDetail key={m.selectedId} m={m} job={chosen} select={pick} />
          ) : (
            <div className="padx pb">
              <Destination
                title={dataTaskTitle(chosen)}
                sub={
                  (chosen.target_date || started(chosen)) +
                  " · " +
                  pct(chosen.progress ?? chosen.progress_pct) +
                  " · " +
                  duration(chosen.duration_ms)
                }
                end={mark(chosen)}
                action={() => expand(true)}
              />
            </div>
          )
        ) : m.task.loading ? (
          <Loading />
        ) : (
          <div className="padx pb">
            <Note>暂无选定任务，点击下方记录可查看阶段详情。</Note>
          </div>
        )}
        {!m.followChain && current && (
          <div className="footnote">
            查阅历史时，运行任务与链式状态仍每 2 秒刷新，不会强制跳转。
          </div>
        )}
      </section>
      <section className="card" data-desk-section="任务记录">
        <Head
          title="任务记录"
          side={
            <span className="tag">
              {m.history.error
                ? "读取失败"
                : m.history.data
                  ? rows.length + " 条"
                  : "待读取"}
            </span>
          }
        >
          <button
            type="button"
            className="icon small"
            disabled={m.history.loading}
            aria-label="刷新同步历史"
            onClick={m.history.reload}
          >
            <RefreshCw size={15} />
          </button>
        </Head>
        <div className="padx pb vlist">
          <div className="toolbar">
            <Field
              short
              label="任务状态"
              items={phases}
              value={phase}
              change={setPhase}
            />
            <Field
              short
              label="任务类型"
              items={taskTypes}
              value={kind}
              change={choose}
            />
            <FindInput label="任务、日期或编号" value={q} change={search} />
            <button type="button" className="btn small" onClick={reset}>
              重置
            </button>
          </div>
          <label className="ui-check">
            <input
              type="checkbox"
              checked={m.showAllJobs}
              onChange={(e) => {
                m.setShowAllJobs(e.target.checked);
                if (!e.target.checked && extendedTypes.includes(kind))
                  setKind("all");
              }}
            />
            包括策略、回测与研究后台任务
          </label>
          {phase === "awaiting" && (
            <Note>
              发布后如有未确认的盘后结果，统一在增量锁定窗口核对。部分覆盖不代表等待确认。
            </Note>
          )}
          {phase === "partial" && (
            <p className="sub">
              按原始执行记录筛选，已验收可用结果仍保留覆盖说明。
            </p>
          )}
        </div>
        {m.history.error ? (
          <ErrorBox message={m.history.error} retry={m.history.reload} />
        ) : m.history.loading && !m.history.data ? (
          <Loading />
        ) : (
          <DataRows<Row>
            caption="同步历史"
            align={{ 1: "left", 7: "left", 8: "center" }}
            sortBy={[
              (r) => dataTaskTitle(r),
              (r) => statusText[r.display_status || r.status] || r.status,
              (r) => r.target_date,
              (r) => r.progress ?? r.progress_pct,
              (r) => r.duration_ms,
              (r) => r.row_count ?? r.accepted_rows,
              submitted,
              reason,
              jobId,
            ]}
            key={[phase, kind, q, m.showAllJobs].join(":")}
            rows={rows}
            size={18}
            heads={[
              "任务类型",
              "执行状态",
              "目标日期",
              "进度",
              "总历时",
              "已接受",
              "提交时间",
              "结果与缺口",
              "任务编号",
            ]}
            rowKey={jobId}
            reset={reset}
            cells={(r) => [
              <button
                type="button"
                className={
                  "link " + (jobId(r) === m.selectedId ? "chosen" : "")
                }
                onClick={() => pick(jobId(r))}
              >
                {dataTaskTitle(r)}
              </button>,
              mark(r),
              r.target_date,
              pct(r.progress ?? r.progress_pct),
              duration(r.duration_ms),
              accepted(r),
              started(r),
              <span className="ui-result">{reason(r)}</span>,
              <button
                className="link"
                title={jobId(r)}
                type="button"
                onClick={() => pick(jobId(r))}
              >
                {jobId(r).slice(0, 12)}
              </button>,
            ]}
          />
        )}
        <div className="footnote">
          最近 200
          条后台任务中的记录。进度表示处理进度，数据缺口以回执为准。总历时包含排队和暂停。关闭浏览器不会取消任务，刷新仅重读。
        </div>
      </section>
    </div>
  );
}
