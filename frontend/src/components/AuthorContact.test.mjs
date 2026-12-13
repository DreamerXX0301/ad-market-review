import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const data = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
async function component() {
  const source = await readFile(
    new URL("./AuthorContact.tsx", import.meta.url),
    "utf8",
  );
  let code = ts
    .transpileModule(source, {
      fileName: "AuthorContact.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replace('import "./AuthorContact.css";', "");
  for (const entry of [
    "react/jsx-runtime",
    "lucide-react",
    "react",
    "react-dom",
  ])
    code = code.replaceAll(
      JSON.stringify(entry),
      JSON.stringify(import.meta.resolve(entry)),
    );
  code = code.replace(
    '"./UI"',
    JSON.stringify(data("export const Modal = null;")),
  );
  return (await import(data(code))).default;
}

test("顶栏按钮有可访问名称，打开前不加载二维码", async () => {
  const Contact = await component();
  for (const iconClass of [
    "desk-icon desk-contact",
    "icon-btn author-contact-trigger",
    undefined,
  ]) {
    const html = renderToStaticMarkup(createElement(Contact, { iconClass }));
    assert.match(html, /aria-label="联系作者"/);
    assert.match(html, /aria-haspopup="dialog"/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /<img|author-wechat/);
    if (iconClass) {
      assert.match(html, /title="联系作者 · 微信二维码"/);
      assert.match(html, /lucide-qr-code/);
    } else assert.match(html, />联系作者</);
  }
});
