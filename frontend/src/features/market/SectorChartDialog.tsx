import { hosted } from "../../lib/deployment";
import { inDesk } from "../desk/navigation";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Fullscreen, RefreshCw, Shrink } from "lucide-react";
import { post, requestKey, useApi, usePageActive } from "../../lib/api";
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
  sectorChartIssue,
  sectorChartRequest,
  sectorTaskMatches,
  sectorTaskProgress,
  type SectorChartSelection,
} from "./sectorChartPresentation";
import "./SectorChartDialog.css";

type Props = {
  topic: SectorChartSelection;
  date: string;
  pendingCloseDay?: string;
  onClose: () => void;
  onMembers?: (chartDate: string) => void;
};

export default function SectorChartDialog(props: Props) {
  // A new entry must not inherit a previous board's day, period or task.
  return (
    <SectorChartView
      key={props.topic.topicCode + ":" + props.date}
      {...props}
    />
  );
}

function SectorChartView({
  topic,
  date: openedDate,
  pendingCloseDay,
  onClose,
  onMembers,
}: Props) {
  const desk = inDesk();
  const active = usePageActive();
  const [expanded, setExpanded] = useState(false);
  const dates = useContext(ChartMarketDatesContext);
  const [date, setDate] = useState(openedDate);
  const [period, setPeriod] = useState<"D" | "W" | "M">("D");
  const endpoint = sectorChartRequest(topic.topicCode, date);
  const chart = useApi<Row>(sectorChartRequest(topic.topicCode, date, period));
  const issue = useMemo(
    () =>
      chart.loading || chart.error
        ? ""
        : sectorChartIssue(chart.data, topic.topicCode, date, period),
    [chart.data, chart.loading, chart.error, topic.topicCode, date, period],
  );
  const [taskSnapshot, setTaskSnapshot] = useState<Row | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const requestedEndpoint = useRef(endpoint);
  requestedEndpoint.current = endpoint;
  const progress =
    taskSnapshot && sectorTaskMatches(taskSnapshot, topic.topicCode, date)
      ? sectorTaskProgress(taskSnapshot)
      : submitting
        ? sectorTaskProgress({ status: "submitting" })
        : null;
  const taskId =
    progress?.active && taskSnapshot
      ? taskSnapshot.task_id || taskSnapshot.job_id
      : null;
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
    if (issue || chart.error || !chart.data || chart.loading) return;
    setError("");
    if (!sectorTaskMatches(saved, topic.topicCode, date)) {
      if (!taskId) setTaskSnapshot(null);
      return;
    }
    setTaskSnapshot(saved);
  }, [chart.data, chart.loading, chart.error, issue, topic.topicCode, date]);
  useEffect(() => {
    if (!active || !taskId) return;
    if (task.data) {
      if (!sectorTaskMatches(task.data, topic.topicCode, date, taskId)) {
        setTaskSnapshot(null);
        setError("任务编号、板块或日期与本次选择不一致，已停止读取该任务。");
        return;
      }
      setTaskSnapshot(task.data);
      const view = sectorTaskProgress(task.data);
      if (!view.active) {
        if (view.complete) chart.reload();
        return;
      }
    }
    if (!task.loading) {
      const timer = window.setTimeout(task.reload, task.error ? 3000 : 1500);
      return () => window.clearTimeout(timer);
    }
  }, [
    active,
    taskId,
    task.data,
    task.error,
    task.loading,
    topic.topicCode,
    date,
  ]);
  async function loadHistory() {
    if (
      !endpoint ||
      issue ||
      chart.error ||
      chart.loading ||
      chart.data?.available !== false ||
      submitting ||
      taskId
    )
      return;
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
        if (sectorTaskProgress(result).complete) chart.reload();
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
  const available =
    !chart.loading && !issue && !chart.error && chart.data?.available === true;
  const showChart =
    available || (desk && chart.loading && !chart.error && !issue);
  const compactReceipt = desk && showChart && progress?.complete;
  const busy = submitting || progress?.active;
  const paused = progress?.status === "paused";
  const usingPublishedClose =
    pendingCloseDay && pendingCloseDay !== date && date === openedDate;
  if (!active) return null;
  const dialog = (
    <Modal
      title={
        expanded && showChart
          ? `${topic.name} · ${topic.topicCode} · 板块K线`
          : `${topic.name} · 板块K线`
      }
      onClose={onClose}
      actions={
        <>
          {(!desk || !showChart) && (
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
              setTaskSnapshot(null);
              setShowReceipt(false);
              setSubmitting(false);
              setError("");
              setDate(value);
            }}
            scope="chart"
          />
          {desk && showChart && (
            <button
              type="button"
              className="icon-btn sector-chart-expand"
              aria-pressed={expanded}
              aria-label={expanded ? "退出板块K线全屏" : "全屏查看板块K线"}
              title={expanded ? "退出窗口全屏" : "窗口全屏"}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Shrink size={17} /> : <Fullscreen size={17} />}
            </button>
          )}
        </>
      }
      wide
    >
      <div className="modal-body sector-chart-dialog-body sector-chart-view entry-page-scroll">
        <div className="sector-chart-context">
          <div>
            <span>{topic.topicCode}</span>
            {desk && !topic.proxy && (
              <details className="studio-sector-source">
                <summary>行情口径</summary>
                <p>
                  {topic.notice}
                  。只读本板块已留存的原始指数点位，历史成员另行核验。
                </p>
              </details>
            )}
            <span>同花顺板块指数 · 原始指数点位</span>
            {compactReceipt && (
              <button
                type="button"
                className="link"
                aria-expanded={showReceipt}
                onClick={() => setShowReceipt(!showReceipt)}
              >
                加载记录 · {progress.statusLabel}
              </button>
            )}
          </div>
          {onMembers && (
            <button
              className="btn small entry-members-link"
              onClick={() => onMembers(date)}
            >
              查看成分股
            </button>
          )}
          <button
            className="icon-btn"
            aria-label="刷新板块历史缓存状态"
            title="重新读取当前周期的本地缓存"
            disabled={!endpoint || chart.loading}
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
          !desk && (
            <p className="muted sector-chart-scope">
              {topic.notice}。仅加载本板块，不加载全部板块。
            </p>
          )
        )}
        {error && <ErrorBox message={error} />}
        {issue && (
          <ErrorBox
            message={issue}
            retry={endpoint ? chart.reload : undefined}
          />
        )}
        {chart.error && <ErrorBox message={chart.error} retry={chart.reload} />}
        {progress && (!compactReceipt || (showReceipt && !expanded)) && (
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
        {showChart && endpoint ? (
          <CandleChart
            key={topic.topicCode + date}
            instrumentId={topic.topicCode}
            instrumentKind="index"
            asOf={date}
            dataEndpoint={endpoint}
            sectorRead={{ ...chart, data: available ? chart.data : null }}
            height={680}
            entryFocus
            deskTools={desk}
            controlledPeriod={period}
            onPeriodChange={setPeriod}
          />
        ) : chart.loading ? (
          <Loading />
        ) : (
          !chart.error &&
          !issue && (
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
              {!hosted &&
                chart.data?.available === false &&
                !busy &&
                !paused && (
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
  // The desk resets every descendant button. A portal keeps the page context
  // and modal stack while isolating the chart from those page styles.
  return desk
    ? createPortal(
        <div
          className="sector-chart-layer"
          data-expanded={expanded && showChart}
          onKeyDown={(event) => {
            if (
              expanded &&
              showChart &&
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              (event.target as Element)
                .closest(".modal")
                ?.querySelector(":scope > .sector-chart-view")
            ) {
              event.preventDefault();
              setExpanded(false);
            }
          }}
        >
          {dialog}
        </div>,
        document.body,
      )
    : dialog;
}
