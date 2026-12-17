// Exercise the browser-facing handlers with the real requestKey in isolated
// contexts, without changing Node's Web Crypto or issuing any requests.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

async function load(file, mocks = {}, browser = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  Object.assign(browser, {
    exports,
    require: (id) => mocks[id],
    URLSearchParams,
  });
  runInNewContext(outputText, browser, { filename: file });
  return exports;
}

const browser = {};
const api = await load(
  "../../lib/api.ts",
  {
    react: { createContext: () => null },
    "../components/incrementSession": {},
  },
  browser,
);
const uuid = "12345678-abcd-4abc-9abc-123456789012";
let nativeCalls = 0;
browser.crypto = {
  randomUUID() {
    assert.equal(this, browser.crypto);
    nativeCalls++;
    return uuid;
  },
  getRandomValues: () => assert.fail("native UUID takes precedence"),
};
assert.equal(api.requestKey(), uuid);
assert.equal(nativeCalls, 1);

// The first and last vectors also verify masking of *all* reserved bits.
const vectors = [
  [new Uint8Array(16), "00000000-0000-4000-8000-000000000000"],
  [
    Uint8Array.from({ length: 16 }, (_, i) => i),
    "00010203-0405-4607-8809-0a0b0c0d0e0f",
  ],
  [new Uint8Array(16).fill(255), "ffffffff-ffff-4fff-bfff-ffffffffffff"],
];
for (const [bytes, expected] of vectors) {
  browser.crypto = {
    getRandomValues(buffer) {
      assert.equal(this, browser.crypto);
      assert.equal(buffer.byteLength, 16);
      buffer.set(bytes);
      return buffer;
    },
  };
  assert.equal(api.requestKey(), expected);
}
const denied = () => {
  throw new Error("private platform details");
};
const unavailable = /无法生成安全随机标识/;
for (const source of [
  undefined,
  {},
  { getRandomValues: denied },
  { randomUUID: denied },
]) {
  browser.crypto = source;
  assert.throws(api.requestKey, (error) => {
    assert.match(error.message, unavailable);
    assert.doesNotMatch(error.message, /private platform details/);
    return true;
  });
}

let reads = 0;
const { readAttachmentFiles } = await load(
  "./aiAttachments.ts",
  { "../../lib/api": api },
  {
    FileReader: class {
      constructor() {
        reads++;
      }
    },
  },
);
let calls = 0;
browser.crypto = {
  getRandomValues: (buffer) => (++calls === 1 ? buffer.fill(1) : denied()),
};
const file = { name: "synthetic.txt", size: 4 };
await assert.rejects(
  readAttachmentFiles([file, file], [], { capabilities: { text_files: true } }),
  unavailable,
);
assert.equal(reads, 0, "check the entire batch before reading the first file");

const notices = [];
const identifiers = await load("./useAIIdentifier.ts", {
  "../../lib/api": api,
  "../../components/UI": {
    useToast: () => (message, kind) => notices.push({ message, kind }),
  },
});
const navigation = await load("./aiNavigation.ts");
const location = { hash: "#ai" };
const window = {
  location,
  history: { replaceState: (_, __, url) => (location.hash = url) },
};
const hooks = [];
let cursor;
const react = {
  useRef: (current) => (hooks[cursor++] ??= { current }),
  useLayoutEffect: (run) => run(),
  useState(value) {
    const i = cursor++;
    if (!(i in hooks)) hooks[i] = value;
    return [
      hooks[i],
      (next) => (hooks[i] = typeof next === "function" ? next(hooks[i]) : next),
    ];
  },
};
const { useQuestions } = await load(
  "../desk/aiQuestions.ts",
  {
    react,
    "../ai/aiNavigation": navigation,
    "../ai/useAIIdentifier": identifiers,
  },
  { window },
);
let launch = navigation.readAILaunch(location.hash);
function render() {
  cursor = 0;
  return useQuestions(launch, (next) => (launch = next));
}

const draft = {
  text: "合成问题",
  context: { kind: "market", marketStage: "noon", asOf: "2026-11-09" },
};
browser.crypto = { getRandomValues: (buffer) => buffer.fill(++calls) };
assert.equal(render().store(draft), true);
assert.equal(render().store(draft), true);
assert.equal(render().saved.length, 1);
const saved = render().saved[0];
render().open();
const fresh = launch.launchId;
render().open(saved);
assert.equal(render().initial, draft.text);
assert.equal(launch.marketStage, "noon");
assert.equal(new Set([saved.id, fresh, launch.launchId]).size, 3);
for (const id of [saved.id, fresh, launch.launchId])
  assert.match(
    id,
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
  );
assert.equal(notices.length, 0);

const prior = location.hash;
const unsaved = { ...draft, text: "保留未发送问题" };
render().current.current = {
  draft: unsaved,
  hash: prior,
  files: 1,
  busy: false,
};
render().open();
assert.ok(render().pending);
browser.crypto = undefined;
render().resolve("store");
assert.equal(render().pending.draft, unsaved);
assert.equal(render().pending.files, 1);
assert.equal(location.hash, prior);
render().resolve("cancel");
assert.equal(render().store(unsaved), false);
render().open(saved);
assert.equal(render().pending, null);
assert.equal(render().saved.length, 1);
assert.equal(location.hash, prior);
assert.equal(notices.length, 3);
for (const { message, kind } of notices) {
  assert.equal(kind, "error");
  assert.match(message, unavailable);
}
console.log(
  "AI secure UUID, draft navigation, guarded save and attachment failure checks passed",
);
