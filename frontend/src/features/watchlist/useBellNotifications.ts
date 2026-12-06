import { useEffect, useRef, useState } from "react";

type Snapshot = {
  date: string;
  core_stream_id: string | null;
  unread_stock_ids: string[];
  observed_stock_ids?: string[];
};

const WINDOW_MS = 60_000;
const SEEN_STORAGE = "workbench-bell-seen";
const TOAST_STORAGE = "workbench-bell-toast";

function storedSeen(date: string): string[] {
  try {
    const stored = JSON.parse(
      window.sessionStorage.getItem(SEEN_STORAGE) || "null",
    );
    return stored?.date === date && Array.isArray(stored.ids)
      ? stored.ids.filter((id: unknown) => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function remember(date: string, seen: Set<string>) {
  try {
    window.sessionStorage.setItem(
      SEEN_STORAGE,
      JSON.stringify({ date, ids: [...seen] }),
    );
  } catch {
    // The in-memory session still works when browser storage is unavailable.
  }
}

export function savedToastPreference() {
  try {
    return window.sessionStorage.getItem(TOAST_STORAGE) !== "off";
  } catch {
    return true;
  }
}

export function useBellNotifications(
  active: boolean,
  summary: Snapshot | null,
  toast: (message: string) => void,
) {
  const [toastEnabled, setToastEnabled] = useState(savedToastPreference);
  const toastOn = useRef(toastEnabled);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundError, setSoundError] = useState("");
  const sound = useRef<AudioContext | null>(null);
  const soundOn = useRef(false);
  const cursor = useRef<{
    date: string;
    stream: string | null;
    seen: Set<string>;
  } | null>(null);
  const pending = useRef(new Set<string>());
  const needsBaseline = useRef(true);
  const batchTimer = useRef<number | null>(null);
  const current = useRef<Snapshot | null>(null);

  function cancelBatch() {
    if (batchTimer.current !== null) window.clearTimeout(batchTimer.current);
    batchTimer.current = null;
    pending.current.clear();
  }

  useEffect(() => {
    current.current = summary;
    if (!active) {
      needsBaseline.current = true;
      cancelBatch();
      return;
    }
    if (!summary) return;
    const { date, core_stream_id: stream, unread_stock_ids: ids } = summary;
    const previous = cursor.current;
    const observed = summary.observed_stock_ids ?? ids;
    if (
      !previous ||
      date !== previous.date ||
      stream !== previous.stream ||
      needsBaseline.current
    ) {
      const seen =
        previous?.date === date ? previous.seen : new Set(storedSeen(date));
      for (const id of observed) seen.add(id);
      for (const id of ids) seen.add(id);
      cursor.current = { date, stream, seen };
      needsBaseline.current = false;
      remember(date, seen);
      cancelBatch();
      return;
    }
    const size = previous.seen.size;
    for (const id of ids) {
      if (!previous.seen.has(id)) pending.current.add(id);
      previous.seen.add(id);
    }
    for (const id of observed) previous.seen.add(id);
    if (previous.seen.size !== size) remember(date, previous.seen);
    if (batchTimer.current !== null || !pending.current.size) return;
    batchTimer.current = window.setTimeout(() => {
      const latest = current.current;
      const count =
        latest?.date === date
          ? latest.unread_stock_ids.filter((id) => pending.current.has(id))
              .length
          : 0;
      cancelBatch();
      if (!count || document.visibilityState !== "visible") return;
      if (toastOn.current)
        toast(`新增盘中确认 ${count} 只股票，点击铃铛查看。`);
      const audio = sound.current;
      if (soundOn.current && audio?.state === "running") {
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.connect(gain);
        gain.connect(audio.destination);
        oscillator.frequency.value = 740;
        gain.gain.setValueAtTime(0.04, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.18);
        oscillator.start();
        oscillator.stop(audio.currentTime + 0.18);
      }
    }, WINDOW_MS);
  }, [active, summary, toast]);
  useEffect(
    () => () => {
      cancelBatch();
      sound.current?.close().catch(() => {});
      sound.current = null;
    },
    [],
  );

  async function toggleSound() {
    if (soundOn.current) {
      soundOn.current = false;
      setSoundEnabled(false);
      setSoundError("");
      return;
    }
    try {
      const Audio =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Audio) throw new Error("Web Audio unavailable");
      sound.current ??= new Audio();
      await sound.current.resume();
      if (sound.current.state !== "running")
        throw new Error("Web Audio suspended");
      soundOn.current = true;
      setSoundEnabled(true);
      setSoundError("");
    } catch {
      setSoundError("当前浏览器未能启用声音。");
    }
  }
  function toggleToast() {
    toastOn.current = !toastOn.current;
    setToastEnabled(toastOn.current);
    try {
      window.sessionStorage.setItem(
        TOAST_STORAGE,
        toastOn.current ? "on" : "off",
      );
    } catch {
      // The current view can still change the preference.
    }
  }
  return { toastEnabled, toggleToast, soundEnabled, soundError, toggleSound };
}
