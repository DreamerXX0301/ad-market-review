import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const encoded = (value) =>
  "data:text/javascript;base64," + Buffer.from(value).toString("base64");
const helperSource = await fs.readFile(
  new URL("./lineAlertNotification.ts", import.meta.url),
  "utf8",
);
const helperUrl = encoded(
  ts.transpileModule(helperSource, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  }).outputText,
);
const { currentLineAlertSummary } = await import(helperUrl);
assert.equal(currentLineAlertSummary(null, "2026-10-28"), null);
assert.equal(currentLineAlertSummary({ business_date: null, total: 0 }), null);
assert.equal(
  currentLineAlertSummary(
    { business_date: "2026-10-27", total: 5 },
    "2026-10-28",
  ),
  null,
);
assert.equal(
  currentLineAlertSummary({ business_date: "2026-10-28", total: -1 }),
  null,
);
assert.equal(
  currentLineAlertSummary({ business_date: "2026-10-28", total: NaN }),
  null,
);
assert.equal(
  currentLineAlertSummary(
    { business_date: "2026-10-28", total: 0 },
    "2026-10-28",
  )?.total,
  0,
);
assert.equal(
  currentLineAlertSummary(
    { business_date: "2026-10-28", total: 3 },
    "2026-10-27",
  )?.total,
  3,
);
