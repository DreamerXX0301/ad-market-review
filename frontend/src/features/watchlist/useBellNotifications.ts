import { useEffect, useRef, useState } from "react";

type Snapshot = {
  date: string;
  core_stream_id: string | null;
  unread_stock_ids: string[];
};

const WINDOW_MS = 60_000;

export function useBellNotifications(
  active: boolean,
  summary: Snapshot | null,
  toast: (message: string) => void,
) {
  const [accent, setAccent] = useState(false);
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
  const batchTimer = useRef<number | null>(null);
  const accentTimer = useRef<number | null>(null);
  const current = useRef<Snapshot | null>(null);

  function cancelBatch() {
    if (batchTimer.current !== null) window.clearTimeout(batchTimer.current);
    batchTimer.current = null;
    pending.current.clear();
  }

  useEffect(() => {
    current.current = summary;
    if (!active) {
      cursor.current = null;
      cancelBatch();
      return;
    }
    if (!summary) return;
    const { date, core_stream_id: stream, unread_stock_ids: ids } = summary;
    const previous = cursor.current;
    if (!previous || date !== previous.date || stream !== previous.stream) {
      cursor.current = { date, stream, seen: new Set(ids) };
      cancelBatch();
      return;
    }
    for (const id of ids) {
      if (!previous.seen.has(id)) pending.current.add(id);
      previous.seen.add(id);
    }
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
      toast(`新增盘中机会 ${count} 只股票，点击铃铛查看。`);
      setAccent(true);
      accentTimer.current = window.setTimeout(() => setAccent(false), 6_000);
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
      if (accentTimer.current !== null)
        window.clearTimeout(accentTimer.current);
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
  return { accent, soundEnabled, soundError, toggleSound };
}
