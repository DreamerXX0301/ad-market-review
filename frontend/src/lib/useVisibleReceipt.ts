import { useEffect, useRef } from "react";

export type ReceiptClock = {
  anchorMs: number;
  serverMs: number;
  requestStarted: number;
  responseEnded: number;
};

// The server stamped its response somewhere between request and receipt.
// Bound the elapsed time without assuming the two wall clocks agree.
export function visibleBounds(clock: ReceiptClock, at: number) {
  const { anchorMs, serverMs, requestStarted, responseEnded } = clock;
  if (
    ![anchorMs, serverMs, requestStarted, responseEnded, at].every(
      Number.isFinite,
    ) ||
    anchorMs <= 0 ||
    serverMs < anchorMs ||
    requestStarted > responseEnded ||
    at < responseEnded
  )
    return null;
  return {
    anchorMs,
    serverMs,
    minimumMs: Math.floor(serverMs - anchorMs + at - responseEnded),
    maximumMs: Math.ceil(serverMs - anchorMs + at - requestStarted),
    renderMs: Math.round(at - responseEnded),
  };
}

// A foreground painting opportunity, never proof that a person saw the data.
// Keep only the current sample per surface, in the local performance timeline.
export function useVisibleReceipt(
  stage:
    | "intraday"
    | "auction"
    | "daily"
    | "daily-chart"
    | "watch-samples"
    | "stock-samples",
  identity: string,
  clock: ReceiptClock | null,
) {
  const node = useRef<HTMLDivElement>(null);
  const recorded = useRef("");
  useEffect(() => {
    const target = node.current;
    if (
      !target ||
      !identity ||
      !clock ||
      recorded.current === identity ||
      typeof IntersectionObserver === "undefined" ||
      typeof performance.mark !== "function"
    )
      return;
    let frame = 0;
    let visible = false;
    let disposed = false;
    const check = () => {
      cancelAnimationFrame(frame);
      if (
        !visible ||
        disposed ||
        document.hidden ||
        recorded.current === identity
      )
        return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (disposed || !visible || document.hidden || !target.isConnected)
            return;
          const detail = visibleBounds(clock, performance.now());
          if (!detail) return;
          const name = "shixu.visible." + stage;
          performance.clearMarks(name);
          performance.mark(name, { detail });
          recorded.current = identity;
        });
      });
    };
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      visible = !!last?.isIntersecting && last.intersectionRatio > 0;
      check();
    });
    observer.observe(target);
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
  }, [clock, identity, stage]);
  return node;
}
