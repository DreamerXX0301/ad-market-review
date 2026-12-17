/** Drafts live only as text and whitelisted page anchors in the mounted AI hub.
 * No chat contents, attachment bytes, permissions or provider settings are saved. */
import { useLayoutEffect, useRef, useState } from "react";
import {
  aiLaunchLocation,
  readAILaunch,
  type AILaunch,
  type AILaunchContext,
} from "../ai/aiNavigation";
import type { AISession } from "../ai/aiTypes";
import { useAIIdentifier } from "../ai/useAIIdentifier";
import { marketPageLink } from "../../components/marketViewDate";
import { stageHref, stageLabel } from "./navigation";

export const questionLength = 1800;
export const prompts = [
  ["找反证", "哪些证据能推翻这个判断？"],
  ["检查缺口", "请列出缺少的来源、日期与分母。"],
  ["整理明日观察", "请整理下一交易日需要观察的指标与核验方法。"],
] as const;
export type Question = { text: string; context: AILaunchContext };
export type Draft = Question & { id: string };
type Pending = {
  draft: Question;
  files: number;
  proceed: () => void;
  cancel?: () => void;
};
export function questionTitle(c: AILaunchContext) {
  if (c.kind === "stock")
    return (
      (c.instrumentName || c.instrumentId || "个股") +
      (c.reportId ? " · 研究报告" : " · 个股研究")
    );
  if (c.newsContext)
    return c.newsContext.kind === "event"
      ? "日历事件"
      : c.newsContext.kind === "news"
        ? "所选消息"
        : "当日消息";
  if (c.marketStage)
    return (
      stageLabel(c.marketStage) +
      " · " +
      (c.marketStage === "close"
        ? "收盘复盘"
        : c.marketStage === "noon"
          ? "午评快照"
          : c.marketStage === "auction"
            ? "盘前竞价"
            : "盘中观察")
    );
  if (c.marketScope === "full_review") return "完整复盘";
  return c.asOf ? "盘面复盘" : "独立问题";
}
export function questionSource(c: AILaunchContext) {
  if (c.kind === "stock") {
    const p = new URLSearchParams();
    if (c.instrumentId) p.set("instrument_id", c.instrumentId);
    if (c.asOf) p.set("as_of", c.asOf);
    if (c.reportId) p.set("report_id", c.reportId);
    return "#research" + (p.size ? "?" + p : "");
  }
  if (c.newsContext) return marketPageLink("news-events", c.asOf);
  if (c.marketStage && c.asOf) return stageHref(c.asOf, c.marketStage);
  return marketPageLink("market", c.asOf);
}
export function questionAnchor(
  c: AILaunch,
  session?: AISession,
): AILaunchContext {
  if (session)
    return {
      kind: session.kind,
      instrumentId: session.instrument_id,
      reportId: session.report_id,
      asOf: session.as_of,
    };
  const {
    kind,
    instrumentId,
    instrumentName,
    reportId,
    asOf,
    marketStage,
    marketScope,
    newsContext,
  } = c;
  return {
    kind,
    instrumentId,
    instrumentName,
    reportId,
    asOf,
    marketStage,
    marketScope,
    newsContext,
  };
}
export function sameQuestion(a: Question, b: Question) {
  return (
    a.text === b.text &&
    aiLaunchLocation(a.context) === aiLaunchLocation(b.context)
  );
}

export function useQuestions(
  launch: AILaunch,
  setLaunch: (v: AILaunch) => void,
) {
  const createId = useAIIdentifier();
  const [saved, list] = useState<Draft[]>([]);
  const [loading, replace] = useState<{ key: string; text: string } | null>(
    null,
  );
  const [pending, ask] = useState<Pending | null>(null);
  const current = useRef<{
    draft: Question;
    files: number;
    hash: string;
    busy: boolean;
  } | null>(null);
  const incoming = useRef<(next: AILaunch) => void>(() => {});
  function store(draft: Question) {
    if (!draft.text.trim()) return false;
    const id = createId();
    if (!id) return false;
    list((prev) =>
      prev.some((v) => sameQuestion(v, draft))
        ? prev
        : [{ id, text: draft.text, context: draft.context }, ...prev],
    );
    return true;
  }
  function guard(proceed: () => void, cancel?: () => void) {
    const v = current.current;
    if (v?.busy) {
      cancel?.();
      return;
    }
    if (
      v &&
      (v.files ||
        (v.draft.text.trim() && !saved.some((s) => sameQuestion(s, v.draft))))
    )
      ask({ ...v, proceed, cancel });
    else proceed();
  }
  function open(draft: Question = { context: { kind: "market" }, text: "" }) {
    const id = createId();
    if (!id) return;
    guard(() => {
      const url = aiLaunchLocation(draft.context, id),
        next = readAILaunch(url);
      window.history.replaceState(window.history.state, "", url);
      replace({ key: next.key, text: draft.text });
      setLaunch(next);
    });
  }
  useLayoutEffect(() => {
    incoming.current = (next) => {
      if (next.key === launch.key) return;
      const old = current.current?.hash;
      const url = window.location.hash;
      const restore = (hash?: string) => {
        if (hash && window.location.hash.split("?")[0] === "#ai")
          window.history.replaceState(window.history.state, "", hash);
      };
      guard(
        () => {
          restore(url);
          replace(null);
          setLaunch(next);
        },
        () => restore(old),
      );
    };
  });
  return {
    launch,
    incoming,
    saved,
    current,
    pending,
    open,
    store,
    guard,
    initial: loading?.key === launch.key ? loading.text : undefined,
    remove: (id: string) => list((prev) => prev.filter((r) => r.id !== id)),
    resolve: (choice: "cancel" | "store" | "discard") => {
      if (!pending) return;
      if (choice === "store" && !store(pending.draft)) return;
      ask(null);
      if (choice === "cancel") {
        pending.cancel?.();
        return;
      }
      pending.proceed();
    },
  };
}
export type Questions = ReturnType<typeof useQuestions>;
