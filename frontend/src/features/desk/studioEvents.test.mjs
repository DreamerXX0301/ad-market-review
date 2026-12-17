import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = (fileName) =>
  ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
const moduleURL = (js) =>
  "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const backendMarkers = load("../../components/CandleLimitEvents.tsx").replace(
  /from ["']react\/jsx-runtime["']/g,
  "from " + JSON.stringify(import.meta.resolve("react/jsx-runtime")),
);
const { studioEvents, boardCaption } = await import(
  moduleURL(
    load("./studioEvents.ts").replace(
      "../../components/CandleLimitEvents",
      moduleURL(backendMarkers),
    ),
  )
);

test("weekly and monthly events retain the verified daily evidence and locate the parent bar", () => {
  const date = "2026-12-11";
  const limit = {
    date: "2026-12-08",
    kind: "limit_up",
    bar_date: date,
    basis: "verified-source-close-pool",
  };
  const bar = {
    date,
    limit_events: [
      limit,
      limit,
      { ...limit, kind: "limit_down", date: "2026-12-09" },
      { ...limit, date: "2026-12-12" },
      { ...limit, date: "2026-12-10", bar_date: "2026-12-12" },
      { ...limit, date: "2026-12-07", basis: "unverified" },
    ],
  };
  for (const period of ["W", "M"]) {
    const rows = studioEvents([bar], period).get(date);
    assert.deepEqual(
      rows.map((x) => [x.date, x.sourceDay, x.side]),
      [
        [date, "2026-12-08", "up"],
        [date, "2026-12-09", "down"],
      ],
    );
  }
  assert.equal(studioEvents([bar], "D").size, 0);
  assert.equal(
    studioEvents(
      [{ date: "2026-02-30", limit_events: [{ ...limit, bar_date: null }] }],
      "M",
    ).size,
    0,
  );
  const daily = { date, limit_events: [{ ...limit, date }] };
  assert.equal(studioEvents([daily], "D").get(date)[0].name, "收盘涨停");
  assert.equal(
    studioEvents([{ ...daily, intraday_provisional: true }], "D").size,
    0,
  );
  assert.equal(
    studioEvents([{ ...daily, noon_provisional: true }], "D").size,
    0,
  );
});

test("aggregate labels count event days without calling a whole week or month a closing limit", () => {
  const date = "2026-01-02";
  const limit = (day) => ({
    date: day,
    kind: "limit_up",
    basis: "verified-source-close-pool",
    bar_date: date,
  });
  const b = {
    date,
    limit_events: [
      limit("2025-12-26"),
      limit("2025-12-31"),
      limit("2025-12-31"),
      limit("2026-01-02"),
      limit("2026-02-30"),
      null,
    ],
  };
  const week = studioEvents([b], "W").get(date);
  const month = studioEvents([b], "M").get(date);
  assert.equal(boardCaption(week, "W"), "周内2日涨停");
  assert.equal(boardCaption(month, "M"), "月内1日涨停");
  assert.equal(boardCaption(month, "D"), "收盘涨停");
  const broken = { side: "broken", name: "收盘炸板" };
  const resealed = { side: "up", name: "收盘涨停 · 回封" };
  assert.equal(boardCaption([resealed, ...month], "M"), "月内2日涨停");
  assert.equal(boardCaption([broken, ...month], "M"), "月内1日涨停·1日炸板");
  assert.equal(boardCaption([resealed], "W"), "周内1日回封");
});
