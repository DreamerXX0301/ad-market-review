import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const code = ts.transpileModule(
  await fs.readFile(
    new URL("./intradayChartNavigation.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { intradayChartSelection, sameDayReviewClose } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const day = "2026-11-05",
  previous = "2026-11-04";
const official = { date:day, slot:"close", snapshot_id:"market-abc", observed_at:day+"T15:00:00+08:00", available_at:day+"T17:00:32+08:00" };
const citation = { date:day, slot:"1430", snapshot_id:"intraday_abc", observed_at:day+"T14:30:29+08:00", available_at:day+"T14:30:30+08:00" };
assert.equal(sameDayReviewClose(citation, official), official);
for (const bad of [
  {date:previous}, {slot:"noon"}, {slot:"close"}, {slot:"auction"},
  {snapshot_id:"noon_abc"}, {snapshot_id:"market-abc"}, {available_at:null},
  {observed_at:day+"T14:30:33+08:00"}, {available_at:day+"T18:00:00+08:00"},
]) assert.equal(sameDayReviewClose({...citation, ...bad}, official), null);
for (const bad of [{slot:"1430"},{date:previous},{snapshot_id:"intraday_abc"},{snapshot_id:""},{available_at:null}])
  assert.equal(sameDayReviewClose(citation, {...official, ...bad}), null);
assert.equal(sameDayReviewClose(citation), null);
assert.equal(sameDayReviewClose({...citation,slot:"noon",snapshot_id:"noon_abc"}, official), official);
for (const slot of ["auction", "open_30m", "noon", "afternoon_30m", "close"]) {
  assert.deepEqual(
    intradayChartSelection(day, [previous, day], previous, {
      slot,
      snapshotId: "intraday_old",
    }),
    { asOf: day },
  );
  assert.deepEqual(
    intradayChartSelection(day, [previous], previous, {
      slot,
      closingDate: day,
      snapshotId: "intraday_old",
    }),
    { asOf: day },
  );
}
assert.deepEqual(
  intradayChartSelection(day, [previous], previous, {
    slot: "noon",
    snapshotId: "noon_original",
  }),
  { asOf: previous, noonSnapshotId: "noon_original" },
);
assert.deepEqual(
  intradayChartSelection(day, [previous], previous, {
    slot: "open_30m",
    snapshotId: "intraday_original",
  }),
  { asOf: previous, intradaySnapshotId: "intraday_original" },
);
assert.deepEqual(
  intradayChartSelection(day, [previous, "2026-11-06"], previous, {
    slot: "auction",
    closingDate: "2026-11-06",
  }),
  { asOf: previous },
);
assert.equal(intradayChartSelection(day, [], day, { slot: "noon" }), null);
assert.equal(
  intradayChartSelection(day, [], "2026-11-06", { slot: "noon" }),
  null,
);
assert.equal(
  intradayChartSelection("2026-02-30", ["2026-02-30"], previous),
  null,
);
assert.equal(intradayChartSelection(day, [], null), null);
assert.deepEqual(
  intradayChartSelection(day, [previous, day], previous, {
    slot: "1000",
    snapshotId: "intraday_original",
    retainObservation: true,
  }),
  {
    asOf: previous,
    intradaySnapshotId: "intraday_original",
    replayPoint: { date: day, time: "10:00" },
  },
);
assert.deepEqual(
  intradayChartSelection(day, [previous, day], previous, {
    slot: "close",
    snapshotId: "market_original",
    retainObservation: true,
  }),
  { asOf: day },
);
for (const slot of [
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
]) {
  const noon = slot === "noon";
  const snapshotId = noon ? "noon_original" : "intraday_original";
  const replay = {
    slot,
    snapshotId,
    retainObservation: true,
    closingDate: day,
  };
  const expected = {
    asOf: previous,
    replayPoint: {
      date: day,
      time: noon ? "午评" : slot.slice(0, 2) + ":" + slot.slice(2),
    },
    [noon ? "noonSnapshotId" : "intradaySnapshotId"]: snapshotId,
  };
  for (const days of [[previous], [previous, day, "2026-11-06"]]) {
    assert.deepEqual(
      intradayChartSelection(day, days, previous, replay),
      expected,
    );
    assert.deepEqual(
      intradayChartSelection(day, days, previous, {
        ...replay,
        closingDate: undefined,
      }),
      expected,
    );
    for (const invalid of [null, "2026-02-30", day, "2026-11-06"]) {
      assert.equal(intradayChartSelection(day, days, invalid, replay), null);
    }
    for (const invalid of [
      undefined,
      "",
      noon ? "intraday_wrong" : "noon_wrong",
    ]) {
      assert.equal(
        intradayChartSelection(day, days, previous, {
          ...replay,
          snapshotId: invalid,
        }),
        null,
      );
    }
  }
}
assert.deepEqual(
  intradayChartSelection(day, [day], null, {
    slot: "close",
    retainObservation: true,
  }),
  { asOf: day },
);
console.log("普通行情按正式收盘打开，主线盘中回放严格隔离同日收盘，通过");
