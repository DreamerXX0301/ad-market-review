import { useEffect, useRef, useState } from "react";
import { api, subscribeReadChanges } from "../../lib/api";
import type { NoticeWindow, RecentNotices, TapeData } from "./stockTapeModel";

const endpoint = "/market/stock-tape/recent-notices";
type State = {
  key: string;
  result?: RecentNotices;
  note?: string;
  deferred?: boolean;
  queued?: boolean;
};
const running = (result: RecentNotices) =>
  result.task?.status === "queued" || result.task?.status === "running";

function validItems(window: NoticeWindow, id: string, end: string) {
  const start = window.start;
  return !!(
    window.end === end &&
    start &&
    start <= end &&
    window.source === "巨潮资讯" &&
    Array.isArray(window.items) &&
    window.items.length <= 30 &&
    window.items.every(
      (item) =>
        !!item &&
        typeof item.title === "string" &&
        typeof item.url === "string" &&
        item.url.startsWith(
          "https://www.cninfo.com.cn/new/disclosure/detail?",
        ) &&
        new URL(item.url).searchParams.get("stockCode") === id.slice(0, 6) &&
        item.published_date >= start &&
        item.published_date <= end,
    )
  );
}

// The provider's first page has neither an official document nor a complete
// count. Keep it outside the verified CNInfo path, even on a zero-row result.
function fallbackFor(tape: TapeData, value?: RecentNotices) {
  const page = value?.fallback;
  const day = tape.as_of;
  const date = (s: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (
    value?.available ||
    !page ||
    page.version !== "notice-fallback-v1" ||
    page.source !== "同花顺" ||
    page.available !== true ||
    page.complete !== false ||
    page.official_document !== false ||
    page.instrument_id !== tape.instrument_id ||
    page.as_of !== day ||
    page.snapshot_id !== tape.snapshot_id ||
    page.end !== day ||
    !page.start ||
    !date(page.start) ||
    Date.parse(day) - Date.parse(page.start) !== 29 * 86_400_000 ||
    !Number.isFinite(page.expires_ms) ||
    page.expires_ms <= Date.now() ||
    typeof page.fetched_at !== "string" ||
    !Number.isFinite(Date.parse(page.fetched_at)) ||
    page.fetched_at.slice(0, 10) < day ||
    !Array.isArray(page.items) ||
    !page.items.length ||
    page.items.length > 20
  )
    return;
  const ids = new Set<string>();
  for (const item of page.items) {
    if (
      !item ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.announcement_id !== "string" ||
      !/^[0-9]{1,40}$/.test(item.announcement_id) ||
      ids.has(item.announcement_id) ||
      !date(item.published_date) ||
      item.published_date < page.start ||
      item.published_date > day
    )
      return;
    ids.add(item.announcement_id);
    const link =
      "://news.10jqka.com.cn/field/sn/" +
      item.published_date.replaceAll("-", "") +
      "/" +
      item.announcement_id +
      ".shtml";
    if (
      item.url !== null &&
      item.url !== "https" + link &&
      item.url !== "http" + link
    )
      return;
  }
  return page;
}

export function boundNotices(tape: TapeData, result?: RecentNotices) {
  return !!(
    tape.latest &&
    result?.version === "stock-notices-v1" &&
    result.instrument_id === tape.instrument_id &&
    result.as_of === tape.as_of &&
    result.snapshot_id === tape.snapshot_id &&
    (!result.available || validItems(result, tape.instrument_id, tape.as_of))
  );
}

/** The initial tape already contains local notices. Delay only the optional
 * single-stock worker job and poll its small receipt, never the whole tape. */
export function useRecentNotices(
  tape: TapeData | null,
  enabled: boolean,
  drawerKey = "",
) {
  const [state, set] = useState<State>({ key: "" });
  const submitted = useRef("");
  const deferral = useRef({ key: "", count: 0, until: 0 });
  const base =
    tape && !tape.notices.available && boundNotices(tape, tape.recent_notices)
      ? tape.recent_notices
      : undefined;
  const key = base
    ? [base.instrument_id, base.as_of, base.snapshot_id].join("|")
    : "";
  const current = base && state.key === key ? state : undefined;
  // Count visible time once per drawer, including time spent reading the
  // local chart. No write is possible until both chart and tape agree.
  const since = useRef(0);
  useEffect(() => {
    const mark = () => {
      since.current = enabled && drawerKey && !document.hidden ? Date.now() : 0;
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [enabled, drawerKey]);
  const result =
    base?.available &&
    (!current?.result?.available ||
      (base.fetched_at ?? "") >= (current.result.fetched_at ?? ""))
      ? base
      : (current?.result ?? base);
  useEffect(() => {
    if (!enabled || !tape || !base || !tape.latest) return;
    let controller: AbortController | undefined;
    const unsubscribe = subscribeReadChanges?.((changes) => {
      if (
        !changes.some(
          (c) => c.scope === "close_notices" && c.date === base.as_of,
        )
      )
        return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const url =
        endpoint +
        "?" +
        new URLSearchParams({
          instrument_id: base.instrument_id,
          date: base.as_of,
        });
      api<RecentNotices>(url, { signal })
        .then((value) => {
          if (
            !signal.aborted &&
            boundNotices(tape, value) &&
            (value.available ||
              fallbackFor(tape, value) ||
              value.fallback_reason)
          )
            set({ key, result: value });
        })
        .catch(() => {
          /* Keep the previous verified window on a temporary read failure. */
        });
    });
    return () => {
      unsubscribe?.();
      controller?.abort();
    };
  }, [enabled, tape, base, key]);
  const completed =
    !!current && !current.deferred && (!!current.result || !!current.note);
  const allowed = !!tape?.opening?.enabled && !!base?.can_auto;
  useEffect(() => {
    if (
      !enabled ||
      !tape ||
      !base ||
      completed ||
      base.available ||
      (!allowed && !running(base))
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const parent = tape;
    const queued = running(base);
    const mayStart = allowed && !base.task;
    if (deferral.current.key !== key)
      deferral.current = { key, count: 0, until: 0 };
    const { instrument_id, as_of: date, snapshot_id } = base;
    const url = endpoint + "?" + new URLSearchParams({ instrument_id, date });
    let timer: number | undefined;
    let pending = false,
      polls = 0;
    const visible = () => !signal.aborted && !document.hidden;
    async function check() {
      if (!visible() || pending) return;
      pending = true;
      try {
        const create = mayStart && submitted.current !== key;
        submitted.current = key;
        const value = await api<RecentNotices>(
          create ? endpoint : url,
          create
            ? {
                method: "POST",
                signal,
                body: JSON.stringify({
                  instrument_id,
                  date,
                  snapshot_id,
                  trigger: "open",
                }),
              }
            : { signal },
        );
        if (!visible()) return;
        if (!boundNotices(parent, value)) {
          set({ key, note: "公告与当前证券或日期不符，已隔离" });
          return;
        }
        // A busy worker or a provider cooldown can decline admission before
        // creating any job. Only that explicit response permits another POST.
        const wait = value.retry_after_ms;
        if (
          create &&
          !value.task &&
          !value.available &&
          !value.can_auto &&
          typeof wait === "number" &&
          Number.isInteger(wait) &&
          wait > 0 &&
          wait <= 900_000 &&
          deferral.current.count < 4
        ) {
          const delay = Math.max(wait, 3000 * 2 ** deferral.current.count);
          deferral.current = {
            key,
            count: deferral.current.count + 1,
            until: Date.now() + delay,
          };
          submitted.current = "";
          set({
            key,
            deferred: true,
            note:
              wait > 3000
                ? "公告来源暂缓，保持此页打开，约 " +
                  Math.ceil(delay / 60_000) +
                  " 分钟后自动核对。"
                : "后台任务较多，稍后自动核对近 30 日公告。",
          });
          timer = window.setTimeout(check, delay);
        } else if (!running(value)) {
          set({ key, result: value });
        } else if (++polls < 24) {
          set({ key, queued: value.task?.status === "queued" });
          // Keep reading the small receipt through a slow source or one
          // worker queue turn. Only the first request can enqueue the job.
          timer = window.setTimeout(
            check,
            polls <= 3 ? 850 : polls <= 8 ? 1550 : 4000,
          );
        } else {
          set({ key, note: "近期公告仍在后台核对，已保留现有资料。" });
        }
      } catch {
        if (visible()) set({ key, note: "近期公告暂不可用，请稍后手动查看" });
      } finally {
        pending = false;
      }
    }
    function schedule() {
      window.clearTimeout(timer);
      if (visible())
        timer = window.setTimeout(
          check,
          Math.max(
            queued || submitted.current === key
              ? 500
              : since.current
                ? Math.max(0, 1400 - (Date.now() - since.current))
                : 1400,
            deferral.current.until - Date.now(),
          ),
        );
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [allowed, base, completed, enabled, key, tape]);
  const checking = !!(
    base &&
    !result?.available &&
    !completed &&
    (allowed || running(base)) &&
    enabled
  );
  // An older receipt is reference material only. It cannot satisfy the
  // current request, suppress it or replace a verified empty response.
  const saved = base?.previous;
  const fallback =
    tape && !result?.available
      ? (fallbackFor(tape, result) ?? fallbackFor(tape, base))
      : undefined;
  const previous =
    !result?.available &&
    tape &&
    saved?.available &&
    saved.instrument_id === tape.instrument_id &&
    saved.snapshot_id &&
    saved.as_of < tape.as_of &&
    saved.expires_ms > Date.now() &&
    !!saved.items?.length &&
    validItems(saved, tape.instrument_id, saved.as_of)
      ? saved
      : undefined;
  return {
    checking,
    previous,
    fallback,
    data: result?.available ? result : undefined,
    note: result?.available
      ? undefined
      : current?.note ||
        result?.fallback_reason ||
        (result?.fallback && !fallback
          ? "同花顺备用公告未通过核验或已过期"
          : undefined) ||
        result?.reason ||
        (checking
          ? (current?.queued ?? base?.task?.status === "queued")
            ? "近 30 日公告已排队，核对后自动更新。"
            : "正在核对近 30 日公告…"
          : undefined),
  };
}
