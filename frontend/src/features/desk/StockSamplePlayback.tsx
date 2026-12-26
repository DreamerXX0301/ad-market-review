import { useEffect, useState } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";

/** Replay only the selected prefix. Full-day rows require an explicit scope change. */
export function useSamplePlayback(length: number) {
  const [index, seek] = useState<number | null>(null);
  const [playing, play] = useState(false);
  const last = Math.max(0, length - 1);
  const end = index == null ? last : Math.max(0, Math.min(index, last));
  useEffect(() => {
    if (!playing) return;
    if (end >= last || document.hidden) {
      play(false);
      return;
    }
    const t = window.setTimeout(() => seek(end + 1), 400);
    return () => window.clearTimeout(t);
  }, [playing, end, last]);
  return { end, last, playing, play, seek };
}
export function SamplePlayback({
  state,
  time,
  from,
  onMove,
  unit = "点",
}: {
  state: ReturnType<typeof useSamplePlayback>;
  time: string;
  from?: number;
  onMove?: () => void;
  unit?: string;
}) {
  const { end, last, playing, play, seek } = state;
  function jump(i: number | null) {
    play(false);
    seek(i);
    onMove?.();
  }
  if (!last) return null;
  return (
    <div className="sample-player">
      {from != null && from >= 0 && (
        <button
          type="button"
          className="sample-jump"
          onClick={() => jump(from)}
        >
          定位提醒
        </button>
      )}
      <button
        type="button"
        aria-label="上一点"
        disabled={!end}
        onClick={() => jump(end - 1)}
      >
        <SkipBack size={14} />
      </button>
      <button
        type="button"
        aria-label={playing ? "暂停回放" : "播放留档"}
        onClick={() => {
          if (!playing && end === last)
            seek(from != null && from >= 0 && from < last ? from : 0);
          onMove?.();
          play(!playing);
        }}
      >
        {playing ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <input
        type="range"
        aria-label="回放进度"
        aria-valuetext={time + " · 第 " + (end + 1) + unit}
        min={0}
        max={last}
        value={end}
        onChange={(e) => jump(Number(e.target.value))}
      />
      <span>{time}</span>
      <button
        type="button"
        aria-label="下一点"
        disabled={end === last}
        onClick={() => jump(end + 1)}
      >
        <SkipForward size={14} />
      </button>
      <button
        className="sample-jump"
        type="button"
        onClick={() => jump(null)}
        disabled={end === last && !playing}
      >
        末点
      </button>
    </div>
  );
}
