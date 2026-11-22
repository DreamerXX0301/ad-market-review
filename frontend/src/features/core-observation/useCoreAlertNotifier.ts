import { useEffect, useRef, useState } from "react";
import { useApi, usePageActive } from "../../lib/api";
import { useToast } from "../../components/UI";
import {
  CORE_ALERTS_CHANGED,
  coreAlertArrivals,
  coreAlertDay,
  verifiedCoreAlertResponse,
} from "./coreAlertPresentation";
import type { CoreAlertCursor } from "./coreAlertPresentation";

const cursorKey = "core-observation-alert-cursor-v1";
function storedCursor(): CoreAlertCursor | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(cursorKey) || "null");
    return value &&
      typeof value.stream === "string" &&
      coreAlertDay(value.date) &&
      Number.isSafeInteger(value.sequence) &&
      value.sequence >= 0
      ? value
      : null;
  } catch {
    return null;
  }
}
function remember(cursor: CoreAlertCursor) {
  try {
    sessionStorage.setItem(cursorKey, JSON.stringify(cursor));
  } catch {
    /* Memory cursor still deduplicates. */
  }
}
export function useCoreAlertNotifier(today?: string) {
  const active = usePageActive(),
    toast = useToast();
  const [visible, setVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState === "visible",
  );
  const result = useApi<unknown>(
    active && visible ? "/core-observation/alerts/summary" : null,
    [today],
  );
  const [arrival, setArrival] = useState(0),
    [soundEnabled, setSoundEnabled] = useState(false),
    [soundError, setSoundError] = useState("");
  const audio = useRef<AudioContext | null>(null),
    cursor = useRef<CoreAlertCursor | null>(null),
    first = useRef(true);
  const paused = useRef(false),
    pausedData = useRef<unknown>(null);
  const health = useRef<{
    stream: string;
    date: string;
    state: string;
    attention: boolean;
  } | null>(null);
  const summary = !result.error
    ? verifiedCoreAlertResponse(result.data, today, true)
    : null;
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!active || !visible) return;
    const refresh = () => {
      if (document.visibilityState === "visible") result.reload();
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(CORE_ALERTS_CHANGED, refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CORE_ALERTS_CHANGED, refresh);
    };
  }, [active, visible, result.reload]);
  function beep() {
    const context = audio.current;
    if (!soundEnabled || !context || context.state !== "running") return;
    const oscillator = context.createOscillator(),
      gain = context.createGain();
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.frequency.value = 740;
    gain.gain.setValueAtTime(0.04, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.18);
  }
  useEffect(() => {
    if (!active || !visible || document.visibilityState !== "visible") {
      paused.current = true;
      pausedData.current = result.data;
      return;
    }
    if (!summary || (paused.current && result.data === pausedData.current))
      return;
    const previous = cursor.current || storedCursor();
    const baseline = first.current || paused.current;
    const decision = coreAlertArrivals(previous, summary, baseline);
    const priorHealth = health.current;
    if (summary.health) {
      const nextHealth = {
        stream: summary.stream_id || "",
        date: summary.date,
        state: summary.health.state,
        attention: summary.health.attention,
      };
      if (
        !baseline &&
        priorHealth &&
        priorHealth.stream === nextHealth.stream &&
        priorHealth.date === nextHealth.date &&
        nextHealth.attention &&
        (!priorHealth.attention || nextHealth.state !== priorHealth.state)
      )
        toast(`核心观察状态：${summary.health.label}。请打开铃铛核对。`);
      health.current = nextHealth;
    }
    first.current = false;
    paused.current = false;
    cursor.current = decision.cursor;
    remember(decision.cursor);
    if (decision.fresh.length) {
      setArrival((value) => value + 1);
      const latest = decision.fresh[0];
      const identity =
        latest.name && !latest.title.includes(latest.name)
          ? `${latest.name} · `
          : "";
      toast(
        `核心观察：${identity}${latest.title}${decision.fresh.length > 1 ? `，另有${decision.fresh.length - 1}条` : ""}。点击铃铛查看依据。`,
      );
      beep();
    }
  }, [active, visible, result.data, summary, soundEnabled, toast]);
  useEffect(
    () => () => {
      audio.current?.close().catch(() => {});
    },
    [],
  );
  async function toggleSound() {
    if (soundEnabled) {
      setSoundEnabled(false);
      setSoundError("");
      return;
    }
    try {
      const Audio =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Audio) throw Error("unsupported");
      audio.current ||= new Audio();
      await audio.current.resume();
      if (audio.current.state !== "running") throw Error("not running");
      setSoundEnabled(true);
      setSoundError("");
    } catch {
      setSoundEnabled(false);
      setSoundError("当前浏览器未能启用声音；页面提醒和铃铛仍可使用。");
    }
  }
  return { ...result, summary, arrival, soundEnabled, soundError, toggleSound };
}
