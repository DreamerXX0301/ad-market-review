import { useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  Database,
  Files,
  ShieldCheck,
} from "lucide-react";
import { Modal } from "../../components/UI";
import { attachmentSize } from "./aiAttachments";
import type { AIWorkspaceModel } from "./AIWorkspace";
import type { HistoryFileRef, PastAttachment } from "./aiTypes";

const sameFile = (a: HistoryFileRef, b: HistoryFileRef) =>
  a.message_id === b.message_id && a.attachment_id === b.attachment_id;

export default function AIMaterials({
  model: m,
  disabled = false,
  compact = false,
}: {
  compact?: boolean;
  model: AIWorkspaceModel;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const past = m.materials?.files || [];
  const previous = m.onlyCurrent ? 0 : m.materials?.recent_messages || 0;
  const continuation = !!m.continuationId;
  const locked = m.pending || m.checking || m.readingFiles;
  const summary = continuation
    ? "原问与回答末段"
    : m.onlyCurrent
      ? "仅用当前输入"
      : previous
        ? `最多 ${previous} 条历史文字`
        : "本次输入";
  const files = `新文件 ${m.attachments.length} · 旧文件 ${m.chosenFiles.length}/${past.length}`;
  const names = m.attachments.map((file) => file.input.name).join("、");
  const detail = [summary, files, names].filter(Boolean).join(" · ");
  const preview = m.preview;
  function select(file: PastAttachment, checked: boolean) {
    m.setHistoryFiles((values) =>
      checked
        ? [
            ...values,
            { message_id: file.message_id, attachment_id: file.attachment_id },
          ]
        : values.filter((v) => !sameFile(v, file)),
    );
  }
  return (
    <>
      <button
        type="button"
        className="ai-material-line"
        aria-label={`资料范围 · ${detail}`}
        title={detail}
        onClick={(event) => {
          // Some pointer activations do not focus a button. Give the dialog
          // a stable opener even after the last selected file is removed.
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
        aria-haspopup="dialog"
      >
        {compact ? (
          <>
            <Database size={16} />
            <span className="ia-scope-name">
              {m.localOnly || !m.canSearch ? "本地资料" : "资料范围"}
              {m.chosenFiles.length ? " · " + m.chosenFiles.length : ""}
            </span>
            <ChevronDown size={13} />
          </>
        ) : (
          <>
            <span className="ai-material-link">
              <Files size={14} aria-hidden="true" />
              资料范围
            </span>
            <span>
              <span className="ai-material-full">
                {summary} · {files}
              </span>
              <span className="ai-material-short">
                {continuation
                  ? "续答文字"
                  : m.onlyCurrent
                    ? "仅当前"
                    : `历史 ` + previous}
                {m.attachments.length && past.length
                  ? ` · 新 ${m.attachments.length} · 旧 ${m.chosenFiles.length}`
                  : m.attachments.length
                    ? ` · 新文件 ${m.attachments.length}`
                    : past.length
                      ? ` · 旧文件 ${m.chosenFiles.length}`
                      : ""}
              </span>
              {names && <bdi className="ai-current-filenames">{names}</bdi>}
            </span>
            <ChevronRight size={15} aria-hidden="true" />
          </>
        )}
      </button>
      {preview && (!preview.fits || !preview.budget_fits) && (
        <p className="ai-scope-alert" role="alert">
          {preview.fits
            ? "首笔预算或请求次数不足，请先核对限额。"
            : "初始材料超限，请减少历史文字或附件。"}
        </p>
      )}
      {open && m.active && (
        <Modal
          title="本轮资料范围"
          onClose={() => setOpen(false)}
          actions={
            <button
              type="button"
              className="btn"
              data-return-to-editor=""
              onClick={() => setOpen(false)}
            >
              返回编辑
            </button>
          }
        >
          <div className="modal-body ai-material-body">
            <div className="ai-material-info">
              <b>
                {m.provider?.name || "尚未选择服务"} ·{" "}
                {m.provider?.model || "待配置"}
              </b>
              <p>
                {m.sourceLabel}
                。发送后，所选服务会处理问题、勾选的材料和获准读取的资料，可能产生费用。
              </p>
              {m.offerForecast && (
                <p className={m.partialForecast ? "ai-scope-alert" : undefined}>
                  {m.reviewForecast
                    ? "两项均已勾选。发送后申请登记次日判断，是否登记以本轮回执为准。"
                    : m.partialForecast
                      ? "仅勾选一项。本次只做完整复盘，不会申请登记次日判断。"
                      : "次日预测默认关闭。本次只做完整复盘。"}
                </p>
              )}
              {m.canSearch && (
                <label>
                  <input
                    type="checkbox"
                    checked={m.localOnly}
                    disabled={locked}
                    onChange={(e) => m.setLocalOnly(e.target.checked)}
                  />
                  本轮只查站内资料，关闭网页检索
                </label>
              )}
            </div>
            <section>
              <h4>对话上下文</h4>
              {continuation ? (
                <p>
                  续答仅带原问题与上次未完成的回答末段，不带旧附件或预测授权。
                </p>
              ) : !m.session ? (
                <p>
                  新对话没有历史消息。页面的日期、对象或时点将作为查询条件。
                </p>
              ) : (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={m.onlyCurrent}
                      disabled={locked}
                      onChange={(e) => m.setOnlyCurrent(e.target.checked)}
                    />
                    仅用当前输入，不带历史文字或旧文件
                  </label>
                  <p>
                    {m.onlyCurrent
                      ? "当前会话的日期与页面对象仍生效。需要清空出处时可新建空白对话。"
                      : `本轮最多带 ${previous} 条历史文字${m.materials?.excerpted ? "，包含节选" : ""}。历史文字可能提到附件，不代表文件会再次发送。`}
                  </p>
                </>
              )}
            </section>
            <section>
              <h4>文件 · {files}</h4>
              <p>
                旧文件默认不带入。只能选择仍在最近有效对话范围内的文件。单次最多
                3 个文件，合计 10 MB。PDF 和 DOCX 仅读取正文。
              </p>
              {m.attachments.map((item) => (
                <div key={item.id} className="ai-material-file">
                  <span>
                    {item.input.name} · {attachmentSize(item.size)} · 本次新增
                  </span>
                  <button
                    type="button"
                    className="link"
                    disabled={m.readingFiles || m.pending || m.submitting}
                    aria-label={"移除本轮文件 " + item.input.name}
                    data-remove-file=""
                    onClick={(event) =>
                      m.removeAttachment(item.id, event.currentTarget)
                    }
                  >
                    移除
                  </button>
                </div>
              ))}
              {past.map((file) => {
                const checked = m.chosenFiles.some((f) => sameFile(f, file));
                const reason = !file.eligible
                  ? "不在可选的历史范围内"
                  : continuation
                    ? "续答不带旧文件"
                    : m.onlyCurrent
                      ? "已排除历史"
                      : !checked &&
                          m.chosenFiles.length + m.attachments.length >= 3
                        ? "已达 3 个文件"
                        : "";
                const position =
                  m.displayed
                    .filter((r) => r.role === "user")
                    .findIndex((r) => r.message_id === file.message_id) + 1;
                return (
                  <label
                    key={file.message_id + ":" + file.attachment_id}
                    className="ai-material-file"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked || !!reason}
                      onChange={(e) => select(file, e.target.checked)}
                    />
                    <span>
                      第 {position} 轮 · {file.name} ·{" "}
                      {attachmentSize(file.size)}
                      {reason && " · " + reason}
                    </span>
                  </label>
                );
              })}
              {m.attachmentProblem && (
                <p role="alert" className="ai-scope-alert">
                  {m.attachmentProblem}
                </p>
              )}
            </section>
            <section>
              <h4>发送前核对</h4>
              <p>
                点击核对会把当前输入和文件提交给本实例计算大小与预留，不会调用模型、创建任务或写入会话。修改内容后需重新核对。
              </p>
              <button
                type="button"
                className="btn"
                disabled={disabled || !m.canSubmit}
                onClick={() => void m.previewMaterials()}
              >
                <ShieldCheck size={15} aria-hidden="true" />
                {m.checking ? "正在核对…" : "核对本轮材料"}
              </button>
              {!m.canSubmit && !m.checking && (
                <p>
                  {m.lengthIssue ||
                    m.attachmentError ||
                    m.attachmentProblem ||
                    (m.pending
                      ? "请等本轮结束。"
                      : m.modelGuide?.title || "请先填写问题并确认模型可用。")}
                </p>
              )}
              {m.previewError && (
                <p className="ai-scope-alert" role="alert">
                  {m.previewError}
                </p>
              )}
              {preview && (
                <div role="status" className="ai-preview-receipt">
                  <strong>
                    {!preview.fits
                      ? "初始材料超限"
                      : !preview.budget_fits
                        ? "首笔预算或次数不足"
                        : "初始材料和首笔预算通过核对"}
                  </strong>
                  <dl>
                    {preview.as_of && (
                      <>
                        <dt>入口观察日</dt>
                        <dd>{preview.as_of}</dd>
                      </>
                    )}
                    {preview.through && (
                      <>
                        <dt>本轮查至</dt>
                        <dd>{preview.through}（资料依实际留存）</dd>
                      </>
                    )}
                    <dt>初始文本</dt>
                    <dd>
                      {preview.input_bytes.toLocaleString()} /{" "}
                      {preview.limit_bytes.toLocaleString()} 字节
                    </dd>
                    <dt>历史文字</dt>
                    <dd>
                      {preview.included_messages} 条
                      {preview.excerpted ? " · 有节选" : ""}
                      {preview.history_excluded_by_date
                        ? " · 已排除较晚记录"
                        : ""}
                    </dd>
                    <dt>文件</dt>
                    <dd>
                      新增 {preview.new_file_count} · 历史{" "}
                      {preview.historical_file_count}
                    </dd>
                    <dt>首笔预留</dt>
                    <dd>{preview.initial_reservation_usd} USD</dd>
                    <dt>今日可用</dt>
                    <dd>
                      {preview.budget_available_usd} USD ·{" "}
                      {preview.remaining_requests} 次
                    </dd>
                    <dt>每轮最多</dt>
                    <dd>{preview.max_model_requests} 笔模型请求</dd>
                  </dl>
                  <p>
                    首笔预留不等于整轮费用。后续资料、图片和搜索按请求另行核算，实际费用以供应商账单为准。
                  </p>
                </div>
              )}
            </section>
          </div>
        </Modal>
      )}
    </>
  );
}
