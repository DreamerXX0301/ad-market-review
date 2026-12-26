import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";

test("公开部署保留数据中心和常规行情，隐藏数据源与本机个股热榜", async () => {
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
  assert.equal(local[local.indexOf("gainers") + 1], "stock-popularity");
  const publicPages = local.filter(
    (id) => !["sources", "stock-popularity"].includes(id),
  );
  assert.deepEqual(await pages("1", false), publicPages);
  assert.deepEqual(await pages("", true), publicPages);
});

test("公开数据中心和 AI 对话不依赖被禁止访问的配置分包", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const result = await build({
    root,
    logLevel: "silent",
    build: { write: false, minify: false },
  });
  const chunks = new Map(
    result.output
      .filter((item) => item.type === "chunk")
      .map((item) => [item.fileName, item]),
  );
  const privateAsset =
    /^assets\/(?:Sources|DeskSources|DeskProviders|AIProviderSettings|StockPopularity)-/;
  assert.ok(Array.from(chunks.keys()).some((name) => privateAsset.test(name)));
  const seen = new Set();
  function visit(name) {
    if (seen.has(name)) return;
    seen.add(name);
    const chunk = chunks.get(name);
    assert.ok(chunk, name);
    assert.doesNotMatch(name, privateAsset);
    for (const css of chunk.viteMetadata?.importedCss || [])
      assert.doesNotMatch(css, privateAsset);
    for (const module of Object.keys(chunk.modules)) {
      assert.doesNotMatch(
        module,
        /\/(Sources|DeskSources|DeskProviders|AIProviderSettings|StockPopularity)\.tsx$/,
      );
    }
    chunk.imports.forEach(visit);
  }
  for (const module of ["DataCenter.tsx", "AIHub.tsx"]) {
    const entry = Array.from(chunks.values()).find((item) =>
      Object.keys(item.modules).some((id) => id.endsWith("/" + module)),
    );
    assert.ok(entry, module);
    visit(entry.fileName);
  }
});
