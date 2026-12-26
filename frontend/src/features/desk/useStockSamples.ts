import { useCallback, useEffect, useState } from "react";
import { api, usePageActive } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import type { ReceiptClock } from "../../lib/useVisibleReceipt";
import {
  samplePath,
  validSamples,
  type SampleRequest,
  type SampleResponse,
} from "./stockSamples";

type State = {
  key: string;
  value?: SampleResponse;
  clock?: ReceiptClock;
  error?: string;
  busy?: boolean;
};

/** Subscribe only to the visible local page. api() coalesces concurrent GETs.
 * A chart opened at a particular event is a frozen read, never a poll. */
export function useStockSamples(request: SampleRequest, enabled = true) {
  const active = usePageActive();
  const key =
    !hosted && active && enabled && request.symbols.length
      ? samplePath(request)
      : "";
  const [state, write] = useState<State>({ key: "" });
  const [revision, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  useEffect(() => {
    if (!key) {
      write({ key: "" });
      return;
    }
    let controller: AbortController | undefined, timer: number | undefined;
    function stop() {
      window.clearTimeout(timer);
      controller?.abort();
    }
    async function read() {
      stop();
      if (document.hidden) return;
      const { signal } = (controller = new AbortController());
      write((s) => ({
        key,
        busy: true,
        value: s.key === key ? s.value : undefined,
      }));
      try {
        const requestStarted = performance.now();
        const value = await api<SampleResponse>(key, { signal });
        const responseEnded = performance.now();
        if (signal.aborted || document.hidden) return;
        if (!validSamples(value, request)) {
          write({ key, error: "证券、采样日期或报价时间无法核验，请刷新。" });
          return;
        }
        // This measures the local read to a visible render. The quote may
        // be historical, so its source time is never the latency anchor.
        write({
          key,
          value,
          clock: {
            anchorMs: value.read_at_ms,
            serverMs: value.read_at_ms,
            requestStarted,
            responseEnded,
          },
        });
        if (
          !request.through &&
          value.date === value.today &&
          value.refresh_ms &&
          value.refresh_ms > 0
        ) {
          timer = window.setTimeout(read, Math.max(20_000, value.refresh_ms));
        }
      } catch (e) {
        if (!signal.aborted)
          write({
            key,
            error:
              e instanceof Error ? e.message : "本机留样读取失败，请刷新。",
          });
      }
    }
    function onVisibility() {
      if (document.hidden) {
        stop();
        write({ key: "" });
      } else void read();
    }
    document.addEventListener("visibilitychange", onVisibility);
    void read();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [key, revision]);
  const matching = key && state.key === key ? state : undefined;
  return {
    data: matching?.value,
    clock: matching?.clock ?? null,
    error: matching?.error,
    busy: !!key && (!matching || !!matching.busy),
    refresh,
  };
}
