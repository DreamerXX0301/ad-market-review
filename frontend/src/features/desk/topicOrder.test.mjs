import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function moduleUrl(path, dependencies = {}) {
  let js = ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    },
  ).outputText;
  for (const [name, url] of Object.entries(dependencies)) {
    js = js.replace(JSON.stringify(name), JSON.stringify(url));
  }
  return "data:text/javascript;base64," + Buffer.from(js).toString("base64");
}

const {
  allMemberHeaders,
  memberHeaders,
  topicHeaders,
  topicMembersPath,
  topicColumns,
  topicLabels,
  sortTopics,
} = await import(
  moduleUrl("./topicData.ts", {
    "../topics/topicMarketPresentation": moduleUrl(
      "../topics/topicMarketPresentation.ts",
    ),
  })
);
const { nextOrder } = await import(moduleUrl("./tableOrder.ts"));

test("all non-action headers address their full-scope server field in both directions", () => {
  assert.deepEqual(
    allMemberHeaders.slice(0, memberHeaders.length),
    memberHeaders,
  );
  assert.deepEqual(
    allMemberHeaders.map(([key]) => key),
    [
      null,
      "name",
      "change_pct",
      "change_30d_pct",
      "return_ytd_pct",
      "limit_up_30d",
      "limit_up_ytd",
      "last_limit_up_date",
      "matched_topics",
      "watchlist",
      "code",
      "board_label",
      "close",
      "amount",
      "turnover_rate",
      "sessions_since_limit_up",
      "industries",
      "topics",
      "events",
    ],
  );
  for (const columns of [memberHeaders, allMemberHeaders]) {
    for (const [i, [key, label]] of columns.entries()) {
      let sort = { key: "change_pct", order: "desc" };
      const seen = new Set();
      for (let j = 0; j < 2; j++) {
        const controls = topicHeaders(columns, sort, (v) => (sort = v));
        const previous = sort;
        assert.equal(controls.heads[i], label);
        assert.equal(!!controls.sortBy[i], key !== null);
        const next = nextOrder(controls.sortControl, i, label);
        controls.sortControl.onChange(i, next.direction);
        if (!key) {
          assert.equal(sort, previous);
          continue;
        }
        const params = new URLSearchParams(
          topicMembersPath(["a", "b"], "any", ["main"], "题材", sort, 0).split(
            "?",
          )[1],
        );
        assert.equal(params.get("sort_by"), key);
        assert.equal(params.get("sort_order"), next.direction);
        assert.equal(params.get("offset"), "0");
        assert.equal(params.get("limit"), "25");
        assert.equal(params.get("query"), "题材");
        assert.deepEqual(params.getAll("topic_ids"), ["a", "b"]);
        seen.add(sort.order);
      }
      if (key) assert.deepEqual([...seen].sort(), ["asc", "desc"]);
    }
  }
});

test("directory range columns keep the correct index and missing counts sort last", () => {
  const rows = [
    { topic_id: "a", name: "甲", member_count: 0 },
    { topic_id: "b", name: "乙", member_count: 2 },
    { topic_id: "c", name: "丙", member_count: null, observed_member_count: 3 },
  ];
  for (const start of ["", "2025-01-02"]) {
    const metrics = topicColumns(start);
    const columns = [
      [null, "选择"],
      ["name", "名称"],
      ...metrics.map(({ key }) => [key, topicLabels[key]]),
      [null, "依据与图表"],
    ];
    for (const { key } of metrics) {
      const market = new Map([
        ["a", { [key]: 0 }],
        ["b", { [key]: 2 }],
      ]);
      for (const order of ["asc", "desc"]) {
        const sort = { key, order };
        const config = topicHeaders(columns, sort, () => {});
        assert.equal(config.heads[config.sortControl.column], topicLabels[key]);
        assert.equal(config.sortBy[0], null);
        assert.equal(config.sortBy.at(-1), null);
        assert.deepEqual(
          sortTopics(rows, sort, market).map((r) => r.topic_id),
          order === "asc" ? ["a", "b", "c"] : ["b", "a", "c"],
        );
      }
    }
  }
});
