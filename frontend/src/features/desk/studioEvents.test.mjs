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
const { studioEvents, boardCaption, boardLabels } = await import(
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

test("周期内回封归入涨停总数，短标签分列板型，跌停独立标在下方", () => {
  const rows = [
    { side: "up", name: "收盘涨停" },
    { side: "up", name: "收盘涨停 · 回封" },
    { side: "broken", name: "收盘炸板" },
    { side: "down", name: "收盘跌停" },
  ];
  for (const [period, prefix] of [
    ["W", "周内"],
    ["M", "月内"],
  ]) {
    const [up, down] = boardLabels({}, rows, period);
    assert(up.high && !down.high);
    assert.equal(up.text, prefix + "2日涨停·1日炸板（含1日回封）");
    assert.equal(up.short, prefix + "1日涨停·1日回封·1日炸板");
    assert.equal(up.tiny, prefix + "1涨1封1炸");
    assert.equal(up.symbol, "mixed");
    assert.equal(down.text, prefix + "1日跌停");
    assert.equal(down.symbol, "down");
  }
});

test("单日板型的短名保留方向，参考价和临时快照不能变成核验跌停", () => {
  for (const [side, name, short, symbol] of [
    ["up", "收盘涨停", "涨停", "up"],
    ["down", "收盘跌停", "跌停", "down"],
    ["up", "一字涨停 · 收盘涨停", "一字涨停", "one-price"],
    ["down", "一字跌停 · 收盘跌停", "一字跌停", "one-price"],
    ["up", "地天板 · 收盘涨停", "地天板", "reversal"],
    ["up", "收盘涨停 · 回封", "回封", "resealed"],
    ["broken", "收盘炸板", "炸板", "broken"],
  ]) {
    const [mark] = boardLabels({}, [{ side, name }], "D");
    assert.equal(mark.text, name);
    assert.equal(mark.short, short);
    assert.equal(mark.symbol, symbol);
    assert.equal(mark.high, side !== "down");
  }
  const bar = {
    limit_down_price_reference: {
      price: 9,
      rate_pct: 10,
      previous_raw_close: 10,
    },
  };
  const [ref] = boardLabels(bar, [], "D");
  assert.equal(ref.symbol, "reference");
  assert.match(ref.text, /参考价/);
  assert.equal(ref.short, "跌?");
  assert.deepEqual(
    boardLabels({ ...bar, noon_provisional: true }, [], "D"),
    [],
  );
  assert.deepEqual(boardLabels(bar, [], "W"), []);
});

test("only confirmed same-stock daily source text appears on the matching event day", () => {
  const instrument = "002580.SZ";
  const day = "2026-11-03";
  const reason = {
    source: "fuyao",
    trade_date: day,
    instrument_id: instrument,
    text: "储能+液冷",
  };
  const verified = {
    date: day,
    kind: "limit_up",
    basis: "verified-source-close-pool",
    sources: ["fuyao", "eastmoney-public"],
    source_reason: reason,
  };
  const event = (item, period = "D", date = day) =>
    studioEvents([{ date, limit_events: [item] }], period, instrument).get(
      date,
    )[0];
  for (const [period, date] of [
    ["D", day],
    ["W", "2026-11-06"],
    ["M", "2026-11-30"],
  ]) {
    const displayed = event(verified, period, date);
    assert.equal(displayed.sourceReason, reason.text);
    assert.equal(displayed.sourceDay, day);
    assert.match(displayed.detail, /扶摇当日归因/);
  }
  for (const change of [
    { instrument_id: "600410.SH" },
    { trade_date: "2026-11-04" },
    { source: "unknown" },
    { text: " " },
    { text: "a".repeat(2001) },
  ]) {
    const row = event({ ...verified, source_reason: { ...reason, ...change } });
    assert.equal(row.sourceReason, undefined);
    assert.match(row.detail, /暂无可核验/);
  }
  assert.equal(
    event({ ...verified, kind: "limit_down" }).sourceReason,
    undefined,
  );
  assert.equal(event({ ...verified, sources: [] }).sourceReason, undefined);
});
