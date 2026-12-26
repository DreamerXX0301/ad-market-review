import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const { outputText } = ts.transpileModule(await readFile(new URL("./moduleRecovery.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function setup(next = "/assets/index-new.js") {
  const hooks = {};
  const state = {
    current: "/assets/index-old.js", next, visible: true, checks: 0, reloads: 0,
    url: "https://example.invalid/?ui=classic#strategy?date=2026-12-25",
    fire: (type) => hooks[type](),
  };
  const doc = (path) => ({
    get visibilityState() { return state.hidden ? "hidden" : "visible"; },
    querySelector(selector) {
      return selector.startsWith("script") ? path && { getAttribute: () => path } : state.dialog;
    },
    addEventListener(type, fn) { hooks[type] = fn; },
  });
  const api = {};
  runInNewContext(outputText, {
    exports: api, AbortSignal, document: doc(state.current),
    DOMParser: class { parseFromString(path) { return doc(path); } },
    location: { get href() { return state.url; }, reload() { state.reloads++; } },
    sessionStorage: {
      getItem() { return state.stamp ?? null; },
      setItem(_key, value) {
        if (state.denied) throw new Error("storage unavailable");
        state.stamp = value;
      },
    },
    async fetch(path, options) {
      state.checks++; state.path = path; state.cache = options.cache; state.redirect = options.redirect;
      if (state.offline) throw new Error("offline");
      return {ok: !state.failed, headers: {get: () => state.type || "text/html; charset=utf-8"}, text: async () => state.next};
    },
  });
  state.check = () => api.recoverModule(() => state.visible);
  return state;
}

test("跨版失败只核验一次入口，同一标签页一分钟内最多自动刷新一次", async () => {
  const s = setup();
  const url = s.url;
  await Promise.all([s.check(), s.check()]);
  assert.equal(s.checks, 1);
  assert.deepEqual([s.path, s.cache, s.redirect], ["/", "no-store", "error"]);
  assert.equal(s.reloads, 1);
  assert.equal(s.url, url);
  await s.check();
  assert.equal(s.reloads, 1);
});

test("同版、离线、错误页、存储受限、弹窗和未保存输入均保留手动恢复", async () => {
  for (const patch of [
    {next: "/assets/index-old.js"}, {next: null}, {next: "https://example.invalid/app.js"},
    {type: "application/json"}, {offline: true}, {failed: true}, {denied: true},
    {dialog: true}, {hidden: true}, {visible: false},
  ]) {
    const s = Object.assign(setup(), patch);
    await s.check();
    assert.equal(s.reloads, 0, JSON.stringify(patch));
  }
  for (const type of ["input", "change"]) {
    const s = setup();
    s.fire(type);
    await s.check();
    assert.equal(s.reloads, 0);
  }
});

test("核对时切走页面、卸载模块或编辑内容，不打断新操作", async () => {
  for (const act of [s => { s.url += "2"; }, s => { s.visible = false; }, s => s.fire("input")]) {
    const s = setup();
    const job = s.check();
    act(s);
    await job;
    assert.equal(s.reloads, 0);
  }
});
