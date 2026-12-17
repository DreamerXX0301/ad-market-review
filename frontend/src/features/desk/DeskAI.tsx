/** The desk and existing chat links share consent, task and stream state. */
import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  BookOpen,
  History,
  Maximize2,
  Minimize2,
  Paperclip,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { ErrorBox, Loading, useToast } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import { AIComposerNotice, AIMessageView } from "../ai/AIContent";
import { chatSessionTitle, failedTask } from "../ai/aiState";
import { Head, Title, Fold } from "./Prototype";
import {
  AIChecks,
  Files,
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

function Transcript({
  model: m,
  reading,
  toggle,
}: {
  model: Model;
  reading: boolean;
  toggle: () => void;
}) {
  const questions = m.displayed.filter((message) => message.role === "user");
  const latest = m.displayed.at(-1);
  const interrupted =
    latest?.partial ||
    latest?.task_state ||
    failedTask(latest?.state) ||
    latest?.state === "cancelled";
  function locate(id: string) {
    const box = m.messagesRef.current;
    if (!box) return;
    const article = Array.from(
      box.querySelectorAll<HTMLElement>("[data-message-id]"),
    ).find((el) => el.dataset.messageId === id);
    if (!article) return;
    m.follow.reset();
    box.scrollTop +=
      article.getBoundingClientRect().top - box.getBoundingClientRect().top - 6;
    box.focus({ preventScroll: true });
    m.rememberReading();
  }
  const progress = m.waitingForArchive
    ? m.detail.error
      ? "读取本机记录失败，暂未确认全文。"
      : "正在核对已保存回答，暂未确认全文。"
    : m.stopping
      ? "正在停止…"
      : m.submitting
        ? "正在提交…"
        : m.pending
          ? m.live.error ||
            (m.task.error ? "暂未读到任务状态，请重新读取。" : m.live.status)
          : "";
  return (
    <div className="ui-transcript">
      <div className="spread ui-reading-bar" aria-label="阅读操作" role="group">
        <div className="elastic">
          {questions.length > 0 && (
            <select
              className="select"
              aria-label="定位提问"
              value=""
              onChange={(e) => locate(e.target.value)}
            >
              <option value="" disabled>
                定位提问
              </option>
              {questions.map((question, i) => (
                <option key={question.message_id} value={question.message_id}>
                  {i + 1} · {Array.from(question.text).slice(0, 36).join("")}
                </option>
              ))}
            </select>
          )}
          {!!latest && (
            <button
              type="button"
              className={interrupted ? "btn small ui-break-link" : "btn small"}
              onClick={m.follow.resume}
              disabled={!m.follow.showLatest && !interrupted}
            >
              <ArrowDown size={14} />
              {interrupted ? "查看未完成处" : "回到最新"}
            </button>
          )}
        </div>
        <div className="elastic">
          <button
            type="button"
            className="link"
            disabled={m.submitting || m.detail.loading}
            title="只读取已有任务和对话，不会重发问题"
            onClick={m.reloadAnswer}
          >
            <RefreshCw size={14} /> 重新读取
          </button>
          <button
            type="button"
            className="icon small"
            aria-pressed={reading}
            aria-label={reading ? "退出专注阅读" : "专注阅读"}
            title={reading ? "退出专注阅读" : "专注阅读"}
            onClick={toggle}
          >
            {reading ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </div>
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
            {...m.messageActions(message, sandboxAI)}
          />
        ))}
      </div>
      {progress && (
        <div className="ui-ask-status" role="status">
          {progress}
          {(m.live.error || m.task.error || m.waitingForArchive) && (
            <button
              type="button"
              className="link"
              disabled={m.detail.loading}
              onClick={m.reloadAnswer}
            >
              重新读取，不重发
            </button>
          )}
        </div>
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
  const [reading, setReading] = useState(false);
  const historyRef = useRef<HTMLInputElement>(null);
  const paneRef = useRef<HTMLElement>(null);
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
      : m.provider?.enabled && m.matches
        ? m.provider.name + " · " + m.provider.model
        : !m.matches
          ? "原模型配置已变更"
          : "模型未连接";
  const title = m.session
    ? chatSessionTitle(m.session)
    : m.sessionId
      ? "读取对话"
      : contextual
        ? questionTitle(c)
        : "准备研究问题";
  const busy = m.submitting || m.readingFiles;
  function focusHistory() {
    setReading(false);
    requestAnimationFrame(() => {
      historyRef.current?.focus({ preventScroll: true });
      historyRef.current?.scrollIntoView({ block: "center" });
    });
  }
  function focusConversation() {
    requestAnimationFrame(() => {
      paneRef.current?.focus({ preventScroll: true });
      paneRef.current?.scrollIntoView({ block: "start" });
    });
  }
  return (
    <div
      className={"ui-view ui-ask" + (reading && reply ? " ui-ask-focus" : "")}
      data-ui-page="ai"
    >
      <Title title="AI 助手" sub={<span>{status}</span>}>
        <div className="elastic">
          <button
            type="button"
            className="btn small ui-history-link"
            onClick={focusHistory}
          >
            <History size={15} />
            历史与草稿
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => q.open()}
          >
            <Plus size={15} />
            新对话
          </button>
        </div>
      </Title>
      <div className="split scope-top ai-split">
        <QuestionsList
          questions={q}
          model={m}
          historyRef={historyRef}
          focusConversation={focusConversation}
        />
        <section
          className="card ui-conversation"
          ref={paneRef}
          tabIndex={-1}
          aria-label="当前对话"
        >
          <Head title={<span title={title}>{title}</span>}>
            <div className="elastic">
              {m.session && (
                <small className="sub">
                  {m.displayed.length} / {m.messageLimit} 条消息
                </small>
              )}
              <EvidenceLink context={c} />
            </div>
          </Head>
          <div className="padx pb stack ui-conversation-body">
            {m.providers.error && (
              <ErrorBox
                message={m.providers.error}
                retry={m.providers.reload}
              />
            )}
            {m.detail.error && !m.waitingForArchive && (
              <ErrorBox message={m.detail.error} retry={m.reloadAnswer} />
            )}
            {m.sessionId && m.detail.loading && !m.detail.data && <Loading />}
            {reply ? (
              <Transcript
                model={m}
                reading={reading}
                toggle={() => setReading(!reading)}
              />
            ) : (
              <QuestionEvidence context={c} />
            )}
            <form
              className="stack ui-question-form"
              {...fileActions(m)}
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <AIComposerNotice model={m} />
              <label className="ui-field">
                <span className="spread">
                  <b>
                    {m.continuationId
                      ? "续答要求"
                      : m.sessionId
                        ? "继续提问"
                        : "你的问题"}
                  </b>
                  <small className="sub">{m.text.length} / 1,800 字</small>
                </span>
                <textarea
                  ref={m.inputRef}
                  maxLength={questionLength}
                  rows={reply ? 2 : 4}
                  aria-label={
                    m.continuationId
                      ? "续答要求"
                      : m.sessionId
                        ? "继续提问"
                        : "你的问题"
                  }
                  placeholder={
                    m.pending
                      ? "可以先写下一个问题，待本轮结束后发送"
                      : "输入问题，或补充要核对的日期和资料…"
                  }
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
              <Files model={m} />
              <div className="spread ui-composer-actions">
                <div className="elastic">
                  <ModelSelect model={m} />
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => view("files")}
                  >
                    <Paperclip size={15} />
                    附件 {m.attachments.length || ""}
                  </button>
                </div>
                <div className="elastic">
                  <button
                    type="button"
                    className="btn"
                    title="只保存本页文字和出处，不保存附件和续答断点"
                    disabled={!m.text.trim() || m.submitting}
                    onClick={() => {
                      if (!q.store(current)) return;
                      toast(
                        m.attachments.length || m.continuationId
                          ? "只保存了文字和出处，未保留附件或续答断点"
                          : "已保存本页草稿，未发送",
                      );
                    }}
                  >
                    <Bookmark size={15} />
                    存草稿
                  </button>
                  {m.waitingForArchive ? (
                    <button
                      className="btn"
                      type="button"
                      disabled={m.detail.loading}
                      onClick={m.reloadAnswer}
                    >
                      核对回答
                    </button>
                  ) : m.pending ? (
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
                      {m.continuationId ? "发送续答" : "发送"}
                    </button>
                  )}
                </div>
              </div>
              <div className="elastic ui-ask-options">
                <button
                  type="button"
                  className="link"
                  onClick={() => view("scope")}
                >
                  <ShieldCheck size={14} />
                  {m.reviewOpening
                    ? m.offerForecast
                      ? m.reviewForecast
                        ? "已选择预测与记录"
                        : "预测授权（可选）"
                      : "所选日期仅供回看"
                    : "资料授权"}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => view("model")}
                >
                  <SlidersHorizontal size={14} />
                  模型与限额
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => view("loop")}
                >
                  <BookOpen size={14} />
                  输出与引用
                </button>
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
              <Fold title="提问建议" meta="点击追加到输入框" expanded={!reply}>
                <div className="elastic">
                  {prompts.map(([k, v]) => (
                    <button
                      key={k}
                      type="button"
                      className="pill"
                      disabled={m.submitting}
                      onClick={() => add(v)}
                    >
                      <Plus size={13} />
                      {k}
                    </button>
                  ))}
                </div>
                {!reply && (
                  <div className="vlist">
                    {m.suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="destination"
                        disabled={m.submitting}
                        onClick={() => add(s)}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </Fold>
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
                {m.continuationId
                  ? "续答仅查询站内资料。"
                  : "AI 可查询站内及网络资料。"}
                发送内容会交给所选服务，可能产生费用。
              </>
            )}
          </div>
        </section>
      </div>
      {panel && (
        <AIChecks
          kind={panel}
          close={() => view(null)}
          model={m}
          consent={consent}
        />
      )}
    </div>
  );
}
