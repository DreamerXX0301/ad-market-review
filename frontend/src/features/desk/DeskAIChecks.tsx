import { hosted } from "../../lib/deployment";
import { type ClipboardEvent, type DragEvent } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import {
  attachmentAccept,
  attachmentLimits,
  attachmentSize,
  attachmentLimitLabel,
} from "../ai/aiAttachments";
import { canGenerate, composerModelLabel } from "../ai/aiState";
import { Drawer } from "./DeskControls";
import { Metrics, Note } from "./Prototype";

export const sandboxAI = import.meta.env.VITE_DESK_PREVIEW === "1";
export type CheckPanel = "files" | "scope" | "model" | "loop";
export function fileActions(m: Model) {
  return {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      if (e.dataTransfer.files.length) {
        e.preventDefault();
        void m.addFiles(Array.from(e.dataTransfer.files));
      }
    },
    onPaste: (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData.files).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (files.length) {
        e.preventDefault();
        void m.addFiles(files);
      }
    },
  };
}

export function ModelSelect({
  model: m,
  compact = false,
}: {
  model: Model;
  compact?: boolean;
}) {
  return (
    <select
      aria-label="对话模型"
      className="select"
      value={m.providerId}
      title={
        m.provider
          ? `${m.provider.name} · ${m.provider.model}。切换模型后新开对话，保留当前输入`
          : m.modelPlaceholder
      }
      disabled={
        m.pending ||
        !!m.continuationId ||
        m.readingFiles ||
        m.providers.loading ||
        !!m.providers.error ||
        !m.providers.data?.items.length
      }
      onChange={(e) => {
        m.setProviderId(e.target.value);
        m.newSession(true);
      }}
    >
      {!m.providerId && (
        <option value="" disabled>
          {m.modelPlaceholder}
        </option>
      )}
      {(m.providers.data?.items || []).map((item) => (
        <option
          key={item.provider_id}
          value={item.provider_id}
          title={`${item.name} · ${item.model}`}
        >
          {compact
            ? composerModelLabel(item)
            : `${item.name} · ${item.model}` +
              (canGenerate(item)
                ? ""
                : item.configured
                  ? " · 未启用"
                  : " · 未配置")}
        </option>
      ))}
    </select>
  );
}

