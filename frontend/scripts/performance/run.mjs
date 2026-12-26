import { parseArgs } from "node:util";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import {
  version,
  validDay,
  originFor,
  summarize,
  compare,
  missingGates,
  failedReport,
  firstSteps,
  targetNames,
} from "./results.mjs";
import { dates } from "./dates.mjs";
import { routes, actions, complete } from "./catalog.mjs";
import { pageSession } from "./browser.mjs";
import { phase, survey, menu, points } from "./journeys.mjs";

const string = { type: "string" },
  flag = { type: "boolean" };
const { values: args } = parseArgs({
  options: {
    port: string,
    suite: string,
    date: string,
    previous: string,
    entry: string,
    rounds: string,
    seed: string,
    chrome: string,
    out: string,
    baseline: string,
    strict: flag,
    fresh: flag,
    list: flag,
  },
});
const suite = args.suite || "phase";
const origin = originFor(args.port || "8794");
const date = args.date,
  previous = args.previous || "",
  seed = Number(args.seed || 0),
  rounds = Number(args.rounds || 3);
const available = [
  "all",
  "phase",
  "pages",
  "menu",
  "actions",
  "points",
  "more",
  "deep",
  "single",
  "dates",
];
if (args.list) {
  console.log(
    routes("{date}")
      .map((e) => e.id + " " + e.label + " " + e.hash)
      .join("\n"),
  );
  console.log(
    Object.entries(actions)
      .map(([id, label]) => id + " " + label)
      .join("\n"),
  );
  process.exit(0);
}
if (
  !validDay(date) ||
  !available.includes(suite) ||
  !Number.isInteger(rounds) ||
  rounds < 1 ||
  rounds > 100 ||
  !Number.isInteger(seed) ||
  seed < 0 ||
  seed > 1000 ||
  !args.out
)
  throw Error("请指定 --date YYYY-MM-DD、--out 文件和合法的套件、轮次、序号");
if (
  ["all", "actions", "points", "deep", "dates"].includes(suite) &&
  (!validDay(previous) || previous >= date)
)
  throw Error("请为跨日操作指定已核验的上一交易日 --previous");
if (
  suite === "single"
    ? !routes(date).some((r) => r.id === args.entry)
    : args.entry !== undefined
)
  throw Error("single 需指定 --entry 入口编号");
if (
  args.fresh &&
  (rounds !== 1 ||
    !["single", "phase", "dates"].includes(suite) ||
    args.port !== "8795")
)
  throw Error("独立首访仅用于刚启动的临时 8795，限一轮 phase、dates 或 single");
try {
  await lstat(args.out);
  throw Error("请使用新的输出路径，已有验收记录不会覆盖");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const before = args.baseline
  ? JSON.parse(await readFile(args.baseline, "utf8"))
  : null;
const res = await fetch(origin + "/health", {
  redirect: "error",
  signal: AbortSignal.timeout(15000),
});
if (!res.ok || (await res.json()).status !== "ok")
  throw Error("验收服务尚未就绪");
const tree = res.headers.get("x-local-test-tree") || "";
if (new URL(origin).port === "8794" && !/^[0-9a-f]{40}$/.test(tree))
  throw Error("8794 缺少统一测试版版本标识");
const browser = await chromium.launch({
  ...(args.chrome ? { executablePath: args.chrome } : { channel: "chrome" }),
  headless: true,
  args: [
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
  ],
});
const metadata = {
  version,
  suite,
  date,
  previous,
  port: new URL(origin).port,
  entry: args.entry || "",
  seed,
  rounds,
  fresh: !!args.fresh,
  browser: browser.version(),
  viewport: "1504x945",
  tree: /^[a-f0-9]{40}$/.test(tree) ? tree : null,
  started: new Date().toISOString(),
};
const samples = [],
  errors = [];
const enabled = (name) =>
  suite === name ||
  suite === "all" ||
  (suite === "actions" && ["more", "points", "deep", "dates"].includes(name));
try {
  for (let n = 0; n < rounds; n++) {
    const round = n + 1;
    const run = async (fn) => {
      const session = await pageSession(browser, origin, (row) => {
        console.log(
          round,
          row.id,
          row.ok ? row.ms : row.reason,
          row.calls,
          row.blocked,
        );
        samples.push({ round, ...row });
      });
      try {
        await fn(session);
      } catch (e) {
        const reason =
          /^[\w/-]+ (control-timeout|action-failed|target-unconfirmed|visible-error|request-failed|content-or-script-error)$/.test(
            e.message,
          )
            ? e.message
            : "unconfirmed-setup";
        errors.push({ round, reason });
        console.log("未完成", round, reason);
      } finally {
        await session.close();
      }
    };
    const list = routes(date);
    if (enabled("phase")) await phase(run, date, seed + n);
    if (enabled("dates")) await dates(run, date, previous);
    if (enabled("pages") || suite === "single")
      await survey(run, date, list, {
        entry: args.entry,
        reverse: (seed + n) % 2 === 1,
      });
    if (enabled("menu")) await menu(run, date, list);
    if (enabled("points")) await points(run, date, previous);
    if (enabled("more") || enabled("deep")) {
      const { more, deep } = await import("./details.mjs");
      if (enabled("more")) await more(run, date);
      if (enabled("deep")) await deep(run, date, previous);
    }
  }
} finally {
  await browser.close();
}
const end = await fetch(origin + "/health", {
  redirect: "error",
  signal: AbortSignal.timeout(15000),
});
if (!end.ok || (end.headers.get("x-local-test-tree") || "") !== tree)
  errors.push({ reason: "version-changed" });
for (let round = 1; round <= rounds; round++) {
  if (
    !complete(
      samples.filter((s) => s.round === round),
      suite,
      args.entry,
    )
  )
    errors.push({ round, reason: "incomplete-or-catalog-drift" });
}
const summary = summarize(samples);
if (missingGates(summary, enabled, rounds))
  errors.push({ reason: "missing-gates" });
const report = { metadata, samples, errors, summary };
if (before) {
  if (before.errors?.length || before.summary?.failures?.length)
    errors.push({ reason: "invalid-baseline" });
  else
    try {
      report.comparison = compare(report, before);
    } catch {
      errors.push({ reason: "incomparable" });
    }
}
await writeFile(args.out, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(
  "完成",
  samples.length,
  "未通过",
  summary.failures.length + errors.length,
  "21 步中位毫秒",
  summary.phase.medianMs,
  "中位耗时超过目标",
  summary.exceeded.join(",") || "无",
);
for (const [id, title] of Object.entries(firstSteps)) {
  const first = samples.find((s) => s.id === id);
  if (first)
    console.log(
      title,
      "首轮毫秒",
      first.ms ?? "未完成",
      "最慢毫秒",
      summary.byId[id].maxMs ?? "未完成",
    );
}
for (const { id, round, ms } of summary.slowStarts)
  console.log("首步卡顿", firstSteps[id], "第", round, "轮", ms, "毫秒");
for (const name of summary.exceededP95) {
  const v = summary.goals[name];
  console.log(
    targetNames[name],
    "P95",
    v.p95Ms,
    "毫秒，超过",
    v.p95LimitMs,
    "毫秒目标的操作",
    v.overLimit,
    "/",
    v.n,
  );
}
if (report.comparison)
  console.log(
    "正文差异",
    report.comparison.mismatches.length,
    "耗时退化候选",
    report.comparison.regressions.join(",") || "无",
  );
if (failedReport(report, args.strict)) process.exitCode = 1;
