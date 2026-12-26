import { useEffect, useState } from "react";
import { api, usePageActive } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import { NATIVE_ONE, PRICE_TREND, type MinuteBar } from "./stockTapeModel";
import { quickRows, type PlotRow } from "./minuteSeries";
import { sessionPath, type TrendTarget } from "./stockTrendTarget";

export type StockSession = {
  version: string;
  instrument_id: string;
  date: string;
  cutoff: string | null;
  as_of: string;
  snapshot_id: string;
  origin: "archive" | "history" | "live" | "missing";
  minute?: string;
  next_ms?: number;
  series?: "intraday" | "m1" | "m5";
  format?: typeof PRICE_TREND | typeof NATIVE_ONE;
  points: MinuteBar[];
  resolution?: 1 | 5;
  through?: string | null;
  source?: string;
  previous_close?: number | null;
  lag?: number;
  fetched_at?: string;
  expires_ms?: number;
  reason?: string | null;
  calendar_checked?: boolean;
  can_lookup?: boolean;
  can_request?: boolean;
  task?: {
    status: string;
    phase?: string;
    minute?: string;
    message?: string;
    error_summary?: string;
  };
};
type View = { value: StockSession; rows: PlotRow[] };
const endpoint = "/market/stock-tape/";
function validate(target: TrendTarget, r: StockSession, first?: StockSession) {
  if (
    r.version !== "stock-session-v1" ||
    r.instrument_id !== target.symbol ||
    (target.date && target.date !== r.date) ||
    (target.through ?? null) !== r.cutoff ||
    !/^\d{4}-\d{2}-\d{2}$/.test(r.date) ||
    !r.snapshot_id ||
    !r.as_of ||
    (first &&
      (r.snapshot_id !== first.snapshot_id ||
        r.date !== first.date ||
        r.as_of !== first.as_of)) ||
    !Array.isArray(r.points) ||
    !["archive", "history", "live", "missing"].includes(r.origin) ||
    (r.origin === "live"
      ? r.date <= r.as_of || !r.minute || !/^\d{2}:\d{2}$/.test(r.minute)
      : r.date > r.as_of)
  )
    return null;
  if (!r.points.length) return { value: r, rows: [] };
  if (
    !r.series ||
    !["intraday", "m1", "m5"].includes(r.series) ||
    !r.through ||
    !r.source ||
    (r.format !== undefined &&
      (r.origin !== "archive" ||
        (r.format === PRICE_TREND
          ? r.source !== "腾讯证券"
          : r.source !== "新浪财经"))) ||
    r.resolution !== (r.series === "m5" ? 5 : 1) ||
    r.origin === "missing" ||
    (r.origin === "live" &&
      (!r.calendar_checked || r.series !== "intraday" || r.through > r.minute!))
  )
    return null;
  const rows = quickRows(
    r.date,
    r.points,
    r.series,
    r.through,
    r.cutoff,
    r.previous_close,
    r.format,
  );
  return rows.length ? { value: r, rows } : null;
}

