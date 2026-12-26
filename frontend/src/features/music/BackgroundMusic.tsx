import {
  LoaderCircle,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CSSProperties, ReactNode } from "react";
import Cover from "./Cover";
import {
  addFiles,
  audioTypes,
  clock,
  defaultTrack,
  modes,
  originals,
} from "./music";
import type { LocalTrack } from "./music";
import { library } from "./musicLibrary";
import { useMusicPlayer } from "./useMusicPlayer";
import "./BackgroundMusic.css";

function Equalizer() {
  return (
    <span className="music-bars" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

function fill(percent: number) {
  return { "--music-fill": percent + "%" } as CSSProperties;
}

export default function BackgroundMusic({
  route,
  desk = false,
  mount,
}: {
  route: string;
  desk?: boolean;
  mount?: (controls: ReactNode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [local, setLocal] = useState<LocalTrack[]>([]);
  const [myMusic, setMyMusic] = useState(false);
  const [message, setMessage] = useState("");
  const [storageError, setStorageError] = useState("");
  const [saving, setSaving] = useState(false);
  const [remember, setRemember] = useState(false);
  const [revision, setRevision] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const player = useMusicPlayer(local, open);
  const { current, preferences, configure, elapsed, duration, state } = player;
  const { volume, muted, mode } = preferences;
  const silent = muted || volume === 0;
  const Speaker = silent ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const Order =
    mode === "列表循环" ? Repeat : mode === "单曲循环" ? Repeat1 : Shuffle;
  const action =
    state === "paused" ? "播放" : state === "loading" ? "取消加载" : "暂停";

  const restore = useEffectEvent((tracks: LocalTrack[]) => {
    setLocal(tracks);
    setRemember(true);
    if (state === "paused" && current === defaultTrack && !elapsed) {
      setMyMusic(true);
      player.select(tracks[0], false);
    }
  });

  useEffect(() => {
    if (!started) return;
    let cancelled = false;
    library()
      .then(({ revision, files }) => {
        if (cancelled) return;
        setRevision(revision);
        const { added } = addFiles([], files);
        if (added.length) restore(added);
      })
      .catch(() => {
        if (!cancelled)
          setStorageError(
            "此浏览器无法读取歌单，本次添加的音乐仅在当前页面可用。",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [started]);

  async function save(tracks: LocalTrack[]) {
    if (revision === null) return;
    setSaving(true);
    setRemember(tracks.length > 0);
    setStorageError("");
    try {
      const result = await library({ revision, tracks });
      setRevision(result.revision);
    } catch (error) {
      setRemember(remember);
      setStorageError(
        error instanceof Error && error.message === "changed"
          ? "另一个标签页已更改歌单。本次更改未保存，请刷新后重试。"
          : "浏览器未能保存更改。已保存的歌单保持原样，请检查存储空间或权限。",
      );
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || (revision === null && !storageError);
  function add(files: File[]) {
    if (!files.length) return;
    if (busy) {
      setMyMusic(true);
      setMessage("正在读写歌单，请稍后重新添加。");
      return;
    }
    const { added, skipped } = addFiles(local, files);
    setMyMusic(true);
    setMessage(
      skipped
        ? "已跳过空文件或不支持的文件，请选择 MP3、M4A、WAV 等音频。"
        : added.length
          ? ""
          : "这些音乐已在歌单中。",
    );
    if (!added.length) return;
    const next = [...local, ...added];
    setLocal(next);
    if (!local.length && state === "paused") player.select(added[0], false);
    if (remember) void save(next);
  }

  function remove(track: LocalTrack) {
    const next = local.filter((entry) => entry !== track);
    setLocal(next);
    setMessage("");
    if (current === track)
      player.select(
        next[local.indexOf(track)] ?? next[0] ?? defaultTrack,
        false,
      );
    if (remember) void save(next);
  }

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    setOpen(false);
  }, [route]);
  useLayoutEffect(() => {
    if (!open) return;
    const box = panel.current!;
    const anchor = wrapper.current!;
    const header = anchor.closest("header") ?? anchor;
    function position() {
      const { left, top, width } = anchor.getBoundingClientRect();
      const below = header.getBoundingClientRect().bottom + 6;
      const x = Math.min(
        window.innerWidth - box.offsetWidth - 12,
        Math.max(12, left + width / 2 - box.offsetWidth / 2),
      );
      box.style.left = x - left + "px";
      box.style.top = below - top + "px";
      box.style.maxHeight =
        Math.max(80, window.innerHeight - below - 12) + "px";
    }
    function outside(event: Event) {
      if (!anchor.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        close();
      }
    }
    position();
    box.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(header);
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const controls = (
    <div className="music-control" ref={wrapper}>
      <button
        type="button"
        ref={trigger}
        className={(desk ? "desk-icon" : "icon-btn") + " music-trigger"}
        aria-label="背景音乐"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-state={state}
        aria-description={
          state === "playing"
            ? `正在播放 ${current.title}${silent ? "，已静音" : ""}`
            : undefined
        }
        title={
          started
            ? `背景音乐 · ${current.title} · ${state === "playing" ? "播放中" : state === "loading" ? "加载中" : "已暂停"}`
            : "背景音乐"
        }
        onClick={() => {
          setStarted(true);
          setOpen(!open);
          setDragging(false);
        }}
      >
        {state === "playing" ? <Equalizer /> : <Music size={18} />}
      </button>
      {open && (
        <div
          id={id}
          ref={panel}
          role="dialog"
          tabIndex={-1}
          aria-label="背景音乐"
          className="music-panel"
          data-dragging={dragging}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node))
              setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            add(Array.from(event.dataTransfer.files));
          }}
        >
          <div className="music-head">
            <strong>背景音乐</strong>
            <input
              ref={input}
              type="file"
              accept={audioTypes}
              multiple
              hidden
              onChange={(event) => {
                add(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <button
              className="music-add"
              type="button"
              disabled={busy}
              onClick={() => input.current?.click()}
              title="可多选或拖入本地音频，文件不上传"
            >
              <Plus size={15} />
              添加音乐
            </button>
            <button
              type="button"
              className="music-close"
              onClick={close}
              aria-label="收起背景音乐"
              title="收起"
            >
              <X size={17} />
            </button>
          </div>
          <div className="music-now">
            <Cover track={current} />
            <div aria-live="polite">
              <strong title={current.title}>{current.title}</strong>
              <span>{current.detail}</span>
            </div>
          </div>
          <div className="music-progress">
            <span>{clock(elapsed)}</span>
            <input
              type="range"
              min="0"
              max={duration || 0}
              step="0.1"
              aria-label="播放进度"
              aria-valuetext={clock(elapsed)}
              disabled={!duration || state === "loading"}
              value={Math.min(elapsed, duration)}
              style={fill(duration ? (elapsed / duration) * 100 : 0)}
              onChange={(event) =>
                player.seek(event.currentTarget.valueAsNumber)
              }
            />
            <span>{duration ? clock(duration) : "--:--"}</span>
          </div>
          <div className="music-playback">
            <button
              type="button"
              className="music-skip"
              aria-label="上一首"
              title="上一首"
              onClick={() => player.step(-1)}
            >
              <SkipBack size={17} fill="currentColor" />
            </button>
            <button
              type="button"
              className="music-play"
              aria-label={action}
              title={action}
              onClick={player.toggle}
            >
              {state === "loading" ? (
                <LoaderCircle size={19} />
              ) : state === "playing" ? (
                <Pause size={17} fill="currentColor" />
              ) : (
                <Play size={17} fill="currentColor" />
              )}
            </button>
            <button
              type="button"
              className="music-skip"
              aria-label="下一首"
              title="下一首"
              onClick={() => player.step(1)}
            >
              <SkipForward size={17} fill="currentColor" />
            </button>
            <div className="music-volume">
              <button
                type="button"
                className="music-mute"
                title={silent ? "取消静音" : "静音"}
                aria-label={silent ? "取消静音" : "静音"}
                onClick={() =>
                  configure({ muted: !silent, volume: volume || 20 })
                }
              >
                <Speaker size={17} />
              </button>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="音乐音量"
                aria-valuetext={`${silent ? 0 : volume}%`}
                value={silent ? 0 : volume}
                style={fill(silent ? 0 : volume)}
                onChange={(event) =>
                  configure({
                    volume: event.currentTarget.valueAsNumber,
                    muted: false,
                  })
                }
              />
              <span>{silent ? 0 : volume}%</span>
            </div>
          </div>
          {player.error && (
            <p className="music-message" role="alert">
              {player.error}
            </p>
          )}
          <div className="music-tabs">
            <button
              className="music-source"
              type="button"
              aria-pressed={!myMusic}
              onClick={() => setMyMusic(false)}
            >
              内置音乐
            </button>
            <button
              className="music-source"
              type="button"
              aria-pressed={myMusic}
              onClick={() => setMyMusic(true)}
            >
              本地音乐{local.length > 0 && ` ${local.length}`}
            </button>
            <button
              type="button"
              className="music-order"
              title="切换播放模式"
              aria-label={`播放模式，${mode}`}
              onClick={() =>
                configure({
                  mode: modes[(modes.indexOf(mode) + 1) % modes.length],
                })
              }
            >
              <Order size={14} />
              {mode}
            </button>
          </div>
          {myMusic && !local.length ? (
            <button
              type="button"
              className="music-drop"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              <Music size={20} />
              选择或拖入本地音乐
              <span>支持多选，文件不上传</span>
            </button>
          ) : (
            <ol
              className="music-list"
              aria-label={myMusic ? "本地歌单" : "内置歌单"}
            >
              {(myMusic ? local : originals).map((track, index) => (
                <li key={track.id} data-current={current === track}>
                  <button
                    type="button"
                    className="music-track"
                    title={track.title}
                    aria-label={`${current === track ? action : "播放"} ${track.title}`}
                    aria-current={current === track ? "true" : undefined}
                    aria-description={
                      "scene" in track ? track.scene : undefined
                    }
                    onClick={() =>
                      current === track
                        ? player.toggle()
                        : player.select(track, true)
                    }
                  >
                    {current === track ? (
                      state === "playing" ? (
                        <Equalizer />
                      ) : (
                        <Music size={14} />
                      )
                    ) : (
                      <span>{String(index + 1).padStart(2, "0")}</span>
                    )}
                    <span>{track.title}</span>
                    {"seconds" in track && (
                      <>
                        <span className="music-scene">{track.scene}</span>
                        <span className="music-length">
                          {clock(track.seconds)}
                        </span>
                      </>
                    )}
                  </button>
                  {"file" in track && (
                    <button
                      type="button"
                      className="music-remove"
                      title="从歌单移除"
                      aria-label={"移除 " + track.title}
                      disabled={saving}
                      onClick={() => remove(track)}
                    >
                      <X size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          {myMusic && local.length > 0 && (
            <div className="music-storage">
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={saving || revision === null}
                  onChange={(event) =>
                    void save(event.target.checked ? local : [])
                  }
                />
                记住本地音乐
              </label>
              <span>
                {saving ? "保存中…" : remember ? "仅存此浏览器" : "刷新后清空"}
              </span>
            </div>
          )}
          {myMusic && (message || storageError) && (
            <p role="status" className="music-message">
              {storageError || message}
            </p>
          )}
        </div>
      )}
    </div>
  );
  // Keep one audio element mounted while the controls move into the AI header.
  return (
    <>
      {mount ? mount(controls) : controls}
      <audio hidden {...player.media} />
    </>
  );
}
