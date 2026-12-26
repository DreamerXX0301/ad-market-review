import { useEffect, useState } from "react";
import { api, usePageActive } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import { activityStage } from "../../components/taskActivityPresentation";
import { todayLine, type MinuteBar } from "./stockTapeModel";

type Quote = {
  points: MinuteBar[];
  source: string;
  through: string;
  lag: number;
  fetched_at: string;
  sha256: string;
};
export type Today = {
  version: string;
  instrument_id: string;
  as_of: string;
  snapshot_id: string;
  trade_date: string;
  minute: string;
  can_request: boolean;
  next_ms: number;
  reason?: string;
  calendar_checked: boolean;
  quote?: Quote | null;
  task?: {
    status: string;
    minute: string;
    message?: string;
    phase?: string;
    error_summary?: string;
  } | null;
};
const path = "/market/stock-tape/today";

export function checkToday(
  symbol: string,
  anchor: string,
  signal: AbortSignal,
) {
  return api<Today>(
    path + "?instrument_id=" + encodeURIComponent(symbol) + "&date=" + anchor,
    { signal },
  );
}

/** Mounted only after the user explicitly chooses today's foreground trend. */
export function useStockToday(
  symbol: string,
  anchor: string,
  snapshot: string,
  close: (reason?: string) => void,
  initial?: Today,
) {
  const active = usePageActive();
  const [data, setData] = useState<Today | null>(null);
  const [note, setNote] = useState("正在核对本机交易时段…");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    if (hosted || !active || document.hidden) {
      close();
      return;
    }
    const abort = new AbortController();
    let timer: number | undefined;
    let last = "";
    let tradingDay = "";
    let verifiedThrough = "";
    let preflight = initial;
    const cancel = () => {
      abort.abort();
      window.clearTimeout(timer);
    };
    const leave = () => {
      if (document.hidden) {
        cancel();
        close();
      }
    };
    const visible = () => !abort.signal.aborted && !document.hidden;
    const end = (message: string, clear = false) => {
      setNote(message);
      setStopped(true);
      if (clear) setQuote(null);
    };
    const schedule = (ms: number) => {
      if (visible()) timer = window.setTimeout(update, ms);
    };
    async function update() {
      if (!visible()) return;
      try {
        const result =
          preflight || (await checkToday(symbol, anchor, abort.signal));
        preflight = undefined;
        if (!visible()) return;
        if (
          result.version !== "stock-today-v1" ||
          result.as_of !== anchor ||
          result.instrument_id !== symbol ||
          result.snapshot_id !== snapshot ||
          (tradingDay && result.trade_date !== tradingDay) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(result.trade_date) ||
          !/^\d{2}:\d{2}$/.test(result.minute)
        ) {
          end("交易日、证券或主行情已变化，请回到收盘图。", true);
          return;
        }
        tradingDay = result.trade_date;
        if (
          verifiedThrough &&
          (!result.calendar_checked || result.minute < verifiedThrough)
        ) {
          end("交易日历或当前时点无法核验，请重新打开。", true);
          return;
        }
        setData(result);
        const current = result.quote;
        if (current) {
          if (
            !result.calendar_checked ||
            !current.fetched_at.startsWith(tradingDay + "T") ||
            !/^[0-9a-f]{64}$/.test(current.sha256) ||
            !todayLine(current.points, current.through, result.minute).length
          ) {
            end("分时点的日期或时间序列未通过核验", true);
            return;
          }
          if (verifiedThrough && current.through < verifiedThrough) {
            end("来源时间回退，保留至 " + verifiedThrough);
            return;
          }
          verifiedThrough = current.through;
          setQuote(current);
        }
        const task = result.task;
        if (!result.can_request) {
          const message = result.reason || "当前不能查看盘中行情";
          if (!current) close(message);
          else end(message);
          return;
        }
        if (task && ["queued", "running"].includes(task.status)) {
          setNote(
            task.status === "queued"
              ? "已排队，等待本机工作进程…"
              : task.phase === "starting"
                ? "正在核对交易日…"
                : activityStage(task.phase, "正在读取分时…"),
          );
          schedule(1600);
          return;
        }
        if (
          task &&
          (task.minute === last || task.minute === result.minute) &&
          task.status !== "succeeded"
        ) {
          end(task.error_summary || task.message || "本次盘中请求已停止");
          return;
        }
        if (task?.minute === result.minute || last === result.minute) {
          if (!current) {
            end(
              verifiedThrough
                ? "本分钟没有可核验的分时点，保留至 " + verifiedThrough
                : "本分钟没有可核验的分时点，请稍后重新查看。",
            );
            return;
          }
          setNote(
            current.lag >= 2
              ? "来源滞后 " + current.lag + " 个交易分钟"
              : "每分钟更新",
          );
          schedule(Math.max(1000, Math.min(65000, result.next_ms || 60000)));
          return;
        }
        last = result.minute;
        setNote(
          result.calendar_checked
            ? "正在更新当日分时…"
            : "正在核验今天是否开市…",
        );
        await api(path, {
          method: "POST",
          signal: abort.signal,
          body: JSON.stringify({
            instrument_id: symbol,
            date: anchor,
            trade_date: tradingDay,
            minute: last,
            snapshot_id: snapshot,
          }),
        });
        schedule(850);
      } catch (e) {
        if (visible())
          end(
            e instanceof Error ? e.message : "未取得盘中行情，请稍后重新查看",
          );
      }
    }
    document.addEventListener("visibilitychange", leave);
    void update();
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", leave);
    };
  }, [symbol, anchor, snapshot, active, close, initial]);
  return { data, note, quote, stopped };
}
