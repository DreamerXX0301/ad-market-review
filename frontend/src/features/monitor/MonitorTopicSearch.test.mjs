import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { instrumentSearchLayout } from "../../components/instrumentSearchLayout.ts";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = encode(`
let cells=[],cursor=0,pending=[];
export function begin(){cursor=0;pending=[];}
export function flush(){for(const fn of pending)fn();pending=[];}
export function reset(){for(const cell of cells)cell?.cleanup?.();cells=[];pending=[];}
export function useState(initial){const i=cursor++;if(!(i in cells))cells[i]=typeof initial==='function'?initial():initial;return[cells[i],value=>{cells[i]=typeof value==='function'?value(cells[i]):value;}];}
export function useRef(initial){const i=cursor++;return cells[i]||(cells[i]={current:initial});}
export function useId(){const i=cursor++;return cells[i]||(cells[i]='topic-test-'+i);}
export function useMemo(fn){return fn();}
export function useEffect(fn,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))pending.push(()=>{old?.cleanup?.();cells[i]={deps,cleanup:fn()};});}
export const useLayoutEffect=useEffect;
`);
const runtime = import.meta.resolve("react/jsx-runtime");
const dependencies = {
  react: hooks,
  "react-dom": encode("export function createPortal(child){return child;}"),
  "react/jsx-runtime": runtime,
  "lucide-react": encode(
    `import{jsx}from ${JSON.stringify(runtime)};const Icon=()=>jsx('i',{});export{Icon as Search,Icon as X};`,
  ),
  "../../lib/fuzzySearch": new URL("../../lib/fuzzySearch.ts", import.meta.url)
    .href,
  "../../components/instrumentSearchLayout": new URL(
    "../../components/instrumentSearchLayout.ts",
    import.meta.url,
  ).href,
};
const source = await fs.readFile(
  new URL("./MonitorTopicSearch.tsx", import.meta.url),
  "utf8",
);
const compiled = ts
  .transpileModule(source, {
    fileName: "MonitorTopicSearch.tsx",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  .outputText.replace(/^import ["'][^"']+\.css["'];?$/gm, "")
  .replace(
    /from (["'])([^"']+)\1/g,
    (_, _quote, path) =>
      "from " + JSON.stringify(dependencies[path] || import.meta.resolve(path)),
  );
const { default: TopicSearch, matchingMonitorTopics } = await import(
  encode(compiled)
);
const { begin, flush, reset } = await import(hooks);

const topics = [
  ...Array.from({ length: 240 }, (_, i) => ({
    topic_id: `sample-${i}`,
    name: `样本分类${i}`,
    kind: "concept",
    count: 500 - i,
  })),
  {
    topic_id: "industry-electricity",
    name: "电网设备",
    kind: "industry",
    count: 8,
  },
  {
    topic_id: "concept-electricity",
    name: "电网设备",
    kind: "concept",
    count: 6,
  },
  { topic_id: "concept-robot", name: "人形机器人", kind: "concept", count: 5 },
  { topic_id: "manual-robot", name: "机器人观察", kind: "custom", count: 4 },
];
const original = structuredClone(topics);
assert.equal(matchingMonitorTopics(topics, "").items.length, 8);
assert.equal(matchingMonitorTopics(topics, "").items[0].topic_id, "sample-0");
assert.equal(matchingMonitorTopics(topics, "").total, 244);
assert.equal(
  matchingMonitorTopics(topics, "rxjqr").items[0].topic_id,
  "concept-robot",
  "search reaches topics after the first 200",
);
assert.equal(matchingMonitorTopics(topics, "dian wang").total, 2);
assert.equal(matchingMonitorTopics(topics, "DW SB").total, 2);
assert.equal(
  matchingMonitorTopics(topics, "电网", "industry").items[0].topic_id,
  "industry-electricity",
);
assert.equal(
  matchingMonitorTopics(topics, "电网", "concept").items[0].topic_id,
  "concept-electricity",
);
assert.equal(matchingMonitorTopics(topics, "机器人", "industry").total, 0);
assert.ok(matchingMonitorTopics(topics, "电网").duplicateNames.has("电网设备"));
assert.equal(
  matchingMonitorTopics([...topics, topics[0]], "").total,
  244,
  "do not sum duplicate IDs into invented stock counts",
);
assert.deepEqual(
  topics,
  original,
  "ranking never mutates the parent topic list",
);
const narrow = instrumentSearchLayout(
  { left: 15, top: 70, bottom: 106, width: 290 },
  { width: 320, height: 568 },
);
assert.ok(narrow.left >= 8 && narrow.left + narrow.width <= 312);
assert.ok(narrow.maxHeight <= 420);
assert.doesNotMatch(source, /<datalist|\blist=|\.slice\(0,\s*200\)/);

const oldWindow = globalThis.window,
  oldDocument = globalThis.document;
const oldPerformance = Object.getOwnPropertyDescriptor(
  globalThis,
  "performance",
);
const windowListeners = new Map(),
  documentListeners = new Map();
let clock = 1000,
  focused = 0,
  scrolled = 0;
const rootTarget = { name: "root" },
  inputTarget = { name: "input" },
  popupTarget = { name: "popup" },
  outsideTarget = { name: "outside" };
const inputElement = {
  focus() {
    focused++;
  },
};
const containerElement = {
  contains: (target) => [rootTarget, inputTarget].includes(target),
  closest: () => null,
  getBoundingClientRect: () => ({ left: 15, top: 70, bottom: 106, width: 290 }),
};
const popupElement = {
  contains: (target) => target === popupTarget,
  querySelectorAll: () =>
    Array.from({ length: 8 }, () => ({
      scrollIntoView() {
        scrolled++;
      },
    })),
};
globalThis.window = {
  innerWidth: 320,
  innerHeight: 568,
  addEventListener: (name, fn) => windowListeners.set(name, fn),
  removeEventListener: (name, fn) => {
    if (windowListeners.get(name) === fn) windowListeners.delete(name);
  },
};
globalThis.document = {
  body: {},
  addEventListener: (name, fn) => documentListeners.set(name, fn),
  removeEventListener: (name, fn) => {
    if (documentListeners.get(name) === fn) documentListeners.delete(name);
  },
};
Object.defineProperty(globalThis, "performance", {
  configurable: true,
  value: { now: () => clock },
});
const chosen = [],
  queries = [];
let value = "";
const props = {
  get value() {
    return value;
  },
  topics,
  onChoose: (topic) => chosen.push(topic),
  onQueryChange: (query) => {
    queries.push(query);
    value = query;
  },
};
function nodes(tree, predicate) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree))
    return tree.flatMap((item) => nodes(item, predicate));
  return [
    ...(predicate(tree) ? [tree] : []),
    ...nodes(tree.props?.children, predicate),
  ];
}
function find(tree, predicate) {
  return nodes(tree, predicate)[0];
}
function render() {
  let tree;
  for (let i = 0; i < 2; i++) {
    begin();
    tree = TopicSearch(props);
    for (const node of nodes(tree, (node) => node.props?.ref)) {
      node.props.ref.current =
        node.type === "input"
          ? inputElement
          : node.props.className === "monitor-topic-popup"
            ? popupElement
            : containerElement;
    }
    flush();
  }
  return tree;
}
const inputOf = (tree) => find(tree, (node) => node.type === "input");
const optionsOf = (tree) =>
  nodes(tree, (node) => node.props?.role === "option");
function key(tree, value, extra = {}) {
  const event = {
    key: value,
    keyCode: 0,
    nativeEvent: {},
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {},
    ...extra,
  };
  inputOf(tree).props.onKeyDown(event);
  return event;
}
try {
  let tree = render();
  assert.equal(inputOf(tree).props.type, "search");
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  inputOf(tree).props.onFocus();
  tree = render();
  assert.equal(optionsOf(tree).length, 8);
  const popup = find(
    tree,
    (node) => node.props.className === "monitor-topic-popup",
  );
  assert.ok(popup.props.style.width <= 304);
  assert.match(renderToStaticMarkup(tree), /常用行业与概念|展示前 8 \/ 244/);
  assert.match(renderToStaticMarkup(tree), /当前已加载的去重股票/);
  key(tree, "ArrowDown");
  tree = render();
  assert.equal(
    inputOf(tree).props["aria-activedescendant"],
    optionsOf(tree)[0].props.id,
  );
  key(tree, "Enter");
  tree = render();
  assert.equal(chosen.at(-1).topic_id, "sample-0");
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  assert.ok(focused > 0 && scrolled > 0);

  inputOf(tree).props.onChange({ target: { value: "电网" } });
  tree = render();
  assert.equal(inputOf(tree).props.value, "电网");
  assert.equal(optionsOf(tree).length, 2);
  assert.match(renderToStaticMarkup(tree), /industry-electricity/);
  assert.match(renderToStaticMarkup(tree), /concept-electricity/);
  optionsOf(tree)[1].props.onClick();
  tree = render();
  assert.equal(
    chosen.at(-1).topic_id,
    "concept-electricity",
    "same names retain exact identity",
  );

  inputOf(tree).props.onFocus();
  tree = render();
  find(
    tree,
    (node) => node.type === "button" && node.props.children === "行业",
  ).props.onClick();
  tree = render();
  assert.equal(optionsOf(tree).length, 1);
  assert.match(optionsOf(tree)[0].props.title, /行业/);
  key(tree, "ArrowRight", { altKey: true });
  tree = render();
  assert.equal(optionsOf(tree).length, 1);
  assert.match(optionsOf(tree)[0].props.title, /概念/);

  key(tree, "ArrowDown");
  tree = render();
  const beforeIME = chosen.length;
  inputOf(tree).props.onCompositionStart();
  key(tree, "Enter");
  inputOf(tree).props.onCompositionEnd();
  key(tree, "Enter");
  key(tree, "Enter", { nativeEvent: { isComposing: true } });
  key(tree, "Enter", { keyCode: 229 });
  assert.equal(
    chosen.length,
    beforeIME,
    "IME confirmation must not select a topic",
  );
  clock += 200;
  key(tree, "Enter");
  tree = render();
  assert.equal(chosen.length, beforeIME + 1);

  inputOf(tree).props.onChange({ target: { value: "没有这个分类" } });
  tree = render();
  assert.equal(optionsOf(tree).length, 0);
  assert.match(renderToStaticMarkup(tree), /没有匹配的行业或概念/);
  find(
    tree,
    (node) => node.props.children === "清空搜索与分类",
  ).props.onClick();
  tree = render();
  assert.equal(value, "");
  assert.equal(optionsOf(tree).length, 8);
  assert.equal(
    find(
      tree,
      (node) => node.type === "button" && node.props.children === "全部",
    ).props["aria-pressed"],
    true,
  );
  key(tree, "Tab");
  tree = render();
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  assert.equal(documentListeners.size, 0);
  key(tree, "ArrowUp");
  tree = render();
  assert.equal(
    inputOf(tree).props["aria-activedescendant"],
    optionsOf(tree).at(-1).props.id,
  );
  key(tree, "Escape");
  tree = render();
  assert.equal(inputOf(tree).props["aria-expanded"], false);

  inputOf(tree).props.onFocus();
  tree = render();
  documentListeners.get("pointerdown")({ target: popupTarget });
  tree = render();
  assert.equal(
    inputOf(tree).props["aria-expanded"],
    true,
    "inside portal clicks do not dismiss it",
  );
  documentListeners.get("pointerdown")({ target: outsideTarget });
  tree = render();
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  inputOf(tree).props.onFocus();
  tree = render();
  documentListeners.get("focusin")({ target: outsideTarget });
  tree = render();
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  inputOf(tree).props.onFocus();
  tree = render();
  windowListeners.get("keydown")({
    key: "Escape",
    keyCode: 0,
    target: inputTarget,
    preventDefault() {},
    stopPropagation() {},
  });
  tree = render();
  assert.equal(inputOf(tree).props["aria-expanded"], false);
  reset();
  assert.equal(windowListeners.size, 0);
  assert.equal(documentListeners.size, 0);
} finally {
  reset();
  globalThis.window = oldWindow;
  globalThis.document = oldDocument;
  if (oldPerformance)
    Object.defineProperty(globalThis, "performance", oldPerformance);
  else delete globalThis.performance;
}
console.log(
  "monitor topic search: full-scope pinyin search, typed counts, exact IDs, keyboard/IME, dismissal and 320px layout passed",
);
