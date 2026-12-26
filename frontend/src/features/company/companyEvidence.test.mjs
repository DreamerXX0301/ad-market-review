/** Only synthetic evidence. Run the production model, renderer and hooks offline. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(name, mocks = {}, globals = {}) {
  const text = readFileSync(new URL(name, import.meta.url), "utf8");
  const js = ts.transpileModule(text, {
    fileName: name,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  new Function("exports", "require", ...Object.keys(globals), js)(
    exports,
    (key) => mocks[key] ?? require(key),
    ...Object.values(globals),
  );
  return exports;
}
const model = load("./companyEvidenceModel.ts", {
  "../../components/marketDate": load("../../components/marketDate.ts"),
});
const { companyAt, companyEndpoint, companyMarks, verificationMatches } = model;
const { CompanyTrigger, CompanyDetails } = load("./CompanyEvidence.tsx", {
  "./companyEvidenceModel": model,
  "./useCompanyEvidence": {},
  "./CompanyEvidence.css": {},
  "../../lib/api": { usePageActive: () => true },
  "../../components/UI": {},
  "../../lib/format": load("../../lib/format.ts", {
    "./indicatorVisibility": load("../../lib/indicatorVisibility.ts"),
  }),
});
const render = (component, props) =>
  renderToStaticMarkup(React.createElement(component, props));
const id = "000818.SZ",
  day = "2026-10-20",
  snapshot = "snapshot",
  stamp = day + "T18:30:00.000+08:00",
  later = "2026-10-21T08:30:00.000+08:00";
function view(fetched_at = stamp) {
  return {
    fetched_at,
    notes: [],
    risk_reasons: ["loss_streak"],
    annual: {
      state: "loss_streak",
      year: 2025,
      streak: 2,
      reason: "2023 年缺少可比年报",
      rows: [-125000000.01, -35000, 1500].map((profit, i) => ({
        year: [2025, 2024, 2022][i],
        profit,
        published_date: [2026, 2025, 2023][i] + "-03-11",
        updated_date: i ? null : "2026-05-12",
        source: "eastmoney-annual",
        fetched_at,
        url: "https://data.eastmoney.com/stockcalendar/000818.html",
      })),
    },
    investigation: {
      state: "filed",
      count: 1,
      reason: "是否已结案待核。",
      events: [
        {
          announcement_id: "123",
          kind: "filed",
          title: "关于公司及相关人员收到立案告知书的公告",
          source: "cninfo",
          published_date: "2026-05-05",
          fetched_at,
          url: "https://www.cninfo.com.cn/new/disclosure/detail?stockCode=000818&announcementId=123&announcementTime=2026-05-05",
        },
      ],
      windows: [
        {
          source: "verification",
          start: "2023-10-21",
          end: day,
          complete: false,
          fetched_at,
        },
      ],
    },
  };
}
function empty() {
  return {
    fetched_at: null,
    notes: [],
    risk_reasons: [],
    annual: {
      state: "unknown",
      year: 2025,
      streak: 0,
      reason: "缺少年报",
      rows: [],
    },
    investigation: {
      state: "unknown",
      count: 0,
      reason: "没有可核验的巨潮公告窗口。",
      events: [],
      windows: [],
    },
  };
}
function batch() {
  return {
    version: "company-evidence-v1",
    date: day,
    data_end: day,
    snapshot_id: snapshot,
    verification_available: true,
    items: {
      [id]: {
        instrument_id: id,
        as_of: day,
        can_verify: true,
        task: null,
        dated: view(),
        latest: null,
      },
    },
  };
}
const itemAt = (data) => companyAt(data, id, day, snapshot);
const labels = (v) => companyMarks(v).map((m) => m.label);
test("可见名单去重后只读一批，日期、代码和批量边界先于请求校验", () => {
  assert.equal(
    companyEndpoint(day, [id, "000001.SZ", id]),
    "/market/company-evidence?date=2026-10-20&instrument_ids=000001.SZ%2C000818.SZ",
  );
  for (const ids of [
    [],
    ["000818"],
    [id, "000001.HK"],
    Array.from({ length: 21 }, (_, n) => String(n).padStart(6, "0") + ".BJ"),
  ])
    assert.equal(companyEndpoint(day, ids), null);
  assert.equal(companyEndpoint("2026-02-29", [id]), null);
});
test("不展示串股、跨行情版本、晚于观察日、来源不符或证据残缺的标识", () => {
  assert.equal(itemAt(batch()).dated.annual.rows.length, 3);
  assert.equal(companyAt(batch(), id, day), null);
  const invalid = [
    (b) => (b.version = "v2"),
    (b) => (b.date = "2026-10-19"),
    (b) => (b.snapshot_id = "other"),
    (b) => (b.items[id].as_of = "2026-10-19"),
    (b) => (b.items[id].instrument_id = "000001.SZ"),
    (_, v) => (v.fetched_at = later),
    (_, v) => (v.fetched_at = null),
    (_, v) => (v.annual.rows[1].year = 2023),
    (_, v) => (v.annual.rows[0].profit = "1"),
    (_, v) => (v.annual.rows[0].profit = 100),
    (_, v) => (v.annual.rows[1].profit = 0),
    (_, v) => (v.annual.streak = 1),
    (_, v) => {
      v.annual.state = "profit_streak";
      v.risk_reasons = [];
    },
    (_, v) => (v.risk_reasons = ["pending"]),
    (_, v) => (v.annual.rows[0].source = "other"),
    (_, v) =>
      (v.annual.rows[0].url =
        "https://data.eastmoney.com/stockcalendar/000819.html"),
    (_, v) => (v.annual.rows[0].published_date = "2026-12-31"),
    (_, v) => (v.annual.rows[0].updated_date = "2026-10-21"),
    (_, v) => (v.annual.rows[0].fetched_at = later),
    (_, v) => (v.investigation.events[0].url = "javascript:invalid"),
    (_, v) => (v.investigation.events[0].url = 17),
    (_, v) => (v.investigation.events[0].url += "&stockCode=000818"),
    (_, v) => (v.investigation.events[0].announcement_id = "124"),
    (_, v) => (v.investigation.events[0].fetched_at = later),
    (_, v) => (v.investigation.windows[0].end = "2026-10-22"),
    (_, v) => (v.investigation.windows[0].start = "2026-05-09"),
    (_, v) => (v.investigation.events = []),
    (b) => (b.items[id].task = { status: "running", job_id: "../other" }),
  ];
  for (const change of invalid) {
    const b = batch();
    change(b, b.items[id].dated);
    assert.equal(itemAt(b), null, change.toString());
  }
});
test("晚取得的资料只在最新收盘日单列，切到观察日留档不能泄漏", () => {
  const b = batch(),
    item = b.items[id];
  item.dated = empty();
  item.latest = view(later);
  assert.equal(itemAt(b), item);
  const recent = render(CompanyDetails, { item, useDated: false });
  assert.match(recent, /最新核对/);
  assert.match(recent, /2026-10-21 08:30/);
  assert.match(recent, /高风险/);
  assert.match(recent, /连续 2 年亏损/);
  assert.match(recent, /class="company-profit" data-tone="loss"/);
  assert.match(recent, /class="company-profit" data-tone="profit"/);
  assert.match(recent, /2023 年 · 无可比年报/);
  assert.match(recent, /data-tone="risk"/);
  assert.match(recent, /-1.25亿元/);
  assert.match(recent, /-125,000,000.01 元/);
  assert.match(recent, /更新 2026-05-12/);
  assert.match(recent, /2026-05-05/);
  assert.match(recent, /cninfo.com.cn/);
  assert.match(recent, /stockcalendar\/000818.html/);
  assert.match(recent, /各查 1 页，每页最多 30 条/);
  assert.match(recent, /立案不代表已认定违法/);
  assert.match(recent, /是否已结案待核/);
  assert.doesNotMatch(recent, /证监会|已处罚|无风险/);
  const dated = render(CompanyDetails, { item, useDated: true });
  assert.match(dated, /缺少年报/);
  assert.doesNotMatch(dated, /company-mark|关于公司|125,000|2026-10-21|href=/);
  b.data_end = "2026-10-21";
  assert.equal(itemAt(b), null);
});
test("无证据时主入口保留说明，自选无空标识，单年盈利与连盈和业绩突出不同", () => {
  const item = batch().items[id];
  item.dated = empty();
  assert.equal(
    render(CompanyTrigger, { name: "测试", item, compact: true }),
    "",
  );
  assert.match(render(CompanyTrigger, { name: "测试", item }), /财报·立案/);
  const v = item.dated;
  for (const [state, want] of [
    ["flat", []],
    ["profit", ["2025 年盈利"]],
    ["loss", ["2025 年亏损"]],
    ["profit_streak", ["连续 3 年盈利"]],
    ["outstanding", ["连续 3 年盈利", "业绩突出"]],
  ]) {
    v.annual = { ...v.annual, state, streak: 3 };
    assert.deepEqual(labels(v), want);
  }
  v.annual.state = "unknown";
  v.investigation.state = "filed";
  assert.deepEqual(labels(v), ["立案披露"]);
  v.investigation.state = "closed";
  assert.deepEqual(labels(v), ["立案及结案披露"]);
  v.investigation.state = "pending";
  v.risk_reasons = ["pending"];
  assert.deepEqual(labels(v), ["高风险", "披露时尚未结案"]);
  item.latest = view(later);
  const compact = render(CompanyTrigger, { name: "测试", item, compact: true });
  assert.match(compact, /最新核对 · 连续 2 年亏损、高风险、立案披露/);
  assert.match(compact, /class="company-short" data-tone="loss"/);
  assert.match(compact, /class="company-extra" data-tone="risk"/);
  item.latest.annual.state = "profit_streak";
  item.latest.risk_reasons = [];
  assert.match(
    render(CompanyTrigger, { name: "测试", item }),
    /class="company-short" data-tone="profit"/,
  );
  const css = readFileSync(
    new URL("./CompanyEvidence.css", import.meta.url),
    "utf8",
  );
  assert.match(css, /\[data-tone="profit"\]\s*\{\s*color:\s*var\(--red\)/);
  assert.match(css, /\[data-tone="loss"\]\s*\{\s*color:\s*var\(--green\)/);
});
function job(status = "queued") {
  return {
    job_id: "job_1",
    target_date: day,
    status,
    parameters: {
      operation: "company_verification",
      instrument_id: id,
      snapshot_id: snapshot,
    },
  };
}
test("只接收本股本日核对回执，轻量轮询可省略股票但必须命中原任务", () => {
  const matches = (j, key) => verificationMatches(j, id, day, snapshot, key);
  assert.ok(matches(job()));
  assert.ok(!matches({ ...job(), target_date: "2026-10-19" }));
  assert.ok(
    !matches({ ...job(), parameters: { operation: "other" } }, "job_1"),
  );
  const light = {
    ...job("running"),
    parameters: { operation: "company_verification" },
  };
  assert.ok(!matches(light));
  assert.ok(matches(light, "job_1"));
  assert.ok(!matches(light, "job_2"));
  assert.ok(
    !matches(
      {
        ...light,
        parameters: { ...light.parameters, instrument_id: "000001.SH" },
      },
      "job_1",
    ),
  );
  assert.ok(
    !matches(
      { ...light, parameters: { ...light.parameters, snapshot_id: "old" } },
      "job_1",
    ),
  );
});

// A deterministic hook host. The clock fires only when a test advances one tick.
function host({ hosted = false, active = true, hidden = false } = {}) {
  let cursor = 0,
    seq = 0,
    keys = 0;
  const slots = [],
    pending = new Map(),
    effects = new Map(),
    writes = [],
    polls = [],
    reads = [];
  const doc = Object.assign(new EventTarget(), { hidden });
  const win = Object.assign(new EventTarget(), {
    setTimeout(fn, delay) {
      assert.equal(delay, 1500);
      pending.set(++seq, fn);
      return seq;
    },
    clearTimeout(k) {
      pending.delete(k);
    },
  });
  const hooks = {
    useRef(value) {
      return (slots[cursor++] ??= { current: value });
    },
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], (x) => (slots[i] = x)];
    },
    useEffect(fn, deps) {
      const i = cursor++,
        prev = effects.get(i);
      if (prev && deps.every((d, index) => Object.is(d, prev.deps[index])))
        return;
      prev?.end?.();
      effects.set(i, { deps, end: fn() });
    },
  };
  const h = {
    data: batch(),
    active,
    loading: false,
    reloads: 0,
    writes,
    polls,
    reads,
    pending,
    reply: job(),
    status: job("succeeded"),
    visible(show) {
      doc.hidden = !show;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    async tick() {
      const next = pending.entries().next().value;
      assert.ok(next, "应已安排轮询");
      pending.delete(next[0]);
      await next[1]();
    },
    unmount() {
      for (const e of effects.values()) e.end?.();
      effects.clear();
    },
    render() {
      cursor = 0;
      const read = controller.useCompanyEvidence(day, snapshot, [id]);
      return controller.useVerification(id, day, snapshot, read, read.at(id));
    },
  };
  const reload = () => h.reloads++;
  const api = {
    useApi(path) {
      reads.push(path);
      return { data: h.data, loading: h.loading, error: "", reload };
    },
    subscribeReadChanges(fn) {
      h.changed = fn;
      return () => (h.changed = null);
    },
    usePageActive() {
      return h.active;
    },
    requestKey() {
      return "request-" + ++keys;
    },
    async post(path, body) {
      writes.push({ path, body });
      if (h.reply instanceof Error) throw h.reply;
      return h.reply;
    },
    async api(path, options) {
      polls.push({ path, options });
      if (h.status instanceof Error) throw h.status;
      return h.status;
    },
  };
  const controller = load(
    "./useCompanyEvidence.ts",
    {
      react: hooks,
      "../../lib/api": api,
      "../../lib/deployment": { hosted },
      "./companyEvidenceModel": model,
    },
    { window: win, document: doc },
  );
  return h;
}

test("打开自动核对后，前台停留才提交，一次排队，完成时刷新同股标识", async () => {
  const h = host({ hidden: true });
  h.data.auto_on_open = true;
  assert.equal(h.render().canSubmit, false);
  assert.equal(h.pending.size, 0);
  h.visible(true);
  const state = h.render();
  assert.ok(state.busy);
  await state.run();
  assert.equal(h.writes.length, 0);
  assert.equal(h.pending.size, 1);
  h.visible(false);
  assert.equal(h.pending.size, 0);
  h.visible(true);
  await h.tick();
  assert.deepEqual(h.writes, [
    {
      path: "/market/company-evidence/jobs",
      body: {
        instrument_id: id,
        date: day,
        snapshot_id: snapshot,
        trigger: "open",
      },
    },
  ]);
  assert.equal(h.render().task.status, "queued");
  await h.tick();
  const done = h.render();
  assert.ok(done.complete && !done.canSubmit && !done.busy);
  assert.equal(h.reloads, 1);
  assert.equal(h.pending.size, 0);
  assert.equal(h.writes.length, 1);
  h.unmount();
});
test("年报先通过时只提前读一次，立案核对结束后再读最终结果", async () => {
  const h = host();
  h.data.auto_on_open = true;
  h.render();
  await h.tick();
  assert.equal(h.render().task.status, "queued");
  h.status = { ...job("running"), phase: "company_annual_ready" };
  await h.tick();
  assert.equal(h.reloads, 1);
  assert.equal(h.render().busy, true);
  await h.tick();
  assert.equal(h.reloads, 1);
  h.status = job("partial");
  await h.tick();
  assert.equal(h.reloads, 2);
  assert.equal(h.render().busy, false);
  assert.equal(h.pending.size, 0);
  assert.equal(h.writes.length, 1);
  h.unmount();
});
test("划过、过期、历史、禁用、已完成或取消的个股不会自动重跑", async () => {
  for (const rule of [
    "skim",
    "disabled",
    "active-change",
    "historical",
    "inactive",
    "hosted",
    "loading",
    "failed",
    "partial",
    "cancelled",
    "paused",
    "succeeded",
    "mismatch",
  ]) {
    const h = host({ hosted: rule === "hosted", active: rule !== "inactive" });
    h.data.auto_on_open = true;
    if (rule === "historical") h.data.data_end = "2026-10-21";
    if (rule === "mismatch") h.data.snapshot_id = "different";
    if (rule === "loading") h.loading = true;
    if (
      ["failed", "partial", "cancelled", "paused", "succeeded"].includes(rule)
    )
      h.data.items[id].task = { job_id: "prior", status: rule };
    const state = h.render();
    if (["skim", "disabled", "active-change"].includes(rule))
      assert.equal(h.pending.size, 1, rule);
    if (rule === "skim") h.unmount();
    if (rule === "active-change") {
      h.active = false;
      h.render();
    }
    if (rule === "disabled") {
      h.data.auto_on_open = false;
      h.render();
    }
    if (["partial", "failed", "cancelled"].includes(rule))
      assert.equal(state.canSubmit, true, rule);
    assert.equal(h.pending.size, 0, rule);
    assert.equal(h.writes.length, 0, rule);
    h.unmount();
  }
});
test("自动核对遇到异常回执停止，命中缓存只刷新不轮询", async () => {
  for (const cached of [false, true]) {
    const h = host();
    h.data.auto_on_open = true;
    h.reply = cached
      ? {
          cache_hit: true,
          instrument_id: id,
          as_of: day,
          snapshot_id: snapshot,
        }
      : job();
    if (!cached) h.reply.parameters.instrument_id = "600107.SH";
    h.render();
    await h.tick();
    const result = h.render();
    assert.equal(result.busy, false);
    assert.equal(result.canSubmit, false);
    if (!cached) assert.match(result.issue, /不符/);
    assert.equal(h.reloads, cached ? 1 : 0);
    assert.equal(h.pending.size, 0);
    assert.equal(h.writes.length, 1);
    h.unmount();
  }
});
test("未启用时挂载只读，双击只排队一次，隐藏停查，轻量回执完成后刷新同一只股票", async () => {
  const h = host(),
    state = h.render();
  assert.equal(h.reads[0], companyEndpoint(day, [id]));
  assert.equal(h.writes.length, 0);
  assert.equal(h.pending.size, 0);
  await Promise.all([state.run(), state.run()]);
  assert.deepEqual(h.writes, [
    {
      path: "/market/company-evidence/jobs",
      body: {
        instrument_id: id,
        date: day,
        snapshot_id: snapshot,
        request_key: "request-1",
      },
    },
  ]);
  assert.ok(h.render().busy);
  assert.equal(h.reloads, 0);
  h.visible(false);
  assert.equal(h.pending.size, 0);
  h.visible(true);
  assert.equal(h.pending.size, 1);
  h.status = job("running");
  await h.tick();
  assert.equal(h.polls[0].path, "/tasks/job_1?view=workbench");
  assert.equal(h.polls[0].options.cache, "no-store");
  assert.equal(h.render().task.status, "running");
  h.status = {
    ...job("succeeded"),
    parameters: { operation: "company_verification" },
  };
  await h.tick();
  const done = h.render();
  assert.ok(done.complete && !done.canSubmit && !done.busy);
  assert.equal(h.reloads, 1);
  assert.equal(h.pending.size, 0);
  assert.equal(h.writes.length, 1);
  h.unmount();
});
test("托管、未接入核对任务、历史日、暂停或已有任务时不能再次提交", async () => {
  for (const rule of [
    "hosted",
    "inactive",
    "hidden",
    "readonly",
    "past",
    "queued",
    "running",
    "paused",
    "succeeded",
    "loading",
  ]) {
    const h = host({
      hosted: rule === "hosted",
      active: rule !== "inactive",
      hidden: rule === "hidden",
    });
    if (rule === "readonly") h.data.verification_available = false;
    if (rule === "past") h.data.data_end = "2026-10-22";
    if (rule === "loading") h.loading = true;
    if (["queued", "running", "paused", "succeeded"].includes(rule))
      h.data.items[id].task = { job_id: "job_1", status: rule };
    const state = h.render();
    await state.run();
    assert.equal(h.writes.length, 0, rule);
    if (["hosted", "readonly", "past"].includes(rule))
      assert.equal(state.applicable, false);
    if (["queued", "running"].includes(rule)) assert.equal(h.pending.size, 1);
    h.unmount();
    assert.equal(h.pending.size, 0);
  }
});
test("部分成功服从服务端许可，缓存命中只刷新，不启动轮询", async () => {
  const h = host();
  h.data.items[id].task = { job_id: "old", status: "partial" };
  h.data.items[id].can_verify = false;
  await h.render().run();
  assert.equal(h.writes.length, 0);
  h.data.items[id].can_verify = true;
  h.reply = { cache_hit: true, instrument_id: id, as_of: day };
  await h.render().run();
  const done = h.render();
  assert.ok(done.complete && !done.canSubmit);
  assert.equal(h.reloads, 1);
  assert.equal(h.writes.length, 1);
  assert.equal(h.pending.size, 0);
  h.unmount();
});
test("提交超时先重新读取，同一次请求复用幂等键，不接纳其他股票的缓存回执", async () => {
  const h = host();
  h.reply = new Error("离线");
  await h.render().run();
  const failed = h.render();
  assert.match(failed.issue, /离线/);
  await failed.run();
  assert.equal(h.writes.length, 1);
  h.data = batch();
  h.reply = { cache_hit: true, instrument_id: "000001.SH", as_of: day };
  await h.render().run();
  assert.match(h.render().issue, /不符/);
  assert.equal(h.writes[0].body.request_key, h.writes[1].body.request_key);
  assert.equal(h.reloads, 0);
  assert.equal(h.pending.size, 0);
  h.unmount();
});
test("离开页面取消检查，错配的任务不能成为完成证据，研究与当日公告变更才刷新", async () => {
  const h = host();
  h.data.items[id].task = { job_id: "job_1", status: "queued" };
  h.render();
  h.active = false;
  h.render();
  assert.equal(h.pending.size, 0);
  h.active = true;
  h.render();
  h.status = { ...job("succeeded"), job_id: "job_2" };
  await h.tick();
  assert.match(h.render().issue, /不符/);
  assert.equal(h.pending.size, 0);
  assert.equal(h.reloads, 0);
  assert.ok(h.polls[0].options.signal.aborted);
  h.changed([{ scope: "close_notices", date: "2026-10-16" }]);
  assert.equal(h.reloads, 0);
  h.changed([{ scope: "close_notices", date: day }]);
  h.changed([{ scope: "research" }]);
  assert.equal(h.reloads, 2);
  h.unmount();
  assert.equal(h.changed, null);
});
