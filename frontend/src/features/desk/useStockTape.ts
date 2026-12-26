import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  api,
  post,
  requestKey,
  useApi,
  usePageActive,
  type Row,
} from "../../lib/api";
import { hosted } from "../../lib/deployment";
import { activityStage } from "../../components/taskActivityPresentation";
import { useRecentNotices } from "./useRecentNotices";
import type { MinuteDisplay, TapeScope, TapeData } from "./stockTapeModel";

type TapeTask = NonNullable<TapeData["task"]>;

function tapeMessage(value?: string | null) {
  if (!value) return null;
  return /failed to fetch|load failed|networkerror|network request failed/i.test(
    value,
  )
    ? "暂时无法连接本机服务，已保存的资料不受影响。"
    : value;
}

function pendingProgress(job: Row): TapeTask | null {
  if (
    !job.job_id ||
    !["running", "queued"].includes(job.status) ||
    typeof job.phase !== "string" ||
    !Number.isFinite(job.accepted_batches)
  )
    return null;
  return {
    job_id: job.job_id,
    status: job.status,
    phase: job.phase,
    accepted_batches: job.accepted_batches,
  };
}

function minuteDates(tape: TapeData | null) {
  return (["m1", "m5", "intraday"] as const).flatMap((key) =>
    (tape?.[key].sessions || []).map(
      (s) => key + "|" + s.date + "|" + s.bars?.length,
    ),
  );
}

const widePanels = { chips: true, rail: true, folded: false };
const narrowPanels = { chips: false, rail: false, folded: false };

