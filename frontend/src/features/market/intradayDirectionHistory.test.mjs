import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
const result = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  build: {
    write: false,
    ssr: fileURLToPath(new URL("./IntradayDirectionHistory.tsx", import.meta.url)),
    minify: false,
  },
});
const entry = result.output.find(
  (item) => item.type === "chunk" && item.isEntry,
);
const code = entry.code.replace(
  /from "([^".][^"]*)"/g,
  (_, id) => `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
);
const {
  boundDirectionHistory,
  DirectionHistoryEvidence,
  directionHistoryPath,
  directionHistoryValues,
  sortDirectionRows,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const scope = { date: "2026-11-09", slot: "0935" };
const snapshot = { ...scope, id: "opening" };
const previous = "2026-11-06";
const earlier = "2026-11-05";
const makeBoard = (instrument_id, quote_source = "fuyao") => ({
  instrument_id,
  quote_source,
  kind: "concept",
});
const exact = (count) => ({ count, state: "exact", reason: null });
const partial = (count) => ({
  count,
  state: "lower_bound",
  reason: "名单部分留存",
});
const missing = { count: null, state: "unknown", reason: "正式池待核验" };
const first = makeBoard("885001.TI");
const second = makeBoard("885002.TI");
const third = makeBoard("885003.TI");
const fourth = makeBoard("885004.TI");
const fifth = makeBoard("885005.TI");
const history = {
  ...scope,
  snapshot_id: snapshot.id,
  previous_date: previous,
  dates: [earlier, previous],
  expected_days: 7,
  reason: "原档校验前七个交易日历未完整覆盖",
  receipts: [{ date: previous, published_at: `${previous}T17:01:48+08:00` }],
  rows: {},
};
for (const [board, value] of [
  [first, partial(27)],
  [second, exact(0)],
  [third, exact(12)],
  [fourth, missing],
  [fifth, exact(12)],
]) {
  history.rows[board.instrument_id] = {
    topic_code: board.instrument_id,
    source: board.quote_source,
    kind: board.kind,
    previous: value,
    seven: { ...value, exact_days: 1 },
    daily: [
      { date: earlier, ...missing, membership_observed_date: null },
      { date: previous, ...value, membership_observed_date: "2026-10-30" },
    ],
  };
}

assert.equal(
  directionHistoryPath(snapshot, scope),
  "/market/intraday/direction-limit-history?date=2026-11-09&slot=0935&snapshot_id=opening",
);
assert.equal(directionHistoryPath({ ...snapshot, slot: "0945" }, scope), null);
assert.equal(boundDirectionHistory(history, snapshot, scope), history);
assert.equal(
  boundDirectionHistory({ ...history, snapshot_id: "older" }, snapshot, scope),
  null,
);
assert.equal(
  boundDirectionHistory({ ...history, date: previous }, snapshot, scope),
  null,
);
assert.equal(
  boundDirectionHistory({ ...history, slot: "0945" }, snapshot, scope),
  null,
);

const boards = [first, second, third, fourth, fifth];
assert.deepEqual(
  sortDirectionRows(boards, { key: "previous", order: "desc" }, history),
  [third, fifth, second, first, fourth],
);
assert.deepEqual(
  sortDirectionRows(boards, { key: "seven", order: "asc" }, history),
  [second, third, fifth, first, fourth],
);
assert.equal(directionHistoryValues(history, second, false).previous, "0 只");
assert.equal(directionHistoryValues(history, first, false).seven, "≥27 家次");
assert.equal(directionHistoryValues(history, fourth, false).previous, "待核验");
assert.equal(
  directionHistoryValues(
    history,
    makeBoard(first.instrument_id, "other"),
    false,
  ).previous,
  "待核验",
);
assert.equal(directionHistoryValues(null, second, true).previous, "读取中");

const evidence = renderToStaticMarkup(
  createElement(DirectionHistoryEvidence, {
    board: first,
    history,
    pending: false,
  }),
);
assert.match(evidence, /1\/7 日已核验/);
assert.match(evidence, /2026-11-05<\/time><strong>待核验/);
assert.match(evidence, /2026-11-06<\/time><strong>≥27 只/);
assert.match(evidence, /名单采集 2026-10-30/);
assert.match(evidence, /收盘发布 2026-11-06 17:01:48/);
assert.match(evidence, /名单部分留存/);

console.log(
  "Intraday direction history binding, evidence and sorting checks passed",
);
