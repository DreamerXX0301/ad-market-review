import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";

test("公开部署保留数据中心和行情，只从导航中移除数据源", async () => {
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)),
    configFile: false,
    logLevel: "silent",
    build: {
      lib: {
        entry: fileURLToPath(
          new URL("../features/desk/navigation.ts", import.meta.url),
        ),
        formats: ["es"],
      },
      write: false,
      minify: false,
    },
  });
  const code = result[0].output[0].code;
  async function pages(mode, gateway) {
    const env = `const document = {documentElement:{dataset:{hosted:"${mode}"}},querySelector: (q) => ${gateway} && q.includes("/__admr_hosted/entry-")};\n`;
    const { groups } = await import(
      "data:text/javascript;base64," +
        Buffer.from(env + code).toString("base64")
    );
    return groups.flatMap((group) => group.ids);
  }
  const local = await pages("0", false);
  assert.ok(local.includes("sources"));
  assert.ok(local.includes("data"));
  const publicPages = local.filter((id) => id !== "sources");
  assert.deepEqual(await pages("1", false), publicPages);
  assert.deepEqual(await pages("", true), publicPages);
});
