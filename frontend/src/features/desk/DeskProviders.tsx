import { useId } from "react";
import { RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { dateTime } from "../../lib/format";
import { ErrorBox, Loading, Spinner } from "../../components/UI";
import {
  aiReason,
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
import { Fold, Metrics, Note } from "./Prototype";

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
      classes="ui-sources"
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
            {m.busy === "verify" ? "正在提交" : "保存并验证"}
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
                ? "新模型能力待核验"
                : p.capabilities?.images
                  ? "支持图片"
                  : "不支持图片"}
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
          两家服务共用本实例预算与请求次数。验证计入用量，实际账单以供应商为准。取消等待后仍需核对已发出的请求。
        </p>
        {m.error && <ErrorBox message={m.error} />}
      </form>
    </Drawer>
  );
}

function Provider({
  provider: p,
  model: m,
}: {
  provider: AIProvider;
  model: ProvidersModel;
}) {
  const busy = !!m.busy || m.providers.loading || !!m.providers.error,
    locked = busy || previewSources;
  const status = p.verification?.state || "unverified";
  const valid = selectableModel(p.provider_id, p.model);
  const caps = p.capabilities;
  const detail = p.verification?.items || [];
  return (
    <section className="card pad stack ui-feed" aria-label={p.name}>
      <div className="spread">
        <h2>{p.name}</h2>
        <span className={"tag " + (p.enabled ? "ui-cap verified" : "")}>
          {p.enabled ? "已启用" : "已关闭"}
        </span>
      </div>
      <p className="sub">
        {p.model || "尚未选定模型"} ·{" "}
        {previewSources
          ? "未接入凭据"
          : p.configured
            ? "Key 已配置"
            : "Key 尚未配置"}{" "}
        · {m.stateLabels[status] || "待核验"}
      </p>
      <div className="elastic">
        <button
          className="btn solid"
          type="button"
          onClick={() => m.setEditing(p)}
          disabled={busy || m.task.pending}
        >
          模型与限制
        </button>
        <button
          className="btn small"
          type="button"
          onClick={() => m.verify(p)}
          disabled={locked || m.task.pending || !p.configured || !valid}
        >
          <ShieldCheck size={14} />
          验证所选模型
        </button>
        <button
          className="btn small"
          type="button"
          onClick={() => m.toggle(p)}
          disabled={
            locked ||
            (!p.enabled &&
              (!p.configured ||
                !verificationPassed(p) ||
                !valid ||
                m.task.pending))
          }
        >
          {p.enabled ? "关闭 AI" : "启用 AI"}
        </button>
      </div>
      <Fold
        title="验证明细与模型能力"
        meta={
          p.verification?.checked_at_ms
            ? dateTime(p.verification.checked_at_ms)
            : "尚无记录"
        }
      >
        {Object.entries(m.capabilityLabels).map(([id, name]) => {
          const item = detail.find((r) => (r.capability || r.name) === id),
            state = item?.state || "unknown";
          return (
            <div className="ui-source-fact" key={id}>
              <div className="spread">
                <b>{name}</b>
                <span
                  className={
                    "tag ui-cap " +
                    (state === "passed"
                      ? "verified"
                      : state === "failed"
                        ? "denied"
                        : "unknown")
                  }
                >
                  {m.stateLabels[state] || "待核验"}
                </span>
              </div>
              {item?.reason_code && <p>{aiReason(item.reason_code)}</p>}
            </div>
          );
        })}
        <div className="elastic">
          {[
            ["图片", caps?.images],
            ["PDF 正文", caps?.pdf],
            ["文字附件", caps?.text_files],
          ].map(([key, value]) => (
            <span key={String(key)} className="tag">
              {key} · {value == null ? "待核验" : value ? "支持" : "不支持"}
            </span>
          ))}
        </div>
        <p className="sub">
          更换服务、模型或凭据时开启新对话。验证仅说明本次调用通过，回答仍需查证。
        </p>
        {p.configured && (
          <button
            className="link"
            type="button"
            onClick={() => m.setClearing(p)}
            disabled={locked || m.task.pending}
          >
            <Trash2 size={13} />
            清除 Key
          </button>
        )}
      </Fold>
    </section>
  );
}

export function DeskProviders({ model: m }: { model: ProvidersModel }) {
  const { providers, task } = m;
  const items = [...(providers.data?.items || [])].sort(
    (a, b) =>
      Number(b.provider_id === "openai") - Number(a.provider_id === "openai"),
  );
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
                {task.pending && <Spinner />} 模型验证 ·{" "}
                {taskLabel(task.data?.state)}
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
              验证会产生少量费用。取消后仍需核对已发送的请求。
            </p>
            {task.error && (
              <ErrorBox message={task.error} retry={task.reload} />
            )}
          </section>
        )}
        {providers.loading && !providers.data ? (
          <Loading />
        ) : items.length ? (
          <div className="two">
            {items.map((p) => (
              <Provider key={p.provider_id} model={m} provider={p} />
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
              ["每日预算", limits ? limits.daily_budget_usd + " USD" : "未知"],
              ["每日请求上限", limits?.daily_request_limit ?? "未知"],
            ]}
          />
          <p className="sub">
            两家服务共用实例预算。验证会产生费用，实际账单以供应商为准。停用或清除凭据后仍可读取本机历史对话。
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
