import { useCallback, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Database,
  FilePenLine,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { dateTime } from "../../lib/format";
import { useToast } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import type { AIMessage } from "../ai/aiTypes";
import { AIMessageView, AIToolProgress } from "../ai/AIContent";
import { answerReview, composerModelLabel, reviewWarning } from "../ai/aiState";
import { QuestionEvidence } from "./DeskAIContext";
import { sandboxAI } from "./DeskAIChecks";
import { questionTitle, type Questions } from "./aiQuestions";
import { RoundSummary } from "./AnswerSources";
import {
  factList,
  linkedIds,
  type EvidenceTarget,
  type Series,
} from "./answerEvidence";

type Props = {
  model: Model;
  questions: Questions;
  append: (text: string) => void;
};
type Navigation = {
  show: (v: EvidenceTarget) => void;
  series: Map<string, Series>;
};

function QuickPrompts({
  questions,
  append,
  disabled,
}: {
  questions: readonly string[];
  append: Props["append"];
  disabled: boolean;
}) {
  return (
    <div className="quick-prompts">
      {questions.map((q) => (
        <button
          type="button"
          key={q}
          disabled={disabled}
          onClick={() => append(q)}
        >
          {q}
          <ArrowUpRight size={14} />
        </button>
      ))}
    </div>
  );
}
export function Welcome({ model: m, append }: Pick<Props, "model" | "append">) {
  const c = m.originContext;
  const anchored = !!(c.asOf || c.instrumentId || c.reportId);
  return (
    <section className="ia-welcome" aria-label="问题与出处">
      <div className="ia-mark">
        <Sparkles size={23} fill="currentColor" />
      </div>
      <h2>{anchored ? questionTitle(c) : "想先研究什么？"}</h2>
      {anchored ? (
        <QuestionEvidence context={c} />
      ) : (
        <p>直接输入问题，或从复盘台、个股研究带入日期和资料。</p>
      )}
      <div className="welcome-suggestions">
        {m.suggestions.map((s) => (
          <button
            type="button"
            key={s}
            disabled={m.submitting}
            onClick={() => append(s)}
          >
            {s}
            <ArrowUpRight size={15} />
          </button>
        ))}
      </div>
      {!anchored && (
        <div className="welcome-links">
          <a href="#market">
            去复盘台 <ChevronRight size={14} />
          </a>
          <a href="#research">
            去个股研究 <ChevronRight size={14} />
          </a>
        </div>
      )}
    </section>
  );
}
function Question({ text }: { text: string }) {
  const [open, toggle] = useState(false);
  const compact = text.length > 66 || text.includes("\n");
  if (!compact) return <p className="ask-bubble">{text}</p>;
  const normalized = text.replace(/\s+/g, " ").trim();
  const first = normalized.split(/(?<=[。？！])/u)[0];
  const short = first.length < 10 ? normalized : first;
  return (
    <div className="ask-bubble" data-full={open || undefined}>
      <span>
        {open
          ? text
          : Array.from(short).length > 34
            ? Array.from(short).slice(0, 32).join("") + "…"
            : short}
      </span>
      <button
        type="button"
        aria-expanded={open}
        title={open ? "收起问题" : "展开完整问题"}
        aria-label={open ? "收起问题" : "展开完整问题"}
        onClick={() => toggle(!open)}
      >
        <ChevronDown size={16} />
      </button>
    </div>
  );
}

function Entry({
  model: m,
  questions: q,
  append,
  show,
  series,
  message: v,
  round,
  latest,
}: { message: AIMessage; round: number; latest: boolean } & Props &
  Navigation) {
  const toast = useToast();
  const stored =
    v.state === "completed" && v.role === "assistant" && !v.partial;
  const trend = series.get(v.message_id);
  const identity = v.message_id;
  const open = useCallback(
    (v: Omit<EvidenceTarget, "messageId"> = {}) =>
      show({ ...v, messageId: identity }),
    [show, identity],
  );
  const ids = useMemo(() => new Set<string>(factList(v).map((i) => i.id)), [v]);
  const reference = useCallback(
    (token: string) => {
      const resolved = linkedIds(token, ids);
      return resolved.length ? (
        <button
          className="source-token"
          type="button"
          aria-label={"查看本轮依据 " + token}
          onClick={() => open({ ids: resolved })}
        >
          {token.slice(1, -1).trim()}
        </button>
      ) : null;
    },
    [open, ids],
  );
  const modelName =
    m.session?.model === m.provider?.model &&
    m.provider &&
    m.session?.provider_id === m.provider.provider_id
      ? composerModelLabel(m.provider).split(" · 未")[0]
      : m.session?.model || "AI 助手";
  const review = answerReview(v);
  const warning = reviewWarning(v);
  const marked = q.marks.some((r) => r.id === identity);
  const limit =
    m.pending ||
    m.submitting ||
    m.readingFiles ||
    m.atCapacity ||
    !!m.continuationId;
  const heading =
    v.role === "assistant" ? (
      <>
        <Sparkles size={19} fill="currentColor" />
        <b>{modelName}</b>
        {stored && (
          <button className="proof-tag" type="button" onClick={() => open()}>
            <Database size={13} />
            {trend ? trend.available + " 档快照" : "本轮资料"}
            <ChevronRight size={13} />
          </button>
        )}
      </>
    ) : null;
  const forecast = v.receipt?.forecast;
  const before =
    stored && (trend || v.receipt || v.source_context?.answer_review) ? (
      <>
        {warning && (
          <div className="ia-warning" role="status">
            <ShieldAlert size={16} />
            <span>{warning}</span>
            <button type="button" onClick={() => open()}>
              查看详情
            </button>
          </div>
        )}
        {forecast &&
          forecast.state !== "not_requested" &&
          forecast.state !== "unknown" && (
            <div className="ia-forecast">
              预测 · {forecast.message}{" "}
              <button type="button" onClick={() => open()}>
                核验记录
              </button>
            </div>
          )}
        {trend && (
          <RoundSummary
            series={trend}
            show={(tab, slot) => open({ tab, slot })}
          />
        )}
        <div className="answer-meta">
          <b>
            {review.quoteCheck
              ? "仅补核个股行情引用"
              : review.rechecked
                ? "已按原档复核"
                : trend
                  ? "模型回答"
                  : "已保存"}
          </b>
          {review.quoteCheck ? (
            <span>未补取走势和公司资料</span>
          ) : (
            review.state === "limited" && <span>资料有缺口</span>
          )}
          <span>{dateTime(v.created_at_ms)}</span>
          <button type="button" onClick={() => open()}>
            {v.cost?.state === "estimated" && v.cost.amount != null
              ? "估算 " + v.cost.amount + " USD"
              : v.cost?.state === "not_sent"
                ? "未外发"
                : "核对用量"}{" "}
            <ChevronRight size={12} />
          </button>
        </div>
      </>
    ) : undefined;
  const actions = stored ? (
    <>
      <div className="ia-answer-links">
        <button
          className="ia-icon"
          type="button"
          disabled={!m.session}
          aria-pressed={marked}
          title={marked ? "取消收藏" : "收藏本页回答"}
          aria-label={marked ? "取消收藏" : "收藏本页回答"}
          onClick={() => {
            const session = m.session;
            if (!session) return;
            const {
              session_id,
              model,
              kind,
              as_of,
              provider_id,
              instrument_id,
              keep,
              created_at_ms,
              updated_at_ms,
              context_digest,
              title,
            } = session;
            q.mark((list) =>
              marked
                ? list.filter((r) => r.id !== identity)
                : [
                    {
                      id: identity,
                      session: {
                        session_id,
                        title,
                        model,
                        kind,
                        as_of,
                        provider_id,
                        instrument_id,
                        keep,
                        created_at_ms,
                        updated_at_ms,
                        context_digest,
                      },
                      round,
                      title: "回答时间 " + dateTime(v.created_at_ms),
                    },
                    ...list,
                  ],
            );
            toast(marked ? "已取消收藏" : "已收藏至本页，刷新后清除");
          }}
        >
          <Bookmark size={16} fill={marked ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          className="ia-icon"
          disabled={limit}
          aria-label="按本轮问题继续编辑"
          title="追加本轮问题至输入框"
          onClick={() => {
            const ix = m.displayed.indexOf(v);
            const a = m.displayed
              .slice(0, ix)
              .reverse()
              .find(
                (x) =>
                  x.role === "user" && (!v.task_id || x.task_id === v.task_id),
              );
            if (a?.text) append(a.text);
            else toast("没有找到对应问题");
          }}
        >
          <FilePenLine size={15} />
        </button>
        <button type="button" onClick={() => open()}>
          <BookOpen size={15} />
          查看依据
        </button>
      </div>
      {latest && !m.atCapacity && (
        <QuickPrompts
          disabled={limit}
          append={append}
          questions={
            trend
              ? ["四个指数谁更强？", "成交额如何对比？", "哪些时点缺数据？"]
              : (m.session?.kind ?? m.kind) === "stock"
                ? ["量价有什么变化？", "板块表现如何？", "有哪些风险？"]
                : [
                    "哪些数据支持这个判断？",
                    "还有哪些缺口？",
                    "什么情况会推翻结论？",
                  ]
          }
        />
      )}
    </>
  ) : undefined;
  return (
    <AIMessageView
      message={v}
      context={v.source_context || m.session?.context || {}}
      {...m.messageActions(v, sandboxAI)}
      presentation={{
        heading,
        beforeAnswer: before,
        actions,
        localReference: stored && ids.size ? reference : undefined,
        question:
          v.role === "user" && v.text ? <Question text={v.text} /> : undefined,
      }}
    />
  );
}

export function Transcript({ model: m, ...props }: Props & Navigation) {
  const progress = m.waitingForArchive
    ? m.detail.error
      ? "读取对话记录失败，暂未确认全文。"
      : "正在核对已保存回答…"
    : m.stopping
      ? "正在停止…"
      : m.submitting
        ? "正在提交…"
        : m.pending
          ? m.live.error ||
            (m.task.error ? "暂未读到任务状态，请重新读取。" : m.progressText)
          : "";
  let round = 0;
  return (
    <>
      <div
        className="ai-chat-messages ia-feed"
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
        <div className="ia-paper">
          {m.displayed.map((v, i) => {
            if (v.role === "user") round++;
            return (
              <Entry
                key={v.message_id}
                {...props}
                model={m}
                message={v}
                round={round}
                latest={i === m.displayed.length - 1}
              />
            );
          })}
          {!m.sessionId && !m.optimistic && (
            <Welcome model={m} append={props.append} />
          )}
        </div>
      </div>
      {progress && (
        <div className="ia-progress" role="status">
          <i />
          <span>{progress}</span>
          <AIToolProgress model={m} />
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
    </>
  );
}
