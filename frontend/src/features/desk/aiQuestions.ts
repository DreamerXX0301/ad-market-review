/** Drafts live only as text and whitelisted page anchors in the mounted AI hub.
 * No chat contents, attachment bytes, permissions or provider settings are saved. */
import { useLayoutEffect, useRef, useState } from "react";
import {
  aiLaunchLocation,
  aiMarketStage,
  aiPeriod,
  validOrigin,
  readAILaunch,
  type AILaunch,
  type AILaunchContext,
} from "../ai/aiNavigation";
import { chatSessionTitle } from "../ai/aiState";
import type { AISession } from "../ai/aiTypes";
import { useAIIdentifier } from "../ai/useAIIdentifier";
import { marketPageLink } from "../../components/marketViewDate";
import { stageHref, stageLabel } from "./navigation";

export const questionLength = 2000;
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
  restoreEditor?: () => void;
  proceed: () => void;
  cancel?: () => void;
};
export function briefTitle(s: AISession) {
  const title = chatSessionTitle(s);
  const day = s.as_of?.replace(
    /^\d{4}-(\d\d)-(\d\d)$/,
    (_, m, d) => Number(m) + " 月 " + Number(d) + " 日",
  );
  const stage = title.match(
    /^解读 (\d{4}-\d{2}-\d{2}) (\d\d:\d\d) 的盘中观察快照/,
  );
  if (day && stage && stage[1] === s.as_of)
    return day + "盘中复盘 · " + stage[2];
  const checked =
    s.as_of &&
    title.match(/(?:核对|复核)\s*(\d{4}-\d{2}-\d{2})\s*(\d\d:\d\d).*盘中/);
  if (checked && checked[1] === s.as_of)
    return "核对 " + checked[2] + " 盘中快照";
  if (day && title.startsWith("请完整复盘 " + s.as_of + " 的 A 股盘面"))
    return day + "完整复盘";
  if (s.kind === "stock" && s.instrument_id && /^请研究/.test(title))
    return title.slice(3).split("。")[0] + " · 个股研究";
  const words = title.replace(/\s+/g, " ").trim();
  if (words.length > 35) {
    const first = words.split(/(?<=[。？！])/u)[0];
    if (first.length >= 10 && first.length <= 35) return first;
    const short = words.match(/^\s*[^，。！？]{9,32}[，。！？]/)?.[0];
    return short ?? Array.from(words).slice(0, 32).join("") + "…";
  }
  return words;
}

