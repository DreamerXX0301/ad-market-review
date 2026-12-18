import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// A consumer of an ordinary UI export must not pull the browser portal
// renderer into its SSR entry, even as a side-effect-only import.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "ui-ssr-consumer",
      enforce: "pre",
      load(id) {
        if (id === entry) return 'export { Badge } from "./UI";';
      },
    },
  ],
  build: { ssr: entry, write: false, minify: false },
});
const chunk = bundle.output.find((item) => item.isEntry);
assert.ok(!chunk.imports.includes("react-dom"), chunk.imports.join(", "));
const code = chunk.code.replace(
  /from "([^".][^"]*)"/g,
  (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
);
const { Badge } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
assert.match(
  renderToStaticMarkup(createElement(Badge, null, "普通标记")),
  /普通标记/,
);
console.log("Shared UI renders from an SSR data module without a DOM portal");