export function useStockSession(target: TrendTarget, close: () => void) {
  const [view, setView] = useState<View | null>(null);
  const [message, note] = useState("正在查本机留档…");
  const [busy, loading] = useState(false);
  const [lookup, choose] = useState<StockSession | null>(null);
  const active = usePageActive();
  const { symbol, date, through } = target;
  useEffect(() => {
    if (hosted || !active || document.hidden) {
      close();
      return;
    }
    const abort = new AbortController(),
      signal = abort.signal;
    let timer: number | undefined, first: StockSession | undefined;
    let submitted = false,
      lastMinute = "";
    let verifiedThrough = "";
    const path = sessionPath({ symbol, date: date ?? lookup?.date, through });
    const visible = () => !signal.aborted && !document.hidden;
    const stop = () => {
      abort.abort();
      window.clearTimeout(timer);
    };
    const leave = () => {
      if (document.hidden) {
        stop();
        close();
      }
    };
    const schedule = (ms: number) => {
      if (visible()) timer = window.setTimeout(update, ms);
    };
    const post = (name: string, body: object) =>
      api(endpoint + name, {
        method: "POST",
        signal,
        body: JSON.stringify(body),
      });
    async function update() {
      if (!visible()) return;
      try {
        // The user approved this exact missing session. The server checks its
        // snapshot and existing evidence again before it can queue any work.
        const result =
          lookup && !submitted
            ? lookup
            : await api<StockSession>(path, { signal });
        if (!visible()) return;
        const next = validate({ symbol, date, through }, result, first);
        if (!next) {
          setView(null);
          loading(false);
          note("证券、日期、时段或主行情已变化，请重新打开。");
          return;
        }
        first ??= result;
        const live = result.origin === "live";
        if (
          live &&
          verifiedThrough &&
          (!result.calendar_checked || result.minute! < verifiedThrough)
        ) {
          setView(null);
          loading(false);
          note("交易日历或当前时点无法核验，请重新打开。");
          return;
        }
        const task = result.task;
        const pending = task && ["queued", "running"].includes(task.status);
        // This effect is bound to a single stock, date, snapshot and cutoff.
        // Retain a verified prefix while updating, never across an identity
        // or calendar change, and never replace it with an earlier endpoint.
        const retain =
          live &&
          verifiedThrough &&
          result.calendar_checked &&
          result.can_request &&
          !next.rows.length;
        if (live && next.rows.length) {
          if (verifiedThrough && result.through! < verifiedThrough) {
            loading(false);
            note("来源时间回退，已停止更新。保留至 " + verifiedThrough);
            return;
          }
          verifiedThrough = result.through!;
        }
        if (!retain) {
          setView(next);
          if (!next.rows.length) verifiedThrough = "";
        }
        if (pending) {
          loading(true);
          note(
            task.status === "queued"
              ? "分时已排队，等待本机处理…"
              : "正在核验分时…",
          );
          schedule(1400);
          return;
        }
        if (!live) {
          if (
            lookup &&
            !submitted &&
            result.can_lookup &&
            result.origin === "missing"
          ) {
            submitted = true;
            loading(true);
            note("正在查询 " + result.date + " 的单日行情…");
            await post("session", {
              instrument_id: symbol,
              date: result.date,
              snapshot_id: result.snapshot_id,
            });
            schedule(850);
            return;
          }
          loading(false);
          note(result.reason || "");
          return;
        }
        loading(false);
        if (!result.can_request) {
          note(result.reason || "");
          return;
        }
        const minute = result.minute!;
        if (
          task &&
          task.status !== "succeeded" &&
          (task.minute === minute || task.minute === lastMinute)
        ) {
          const issue =
            task.error_summary || task.message || "本次取数停止，未自动重试";
          note(
            retain ? issue + " · 已停止更新，保留至 " + verifiedThrough : issue,
          );
          return;
        }
        if (task?.minute === minute || lastMinute === minute) {
          if (!next.rows.length) {
            note(
              retain
                ? "本分钟未核验，已停止更新。保留至 " + verifiedThrough
                : "本分钟尚无可核验的时点，请稍后重新打开。",
            );
            return;
          }
          note(
            (result.lag ?? 0) >= 2
              ? "来源滞后 " + result.lag + " 个交易分钟"
              : "每分钟更新",
          );
          schedule(Math.max(1000, Math.min(result.next_ms || 60000, 65000)));
          return;
        }
        lastMinute = minute;
        loading(true);
        note("正在核验当日分时…");
        await post("today", {
          instrument_id: symbol,
          date: result.as_of,
          snapshot_id: result.snapshot_id,
          trade_date: result.date,
          minute,
        });
        schedule(850);
      } catch (e) {
        if (!visible()) return;
        loading(false);
        const issue =
          e instanceof Error ? e.message : "分时查询未完成，请稍后再看。";
        note(
          verifiedThrough
            ? issue + " · 已停止更新，保留至 " + verifiedThrough
            : issue,
        );
      }
    }
    document.addEventListener("visibilitychange", leave);
    void update();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", leave);
    };
  }, [symbol, date, through, lookup, active, close]);
  return {
    view,
    message,
    busy,
    request: () => {
      if (busy || !view?.value.can_lookup || view.value.origin !== "missing")
        return;
      loading(true);
      choose({ ...view.value });
    },
  };
}
