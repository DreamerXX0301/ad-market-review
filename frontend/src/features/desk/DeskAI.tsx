/** 12-study and 30-study. The composer uses the same consent, task and stream
 * controller as existing chat links and never starts a request on navigation. */
import { useLayoutEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Paperclip,
  Plus,
  Square,
  Upload,
} from "lucide-react";
import { ErrorBox, Loading, useToast } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import { AIMessageView } from "../ai/AIContent";
import { chatSessionTitle } from "../ai/aiState";
import { attachmentLimits } from "../ai/aiAttachments";
import { Head, Paths, Title, Fold } from "./Prototype";
import {
  AIChecks,
  Files,
  FileInput,
  ModelSelect,
  fileActions,
  sandboxAI,
  useForecastChoice,
  type CheckPanel,
} from "./DeskAIChecks";
import {
  questionAnchor,
  questionLength,
  prompts,
  questionTitle,
  type Questions,
} from "./aiQuestions";
import { QuestionEvidence, EvidenceLink } from "./DeskAIContext";
import { QuestionsList } from "./DeskAIHistory";
import "./DeskAI.css";

function Transcript({ model: m }: { model: Model }) {
  return (
    <div className="ui-transcript">
      <div
        className="ai-chat-messages"
        tabIndex={0}
        aria-label="对话消息"
        ref={m.messagesRef}
        onScroll={m.rememberReading}
        onWheel={m.follow.onWheel}
        onTouchStart={m.follow.onTouchStart}
        onTouchMove={m.follow.onTouchMove}
        onKeyDown={m.follow.onKeyDown}
        onPointerDown={m.follow.onPointerDown}
      >
        {m.displayed.map((message) => (
          <AIMessageView
            key={message.message_id}
            message={message}
            context={message.source_context || m.session?.context || {}}
            onAsk={m.suggest}
            suggestionsDisabled={m.pending}
          />
        ))}
      </div>
      {m.follow.showLatest && (
        <button
          type="button"
          className="btn small ui-ask-latest"
          onClick={m.follow.resume}
        >
          <ArrowDown size={14} />
          回到最新
        </button>
      )}
      {!!m.live.tools.length && (
        <Fold title="本轮资料查询" meta={m.live.tools.length + " 项"}>
          {m.live.tools.map((v, i) => (
            <div className="spread" key={v.call_id || i}>
              <b>{v.label}</b>
              <small className="sub">
                {v.date}{" "}
                {v.state === "running"
                  ? "查询中"
                  : v.state === "failed"
                    ? "未能取得"
                    : v.summary || "已返回"}
              </small>
            </div>
          ))}
        </Fold>
      )}
      <div className="ui-ask-status" role="status">
        {m.stopping
          ? "正在停止…"
          : m.pending
            ? m.live.error ||
              (m.live.text && m.live.status === "正在回答…"
                ? ""
                : m.live.status)
            : m.terminal === "cancelled"
              ? "已停止，回答尚未完成"
              : ""}
        {m.pending && m.live.connection === "error" && (
          <button type="button" className="link" onClick={m.live.reconnect}>
            重新连接
          </button>
        )}
      </div>
    </div>
  );
}
export default function DeskAI({
  model: m,
  questions: q,
}: {
  model: Model;
  questions: Questions;
}) {
  const [panel, view] = useState<CheckPanel | null>(null);
  const toast = useToast();
  const consent = useForecastChoice(m);
  const c =
    m.rebased && !m.session
      ? { ...m.rebased }
      : questionAnchor(q.launch, m.session);
  if (!m.session) {
    c.newsContext = m.newsDraft;
    c.marketScope = m.marketScopeDraft;
  }
  const current = { context: c, text: m.text };
  const contextual = c.asOf || c.instrumentId || c.reportId;
  const disabled =
    sandboxAI ||
    !m.allowed ||
    m.pending ||
    m.readingFiles ||
    !!m.attachmentProblem ||
    (!m.text.trim() && !m.attachments.length) ||
    !!(m.sessionId && !m.session) ||
    m.text.length > questionLength;
  const send = () => {
    if (!disabled) void m.send();
  };
  const close = () => view(null);
  useLayoutEffect(() => {
    if (!m.active) return;
    const hash = window.location.hash;
    if (q.pending || !hash.startsWith("#ai")) return;
    const saved = new URLSearchParams(hash.split("?")[1]).get("ai_launch");
    if (saved && saved !== q.launch.launchId) return;
    q.current.current = {
      draft: current,
      files: m.attachments.length,
      hash,
      busy: m.submitting || m.readingFiles,
    };
  });
  function add(text: string) {
    const next = m.text + (m.text ? "\n" : "") + text;
    if (next.length > questionLength)
      return toast("问题超出 1,800 字，请先缩短内容。", "error");
    m.setText(next);
    m.inputRef.current?.focus();
  }
  const reply = !!m.sessionId || !!m.optimistic;
  const status = sandboxAI
    ? "联调副本 · 仅本机"
    : m.providers.loading
      ? "读取模型中"
      : m.allowed
        ? m.provider?.name + " · " + m.provider?.model
        : "模型未连接";
  return (
    <div className="ui-view ui-ask" data-ui-page="ai">
      <Title
        title="AI 助手"
        sub="整理问题与证据。选择模型并确认发送后才会提交内容。"
      >
        <span className="tag">{status}</span>
      </Title>
      <div className="split scope-top ai-split">
        <QuestionsList questions={q} model={m} />
        <div className="stack">
          <section className="card">
            <Head
              title={
                m.session
                  ? chatSessionTitle(m.session)
                  : m.sessionId
                    ? "读取对话"
                    : contextual
                      ? questionTitle(c)
                      : "准备研究问题"
              }
            >
              <EvidenceLink context={c} />
            </Head>
            <div className="padx pb stack">
              {m.providers.error && (
                <ErrorBox
                  message={m.providers.error}
                  retry={m.providers.reload}
                />
              )}
              {m.detail.error && (
                <ErrorBox message={m.detail.error} retry={m.detail.reload} />
              )}
              {m.sessionId && m.detail.loading && !m.detail.data && <Loading />}
              {reply ? (
                <Transcript model={m} />
              ) : (
                <QuestionEvidence context={c} />
              )}
              <Paths<CheckPanel>
                label="发出前核对"
                open={view}
                items={[
                  ["files", "附件检查", <Upload size={15} />],
                  ["scope", "资料授权"],
                  ["model", "模型设置"],
                  ["loop", "输出与引用"],
                ]}
              />
              <form
                className="stack ui-question-form"
                {...fileActions(m)}
                onSubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <label className="ui-field">
                  {m.sessionId ? "继续提问" : "你的问题"}
                  <textarea
                    ref={m.inputRef}
                    maxLength={questionLength}
                    rows={reply ? 3 : 6}
                    aria-label={m.sessionId ? "继续提问" : "你的问题"}
                    placeholder="想核对哪段行情？"
                    value={m.text}
                    disabled={m.submitting}
                    onChange={(e) => m.setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        (e.ctrlKey || e.metaKey) &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        send();
                      }
                    }}
                  />
                </label>
                <div className="spread">
                  <div className="elastic">
                    {prompts.map(([k, v]) => (
                      <button
                        type="button"
                        key={k}
                        className="pill"
                        disabled={m.submitting}
                        onClick={() => add(v)}
                      >
                        <Plus size={13} />
                        {k}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="link"
                    onClick={() => view("files")}
                  >
                    <Paperclip size={15} />
                    附件 {m.attachments.length || ""}
                  </button>
                </div>
                <Files model={m} />
                <FileInput model={m} />
                {!reply && (
                  <Fold title="示例问题" meta="添加到输入框">
                    <div className="vlist">
                      {m.suggestions.map((s) => (
                        <button
                          key={s}
                          type="button"
                          className="destination"
                          onClick={() => add(s)}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </Fold>
                )}
                {m.reviewOpening && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => view("scope")}
                  >
                    {m.offerForecast
                      ? m.reviewForecast
                        ? "已选择本次预测与记录 · 查看授权"
                        : "选择本次预测授权（可选）"
                      : "所选日期仅供回看 · 查看授权范围"}
                  </button>
                )}
                <div className="spread">
                  <div className="elastic">
                    <span className="sub">{m.text.length} / 1,800 字</span>
                    <button
                      className="icon small"
                      type="button"
                      aria-label="添加图片或文件"
                      title="添加图片或文件，也可拖入或粘贴图片"
                      disabled={
                        m.pending ||
                        m.readingFiles ||
                        m.attachments.length >=
                          attachmentLimits(m.provider).count
                      }
                      onClick={() => m.fileRef.current?.click()}
                    >
                      <Paperclip size={16} />
                    </button>
                    <ModelSelect model={m} />
                  </div>
                  <div className="elastic">
                    <button
                      type="button"
                      className={m.allowed && !sandboxAI ? "btn" : "btn gold"}
                      disabled={!m.text.trim() || m.submitting}
                      onClick={() => {
                        q.store(current);
                        toast(
                          m.attachments.length
                            ? "已保存文字和出处，附件不随草稿保存"
                            : "已保存本页草稿，未发送",
                        );
                      }}
                    >
                      <Bookmark size={15} />
                      保存本页草稿
                    </button>
                    {m.pending ? (
                      <button
                        className="btn solid"
                        type="button"
                        disabled={
                          m.submitting ||
                          m.stopping ||
                          !m.task.pending ||
                          m.live.finished
                        }
                        onClick={m.stop}
                      >
                        <Square size={14} />
                        停止
                      </button>
                    ) : (
                      <button
                        type="submit"
                        className={m.allowed && !sandboxAI ? "btn gold" : "btn"}
                        disabled={disabled}
                        title={m.modelGuide?.title || "Ctrl / ⌘ + Enter"}
                      >
                        <ArrowUp size={16} />
                        发送
                      </button>
                    )}
                  </div>
                </div>
                {!m.matches && !m.providers.loading && m.provider && (
                  <div className="ui-ask-warning">
                    模型设置已更改，请开始新对话。
                  </div>
                )}
                {m.busyDraft && (
                  <p className="ui-ask-warning" role="status">
                    {m.pending || m.detail.loading || m.detail.error
                      ? "这段对话正在处理其他提问。草稿已保留。"
                      : "草稿已保留，可以继续发送。"}
                  </p>
                )}
                {(m.error || m.taskError) && (
                  <ErrorBox message={m.error || m.taskError} />
                )}
              </form>
            </div>
            <div className="footnote">
              {sandboxAI ? (
                "本机联调副本已关闭外发。"
              ) : m.modelGuide ? (
                <>
                  {m.modelGuide.title}。
                  {m.onConfigure && (
                    <button
                      type="button"
                      className="link"
                      onClick={m.onConfigure}
                    >
                      前往模型设置
                    </button>
                  )}
                </>
              ) : (
                <>
                  按 Ctrl / ⌘ + Enter 发送。
                  {m.newsDraft
                    ? "本次引用选定的消息档案。"
                    : m.marketScopeDraft
                      ? "本次引用同日各盘面栏目的留档。"
                      : ""}
                  AI 可查询站内及网络资料，可能产生费用。
                </>
              )}
              草稿只保存本页文字和出处，刷新后清除。
            </div>
          </section>
        </div>
      </div>
      {panel && (
        <AIChecks kind={panel} close={close} model={m} consent={consent} />
      )}
    </div>
  );
}
