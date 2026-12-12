import { useState } from "react";
import {
  MessageSquareText,
  RefreshCw,
  Pin,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { dateTime } from "../../lib/format";
import { ErrorBox, Loading } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import { chatSessionTitle } from "../ai/aiState";
import { questionTitle, type Questions } from "./aiQuestions";
import { Head, Seg } from "./Prototype";
import { sandboxAI } from "./DeskAIChecks";
import { Sheet } from "./DeskControls";

const groups = [
  ["", "全部"],
  ["stock", "个股"],
  ["market", "复盘"],
] as const;
export function QuestionsList({
  model: m,
  questions: q,
}: {
  model: Model;
  questions: Questions;
}) {
  const [expand, show] = useState(false);
  return (
    <section className="stack ui-question-list">
      <section className="card">
        <Head
          title="本次草稿"
          side={<span className="tag">{q.saved.length} 条</span>}
        />
        <div className="padx pb vlist">
          {!q.saved.length ? (
            <p className="sub">
              保存后可在这里重新打开问题。离开页面再返回时，未发送的输入也会保留。
            </p>
          ) : (
            q.saved.map((v) => (
              <div className="ui-saved-question" key={v.id}>
                <button
                  type="button"
                  className="destination"
                  disabled={m.submitting || m.readingFiles}
                  onClick={() => q.open(v)}
                >
                  <MessageSquareText size={16} />
                  <span className="grow">
                    <b>{questionTitle(v.context)}</b>
                    <small>
                      {v.context.asOf && v.context.asOf + " · "}
                      {v.text.slice(0, 33)}
                      {v.text.length > 33 ? "…" : ""}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="icon small"
                  aria-label={"移除草稿 " + v.text.slice(0, 15)}
                  onClick={() => q.remove(v.id)}
                >
                  <X size={15} />
                </button>
              </div>
            ))
          )}
          <button
            className="btn wide"
            type="button"
            disabled={m.submitting || m.readingFiles}
            onClick={() => q.open()}
          >
            <Plus size={16} />
            新问题
          </button>
        </div>
      </section>
      <section className="card">
        <Head title="历史对话">
          <button
            type="button"
            className="icon small"
            title="刷新历史对话"
            aria-label="刷新历史对话"
            disabled={m.history.loading}
            onClick={m.reloadHistory}
          >
            <RefreshCw size={15} />
          </button>
        </Head>
        <div className="padx pb stack">
          <Seg
            label="历史对话分类"
            items={groups}
            value={m.historyKind}
            onChange={(v) => {
              if (v === m.historyKind) return;
              m.setHistoryKind(v);
              m.setCursor("");
              m.setHistoryRows([]);
            }}
          />
          {m.history.error && (
            <ErrorBox message={m.history.error} retry={m.reloadHistory} />
          )}
          {m.history.loading && !m.historyRows.length && <Loading />}
          {!m.history.loading && !m.history.error && !m.historyRows.length && (
            <p className="sub">还没有历史对话</p>
          )}
          {m.historyRows.length > 0 && (
            <div className="ui-history-scroll" aria-label="本机对话记录">
              {m.historyRows.map((item) => {
                const title = chatSessionTitle(item),
                  current = m.sessionId === item.session_id;
                return (
                  <div
                    className={"ui-saved-question" + (current ? " on" : "")}
                    key={item.session_id}
                  >
                    <button
                      type="button"
                      className="destination"
                      aria-current={current || undefined}
                      disabled={m.submitting || m.readingFiles}
                      onClick={() => {
                        if (!current) q.guard(() => m.openHistory(item));
                      }}
                    >
                      <span className="grow">
                        <b>{title}</b>
                        <small>
                          {item.kind === "stock" ? "个股" : "复盘"} ·{" "}
                          {dateTime(item.updated_at_ms)}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={item.keep ? "icon active small" : "icon small"}
                      disabled={m.historyBusy || sandboxAI}
                      aria-label={(item.keep ? "取消保留 " : "保留 ") + title}
                      title={item.keep ? "取消保留" : "保留对话"}
                      onClick={() => m.keepSession(item)}
                    >
                      <Pin size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon small"
                      disabled={
                        m.historyBusy || (current && m.pending) || sandboxAI
                      }
                      aria-label={"删除 " + title + " 会话"}
                      title="删除对话"
                      onClick={() => {
                        m.setDeleteError("");
                        m.setDeleting(item);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {m.history.data?.next_cursor && (
            <button
              className="link"
              type="button"
              disabled={m.history.loading}
              onClick={() => m.setCursor(m.history.data!.next_cursor!)}
            >
              更早的对话
            </button>
          )}
          <button
            type="button"
            className="link"
            aria-expanded={expand}
            onClick={() => show(!expand)}
          >
            默认在本机保留 30 天
          </button>
          {expand && (
            <p className="sub">
              标记保留后不随默认期限清理。取消保留会恢复期限，删除需单独确认。
            </p>
          )}
        </div>
      </section>
      {m.deleting && (
        <Sheet
          title="删除本地对话"
          wide={false}
          busy={m.historyBusy}
          close={() => {
            if (!m.deletePending.current) m.setDeleting(null);
          }}
          back="取消"
          actions={
            <button
              className="btn danger"
              type="button"
              disabled={m.historyBusy || sandboxAI}
              onClick={m.removeHistory}
            >
              <Trash2 size={14} />
              删除对话
            </button>
          }
        >
          <p>
            确认删除「{chatSessionTitle(m.deleting)}
            」？删除后将无法在本机继续阅读这段对话。
          </p>
          {m.deleteError && <ErrorBox message={m.deleteError} />}
        </Sheet>
      )}
      {q.pending && (
        <Sheet
          title="保留上次问题"
          wide={false}
          close={() => q.resolve("cancel")}
          back="取消"
          actions={
            <>
              <button
                className="btn"
                type="button"
                onClick={() => q.resolve("discard")}
              >
                不保存并继续
              </button>
              {!!q.pending.draft.text.trim() && (
                <button
                  className="btn gold"
                  type="button"
                  onClick={() => q.resolve("store")}
                >
                  保存后继续
                </button>
              )}
            </>
          }
        >
          <p>上次还有未发送的内容。可以将文字和出处存入本页草稿再继续。</p>
          {!!q.pending.files && (
            <p className="ui-ask-warning">
              草稿不保存附件，继续后需重新选择这 {q.pending.files} 个文件。
            </p>
          )}
        </Sheet>
      )}
    </section>
  );
}
