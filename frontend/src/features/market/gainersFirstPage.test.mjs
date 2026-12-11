import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const { outputText } = ts.transpileModule(
  await fs.readFile(new URL("./gainersFirstPage.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ES2022 } },
);
const { applyGainersFirstPageScope, sharedGainersFirstPage } = await import(
  "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
);
const rankSort = { key: "change_30d_pct", order: "desc" };

test("reuse exactly the unfiltered positive scopes ordered by original rank", () => {
  for (const count of [100, 200, 300, 500, 1000]) {
    assert.ok(sharedGainersFirstPage(1, count, false, "", rankSort));
  }
  assert.ok(!sharedGainersFirstPage(1, null, false, "", rankSort));
  assert.ok(!sharedGainersFirstPage(1, 300, true, "", rankSort));
  assert.ok(!sharedGainersFirstPage(1, 300, false, "白酒", rankSort));
  assert.ok(!sharedGainersFirstPage(2, 300, false, "", rankSort));
  assert.ok(
    !sharedGainersFirstPage(1, 300, false, "", { ...rankSort, order: "asc" }),
  );
  assert.ok(
    !sharedGainersFirstPage(1, 300, false, "", { ...rankSort, key: "change_pct" }),
  );
});

test("reprojection retains row identity and only recalculates the scope counts", () => {
  for (const ranked of [0, 13, 80, 237, 5520]) {
    const data = {
      date: "2026-12-11",
      snapshot_id: "generation-a",
      items: Array.from({ length: Math.min(25, ranked) }, (_, i) => ({ rank: i + 1 })),
      page_size: 25,
      summary: {
        available_ranked_total: ranked,
        available_unranked_total: 7,
        rank_scope_total: Math.min(100, ranked),
        top_n: 100,
      },
    };
    assert.strictEqual(applyGainersFirstPageScope(data, 100), data);
    for (const topN of [200, 300, 1000, 200]) {
      const next = applyGainersFirstPageScope(data, topN);
      const total = Math.min(ranked, topN);
      assert.equal(next.total, total);
      assert.equal(next.pages, Math.max(1, Math.ceil(total / 25)));
      assert.equal(next.date, data.date);
      assert.equal(next.snapshot_id, data.snapshot_id);
      assert.equal(next.summary.top_n, topN);
      assert.equal(next.summary.rank_scope_total, total);
      assert.equal(next.summary.available_unranked_total, 7);
      assert.strictEqual(next.items, data.items);
      assert.equal(data.summary.top_n, 100);
    }
  }
  assert.equal(applyGainersFirstPageScope(null, 200), null);
});
