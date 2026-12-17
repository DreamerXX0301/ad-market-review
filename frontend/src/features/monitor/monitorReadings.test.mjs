import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

async function moduleFrom(file) {
  const source = await fs.readFile(new URL(file, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  }).outputText;
  return import(
    "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
  );
}
const { monitorReadings, monitorStockReadings } = await moduleFrom(
  "./monitorReadings.ts",
);
const { groupMonitorEvents } = await moduleFrom("./monitorEventGrouping.ts");
const { orderRows } = await moduleFrom("../desk/tableOrder.ts");
const day = "2026-12-11";
const first = Date.parse(day + "T09:40:05+08:00");
const received = Date.parse(day + "T14:50:05+08:00");
const common = {
  instrument_id: "000001.SZ",
  event_id: "a",
  first_seen_at_ms: first,
  latest_price: 10,
  change_pct: 3,
  today_observed_at_ms: received,
  today_price: 12,
  today_change_pct: 0,
  today_quote_source: "archived_final_sample",
  close: { date: day, price: 13, change_pct: 8 },
};

test("daily rows use observed prices and zero returns independently of the formal close", () => {
  const v = monitorReadings(common, day);
  assert.deepEqual(
    { ...v, move: Math.round(v.move) },
    { first, received, trigger: 10, price: 12, change: 0, move: 20 },
  );
  assert.equal(
    monitorReadings({ ...common, today_change_pct: null }, day).change,
    null,
  );
  assert.equal(monitorReadings({ ...common, today_price: 10 }, day).move, 0);
  assert.equal(
    monitorReadings({ ...common, latest_price: null }, day).move,
    null,
  );
});

test("suspicious samples and cross-day observations stay unknown, even with a published close", () => {
  for (const overrides of [
    { today_observed_at_ms: first - 1 },
    { today_observed_at_ms: null },
    { today_observed_at_ms: received + 86400000 },
    { today_observed_at_ms: Date.parse(day + "T16:00:00Z") },
    { today_quote_reason: "报价已过期" },
    { today_price: 0 },
    { today_price: NaN },
    { today_price: "12" },
    { today_price: Infinity },
  ]) {
    assert.deepEqual(monitorReadings({ ...common, ...overrides }, day), {
      first,
      received: null,
      trigger: 10,
      price: null,
      change: null,
      move: null,
    });
  }
  assert.deepEqual(monitorReadings(common, "2026-12-10"), {
    first: null,
    received: null,
    trigger: null,
    price: null,
    change: null,
    move: null,
  });
});

test("grouped movement follows the most recent matching trigger, records retain their own", () => {
  const next = {
    ...common,
    event_id: "b",
    first_seen_at_ms: first + 600000,
    latest_price: 15,
  };
  const items = [common, next];
  const [group] = groupMonitorEvents(items);
  const v = monitorReadings(group, day);
  assert.equal(v.trigger, 15);
  assert.equal(v.first, next.first_seen_at_ms);
  assert.equal(Math.round(v.move), -20);
  assert.deepEqual(
    group.events.map((event) => Math.round(monitorReadings(event, day).move)),
    [-20, 20],
  );
  const [filtered] = groupMonitorEvents([common]);
  assert.equal(Math.round(monitorReadings(filtered, day).move), 20);
});

test("each monitor column orders raw values in both directions with stable ties and missing rows last", () => {
  const early = monitorReadings(common, day);
  const late = monitorReadings(
    {
      ...common,
      first_seen_at_ms: first + 1,
      today_observed_at_ms: received + 1,
      today_change_pct: 2,
      latest_price: 11,
      today_price: 14,
    },
    day,
  );
  const absent = monitorReadings(common, "2026-12-10");
  const src = Object.freeze([absent, early, late, { ...early }]);
  for (const field of [
    "trigger",
    "price",
    "change",
    "move",
    "first",
    "received",
  ]) {
    const get = (r) => r[field];
    const asc = orderRows(src, get, "asc"),
      desc = orderRows(src, get, "desc");
    assert.deepEqual(asc.map(get), [get(early), get(early), get(late), null]);
    assert.deepEqual(desc.map(get), [get(late), get(early), get(early), null]);
    assert.equal(asc[0], early);
    assert.equal(desc[1], early);
  }
});

test("the roster separates source, receipt, failed attempts and a dated close", () => {
  const sample = {
    ...common,
    state: "no_level",
    last_observed_at_ms: received,
    source_time_ms: received - 1200,
    change_pct: 0,
  };
  assert.deepEqual(monitorStockReadings(sample, day), {
    attempted: received,
    source: received - 1200,
    received,
    price: 10,
    change: 0,
    closePrice: 13,
    closeChange: 8,
  });
  for (const patch of [
    { state: "pending" },
    { state: "unknown" },
    { last_observed_at_ms: received - 86400000 },
    { last_observed_at_ms: null },
    { latest_price: 0 },
    { latest_price: Infinity },
  ]) {
    const v = monitorStockReadings({ ...sample, ...patch }, day);
    assert.equal(v.price, null);
    assert.equal(v.change, null);
    assert.equal(v.received, null);
    assert.equal(v.closePrice, 13);
    assert.equal(v.closeChange, 8);
  }
  const failed = monitorStockReadings({ ...sample, state: "unknown" }, day);
  assert.equal(failed.attempted, received);
  const stale = monitorStockReadings(
    {
      ...sample,
      source_time_ms: received - 86400000,
      close: { date: "2026-12-10", price: 10, change_pct: 0 },
    },
    day,
  );
  assert.equal(stale.closePrice, null);
  assert.equal(stale.closeChange, null);
  assert.equal(stale.source, null);
  assert.equal(stale.price, 10);
  assert.equal(
    monitorStockReadings(
      { ...sample, close: { date: day, price: 12, change_pct: 0 } },
      day,
    ).closeChange,
    0,
  );
});
