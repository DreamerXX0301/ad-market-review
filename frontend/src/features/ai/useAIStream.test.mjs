// Run the stream hook and UTF-8 parser with local streams and a manual retry clock.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const hooks = [],
  requests = [],
  timers = new Set();
let active = true,
  cursor = 0,
  effects = [];
function useState(initial) {
  const i = cursor++;
  if (!(i in hooks))
    hooks[i] = typeof initial === "function" ? initial() : initial;
  return [
    hooks[i],
    (v) => {
      hooks[i] = typeof v === "function" ? v(hooks[i]) : v;
    },
  ];
}
function useEffect(effect, deps) {
  const i = cursor++,
    previous = hooks[i];
  if (!previous || deps.some((d, j) => d !== previous.deps[j]))
    effects.push(() => {
      previous?.cleanup?.();
      hooks[i] = { deps, cleanup: effect() };
    });
}
function localFetch(url, { method, signal }) {
  assert.equal(method, "GET");
  let stream;
  const response = new Response(
    new ReadableStream({
      start(controller) {
        stream = controller;
        signal.addEventListener("abort", () => {
          try {
            controller.error(signal.reason);
          } catch {}
        });
      },
    }),
  );
  requests.push({
    url,
    signal,
    emit(seq, text, session = "A", task = "one") {
      const type = text === null ? "done" : "delta";
      const data = {
        task_id: task,
        session_id: session,
        type,
        seq,
        ...(text === null ? { state: "completed" } : { text }),
      };
      const bytes = new TextEncoder().encode(
        "id: " +
          seq +
          "\nevent: " +
          type +
          "\ndata: " +
          JSON.stringify(data) +
          "\n\n",
      );
      for (const byte of bytes) stream.enqueue(Uint8Array.of(byte));
    },
    close: () => stream.close(),
  });
  return Promise.resolve(response);
}
async function load(file, mocks = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const exports = {};
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  runInNewContext(
    outputText,
    {
      exports,
      require: (id) => mocks[id],
      AbortController,
      TextDecoder,
      fetch: localFetch,
      setTimeout: (fn) => {
        timers.add(fn);
        return fn;
      },
      clearTimeout: (fn) => timers.delete(fn),
    },
    { filename: file },
  );
  return exports;
}
const { useAIStream } = await load("./useAIStream.ts", {
  react: {
    useCallback: (f) => f,
    useState,
    useEffect,
    useRef: (current) => useState({ current })[0],
  },
  "../../lib/api": { usePageActive: () => active },
  "./aiStream": await load("./aiStream.ts"),
});
function render(task = "one", session = "A", enabled = true) {
  cursor = 0;
  effects = [];
  const view = useAIStream(task, session, enabled);
  effects.forEach((run) => run());
  return view;
}
const flush = () => new Promise(setImmediate);
render();
requests[0].emit(1, "甲😀");
requests[0].emit(3, "缺号后不拼接");
await flush();
assert.equal(render().text, "甲😀");
assert.equal(render().connection, "reconnecting");
assert.equal(timers.size, 1);
for (const retry of timers) {
  timers.delete(retry);
  retry();
}
assert.match(requests[1].url, /after=1$/);
requests[1].emit(1, "重复");
requests[1].emit(2, "乙");
await flush();
assert.equal(render().text, "甲😀乙");
assert.equal(render("two", "B").text, "");
assert.equal(requests[1].signal.aborted, true);
requests[2].emit(1, "丙", "B", "two");
await flush();
assert.equal(render("two", "B").text, "丙");
render();
assert.equal(render().text, "甲😀乙");
assert.match(requests[3].url, /one\/events\?after=2$/);
active = false;
render();
assert.equal(requests[3].signal.aborted, true);
active = true;
render();
assert.match(requests[4].url, /one\/events\?after=2$/);
requests[4].emit(3, "末尾");
requests[4].emit(4, null);
await flush();
const saved = render();
assert.equal(saved.finished, true);
assert.equal(saved.text, "甲😀乙末尾");
saved.reconnect();
render();
assert.equal(requests.length, 5);
assert.equal(timers.size, 0);
console.log(
  "AI stream hook GET-only replay, gap repair, session isolation, pause and terminal idempotency passed",
);
