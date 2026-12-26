import { useLayoutEffect, useState } from "react";
import {
  ArrowUp,
  Bookmark,
  BookOpen,
  ChevronDown,
  Ellipsis,
  Lightbulb,
  Paperclip,
  ShieldCheck,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { useToast } from "../../components/UI";
import { AIComposerNotice, AIComposerError } from "../ai/AIContent";
import AIMaterials from "../ai/AIMaterials";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import {
  AIChecks,
  Files,
  ModelSelect,
  fileActions,
  sandboxAI,
  useForecastChoice,
  type CheckPanel,
} from "./DeskAIChecks";
import { prompts, type Questions } from "./aiQuestions";
import { Sheet } from "./DeskControls";

type Option = CheckPanel | "more" | "ideas" | null;
export default function StudioComposer({
  model: m,
  questions: q,
  append,
}: {
  model: Model;
  questions: Questions;
  append: (text: string) => void;
}) {
  const toast = useToast(),
    consent = useForecastChoice(m);
  const [panel, view] = useState<Option>(null);
  const disabled = sandboxAI || !m.canSubmit;
  const label = m.atCapacity
    ? "新对话草稿"
    : m.continuationId
      ? "续答要求"
      : m.sessionId
        ? "继续提问"
        : "你的问题";
  const scope = m.reviewOpening
    ? m.offerForecast
      ? m.reviewForecast
        ? "已选择预测与记录"
        : m.partialForecast
          ? "仅复盘 · 还需确认一项"
          : "预测授权（可选）"
      : "所选日期仅供回看"
    : "资料授权";
  const send = () => {
    if (!disabled) void m.send();
  };
  const save = () => {
    if (!q.store({ text: m.text, context: m.originContext })) return;
    view(null);
    toast(
      m.attachments.length || m.continuationId
        ? "只保存了本页文字和出处，未保留附件或续答断点"
        : "已保存本页草稿，刷新后清除",
    );
  };
  useLayoutEffect(() => {
    const el = m.inputRef.current;
    if (!el || !m.active) return;
    let last = 0;
    function resize() {
      if (!el?.clientWidth) return;
      const pos = el.scrollTop;
      last = el.clientWidth;
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
      if (pos) el.scrollTop = pos;
    }
    resize();
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== last) resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [m.inputRef, m.active, m.text, m.reading]);
  if (
    m.reading &&
    m.sessionId &&
    !m.pending &&
    !m.waitingForArchive &&
    !m.unconfirmed
  )
    return (
      <button
        type="button"
        className="restore-editor"
        onClick={m.restoreEditor}
      >
        返回输入
      </button>
    );
  return (
    <div className="ia-writing">
      <form
        className="ui-question-form"
        {...fileActions(m)}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="ia-feedback" ref={m.feedbackRef}>
          <AIComposerError message={m.error || m.taskError} />
          {m.lengthIssue && (
            <p className="ia-alert" role="alert" id="ai-desk-length">
              {m.lengthIssue}
            </p>
          )}
          <AIComposerNotice model={m} />
          {!m.matches && !m.providers.loading && m.provider && (
            <p className="ia-alert">模型设置已更改，请开始新对话。</p>
          )}
          {m.busyDraft && !m.atCapacity && (
            <p role="status">
              {m.pending || m.detail.loading || m.detail.error
                ? "这段对话正在处理其他提问。草稿已保留。"
                : "草稿已保留，可以继续发送。"}
            </p>
          )}
          <Files model={m} />
        </div>
        <div className="ia-box">
          {m.reviewOpening && (
            <button
              type="button"
              className="forecast-status"
              onClick={() => view("scope")}
            >
              <ShieldCheck size={14} />
              {scope}
            </button>
          )}
          <textarea
            ref={m.inputRef}
            aria-label={label}
            aria-invalid={m.overLimit || undefined}
            aria-describedby={m.overLimit ? "ai-desk-length" : undefined}
            rows={1}
            placeholder={
              m.pending
                ? "可先写下一问，待本轮结束后发送"
                : m.continuationId
                  ? "补充续答要求…"
                  : m.sessionId
                    ? "继续追问，或输入新问题…"
                    : "输入问题，可注明日期或股票代码…"
            }
            value={m.text}
            disabled={m.submitting}
            onChange={(e) => m.setText(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                (e.ctrlKey || e.metaKey) &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229 &&
                !e.repeat
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="ia-tools">
            <button
              type="button"
              className="ia-icon"
              aria-label={"附件 " + m.attachments.length}
              title="附件"
              onClick={() => view("files")}
            >
              <Paperclip size={17} />
            </button>
            <span className="ia-cut" />
            <div className="ia-model">
              <ModelSelect model={m} compact />
              <ChevronDown size={13} />
            </div>
            <AIMaterials model={m} disabled={sandboxAI} compact />
            <span className="ia-spacer" />
            {!!m.characterCount && (
              <small
                className="ia-size"
                data-full={m.characterCount > 1800 || undefined}
                title="Ctrl / ⌘ + Enter 发送"
              >
                {m.characterCount} / 2,000
              </small>
            )}
            <button
              type="button"
              className="ia-icon"
              title="更多选项与草稿"
              aria-label="更多选项与草稿"
              aria-haspopup="dialog"
              onClick={() => view("more")}
            >
              <Ellipsis size={18} />
            </button>
            {m.waitingForArchive ? (
              <button
                className="ia-verify"
                type="button"
                disabled={m.detail.loading}
                onClick={m.reloadAnswer}
              >
                核对回答
              </button>
            ) : m.pending ? (
              <button
                className="ia-send"
                type="button"
                title="停止"
                aria-label="停止"
                disabled={
                  m.submitting ||
                  m.stopping ||
                  !m.task.pending ||
                  m.live.finished
                }
                onClick={m.stop}
              >
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              <button
                type="submit"
                className="ia-send"
                aria-label={m.continuationId ? "发送续答" : "发送"}
                disabled={disabled}
                title={
                  m.atCapacity
                    ? "请先新建对话"
                    : m.modelGuide?.title || "发送 · Ctrl / ⌘ + Enter"
                }
              >
                <ArrowUp size={20} />
              </button>
            )}
          </div>
        </div>
        <div className="ia-disclosure">
          {sandboxAI ? (
            "本机联调副本已关闭外发。"
          ) : m.modelGuide ? (
            <>
              {m.modelGuide.title}。
              {m.onConfigure && (
                <button type="button" className="link" onClick={m.onConfigure}>
                  前往模型设置
                </button>
              )}
            </>
          ) : (
            <>
              {m.newsDraft
                ? "已选消息档案 · "
                : m.marketScopeDraft
                  ? "同日盘面资料 · "
                  : ""}
              {m.sourceLabel} ·{" "}
              <button type="button" onClick={() => view("model")}>
                发送可能计费
              </button>
            </>
          )}
        </div>
      </form>
      {panel === "more" ? (
        <Sheet
          title="提问选项"
          classes="ia-options"
          wide={false}
          close={() => view(null)}
        >
          <button
            type="button"
            className="btn"
            disabled={!m.text.trim() || m.submitting}
            onClick={save}
          >
            <Bookmark size={16} />
            存草稿
          </button>
          <button type="button" className="btn" onClick={() => view("scope")}>
            <ShieldCheck size={16} />
            {scope}
          </button>
          <button type="button" className="btn" onClick={() => view("model")}>
            <SlidersHorizontal size={16} />
            模型与限额
          </button>
          <button type="button" className="btn" onClick={() => view("loop")}>
            <BookOpen size={16} />
            输出与引用
          </button>
          <button type="button" className="btn" onClick={() => view("ideas")}>
            <Lightbulb size={16} />
            提问建议
          </button>
          <small>
            草稿仅在本页保留文字和出处，刷新后清除。Ctrl / ⌘ + Enter 发送。
          </small>
        </Sheet>
      ) : panel === "ideas" ? (
        <Sheet
          title="提问建议"
          classes="ia-options"
          wide={false}
          close={() => view(null)}
        >
          <p className="sub">选择一项追加到输入框，不会直接发送。</p>
          {[...prompts.map((x) => x[1]), ...m.suggestions].map((v) => (
            <button
              type="button"
              className="destination"
              key={v}
              disabled={m.submitting}
              onClick={() => {
                view(null);
                append(v);
              }}
            >
              {v}
            </button>
          ))}
        </Sheet>
      ) : (
        panel && (
          <AIChecks
            kind={panel}
            close={() => view(null)}
            model={m}
            consent={consent}
          />
        )
      )}
    </div>
  );
}
