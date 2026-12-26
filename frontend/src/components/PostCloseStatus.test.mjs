/** Drive the actual disclosure through successive task-activity snapshots. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (s) =>
  "data:text/javascript;base64," + Buffer.from(s).toString("base64");
const hooks = encode(`
  let values = [], cursor, effects;
  export function reset() { values = []; }
  export function begin() { cursor = 0; effects = []; }
  export function flush() { for (const run of effects) run(); }
  export function useState(initial) {
    const index = cursor++;
    if (!(index in values)) values[index] = initial;
    return [values[index], value => { values[index] = value; }];
  }
  export function useRef(initial) { return values[cursor++] ??= {current: initial}; }
  export function useLayoutEffect(run, deps) {
    const old = values[cursor]; values[cursor++] = deps;
    if (!old || deps.some((d,i) => !Object.is(d,old[i]))) effects.push(run);
  }
`);
const { begin, flush, reset } = await import(hooks);
const store = encode(
  "export const useTaskActivity=()=>globalThis.__postCloseTest; export const applyDeferredChanges=()=>{};",
);
const source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./PostCloseStatus.tsx", import.meta.url),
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
  .outputText.replace('import "./PostCloseStatus.css";', "")
  .replace(
    /from "([^"]+)"/g,
    (_, name) =>
      "from " +
      JSON.stringify(
        name === "react"
          ? hooks
          : name === "./taskActivity"
            ? store
            : import.meta.resolve(name),
      ),
  );
const { default: Panel } = await import(encode(source));
function root(t) {
  reset();
  t.after(() => {
    delete globalThis.__postCloseTest;
  });
  const info = {
    date: "2026-12-21",
    published_date: "2026-12-21",
    scheduled: true,
    running: true,
    closed: false,
    current: "晚间异动与公告",
    checks: { evening: { id: "e", slot: "21:00", status: "running" } },
  };
  const activity = (globalThis.__postCloseTest = {
    postClose: info,
    deferred: false,
    error: "",
  });
  function render() {
    let tree;
    for (let i = 0; i < 2; i++) {
      begin();
      tree = Panel({ onTask: () => {} });
      flush();
    }
    return tree;
  }
  function button(node, prop) {
    if (node?.type === "button" && prop in node.props) return node.props;
    for (const child of [node?.props?.children].flat()) {
      if (!child?.props) continue;
      const result = button(child, prop);
      if (result) return result;
    }
  }
  return {
    info,
    activity,
    html: () => renderToStaticMarkup(render()),
    toggle: () => button(render(), "aria-expanded").onClick(),
    dismiss: () => button(render(), "aria-label").onClick(),
  };
}

test("a completed batch folds once and preserves a manual reopen and task access", (t) => {
  const { info, toggle, html, dismiss } = root(t);
  toggle();
  info.current = "核对公告";
  assert.match(html(), /class="post-close-detail"/);
  info.running = false;
  Object.assign(info.checks.evening, {
    status: "succeeded",
    ready: true,
    notices_checked: 30,
    notices_planned: 30,
    supplier_count: 15,
  });
  assert.doesNotMatch(html(), /post-close-detail/);
  toggle();
  info.closed = true;
  info.checks = structuredClone(info.checks);
  assert.match(html(), /公司公告.*30\/30 只.*任务记录/);
  toggle();
  dismiss();
  assert.equal(html(), "");
});
test("a missed short job and a partly verified close do not hide the outstanding count", (t) => {
  const { info, toggle, html } = root(t);
  info.running = false;
  info.checks.evening = {
    id: "old",
    slot: "20:30",
    status: "succeeded",
    ready: true,
  };
  toggle();
  info.checks.evening = {
    id: "last",
    slot: "21:00",
    status: "partial",
    ready: false,
    supplier_count: 15,
    notices_checked: 0,
    notices_planned: 30,
    notice_issue: "公告来源暂时不可用",
    notices_fallback: 3,
    fallback_issue: "同花顺限流或额度不足，已停止本次补查",
  };
  info.closed = true;
  assert.doesNotMatch(html(), /post-close-detail/);
  assert.match(html(), /公告待核 30 只/);
  toggle();
  assert.match(html(), /公告来源暂时不可用/);
  assert.match(html(), /交易所原文未接入/);
  assert.match(html(), /0\/30 只/);
  assert.match(html(), /本批另有 3 只提供同花顺备用标题/);
  assert.match(html(), /同花顺限流或额度不足/);
});
test("manual root and day changes collapse stale detail without discarding deferred work", (t) => {
  const { info, activity, toggle, html } = root(t);
  info.checks = {};
  info.scheduled = false;
  info.root_id = "root";
  info.status = "running";
  toggle();
  info.running = false;
  info.status = "succeeded";
  activity.deferred = true;
  assert.doesNotMatch(html(), /post-close-detail|收起本阶段提示/);
  assert.match(html(), /只更新相关内容/);
  activity.deferred = false;
  toggle();
  assert.match(html(), /post-close-detail/);
  info.date = "2026-12-22";
  info.running = true;
  assert.doesNotMatch(html(), /post-close-detail/);
});

test("closing without a last slot still folds once", (t) => {
  const { info, html, toggle } = root(t);
  info.running = false;
  info.checks.evening = { slot: "20:30", id: "prior", status: "partial" };
  toggle();
  assert.match(html(), /post-close-detail/);
  info.closed = true;
  assert.doesNotMatch(html(), /post-close-detail/);
  toggle();
  assert.match(html(), /post-close-detail/);
});

test("abnormal reasons stay distinct from list coverage and missing notices", (t) => {
  const { info, toggle, html } = root(t);
  info.running = false;
  info.checks.evening = {
    id: "list",
    slot: "20:00",
    status: "succeeded",
    ready: true,
    supplier_count: 22,
  };
  info.checks.abnormal = { id: "a", slot: "20:00", status: "partial" };
  assert.match(html(), /异动提醒有缺项/);
  toggle();
  assert.match(html(), /供应商名单已核验.*异动提醒.*核对有缺项/);
  info.checks.abnormal = { id: "b", slot: "20:30", status: "succeeded" };
  assert.doesNotMatch(html(), /异动提醒有缺项|post-close-detail/);
  toggle();
  assert.match(html(), /20:30 · 触发规则与收盘测算已核对/);
  info.closed = true;
  info.checks.abnormal = { id: "c", slot: "21:00", status: "partial" };
  Object.assign(info.checks.evening, {
    slot: "21:00",
    status: "partial",
    notices_planned: 30,
    notices_checked: 28,
  });
  assert.match(html(), /异动提醒有缺项 · 公告待核 2 只/);
});