export function useStockTape(
  enabled: boolean,
  id: string,
  day?: string,
  snapshot?: string,
  onMask?: (value: boolean) => void,
  confirmed = true,
) {
  // Switching D/W/M temporarily removes the price response. Keep the same
  // in-drawer read alive, but never render it or issue a job until the new
  // response confirms the exact day and snapshot again.
  const prior = useRef<{ id: string; day: string; snapshot: string } | null>(
    null,
  );
  const retained =
    !confirmed && prior.current?.id === id && prior.current.day === day
      ? prior.current.snapshot
      : undefined;
  useLayoutEffect(() => {
    if (
      !enabled ||
      !day ||
      id !== prior.current?.id ||
      day !== prior.current?.day
    )
      prior.current = null;
    if (enabled && day && snapshot && confirmed)
      prior.current = { id, day, snapshot };
  }, [enabled, id, day, snapshot, confirmed]);
  const bound = snapshot || retained;
  const current = enabled && day && bound ? id + "|" + day + "|" + bound : "";
  const path = current
    ? "/market/stock-tape?instrument_id=" +
      encodeURIComponent(id) +
      "&date=" +
      day
    : null;
  const read = useApi<TapeData>(path, [current]),
    active = usePageActive();
  const target = useRef(current);
  target.current = current;
  const tried = useRef("");
  const [submitted, setSubmitted] = useState<{
    key: string;
    job?: string;
    scope: TapeScope | "chart";
    before?: Set<string>;
  } | null>(null);
  const [pending, setPending] = useState("");
  const [watch, setWatch] = useState<{ key: string; task: TapeTask } | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState<TapeData | null>(null);
  const [issue, setIssue] = useState("");
  const [minute, chooseMinute] = useState<MinuteDisplay | null>(null);
  const [minuteDate, chooseDate] = useState<string>();
  // A mobile drawer can only show one panel. Keep it separate from the
  // wide layout so rotating back restores the previous pair exactly.
  const [wide, setWide] = useState(widePanels);
  const [narrow, setNarrow] = useState(narrowPanels);
  // Keep the chosen price bucket and alignment when the minute view unmounts the plot.
  const [chipRight, setChipRight] = useState(true);
  const [chipCents, setChipCents] = useState<1 | 5>(1);
  // A chart may be reused across stocks. Dates, snapshots and price-basis
  // changes are still the same page and must respect the user's choices.
  const page = enabled ? id : null;
  const [panelPage, setPanelPage] = useState(page);
  useLayoutEffect(() => {
    if (panelPage === page) return;
    setPanelPage(page);
    setWide(widePanels);
    setNarrow(narrowPanels);
  }, [page, panelPage]);
  const [masked, mask] = useState(false);
  useLayoutEffect(() => {
    onMask?.(enabled && !!minute && masked);
    return () => onMask?.(false);
  }, [enabled, minute, masked, onMask]);
  // CSS and innerWidth can disagree by a scrollbar gutter in WebKit.
  const [layout] = useState(() => window.matchMedia("(min-width: 1050px)"));
  const [compact, setCompact] = useState(!layout.matches);
  useLayoutEffect(() => {
    if (!enabled) return;
    const resize = () => setCompact(!layout.matches);
    layout.addEventListener("change", resize);
    resize();
    return () => layout.removeEventListener("change", resize);
  }, [enabled, layout]);
  useEffect(() => {
    setIssue("");
    setPending("");
    setWatch(null);
    tried.current = "";
    setSubmitted(null);
  }, [current]);
  useEffect(() => {
    mask(false);
    chooseMinute(null);
    chooseDate(undefined);
  }, [id, day, enabled]);
  const data = read.data;
  const mismatch =
    !!data &&
    (data.version !== "stock-tape-v1" ||
      data.instrument_id !== id ||
      data.snapshot_id !== bound ||
      data.as_of !== day ||
      !data.intraday ||
      !data.m1 ||
      !data.m5 ||
      !data.chips ||
      !data.notices);
  const tape = mismatch || !confirmed || !current || read.error ? null : data;
  const task = tape && watch?.key === current ? watch.task : tape?.task;
  const running = task?.status === "queued" || task?.status === "running";
  const watchedId = running ? task.job_id : undefined;
  const paused = task?.status === "paused";
  // The task receipt can finish one render before useApi marks its next
  // read as loading. Keep the old chart usable without flashing a retry.
  const updating = !!tape && refreshing === tape;
  const busy = !!pending || running || updating;
  useEffect(() => {
    if (refreshing && (read.data !== refreshing || read.error))
      setRefreshing(null);
  }, [refreshing, read.data, read.error]);
  useEffect(() => {
    // Worker receipts become chart data only at completion. Poll the
    // existing bounded task view without rereading every original in flight.
    if (
      !active ||
      !current ||
      !watchedId ||
      hosted ||
      read.loading ||
      read.error
    )
      return;
    const endpoint =
      "/tasks/" + encodeURIComponent(watchedId) + "?view=workbench";
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let checking = false;
    let first = true;
    const visible = () =>
      !signal.aborted && !document.hidden && target.current === current;
    function schedule() {
      window.clearTimeout(timer);
      if (!checking && visible())
        timer = window.setTimeout(check, first ? 850 : 1500);
    }
    async function check() {
      if (!visible()) return;
      checking = true;
      first = false;
      let progress: TapeTask | null = null;
      try {
        const job = await api<Row>(endpoint, { signal, cache: "no-store" });
        if (
          job.job_id === watchedId &&
          job.target_date === day &&
          job.parameters?.operation === "stock_tape"
        )
          progress = pendingProgress(job);
      } catch {
        // Fall back to the full verified chart if a progress read fails.
      } finally {
        checking = false;
      }
      if (!visible()) return;
      if (progress) {
        setWatch({ key: current, task: progress });
        schedule();
      } else {
        setWatch(null);
        setRefreshing(read.data);
        read.reload();
      }
    }
    schedule();
    window.addEventListener("visibilitychange", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("visibilitychange", schedule);
    };
  }, [
    active,
    current,
    day,
    watchedId,
    read.loading,
    read.error,
    read.data,
    read.reload,
  ]);
  const needsChart =
    tape?.opening?.enabled === true &&
    Array.isArray(tape.opening.missing) &&
    tape.opening.missing.length > 0;
  useEffect(() => {
    if (
      !active ||
      !current ||
      !needsChart ||
      hosted ||
      busy ||
      read.loading ||
      tried.current === current ||
      (task && task.status !== "succeeded" && task.status !== "partial")
    )
      return;
    // Rapid stock navigation cancels the pending timer. Each qualifying
    // chart also has one idempotent request identity on the server.
    function submit() {
      if (
        target.current !== current ||
        tried.current === current ||
        document.hidden
      )
        return;
      tried.current = current;
      void load("chart");
    }
    let timer: number | undefined;
    function schedule() {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(submit, 420);
    }
    schedule();
    window.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("visibilitychange", schedule);
    };
  }, [current, needsChart, active, busy, read.loading, task?.status, hosted]);
  async function load(scope: TapeScope | "chart") {
    if (!current || !confirmed || busy || paused || hosted || mismatch) return;
    tried.current = current;
    const request = {
      key: current,
      scope,
      before: scope === "minutes" ? new Set(minuteDates(tape)) : undefined,
    };
    setSubmitted(request);
    setPending(current);
    setIssue("");
    try {
      const result = await post<Row>("/market/stock-tape/jobs", {
        instrument_id: id,
        date: day,
        scope,
        ...(scope === "chart"
          ? { trigger: "open", snapshot_id: snapshot }
          : { request_key: requestKey() }),
      });
      if (target.current !== current) return;
      const matches = result.cache_hit
        ? result.instrument_id === id && result.as_of === day
        : result.job_id &&
          result.parameters?.instrument_id === id &&
          result.parameters?.operation === "stock_tape" &&
          result.target_date === day;
      if (!matches) {
        setIssue("任务回执与当前证券或日期不符，请刷新后查看");
        return;
      }
      setSubmitted(
        result.cache_hit ? null : { ...request, job: result.job_id },
      );
      const progress = !result.cache_hit && pendingProgress(result);
      if (progress) setWatch({ key: current, task: progress });
      else {
        setRefreshing(read.data);
        read.reload();
      }
    } catch (error) {
      if (target.current === current)
        setIssue(error instanceof Error ? error.message : "提交失败，请重试");
    } finally {
      if (target.current === current) setPending("");
    }
  }
  const attempt =
    submitted?.key === current &&
    (!submitted.job || submitted.job === task?.job_id)
      ? submitted
      : null;
  const before = attempt?.before;
  const minuteResult =
    before &&
    attempt.job &&
    task &&
    (task.status === "succeeded" || task.status === "partial")
      ? minuteDates(tape).some((date) => !before.has(date))
        ? "已核对并保存新增的分钟资料。"
        : "本次未新增可用的分钟资料，已存内容不变。"
      : "";
  const status =
    tapeMessage(issue || read.error) ||
    (mismatch ? "个股资料与当前行情代际、证券或日期不符，请刷新" : null) ||
    (paused
      ? "任务已暂停，请在数据中心继续或取消"
      : task?.status === "failed"
        ? task.error_summary || "补齐失败，可手动重试"
        : task?.status === "cancelled"
          ? "任务已取消"
          : null);
  const awaitingOpen =
    needsChart &&
    active &&
    !hosted &&
    !busy &&
    !status &&
    submitted?.key !== current;
  const recent = useRecentNotices(
    tape,
    enabled &&
      active &&
      !hosted &&
      !paused &&
      !masked &&
      !(busy && attempt && attempt.scope !== "chart"),
    current,
  );
  // Match StockTape.css. Reserve both tracks on first paint, including
  // incomplete receipts, so a late response cannot shift the trading day.
  const panels = compact ? narrow : wide;
  const setPanels = compact ? setNarrow : setWide;
  function togglePanel(key: "chips" | "rail", show: boolean) {
    const previous = panels.folded || compact ? narrowPanels : panels;
    setPanels({ ...previous, [key]: show, folded: false });
  }
  const percent = task?.accepted_batches;
  return {
    tape,
    recent,
    day,
    id,
    enabled,
    busy,
    paused,
    load,
    refresh: () => {
      setIssue("");
      read.reload();
    },
    loading: read.loading && !tape,
    ready: !!current && confirmed && !mismatch,
    status,
    // An explicit action can supersede the short delay before an open request.
    awaitingOpen,
    requestScope: attempt?.scope,
    minuteResult,
    hosted,
    progress: updating
      ? "正在更新图表…"
      : pending
        ? "正在提交"
        : running
          ? task?.status === "queued"
            ? "等待工作进程"
            : activityStage(task?.phase, "正在核对个股资料") +
              (typeof percent === "number" && percent > 0 && percent <= 100
                ? " " + percent + "%"
                : "…")
          : "",
    minute,
    minuteDate,
    chipRight,
    setChipRight,
    chipCents,
    setChipCents,
    masked: !!minute && masked,
    mask,
    showChips: !minute && panels.chips,
    showRail: !masked && panels.rail,
    sidebarsFolded: panels.folded,
    toggleSidebars: () => {
      if (panels.chips || panels.rail)
        setPanels({ ...panels, folded: !panels.folded });
    },
    small: compact,
    toggleChips: (show: boolean) => togglePanel("chips", show),
    toggleRail: (show: boolean) => togglePanel("rail", show),
    selectMinute: (mode: MinuteDisplay | null, date?: string) => {
      if (!mode || !minute) {
        chooseDate(mode ? date : undefined);
        mask(!!mode && !!date && date !== day);
      }
      chooseMinute(mode);
      if (mode && compact && narrow.rail) setNarrow(narrowPanels);
    },
  };
}
export type StockTapeState = ReturnType<typeof useStockTape>;
