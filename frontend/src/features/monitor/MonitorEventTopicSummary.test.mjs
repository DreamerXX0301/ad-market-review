import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (code) =>
  "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const compile = async (path, imports = {}) => {
  const { outputText } = ts.transpileModule(
    await readFile(new URL(path, import.meta.url), "utf8"),
    {
      fileName: path,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  );
  return encode(
    outputText
      .replace(/^import ["'][^"']+\.css["'];?$/gm, "")
      .replace(
        /from "([^"]+)"/g,
        (_, name) =>
          `from ${JSON.stringify(imports[name] || import.meta.resolve(name))}`,
      ),
  );
};
const format = await compile("../../lib/format.ts", {
  "./indicatorVisibility": await compile("../../lib/indicatorVisibility.ts"),
});
const change = await compile("./MonitorTodayChange.tsx", {
  "../../lib/format": format,
  "./MonitorCloseFacts": encode("export const MonitorCloseBoard = () => null;"),
});
const hooks = encode(`
let state;
export const useId = () => "member-panel";
export const useMemo = callback => callback();
export const useState = () => [state, update => { state = update(state); }];
`);
const { default: Summary, buildMonitorEventTopicSummary } = await import(
  await compile("./MonitorEventTopicSummary.tsx", {
    react: hooks,
    "../../lib/format": format,
    "./MonitorTodayChange": change,
  })
);

const day = "2026-11-16";
const electric = { topic_id: "industry:1", kind: "industry", name: "电池" };
const concept = { topic_id: "concept:1", kind: "concept", name: "电池" };
const another = { ...concept, topic_id: "concept:2" };
const stock = (instrument_id, fields) => ({
  instrument_id,
  topic_date: day,
  name: instrument_id.startsWith("600001") ? "甲股" : "乙股",
  ...fields,
});
const first = stock("600001.SH", {
  current_topics: [electric, concept, concept],
  today_change_pct: -11,
  close: { date: day, change_pct: 6 },
});
const second = stock("600002.SH", {
  current_topics: [electric, another],
  today_change_pct: -2,
});
const unknown = stock("600003.SH", {
  current_topics: [electric, concept],
  today_change_pct: 18,
  close: { date: day, change_pct: null },
});
const stale = stock("600004.SH", {
  current_topics: [electric, concept],
  today_change_pct: 20,
  topic_date: "2026-11-13",
});
const rows = [first, { ...first }, second, unknown, stale];
const groups = buildMonitorEventTopicSummary(rows, day);
assert.deepEqual(
  groups.industry.map(({ mean, known, stocks }) => [
    mean,
    known,
    stocks.length,
  ]),
  [[2, 2, 3]],
  "duplicates do not overweight a stock, stored close takes precedence, stale membership is ignored and an unknown close does not fall back",
);
assert.deepEqual(
  groups.concept.map(({ id, mean, known, stocks }) => [
    id,
    mean,
    known,
    stocks.length,
  ]),
  [
    ["concept:1", 6, 1, 2],
    ["concept:2", -2, 1, 1],
  ],
  "same-name concepts retain exact identities",
);
assert.deepEqual(buildMonitorEventTopicSummary(rows, "2026-02-30"), {
  industry: [],
  concept: [],
});
assert.equal(
  buildMonitorEventTopicSummary([unknown], day).industry[0].mean,
  null,
);

const extras = Array.from({ length: 9 }, (_, index) => ({
  topic_id: `concept-extra-${index}`,
  kind: "concept",
  name: `概念${index}`,
}));
const displayRows = [
  ...rows,
  { ...second, instrument_id: "600005.SH", current_topics: extras },
];
let located;
const props = {
  rows: displayRows,
  topicDate: day,
  selectedTopicId: "concept-extra-8",
  onLocate: (id) => {
    located = id;
  },
};
const closed = Summary(props);
const html = renderToStaticMarkup(closed);
assert.equal((html.match(/class="monitor-event-topic-lane"/g) || []).length, 2);
assert.equal((html.match(/class="monitor-event-topic-chip"/g) || []).length, 6);
assert.match(html, /概念8/);
assert.match(html, /\+2\.00%/);
assert.match(html, /2\/3只/);
assert.doesNotMatch(html, /点股票定位到提醒/);

const [industry] = closed.props.children[1];
industry.props.children[1].props.children[0].props.onClick();
const opened = Summary(props);
const members = opened.props.children[2];
const memberButtons = members.props.children[1].props.children.map(
  (item) => item.props.children,
);
assert.match(renderToStaticMarkup(opened), /aria-controls="member-panel"/);
assert.deepEqual(
  memberButtons.map((button) => button.props["aria-label"]),
  [
    "定位到甲股 600001的提醒",
    "定位到乙股 600002的提醒",
    "定位到乙股 600003的提醒",
  ],
);
memberButtons[1].props.onClick();
assert.equal(located, "600002.SH");
