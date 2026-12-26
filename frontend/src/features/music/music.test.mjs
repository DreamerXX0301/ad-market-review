import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const moduleUrl = async (file) => {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const code =
    file === "./ambient.ts"
      ? outputText.replace(
          '"./tradingSessions"',
          JSON.stringify(await moduleUrl("./tradingSessions.ts")),
        )
      : outputText;
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
};
const moduleOf = async (file) => import(await moduleUrl(file));
const {
  addFiles,
  clock,
  defaultTrack,
  originals,
  readPreferences,
  rememberPreferences,
  stepTrack,
} = await moduleOf("./music.ts");
const { renderOriginal } = await moduleOf("./ambient.ts");
const file = (name, modified = 17) =>
  new File(["fixture"], name, { lastModified: modified });

test("本地音乐按选择顺序追加，区分同名不同版本，跳过重复、空文件和播放列表", () => {
  const first = file("海边.live.MP3");
  const { added, skipped } = addFiles(
    [],
    [
      first,
      file("海边.live.MP3"),
      file("云.WaV"),
      new File([], "empty.ogg"),
      file("track.m3u8"),
      file("track.mp3.txt"),
      file(".aac"),
      file("opus"),
    ],
  );
  assert.equal(skipped, 5);
  assert.deepEqual(
    added.map((item) => item.title),
    ["海边.live", "云"],
  );
  assert.equal(added[0].file, first);
  const more = addFiles(added, [
    first,
    file("海边.live.MP3", 18),
    file("风.m4a"),
  ]);
  assert.equal(more.added.length, 2);
  assert.notEqual(more.added[0].id, added[0].id);
  assert.equal(added.length, 2);
});

test("列表首尾衔接，单曲可手动切歌，随机不立即重复，不跨入另一个歌单", () => {
  const [a, b, c] = originals;
  const last = originals.at(-1);
  assert.equal(stepTrack(originals, a, "列表循环", -1), last);
  assert.equal(stepTrack(originals, last, "列表循环", 1, true), a);
  assert.equal(stepTrack(originals, b, "单曲循环", 1, true), b);
  assert.equal(stepTrack(originals, b, "单曲循环", 1), c);
  const { added } = addFiles([], [file("a.mp3"), file("b.ogg")]);
  assert.equal(stepTrack(added, added[0], "随机播放", 1, true), added[1]);
  assert.equal(stepTrack([a], a, "随机播放", -1), a);
  assert.equal(stepTrack([b], b, "列表循环", 1, true), b);
});

test("音乐偏好只保存音量、静音和模式，容忍无权限及旧值", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const defaults = { volume: 20, muted: false, mode: "列表循环" };
  try {
    let saved = "corrupt";
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem(key) {
          assert.equal(key, "workbench-music-v1");
          return saved;
        },
        setItem(key, value) {
          assert.equal(key, "workbench-music-v1");
          saved = value;
        },
      },
    });
    assert.deepEqual(readPreferences(), defaults);
    saved = JSON.stringify({ volume: 101, muted: "false", mode: "other" });
    assert.deepEqual(readPreferences(), defaults);
    const preferences = { volume: 0, muted: true, mode: "单曲循环" };
    rememberPreferences({
      ...preferences,
      playing: true,
      file: "private.mp3",
      secret: "not for storage",
    });
    assert.deepEqual(JSON.parse(saved), preferences);
    assert.deepEqual(readPreferences(), preferences);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("restricted");
      },
    });
    assert.doesNotThrow(() => rememberPreferences(defaults));
    assert.deepEqual(readPreferences(), defaults);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});

test("看盘曲按盘前、盘中、盘后排列，默认选中盘中曲目", () => {
  assert.equal(defaultTrack.id, "focus");
  assert.deepEqual(
    originals
      .slice(0, 3)
      .map((t) => [t.id, t.scene, (32 * 4 * 60) / t.seconds]),
    [
      ["opening", "盘前热身", 96],
      ["focus", "盘中专注", 80],
      ["close", "盘后复盘", 64],
    ],
  );
  assert.equal(new Set(originals.map((t) => t.id)).size, originals.length);
});

test("内置曲真实生成有界 PCM，时长对应面板，循环首尾无突变", () => {
  assert.equal(clock(NaN), "--:--");
  assert.equal(clock(61.9), "1:01");
  assert.equal(clock(0), "0:00");
  for (const track of originals) {
    const bytes = Buffer.from(renderOriginal(track));
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(bytes.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
    assert.equal(bytes.readUInt16LE(20), 1);
    assert.equal(bytes.readUInt16LE(22), 1);
    assert.equal(bytes.readUInt16LE(34), 16);
    assert.equal(bytes.readUInt32LE(40), bytes.length - 44);
    const pcm = new Int16Array(
      bytes.buffer,
      bytes.byteOffset + 44,
      (bytes.length - 44) / 2,
    );
    assert.equal(pcm.length / bytes.readUInt32LE(24), track.seconds);
    let sum = 0,
      peak = 0;
    for (const value of pcm) {
      sum += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    const rms = Math.sqrt(sum / pcm.length);
    assert(rms > 2500 && rms < 4500, track.title);
    assert(peak <= 26000, track.title);
    assert(Math.abs(pcm.at(-1) - pcm[0]) < 150, track.title);
  }
});
