import { useState, type RefObject } from "react";
import {
  MessageSquareText,
  RefreshCw,
  Pin,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { dateTime } from "../../lib/format";
import { ErrorBox, Loading } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import { chatSessionTitle, failedTask, taskLabel } from "../ai/aiState";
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
  historyRef,
  focusConversation,
}: {
  model: Model;
  questions: Questions;
  historyRef: RefObject<HTMLInputElement | null>;
  focusConversation: () => void;
}) {
  const [expand, show] = useState(false);
  const [query, setQuery] = useState("");
  const [unfinished, setUnfinished] = useState(false);
  const needle = query.trim().toLowerCase();
  const rows = m.historyRows.filter((item) => {
    if (
      unfinished &&
      !failedTask(item.latest_state) &&
      item.latest_state !== "cancelled"
    )
      return false;
    return (
      !needle ||
      [
        chatSessionTitle(item),
        item.as_of,
        item.instrument_id,
        item.model,
        item.provider_id,
      ].some((value) => value?.toLowerCase().includes(needle))
    );
  });
  return (
    <section className="stack ui-question-list">
      <details className="card ui-drafts">
        <summary>
          本页草稿 · {q.saved.length} 条 <small>刷新后清除</small>
        </summary>
        <div className="padx pb vlist">
          {!q.saved.length ? (
            <p className="sub">
              存草稿后可在此重新打开文字与出处，不保留附件、续答断点或预测授权。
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
        </div>
      </details>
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
          <label className="ui-history-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              ref={historyRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索已加载的对话"
              aria-label="按标题、日期、代码或模型搜索已加载的对话"
            />
          </label>
          <div className="spread ui-history-filter">
            <small className="sub" role="status">
              {rows.length} / {m.historyRows.length} 条
            </small>
            <button
              type="button"
              className="link"
              aria-pressed={unfinished}
              onClick={() => setUnfinished(!unfinished)}
            >
              {unfinished ? "显示全部状态" : "只看未完成"}
            </button>
          </div>
          {m.history.error && (
            <ErrorBox message={m.history.error} retry={m.reloadHistory} />
          )}
          {m.history.loading && !m.historyRows.length && <Loading />}
          {!m.history.loading && !m.history.error && !m.historyRows.length && (
            <p className="sub">还没有历史对话</p>
          )}
          {!!m.historyRows.length && !rows.length && (
            <p className="sub">已加载的对话中没有匹配项。</p>
          )}
          {rows.length > 0 && (
            <div className="ui-history-scroll" aria-label="本机对话记录">
              {rows.map((item) => {
                const title = chatSessionTitle(item),
                  current = m.sessionId === item.session_id,
                  checking = current && m.waitingForArchive;
                const active =
                  item.latest_state === "queued" ||
                  item.latest_state === "running";
                return (
                  <div
                    className={"ui-saved-question" + (current ? " on" : "")}
                    key={item.session_id}
                  >
                    <button
                      type="button"
                      className="destination"
                      title={title}
                      aria-current={current || undefined}
                      disabled={m.submitting || m.readingFiles}
                      onClick={() => {
                        if (current) focusConversation();
                        else
                          q.guard(() => {
                            m.openHistory(item);
                            focusConversation();
                          });
                      }}
                    >
                      <span className="grow">
                        <small className="ui-history-meta">
                          {item.kind === "stock"
                            ? item.instrument_id || "个股"
                            : item.as_of || "复盘"}
                          {item.latest_state && (
                            <span
                              className={
                                checking || active
                                  ? "is-active"
                                  : item.latest_state !== "completed"
                                    ? "is-incomplete"
                                    : ""
                              }
                            >
                              {checking
                                ? "待核对"
                                : item.latest_state ===
                                    "interrupted_manual_retry"
                                  ? "已中断"
                                  : taskLabel(item.latest_state)}
                            </span>
                          )}
                        </small>
                        <b>{title}</b>
                        <small>
                          {item.model}{" "}
                          {item.message_count != null
                            ? " · " + item.message_count + " 条"
                            : ""}
                        </small>
                        <small>
                          {dateTime(item.updated_at_ms)}
                          {item.keep ? " · 已保留" : ""}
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
                        m.historyBusy ||
                        active ||
                        (current && m.pending) ||
                        sandboxAI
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
              加载更早的对话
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
