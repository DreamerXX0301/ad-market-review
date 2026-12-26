import { useEffect, useRef, useState } from "react";
import {
  api,
  post,
  requestKey,
  subscribeReadChanges,
  useApi,
  usePageActive,
  type Row,
} from "../../lib/api";
import { hosted } from "../../lib/deployment";
import {
  companyAt,
  companyEndpoint,
  companyPath,
  verificationMatches,
  type CompanyBatch,
  type CompanyItem,
  type VerificationTask,
} from "./companyEvidenceModel";

const changed = "company-evidence-ready";

export function useCompanyEvidence(
  day: string,
  snapshot: string | undefined,
  ids: string[],
) {
  const path = snapshot ? companyEndpoint(day, ids) : null;
  const read = useApi<CompanyBatch>(path, [snapshot]);
  const symbols = path && ids.join(",");
  useEffect(() => {
    if (!symbols) return;
    const updated = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.day === day && symbols.split(",").includes(detail.id))
        read.reload();
    };
    window.addEventListener(changed, updated);
    const stop = subscribeReadChanges((changes) => {
      if (
        changes.some(
          (c) =>
            c.scope === "research" ||
            (c.scope === "close_notices" && c.date === day),
        )
      )
        read.reload();
    });
    return () => {
      window.removeEventListener(changed, updated);
      stop();
    };
  }, [day, symbols, read.reload]);
  return {
    at: (id: string) =>
      !path || read.error ? null : companyAt(read.data, id, day, snapshot),
    available:
      read.data?.data_end === day && read.data.verification_available === true,
    autoOnOpen: ids.length === 1 && read.data?.auto_on_open === true,
    loading: read.loading,
    error: read.error,
    reload: read.reload,
  };
}

const activeTask = (job?: VerificationTask | null) =>
  job?.status === "running" || job?.status === "queued";

type Progress = {
  parent: CompanyItem;
  job?: VerificationTask;
  cached?: boolean;
  issue?: string;
};

/** Only mounted by a single stock chart or profile. List reads have no trigger. */
export function useVerification(
  id: string,
  day: string,
  snapshot: string,
  read: ReturnType<typeof useCompanyEvidence>,
  item: CompanyItem | null,
) {
  const active = usePageActive();
  const sending = useRef(false);
  const request = useRef("");
  const automaticSent = useRef("");
  const shownAnnual = useRef("");
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const local = progress?.parent === item ? progress : undefined;
  const task = local?.job ?? item?.task;
  const applicable = !!item && !hosted && read.available;
  const view = item?.latest ?? item?.dated;
  const complete =
    !!local?.cached ||
    task?.status === "succeeded" ||
    task?.status === "no_change" ||
    (!!item &&
      !item.can_verify &&
      !task &&
      !!view?.annual.rows.some((row) => row.source === "eastmoney-annual") &&
      view.investigation.windows.some((w) => w.source === "verification"));
  const pending = applicable && activeTask(task) ? task?.job_id : undefined;
  const canSubmit =
    applicable &&
    active &&
    item.can_verify &&
    !read.loading &&
    !submitting &&
    !pending &&
    task?.status !== "paused" &&
    !local?.job &&
    !complete &&
    !local?.issue;

  function refresh() {
    window.dispatchEvent(new CustomEvent(changed, { detail: { id, day } }));
  }

  const key = [id, day, snapshot].join("|");
  const waiting =
    canSubmit && read.autoOnOpen && !task && automaticSent.current !== key;

  async function run(automatic = false) {
    if (!active || !canSubmit || sending.current || !item || document.hidden)
      return;
    if (automatic) {
      if (!waiting || automaticSent.current === key) return;
      automaticSent.current = key;
    } else {
      if (waiting) return;
      request.current ||= requestKey();
    }
    sending.current = true;
    setSubmitting(true);
    try {
      const value = await post<Row>(companyPath + "/jobs", {
        instrument_id: id,
        date: day,
        snapshot_id: snapshot,
        ...(automatic ? { trigger: "open" } : { request_key: request.current }),
      });
      if (
        value?.cache_hit === true &&
        value.instrument_id === id &&
        value.as_of === day &&
        (!value.snapshot_id || value.snapshot_id === snapshot)
      ) {
        setProgress({ parent: item, cached: true });
        refresh();
      } else if (verificationMatches(value, id, day, snapshot)) {
        const job: VerificationTask = {
          job_id: value.job_id,
          status: value.status,
        };
        setProgress({ parent: item, job });
        if (!activeTask(job)) refresh();
      } else {
        throw new Error("核对回执与当前个股或日期不符，请重新读取。");
      }
      request.current = "";
    } catch (e) {
      setProgress({
        parent: item,
        issue: e instanceof Error ? e.message : "提交未能确认，请先重新读取。",
      });
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (!waiting) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      // Chart data gets the first turn. Skimming through stocks, switching
      // dates or hiding the tab cancels this stock's dwell time.
      if (!document.hidden) timer = window.setTimeout(() => run(true), 1500);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [waiting, id, day, snapshot, item]);

  useEffect(() => {
    if (!active || !pending || !item || local?.issue) return;
    const parent = item;
    const url = "/tasks/" + encodeURIComponent(pending) + "?view=workbench";
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let checking = false;
    function schedule() {
      window.clearTimeout(timer);
      if (!signal.aborted && !checking && !document.hidden)
        timer = window.setTimeout(check, 1500);
    }
    async function check() {
      if (signal.aborted || document.hidden || checking) return;
      checking = true;
      try {
        const value = await api<Row>(url, { signal, cache: "no-store" });
        if (signal.aborted) return;
        if (!verificationMatches(value, id, day, snapshot, pending)) {
          setProgress({
            parent,
            issue: "任务与当前核对请求不符，请重新读取。",
          });
          return;
        }
        const job: VerificationTask = {
          job_id: value.job_id,
          status: value.status,
        };
        setProgress({ parent, job });
        if (!activeTask(job)) {
          refresh();
          return;
        }
        if (
          job.status === "running" &&
          value.phase === "company_annual_ready" &&
          shownAnnual.current !== job.job_id
        ) {
          shownAnnual.current = job.job_id;
          refresh();
        }
      } catch {
        if (!signal.aborted)
          setProgress({ parent, issue: "暂时无法读取进度，请重新读取。" });
        return;
      } finally {
        checking = false;
      }
      schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [active, pending, item, local?.issue, id, day, snapshot]);

  return {
    applicable,
    canSubmit: canSubmit && !waiting,
    run: () => run(false),
    task,
    submitting,
    busy: waiting || submitting || (!!pending && !local?.issue),
    complete,
    issue: local?.issue,
  };
}
