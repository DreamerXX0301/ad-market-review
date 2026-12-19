import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Render both real data centers before any status response. Keep the deployment
// detector intact, including the legacy gateway's script marker.
async function buildCenter(preview) {
  const bundle = await build({
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    configFile: false,
    envFile: false,
    logLevel: "silent",
    define: {
      "import.meta.env.VITE_READONLY_PREVIEW":
        preview === "readonly" ? '"1"' : '"0"',
      "import.meta.env.VITE_DESK_PREVIEW": preview === "desk" ? '"1"' : '"0"',
    },
    build: {
      write: false,
      ssr: fileURLToPath(new URL("./DataCenter.tsx", import.meta.url)),
      minify: false,
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
  const code = bundle.output
    .find((chunk) => chunk.isEntry)
    .code.replace(
      /(^import|\bfrom) "([^".][^"]*)"/gm,
      (_, prefix, id) => prefix + " " + JSON.stringify(import.meta.resolve(id)),
    );
  return async (layout, deployment) => {
    const dataset = { layout, hosted: deployment === "hosted" ? "1" : "0" };
    const boot = `const document = {documentElement:{dataset:${JSON.stringify(dataset)}},
      querySelector: q => ${deployment === "gateway"} && q.includes("/__admr_hosted/entry-")};
      const fetch = () => { throw new Error("unexpected request during render") };\n`;
    const { default: DataCenter } = await import(
      "data:text/javascript;base64," +
        Buffer.from(boot + code).toString("base64")
    );
    const html = renderToStaticMarkup(
      createElement(DataCenter, { noonHref: "#noon" }),
    );
    const entry = html.match(
      /<section\b[^>]*aria-label="数据源与 AI 模型"[^>]*>([\s\S]*?)<\/section>/,
    )?.[1];
    assert.ok(entry, "数据中心首屏缺少数据源与 AI 模型入口或说明");
    assert.match(entry, /数据源与 AI 模型/);
    assert.match(entry, /数据 → 数据源[\s\S]*行情数据源[\s\S]*AI 模型/);
    if (layout === "desk") {
      const tools = html.match(
        /data-desk-section="管理工具"([\s\S]*?)<\/section>/,
      )?.[1];
      assert.ok(tools);
      assert.deepEqual(
        [...tools.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(
          ([, body]) => body.replace(/<[^>]+>/g, ""),
        ),
        [
          "自动计划",
          "首次初始化",
          "盘后增量",
          "独立补齐",
          "缺口诊断",
          "上市身份",
          "任务历史",
        ],
      );
    }
    if (deployment === "local") {
      assert.match(
        entry,
        /<a\b[^>]*href="#sources"[^>]*>[\s\S]*数据源与 AI 模型[\s\S]*<\/a>/,
      );
      const hint = entry.match(/aria-describedby="([^"]+)"/)?.[1];
      assert.ok(hint && entry.includes(`id="${hint}"`));
      assert.match(entry, /页首切换/);
      assert.doesNotMatch(entry, /不开放|只读预览|托管站点/);
    } else {
      assert.doesNotMatch(html, /#sources|type="password"/);
      assert.doesNotMatch(
        entry,
        /<(?:a|button|input|form|select)\b|tabindex=|role="(?:button|link)"/i,
      );
      assert.match(entry, /管理员.*本机完整版/);
      if (preview === "readonly") assert.match(entry, /只读预览/);
      else {
        assert.match(entry, /托管站点/);
        assert.doesNotMatch(entry, /只读/);
      }
    }
  };
}

for (const preview of ["normal", "readonly", "desk"]) {
  test(`数据中心随部署标记显示入口或说明，预览标签不改变权限（${preview}）`, async (t) => {
    const render = await buildCenter(preview);
    for (const layout of ["desk", "classic"])
      for (const deployment of ["local", "hosted", "gateway"])
        await t.test(`${layout} / ${deployment}`, () =>
          render(layout, deployment),
        );
  });
}
