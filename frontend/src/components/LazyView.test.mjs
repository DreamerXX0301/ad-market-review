/** Exercise the actual store subscription and module boundary without a DOM. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const asModule = text => "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const compiled = ts.transpileModule(await readFile(new URL("./LazyView.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const code = compiled
  .replace('"react/jsx-runtime"', JSON.stringify(asModule("export function jsx(type, props) { return { type, props }; } export { jsx as jsxs };")))
  .replace('"react"', JSON.stringify(asModule(`
    export class Component {}
    export const createRef = () => ({ current: null });
    export const Suspense = 'suspense';
    export function useSyncExternalStore(subscribe, current) {
      globalThis.__lazyStore = { subscribe, current };
      return current();
    }
  `)))
  .replace('"./moduleRecovery"', JSON.stringify(asModule("export function recoverModule() { globalThis.__recoveryCount++; }")))
  .replace('"./UI"', JSON.stringify(asModule("export const Loading = 'loading';")));
const { lazyView } = await import(asModule(code));
function render(Page, props) {
  const boundary = Page(props);
  const child = boundary.props.children.props.children;
  return child.type(child.props);
}
const flush = () => new Promise(done => setImmediate(done));
let release, imports = 0, active = 0, removed = 0;
const Page = lazyView(() => {
  imports++;
  return new Promise(resolve => { release = resolve; });
});
assert.equal(imports, 0);
const selected = Page.preload();
assert.equal(Page.preload(), selected, "bootstrap and mount share a single module request");
assert.equal(render(Page, { date: "first" }).type, "loading");
const store = globalThis.__lazyStore;
const cleanup = store.subscribe(() => removed++);
cleanup();
store.subscribe(() => active++);
await flush();
assert.equal(imports, 1);
const View = () => null;
release({ default: View });
await flush();
assert.deepEqual([active, removed], [1, 0]);
assert.deepEqual(render(Page, { date: "latest" }), { type: View, props: { date: "latest" } });
store.subscribe(() => assert.fail("an already loaded module should not notify again"))();
assert.equal(imports, 1);
const failure = new Error("module unavailable");
for (const load of [() => Promise.reject(failure), () => { throw failure; }]) {
  const Failed = lazyView(load);
  assert.equal(render(Failed, {}).type, "loading");
  let notified = false;
  globalThis.__lazyStore.subscribe(() => { notified = true; });
  await flush();
  assert.equal(notified, true);
  assert.throws(() => render(Failed, {}), error => error === failure);
  const Boundary = Failed({}).type;
  const boundary = new Boundary();
  boundary.props = Failed({}).props;
  globalThis.__recoveryCount = 0;
  boundary.componentDidCatch(new Error("render"));
  assert.equal(globalThis.__recoveryCount, 0);
  boundary.componentDidCatch(failure);
  assert.equal(globalThis.__recoveryCount, 1);
  delete globalThis.__recoveryCount;
  boundary.state = Boundary.getDerivedStateFromError(failure);
  assert.equal(boundary.render().props.role, "alert");
}
delete globalThis.__lazyStore;
