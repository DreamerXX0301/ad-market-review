import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";

const result = await build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    ssr: new URL("./coreManualApi.ts", import.meta.url).pathname,
  },
});
const { code } = result.output.find(
  (item) => item.type === "chunk" && item.isEntry,
);
const { groupFirstPositive, groupSelectionKey, latestManualSlot, manualTime } =
  await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );

test("首见档按原档股票归属核验，忽略缺档与尚未完成的采样", () => {
  const archive = (slot, status, group_ids, change_pct) => ({
    slot,
    status,
    items: [{ instrument_id: "000001.SZ", group_ids, change_pct }],
  });
  const session = {
    slots: [
      archive("09:50", "pending", ["new"], 4),
      archive("09:45", "partial", ["new"], 2),
      archive("09:40", "missed", ["new"], null),
      archive("09:35", "succeeded", ["old", "second"], 1),
      archive("09:30", "succeeded", ["old"], 0),
    ],
  };
  const instrument = "000001.SZ";
  const first = (group) => groupFirstPositive(session, group).get(instrument);
  assert.equal(first({ kind: "all" }), "09:35");
  assert.equal(first({ kind: "group", id: "old" }), "09:35");
  assert.equal(first({ kind: "group", id: "second" }), "09:35");
  assert.equal(first({ kind: "group", id: "new" }), "09:45");
  assert.equal(first({ kind: "ungrouped" }), undefined);
  assert.notEqual(
    groupSelectionKey({ kind: "all" }),
    groupSelectionKey({ kind: "group", id: "all" }),
  );
});

test("最新采集状态跳过未到期和未授权档，时点使用上海时间", () => {
  assert.deepEqual(
    latestManualSlot([
      { slot: "09:30", status: "succeeded" },
      { slot: "09:35", status: "running" },
      { slot: "09:40", status: "pending" },
      { slot: "09:45", status: "disabled" },
    ]),
    { slot: "09:35", status: "running" },
  );
  assert.equal(manualTime("2026-12-03T01:35:00Z"), "09:35");
  assert.equal(manualTime("2026-12-03T09:35:00+08:00"), "09:35");
  assert.equal(manualTime(null), "");
});
