import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Exercise the observation page with its actual empty state and link parsers.
// Run only this page's effects. A missing snapshot unmounts IntradayMainline.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "observation-navigation",
      enforce: "pre",
      resolveId(source, importer) {
        if (!importer?.endsWith("/IntradayObservation.tsx")) return;
        if (source === "react") return "\0observation-hooks";
        if (source === "../../lib/api") return "\0observation-api";
      },
      load(id) {
        if (id === entry)
          return `
        export {default as Page} from "./IntradayObservation";
        export {DeskSlotContext} from "../desk/DeskSlotContext";`;
        if (id === "\0observation-hooks")
          return `
        export * from "react";
        export const useState = value => globalThis.observation.state(value);
        export const useEffect = effect => globalThis.observation.effects.push(effect);
        export const useEffectEvent = fn => fn;`;
        if (id === "\0observation-api")
          return `
        export const usePageActive = () => true;
        export const useApi = path => globalThis.observation.read(path);
        export function post() { throw Error("unexpected write"); }
        export function requestKey() { throw Error("unexpected task"); }`;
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
const code = bundle.output
  .find((item) => item.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const { Page, DeskSlotContext } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const date = "2026-04-10";
const link = (slot) => `#intraday?date=${date}&slot=${slot}`;
const snapshot = (slot) => ({ slot, date, id: "test-" + slot });
const view = {
  date,
  view: "timeline",
  snapshots: [snapshot("0935"), snapshot("1400"), snapshot("1430")],
};
const win = Object.assign(new EventTarget(), {
  location: { hash: link("1000") },
  history: { state: null },
});
const states = [],
  calls = [];
let cursor = 0,
  cleanups = [],
  timeline = view,
  reported;
globalThis.window = win;
globalThis.observation = {
  effects: [],
  state(initial) {
    const i = cursor++;
    if (!(i in states))
      states[i] = typeof initial === "function" ? initial() : initial;
    return [
      states[i],
      (value) => {
        states[i] = typeof value === "function" ? value(states[i]) : value;
      },
    ];
  },
  read(path) {
    if (path) calls.push(path);
    return {
      data: path?.includes("view=timeline") ? timeline : null,
      loading: !!path && !timeline,
      reload() {},
    };
  },
};
function render() {
  cleanups.forEach((stop) => stop());
  cursor = 0;
  calls.length = 0;
  const html = renderToStaticMarkup(
    createElement(
      DeskSlotContext.Provider,
      {
        value: (value) => {
          reported = value;
        },
      },
      createElement(Page, { date, today: "2026-04-13", dateFixed: true }),
    ),
  );
  cleanups = observation.effects
    .splice(0)
    .map((run) => run())
    .filter(Boolean);
  return html;
}
function navigate(hash) {
  win.location.hash = hash;
  win.dispatchEvent(new Event("hashchange"));
  assert.equal(win.location.hash, hash);
}
try {
  assert.match(render(), /10:00 暂无快照/);
  assert.equal(reported.verified, false);
  assert.equal(calls.length, 1);
  for (const hash of [
    "#noon?date=" + date + "&slot=1400",
    link("1400").replace(date, "2026-04-09"),
    link("1400") + "&slot=1430",
    link("1400") + "&snapshot_id=old",
  ]) {
    navigate(hash);
    assert.match(render(), /10:00 暂无快照/);
  }
  navigate(link("1030"));
  assert.match(render(), /10:30 暂无快照/);
  assert.equal(reported.slot, "1030");
  assert.equal(calls.length, 1);
  // Older timelines omit the follow-up window. A deliberate selection must
  // not silently bind to the last saved afternoon snapshot.
  navigate(link("0945"));
  const missing = render();
  assert.equal(reported.slot, "0945");
  assert.match(missing, /09:45 暂无快照/);
  assert.equal(calls.length, 1);
  navigate(link("1000"));
  navigate(link("1400"));
  navigate(link("1430"));
  assert.doesNotMatch(render(), /暂无快照/);
  assert.equal(reported.slot, "1430");
  assert.equal(reported.verified, true);
  assert.deepEqual(calls, [
    "/market/intraday?date=" + date + "&view=timeline",
    "/market/intraday/slot?date=" + date + "&slot=1430&snapshot_id=test-1430",
  ]);
  assert.equal(
    getEventListeners(win, "hashchange").length,
    0,
    "mounted mainline owns navigation again",
  );
  // The same fallback must cover the initial timeline read, including when
  // the most recent click selected a gap and a later snapshot exists.
  states.length = 0;
  timeline = null;
  win.location.hash = link("0935");
  render();
  navigate(link("1400"));
  navigate(link("1000"));
  timeline = view;
  assert.match(render(), /10:00 暂无快照/);
  assert.equal(reported.slot, "1000");
  assert.equal(calls.length, 1);
  assert.equal(getEventListeners(win, "hashchange").length, 1);
} finally {
  cleanups.forEach((stop) => stop());
  delete globalThis.observation;
  delete globalThis.window;
}
console.log("盘中缺档切档、日期隔离、快速连选和快照绑定校验通过");
