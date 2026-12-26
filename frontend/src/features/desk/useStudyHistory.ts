import { useEffect, useRef, useState } from "react";
import { api, usePageActive } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import type { TapeData } from "./stockTapeModel";
import { validStudyHistory, type StudyHistory } from "./minuteSeries";

const endpoint = "/market/stock-tape/studies";
type Result = {
  key: string;
  history?: StudyHistory;
  note?: string;
  manual?: boolean;
  automatic?: boolean;
};

/** All 5/15/30/60 views share local history. The single-day 5m view
 * deliberately cannot start a download, even from a pending timer. */
export function useStudyHistory(
  tape: TapeData | null,
  enabled: boolean,
  allowCollection: boolean,
) {
  const active = usePageActive();
  const [hidden, hide] = useState(
    typeof document !== "undefined" && document.hidden,
  );
  const [value, set] = useState<Result>({ key: "" });
  const request = useRef<(trigger: "manual" | "open") => void>(() => {});
  // Reuse only this mounted chart's settled result during quick frame changes.
  // Missing dates, a changed tape or a hidden page always need a fresh read.
  const settled = useRef<{ tape: TapeData; key: string; until: number } | null>(
    null,
  );
  const key = tape
    ? [
        tape.instrument_id,
        tape.as_of,
        tape.snapshot_id,
        tape.task?.job_id,
        tape.task?.status,
      ].join("|")
    : "";

  useEffect(() => {
    const changed = () => hide(document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!active || hidden || hosted || !tape || document.hidden) {
      settled.current = null;
      return;
    }
    if (settled.current?.tape !== tape || settled.current.key !== key)
      settled.current = null;
    if (!enabled || (settled.current && Date.now() < settled.current.until))
      return;
    settled.current = null;
    const controller = new AbortController();
    const { signal } = controller;
    const visible = () => !signal.aborted && !document.hidden;
    let timer: number | undefined;
    let sent = false,
      pending = false;
    const { instrument_id, as_of: date, snapshot_id } = tape;
    const path = endpoint + "?" + new URLSearchParams({ instrument_id, date });
    const show = (patch: Partial<Result>) => {
      if (visible())
        set((prev) => ({
          ...(prev.key === key ? prev : { key }),
          automatic: false,
          ...patch,
        }));
    };
    function error(e: unknown) {
      pending = false;
      show({
        manual: sent,
        note: e instanceof Error ? e.message : "指标历史暂不可用，已保留原图",
      });
    }
    async function submit(trigger: "manual" | "open") {
      if (!visible() || pending) return;
      window.clearTimeout(timer);
      pending = sent = true;
      show({ manual: false, note: "正在补齐指标历史…" });
      try {
        await api(endpoint, {
          method: "POST",
          signal,
          body: JSON.stringify({ instrument_id, date, snapshot_id, trigger }),
        });
        if (visible()) timer = window.setTimeout(read, 850);
      } catch (e) {
        error(e);
      }
    }
    async function read() {
      if (!visible()) return;
      try {
        const data = await api<StudyHistory>(path, { signal });
        if (!visible()) return;
        if (!tape || !validStudyHistory(tape, data)) {
          show({
            history: undefined,
            manual: false,
            note: "指标历史与当前行情不符，请重新打开",
          });
          return;
        }
        const status = data.task?.status;
        if (status === "queued" || status === "running") {
          pending = true;
          show({
            history: data,
            manual: false,
            note: status === "queued" ? "指标历史已排队…" : "正在核验指标历史…",
          });
          timer = window.setTimeout(read, 1500);
          return;
        }
        pending = false;
        if (!data.eligible.length && (!data.task || status === "succeeded")) {
          settled.current = {
            tape,
            key,
            until: data.sessions.reduce(
              (limit, day) => Math.min(limit, day.expires_ms ?? limit),
              Date.now() + 30_000,
            ),
          };
        }
        show({
          history: data,
          automatic: !!(
            data.can_auto &&
            data.eligible.length &&
            !sent &&
            !data.task &&
            tape.opening?.enabled
          ),
          manual: data.eligible.length > 0 && status !== "paused",
          note:
            status === "paused"
              ? "指标历史已暂停"
              : data.eligible.length
                ? data.task?.error_summary || undefined
                : undefined,
        });
      } catch (e) {
        error(e);
      }
    }
    request.current = (trigger) => void submit(trigger);
    show({ manual: false, note: "核对指标历史…" });
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      request.current = () => {};
    };
  }, [key, tape, enabled, active, hidden]);

  const canRequest =
    enabled &&
    active &&
    !hidden &&
    !hosted &&
    allowCollection &&
    value.key === key;
  const automatic = canRequest && value.automatic;
  useEffect(() => {
    if (!automatic) return;
    const timer = window.setTimeout(() => request.current("open"), 420);
    return () => window.clearTimeout(timer);
  }, [automatic, key]);

  return {
    history: key && value.key === key ? value.history : undefined,
    note: automatic
      ? "准备指标历史…"
      : enabled && value.key === key
        ? value.note
        : undefined,
    submit:
      canRequest && !automatic && value.manual
        ? () => request.current("manual")
        : undefined,
  };
}
