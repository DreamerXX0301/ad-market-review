import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { build } from "vite";

const require = createRequire(import.meta.url);
const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
async function bundledUrl(file) {
  const result = await build({
    configFile: false,
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    logLevel: "silent",
    build: {
      write: false,
      ssr: fileURLToPath(new URL(file, import.meta.url)),
      minify: false,
    },
  });
  const entry = result.output.find(
    (item) => item.type === "chunk" && item.isEntry,
  );
  return encode(
    entry.code.replace(
      /from "([^".][^"]*)"/g,
      (_, id) =>
        `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
    ),
  );
}
const helperUrl = await bundledUrl("./coreSamplingPresentation.ts");
const helper = await import(helperUrl);
const presentationUrl = await bundledUrl("./coreObservationPresentation.ts");
const settings = {
  enabled: false,
  mode: "validation_only",
  revision: 0,
  interval_seconds: 60,
  instrument_ids: [],
  acceptance: { minute_signals_verified: false },
};
const today = "2026-11-20";
const pool = Array.from({ length: 6 }, (_, i) => ({
  candidate_id: `test-only-${i}`,
  instrument_id: `00300${i + 1}.SZ`,
  name: `测试主板${i}`,
  scope: "mainboard_core",
  lifecycle: "focus",
  observation_priority: "focus",
  effective_date: today,
  knowledge_date: today,
  observed_date: today,
}));
pool.push({
  ...pool[0],
  candidate_id: "test-growth",
  instrument_id: "300001.SZ",
  name: "不应可选的测试套利",
  scope: "growth_arbitrage",
});
pool.push({
  ...pool[0],
  candidate_id: "test-archive",
  instrument_id: "600001.SH",
  name: "不应可选的测试归档",
  lifecycle: "archived",
});
pool.push({
  ...pool[0],
  candidate_id: "test-future",
  instrument_id: "600002.SH",
  name: "未来才已知",
  knowledge_date: "2026-11-21",
});
assert.equal(helper.eligibleSamplingPool(pool, today).length, 6);
assert.equal(
  helper.verifiedSamplingSettings({ ...settings, mode: "production" }),
  null,
);
assert.equal(
  helper.verifiedSamplingSettings({ ...settings, enabled: undefined }),
  null,
);
assert.throws(
  () =>
    helper.coreSamplingPayload(
      settings,
      { enabled: true, instrument_ids: [] },
      pool,
      today,
    ),
  /1至5/,
);
assert.throws(
  () =>
    helper.coreSamplingPayload(
      settings,
      {
        enabled: true,
        instrument_ids: pool.slice(0, 6).map((item) => item.instrument_id),
      },
      pool,
      today,
    ),
  /最多5/,
);
assert.throws(
  () =>
    helper.coreSamplingPayload(
      settings,
      { enabled: true, instrument_ids: ["300001.SZ"] },
      pool,
      today,
    ),
  /创业板套利不可选/,
);
assert.throws(
  () =>
    helper.coreSamplingPayload(
      settings,
      { enabled: true, instrument_ids: ["600001.SH"] },
      pool,
      today,
    ),
  /已归档/,
);
assert.equal(
  helper.coreSamplingPayload(
    settings,
    { enabled: false, instrument_ids: ["600001.SH"] },
    pool,
    today,
  ).enabled,
  false,
  "stopping validation remains possible after a configured stock is archived",
);

let states = [],
  cursor = 0;
const paths = [],
  calls = [];
let response = settings;
const configResult = {
  data: settings,
  loading: false,
  error: "",
  reload: () => calls.push(["settings-reload"]),
};
const poolResult = {
  data: { date: today, items: pool },
  loading: false,
  error: "",
  reload: () => calls.push(["pool-reload"]),
};
globalThis.__coreSamplingHooks = {
  tasks() {
    calls.push(["task-activity-refresh"]);
  },
  useState(initial) {
    const at = cursor++;
    if (!(at in states))
      states[at] = typeof initial === "function" ? initial() : initial;
    return [
      states[at],
      (next) => {
        states[at] = typeof next === "function" ? next(states[at]) : next;
      },
    ];
  },
  useApi(path) {
    paths.push(path);
    return path.endsWith("settings") ? configResult : poolResult;
  },
  async api(path, options) {
    calls.push([path, options]);
    return typeof response === "function" ? response(path, options) : response;
  },
};
const modules = {
  react: encode("export const {useState}=globalThis.__coreSamplingHooks;"),
  "lucide-react": encode(
    "export const RefreshCw='refresh',Save='save',Settings2='settings';",
  ),
  "../../lib/api": encode(
    "export const {api,useApi}=globalThis.__coreSamplingHooks;",
  ),
  "../../components/UI": encode(
    "export const ErrorBox='ErrorBox',Loading='Loading';",
  ),
  "../../components/taskActivity": encode(
    "export const refreshTaskActivity=()=>globalThis.__coreSamplingHooks.tasks();",
  ),
  "./coreObservationPresentation": presentationUrl,
  "./coreSamplingPresentation": helperUrl,
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
};
let source = ts.transpileModule(
  await fs.readFile(
    new URL("./CoreSamplingSettings.tsx", import.meta.url),
    "utf8",
  ),
  {
    fileName: "CoreSamplingSettings.tsx",
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
for (const [name, url] of Object.entries(modules))
  source = source.replaceAll(
    `from ${JSON.stringify(name)}`,
    `from ${JSON.stringify(url)}`,
  );
const {
  default: Settings,
  CoreSamplingSettingsReader: Reader,
  CoreSamplingSettingsForm: Form,
  CoreFixedSamplingSettingsForm: FixedForm,
} = await import(encode(source));
const flatten = (value) =>
  Array.isArray(value)
    ? value.flatMap(flatten)
    : value?.props
      ? [value, ...flatten(value.props.children)]
      : [];
const content = (value) =>
  Array.isArray(value)
    ? value.map(content).join("")
    : value?.props
      ? content(value.props.children)
      : value == null
        ? ""
        : String(value);
const checkboxes = (tree) =>
  flatten(tree).filter(
    (item) => item.type === "input" && item.props.type === "checkbox",
  );
const button = (tree, label) =>
  flatten(tree).find(
    (item) => item.type === "button" && content(item).includes(label),
  );
const writes = () => calls.filter((item) => item[1]?.method);
const reset = () => {
  states = [];
  cursor = 0;
  paths.length = 0;
  calls.length = 0;
  response = settings;
};
const props = {
  settings,
  pool,
  today,
  onSaved: () => calls.push(["saved"]),
  onConflict: () => calls.push(["conflict"]),
  onReload: () => calls.push(["reload"]),
};
const render = (Component, input) => {
  cursor = 0;
  return Component(input);
};
const submit = async (tree) =>
  flatten(tree)
    .find((item) => item.type === "form")
    .props.onSubmit({ preventDefault() {} });

reset();
let tree = render(Settings, { viewDate: "2026-09-01", onSaved() {} });
assert.equal(
  paths.length,
  0,
  "a closed settings panel performs no settings or pool GET",
);
assert.equal(writes().length, 0);
tree.props.onToggle({ currentTarget: { open: true } });
tree = render(Settings, { viewDate: "2026-09-01", onSaved() {} });
assert.ok(flatten(tree).some((item) => item.type === Reader));
reset();
tree = render(Reader, {
  viewDate: "2026-09-01",
  onSaved: () => calls.push(["view-reload"]),
});
assert.deepEqual(paths, [
  "/core-observation/sampling/settings",
  "/core-observation/pool",
]);
assert.match(content(tree), /今日 2026-11-20.*不套用历史名单/);
assert.equal(writes().length, 0);
render(Reader, { viewDate: "2026-11-19", onSaved() {} });
assert.equal(
  writes().length,
  0,
  "page date changes and reads never PUT or register a calendar task",
);
flatten(tree)
  .find((item) => item.type === Form)
  .props.onConflict();
assert.ok(calls.some((item) => item[0] === "settings-reload"));
assert.ok(calls.some((item) => item[0] === "pool-reload"));
assert.equal(
  writes().length,
  0,
  "conflict recovery re-reads but never retries enabling",
);

reset();
tree = render(FixedForm, props);
assert.equal(
  checkboxes(tree)[0].props.checked,
  false,
  "initial enabled follows the server's default false",
);
assert.equal(
  checkboxes(tree).length,
  7,
  "only six current, unarchived mainboard stocks plus the enable checkbox are offered",
);
assert.doesNotMatch(
  content(tree),
  /不应可选的测试套利|不应可选的测试归档|未来才已知/,
);
assert.match(content(tree), /单股时刻可能未知/);
render(FixedForm, props);
assert.equal(writes().length, 0);
checkboxes(tree)[0].props.onChange({ target: { checked: true } });
tree = render(FixedForm, props);
await submit(tree);
assert.equal(
  writes().length,
  0,
  "enable requires an explicit nonempty bounded stock selection",
);
for (let index = 1; index <= 5; index += 1) {
  tree = render(FixedForm, props);
  checkboxes(tree)[index].props.onChange({ target: { checked: true } });
}
tree = render(FixedForm, props);
assert.equal(checkboxes(tree)[6].props.disabled, true);
checkboxes(tree)[6].props.onChange({ target: { checked: true } });
tree = render(FixedForm, props);
assert.equal(checkboxes(tree).filter((item) => item.props.checked).length, 6);
await submit(tree);
assert.equal(
  writes().length,
  1,
  "only the explicit save submits a settings mutation",
);
assert.equal(writes()[0][0], "/core-observation/sampling/settings");
assert.deepEqual(JSON.parse(writes()[0][1].body), {
  expected_revision: 0,
  enabled: true,
  mode: "validation_only",
  instrument_ids: pool.slice(0, 5).map((item) => item.instrument_id),
});
assert.ok(calls.some((item) => item[0] === "saved"));
assert.deepEqual(settings.instrument_ids, []);
assert.equal(
  settings.enabled,
  false,
  "draft editing does not mutate the received settings object",
);

reset();
tree = render(FixedForm, props);
checkboxes(tree)[1].props.onChange({ target: { checked: true } });
tree = render(FixedForm, props);
checkboxes(tree)[0].props.onChange({ target: { checked: true } });
tree = render(FixedForm, props);
response = () => {
  throw Object.assign(new Error("版本已变"), { status: 409 });
};
await submit(tree);
assert.equal(writes().length, 1);
assert.ok(calls.some((item) => item[0] === "conflict"));
assert.equal(writes().length, 1);
tree = render(FixedForm, { ...props, settings: { ...settings, revision: 1 } });
await submit(tree);
assert.equal(
  writes().length,
  1,
  "an unsaved old draft cannot silently adopt a newer revision",
);

// One explicit global switch follows the worker's current focus, never per-stock inputs.
const autoSettings = {
  ...settings,
  selection_mode: "automatic_focus",
  effective_instrument_ids: pool.slice(0, 2).map((item) => item.instrument_id),
  selection_members: pool.slice(0, 2),
  selection_date: today,
  selection_state: "ready",
};
assert.deepEqual(helper.automaticSamplingPayload(autoSettings, true), {
  expected_revision: 0,
  enabled: true,
  mode: "validation_only",
  selection_mode: "automatic_focus",
  instrument_ids: [],
});
assert.equal(
  helper.samplingSelectionMode(settings),
  "fixed",
  "legacy settings never silently gain automatic authority",
);
assert.equal(
  helper.verifiedSamplingSettings({
    ...autoSettings,
    instrument_ids: [pool[0].instrument_id],
  }),
  null,
);
reset();
const autoProps = { ...props, settings: autoSettings };
tree = render(Form, autoProps);
assert.equal(
  checkboxes(tree).length,
  1,
  "normal automatic observation has only the global checkbox",
);
assert.match(content(tree), /无需逐只勾选/);
assert.match(content(tree), /核心名单、阶段和盘后总结由系统自动维护/);
const followMembers = flatten(tree).find(
  (item) =>
    item.type === "ul" && item.props.className === "core-auto-follow-members",
);
assert.deepEqual(
  followMembers.props.children.map((item) => [
    item.type,
    ...item.props.children.map(content),
  ]),
  pool.slice(0, 2).map((item) => ["li", item.name, item.instrument_id]),
);
assert.ok(
  flatten(tree).some(
    (item) => item.type === "time" && item.props.dateTime === today,
  ),
);
assert.doesNotMatch(
  content(tree),
  /不应可选的测试套利|不应可选的测试归档|未来才已知/,
);
assert.equal(writes().length, 0);
checkboxes(tree)[0].props.onChange({ target: { checked: true } });
tree = render(Form, autoProps);
await submit(tree);
assert.equal(writes().length, 1);
assert.deepEqual(
  JSON.parse(writes()[0][1].body),
  helper.automaticSamplingPayload(autoSettings, true),
);
assert.deepEqual(autoSettings.instrument_ids, []);
reset();
tree = render(Form, {
  ...autoProps,
  pool: [],
  settings: {
    ...autoSettings,
    effective_instrument_ids: [],
    selection_state: "waiting_pool",
  },
});
assert.equal(checkboxes(tree).length, 1);
checkboxes(tree)[0].props.onChange({ target: { checked: true } });
tree = render(Form, {
  ...autoProps,
  pool: [],
  settings: {
    ...autoSettings,
    effective_instrument_ids: [],
    selection_state: "waiting_pool",
  },
});
await submit(tree);
assert.equal(
  writes().length,
  1,
  "automatic mode may wait for a future qualified focus without manual stock selection",
);
reset();
tree = render(Form, {
  ...props,
  settings: {
    ...settings,
    enabled: true,
    instrument_ids: [pool[0].instrument_id],
  },
});
assert.equal(
  checkboxes(tree)[0].props.checked,
  false,
  "old fixed authorization is not treated as automatic authorization",
);
assert.match(content(tree), /原授权不会自行扩大/);
assert.equal(writes().length, 0);

reset();
tree = render(Reader, {
  viewDate: "2026-09-01",
  onSaved: () => calls.push(["view-reload"]),
});
assert.equal(writes().length, 0);
await button(tree, "准备今日验证日历").props.onClick();
assert.equal(writes().length, 1);
assert.equal(writes()[0][1].method, "POST");
assert.equal(writes()[0][0], "/core-observation/sampling/prepare");
assert.deepEqual(JSON.parse(writes()[0][1].body), { expected_revision: 0 });
assert.equal(
  calls.some((item) => item[1]?.method === "PUT"),
  false,
  "calendar preparation never opens the minute switch",
);
assert.ok(calls.some((item) => item[0] === "view-reload"));
assert.ok(
  calls.some((item) => item[0] === "task-activity-refresh"),
  "explicit calendar registration refreshes the task banner",
);
// The second switch is an explicit opt-in, using revisions read after sampling saves.
for (const auctionFails of [false, true]) {
  reset();
  let message = "";
  const combinedProps = {
    ...autoProps,
    offerAuction: true,
    onSaved: (value) => {
      message = value;
    },
  };
  response = (path, options) => {
    if (path === "/core-observation/sampling/settings")
      return { ...autoSettings, enabled: true };
    if (!options) return { enabled: false, revision: 3, auction_revision: 7 };
    if (auctionFails)
      throw Object.assign(new Error("竞价版本已变化"), { status: 409 });
    return { enabled: true, revision: 4, auction_revision: 7 };
  };
  tree = render(Form, combinedProps);
  assert.equal(checkboxes(tree).length, 1);
  checkboxes(tree)[0].props.onChange({ target: { checked: true } });
  tree = render(Form, combinedProps);
  assert.equal(checkboxes(tree)[1].props.checked, false);
  assert.equal(writes().length, 0);
  checkboxes(tree)[1].props.onChange({ target: { checked: true } });
  await submit(render(Form, combinedProps));
  assert.deepEqual(
    calls.map(([path, options]) => [path, options?.method || "GET"]),
    [
      ["/core-observation/sampling/settings", "PUT"],
      ["/core-observation/auction/settings", "GET"],
      ["/core-observation/auction/settings", "PUT"],
    ],
  );
  assert.deepEqual(JSON.parse(writes()[1][1].body), {
    enabled: true,
    expected_revision: 3,
    expected_auction_revision: 7,
  });
  assert.match(
    message,
    auctionFails
      ? /盘中观察设置已保存，核心竞价未开启.*竞价版本已变化/
      : /盘中观察设置已保存，核心竞价已开启/,
  );
}
console.log(
  "盘中自动观察检查通过：单总开关、只读跟随名单、空池待命、旧固定授权隔离、显式PUT和409只重读；高级固定名单和日历准备兼容。",
);
