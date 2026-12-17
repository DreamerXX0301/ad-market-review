/** Render both real source layouts in memory and exercise their actual handlers.
 * All data and API responses are local fixtures. No provider or server is used.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const encode = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const runtime = import.meta.resolve("react/jsx-runtime");
const capture = encode(`
  import {jsx as one, jsxs as many} from "${runtime}";
  export {Fragment} from "${runtime}";
  export const buttons = [];
  const wrap = fn => (type, props, key) => {
    if (type === "button") buttons.push(props);
    return fn(type, props, key);
  };
  export const jsx = wrap(one), jsxs = wrap(many);
`);
const { buttons } = await import(capture);
const entry = fileURLToPath(new URL("./Sources.tsx", import.meta.url));
const { output } = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "offline-source-settings",
      enforce: "pre",
      resolveId(name, importer) {
        if (importer === entry && name === "../../lib/api")
          return "\0fixture-sources";
      },
      transform(code, id) {
        if (id === entry)
          return code + '\nexport {ToastContext} from "../../components/UI";';
      },
      load(id) {
        if (id === "\0fixture-sources")
          return `
            export const list = data => data.items;
            export const useApi = () => globalThis.__marketFixture;
            export const usePageActive = () => globalThis.__marketFixture.active;
            export const post = (path, body) => globalThis.__marketFixture.post(path, body);
          `;
      },
    },
  ],
  build: {
    write: false,
    ssr: entry,
    minify: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const code = output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) =>
      "from " +
      JSON.stringify(
        id === "react/jsx-runtime" ? capture : import.meta.resolve(id),
      ),
  );
const { default: Sources, ToastContext } = await import(encode(code));
const saved = {
  name: "测试来源",
  source_id: "fixture-account",
  billing_mode: "account",
  enabled: true,
  requires_key: true,
  configured: true,
  active: true,
  tier: "paid",
  capabilities: [{ key: "daily", status: "available" }],
  probe_authorization: { authorized: false, revision: 6 },
};
const calls = [];
const toasts = [];
const fixture = (globalThis.__marketFixture = {
  data: { items: [], paid_collection_supported: false },
  loading: false,
  active: true,
  error: "",
  reloads: 0,
  reload() {
    this.reloads++;
  },
  async post(path, body) {
    calls.push([path, body]);
    return this.response;
  },
});
function render(source) {
  fixture.data.items = [source];
  buttons.length = 0;
  const html = renderToStaticMarkup(
    createElement(
      ToastContext.Provider,
      {
        value: (message) => toasts.push(message),
      },
      createElement(Sources),
    ),
  );
  const toggle = buttons.find((b) => b.role === "switch");
  const verify = buttons.find(
    (b) => Array.isArray(b.children) && b.children.includes("验证能力"),
  );
  assert.ok(verify);
  return { html, toggle, verify };
}

for (const layout of ["desk", "classic"]) {
  globalThis.document = { documentElement: { dataset: { layout } } };
  calls.length = 0;
  toasts.length = 0;
  const closed = render(saved);
  assert.match(closed.html, /付费采集尚未接入/);
  assert.match(closed.html, /可能消耗额度或产生费用/);
  assert.match(closed.html, /失败不自动重试/);
  assert.equal(closed.toggle["aria-checked"], false);
  assert.equal(closed.toggle.disabled, false);
  assert.equal(closed.verify.disabled, true);
  await closed.verify.onClick();
  assert.deepEqual(calls, []);
  fixture.response = { authorized: true, revision: 7 };
  const before = fixture.reloads;
  await Promise.all([closed.toggle.onClick(), closed.toggle.onClick()]);
  assert.deepEqual(calls, [
    [
      "/sources/fixture-account/probe-authorization",
      { authorized: true, expected_revision: 6 },
    ],
  ]);
  assert.equal(fixture.reloads, before + 1);
  assert.deepEqual(toasts, ["已允许手动验证，尚未请求行情。"]);
  const authorized = { ...saved, probe_authorization: fixture.response };
  const open = render(authorized);
  assert.equal(open.toggle["aria-checked"], true);
  assert.equal(open.verify.disabled, false);
  assert.match(open.html, /关闭可阻止后续请求/);
  fixture.response = authorized;
  await Promise.all([open.verify.onClick(), open.verify.onClick()]);
  assert.deepEqual(calls.slice(1), [
    ["/sources/fixture-account/verify", { expected_revision: 7 }],
  ]);
  fixture.response = { authorized: false, revision: 8 };
  await open.toggle.onClick();
  assert.deepEqual(calls[2], [
    "/sources/fixture-account/probe-authorization",
    { authorized: false, expected_revision: 7 },
  ]);
  assert.deepEqual(toasts.slice(1), [
    "能力验证完成，请查看逐项结果",
    "已关闭账号验证授权。",
  ]);

  for (const extra of [{ configured: false }, { enabled: false }]) {
    const unavailable = render({ ...saved, ...extra });
    assert.equal(unavailable.verify.disabled, true);
    assert.equal(unavailable.toggle.disabled, true);
    await unavailable.verify.onClick();
    await unavailable.toggle.onClick();
  }
  for (const value of [
    null,
    { authorized: "true", revision: 3 },
    { authorized: true, revision: 0 },
    { authorized: true, revision: Number.MAX_SAFE_INTEGER },
    { authorized: true, revision: 2 ** 53 },
  ]) {
    const unknown = render({ ...saved, probe_authorization: value });
    assert.equal(unknown.toggle, undefined);
    assert.equal(unknown.verify.disabled, true);
    await unknown.verify.onClick();
  }
  for (const flag of [
    { active: false },
    { loading: true },
    { error: "刷新失败" },
  ]) {
    Object.assign(fixture, flag);
    const blocked = render(authorized);
    assert.equal(blocked.verify.disabled, true);
    assert.equal(blocked.toggle.disabled, true);
    await blocked.verify.onClick();
    await blocked.toggle.onClick();
    Object.assign(fixture, { active: true, loading: false, error: "" });
  }
  assert.equal(calls.length, 3);
  const publicSource = {
    ...saved,
    billing_mode: "public_free",
    requires_key: false,
    configured: false,
  };
  const free = render(publicSource);
  assert.equal(free.toggle, undefined);
  assert.equal(free.verify.disabled, false);
  fixture.response = publicSource;
  await free.verify.onClick();
  assert.deepEqual(calls[3], ["/sources/fixture-account/verify", {}]);
  assert.equal(toasts.length, 4);

  // Old APIs and stale or mismatched receipts cannot claim success.
  fixture.response = { authorized: true, revision: 6 };
  await render(saved).toggle.onClick();
  fixture.response = { ...authorized, source_id: "other" };
  await render(authorized).verify.onClick();
  fixture.response = saved;
  await render(authorized).verify.onClick();
  assert.equal(toasts.length, 4);
  const unclassified = render({ ...authorized, billing_mode: "unrecognized" });
  assert.equal(unclassified.toggle, undefined);
  assert.equal(unclassified.verify.disabled, true);

  const limit = Number.MAX_SAFE_INTEGER;
  const atRevision = (authorized, revision) =>
    render({
      ...saved,
      probe_authorization: { authorized, revision },
    });
  calls.length = 0;
  for (const revision of [limit - 1, limit]) {
    const exhausted = atRevision(false, revision);
    assert.match(exhausted.html, /授权修订已用尽或无法核验/);
    assert.equal(exhausted.toggle.disabled, true);
    assert.equal(exhausted.verify.disabled, true);
    await exhausted.toggle.onClick();
    await exhausted.verify.onClick();
  }
  assert.deepEqual(calls, []);
  fixture.response = { authorized: true, revision: limit - 1 };
  await atRevision(false, limit - 2).toggle.onClick();
  const finalGrant = atRevision(true, limit - 1);
  assert.equal(finalGrant.toggle.disabled, false);
  fixture.response = { authorized: false, revision: limit };
  await finalGrant.toggle.onClick();
  assert.deepEqual(
    calls.map(([, body]) => body),
    [
      { authorized: true, expected_revision: limit - 2 },
      { authorized: false, expected_revision: limit - 1 },
    ],
  );
  assert.deepEqual(toasts.slice(4), [
    "已允许手动验证，尚未请求行情。",
    "已关闭账号验证授权。",
  ]);
}
delete globalThis.document;
delete globalThis.__marketFixture;
console.log(
  "Market fees: both source layouts, explicit grants, revocation, blocked and free probes passed",
);
