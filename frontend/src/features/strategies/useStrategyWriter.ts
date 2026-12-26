import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, post, requestKey, usePageActive, type Row } from "../../lib/api";
import type { AIProvider } from "../ai/aiTypes";
import { stable, type Proposal } from "./strategyDraft";

type Attempt = { key: string; signature: string; revision: number };
type Pending = Attempt & { task: string };

const route = "/ai/strategy-drafts";
export function useStrategyWriter(
  input: Row,
  signature: string,
  provider: AIProvider | undefined,
  blocked: boolean,
) {
  const active = usePageActive();
  const identity = stable([
    signature,
    input,
    provider?.provider_id,
    provider?.strategy_source,
    provider?.config_revision,
    provider?.model,
    blocked,
  ]);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [uncertain, setUncertain] = useState<Attempt>();
  const [result, setResult] = useState<{
    proposal: Proposal;
    signature: string;
  }>();
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Row>();
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [running, setRunning] = useState(false);

  // Any intervening edit (even changing back) invalidates an outstanding answer.
  // A hidden editor can later read the cost, but never silently apply that result.
  useLayoutEffect(() => {
    revision.current++;
    setResult(undefined);
    setError("");
    setUncertain(undefined);
  }, [identity, active]);

  function accept(attempt: Attempt, proposal: Proposal) {
    if (attempt.revision !== revision.current) {
      setError("编辑内容或页面已变化，本次建议已失效，请按当前条件重新生成。");
      return;
    }
    setResult({ proposal, signature: attempt.signature });
  }

  useEffect(() => {
    if (!pending || !active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read(current: Pending) {
      try {
        const task = await api(
          "/ai/tasks/" + encodeURIComponent(current.task),
          {
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        if (["queued", "running"].includes(task.state)) {
          setRunning(task.state === "running");
          timer = setTimeout(() => void read(current), 1100);
          return;
        }
        setPending(undefined);
        setReceipt(task);
        setStopping(false);
        setRunning(false);
        if (task.state === "completed" && task.proposal)
          accept(current, task.proposal);
        else setError(task.message || "本次未生成可用建议，请检查模型状态。");
      } catch (e: any) {
        if (controller.signal.aborted) return;
        setPaused(true);
        setError("暂时无法读取进度。可以继续查询原任务，不会重新计费提交。");
      }
    }
    void read(pending);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pending, active, retry]);

  async function submit() {
    if (blocked || pending || submitting.current || !input.text.trim()) return;
    submitting.current = true;
    setSending(true);
    setResult(undefined);
    setReceipt(undefined);
    setError("");
    setRunning(false);
    setPaused(false);
    try {
      const attempt: Attempt = uncertain || {
        key: provider ? requestKey() : "",
        signature: identity,
        revision: revision.current,
      };
      if (!provider) {
        accept(attempt, await post<Proposal>(route + "/preview", input));
        return;
      }
      let submission: Row;
      try {
        submission = await post(route, {
          ...input,
          consent: true,
          request_key: attempt.key,
          provider_id: provider.provider_id,
          strategy_source: provider.strategy_source,
          expected_model: provider.model,
          expected_config_revision: provider.config_revision,
        });
      } catch (e: any) {
        if (e.status && e.status < 500) throw e;
        const known = await post(route + "/lookup", {
          request_key: attempt.key,
        }).catch(() => null);
        if (!known?.found) {
          if (attempt.revision === revision.current) setUncertain(attempt);
          throw new Error(
            "发送回执未确认。保留原话重试会使用同一请求标识，请勿重复新建。",
          );
        }
        submission = known;
      }
      setUncertain(undefined);
      if (submission.proposal) accept(attempt, submission.proposal);
      else setPending({ ...attempt, task: submission.task_id });
    } catch (e: any) {
      setError(e.message || "未能生成建议，请重试。");
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }
  function resume() {
    setPaused(false);
    setError("");
    setRetry((v) => v + 1);
  }
  async function cancel() {
    if (!pending || stopping) return;
    setStopping(true);
    try {
      await post("/ai/tasks/" + encodeURIComponent(pending.task) + "/cancel");
      resume();
    } catch (e: any) {
      setStopping(false);
      setError(e.message || "取消未确认，请核对原任务。");
    }
  }
  return {
    discard: () => {
      setResult(undefined);
      setError("");
    },
    submit,
    cancel,
    resume,
    error,
    receipt,
    uncertain,
    paused,
    stopping,
    pending,
    running,
    busy: !!pending || sending,
    proposal:
      result?.signature === identity && active && !blocked
        ? result.proposal
        : undefined,
  };
}
