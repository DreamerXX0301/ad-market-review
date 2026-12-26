import { useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../../components/UI";
import { Copy, ListRestart, Text } from "lucide-react";
import { dateTime } from "../../lib/format";
import type { AIWorkspaceModel } from "./AIWorkspace";
import {
  aiReason,
  copyAnswer,
  reviewWarning,
  rejectedCitations,
  aiSourceLabel,
  archivedNewsSources,
  failedTask,
  itemText,
  metricSummary,
  plainText,
  chatAnswerText,
  chatSessionTitle,
  nativeWebSources,
  safeHttpUrl,
} from "./aiState";
import type { AIContext, AIItem, AIMessage } from "./aiTypes";
import AIAnswerText from "./AIAnswerText";
import AIReceipt from "./AIReceipt";
import { attachmentSize, safeAttachmentUrl } from "./aiAttachments";

// An archived message has its own receipt and actions. Keep the cause
// separate so an estimated charge is never also described as unknown.
function breakReason(code?: string) {
  if (code === "timeout") return "本次回答超时。";
  if (code === "network_error") return "模型连接中断。";
  if (code === "interrupted_manual_retry") return "本次调用已中断。";
  if (code === "incomplete_response") return "未收到模型完整的结束确认。";
  if (code === "invalid_response") return "模型返回的内容未通过完整性核对。";
  return aiReason(code);
}

export function AIHistorySelection({
  model,
  onReturn,
}: {
  model: AIWorkspaceModel;
  onReturn: () => void;
}) {
  const session = model.session;
  if (
    !session ||
    model.filteredHistory.some((r) => r.session_id === session.session_id)
  )
    return null;
  return (
    <button
      type="button"
      className="link ai-history-selection"
      aria-current="true"
      onClick={onReturn}
    >
      <span>当前对话 · 未列在本页结果里</span>
      <strong>{chatSessionTitle(session)}</strong>
    </button>
  );
}

export function AIToolProgress({ model: m }: { model: AIWorkspaceModel }) {
  const [open, show] = useState(false);
  const tools = m.live.tools || [];
  if (!tools.length || !m.pending) return null;
  return (
    <>
      <button
        type="button"
        className="link ai-open-tools"
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        本轮资料查询 · {tools.length} 项
      </button>
      {open && m.active && (
        <Modal title="本轮资料查询" onClose={() => show(false)}>
          <ol className="modal-body ai-tool-progress">
            {tools.map((v, i) => (
              <li key={v.call_id || i}>
                <b>{v.label}</b>
                <span>
                  {v.date} ·{" "}
                  {v.state === "running"
                    ? "查询中"
                    : v.state === "failed"
                      ? "未能取得"
                      : v.summary || "已返回"}
                </span>
              </li>
            ))}
          </ol>
        </Modal>
      )}
    </>
  );
}

export function AIComposerError({ message }: { message: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // The options can already be scrolled down to the forecast or file controls.
  // Reveal the new rejection locally, leaving the transcript and focus alone.
  useLayoutEffect(() => {
    const panel = ref.current?.parentElement;
    if (message && panel) panel.scrollTop = 0;
  }, [message]);
  return message ? (
    <p className="ai-submit-error" role="alert" ref={ref} tabIndex={0}>
      {message}
    </p>
  ) : null;
}

export function AIComposerNotice({ model: m }: { model: AIWorkspaceModel }) {
  if (m.unconfirmed)
    return (
      <div className="ai-composer-notice ai-recovery" role="status">
        <strong>
          {m.recovered
            ? "已找到本次任务，请勿重复发送"
            : "提交回执中断，可能已受理"}
        </strong>
        <span>
          {m.lookupState === "checking"
            ? "正在查收原任务，不会重新提交。"
            : m.lookupState === "absent"
              ? "暂未查到记录，原请求可能仍在途中。请先核对历史，同一问题可用原标识再试。"
              : m.lookupState === "error"
                ? "查收失败。请检查连接，恢复后再查。"
                : m.recovered
                  ? "打开原任务不会重发。已受理的请求可能计费。"
                  : "请查收原请求后再发。查收不调用模型。"}
        </span>
        {m.storageNeeded && (
          <span>此浏览器无法暂存请求标识，请在离开前完成核对。</span>
        )}
        <div className="ai-recovery-actions">
          {m.recovered ? (
            <>
              <button
                type="button"
                className="btn small primary"
                onClick={m.resumeTask}
              >
                打开原任务
              </button>
              <button type="button" className="link" onClick={m.skipSubmission}>
                已核对，保留输入
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn small"
              disabled={m.lookupState === "checking"}
              onClick={() => void m.lookup()}
            >
              查找本次任务
            </button>
          )}
          {m.lookupState === "absent" && (
            <>
              <button
                type="button"
                className="btn small"
                onClick={m.reuseSubmission}
              >
                用原标识准备重试
              </button>
              <button
                type="button"
                className="link"
                title="新提交可能重复计费"
                onClick={m.skipSubmission}
              >
                已核对历史，放弃找回
              </button>
            </>
          )}
        </div>
      </div>
    );
  if (m.atCapacity)
    return (
      <div className="ai-composer-notice" role="status">
        <div>
          <strong>
            已用 {m.displayed.length} / {m.messageLimit}{" "}
            条消息，剩余位置不足一问一答，本对话无法继续提问或续答。
          </strong>
          <button
            type="button"
            className="btn small"
            disabled={m.readingFiles}
            onClick={() => {
              m.newSession(true);
              m.inputRef.current?.focus();
            }}
          >
            保留输入并新建对话
          </button>
        </div>
        请按需把原问题和回答末段放入输入框。新对话只保留当前输入、所选附件和出处，不继承历史或续答断点。手动发送可能产生费用。
      </div>
    );
  if (!m.continuationId) return null;
  return (
    <div className="ai-composer-notice" role="status">
      <div>
        <strong>
          {m.continuation ? "准备续答 · 尚未发送" : "断点已变化，请重新核对"}
        </strong>
        <button
          type="button"
          className="link"
          disabled={m.submitting}
          onClick={m.cancelContinuation}
        >
          取消续答
        </button>
      </div>
      {m.continuation && (
        <>
          <q>{Array.from(m.continuation.text).slice(-72).join("")}</q>
          发送续答会开启可能计费的新一轮，带入原问题和上次回答末段。仅查站内资料，不重发旧附件，也不沿用预测授权。
        </>
      )}
    </div>
  );
}

function AnswerActions({
  message,
  plain,
  toggle,
}: {
  message: AIMessage;
  plain: boolean;
  toggle: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const warning = reviewWarning(message);
  const reads: AIItem[] = message.source_context?.tool_results || [];
  const hasSources = !!(
    nativeWebSources(message).length ||
    archivedNewsSources(message).length ||
    reads.some((item) => item.evidence?.length)
  );
  const hasNotes = hasSources || reads.length > 0;
  async function copy(withSources = true) {
    try {
      await navigator.clipboard.writeText(copyAnswer(message, withSources));
      setCopyStatus("已复制");
    } catch {
      setCopyStatus("复制受限，请选中文字复制");
    }
  }
  return (
    <div className="ai-answer-actions">
      <button
        type="button"
        className="link"
        onClick={toggle}
        aria-pressed={plain}
      >
        <Text size={14} aria-hidden="true" />
        {plain ? "排版阅读" : "查看原文"}
      </button>
      <button type="button" className="link" onClick={() => void copy()}>
        <Copy size={14} aria-hidden="true" />
        {message.partial
          ? "复制片段（含提示）"
          : warning
            ? "带核对提示复制"
            : hasSources
              ? "带来源复制"
              : hasNotes
                ? "带资料说明复制"
                : "复制回答"}
      </button>
      {!warning && hasNotes && (
        <button type="button" className="link" onClick={() => void copy(false)}>
          仅复制正文
        </button>
      )}
      <span role="status">{copyStatus}</span>
    </div>
  );
}

function CompactReferences({
  evidenceIds,
  metricIds,
  context,
}: {
  evidenceIds: string[];
  metricIds: string[];
  context: AIContext;
}) {
  return (
    <ul className="ai-compact-references">
      {evidenceIds
        .map((id) => context.evidence?.find((item) => item.evidence_id === id))
        .filter((item): item is AIItem => !!item)
        .map((item: AIItem) => (
          <li key={item.evidence_id}>
            <strong>{itemText(item)}</strong>
            <span>
              {aiSourceLabel(item.source)}
              {item.dates?.report_period || item.report_period
                ? ` · ${plainText(item.dates?.report_period || item.report_period)}`
                : ""}
            </span>
          </li>
        ))}
      {metricIds
        .map((id) => context.metrics?.find((item) => item.metric_id === id))
        .filter((item): item is AIItem => !!item)
        .map((item: AIItem) => (
          <li key={item.metric_id}>
            <strong>{metricSummary(item)}</strong>
            <span>
              {plainText(
                item.as_of || context.metric_defaults?.as_of || context.as_of,
                "",
              )}
              {item.scope ? ` · ${plainText(item.scope)}` : ""}
            </span>
          </li>
        ))}
    </ul>
  );
}

export function AIMessageView({
  message,
  context,
  onAsk,
  onContinue,
  originalQuestion,
  suggestionsDisabled = false,
  presentation,
}: {
  presentation?: {
    heading?: React.ReactNode;
    beforeAnswer?: React.ReactNode;
    question?: React.ReactNode;
    actions?: React.ReactNode;
    localReference?: (token: string) => React.ReactNode;
  };
  message: AIMessage;
  context: AIContext;
  onAsk?: (question: string) => void;
  onContinue?: (message: AIMessage) => void;
  originalQuestion?: string;
  suggestionsDisabled?: boolean;
}) {
  const [plain, setPlain] = useState(false);
  const result = message.interpretation;
  const assistant = message.role === "assistant";
  const agent = assistant && message.response_type === "agent_answer";
  const webAnswer = assistant && message.response_type === "web_answer";
  const streaming = message.state === "streaming";
  const confirming = message.state === "confirming";
  const history = message.source_context?.history_window;
  const orphan =
    !assistant &&
    (message.task_state === "cancelled" || failedTask(message.task_state));
  const stopped =
    message.state === "cancelled" || message.task_state === "cancelled";
  const cost = message.cost;
  const costNotice =
    cost?.state === "not_sent"
      ? "未发出模型请求。"
      : cost?.state === "estimated" && cost.amount != null
        ? "本轮估算费用 " + cost.amount + " 美元。"
        : "本轮可能已计费，费用待核。";
  const incomplete =
    assistant &&
    !streaming &&
    (message.partial === true ||
      message.state === "cancelled" ||
      failedTask(message.state));
  const folded = !!(
    assistant &&
    (!incomplete || rejectedCitations(message)) &&
    !streaming &&
    !confirming &&
    reviewWarning(message)
  );
  const modern = Array.isArray(result?.answer);
  const blocks: AIItem[] = modern ? result!.answer : [];
  const claims = (result?.selected_claim_ids || [])
    .map((id: string) => context.claims?.find((item) => item.claim_id === id))
    .filter((item: AIItem | undefined): item is AIItem => !!item) as AIItem[];
  const evidenceIds = [
    ...new Set<string>(
      modern
        ? blocks.flatMap((block) => block.evidence_ids || [])
        : [
            ...claims.flatMap((claim) => claim.evidence_ids || []),
            ...(result?.hypotheses || []).flatMap((item: AIItem) => [
              ...(item.supporting_evidence_ids || []),
              ...(item.counter_evidence_ids || []),
            ]),
            ...(result?.questions || []).flatMap(
              (item: AIItem) => item.evidence_ids || [],
            ),
          ],
    ),
  ];
  const metricIds = [
    ...new Set<string>(
      modern
        ? blocks.flatMap((block) => block.metric_refs || [])
        : (result?.hypotheses || []).flatMap(
            (item: AIItem) => item.metric_refs || [],
          ),
    ),
  ];
  const sources = nativeWebSources(message);
  const newsSources = assistant ? archivedNewsSources(message) : [];
  const hasSources =
    sources.length > 0 ||
    newsSources.length > 0 ||
    evidenceIds.length > 0 ||
    metricIds.length > 0;
  return (
    <article
      className={`ai-message ${assistant ? "is-assistant" : "is-user"}`}
      data-message-id={message.message_id}
    >
      <div className="ai-message-heading">
        {presentation?.heading ?? (
          <strong>{assistant ? "AI 助手" : "你"}</strong>
        )}
        {message.continue_from_message_id && <span>续答请求</span>}
        {assistant && history?.continued && <span>续答</span>}
        <time>{dateTime(message.created_at_ms)}</time>
        {streaming && <span>正在回答</span>}
        {confirming && <span>待回读核对</span>}
        {message.state === "sending" && <span>发送中</span>}
      </div>
      {!assistant && !!message.attachments?.length && (
        <div className="ai-message-attachments" aria-label="消息附件">
          {message.attachments.map((item) => {
            const url = safeAttachmentUrl(item.content_url);
            const body = (
              <>
                <span className="ai-attachment-caption">
                  <strong>{item.name}</strong>
                  <small>
                    {attachmentSize(item.size)}
                    {item.text_only ? " · 已读取正文" : ""}
                    {item.page_count ? ` · ${item.page_count} 页` : ""}
                  </small>
                </span>
              </>
            );
            return url ? (
              <a
                className={`ai-attachment-card ${item.kind === "image" ? "is-image" : ""}`}
                key={item.attachment_id}
                href={url}
                target="_blank"
                rel="noreferrer"
                title={`查看 ${item.name}`}
              >
                {item.kind === "image" && (
                  <img src={url} alt={item.name} loading="lazy" />
                )}
                {body}
              </a>
            ) : (
              <div className="ai-attachment-card" key={item.attachment_id}>
                {body}
              </div>
            );
          })}
        </div>
      )}
      {!streaming &&
        !confirming &&
        (orphan || assistant) &&
        !presentation?.beforeAnswer &&
        (message.receipt || message.source_context?.answer_review) && (
          <AIReceipt message={message} />
        )}
      {presentation?.beforeAnswer}
      {incomplete && !message.receipt && message.has_fragment !== false && (
        <div className="ai-incomplete-note" role="status">
          <strong>{stopped ? "回答已停止" : "回答未完成"}</strong>
          <p>
            {message.reason_code &&
              !stopped &&
              breakReason(message.reason_code)}
            已生成的片段仅供核对。
          </p>
        </div>
      )}
      {incomplete && message.has_fragment === false ? null : streaming ? (
        <div className="ai-stream-text" aria-busy="true">
          <AIAnswerText text={message.text} />
          <span className="ai-stream-cursor" aria-label="正在回答" />
        </div>
      ) : folded ? (
        <details className="ai-review-original">
          <summary>
            {incomplete ? "展开未通过引用核验的片段" : "展开待核原回答"}
          </summary>
          {plain ? (
            <pre className="ai-answer-plain">{message.text}</pre>
          ) : (
            <AIAnswerText
              message={message}
              localReference={presentation?.localReference}
            />
          )}
          <AnswerActions
            message={message}
            plain={plain}
            toggle={() => setPlain(!plain)}
          />
        </details>
      ) : plain ? (
        <pre className="ai-answer-plain">{message.text}</pre>
      ) : agent || webAnswer ? (
        <AIAnswerText
          message={message}
          localReference={presentation?.localReference}
        />
      ) : modern ? (
        <div className="ai-answer-body">
          {blocks.map((block, index) => (
            <section key={index}>
              {block.heading && <h4>{plainText(block.heading)}</h4>}
              <AIAnswerText text={chatAnswerText(block, context)} />
            </section>
          ))}
        </div>
      ) : result ? (
        <>
          <AIAnswerText text={plainText(result.summary, "本次未返回回答")} />
          {(result.hypotheses?.length > 0 || result.questions?.length > 0) && (
            <details className="ai-message-more">
              <summary>展开完整回答</summary>
              {(result.hypotheses || []).map((item: AIItem, index: number) => (
                <section key={index}>
                  <AIAnswerText text={plainText(item.text)} />
                  <p>{plainText(item.open_question)}</p>
                </section>
              ))}
              {!!result.questions?.length && (
                <ol>
                  {result.questions.map((item: AIItem, index: number) => (
                    <li key={index}>{plainText(item.text)}</li>
                  ))}
                </ol>
              )}
            </details>
          )}
        </>
      ) : assistant ? (
        <AIAnswerText
          text={plainText(
            message.text,
            incomplete ? "这次没有完成回答。" : "本次暂无回答",
          )}
        />
      ) : (
        (presentation?.question ?? (
          <p className="ai-message-text">
            {plainText(
              message.text,
              incomplete ? "这次没有完成回答。" : "本次暂无回答",
            )}
          </p>
        ))
      )}
      {(incomplete || orphan) && (
        <div className="ai-answer-break">
          <div>
            <strong>
              {orphan || message.has_fragment === false
                ? stopped
                  ? "已停止，未生成回答"
                  : "未收到回答"
                : "回答在此结束，尚未完成"}
            </strong>
            <p>
              {stopped
                ? ""
                : breakReason(message.reason_code || message.task_reason_code)}
              {message.source_context?.archive_reduced &&
                message.reason_code !== "archive_limit" &&
                aiReason("archive_limit")}
              {!message.receipt && costNotice}不会自动重发。
            </p>
          </div>
          {incomplete && message.can_continue && onContinue && (
            <button
              type="button"
              className="btn small"
              disabled={suggestionsDisabled}
              onClick={() => onContinue(message)}
            >
              <ListRestart size={15} aria-hidden="true" />
              准备续答
            </button>
          )}
          {(orphan ||
            (incomplete && originalQuestion && !message.can_continue)) &&
            onAsk && (
              <button
                type="button"
                className="link"
                disabled={suggestionsDisabled}
                onClick={() => onAsk(originalQuestion || message.text)}
              >
                重新编辑问题
              </button>
            )}
        </div>
      )}
      {assistant && !streaming && !confirming && hasSources && (
        <details className="ai-answer-sources">
          <summary>来源</summary>
          <CompactReferences
            evidenceIds={evidenceIds}
            metricIds={metricIds}
            context={context}
          />
          {newsSources.length > 0 && (
            <ol className="ai-native-sources" aria-label="站内归档原文">
              {newsSources.map(({ url, title, source }) => (
                <li key={JSON.stringify([url, title])}>
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {title}
                  </a>
                  {source && <span>{source} · 站内归档</span>}
                </li>
              ))}
            </ol>
          )}
          {sources.length > 0 && (
            <ol className="ai-native-sources">
              {sources.map((source) => (
                <li key={`${source.source_id}:${source.url}`}>
                  <a
                    href={safeHttpUrl(source.url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {plainText(source.title, "网页来源")}
                  </a>
                  <span>
                    {source.accessed_at_ms != null
                      ? `查询于 ${dateTime(source.accessed_at_ms)}`
                      : ""}
                    {source.published_at != null
                      ? ` · 发布于 ${dateTime(source.published_at)}`
                      : " · 发布日期未知"}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </details>
      )}
      {assistant &&
        history &&
        (history.excerpted ||
          history.omitted_messages > 0 ||
          history.attachments_omitted) && (
          <p className="ai-answer-context">
            本轮带入 {history.included_messages} 条历史消息
            {history.excerpted ? "，含节选" : ""}
            {history.omitted_messages > 0
              ? `，另有 ${history.omitted_messages} 条未带入`
              : ""}
            {history.attachments_omitted ? "，部分或全部旧附件未带入" : ""}。
          </p>
        )}
      {(agent || webAnswer) &&
        !folded &&
        !streaming &&
        !confirming &&
        message.has_fragment !== false &&
        message.text && (
          <AnswerActions
            message={message}
            plain={plain}
            toggle={() => setPlain(!plain)}
          />
        )}
      {presentation?.actions}
      {modern && result!.follow_up_questions?.length > 0 && onAsk && (
        <div className="ai-suggestions" aria-label="建议继续问">
          {result!.follow_up_questions.map(
            (question: string, index: number) => (
              <button
                type="button"
                key={index}
                disabled={suggestionsDisabled}
                onClick={() => onAsk(question)}
              >
                {question}
              </button>
            ),
          )}
        </div>
      )}
    </article>
  );
}
