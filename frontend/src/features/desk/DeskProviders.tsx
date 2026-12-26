import { useId, useState } from "react";
import { ChevronDown, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { dateTime } from "../../lib/format";
import { ErrorBox, Loading, Spinner } from "../../components/UI";
import {
  aiReason,
  canGenerate,
  selectableModel,
  taskLabel,
  verificationPassed,
} from "../ai/aiState";
import type { ProvidersModel, ProviderForm } from "../ai/AIProviderSettings";
import type { AIProvider } from "../ai/aiTypes";
import AIModelPicker from "../ai/AIModelPicker";
import { Drawer, Sheet } from "./DeskControls";
import { Credential } from "./DeskSources";
import { previewSources } from "./sourceData";
import { Metrics, Note } from "./Prototype";
import "./DeskProviders.css";

export function DeskProviderForm({ model: m }: { model: ProviderForm }) {
  const id = useId(),
    p = m.provider;
  const locked = !!m.busy || !m.modelAllowed || previewSources;
  const close = () => {
    if (!m.busy) {
      m.setKey("");
      m.onClose();
    }
  };
  const changed =
    m.model.trim() !== p.model ||
    !!m.key.trim() ||
    m.timeout !== (p.limits?.timeout_seconds || 45);
  return (
    <Drawer
      title={p.name + " · 模型与限制"}
      close={close}
      busy={!!m.busy}
      classes="ui-sources ui-provider-dialog"
      actions={
        <>
          <button
            type="button"
            className="btn"
            onClick={close}
            disabled={!!m.busy}
          >
            取消
          </button>
          <button
            className="btn"
            type="submit"
            form={id}
            value="save"
            disabled={locked}
          >
            {m.busy === "save" ? "保存中" : "仅保存"}
          </button>
          <button
            className="btn gold"
            type="submit"
            form={id}
            value="verify"
            disabled={locked || (!p.configured && !m.key.trim())}
          >
            {m.busy === "verify" ? "正在提交" : "保存并验证（付费）"}
          </button>
        </>
      }
    >
      <form
        id={id}
        className="stack ui-source-form"
        onSubmit={(e) => {
          e.preventDefault();
          const verify =
            (
              (e.nativeEvent as SubmitEvent)
                .submitter as HTMLButtonElement | null
            )?.value === "verify";
          if (!locked) void m.save(verify);
        }}
      >
        <Note>
          {previewSources
            ? "联调副本不接收凭据，保存与验证已关闭。"
            : "使用官方 API，验证会发起小额付费请求。"}
          {changed
            ? "更换 Key、模型或等待上限后，需要重新验证并手动启用。"
            : "通过验证后仍需手动启用。"}
        </Note>
        <Credential
          configured={p.configured}
          id={m.keyId}
          value={m.key}
          change={m.setKey}
          locked={!!m.busy}
        />
        <fieldset className="stack" disabled={!!m.busy}>
          <AIModelPicker provider={p} value={m.model} onChange={m.setModel} />
          <div className="elastic">
            <span className="tag">
              {p.provider_id === "openai" ? "仅常用模型" : "支持自定义 ID"}
            </span>
            <span className="tag">
              {m.model !== p.model
                ? "保存后查看附件规则"
                : p.capabilities?.images == null
                  ? "图片规则未知"
                  : p.capabilities.images
                    ? "允许附图"
                    : "不允许附图"}
            </span>
          </div>
          <h3>费用与验证</h3>
          <div className="two">
            <label>
              每日预算（美元）
              <input
                type="number"
                required
                min="0.01"
                max="100"
                step="0.01"
                value={m.budget}
                onChange={(e) => m.setBudget(e.target.value)}
              />
            </label>
            <label>
              每日付费请求上限
              <input
                type="number"
                required
                min="1"
                max="200"
                step="1"
                value={m.count || ""}
                onChange={(e) => m.setCount(Number(e.target.value))}
              />
            </label>
          </div>
          <label>
            单次等待上限
            <select
              value={m.timeout}
              onChange={(e) => m.setTimeoutSeconds(Number(e.target.value))}
            >
              {[30, 45, 60].map((v) => (
                <option value={v} key={v}>
                  {v} 秒
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <p className="sub">
          两家服务共用预算、请求次数与等待上限。更改等待上限会使两家的旧验证失效。验证计入用量，实际账单以供应商为准。
        </p>
        {m.error && <ErrorBox message={m.error} />}
      </form>
    </Drawer>
  );
}

type Receipt = NonNullable<AIProvider["verification"]> & {
  reason_code?: string;
  response_model?: string;
};

export function DeskProviderCard({
  provider: p,
  model: m,
  expanded,
  toggleDetails,
}: {
  provider: AIProvider;
  model: ProvidersModel;
  expanded: boolean;
  toggleDetails: () => void;
}) {
  const id = useId();
  const receipt: Receipt | undefined = p.verification;
  const status = receipt?.state || "unverified";
  const valid = selectableModel(p.provider_id, p.model);
  const busy = !!m.busy || m.providers.loading || !!m.providers.error;
  const locked = busy || previewSources;
  const task = m.task.data?.task_id === m.taskId ? m.task.data : undefined;
  const verifying =
    status === "verifying" ||
    (m.task.pending && task?.provider_id === p.provider_id);
  const historical =
    status === "stale" ||
    !!m.providers.error ||
    previewSources ||
    !p.configured ||
    !valid ||
    (verifying && status !== "verifying");
  const passed = !historical && verificationPassed(p);
  const current = passed && canGenerate(p);
  const items = receipt?.items || [];
  const caps = p.capabilities;
  function verificationLabel() {
    if (m.providers.error) return "配置读取失败";
    if (previewSources) return "未接入凭据";
    if (!p.configured) return "未配置 Key";
    if (!valid) return "请重新选择模型";
    if (verifying) return "验证中";
    if (status === "stale") return "配置已变，需重新验证";
    if (receipt?.reason_code === "cancelled") return "验证已取消";
    if (passed) return "当前配置已验证";
    return m.stateLabels[status] || "待核验";
  }
  const checked = receipt?.checked_at_ms ? dateTime(receipt.checked_at_ms) : "";
  return (
    <>
      <section
        className="card pad stack ui-feed desk-provider"
        aria-label={p.name}
      >
        <div className="spread">
          <h2>{p.name}</h2>
          <span className={"tag " + (current ? "ui-cap verified" : "")}>
            {m.providers.error
              ? "开关状态待核"
              : current
                ? "已启用"
                : p.enabled
                  ? "开关已开，暂不可用"
                  : "未启用"}
          </span>
        </div>
        <p className="sub">
          {p.model || "尚未选定模型"} ·{" "}
          {p.configured &&
            !m.providers.error &&
            !previewSources &&
            "Key 已配置 · "}
          {verificationLabel()}
        </p>
        <div className="elastic">
          <button
            className="btn solid"
            type="button"
            onClick={() => m.setEditing(p)}
            disabled={busy || m.task.pending || verifying}
          >
            模型与限制
          </button>
          <button
            className="btn small"
            type="button"
            onClick={() => m.verify(p)}
            disabled={
              locked || m.task.pending || verifying || !p.configured || !valid
            }
          >
            <ShieldCheck size={14} />
            验证所选模型（付费）
          </button>
          <button
            className="btn small"
            type="button"
            onClick={() => m.toggle(p)}
            disabled={locked || (!p.enabled && (!passed || m.task.pending))}
          >
            {p.enabled ? "关闭 AI" : "启用 AI"}
          </button>
        </div>
        <button
          type="button"
          className="desk-provider-toggle spread"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onClick={toggleDetails}
        >
          <span className="elastic">
            <ChevronDown size={15} />
            验证明细与模型能力
          </span>
          <span className="sub">
            {checked
              ? (historical ? "历史 " : "") + checked
              : verifying
                ? "等待回执"
                : "暂无验证时间"}
          </span>
        </button>
      </section>
      {expanded && (
        <section
          className="card pad stack desk-provider-detail"
          id={id}
          aria-label={p.name + " 验证明细与模型能力"}
        >
          <div className="spread">
            <h3>
              {p.name} ·{" "}
              {historical && items.length ? "历史验证记录" : "验证记录"}
            </h3>
            {p.configured && (
              <button
                className="link"
                type="button"
                onClick={() => m.setClearing(p)}
                disabled={locked || m.task.pending || verifying}
              >
                <Trash2 size={13} />
                清除 Key
              </button>
            )}
          </div>
          <div className="desk-provider-evidence">
            <div>
              <p className="sub">
                {historical && items.length
                  ? "下列结果仅供回看，不能证明当前配置可用。"
                  : passed
                    ? "仅说明当次验证请求通过，不能保证持续可用。"
                    : verifying
                      ? "等待本次验证结果。"
                      : items.length
                        ? "本次验证未通过，请核对下列结果。"
                        : "暂无分项验证记录。"}
                {receipt?.response_model &&
                  " 当次返回模型 " + receipt.response_model}
              </p>
              {Object.entries(m.capabilityLabels).map(([key, name]) => {
                const item = items.find(
                  (r) => (r.capability || r.name) === key,
                );
                const state = item?.state || "unknown";
                const tone = historical
                  ? ""
                  : state === "passed" && passed
                    ? "verified"
                    : state === "failed"
                      ? "denied"
                      : "";
                return (
                  <div className="ui-source-fact" key={key}>
                    <div className="spread">
                      <b>{name}</b>
                      <span className={"tag ui-cap " + tone}>
                        {historical && item ? "历史 · " : ""}
                        {m.stateLabels[state] || "待核验"}
                      </span>
                    </div>
                    {item?.reason_code && (
                      <p>
                        {item.reason_code === "cancelled"
                          ? "已取消验证。"
                          : aiReason(item.reason_code)}
                      </p>
                    )}
                  </div>
                );
              })}
              {receipt?.reason_code &&
                !items.some((r) => r.reason_code === receipt.reason_code) && (
                  <p className="sub">
                    {receipt.reason_code === "cancelled"
                      ? "已取消验证。"
                      : aiReason(receipt.reason_code)}
                  </p>
                )}
            </div>
            <div>
              <p className="sub">
                当前模型的本地附件规则 · {p.model || "未选择模型"}
                。验证请求不测试附件。
              </p>
              {(
                [
                  ["图片", caps?.images],
                  ["PDF（仅提取正文）", caps?.pdf],
                  ["文字附件", caps?.text_files],
                ] as const
              ).map(([name, allowed]) => (
                <div className="ui-source-fact" key={name}>
                  <div className="spread">
                    <b>{name}</b>
                    <span className="tag">
                      {allowed == null || !valid || m.providers.error
                        ? "未知"
                        : allowed
                          ? "允许"
                          : "不允许"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <p className="sub">
            查看明细只读取本地记录。更换服务、模型或凭据后请开启新对话。模型回答仍需查证。
          </p>
        </section>
      )}
    </>
  );
}

export function DeskProviders({ model: m }: { model: ProvidersModel }) {
  const { providers, task } = m;
  const [expanded, setExpanded] = useState<string | null>(null);
  const result = task.data?.task_id === m.taskId ? task.data : undefined;
  const items = [...(providers.data?.items || [])].sort(
    (a, b) =>
      Number(b.provider_id === "openai") - Number(a.provider_id === "openai"),
  );
  const owner = items.find((p) => p.provider_id === result?.provider_id);
  const matches =
    !!owner &&
    !providers.error &&
    owner.verification?.task_id === m.taskId &&
    owner.model === result?.model &&
    owner.verification.state === "passed" &&
    owner.configured;
  const usage = providers.data?.usage;
  const limits = items[0]?.limits;
  return (
    <>
      <div className="elastic ui-source-tools">
        <button
          type="button"
          className="icon"
          aria-label="刷新模型"
          onClick={providers.reload}
          disabled={providers.loading || !!m.busy}
        >
          <RefreshCw size={15} />
        </button>
        <a className="btn" href="#ai">
          进入 AI 助手
        </a>
      </div>
      <div className="stack ui-source-content">
        {providers.error && (
          <ErrorBox message={providers.error} retry={providers.reload} />
        )}
        {m.error && !m.clearing && <ErrorBox message={m.error} />}
        {m.taskId && (
          <section className="card pad stack" role="status">
            <div className="spread">
              <b>
                {task.pending && <Spinner />} {owner ? owner.name + " · " : ""}
                模型验证任务 · {taskLabel(result?.state)}
              </b>
              {task.pending && (
                <button
                  className="btn small"
                  type="button"
                  onClick={m.cancel}
                  disabled={!!m.busy || previewSources}
                >
                  取消验证
                </button>
              )}
            </div>
            <p className="sub">
              {result?.state === "completed" &&
                !matches &&
                "任务已结束，当前配置的验证状态请以模型卡片为准。"}
              {result?.sent_at_ms
                ? "请求已发出，费用请以供应商账单为准。"
                : result?.cost?.state === "not_sent"
                  ? "未发送付费请求。"
                  : task.pending
                    ? "验证可能产生费用，取消等待后请核对已发出的请求。"
                    : "发送与计费情况请核对供应商账单。"}
            </p>
            {task.error && (
              <ErrorBox message={task.error} retry={task.reload} />
            )}
          </section>
        )}
        {providers.loading && !providers.data ? (
          <Loading />
        ) : items.length ? (
          <div className="desk-provider-grid">
            {items.map((p) => (
              <DeskProviderCard
                key={p.provider_id}
                model={m}
                provider={p}
                expanded={expanded === p.provider_id}
                toggleDetails={() =>
                  setExpanded(expanded === p.provider_id ? null : p.provider_id)
                }
              />
            ))}
          </div>
        ) : !providers.error ? (
          <Note>暂无可读取的服务配置。</Note>
        ) : null}
        <section className="card pad stack">
          <div className="spread">
            <h2>本实例今日用量</h2>
            <span className="tag">{usage?.day || "日期待核验"}</span>
          </div>
          <Metrics
            rows={[
              ["已发请求", usage?.requests ?? "未知"],
              [
                "预估及预留合计",
                usage?.amount_usd != null ? usage.amount_usd + " USD" : "未知",
              ],
              [
                "每日预算",
                limits?.daily_budget_usd != null
                  ? limits.daily_budget_usd + " USD"
                  : "未知",
              ],
              ["每日请求上限", limits?.daily_request_limit ?? "未知"],
            ]}
          />
          <p className="sub">
            两家服务共用实例预算。验证会产生费用，实际账单以供应商为准。停用或清除凭据后仍可读取当前实例的历史对话。
          </p>
        </section>
        {previewSources && (
          <Note>
            联调副本没有接入凭据。这里可以查看模型选项和配置范围，不能发起调用、验证或修改配置。
          </Note>
        )}
      </div>
      {m.clearing && (
        <Sheet
          title={"清除 " + m.clearing.name + " Key"}
          wide={false}
          back="取消"
          busy={!!m.busy}
          close={() => m.setClearing(null)}
          actions={
            <button
              className="btn danger"
              type="button"
              disabled={!!m.busy || previewSources}
              onClick={m.remove}
            >
              确认清除
            </button>
          }
        >
          <Note warm>
            清除凭据会关闭该服务并使当前验证失效，已保存会话继续保留。
          </Note>
          {m.error && <ErrorBox message={m.error} />}
        </Sheet>
      )}
    </>
  );
}
