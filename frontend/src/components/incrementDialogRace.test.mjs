// Run the actual dialog's effects against controlled deferred HTTP responses.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const encode = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const slots = [],
  effects = [],
  listeners = new Map(),
  requests = [],
  restored = [];
let cursor = 0,
  pending = [],
  current = { requestKey: "request-a", createdAt: 100 },
  finished = 0;
const same = (a, b) =>
  a?.length === b?.length && a.every((x, i) => Object.is(x, b[i]));
globalThis.__incrementHooks = {
  useState(initial) {
    const i = cursor++;
    if (!(i in slots))
      slots[i] = typeof initial === "function" ? initial() : initial;
    return [
      slots[i],
      (value) => {
        slots[i] = typeof value === "function" ? value(slots[i]) : value;
      },
    ];
  },
  useRef(initial) {
    const i = cursor++;
    return (slots[i] ||= { current: initial });
  },
  useEffect(fn, deps) {
    const i = cursor++;
    if (!effects[i] || !same(effects[i].deps, deps))
      pending.push(() => {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: fn() };
      });
  },
};
const root = { inert: false };
const keyHandlers = new Set();
function escape() {
  for (const callback of keyHandlers)
    callback({ key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });
}
globalThis.document = {
  hidden: false,
  body: { children: [], style: { overflow: "" } },
  getElementById: () => root,
  addEventListener(type, callback) {
    if (type === "keydown") keyHandlers.add(callback);
  },
  removeEventListener(type, callback) {
    if (type === "keydown") keyHandlers.delete(callback);
  },
};
globalThis.window = {
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    listeners.get(type)?.delete(fn);
  },
};
function event(value) {
  current = value;
  for (const fn of listeners.get("session") || []) fn({ detail: value });
}
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.__incrementAPI = {
  api: (path, options) =>
    new Promise((resolve, reject) => requests.push({ path, options, resolve, reject })),
  post: async () => assert.fail("a visitor must never submit or confirm a task"),
};
globalThis.__incrementSession = {
  readIncrementSession: () => current,
  restoreIncrementSession(value) {
    restored.push(value);
    event({
      requestKey: value.request_key,
      taskId: value.root_task_id,
      createdAt: 100,
      epoch: value.session_epoch,
    });
    return true;
  },
  acknowledgeIncrementSession() {
    event(null);
  },
};
const timers = new Map();
let timerId = 0;
const realTimers = [
  globalThis.setTimeout,
  globalThis.clearTimeout,
  globalThis.setInterval,
  globalThis.clearInterval,
];
globalThis.setTimeout = globalThis.setInterval = (fn) => {
  timers.set(++timerId, fn);
  return timerId;
};
globalThis.clearTimeout = globalThis.clearInterval = (id) => timers.delete(id);
const progress = ts.transpileModule(
  await fs.readFile(new URL("./incrementProgress.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ES2022 } },
).outputText;
const imports = {
  react: encode(
    "export const {useState,useRef,useEffect}=globalThis.__incrementHooks;",
  ),
  "react-dom": encode("export const createPortal=children=>children;"),
  "../lib/api": encode("export const {api,post}=globalThis.__incrementAPI;"),
  "../lib/deployment": encode("export const hosted = false;"),
  "../lib/format": encode(
    "export const dateTime=String,duration=String,statusText={};",
  ),
  "./incrementSession": encode(
    'export const INCREMENT_SESSION_EVENT="session",INCREMENT_SESSION_KEY="key";export const {readIncrementSession,restoreIncrementSession,acknowledgeIncrementSession}=globalThis.__incrementSession;',
  ),
  "./WorkspaceTaskSummary": encode("export default function Summary(){return null;}"),
  "./IncrementDailyPreview": encode("export default function Preview(){return null;}"),
  "./incrementProgress": encode(progress),
  "./NoonProgressContent": encode("export default function Noon(){return '午评采集分支';}export const useNoonRunProgress=()=>globalThis.__noonGate||({session:null,data:null,error:\"\",retry(){}});"),
  "./AuctionProgressContent": encode(`export default function Auction(){return "竞价采集分支";}export const useAuctionRunProgress=()=>globalThis.__auctionGate||({session:null,data:null,error:"",retry(){}});`),
};
let source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./IncrementProgressDialog.tsx", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  )
  .outputText.replace(/import\s+["'][^"']+\.css["'];?/g, "");
for (const m of [...source.matchAll(/from (["'])([^"']+)\1/g)])
  source = source.replace(
    m[0],
    "from " + JSON.stringify(imports[m[2]] || import.meta.resolve(m[2])),
  );
const { default: Dialog } = await import(encode(source));
let tree, readsPaused;
function findButton(label, node = tree) {
  if (Array.isArray(node))
    return node.map(item => item == null ? undefined : findButton(label, item)).find(Boolean);
  if (!node?.props) return;
  const children = node.props.children;
  if (node.type === "button" && [children].flat().includes(label))
    return node.props;
  if (children != null) return findButton(label, children);
}
const properties = {
  onFinished() {
    finished++;
  },
  onBlockedChange(blocked) { readsPaused = blocked; },
};
function render(Component = Dialog) {
  cursor = 0;
  pending = [];
  tree = Component(properties);
  for (const fn of pending) fn();
}
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
try {
  render();
  assert.equal(root.inert, true);
  assert.equal(findButton("关闭"), undefined);
  escape();
  render();
  assert.equal(root.inert, true, "Escape cannot release a self-hosted lock");
  const discover = requests.find((x) => x.path === "/sync/session");
  const progressRequest = requests.find((x) => x.path.includes("request_key="));
  const receipt = {
    request_key: "request-a",
    root_task_id: "job-a",
    session_epoch: "epoch-a",
    created_at_ms: 100,
    locked: true,
    can_acknowledge: false,
    status: "running",
    tasks: [],
    elapsed_ms: 1234,
  };
  progressRequest.resolve(receipt);
  await flush();
  render();
  assert.equal(
    slots[1],
    receipt,
    "accepting the task ID and epoch must not erase the receipt from this same request",
  );
  assert.equal(root.inert, true);
  const lateProgress = requests.find((item) => item.path.includes("task_id="));
  assert.ok(lateProgress);
  event(null);
  // Resolve before React commits the cleanup, the narrow acknowledgement race.
  lateProgress.resolve(receipt);
  await flush();
  render();
  assert.equal(root.inert, false);
  assert.equal(finished, 1);
  discover.resolve({ active: receipt });
  await flush();
  render();
  assert.equal(
    restored.length,
    1,
    "a discovery GET started before acknowledgement must not restore the dismissed session",
  );
  assert.equal(current, null);
  assert.equal(root.inert, false);
  assert.equal(finished, 1);
  globalThis.__noonGate={session:{date:"2026-10-28",requestKey:"noon"},data:null,error:"",retry(){}};
  render();assert.equal(root.inert,true,"noon uses the existing workbench inert lock");
  event({requestKey:"increment-second",createdAt:200});render();
  assert.equal(root.inert,true,"increment takeover never releases the business surface");
  delete globalThis.__noonGate;render();
  assert.equal(root.inert,true,"noon ending cannot unlock a live increment");
  event(null);render();assert.equal(root.inert,false,"the single lock restores only after both are finished");
  globalThis.__auctionGate={session:{date:"2026-10-29",requestKey:"auction"},data:{status:"waiting_retry"},error:"",retry(){}};
  render();assert.equal(root.inert,true,"automatic auction and retry wait use the shared inert lock");
  event({requestKey:"increment-third",createdAt:300});render();
  delete globalThis.__auctionGate;render();assert.equal(root.inert,true,"auction ending cannot unlock a live increment");
  event(null);render();assert.equal(root.inert,false,"the lock restores only after the last owner ends");
  globalThis.__auctionGate={session:null,checking:true,data:null,error:"",retry(){}};
  render();assert.equal(root.inert,false,"auction settings discovery without a verified task does not inert the app");
  delete globalThis.__auctionGate;

  // Public readers can inherit a pointer from a locked business request.
  // The gateway always masks discovery, even before the operator accepts.
  effects.forEach((effect) => effect?.cleanup?.());
  effects.length = slots.length = requests.length = 0;
  timers.clear();
  const { default: PublicDialog } = await import(encode(source.replace(
    imports["../lib/deployment"], encode("export const hosted = true;"),
  )));
  const before = finished;
  current = { requestKey: "request-a", taskId: "job-a", createdAt: 100, epoch: "first" };
  const checkPublic = async (immediate = false) => {
    if (immediate) render(PublicDialog);
    else {
      const next = [...timers].find(([,fn]) => fn.name === "discover");
      assert.ok(next);
      timers.delete(next[0]);
      void next[1]();
    }
    assert.equal(readsPaused, true, "the API gate is independent of the modal");
    assert.deepEqual(requests.map(x => x.path), ["/sync/session"]);
    const discovery = requests.shift();
    assert.equal(discovery.options.cache, "no-store");
    discovery.resolve({ read_only: true, active: null });
    await flush();
    assert.deepEqual(requests.map(x => x.path), ["/tasks/activity"]);
    const probe = requests.shift();
    assert.equal(probe.options.cache, "no-store");
    return probe;
  };
  const blocked = await checkPublic(true);
  blocked.reject(Object.assign(new Error("更新中"), { status: 409, incrementLocked: true }));
  await flush();
  render(PublicDialog);
  assert.equal(slots[5], "", "a real lock is not a failed connection");
  assert.equal(root.inert, true);
  assert.equal(findButton("确认结果，继续使用"), undefined);
  findButton("关闭").onClick();
  render(PublicDialog);
  assert.equal(root.inert, false);
  assert.equal(document.body.style.overflow, "");
  assert.equal(keyHandlers.size, 0);
  assert.equal(readsPaused, true);
  assert.equal(current.epoch, "first");
  assert.equal(finished, before);
  assert.equal(tree.props.className, "increment-public-notice");
  assert.match(tree.props.children[0].props.children, /确认后会在本页读取/);
  assert.doesNotMatch(tree.props.children[0].props.children, /已加载内容/);
  const stillLocked = await checkPublic();
  event({ ...current });
  stillLocked.reject(Object.assign(new Error("仍在更新"), { status: 409, incrementLocked: true }));
  await flush();
  render(PublicDialog);
  assert.equal(root.inert, false, "a repeated 409 cannot reopen a dismissed notice");
  document.activeElement = document.body;
  const opener = findButton("查看状态").ref;
  let returnedFocus = 0;
  opener.current = {focus(){returnedFocus++;}};
  findButton("查看状态").onClick();
  const reopened = await checkPublic(true);
  assert.equal(root.inert, true);
  assert.ok(findButton("关闭"));
  escape();
  render(PublicDialog);
  assert.equal(root.inert, false, "Escape leaves only the inline status");
  assert.equal(returnedFocus,1,"the re-mounted inline action recovers keyboard focus");
  assert.ok(findButton("查看状态"));
  reopened.reject(Object.assign(new Error("仍在更新"), { status: 409, incrementLocked: true }));
  await flush();
  render(PublicDialog);
  for (const fail of [p => p.reject(new Error("offline")), p => p.resolve({}), p => p.resolve({items:[], read_revisions:{market_locked:true}})]) {
    fail(await checkPublic());
    await flush();
    render(PublicDialog);
    assert.ok(slots[5]);
    assert.equal(current.epoch, "first");
    assert.equal(root.inert, false);
    assert.ok(findButton("查看状态"));
    assert.equal(finished, before);
  }
  const stale = await checkPublic();
  event({ ...current, epoch: "second" });
  stale.resolve({ items: [] });
  await flush();
  render(PublicDialog);
  assert.equal(current.epoch, "second", "a new lock wins over a stale business read");
  assert.equal(root.inert, true, "a new epoch has its own close action");
  findButton("关闭").onClick();
  render(PublicDialog);
  assert.equal(root.inert, false);
  globalThis.__auctionGate = {session: {requestKey: "auction"}};
  render(PublicDialog);
  escape();
  render(PublicDialog);
  assert.equal(root.inert, true, "a dismissed update must not dismiss an auction");
  assert.equal(findButton("关闭"), undefined);
  delete globalThis.__auctionGate;
  render(PublicDialog);
  assert.equal(root.inert, false);
  const ready = await checkPublic();
  ready.resolve({ items: [], active_count: 0 });
  await flush();
  render(PublicDialog);
  assert.equal(current, null);
  assert.equal(root.inert, false);
  assert.equal(finished, before + 1);
  assert.equal(tree, null, "the inline notice clears on recovery");
  assert.equal(readsPaused, false);
  assert.deepEqual(requests, [], "public readers never look up private task IDs");

  properties.hasContent = true;
  event({ requestKey:"request-a", taskId:"job-a", createdAt:101, epoch:"third" });
  render(PublicDialog);
  assert.equal(root.inert,false,"a public reader keeps access to already loaded content");
  assert.match(tree.props.children[0].props.children, /可继续查看已加载内容/);
  assert.equal(readsPaused,true);
  assert.ok(findButton("查看状态"));
  current=null;
  for (const listener of listeners.get("storage")) listener({key:"key"});
  render(PublicDialog);
  const afterStorage = await checkPublic();
  afterStorage.reject(Object.assign(new Error("仍在更新"), {status:409, incrementLocked:true}));
  await flush();
  render(PublicDialog);
  assert.equal(readsPaused,true,"clearing storage is not proof that a protected public read can proceed");
  const restoredRead = await checkPublic();
  restoredRead.resolve({items:[]});
  await flush();
  render(PublicDialog);
  assert.equal(readsPaused,false);
  assert.equal(finished,before+2);
} finally {
  effects.forEach((effect) => effect?.cleanup?.());
  [
    globalThis.setTimeout,
    globalThis.clearTimeout,
    globalThis.setInterval,
    globalThis.clearInterval,
  ] = realTimers;
}
console.log(
  "Increment effects: receipt continuity, inert lifecycle and stale-discovery/ack race passed",
);
