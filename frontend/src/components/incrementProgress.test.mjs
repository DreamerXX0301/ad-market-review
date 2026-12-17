import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const source = await fs.readFile(new URL("./incrementProgress.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { incrementProgressView: view, incrementReceiptForSession: receipt, incrementSourceRetryView: retryView } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
const prior = { request_key: "previous", root_task_id: "old-job", can_acknowledge: true, status: "succeeded" };
assert.equal(receipt(prior, { requestKey: "new" }), null);
assert.equal(receipt(prior, { requestKey: "previous", taskId: "new-job" }), null);
assert.equal(view(receipt(prior, { requestKey: "new" })).done, false, "changing sessions cannot briefly reuse an old completed receipt");
assert.equal(receipt(prior, { requestKey: "previous", taskId: "old-job" }), prior);
assert.equal(view(null).done, false);
assert.equal(view({ tasks: [{ status: "succeeded", progress: 100 }, { status: "running", progress: 0 }] }).progress, 0);
assert.equal(view({ can_acknowledge: false, status: "awaiting_followup", tasks: [{ status: "succeeded", progress: 100 }] }).progress, null);
assert.equal(view({ can_acknowledge: false, status: "awaiting_followup" }).done, false);
for (const progress of [null, undefined, "80", NaN, Infinity, -1, 101]) assert.equal(view({ tasks: [{ status: "running", progress }] }).progress, null);
for (const status of ["failed", "paused", "cancelled", "partial", "blocked", "succeeded", "no_change"]) assert.equal(view({ can_acknowledge: true, status }).done, true);
assert.equal(view({ estimate: { remaining_max_ms: null } }).estimate, null);
assert.equal(view({ estimate: { remaining_max_ms: 0 } }).estimate, null);
const eta = { remaining_min_ms:0, remaining_max_ms:1000, sample_count:3, expected_finish_at_ms:2000 };
assert.equal(view({ estimate: eta }).estimate.remaining_max_ms, 1000);
for (const patch of [{sample_count:2}, {remaining_min_ms:2000}, {remaining_max_ms:Infinity}, {expected_finish_at_ms:null}]) {
  assert.equal(view({estimate:{...eta,...patch}}).estimate,null);
}
for (const status of ["unknown","awaiting_followup","stopping","running"]) {
  assert.equal(view({status, can_acknowledge:true}).done,false);
}
assert.equal(view({status:"succeeded",draining_task_ids:["a"],can_acknowledge:true}).done,false);
assert.equal(view({status:"succeeded",tasks:[{status:"running"}],can_acknowledge:true}).done,false);
assert.equal(view({status:"running", waiting_followup:true, tasks:[{status:"running",title:"策略A",progress:20}]}).active.title,"策略A");
assert.equal(receipt({...prior,locked:true},{requestKey:"previous",epoch:"new"}),null);
assert.ok(receipt({...prior,locked:false,acknowledged:true},{requestKey:"previous",epoch:"new"}));
const retried = view({ attempt_task_id: "new-step", can_acknowledge: true, status: "succeeded", tasks: [
  { job_id: "old-step", status: "failed", historical_attempt: true },
  { job_id: "new-step", status: "succeeded", progress: 100 },
] });
assert.equal(retried.title, "本次重试步骤已完成");
assert.equal(retried.completedLabel, "本次排入 1 项，已结束 1 项");
const ui = await fs.readFile(new URL("./IncrementProgressDialog.tsx", import.meta.url), "utf8");
assert.match(ui, /root\.inert = true/);
assert.match(ui, /event\.key === "Escape"/);
assert.match(ui, /confirmable \|\| unconfirmed/);
assert.match(ui, /post<Row>\("\/sync\/session\/acknowledge"/, "unlock requires an actual server acknowledgement");
assert.doesNotMatch(ui, /post\("\/sync\/session\/control"/, "collection progress cannot stop a running chain");
assert.doesNotMatch(ui, /post\([^\n]*(?:sync\/tasks|resume|retry)/, "restoring the dialog must never create or resume collection");
assert.doesNotMatch(ui, /elapsed\s*>=\s*30000/, "time or 404 cannot prove that a request did not arrive");
assert.match(ui, /value\.acknowledged === true && value\.locked === false/);
assert.match(ui, /MutationObserver/);
console.log("Increment dialog: full-chain acknowledgement, measured stage progress and unknown estimates passed");

const scopedReceipt = {...prior, session_epoch: "epoch-old"};
assert.equal(receipt(scopedReceipt, {requestKey: "previous", taskId: "old-job", epoch: "epoch-new"}), null, "a retry epoch cannot reuse a previous complete receipt");
assert.equal(receipt(scopedReceipt, {requestKey: "previous", taskId: "old-job", epoch: "epoch-old"}), scopedReceipt);

const waitingTask = {
  status: "queued",
  stage: "increment_source_retry_wait",
  source_retry: {
    source_id: "fuyao",
    code: 5003,
    batch_key: "index-000001.SH.json",
    attempt: 2,
    max_attempts: 3,
    target_date: "2026-12-12",
    due_ms: Date.parse("2026-12-11T17:05:09Z"),
  },
};
const withEta = { estimate: eta };
const waitingView = view({ ...withEta, tasks: [waitingTask] });
assert.equal(waitingView.estimate, null);
assert.equal(waitingView.done, false);
assert.equal(waitingView.title, "等待行情源恢复");
assert.match(waitingView.sourceRetry.evidence, /扶摇.*指数日线（000001\.SH）.*错误码 5003（数据源不可用）/);
assert.match(waitingView.sourceRetry.next, /第 2\/3 次重试.*最早可重试时间.*2026\/12\/12 01:05:09（北京时间）。后台领取任务后从断点继续/);
for (const [batch_key, step] of [
  ["master.json", "证券目录"],
  ["daily-k-10d.parquet", "个股近十日行情"],
  ["daily-k.parquet", "个股历史日线"],
  ["adjustment-factors.parquet", "复权因子"],
  ["future-input", "行情批次 future-input"],
]) {
  assert.ok(retryView({ ...waitingTask, source_retry: { ...waitingTask.source_retry, batch_key, code: "5002" } }).evidence.includes(`${step} · 错误码 5002（请求超时）`));
}
const exhausted = (reason) => ({
  status: "failed",
  stage: "increment_source_retry_exhausted",
  source_retry: { ...waitingTask.source_retry, attempt: 3, reason },
});
const exhaustedView = view({ tasks: [exhausted("attempt_limit")], can_acknowledge: true, status: "failed" });
assert.equal(exhaustedView.done, true);
assert.match(exhaustedView.sourceRetry.next, /已用完自动重试次数（3\/3）.*数据中心.*手动创建重试任务/);
assert.match(retryView(exhausted("day_expired")).next, /已超出目标交易日 2026-12-12 的重试窗口/);
assert.doesNotMatch(retryView(exhausted("day_expired")).next, /从断点继续|01:05:09/);
const missing = retryView({ ...exhausted("missing_receipt"), source_retry: { reason: "missing_receipt" } });
assert.equal(missing.evidence, "");
assert.match(missing.next, /缺少可核验的重试回执/);
assert.match(retryView({ ...waitingTask, source_retry: {} }).next, /等待后台核验重试时间/);
for (const status of ["running", "paused", "cancelled", "succeeded"]) {
  assert.equal(retryView({ ...waitingTask, status }), null);
}
assert.equal(view({ ...withEta, tasks: [{ ...waitingTask, historical_attempt: true }, { status: "running" }] }).estimate.remaining_max_ms, 1000);
assert.equal(view({ tasks: [{ ...exhausted("attempt_limit"), historical_attempt: true }, { status: "succeeded" }], can_acknowledge: true, status: "succeeded" }).title, "盘后增量已完成");
assert.equal(waitingView.showEstimate, false);
assert.match(ui, /view\.sourceRetry\?\.next/);
const dataCenter = await fs.readFile(new URL("../features/data/DataCenter.tsx", import.meta.url), "utf8");
assert.match(dataCenter, /incrementSourceRetryView\(task\)/);
assert.match(dataCenter, /sourceRetry\.next/);

const runningDespiteGap = view({status:"running",tasks:[exhausted("attempt_limit"),{status:"running",progress:16}]});
assert.equal(runningDespiteGap.progress,16);
assert.equal(runningDespiteGap.sourceRetry,null,"a stopped sibling must not label an active step");
assert.equal(runningDespiteGap.completedLabel,"本次排入 2 项，已结束 1 项");
assert.equal(runningDespiteGap.done,false);
