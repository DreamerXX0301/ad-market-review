import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  post,
  requestKey,
  useApi,
  usePageActive,
  type Row,
} from "../../lib/api";
import { base } from "./review";

const waiting = new Set(["queued", "running", "paused"]);

export default function useReview(params: Record<string, string>) {
  const active = usePageActive();
  const { data, loading, error, reload } = useApi<Row>(
    base + "?" + new URLSearchParams(params),
  );
  const [task, setTask] = useState<Row | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const submitting = useRef(false);
  const done = useRef("");
  const pendingId = data?.pending?.task_id;
  const id =
    task?.task_id || (pendingId !== done.current ? pendingId : undefined);
  const paused = task?.status === "paused";
  const busy = sending || !!id;
  const accept = useCallback(
    (next: Row) => {
      if (waiting.has(next.status)) {
        setTask(next);
        return;
      }
      done.current = next.task_id;
      setTask(null);
      if (next.status === "cancelled") setProblem("已取消，原资料保留。");
      if (next.status === "failed")
        setProblem(next.message || "本次采集未完成");
      reload();
    },
    [reload],
  );

  useEffect(() => {
    if (!active || !id) return;
    const controller = new AbortController();
    let timer: number;
    async function tick() {
      try {
        const next = await api<Row>(
          "/tasks/" + encodeURIComponent(id) + "?view=workbench",
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setProblem("");
        accept(next);
        if (waiting.has(next.status))
          timer = window.setTimeout(
            tick,
            next.status === "paused" ? 4000 : 1200,
          );
      } catch (e) {
        if (controller.signal.aborted) return;
        setProblem(e instanceof Error ? e.message : "任务状态暂不可读");
        timer = window.setTimeout(tick, 5000);
      }
    }
    void tick();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, active, accept]);

  const disabled = busy || !data || !!data.blocked || loading || !!error;
  async function run(action: string, itemId?: string, symbols?: string[]) {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setSending(true);
    setProblem("");
    try {
      const next = await post<Row>(base + "/jobs", {
        action,
        request_key: requestKey(),
        date: params.date,
        instrument_id: params.instrument_id,
        instrument_ids: symbols,
        item_id: itemId,
        revision: data?.revision,
      });
      accept(next);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "任务未提交");
      reload();
    } finally {
      setSending(false);
      submitting.current = false;
    }
  }

  async function change(action: "pause" | "resume" | "cancel") {
    if (!id || sending) return;
    setSending(true);
    setProblem("");
    try {
      accept(
        await post<Row>("/tasks/" + encodeURIComponent(id) + "/" + action),
      );
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "任务状态变更失败");
    } finally {
      setSending(false);
    }
  }

  return {
    data,
    loading,
    error,
    reload,
    task,
    busy,
    paused,
    sending,
    disabled,
    problem,
    run,
    change,
  };
}
