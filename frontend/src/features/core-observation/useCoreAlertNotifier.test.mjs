import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const enc = (s) =>
  "data:text/javascript;base64," + Buffer.from(s).toString("base64");
const hooks = enc(
  `let cells=[],cursor=0,pending=[];export function reset(){for(const c of cells)c?.cleanup?.();cells=[];pending=[];}export function begin(){cursor=0;pending=[];}export function flush(){for(const f of pending)f();pending=[];}export function useState(v){const i=cursor++;if(!(i in cells))cells[i]=typeof v==='function'?v():v;return[cells[i],n=>{cells[i]=typeof n==='function'?n(cells[i]):n;}];}export function useRef(v){const i=cursor++;return cells[i]||(cells[i]={current:v});}export function useEffect(f,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))pending.push(()=>{old?.cleanup?.();cells[i]={deps,cleanup:f()};});}`,
);
const api = enc(
    `export const usePageActive=()=>globalThis.__core.active;export const useApi=path=>{const s=globalThis.__core;s.paths.push(path);return{data:path?s.input:null,error:s.error,loading:false,reload(){s.reloads.push(path);}};}`,
  ),
  ui = enc(
    `export const useToast=()=>message=>globalThis.__core.toasts.push(message);`,
  );
const compile = async (file) =>
  ts.transpileModule(
    await fs.readFile(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
      },
    },
  ).outputText;
const helper = enc(await compile("./coreAlertPresentation.ts"));
let source = await compile("./useCoreAlertNotifier.ts");
for (const [key, value] of Object.entries({
  react: hooks,
  "../../lib/api": api,
  "../../components/UI": ui,
  "./coreAlertPresentation": helper,
}))
  source = source.replaceAll(
    "from " + JSON.stringify(key),
    "from " + JSON.stringify(value),
  );
const runtime = await import(hooks),
  { useCoreAlertNotifier } = await import(enc(source));
const docListeners = new Map(),
  winListeners = new Map(),
  timers = new Map();
let nextTimer = 0;
const add = (map, key, fn) => {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(fn);
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (k, f) => add(docListeners, k, f),
  removeEventListener: (k, f) => docListeners.get(k)?.delete(f),
};
class Audio {
  state = "suspended";
  currentTime = 0;
  destination = {};
  constructor() {
    globalThis.__core.audioCreated++;
  }
  async resume() {
    this.state = "running";
  }
  async close() {
    this.state = "closed";
  }
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect() {},
      start() {
        globalThis.__core.beeps++;
      },
      stop() {},
    };
  }
  createGain() {
    return {
      connect() {},
      gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
    };
  }
}
globalThis.window = {
  AudioContext: Audio,
  setInterval(f) {
    timers.set(++nextTimer, f);
    return nextTimer;
  },
  clearInterval(i) {
    timers.delete(i);
  },
  addEventListener: (k, f) => add(winListeners, k, f),
  removeEventListener: (k, f) => winListeners.get(k)?.delete(f),
};
const store = new Map();
globalThis.sessionStorage = {
  getItem: (k) => store.get(k) || null,
  setItem: (k, v) => store.set(k, v),
};
const now = Date.parse("2026-11-22T02:30:00+08:00"),
  day = "2026-11-22";
