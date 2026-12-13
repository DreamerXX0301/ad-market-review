import { hosted } from "../../lib/deployment";
import { inDesk } from "../desk/navigation";
import { useContext, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { post, requestKey, useApi } from "../../lib/api";
import type { Row } from "../../lib/api";
import { CandleChart } from "../../components/DeferredCharts";
import MarketDatePicker, {
  ChartMarketDatesContext,
} from "../../components/MarketDatePicker";
import {
  Badge,
  Empty,
  ErrorBox,
  Loading,
  Modal,
  Spinner,
  Warning,
} from "../../components/UI";
import {
  sectorChartRequest,
  sectorTaskMatches,
  sectorTaskProgress,
} from "./sectorChartPresentation";

export default function SectorChartDialog({
  topic,
  date: openedDate,
  pendingCloseDay,
  onClose,
  onMembers,
}: {
  topic: { topicCode: string; name: string; proxy: boolean; notice: string };
  date: string;
  pendingCloseDay?: string;
  onClose: () => void;
  onMembers?: (chartDate: string) => void;
}) {
  const dates = useContext(ChartMarketDatesContext);
  const [dateChoice, setDateChoice] = useState<{
    scope: string;
    value: string;
  } | null>(null);
  const scope = `${topic.topicCode}:${openedDate}`;
  const date = dateChoice?.scope === scope ? dateChoice.value : openedDate;
  const [period, setPeriod] = useState<"D" | "W" | "M">("D");
  const endpoint = sectorChartRequest(topic.topicCode, date);
  const chart = useApi<Row>(endpoint ? endpoint + "&period=D" : null);
  const [taskId, setTaskId] = useState("");
  const [taskSnapshot, setTaskSnapshot] = useState<Row | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const requestedEndpoint = useRef(endpoint);
  requestedEndpoint.current = endpoint;
  const task = useApi<Row>(
    taskId ? `/tasks/${encodeURIComponent(taskId)}` : null,
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const saved = chart.data?.task;
    if (!sectorTaskMatches(saved, topic.topicCode, date)) return;
    setTaskSnapshot(saved);
    if (sectorTaskProgress(saved).active)
      setTaskId(saved.task_id || saved.job_id);
  }, [chart.data, topic.topicCode, date]);
  useEffect(() => {
    if (!taskId) return;
    if (task.data && !sectorTaskMatches(task.data, topic.topicCode, date)) {
      setTaskId("");
      setTaskSnapshot(null);
      setError("任务返回的板块或日期与本次选择不一致，已停止读取该任务。");
      return;
    }
    if (task.data && sectorTaskMatches(task.data, topic.topicCode, date)) {
      setTaskSnapshot(task.data);
      const view = sectorTaskProgress(task.data);
      if (!view.active) {
        setTaskId("");
        if (view.complete) chart.reload();
        return;
      }
    }
    if (!task.loading) {
      const timer = window.setTimeout(task.reload, task.error ? 3000 : 1500);
      return () => window.clearTimeout(timer);
    }
  }, [taskId, task.data, task.error, task.loading, topic.topicCode, date]);
  async function loadHistory() {
    if (!endpoint || submitting || taskId) return;
    setError("");
    setSubmitting(true);
    try {
      const result = await post<Row>("/market/sector-chart/jobs", {
        topic_code: topic.topicCode,
        date,
        request_key: requestKey(),
      });
      if (!mounted.current || requestedEndpoint.current !== endpoint) return;
      if (result.cache_hit === true) chart.reload();
      else if (sectorTaskMatches(result, topic.topicCode, date)) {
        setTaskSnapshot(result);
        const view = sectorTaskProgress(result);
        if (view.active) setTaskId(result.task_id || result.job_id);
        else if (view.complete) chart.reload();
      } else
        setError("任务返回的板块或日期与本次选择不一致，已停止展示该任务。");
    } catch (reason) {
      if (mounted.current && requestedEndpoint.current === endpoint)
        setError(
          reason instanceof Error ? reason.message : "未能提交板块历史任务",
        );
    } finally {
      if (mounted.current && requestedEndpoint.current === endpoint)
        setSubmitting(false);
    }
  }
  const progress = taskSnapshot
    ? sectorTaskProgress(taskSnapshot)
    : submitting
      ? sectorTaskProgress({ status: "submitting" })
      : null;
  const available =
    chart.data?.available === true &&
    Array.isArray(chart.data?.bars) &&
    chart.data.bars.length > 0;
  const busy = submitting || !!taskId || progress?.active;
  const paused = progress?.status === "paused";
  const usingPublishedClose =
    pendingCloseDay && pendingCloseDay !== date && date === openedDate;
  return (
    <Modal
      title={`${topic.name} · 板块K线`}
      onClose={onClose}
      actions={
        <>
          {!inDesk() && (
            <div className="segmented" role="group" aria-label="板块K线周期">
              {(["D", "W", "M"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  className={value === period ? "active" : ""}
                  aria-pressed={value === period}
                  onClick={() => setPeriod(value)}
                >
                  {value === "D" ? "日 K" : value === "W" ? "周 K" : "月 K"}
                </button>
              ))}
            </div>
          )}
          <MarketDatePicker
            dates={dates}
            value={date}
            onChange={(value) => {
              if (value === date) return;
              requestedEndpoint.current = sectorChartRequest(
                topic.topicCode,
                value,
              );
              setTaskId("");
              setTaskSnapshot(null);
              setSubmitting(false);
              setError("");
              setDateChoice({ scope, value });
            }}
            scope="chart"
          />
        </>
      }
      wide
    >
      <div className="modal-body sector-chart-dialog-body entry-page-scroll">
        {onMembers && (
          <button
            className="btn small entry-members-link"
            onClick={() => onMembers(date)}
          >
            查看成分股
          </button>
        )}
        <div className="sector-chart-context">
          <div>
            <span>{topic.topicCode}</span>
            {inDesk() && !topic.proxy && (
              <details className="studio-sector-source">
                <summary>行情口径</summary>
                <p>{topic.notice}。仅加载本板块，不加载全部板块。</p>
              </details>
            )}
            <span>同花顺板块指数 · 原始指数点位</span>
          </div>
          <button
            className="icon-btn"
            aria-label="刷新板块历史缓存状态"
            onClick={chart.reload}
          >
            <RefreshCw size={15} />
          </button>
        </div>
        {usingPublishedClose && (
          <Warning>
            从 {pendingCloseDay} 的盘面打开，K 线截至 {date} 已发布收盘。
          </Warning>
        )}
        {topic.proxy ? (
          <Warning>{topic.notice}</Warning>
        ) : (
          !inDesk() && (
            <p className="muted sector-chart-scope">
              {topic.notice}。仅加载本板块，不加载全部板块。
            </p>
          )
        )}
        {error && <ErrorBox message={error} />}
        {chart.error && <ErrorBox message={chart.error} retry={chart.reload} />}
        {progress && (
          <div className="sector-chart-task" role="status" aria-live="polite">
            <div className="sector-chart-task-heading">
              <strong>
                {progress.active && <Spinner />}
                {progress.stage}
              </strong>
              <Badge tone={progress.tone}>
                {progress.statusLabel} · {progress.progressLabel}
              </Badge>
            </div>
            <div
              className={
                "sector-chart-meter " +
                (progress.progress === null ? "indeterminate" : "")
              }
              role="progressbar"
              aria-label="板块历史加载进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.progress ?? undefined}
              aria-valuetext={progress.progressLabel + "，" + progress.stage}
            >
              <i
                style={
                  progress.progress === null
                    ? undefined
                    : { width: progress.progress + "%" }
                }
              />
            </div>
            <p>{progress.message}</p>
            {task.error && (
              <small>
                状态读取暂时失败：{task.error}。已保留上次进度，将自动重试。{" "}
                <button className="link" onClick={task.reload}>
                  立即重试
                </button>
              </small>
            )}
            {taskSnapshot && taskSnapshot.logs?.length > 0 && (
              <details>
                <summary>执行记录 · {taskSnapshot.logs.length} 条</summary>
                <ol>
                  {taskSnapshot.logs.map((record: Row, index: number) => (
                    <li key={record.seq ?? index}>
                      <span>
                        {
                          sectorTaskProgress({
                            status: taskSnapshot.status,
                            stage: record.stage,
                          }).stage
                        }
                      </span>
                      <span>{record.message}</span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </div>
        )}
        {chart.loading && !chart.data ? (
          <Loading />
        ) : available && endpoint ? (
          <CandleChart
            key={topic.topicCode + date}
            instrumentId={topic.topicCode}
            instrumentKind="index"
            asOf={date}
            dataEndpoint={endpoint}
            initialChart={{ endpoint, data: chart.data! }}
            height={680}
            entryFocus
            deskTools={inDesk()}
            controlledPeriod={period}
            onPeriodChange={setPeriod}
          />
        ) : (
          !chart.error && (
            <div className="sector-chart-empty">
              <Empty
                title={
                  busy
                    ? "正在加载这个板块的历史K线"
                    : "该观察日尚无已核验的板块历史K线"
                }
                description={
                  chart.data?.unavailable_reason ||
                  (hosted
                    ? "公开站点仅展示已留存的板块历史。"
                    : "手动加载近五年历史后，可查看日K、周K、月K及技术指标；实际范围以来源返回并核验的历史为准。")
                }
              />
              {!hosted && !busy && !paused && (
                <button
                  className="btn primary"
                  onClick={loadHistory}
                  disabled={!endpoint}
                >
                  {progress?.status === "failed" ||
                  progress?.status === "cancelled" ||
                  progress?.status === "canceled"
                    ? "重新加载板块历史K线"
                    : "加载板块历史K线"}
                </button>
              )}
              {paused && (
                <p className="muted">
                  该任务已暂停，请在数据中心手动继续；这里不会自动恢复。
                </p>
              )}
            </div>
          )
        )}
      </div>
    </Modal>
  );
}
