import { useContext, useEffect, useRef, useState } from "react";
import { api, usePageActive } from "../../../lib/api";
import { ChartBridge } from "./ChartBridge";
import { pulsePath, type Desk } from "./model";
import {
  requestFor,
  stopped,
  taskKey,
  type Comparison,
} from "./comparisonGrid";

const message = (e: unknown) =>
  e instanceof Error ? e.message : "本地行情未能核验";
const waiting = (status?: string | null) =>
  status === "queued" || status === "running";
export function useStrength(ctx: Desk, ids: string[]) {
  const chartOpen = useContext(ChartBridge)?.stockOpen;
  const [response, save] = useState<{ key: string; data: Comparison } | null>(
    null,
  );
  const [error, warn] = useState(""),
    [loading, busy] = useState(true);
  const [version, tick] = useState(0);
  const [interval, choose] = useState<"1" | "5">("1");
  const [permission, grant] = useState("");
  const retry = useRef(new Set<string>());
  const accepted = useRef("");
  const [halt, stop] = useState("");
  const sent = useRef(new Set<string>());
  const codes = ids.join(",");
  const { date, slot, following, revision } = ctx;
  const source = ctx.overview.source;
  const key = pulsePath("strength", {
    date,
    slot: following ? "latest" : slot,
    codes,
    follow: following,
  });
  const active = usePageActive();
  const occluded = !active || (following && !!chartOpen);
  const enabled = following && !occluded && key === permission;
  const data =
    response?.key === key &&
    response.data.source === source &&
    response.data.slot === slot
      ? response.data
      : null;
  useEffect(() => {
    grant("");
    accepted.current = "";
    sent.current.clear();
    retry.current.clear();
    stop("");
  }, [key]);
  useEffect(() => {
    if (occluded) {
      grant("");
      return;
    }
    // Reopening a hidden, fixed comparison reuses only the same successful
    // receipt. Explicit rechecks, slots, source revisions and live reads bypass it.
    const stamp = JSON.stringify([key, source, revision, slot, version]);
    if (!following && accepted.current === stamp) return;
    let closed = false,
      timer = 0,
      current: AbortController | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      current?.abort();
    };
    const later = (ms: number) => {
      if (following && !document.hidden && !closed)
        timer = window.setTimeout(update, ms);
    };
    async function update() {
      cancel();
      if (document.hidden || closed) return;
      const controller = new AbortController();
      current = controller;
      const { signal } = controller;
      const present = () => !closed && !signal.aborted && !document.hidden;
      busy(true);
      try {
        const result = await api<Comparison>(key, { signal });
        if (!present()) return;
        if (
          result.date !== date ||
          result.following !== following ||
          !result.known ||
          result.rows.map((r) => r.id).join(",") !== codes
        ) {
          save(null);
          grant("");
          warn("观察时点或证券已变化，请刷新当前档位。");
          return;
        }
        if (result.source !== source || result.slot !== slot) {
          // A second publication may arrive after the clock read. Wait for
          // the workspace to accept it before displaying or requesting more.
          save(null);
          warn(
            following
              ? "盘中快照已变化，正在等待主线同步。"
              : "当前档位的来源已变化，请刷新后重试。",
          );
          later(25000);
          return;
        }
        accepted.current = stamp;
        save({ key, data: result });
        warn("");
        const jobs = result.rows.map((r) => r.tape.request);
        if (enabled) {
          const failed = result.rows.some(
            (r) => stopped(r.tape.request) && !retry.current.has(taskKey(r)),
          );
          if (failed || jobs.every((r) => !r?.allowed)) {
            grant("");
            stop(
              failed
                ? "有任务暂停、取消或未完成，已停止主动更新。下个交易分钟可手动重新开启。"
                : "当前已不在盘中更新时段。",
            );
            return;
          }
          let submitted = false;
          for (const row of result.rows) {
            const request = requestFor(row, date, retry.current);
            if (
              !request ||
              (interval === "5" && Number(request.minute.slice(-2)) % 5 !== 0)
            )
              continue;
            const receipt = JSON.stringify(request);
            if (!present()) return;
            if (sent.current.has(receipt)) continue;
            sent.current.add(receipt);
            // Only a foreground opt-in may enqueue a per-symbol request. The
            // worker rechecks the calendar, live minute, snapshot and owner.
            await api("/market/stock-tape/today", {
              method: "POST",
              body: receipt,
              signal,
            });
            submitted = true;
          }
          if (submitted) {
            later(1600);
            return;
          }
        }
        later(
          jobs.some((r) => waiting(r?.status)) ? 3000 : enabled ? 11000 : 25000,
        );
      } catch (e) {
        if (!present()) return;
        accepted.current = "";
        warn(message(e));
        if (enabled) {
          grant("");
          stop(message(e) + "，已停止主动更新。");
        } else later(30000);
      } finally {
        if (present()) busy(false);
      }
    }
    const visibility = () => {
      if (document.hidden) {
        cancel();
        grant("");
      } else {
        if (!following)
          document.removeEventListener("visibilitychange", visibility);
        void update();
      }
    };
    if (following || document.hidden)
      document.addEventListener("visibilitychange", visibility);
    void update();
    return () => {
      closed = true;
      cancel();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [
    key,
    version,
    revision,
    enabled,
    occluded,
    source,
    date,
    codes,
    slot,
    following,
    interval,
  ]);
  const interrupted = data?.rows.filter((r) => stopped(r.tape.request)) ?? [];
  const wait = interrupted.some(
    (r) => r.tape.request?.last === r.tape.request?.minute,
  );
  return {
    data,
    enabled,
    interval,
    setInterval: choose,
    loading,
    error,
    halt,
    wait,
    retry: !!interrupted.length,
    reload: () => tick((v) => v + 1),
    toggle: () => {
      retry.current = new Set(interrupted.map(taskKey));
      stop("");
      grant(enabled ? "" : key);
    },
  };
}
