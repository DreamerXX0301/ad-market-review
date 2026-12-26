/** Only the desk presentation is specialized. The two layouts share the same task, authorization and stream controller. */
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  RefreshCw,
  Search,
  SquarePen,
  Sun,
} from "lucide-react";
import { ErrorBox, Loading, Modal, useToast } from "../../components/UI";
import type { AIWorkspaceModel as Model } from "../ai/AIWorkspace";
import type { AISession } from "../ai/aiTypes";
import { questionSource, questionTitle, type Questions } from "./aiQuestions";
import { AIShell, Logo } from "./aiShell";
import { Sheet } from "./DeskControls";
import { AnswerSources } from "./AnswerSources";
import {
  replySeries,
  type EvidenceTarget,
  type Series,
} from "./answerEvidence";
import { QuestionDialogs, QuestionsList } from "./DeskAIHistory";
import { Transcript } from "./StudioTranscript";
import StudioComposer from "./StudioComposer";
import "./DeskAI.css";
import "./DeskAIViewport.css";

function locate(m: Model, id: string) {
  const box = m.messagesRef.current;
  const article =
    box &&
    Array.from(box.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (el) => el.dataset.messageId === id,
    );
  if (!box || !article) return false;
  m.follow.reset();
  box.scrollTop +=
    article.getBoundingClientRect().top - box.getBoundingClientRect().top - 14;
  box.focus({ preventScroll: true });
  m.rememberReading();
  return true;
}
export default function DeskAI({
  model: m,
  questions: q,
}: {
  model: Model;
  questions: Questions;
}) {
  const shell = useContext(AIShell);
  const [bounds, measure] = useState({ width: 0, height: 0 });
  const host = useRef<HTMLDivElement>(null),
    lastButton = useRef<HTMLElement | null>(null);
  const [menu, openMenu] = useState(false);
  const [jumpTo, seek] = useState<{ session: string; id: string }>();
  const [source, view] = useState<EvidenceTarget>();
  const toast = useToast();
  const { reading, sessionId } = m;
  const c = m.originContext;
  const busy = m.submitting || m.readingFiles;
  const { width, height } = bounds;
  const small = width < 944,
    overlay = width < 1280;
  const historyVisible = !small && !q.collapsed && !reading;
  const active = !!m.active;
  const contextual = !!(c.asOf || c.instrumentId || c.reportId);
  const title = m.session
    ? q.title(m.session)
    : sessionId
      ? "读取对话"
      : contextual
        ? questionTitle(c)
        : "新对话";
  const timeline = useMemo(() => {
    const set = new Map<string, Series>();
    for (const row of m.detail.data?.messages ?? []) {
      const graph = replySeries(row);
      if (graph) set.set(row.message_id, graph);
    }
    return set;
  }, [m.detail.data?.messages]);
  const answered = m.displayed.filter(
    (v) =>
      v.role === "assistant" &&
      v.state !== "streaming" &&
      v.state !== "confirming",
  );
  const latest = answered.at(-1);
  const selected =
    source && answered.find((x) => x.message_id === source.messageId);

  useLayoutEffect(() => {
    const node = host.current;
    if (!active || !node) return;
    const update = () => {
      if (node.clientWidth)
        measure((b) =>
          b.width === node.clientWidth && b.height === node.clientHeight
            ? b
            : { width: node.clientWidth, height: node.clientHeight },
        );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(node);
    return () => ro.disconnect();
  }, [active]);
  useLayoutEffect(() => {
    if (!active) return;
    const hash = window.location.hash;
    if (q.pending || !hash.startsWith("#ai")) return;
    const saved = new URLSearchParams(hash.split("?")[1]).get("ai_launch");
    if (saved && saved !== q.launch.launchId) return;
    q.current.current = {
      draft: { context: c, text: m.text },
      files: m.attachments.length,
      restoreEditor: m.restoreEditor,
      hash,
      busy,
    };
  });
  const show = useCallback((target: EvidenceTarget) => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && !el.closest(".source-pane"))
      lastButton.current = el;
    view(target);
  }, []);
  const close = useCallback(() => {
    view(undefined);
    requestAnimationFrame(() => {
      const el = lastButton.current;
      if (el?.isConnected) el.focus({ preventScroll: true });
    });
  }, []);
  useLayoutEffect(() => {
    view(undefined);
    openMenu(false);
  }, [sessionId]);
  useEffect(() => {
    if (!small && m.historyOpen) m.setHistoryOpen(false);
  }, [small, m.historyOpen, m.setHistoryOpen]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('[aria-modal="true"],.stock-drawer,.music-panel')
      )
        return;
      if (e.key === "Escape") {
        if (selected) {
          e.preventDefault();
          close();
        } else if (reading) {
          e.preventDefault();
          m.restoreEditor();
        }
      } else if (
        e.shiftKey &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        if (small) m.focusHistory();
        else {
          if (reading) m.restoreEditor();
          q.collapse(false);
          requestAnimationFrame(() => m.historySearch.current?.focus());
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [
    active,
    small,
    reading,
    selected,
    close,
    m.historySearch,
    m.focusHistory,
    m.restoreEditor,
    q.collapse,
  ]);
  function focus() {
    m.setHistoryOpen(false);
    requestAnimationFrame(() =>
      m.messagesRef.current?.focus({ preventScroll: true }),
    );
  }
  function jump(item: AISession, id?: string) {
    if (busy) return;
    const run = () => {
      if (id) seek({ session: item.session_id, id });
      else seek(undefined);
      view(undefined);
      if (item.session_id !== sessionId) m.openHistory(item);
      focus();
    };
    if (item.session_id === sessionId) run();
    else q.guard(run);
  }
  useEffect(() => {
    if (
      !jumpTo ||
      !active ||
      sessionId !== jumpTo.session ||
      m.detail.loading ||
      !m.session
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (!locate(m, jumpTo.id)) toast("这条回答已不在当前对话中。");
      seek(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTo, m, sessionId, active, toast]);
  function toggleHistory() {
    if (reading) m.restoreEditor();
    if (small) m.setHistoryOpen(!m.historyOpen);
    else q.collapse(historyVisible);
  }
  function append(text: string) {
    if (m.submitting) return;
    m.setText(m.text + (m.text ? "\n" : "") + text);
    m.restoreEditor();
    requestAnimationFrame(() => {
      const el = m.inputRef.current;
      if (el) {
        el.selectionStart = el.selectionEnd = el.value.length;
        el.scrollTop = el.scrollHeight;
      }
    });
  }
  const history = (
    <QuestionsList model={m} questions={q} close={focus} jump={jump} />
  );
  const label = reading ? "退出专注阅读" : "专注阅读";
  const themeTitle = shell?.theme === "dark" ? "切换浅色" : "切换深色";
  const classes = [
    "ai-studio studio-skin",
    historyVisible && "history-visible",
    reading && "is-reading",
    height < 780 && "short",
    height < 555 && "low",
    height < 955 && height >= 780 && width >= 944 && "desk-fit",
    width < 600 && "is-phone",
  ]
    .filter(Boolean)
    .join(" ");
  const last = m.displayed.at(-1);
  const interrupted =
    last?.partial ||
    last?.task_state === "failed" ||
    last?.task_state === "cancelled";
  const endLabel = interrupted ? "查看未完成处" : "回到最新";
  const toBottom = m.follow.showLatest && (
    <button
      type="button"
      className="ia-icon"
      onClick={m.follow.resume}
      title={endLabel}
      aria-label={endLabel}
    >
      <ArrowDown size={16} />
    </button>
  );
  return (
    <div className={classes} ref={host}>
      <header className="ia-top">
        <div className="ia-brand">
          {historyVisible && (
            <a
              href={shell?.home || "#market"}
              aria-label="冒险的梦想家 · 返回盘面总览"
            >
              <Logo />
              冒险的梦想家
            </a>
          )}
          <button
            ref={m.historyToggle}
            type="button"
            className="ia-icon ia-toggle"
            onClick={toggleHistory}
            aria-controls={
              historyVisible || m.historyOpen ? "ai-desk-history" : undefined
            }
            aria-label={historyVisible ? "收起历史对话" : "历史对话"}
            aria-expanded={historyVisible || m.historyOpen}
            title="历史对话"
          >
            <PanelLeft size={18} />
          </button>
        </div>
        <div className="ia-header-body">
          <button
            className="ia-home"
            type="button"
            onClick={shell?.menu}
            title="全部入口"
            aria-label="全部入口"
          >
            <LayoutGrid size={16} />
            <span>AI 助手</span>
          </button>
          <ChevronRight size={14} className="ia-slash" />
          <button
            type="button"
            className="ia-title"
            onClick={() => openMenu(true)}
            aria-haspopup="dialog"
            title={title}
          >
            <b>{title}</b>
            <ChevronDown size={14} />
          </button>
          <div className="ia-spacer" />
          {small && toBottom}
          {contextual && (
            <a
              href={questionSource(c)}
              className="ia-back"
              aria-label="返回原位置"
              title="返回原位置"
            >
              <CornerUpLeft size={15} />
              <span>
                {c.marketStage && /^\d{4}$/.test(c.marketStage)
                  ? "盘中观察"
                  : "返回原位置"}
              </span>
            </a>
          )}
          {!historyVisible && (
            <button
              type="button"
              className="ia-icon ia-new"
              title="新对话"
              aria-label="新对话"
              disabled={busy}
              onClick={() => q.open()}
            >
              <SquarePen size={16} />
            </button>
          )}
          {latest && (
            <button
              type="button"
              className="ia-source-button"
              title="资料来源"
              aria-label="资料来源"
              aria-pressed={!!selected}
              onClick={() =>
                selected ? close() : show({ messageId: latest.message_id })
              }
            >
              <BookOpen size={16} />
              <span>资料来源</span>
            </button>
          )}
          <span className="ia-cut" />
          <div className="ia-music" ref={shell?.mountMusic} />
          <button
            className="ia-icon ia-theme"
            type="button"
            title={themeTitle}
            aria-label={themeTitle}
            onClick={shell?.onTheme}
          >
            {shell?.theme === "dark" ? <Sun size={18} /> : <Moon size={17} />}
          </button>
          {m.sessionId && (
            <button
              className="ia-icon ia-focus"
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={reading}
              onClick={reading ? m.restoreEditor : m.startReading}
            >
              {reading ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
          )}
        </div>
      </header>
      <div className="ia-frame">
        {historyVisible && (
          <aside aria-label="历史对话" className="ia-rail">
            {history}
          </aside>
        )}
        <section aria-label="当前对话" className="ia-center">
          {m.providers.error && (
            <ErrorBox message={m.providers.error} retry={m.providers.reload} />
          )}
          {m.detail.error && !m.waitingForArchive && (
            <ErrorBox message={m.detail.error} retry={m.reloadAnswer} />
          )}
          {m.sessionId && m.detail.loading && !m.detail.data && <Loading />}
          <Transcript
            model={m}
            questions={q}
            append={append}
            show={show}
            series={timeline}
          />
          {!small && toBottom && <div className="jump-end">{toBottom}</div>}
          <StudioComposer model={m} questions={q} append={append} />
        </section>
        {selected && (
          <AnswerSources
            key={JSON.stringify(source)}
            message={selected}
            series={timeline.get(selected.message_id) ?? null}
            initial={source?.tab}
            ids={source?.ids}
            slot={source?.slot}
            overlay={overlay}
            close={close}
          />
        )}
      </div>
      {small && m.historyOpen && (
        <Modal title="历史对话" onClose={() => m.setHistoryOpen(false)}>
          <div className="studio-skin modal-body ia-mobile-list">{history}</div>
        </Modal>
      )}
      <QuestionDialogs model={m} questions={q} />
      {menu && (
        <Sheet
          title="当前对话"
          wide={false}
          classes="ia-options"
          close={() => openMenu(false)}
        >
          <strong>{title}</strong>
          {m.session && (
            <small>
              {m.displayed.length} / {m.messageLimit} 条消息 ·{" "}
              {questionTitle(c)} {c.asOf}
            </small>
          )}
          {m.displayed.length > 0 && (
            <select
              className="select"
              value=""
              aria-label="定位提问"
              onChange={(e) => {
                const id = e.target.value;
                openMenu(false);
                requestAnimationFrame(() => locate(m, id));
              }}
            >
              <option value="" disabled>
                定位提问
              </option>
              {latest && (
                <option value={latest.message_id}>最近回答开头</option>
              )}
              {m.displayed
                .filter((v) => v.role === "user")
                .map((v, i) => (
                  <option key={v.message_id} value={v.message_id}>
                    {i + 1} · {Array.from(v.text).slice(0, 36).join("")}
                  </option>
                ))}
            </select>
          )}
          <button
            type="button"
            className="btn"
            disabled={m.submitting || m.detail.loading}
            onClick={() => {
              openMenu(false);
              m.reloadAnswer();
            }}
          >
            <RefreshCw size={15} />
            重新读取
          </button>
          {m.sessionId && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                openMenu(false);
                reading ? m.restoreEditor() : m.startReading();
              }}
            >
              {label}
            </button>
          )}
          {contextual && (
            <a
              className="btn"
              href={questionSource(c)}
              onClick={() => openMenu(false)}
            >
              返回原位置
            </a>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => {
              openMenu(false);
              shell?.find();
            }}
          >
            <Search size={15} />
            搜索标的、板块和功能
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              openMenu(false);
              shell?.menu();
            }}
          >
            <LayoutGrid size={15} />
            全部入口
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              openMenu(false);
              shell?.guide();
            }}
          >
            使用说明
          </button>
        </Sheet>
      )}
    </div>
  );
}