const event = (n) => ({
  event_id: "e" + n,
  sequence: n,
  trade_date: day,
  instrument_id: null,
  name: "",
  type: "watch_enabled",
  severity: "info",
  title: "核心自动观察已开启",
  detail: "当前跟随5只",
  watch_next: [],
  evidence: {},
  created_at_ms: now,
  read_at_ms: 0,
  unread: true,
});
const summary = (n, extra = {}) => ({
  date: day,
  today: day,
  server_now_ms: now,
  stream_id: "stream",
  latest_sequence: n,
  total: n,
  unread_count: n,
  items: Array.from({ length: Math.min(5, n) }, (_, i) => event(n - i)),
  health: {
    state: "standby",
    label: "待命",
    attention: false,
    worker_alive: true,
    enabled: true,
  },
  ...extra,
});
globalThis.__core = {
  active: true,
  input: summary(1),
  error: "",
  paths: [],
  reloads: [],
  toasts: [],
  beeps: 0,
  audioCreated: 0,
};
const state = globalThis.__core;
function render() {
  runtime.begin();
  const value = useCoreAlertNotifier(day);
  runtime.flush();
  return value;
}
let value = render();
assert.equal(state.toasts.length, 0);
assert.equal(state.beeps, 0);
assert.equal(value.soundEnabled, false);
assert.equal(state.audioCreated, 0);
state.input = summary(2);
value = render();
assert.equal(state.toasts.length, 1);
assert.equal(state.beeps, 0);
render();
assert.equal(state.toasts.length, 1);
await value.toggleSound();
value = render();
assert.equal(value.soundEnabled, true);
assert.equal(state.audioCreated, 1);
assert.equal(state.beeps, 0, "enabling does not play a fake alert");
state.input = summary(3);
value = render();
assert.equal(state.toasts.length, 2);
assert.equal(state.beeps, 1);
state.input = summary(3, {
  health: {
    state: "worker_offline",
    label: "worker未在线",
    attention: true,
    worker_alive: false,
    enabled: true,
  },
});
value = render();
assert.equal(state.toasts.length, 3);
assert.equal(state.beeps, 1, "health status does not add another saved event");
render();
assert.equal(state.toasts.length, 3);
document.visibilityState = "hidden";
for (const f of docListeners.get("visibilitychange") || []) f();
render();
assert.equal(state.paths.at(-1), null);
assert.equal(timers.size, 0);
state.input = summary(4);
document.visibilityState = "visible";
for (const f of docListeners.get("visibilitychange") || []) f();
render();
assert.equal(state.toasts.length, 3);
state.input = summary(4);
render();
assert.equal(state.toasts.length, 3);
state.input = summary(5, { stream_id: "restored" });
render();
assert.equal(state.toasts.length, 3);
runtime.reset();
state.input = summary(6, { stream_id: "restored" });
value = render();
assert.equal(
  state.toasts.length,
  3,
  "reload builds a baseline despite saved unread",
);
assert.equal(value.soundEnabled, false);
state.input = summary(7, {
  stream_id: "restored",
  items: Array.from({ length: 5 }, (_, i) => event(7 - i)).map((item, i) =>
    i === 0
      ? { ...item, name: "测试对象", title: "测试对象采样风险线索" }
      : item,
  ),
});
render();
assert.equal((state.toasts.at(-1).match(/测试对象/g) || []).length, 1);
for (const f of winListeners.get("focus") || []) f();
assert.ok(state.reloads.length > 0);
await value.toggleSound();
value = render();
assert.equal(value.soundEnabled, true);
const beforeCorrection = { toasts: state.toasts.length, beeps: state.beeps };
const supersededBy = {
  event_id: "correction-9",
  title: "名单提醒已重新核验",
  detail: "启动时系统资格待重算的临时提醒已按完整证据更正。",
};
state.input = summary(8, {
  stream_id: "restored",
  items: Array.from({ length: 5 }, (_, i) => ({
    ...event(8 - i),
    ...(i === 0 ? { superseded_by: supersededBy } : {}),
  })),
});
value = render();
assert.equal(
  state.toasts.length,
  beforeCorrection.toasts,
  "a corrected unread event cannot trigger a toast",
);
assert.equal(
  state.beeps,
  beforeCorrection.beeps,
  "a corrected unread event cannot trigger sound",
);
assert.equal(value.summary.total, 8);
assert.equal(value.summary.unread_count, 8);
assert.equal(value.summary.items[0].unread, true);
state.input = summary(9, {
  stream_id: "restored",
  items: Array.from({ length: 5 }, (_, i) => ({
    ...event(9 - i),
    ...(i === 0
      ? {
          event_id: "correction-9",
          type: "membership_reconciled",
          title: supersededBy.title,
          detail: supersededBy.detail,
        }
      : i === 1
        ? { superseded_by: supersededBy }
        : {}),
  })),
});
value = render();
assert.equal(state.toasts.length, beforeCorrection.toasts + 1);
assert.equal(state.beeps, beforeCorrection.beeps + 1);
assert.ok(state.toasts.at(-1).includes("名单提醒已重新核验"));
assert.ok(!state.toasts.at(-1).includes("另有"));
assert.equal(
  value.summary.unread_count,
  9,
  "notification filtering cannot silently mark saved records as read",
);
assert.equal(value.summary.items[1].unread, true);
render();
assert.equal(state.toasts.length, beforeCorrection.toasts + 1);
runtime.reset();
assert.equal(timers.size, 0);
console.log(
  "核心主动通知检查通过：首读/重载/重复不弹、后续事件一次、声音点击解锁且默认off、health转换不造未读、隐藏暂停、恢复基线和聚焦读取。",
);
