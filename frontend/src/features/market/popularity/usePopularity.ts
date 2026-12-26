import { useEffect, useRef, useState } from "react";
import { api, post, requestKey, useApi, usePageActive } from "../../../lib/api";
import {
  base,
  linkedSlot,
  nextRefresh,
  type Data,
  type Task,
} from "./popularity";

const pending = (job?: Task | null) =>
  job && ["queued", "running", "paused"].includes(job.status);
const message = (error: unknown) =>
  error instanceof Error ? error.message : "操作未完成，请重新读取";

export function usePopularity(date: string) {
  const [slot, setSlot] = useState<string | null>(() =>
    linkedSlot(location.hash, date),
  );
  useEffect(() => {
    function restoreSlot() {
      if (location.hash.split("?")[0] === "#stock-popularity")
        setSlot(linkedSlot(location.hash, date));
    }
    window.addEventListener("hashchange", restoreSlot);
    return () => window.removeEventListener("hashchange", restoreSlot);
  }, [date]);
  function pick(value: string | null) {
    setSlot(value);
    const [page, query] = location.hash.split("?", 2);
    if (page !== "#stock-popularity") return;
    const params = new URLSearchParams(query);
    if (value && data?.hours.includes(value) && params.get("date") === date)
      params.set("slot", value);
    else params.delete("slot");
    history.replaceState(
      history.state,
      "",
      page + (params.size ? "?" + params : ""),
    );
  }
  const resource = useApi<Data>(
    base + "?date=" + date + (slot ? "&slot=" + encodeURIComponent(slot) : ""),
  );
  const { data, reload } = resource;
  const [task, update] = useState<Task | null>(null);
  const [busy, working] = useState(false);
  const [notice, inform] = useState("");
  const [fault, fail] = useState("");
  const active = usePageActive();
  const subscribed = useRef("");
  const submitting = useRef(false),
    finished = useRef("");
  const running =
    task ??
    (pending(data?.job) && data?.job?.task_id !== finished.current
      ? data?.job
      : null);
  const id = running?.task_id;
  useEffect(() => {
    if (!id || !active) return;
    const controller = new AbortController();
    let timer: number;
    async function check() {
      try {
        const next = await api<Task>(
          "/tasks/" + encodeURIComponent(id!) + "?view=workbench",
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        fail("");
        if (!pending(next)) {
          finished.current = next.task_id;
          update(null);
          if (next.status === "failed" || next.status === "cancelled") {
            fail(
              next.error_summary ||
                next.message ||
                "本档采集未完成，请查看任务记录",
            );
          } else {
            inform(
              next.status === "partial"
                ? "已保存可核验的榜单，部分来源缺档。"
                : "本次热榜已保存。",
            );
          }
          if (subscribed.current === next.task_id) pick(null);
          reload();
          return;
        }
        update(next);
        timer = window.setTimeout(
          check,
          next.status === "paused" ? 12000 : 2000,
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        fail(message(error));
        timer = window.setTimeout(check, 7000);
      }
    }
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, active, reload]);

  useEffect(() => {
    if (!active || !data || data.today !== date || !data.plan.enabled || id)
      return;
    const timer = window.setTimeout(reload, nextRefresh(Date.now()));
    return () => window.clearTimeout(timer);
  }, [active, data, date, id, reload]);

  async function perform(action: "capture" | "plan") {
    if (!data || submitting.current) return;
    if (action === "capture" && (!data.can_capture || running)) return;
    submitting.current = true;
    working(true);
    fail("");
    inform("");
    try {
      if (action === "plan") {
        const enabled = !data.plan.enabled;
        await api(base + "/plan", {
          method: "PUT",
          body: JSON.stringify({ enabled, revision: data.plan.revision }),
        });
        inform(
          enabled
            ? "已开启每天整点采集，周末和节假日也会更新。"
            : "已关闭自动采集，留档继续保留。",
        );
        reload();
      } else {
        const next = await post<Task>(base + "/jobs", {
          date,
          request_key: requestKey(),
        });
        subscribed.current = next.task_id;
        update(next);
      }
    } catch (error) {
      fail(message(error));
      reload();
    } finally {
      working(false);
      submitting.current = false;
    }
  }
  return {
    ...resource,
    pick,
    busy,
    notice,
    fault,
    running,
    perform,
  };
}
