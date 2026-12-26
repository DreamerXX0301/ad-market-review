import { readFileSync } from "node:fs";
import ts from "typescript";

// Keep effect dependencies and cleanup across simulated, offline view changes.
export function stockHookHarness(file, api, deps = {}) {
  const slots = [];
  const timers = new Map();
  const listeners = new Map();
  let index = 0;
  let tick = 0;
  const document = {
    hidden: false,
    addEventListener: (key, fn) => listeners.set(key, fn),
    removeEventListener: (key) => listeners.delete(key),
  };
  const window = {
    setTimeout(fn, ms) {
      timers.set(++tick, { fn, ms });
      return tick;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in slots))
        slots[i] = typeof initial === "function" ? initial() : initial;
      return [
        slots[i],
        (next) => {
          slots[i] = typeof next === "function" ? next(slots[i]) : next;
        },
      ];
    },
    useRef(initial) {
      const i = index++;
      return (slots[i] ??= { current: initial });
    },
    useEffect(fn, deps) {
      const i = index++;
      const prev = slots[i];
      if (prev && deps && deps.every((d, n) => Object.is(d, prev.deps[n])))
        return;
      prev?.cleanup?.();
      slots[i] = { deps, cleanup: fn() };
    },
  };
  const modules = {
    react,
    "../../lib/api": { api, usePageActive: () => true },
    "../../lib/deployment": { hosted: false },
    ...deps,
  };
  const hooks = {};
  const js = ts.transpileModule(
    readFileSync(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText;
  Function(
    "exports",
    "require",
    "window",
    "document",
    js,
  )(hooks, (name) => modules[name], window, document);
  return {
    ...hooks,
    timers,
    render(fn) {
      index = 0;
      return fn();
    },
    hide(value) {
      document.hidden = value;
      listeners.get("visibilitychange")?.();
    },
    async advance() {
      const ready = [...timers.values()];
      timers.clear();
      for (const job of ready) await job.fn();
      await Promise.resolve();
    },
    close() {
      for (const slot of slots) slot?.cleanup?.();
    },
  };
}
