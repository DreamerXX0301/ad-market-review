import { useEffect, useLayoutEffect, useRef, useState } from "react";
import RenderMusic from "./ambient.worker?worker";
import {
  defaultTrack,
  originals,
  readPreferences,
  rememberPreferences,
  stepTrack,
} from "./music";
import type { LocalTrack, Preferences, Track } from "./music";

type State = "paused" | "loading" | "playing";

export function useMusicPlayer(local: LocalTrack[], open: boolean) {
  const audio = useRef<HTMLAudioElement>(null);
  const renderer = useRef<Worker | null>(null);
  const url = useRef("");
  const request = useRef(0);
  const [current, setCurrent] = useState<Track>(defaultTrack);
  const [state, setState] = useState<State>("paused");
  const [preferences, setPreferences] = useState(readPreferences);
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState<number>(defaultTrack.seconds);
  const queue = "file" in current ? local : originals;
  const loop = preferences.mode === "单曲循环" || queue.length === 1;

  function release(element: HTMLAudioElement) {
    request.current++;
    renderer.current?.terminate();
    renderer.current = null;
    if (url.current) {
      element.pause();
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url.current);
      url.current = "";
    }
  }

  useEffect(() => {
    const element = audio.current!;
    return () => release(element);
  }, []);

  useLayoutEffect(() => {
    if (open && url.current) setElapsed(audio.current!.currentTime);
  }, [open]);

  // Apply changes to the live element even while a worker prepares a track.
  // A delayed result must never undo a newer mute or volume adjustment.
  useLayoutEffect(() => {
    audio.current!.volume = preferences.volume / 100;
    audio.current!.muted = preferences.muted;
  }, [preferences.volume, preferences.muted]);

  function configure(changes: Partial<Preferences>) {
    const next = { ...preferences, ...changes };
    setPreferences(next);
    rememberPreferences(next);
  }

  function fail(message = "无法播放这首音乐，请换一首或检查文件格式。") {
    release(audio.current!);
    setError(message);
    setState("paused");
    setElapsed(0);
  }

  function select(track: Track, play: boolean) {
    const element = audio.current!;
    const changed = track !== current;
    if (changed) {
      release(element);
      setCurrent(track);
      setElapsed(0);
      setDuration("file" in track ? 0 : track.seconds);
    }
    const token = ++request.current;
    setState(play ? "loading" : "paused");
    setError("");
    function start(blob?: Blob) {
      if (request.current !== token) return;
      if (blob) {
        url.current = URL.createObjectURL(blob);
        element.src = url.current;
        if (!changed && elapsed > 0) element.currentTime = elapsed;
      }
      if (!play) return;
      element.play().catch((cause) => {
        if (request.current !== token) return;
        if (cause.name === "NotAllowedError") {
          setState("paused");
          setError("浏览器暂停了播放，请再点一次播放。");
        } else fail();
      });
    }

    if (url.current) start();
    else if ("file" in track) start(track.file);
    else if (play) {
      const unavailable = () =>
        fail("当前浏览器无法生成内置音乐，可添加本地音乐。");
      try {
        const worker = new RenderMusic();
        renderer.current = worker;
        worker.onmessage = (event: MessageEvent<ArrayBuffer>) => {
          if (request.current !== token) return;
          worker.terminate();
          renderer.current = null;
          start(new Blob([event.data], { type: "audio/wav" }));
        };
        worker.onerror = () => {
          if (request.current === token) unavailable();
        };
        worker.postMessage(track);
      } catch {
        unavailable();
      }
    }
  }

  function toggle() {
    const element = audio.current!;
    if (state === "paused") select(current, true);
    else {
      request.current++;
      renderer.current?.terminate();
      renderer.current = null;
      element.pause();
      setState("paused");
    }
  }

  function step(direction: 1 | -1, ended = false) {
    const target = stepTrack(
      queue,
      current,
      preferences.mode,
      direction,
      ended,
    );
    if (target === current) seek(0);
    select(target, true);
  }

  function seek(seconds: number) {
    if (url.current) audio.current!.currentTime = seconds;
    setElapsed(seconds);
  }

  return {
    current,
    state,
    preferences,
    configure,
    error,
    duration,
    elapsed,
    select,
    step,
    toggle,
    seek,
    media: {
      ref: audio,
      loop,
      preload: "metadata",
      onPlaying() {
        if (!audio.current!.paused) setState("playing");
      },
      onPause() {
        const element = audio.current!;
        if (element.paused && !element.ended && url.current) setState("paused");
      },
      onError() {
        if (audio.current!.error && url.current) fail();
      },
      onEnded() {
        if (audio.current!.ended) step(1, true);
      },
      onDurationChange() {
        const time = audio.current!.duration;
        if (Number.isFinite(time) && time > 0) setDuration(time);
      },
      onTimeUpdate() {
        if (open && url.current) setElapsed(audio.current!.currentTime);
      },
    },
  };
}
