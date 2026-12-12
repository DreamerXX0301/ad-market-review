import { useState, useEffect, useRef, useId } from "react";
import { ArrowRight, Search, X } from "lucide-react";
import { Modal } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import type { AppShellProps, navigation } from "../../components/AppShell";
import {
  instrumentSearchRequest,
  searchResultView,
  rememberRecentStock,
  loadRecentStocks,
  clearRecentStocks,
} from "../../components/searchPresentation";
import { list, useApi } from "../../lib/api";
import type { Row } from "../../lib/api";
import { deskPanels, deskHref, pageHints } from "./navigation";
import type { DeskPanel } from "./navigation";

type Props = Pick<AppShellProps, "onStock" | "onSector" | "onNavigate"> & {
  entries: (typeof navigation)[number]["items"];
  date?: string;
  onClose: () => void;
};
type Option = {
  id: string;
  label: string;
  hint: string;
  kind: string;
  choose: () => void;
  row?: Row;
};

export default function DeskSearch({
  entries,
  onStock,
  onSector,
  onNavigate,
  date,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [composing, setComposing] = useState(false);
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState(() => loadRecentStocks());
  const [historyError, setHistoryError] = useState(false);
  function resetInput() {
    setQuery("");
    setTerm("");
    setActive(0);
    setComposing(false);
    input.current?.focus();
  }
  function clearHistory() {
    const removed = clearRecentStocks();
    setHistoryError(!removed);
    if (removed) {
      setRecent([]);
      setActive(0);
    }
    input.current?.focus();
  }
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const text = query.trim().toLowerCase();
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  // A search box may stay open across midnight or while another tab edits its history.
  useEffect(() => {
    const refresh = () => setRecent(loadRecentStocks());
    let timer: number;
    function schedule() {
      const day = 86400000;
      timer = window.setTimeout(
        () => {
          refresh();
          schedule();
        },
        day - ((Date.now() + 8 * 3600000) % day) + 1,
      );
    }
    schedule();
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    if (composing) return;
    const token = setTimeout(() => setTerm(text), 180);
    return () => clearTimeout(token);
  }, [composing, text]);
  const pending = composing || term !== text;
  const path = !pending ? instrumentSearchRequest(term, true) : null;
  const response = useApi<Row>(path);
  const waiting = !!text && (pending || response.loading);
  const stocks: Option[] = (
    text ? (waiting || response.error ? [] : list(response.data)) : recent
  ).flatMap((row: Row) => {
    const view = searchResultView(row);
    if (!view.selectable) return [];
    return [
      {
        row,
        id: view.key,
        label: row.name || view.code,
        kind: text ? view.label : "最近查看",
        hint: [view.code, view.matchLabel, row.is_suggestion ? "可能想找" : ""]
          .filter(Boolean)
          .join(" · "),
        choose: () => {
          if (view.sector) onSector(row);
          else {
            if (view.kind === "stock") rememberRecentStock(row);
            onStock(view.code);
          }
        },
      },
    ];
  });
  const commands: Option[] = (Object.keys(deskPanels) as DeskPanel[]).map(
    (key) => ({
      id: "panel-" + key,
      kind: "复盘台",
      label: deskPanels[key][0],
      hint: deskPanels[key][1],
      choose: () => {
        window.location.hash = deskHref(date, key);
      },
    }),
  );
  const strategy: Option[] = [
    ["drafts", "草稿版本", "本页临时草稿、预览和恢复，刷新后清空"],
    ["editor", "编辑策略", "选股条件、指标与周期设置"],
    ["results", "运行结果", "查看筛选名单、命中条件"],
    ["batch", "批量筛选与跟踪", "多策略运行、批量加入跟踪"],
    ["zone", "价区观察", "批量价位、观察区、形态和依据"],
  ].map(([view, label, hint]) => ({
    id: "strategy-" + view,
    label,
    hint,
    kind: "策略",
    choose: () => {
      const hash = "#strategy?target_type=stock&view=" + view;
      if (window.location.hash === hash)
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      else window.location.hash = hash;
    },
  }));
  const pages: Option[] = entries.map((row) => ({
    id: row.id,
    label: row.name,
    kind: "页面",
    hint: pageHints[row.id],
    choose: () => onNavigate(row.id),
  }));
  const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const matches = [...commands, ...strategy, ...pages].filter((o) =>
    normalize(o.label + o.hint + o.id).includes(normalize(text)),
  );
  const options = [...stocks, ...matches];
  const index = Math.min(active, options.length - 1);
  function choose(option: Option) {
    onClose();
    option.choose();
  }
  useEffect(() => {
    document
      .getElementById(id + "-" + index)
      ?.scrollIntoView({ block: "nearest" });
  }, [index, id, text, stocks.length]);
  return (
    <Modal title="搜索标的、板块和功能" onClose={onClose}>
      <div className="modal-body desk-search">
        <div className="desk-search-input">
          <Search size={19} />
          <input
            type="search"
            autoComplete="off"
            maxLength={100}
            ref={input}
            role="combobox"
            aria-label="搜标的、板块、功能"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={index >= 0 ? id + "-" + index : undefined}
            value={query}
            placeholder="股票、指数、行业、概念或功能名称"
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(e) => {
              if (composing || e.nativeEvent.isComposing || !options.length)
                return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive(
                  (index + (e.key === "ArrowDown" ? 1 : -1) + options.length) %
                    options.length,
                );
              }
              if (e.key === "Enter" && !waiting && options[index]) {
                e.preventDefault();
                choose(options[index]);
              }
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="清空输入"
              title="清空输入"
              onClick={resetInput}
            >
              <X size={16} />
            </button>
          )}
        </div>
        {!text && recent.length > 0 && (
          <div className="desk-recent">
            <span>最近查看 · 近 7 天</span>
            <button type="button" onClick={clearHistory}>
              清除最近记录
            </button>
          </div>
        )}
        {!text && historyError && (
          <p role="alert">浏览器限制了本地存储，未能清除最近记录。</p>
        )}
        {waiting ? (
          <p role="status">正在检索标的…</p>
        ) : text && response.error ? (
          <p role="alert">{response.error}</p>
        ) : (
          !options.length && <p role="status">没有匹配的标的或功能。</p>
        )}
        <div role="listbox" aria-label="搜索结果" id={id} aria-busy={waiting}>
          {options.map((option, i) => (
            <div
              className="desk-option"
              key={option.id}
              data-active={index === i}
              onMouseMove={() => setActive(i)}
            >
              <button
                id={id + "-" + i}
                tabIndex={-1}
                role="option"
                aria-selected={i === index}
                onClick={() => choose(option)}
              >
                <span>{option.kind}</span>
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </span>
                <ArrowRight size={15} />
              </button>
              {option.row?.instrument_id && (
                <CopyStockCode
                  instrumentId={option.row.instrument_id}
                  code={option.row.code}
                />
              )}
            </div>
          ))}
        </div>
        <small>↑ ↓ 选择 · Enter 打开 · Esc 返回</small>
      </div>
    </Modal>
  );
}
