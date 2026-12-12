import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Load the chart's TSX and its real dependencies in the offline Node tests.
function moduleURL(file) {
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file.pathname,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const resolved = js.replace(/from "([^"]+)"/g, (_, name) => {
    const path = new URL(name + ".ts", file);
    const target = name.startsWith(".")
      ? moduleURL(existsSync(path) ? path : new URL(name + ".tsx", file))
      : import.meta.resolve(name);
    return "from " + JSON.stringify(target);
  });
  return (
    "data:text/javascript;base64," + Buffer.from(resolved).toString("base64")
  );
}
export const loadStudio = (path) =>
  import(moduleURL(new URL(path, import.meta.url)));
export const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
