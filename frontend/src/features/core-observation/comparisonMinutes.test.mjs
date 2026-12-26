import { test } from "node:test";
import assert from "node:assert/strict";
import { loadStudio, render } from "../desk/studioTestUtils.mjs";

const { strengthWindow, fiveMinuteRows } = await loadStudio(
  "../core-observation/pulse/comparisonMinutes.ts",
);
const { aligned, readout } = await loadStudio(
  "../core-observation/pulse/comparisonGrid.ts",
);
const { MinuteReplay } = await loadStudio("./MinuteReplay.tsx");
const { clockSlots, PRICE_TREND, NATIVE_ONE } = await loadStudio(
  "./stockTapeModel.ts",
);
const { minuteWindow } = await loadStudio("./minuteSeries.ts");
const day = "2026-12-25";

function series(kind, gaps = []) {
  const step = kind === "m5" ? 5 : 1;
  const slots = clockSlots(step);
  const line = kind === "trend" || kind === "live";
  const provider =
    kind === "trend" ? "腾讯证券" : kind === "live" ? "东方财富" : "新浪财经";
  if (line) slots.unshift("09:30");
  const points = slots
    .filter((t) => !gaps.includes(t))
    .map((time, i) => {
      const price = i === 51 ? 10.55 : 10.1;
      return {
        time,
        price,
        p: 100 * (price / 10 - 1),
        ...(line ? {} : { open: 10.2 }),
        ...(kind === "trend" ? {} : { low: 10, high: 10.6 }),
        volume: i === 51 ? 4000 : 2000,
        amount: i === 51 ? 42_000 : 20_200,
      };
    });
  if (kind === "live") {
    return {
      provider,
      points: points.slice(0, 4),
      step,
      request: { minute: "09:33" },
    };
  }
  return {
    provider,
    points,
    step,
    receipt: {
      source: provider,
      previous_close: 10,
      date: day,
      volume_delta: 10,
      amount_delta: -1.25,
      line_only: line,
      ohlc_match: !line,
      sha256: "b".repeat(64),
      ...(line
        ? { format: PRICE_TREND }
        : kind === "m1"
          ? { format: NATIVE_ONE, missing_times: gaps }
          : {}),
    },
  };
}

const stock = (tape, id = "a") => ({
  id,
  tape,
  base: 10,
  samples: [],
  snapshots: [],
});
const close = (tape) => strengthWindow(stock(tape), day, "close", false);
const plot = (data, cutoff = null) =>
  render(MinuteReplay, {
    windowData: data,
    mode: "line",
    settings: { metric: "volume", kd: null, macd: false },
    cutoff,
    seek: () => {},
  });

test("same-day single-stock quote, average and bars match the full chart throughout the day", () => {
  for (const tape of [series("trend"), series("m1", ["14:58", "14:59"])]) {
    const data = close(tape).data;
    const full = minuteWindow(
      { as_of: day, minute_dates: [day] },
      "line",
      day,
      1,
      data.sessions,
    );
    assert.deepEqual(data.rows, full.rows);
    const at = data.rows.find((r) => r.time === "10:21");
    assert.equal(at.mean, at.totalAmount / at.traded);
    assert.equal(at.reference, 10);
    assert.equal(data.rows.at(-1).close, 10.1);
    assert.equal(data.rows.at(-1).time, "15:00");
    const html = plot(data);
    assert.match(html, /class="minute-graph"/);
    assert.match(html, /aria-label="盘中回放"/);
    assert.match(html, /整日较日线/);
    const early = plot(data, day + " 09:40");
    assert.doesNotMatch(early, /整日较日线|10:21/);
    assert.match(early, /09:40/);
  }
});

test("the minute receipt and native five-minute bars stay independently selectable without stitching", () => {
  const a = stock({ ...series("trend"), five: series("m5") });
  const b = stock(series("m1", ["14:58", "14:59"]), "b");
  const raw = aligned([a, b], "tape");
  assert.equal(raw.shared.length, 238);
  assert.equal(readout(raw, "14:59").rank.length, 0);
  const sparse = close(b.tape).data.rows;
  assert.equal(sparse.at(-1).gapBefore, true);
  assert.equal(sparse.at(-1).slot, 239);
  const [one, absent] = fiveMinuteRows([a, b]);
  assert.equal(a.tape.points.length, 241);
  assert.equal(one.tape.points.length, 48);
  assert.equal(absent.tape.points.length, 0);
  assert.equal(close(absent.tape), null);
  const early = plot(close(one.tape).data, day + " 09:31");
  assert.match(early, /首个分时点在.*09:35/);
  assert.doesNotMatch(early, /整日较日线|class="minute-graph"/);
  assert.equal(close(one.tape).data.rows[0].time, "09:35");
  assert.deepEqual(fiveMinuteRows([one])[0].tape, one.tape);
});

test("only precision differences within the backend tolerance retain the exact chart reference", () => {
  const tape = series("trend");
  tape.receipt.previous_close = 10.00001;
  assert.equal(close(tape).data.rows[0].reference, 10.00001);
  tape.receipt.previous_close = 10.001;
  assert.equal(close(tape), null);
});

test("wrong date, basis, proof, data shape and fixed intraday contexts cannot load a closing trace", () => {
  const tape = series("trend");
  for (const change of [
    { date: "2026-12-24" },
    { previous_close: 9.7 },
    { sha256: "" },
    { source: "新浪财经" },
    { ohlc_match: true },
    { line_only: false },
    { amount_delta: null },
  ])
    assert.equal(
      close({ ...tape, receipt: { ...tape.receipt, ...change } }),
      null,
    );
  assert.equal(close({ ...tape, points: tape.points.slice(1) }), null);
  assert.equal(strengthWindow(stock(tape), day, "1430", false), null);
  assert.equal(strengthWindow(stock(tape), day, "1430", true), null);
  const malformed = series("m1", ["14:58"]);
  malformed.receipt.missing_times = ["14:59"];
  assert.equal(close(malformed), null);
  const invalid = series("trend");
  invalid.points[0].volume = null;
  assert.equal(close(invalid), null);
});

test("live tape uses only the verified prefix and comparable previous close", () => {
  const tape = series("live");
  const live = () => strengthWindow(stock(tape), day, "0935", true);
  assert.equal(live().kind, "live");
  assert.equal(live().rows.length, 4);
  assert.equal(live().rows[0].reference, 10);
  assert.equal(live().rows.at(-1).time, "09:33");
  assert.equal(close(tape), null);
  tape.request.minute = "09:32";
  assert.equal(live(), null);
  tape.request.minute = "09:35";
  tape.points.splice(1, 1);
  assert.equal(live(), null);
});
