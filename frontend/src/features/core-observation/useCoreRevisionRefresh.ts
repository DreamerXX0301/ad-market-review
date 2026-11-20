import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

export const CORE_REVISION_POLL_MS = 5_000;
export type CoreRevisionReceipt = {
  date: string;
  today: string;
  revision: string;
};
export type CoreRevisionCheck = {
  date: string;
  checking: boolean;
  checkedAtMs: number | null;
  error: string;
};
type Options = {
  date: string;
  active: boolean;
  loading: boolean;
  onChanged: () => void;
  viewRevision?: string;
};

/** Small GET receipts only. A slow revision or full read is never restarted by the timer. */
export function createCoreRevisionController(deps: {
  now: () => number;
  monotonic?: () => number;
  isVisible: () => boolean;
  read: (date: string, signal: AbortSignal) => Promise<CoreRevisionReceipt>;
  onStatus: (status: CoreRevisionCheck) => void;
}) {
  let current: Options | null = null;
  let status: CoreRevisionCheck = {
    date: "",
    checking: false,
    checkedAtMs: null,
    error: "",
  };
  let baseline: string | null = null;
  let lastViewRevision: string | null = null;
  let generation = 0;
  let request: AbortController | null = null;
  let pendingView = false;
  let lastStarted = -Infinity;
  let lastViewStarted = -Infinity;
  const elapsed = deps.monotonic || deps.now;
  const available = () => current?.active === true && deps.isVisible();
  const notify = (changes: Partial<CoreRevisionCheck>) => {
    status = { ...status, ...changes };
    deps.onStatus({ ...status });
  };
  const cancel = () => {
    generation += 1;
    request?.abort();
    request = null;
  };
  function flushView() {
    if (
      !available() ||
      !current ||
      current.loading ||
      !pendingView ||
      elapsed() - lastViewStarted < 1_000
    )
      return;
    pendingView = false;
    lastViewStarted = elapsed();
    current.onChanged();
  }
  async function check() {
    flushView();
    if (
      !available() ||
      !current?.date ||
      request ||
      elapsed() - lastStarted < 1_000
    )
      return;
    const day = current.date,
      token = generation,
      abort = new AbortController();
    request = abort;
    lastStarted = elapsed();
    notify({ date: day, checking: true });
    const accepts = () =>
      token === generation &&
      current?.date === day &&
      request === abort &&
      !abort.signal.aborted &&
      available();
    try {
      const receipt = await deps.read(day, abort.signal);
      if (!accepts()) return;
      if (
        !receipt ||
        receipt.date !== day ||
        typeof receipt.revision !== "string" ||
        !receipt.revision
      )
        throw new Error("版本回执日期或版本无效，未刷新其他日期。");
      if (baseline !== null && baseline !== receipt.revision)
        pendingView = true;
      baseline = receipt.revision;
      notify({ date: day, checkedAtMs: deps.now(), error: "" });
      flushView();
    } catch (cause) {
      if (accepts())
        notify({
          date: day,
          checkedAtMs: deps.now(),
          error:
            cause instanceof Error
              ? cause.message
              : "版本检查失败，保留当前资料。",
        });
    } finally {
      if (token === generation && request === abort) {
        request = null;
        notify({ checking: false });
      }
    }
  }
  return {
    update(next: Options) {
      if (next.date !== current?.date) {
        cancel();
        baseline = null;
        lastViewRevision = null;
        pendingView = false;
        lastStarted = -Infinity;
        lastViewStarted = -Infinity;
        notify({
          date: next.date,
          checking: false,
          checkedAtMs: null,
          error: "",
        });
      }
      current = next;
      if (
        typeof next.viewRevision === "string" &&
        next.viewRevision &&
        next.viewRevision !== lastViewRevision
      ) {
        if (baseline === next.viewRevision) pendingView = false;
        baseline = next.viewRevision;
        lastViewRevision = next.viewRevision;
      }
      if (!next.active) this.suspend();
      else flushView();
    },
    check,
    wake: check,
    suspend() {
      cancel();
      lastStarted = -Infinity;
      notify({ checking: false });
    },
  };
}

export function useCoreRevisionRefresh(options: Options): CoreRevisionCheck {
  const [status, setStatus] = useState<CoreRevisionCheck>({
    date: options.date,
    checking: false,
    checkedAtMs: null,
    error: "",
  });
  const connected = useRef(false);
  const controllerRef = useRef<ReturnType<
    typeof createCoreRevisionController
  > | null>(null);
  if (!controllerRef.current)
    controllerRef.current = createCoreRevisionController({
      now: () => Date.now(),
      monotonic: () => performance.now(),
      isVisible: () => document.visibilityState === "visible",
      read: (date, signal) =>
        api<CoreRevisionReceipt>(
          `/core-observation/revision?${new URLSearchParams({ date })}`,
          { signal },
        ),
      onStatus: (next) => {
        if (connected.current) setStatus(next);
      },
    });
  const controller = controllerRef.current;
  useEffect(() => {
    controller.update(options);
  }, [
    controller,
    options.date,
    options.active,
    options.loading,
    options.onChanged,
    options.viewRevision,
  ]);
  useEffect(() => {
    if (!options.active) return;
    connected.current = true;
    let timer: number | null = null;
    const syncVisibility = () => {
      if (document.visibilityState === "visible") {
        if (timer === null)
          timer = window.setInterval(
            () => void controller.check(),
            CORE_REVISION_POLL_MS,
          );
        void controller.wake();
      } else {
        if (timer !== null) window.clearInterval(timer);
        timer = null;
        controller.suspend();
      }
    };
    window.addEventListener("focus", syncVisibility);
    document.addEventListener("visibilitychange", syncVisibility);
    syncVisibility();
    return () => {
      connected.current = false;
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener("focus", syncVisibility);
      document.removeEventListener("visibilitychange", syncVisibility);
      controller.suspend();
    };
  }, [controller, options.active, options.date]);
  return status.date === options.date
    ? status
    : { date: options.date, checking: false, checkedAtMs: null, error: "" };
}