export function FileInput({
  model: m,
  visible = false,
}: {
  model: Model;
  visible?: boolean;
}) {
  const accept = attachmentAccept(m.provider);
  return (
    <input
      type="file"
      ref={visible ? undefined : m.fileRef}
      accept={accept}
      multiple
      aria-label={
        m.provider?.capabilities?.images ? "选择图片或文件" : "选择文字附件"
      }
      hidden={!visible}
      disabled={
        m.pending ||
        !accept ||
        m.readingFiles ||
        m.attachments.length >= attachmentLimits(m.provider).count
      }
      onChange={(e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = "";
        void m.addFiles(files);
      }}
    />
  );
}
export function Files({
  model: m,
  onConfirm,
}: {
  model: Model;
  onConfirm?: () => void;
}) {
  return (
    <>
      {(m.readingFiles || m.attachmentError || m.attachmentProblem) && (
        <p
          role={m.readingFiles ? "status" : "alert"}
          className="ui-ask-warning ui-file-warning"
        >
          {m.readingFiles
            ? "正在读取附件…"
            : m.attachmentError || m.attachmentProblem}
          {!m.readingFiles && m.attachmentError && (
            <button
              className="link ai-confirm-attachment"
              type="button"
              onClick={() => {
                m.setAttachmentError("");
                onConfirm?.();
                m.restoreEditor();
              }}
            >
              {m.attachments.length || m.chosenFiles.length
                ? "只用已添加的文件"
                : "不带附件继续"}
            </button>
          )}
        </p>
      )}
      {!!m.attachments.length && (
        <div className="elastic" aria-label="待发送附件">
          {m.attachments.map((item) => (
            <div className="ui-ask-file" key={item.id}>
              {item.input.media_type.startsWith("image/") ? (
                <img
                  src={
                    "data:" +
                    item.input.media_type +
                    ";base64," +
                    item.input.data_base64
                  }
                  alt={item.input.name}
                />
              ) : (
                <FileText size={19} />
              )}
              <span>
                <b>{item.input.name}</b>
                <small>
                  {attachmentSize(item.size)}
                  {item.input.media_type === "application/pdf" ||
                  item.input.name.toLowerCase().endsWith(".docx")
                    ? " · 仅正文"
                    : ""}
                </small>
              </span>
              <button
                type="button"
                className="icon small"
                disabled={m.pending || m.readingFiles || m.submitting}
                aria-label={"移除 " + item.input.name}
                data-remove-file=""
                onClick={(event) =>
                  m.removeAttachment(item.id, event.currentTarget)
                }
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** A single forecast card always includes both inputs. Partial selection never
 * authorizes it. The controller also revokes consent before the next paint. */
export function useForecastChoice(m: Model) {
  const locked = !m.allowed || m.pending || m.readingFiles || sandboxAI;
  return (
    <>
      {m.offerForecast ? (
        <div className="stack">
          {m.forecastInputs.map(({ key, title, checked, set }) => (
            <label key={key} className="ui-check">
              <input
                type="checkbox"
                autoComplete="off"
                checked={checked}
                disabled={locked}
                onChange={(e) => set(e.target.checked)}
              />
              {title}
            </label>
          ))}
          <Note
            warm={
              !m.reviewForecast && m.forecastInputs.some((item) => item.checked)
            }
          >
            {m.reviewForecast
              ? "本次发送会申请预测并记录下一交易日的主线延续概率。"
              : "两项同时勾选才启用本次预测。未全部勾选时按普通完整复盘发送。"}
          </Note>
        </div>
      ) : (
        <Note>
          {m.reviewOpening && m.budgetDay
            ? "所选日期仅供回看。"
            : "当前问题不符合预测授权范围。"}
          仅在北京时间当天的完整复盘首问，且正式收盘榜有效时，才能授权预测。
        </Note>
      )}
      <p className="sub">
        正式收盘榜最多 3 条，匿名汇总仅统计同一服务和模型近 60
        个收盘日，不含旧对话和预测原文。只留存当日首次有效判断，随对话删除或到期。更换草稿、附件或模型须重新核对。
      </p>
    </>
  );
}
export function AIChecks({
  model: m,
  kind,
  close,
  consent,
}: {
  model: Model;
  kind: CheckPanel;
  close: () => void;
  consent: React.ReactNode;
}) {
  const limits = attachmentLimits(m.provider),
    used = m.attachments.reduce((sum, v) => sum + v.size, 0);
  const title = {
    files: "检查附件",
    scope: "复盘资料的授权范围",
    model: "模型设置",
    loop: "回答过程与引用",
  }[kind];
  const config = m.provider?.limits;
  const caps = m.provider?.capabilities;
  const full =
    m.marketScopeDraft === "full_review" ||
    m.session?.context?.market_scope === "full_review";
  const outputTokens = full
    ? caps?.review_output_tokens
    : caps?.answer_output_tokens;
  return (
    <Drawer
      title={title}
      close={close}
      classes="ui-ask"
      actions={
        <>
          {kind === "model" && m.onConfigure && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                close();
                m.onConfigure?.();
              }}
            >
              前往模型设置
            </button>
          )}
          <button
            className="btn solid"
            data-return-to-editor=""
            type="button"
            onClick={close}
          >
            完成
          </button>
        </>
      }
    >
      {kind === "files" ? (
        <div className="stack" {...fileActions(m)}>
          <Note>
            选文件时只在本页读取。点「核对本轮材料」会传给当前实例计算用量，不调用模型。发送受理后随对话保存，草稿不含附件。
          </Note>
          <ModelSelect model={m} />
          <Note warm={!caps?.images}>
            {!caps
              ? "请选择模型以核对可用附件。"
              : caps.images
                ? "本应用允许当前模型接收 PNG、JPEG 和 WebP。模型文字测试不包含图片，识图结果需另行核对。"
                : "本应用未对当前模型开放图片输入。可提取文字后提交，或手动切换支持图片的模型。"}
          </Note>
          <label className="ui-field ui-drop">
            <Paperclip size={19} />
            {caps?.images ? "选择、拖入文件或粘贴图片" : "选择或拖入文字附件"}
            <FileInput model={m} visible />
          </label>
          <Files model={m} onConfirm={close} />
          <Metrics
            rows={[
              ["文件数", m.attachments.length + " / " + limits.count],
              [
                "合计",
                (used / 1048576).toFixed(2) +
                  " / " +
                  attachmentLimitLabel(limits.total),
              ],
              ["单个上限", attachmentLimitLabel(limits.one)],
            ]}
          />
          {caps && (
            <p className="sub">
              {caps.text_files &&
                "支持纯文本、Markdown、CSV、TSV、JSON 和 DOCX。DOCX 仅读正文。"}
              {caps.pdf &&
                `PDF 仅读正文${caps.max_pdf_pages ? "，最多 " + caps.max_pdf_pages + " 页" : ""}，扫描页和图表无法提取。`}
              {caps.max_text_bytes &&
                `本轮提取文字合计最多 ${caps.max_text_bytes / 1024} KiB。`}
              {caps.max_session_bytes &&
                `每段对话附件合计最多 ${caps.max_session_bytes / 1048576} MiB。`}
            </p>
          )}
        </div>
      ) : kind === "scope" ? (
        consent
      ) : kind === "model" ? (
        <>
          <ModelSelect model={m} />
          <Note>
            {sandboxAI
              ? "本机联调副本不调用外部模型。"
              : hosted && m.modelGuide
                ? "站点暂未启用可用模型。"
                : m.modelGuide?.description ||
                  "提交会使用所选服务和模型，可能产生费用。"}
            {m.continuationId
              ? "续答沿用本对话的模型，切换前请先取消续答。"
              : "切换模型会开启新对话，保留输入，旧会话仍由原模型绑定。"}
          </Note>
          <Metrics
            rows={[
              ["每日预算", config ? config.daily_budget_usd + " 美元" : "—"],
              ["每日请求", config ? config.daily_request_limit + " 次" : "—"],
              ["常规等待", config ? config.timeout_seconds + " 秒" : "—"],
              [
                full ? "完整复盘正文上限" : "常规正文上限",
                outputTokens ? outputTokens + " 令牌" : "—",
              ],
            ]}
          />
          <p className="sub">
            {hosted
              ? "模型接入由站点管理。"
              : "保存配置、验证模型、启用和清除凭据均在数据源与模型中操作。"}
          </p>
        </>
      ) : (
        <>
          {[
            [
              "提问与计费",
              "确认模型、附件与资料授权。发送可用 Ctrl 或 ⌘ + Enter。" +
                m.sourceLabel +
                "。已发的请求可能计费，打开资料范围可先核对初始材料与预算。",
            ],
            [
              "生成与停止",
              "向上查看来源会暂停跟随。点击回到最新后继续跟随。停止会保留已收到的部分并标注未完成。",
            ],
            [
              "断流与恢复",
              "重新读取只获取已有任务和对话记录。收到输出上限或中断提示后，可在最近片段末尾准备续答，确认发送才会开启可能计费的新一轮。",
            ],
            [
              "长对话与节选",
              "正文最多带入 4 条历史消息，文字窗口为 8 KiB。长回答可能保留首尾节选。追问默认不带旧文件，可在资料范围逐个选择，或只用当前输入。续答只带原问题和最新断点等文字。",
            ],
            [
              "复核与训练",
              "经本次授权的完整复盘可记录预测，后续用正式收盘榜核验。近 60 个收盘日的匿名汇总需另行授权带入。上下文节选和案例复核都不会训练模型或修改权重。",
            ],
            [
              "查看证据",
              "展开本轮资料，核对来源、时点、未读项和精简记录。数字冲突或待核时，原回答默认收起。展开费用可以逐次核对用量，估算金额仍待服务商账单确认。",
            ],
            [
              "历史与删除",
              "按全部、个股、复盘查找历史对话。当前实例默认保留 30 天，可保留或确认删除。",
            ],
          ].map(([k, v]) => (
            <div className="vlist" key={k}>
              <h3>{k}</h3>
              <p className="sub">{v}</p>
            </div>
          ))}
        </>
      )}
    </Drawer>
  );
}
