export const originals = [
  {
    id: "opening",
    title: "开盘前奏",
    scene: "盘前热身",
    detail: "轻放克 · 96 BPM",
    seconds: 80,
  },
  {
    id: "focus",
    title: "盯盘节拍",
    scene: "盘中专注",
    detail: "Lo-fi · 80 BPM",
    seconds: 96,
  },
  {
    id: "close",
    title: "收盘之后",
    scene: "盘后复盘",
    detail: "指弹吉他 · 64 BPM",
    seconds: 120,
  },
  {
    id: "sunset",
    title: "落日航线",
    scene: "午间小憩",
    detail: "电钢琴 · 轻爵士",
    seconds: 60,
  },
  {
    id: "rain",
    title: "雨落窗边",
    scene: "安静阅读",
    detail: "雨声 · 柔和琴音",
    seconds: 72,
  },
  {
    id: "stars",
    title: "星夜漫游",
    scene: "夜间放松",
    detail: "八音盒 · 氛围",
    seconds: 48,
  },
] as const;
export const defaultTrack = originals[1];

export type Original = (typeof originals)[number];
export type LocalTrack = {
  id: string;
  title: string;
  detail: string;
  file: File;
};
export type Track = Original | LocalTrack;
export const modes = ["列表循环", "单曲循环", "随机播放"] as const;
export type Mode = (typeof modes)[number];
const extensions = new Set([
  ".mp3",
  ".m4a",
  ".wav",
  ".flac",
  ".ogg",
  ".opus",
  ".aac",
]);
export const audioTypes = [...extensions].join(",");

export function addFiles(list: LocalTrack[], files: File[]) {
  const ids = new Set(list.map((track) => track.id));
  const added: LocalTrack[] = [];
  let skipped = 0;
  for (const file of files) {
    const dot = file.name.lastIndexOf(".");
    const ext = file.name.slice(dot).toLowerCase();
    if (!file.size || dot < 1 || !extensions.has(ext)) {
      skipped++;
      continue;
    }
    const id = JSON.stringify([file.name, file.size, file.lastModified]);
    if (ids.has(id)) continue;
    ids.add(id);
    added.push({
      id,
      title: file.name.slice(0, dot),
      detail: "本地音乐 · " + ext.slice(1).toUpperCase(),
      file,
    });
  }
  return { added, skipped };
}

export function stepTrack(
  list: readonly Track[],
  current: Track,
  mode: Mode,
  direction: 1 | -1,
  ended = false,
): Track {
  if (list.length < 2 || (ended && mode === "单曲循环")) return current;
  const index = list.indexOf(current);
  const step =
    mode === "随机播放"
      ? 1 + Math.floor(Math.random() * (list.length - 1))
      : direction;
  return list[(index + step + list.length) % list.length];
}

export function clock(value: number) {
  if (!Number.isFinite(value) || value < 0) return "--:--";
  return (
    Math.floor(value / 60) +
    ":" +
    String(Math.floor(value % 60)).padStart(2, "0")
  );
}

const preferenceKey = "workbench-music-v1";
export type Preferences = { volume: number; muted: boolean; mode: Mode };

export function readPreferences(): Preferences {
  const initial: Preferences = { volume: 20, muted: false, mode: modes[0] };
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) || "null");
    if (
      Number.isInteger(saved?.volume) &&
      saved.volume >= 0 &&
      saved.volume <= 100
    )
      initial.volume = saved.volume;
    if (modes.includes(saved?.mode)) initial.mode = saved.mode;
    initial.muted = saved?.muted === true;
  } catch {
    // Browser storage is optional.
  }
  return initial;
}

export function rememberPreferences({ volume, muted, mode }: Preferences) {
  try {
    localStorage.setItem(
      preferenceKey,
      JSON.stringify({ volume, muted, mode }),
    );
  } catch {
    // Playback still works for this visit.
  }
}