export function questionTitle(c: AILaunchContext) {
  if (c.indexId)
    return `指数 ${c.indexId} · ${{ D: "日线", W: "周线", M: "月线" }[c.indexPeriod ?? "D"]}`;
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
  const origin = validOrigin(c.origin);
  const p = new URLSearchParams();
  const path = (page: string) => "#" + page + (p.size ? "?" + p : "");
  const withScroll = () => {
    if (origin?.scroll) p.set("ai_scroll", String(origin.scroll));
  };
  if (
    origin &&
    (origin.surface === "profile" || origin.surface === "chart") &&
    (c.instrumentId || c.indexId) &&
    c.asOf
  ) {
    if (origin.date) p.set("date", origin.date);
    if (origin.slot) p.set("slot", origin.slot);
    if (origin.panel) p.set("panel", origin.panel);
    p.set("ai_drawer", c.instrumentId || c.indexId!);
    p.set("ai_quote", c.asOf);
    p.set("ai_period", origin.period || "D");
    p.set("ai_surface", origin.surface);
    withScroll();
    return path(origin.page);
  }
  if (c.kind === "stock" || c.indexId || origin?.return_index) {
    const symbol = c.instrumentId || c.indexId || origin?.return_index;
    if (symbol) p.set("instrument_id", symbol);
    if (c.asOf) p.set("as_of", c.asOf);
    if (c.reportId) p.set("report_id", c.reportId);
    if (c.indexId || origin?.return_index) p.set("index", "1");
    const period = c.indexPeriod || origin?.period;
    if (period) p.set("period", period);
    withScroll();
    return path("research");
  }
  if (c.newsContext) {
    if (c.asOf) p.set("date", c.asOf);
    const n = c.newsContext;
    p.set("ai_news", n.kind);
    if (n.kind !== "day") {
      p.set("ai_source", n.source);
      p.set("ai_item", n.id);
      if (n.kind === "event") p.set("ai_days", String(n.days));
    }
    withScroll();
    return path("news-events");
  }
  if (
    c.asOf &&
    ((origin?.page === "intraday" && (origin.slot || c.marketStage)) ||
      (origin?.page === "noon" && origin.panel))
  ) {
    p.set("date", c.asOf);
    if (origin.page === "intraday")
      p.set("slot", c.marketStage || origin.slot!);
    if (origin.panel) p.set("panel", origin.panel);
    withScroll();
    return path(origin.page);
  }
  if (c.marketStage && c.asOf) {
    const stage = stageHref(c.asOf, c.marketStage);
    return (
      stage +
      (origin?.panel ? "&panel=" + origin.panel : "") +
      (origin?.scroll ? "&ai_scroll=" + origin.scroll : "")
    );
  }
  if (origin?.page === "market") {
    if (c.asOf) p.set("date", c.asOf);
    if (origin.panel) p.set("panel", origin.panel);
    withScroll();
    return path("market");
  }
  return marketPageLink("market", c.asOf);
}
export function questionAnchor(
  c: AILaunch,
  session?: AISession,
): AILaunchContext {
  if (session) {
    const ctx = session.context;
    return {
      kind: session.kind,
      instrumentId: session.instrument_id || ctx?.instrument_id,
      reportId: session.report_id || ctx?.report_id,
      asOf: session.as_of || ctx?.as_of,
      marketStage: aiMarketStage(ctx?.market_stage),
      marketScope:
        ctx?.market_scope === "full_review" ? "full_review" : undefined,
      newsContext: ctx?.news_context,
      indexId: ctx?.index_id,
      indexPeriod: aiPeriod(ctx?.index_period),
      origin: validOrigin(ctx?.origin),
    };
  }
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
    indexId: c.indexId,
    indexPeriod: c.indexPeriod,
    origin: c.origin,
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
  // Only metadata for this open tab. Never persist a transcript or attachment here.
  const [marks, mark] = useState<
    { id: string; session: AISession; round: number; title: string }[]
  >([]);
  const [labels, relabel] = useState<Record<string, string>>({});
  const [pinned, setPinned] = useState<string[]>([]);
  const [collapsed, collapse] = useState(false);
  const [saved, list] = useState<Draft[]>([]);
  const [loading, replace] = useState<{ key: string; text: string } | null>(
    null,
  );
  const [pending, ask] = useState<Pending | null>(null);
  const current = useRef<{
    draft: Question;
    files: number;
    restoreEditor?: () => void;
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
    marks,
    mark,
    labels,
    relabel,
    collapsed,
    collapse,
    pinned,
    title: (row: AISession) => labels[row.session_id] || briefTitle(row),
    pin: (id: string) =>
      setPinned((prev) =>
        prev.includes(id) ? prev.filter((v) => v !== id) : [id, ...prev],
      ),
    forget: (id: string) => {
      mark((prev) => prev.filter((x) => x.session.session_id !== id));
      setPinned((prev) => prev.filter((v) => v !== id));
      relabel((prev) => {
        const result = { ...prev };
        delete result[id];
        return result;
      });
    },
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
        pending.restoreEditor?.();
        return;
      }
      pending.proceed();
      requestAnimationFrame(() => {
        if (window.location.hash.split("?")[0] !== "#ai") return;
        const input = document.querySelector<HTMLTextAreaElement>(
          ".ui-question-form textarea, .ai-hub-page .ai-composer textarea",
        );
        if (input?.getClientRects().length)
          input.focus({ preventScroll: true });
      });
    },
  };
}
export type Questions = ReturnType<typeof useQuestions>;
