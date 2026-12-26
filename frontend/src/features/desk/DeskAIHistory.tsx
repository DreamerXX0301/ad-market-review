import { useState } from "react";
import {
  Bookmark,
  Ellipsis,
  FilePenLine,
  ListFilter,
  MessageSquare,
  Pin,
  RefreshCw,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { dateTime } from "../../lib/format";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import type { AISession } from "../ai/aiTypes";
import { AIHistorySelection } from "../ai/AIContent";
import { chatSessionTitle, taskLabel, type HistoryView } from "../ai/aiState";
import { questionTitle, briefTitle, type Questions } from "./aiQuestions";
import { Sheet } from "./DeskControls";
import { sandboxAI } from "./DeskAIChecks";

export function QuestionDialogs({
  model: m,
  questions: q,
}: {
  model: Model;
  questions: Questions;
}) {
  return (
    <>
      {m.deleting && (
        <Sheet
          title="删除对话"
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
            」？删除后将无法再打开这段对话。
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
    </>
  );
}

type Listing = {
  model: Model;
  questions: Questions;
  close: () => void;
  jump: (item: AISession, id?: string) => void;
};
export function QuestionsList({
  model: m,
  questions: q,
  close,
  jump,
}: Listing) {
  const [sub, open] = useState<"drafts" | "marks" | "rename" | "manage" | null>(
    null,
  );
  const [selected, pick] = useState<AISession>();
  const [name, label] = useState("");
  const busy = m.submitting || m.readingFiles;
  const item =
    m.historyRows.find((h) => h.session_id === selected?.session_id) ??
    selected;
  const title = q.title;
  const changeName = () => {
    if (!item) return;
    q.relabel((old) => {
      const next = { ...old };
      if (name.trim()) next[item.session_id] = name.trim();
      else delete next[item.session_id];
      return next;
    });
    open(null);
  };
  const groups = [
    ["", "全部"],
    ["market", "复盘"],
    ["stock", "个股"],
  ] as const;
  const rows = m.filteredHistory;
  const now = m.sessionId;
  const lists = [
    {
      name: "本页置顶",
      items: rows
        .filter((r) => q.pinned.includes(r.session_id))
        .sort(
          (a, b) =>
            q.pinned.indexOf(a.session_id) - q.pinned.indexOf(b.session_id),
        ),
    },
    {
      name: "已保留",
      items: rows.filter((r) => r.keep && !q.pinned.includes(r.session_id)),
    },
    {
      name: "最近对话",
      items: rows.filter((r) => !r.keep && !q.pinned.includes(r.session_id)),
    },
  ];
  function info(r: AISession) {
    const state =
      r.session_id === now && m.waitingForArchive
        ? "核对归档"
        : r.stageLabel || taskLabel(r.latest_state);
    const updated = dateTime(r.updated_at_ms);
    const desc = [
      r.as_of,
      r.kind === "stock" ? "个股" : "复盘",
      updated?.slice(-8, -3),
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <div
        className={"history-item" + (r.session_id === now ? " selected" : "")}
        key={r.session_id}
      >
        <button
          type="button"
          className="open-session"
          title={
            chatSessionTitle(r) +
            " · " +
            updated +
            " · " +
            r.model +
            " · " +
            state
          }
          aria-current={r.session_id === now || undefined}
          disabled={busy}
          onClick={() => jump(r)}
        >
          <MessageSquare size={15} />
          <span>
            <b>{title(r)}</b>
            <small>
              {r.latest_state && state !== "已完成" ? <em>{state}</em> : null}
              {desc}
            </small>
          </span>
        </button>
        <button
          type="button"
          className="ia-icon session-more"
          title="对话操作"
          aria-label={"管理 " + title(r)}
          onClick={() => {
            pick(r);
            open("manage");
          }}
        >
          <Ellipsis size={17} />
        </button>
      </div>
    );
  }
  return (
    <div className="ia-history" id="ai-desk-history">
      <div className="history-top">
        <button
          type="button"
          className="start-chat"
          disabled={busy}
          onClick={() => q.open()}
        >
          <SquarePen size={16} />
          新对话
        </button>
        <label className="history-find">
          <Search size={15} />
          <input
            type="search"
            aria-keyshortcuts="Meta+Shift+F Control+Shift+F"
            placeholder="搜索对话"
            aria-label="搜索全部历史"
            ref={m.historySearch}
            value={m.historyQuery}
            onChange={(e) => m.setHistoryQuery(e.target.value)}
          />
          {m.historyQuery ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                m.setHistoryQuery("");
                m.historySearch.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          ) : (
            <kbd>⌘ ⇧ F</kbd>
          )}
        </label>
      </div>
      <div className="history-tabs" role="group" aria-label="历史对话分类">
        {groups.map(([v, label]) => (
          <button
            type="button"
            key={v}
            aria-pressed={m.historyKind === v}
            onClick={() => {
              if (v !== m.historyKind) {
                m.setHistoryKind(v);
                m.setCursor("");
                m.setHistoryRows([]);
              }
            }}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="ia-icon"
          title="刷新历史对话"
          aria-label="刷新历史对话"
          disabled={m.history.loading}
          onClick={m.reloadHistory}
        >
          <RefreshCw size={14} />
        </button>
        <label
          className={"history-state" + (m.historyView === "all" ? "" : " on")}
          title="筛选状态"
        >
          <ListFilter size={16} />
          <select
            aria-label="筛选状态"
            value={m.historyView}
            onChange={(e) => m.setHistoryView(e.target.value as HistoryView)}
          >
            <option value="all">全部状态</option>
            <option value="active">进行中</option>
            <option value="failed">未成功</option>
            <option value="kept">保留</option>
          </select>
        </label>
      </div>
      <div className="history-list" aria-label="当前实例的对话记录">
        {m.searchingHistory && (
          <div className="history-heading">
            <span role="status">
              {
                {
                  all: "匹配",
                  kept: "保留",
                  active: "进行中",
                  failed: "未成功",
                }[m.historyView]
              }{" "}
              · {rows.length} 条
            </span>
            <button
              type="button"
              onClick={() => {
                m.setHistoryView("all");
                m.setHistoryQuery("");
              }}
            >
              清除筛选
            </button>
          </div>
        )}
        <AIHistorySelection model={m} onReturn={close} />
        {m.history.error && (
          <ErrorBox message={m.history.error} retry={m.reloadHistory} />
        )}
        {m.statusError && <p role="status">同步中断，将自动重试</p>}
        {m.history.loading && !rows.length && <Loading />}
        {m.scanningHistory && <p role="status">正在检索更早的对话…</p>}
        {!m.history.loading &&
          !m.scanningHistory &&
          !m.history.error &&
          !rows.length && (
            <p>
              {m.searchingHistory ? "没有匹配的历史对话" : "还没有历史对话"}
            </p>
          )}
        {lists.map(
          ({ name, items }) =>
            !!items.length && (
              <div key={name}>
                <div className="history-heading">
                  {name === "本页置顶" && <Pin size={12} />}
                  {name}
                </div>
                {items.map(info)}
              </div>
            ),
        )}
        {!!m.history.data?.next_cursor && !m.scanningHistory && (
          <button
            type="button"
            className="earlier"
            disabled={m.history.loading}
            onClick={() => m.setCursor(m.history.data!.next_cursor!)}
          >
            加载更早的对话
          </button>
        )}
      </div>
      <div className="history-bottom">
        <button type="button" onClick={() => open("drafts")}>
          <FilePenLine size={15} />
          草稿箱<span>{q.saved.length}</span>
        </button>
        <button type="button" onClick={() => open("marks")}>
          <Bookmark size={15} />
          收藏的回答<span>{q.marks.length}</span>
        </button>
      </div>
      {sub === "drafts" && (
        <Sheet title="本页草稿" close={() => open(null)} wide={false}>
          <p className="sub">
            刷新后清除。只保存文字和出处，附件、续答断点和预测授权不会保留。
          </p>
          {!q.saved.length && (
            <p>还没有草稿。在输入框的更多菜单中选择「存草稿」。</p>
          )}
          {q.saved.map((d) => (
            <div key={d.id} className="ia-entry-row">
              <button
                type="button"
                className="destination"
                disabled={busy}
                onClick={() => {
                  open(null);
                  q.open(d);
                }}
              >
                <b>
                  {questionTitle(d.context)} {d.context.asOf}
                </b>
                <span>{d.text}</span>
              </button>
              <button
                type="button"
                className="icon"
                aria-label={"移除草稿 " + d.text.slice(0, 14)}
                onClick={() => q.remove(d.id)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </Sheet>
      )}
      {sub === "marks" && (
        <Sheet title="收藏的回答" close={() => open(null)} wide={false}>
          <p className="sub">
            本页收藏仅记录回答的位置，刷新后清除。要长期保留对话，请在对话菜单中选择「保留对话」。
          </p>
          {!q.marks.length && <p>点回答下方的书签即可收藏。</p>}
          {q.marks.map((v) => (
            <div className="ia-entry-row" key={v.id}>
              <button
                type="button"
                className="destination"
                disabled={busy}
                onClick={() => {
                  open(null);
                  jump(v.session, v.id);
                }}
              >
                <b>
                  {title(v.session)} · 第 {v.round} 轮
                </b>
                <span>{v.title}</span>
              </button>
              <button
                type="button"
                className="icon"
                aria-label="取消收藏"
                onClick={() =>
                  q.mark((rows) => rows.filter((r) => r.id !== v.id))
                }
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </Sheet>
      )}
      {sub === "manage" && item && (
        <Sheet title="对话操作" wide={false} close={() => open(null)}>
          <b>{chatSessionTitle(item)}</b>
          <p className="sub">
            {item.model} · {item.message_count} 条消息 ·{" "}
            {dateTime(item.updated_at_ms)}
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              q.pin(item.session_id);
              open(null);
            }}
          >
            <Pin size={15} />
            {q.pinned.includes(item.session_id) ? "取消置顶" : "本页置顶"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              label(q.labels[item.session_id] || briefTitle(item));
              open("rename");
            }}
          >
            <FilePenLine size={15} />
            重命名本页标题
          </button>
          <button
            type="button"
            className="btn"
            disabled={m.historyBusy || sandboxAI}
            onClick={() => {
              open(null);
              void m.keepSession(item);
            }}
          >
            <Bookmark size={15} />
            {item.keep ? "取消保留" : "保留对话"}
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={
              m.historyBusy ||
              sandboxAI ||
              ["running", "queued"].includes(item.latest_state || "") ||
              (item.session_id === now && m.pending)
            }
            onClick={() => {
              open(null);
              m.setDeleteError("");
              m.setDeleting(item);
            }}
          >
            <Trash2 size={15} />
            删除对话
          </button>
          <p className="sub">
            本页置顶和改名在刷新后清除。对话默认保留 30
            天，选择保留对话后不随默认期限清理。
          </p>
        </Sheet>
      )}
      {sub === "rename" && item && (
        <Sheet
          title="重命名本页标题"
          close={() => open(null)}
          wide={false}
          actions={
            <button type="button" className="btn gold" onClick={changeName}>
              保存标题
            </button>
          }
        >
          <input
            className="input"
            aria-label="本页标题"
            maxLength={80}
            value={name}
            onChange={(e) => label(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                changeName();
              }
            }}
          />
          <small>留空时恢复原标题。别名刷新后清除。</small>
        </Sheet>
      )}
    </div>
  );
}
