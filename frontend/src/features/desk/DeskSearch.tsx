import {
  Fragment,
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useId,
  type KeyboardEvent,
} from "react";
import {
  ArrowRight,
  ChartNoAxesCombined,
  History,
  Search,
  Settings2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Modal } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import type { AppShellProps, navigation } from "../../components/AppShell";
import {
  instrumentSearchDelay,
  rememberRecentStock,
  loadRecentStocks,
  clearRecentStocks,
} from "../../components/searchPresentation";
import { hosted } from "../../lib/deployment";
import { list, useApi, type Row } from "../../lib/api";
import {
  deskPanels,
  deskHref,
  groups,
  pageHints,
  type DeskPanel,
} from "./navigation";
import type { StrategyPage } from "./DeskStrategyWorkflow";
import {
  defaultDeskIndex,
  deskQuery,
  deskSearchRead,
  deskSearchRequest,
  frequentPages,
  matchCommands,
  matchIdentities,
  moveDeskIndex,
  orderDeskMatches,
  searchTypes,
  type Command,
  type SearchType,
} from "./DeskSearchModel";
import { workspaceDestination } from "../core-observation/pulse/routes";
import "./DeskSearch.css";

type Props = Pick<AppShellProps, "onStock" | "onSector" | "onNavigate"> & {
  entries: (typeof navigation)[number]["items"];
  date?: string;
  onClose: () => void;
};
type Action = Command & { group: string; icon: LucideIcon; choose: () => void };
type Option =
  (Action & { rank: number }) | ReturnType<typeof matchIdentities>[number];

const strategyLinks: [StrategyPage, string, string][] = [
  ["drafts", "草稿版本", "本页临时草稿、预览和恢复，刷新后清空"],
  ["editor", "编辑策略", "选股条件、指标与周期设置"],
  ["results", "运行结果", "查看筛选名单、命中条件"],
  ["batch", "批量筛选与跟踪", "多策略运行、批量加入跟踪"],
  ["zone", "价区观察", "批量价位、观察区、形态和依据"],
];

function deskCommands({
  entries,
  onNavigate,
  date,
}: Pick<Props, "entries" | "onNavigate" | "date">): Action[] {
  const pages = entries.map(({ id, name, icon }) => ({
    id,
    label: name,
    group: groups.find((group) => group.ids.includes(id))?.name || "页面",
    hint: pageHints[id] || "",
    icon,
    choose: () => onNavigate(id),
  }));
  const panels = (Object.keys(deskPanels) as DeskPanel[]).map((key) => ({
    id: "panel-" + key,
    label: deskPanels[key][0],
    group: "复盘台",
    hint: deskPanels[key][1],
    icon: ChartNoAxesCombined,
    choose: () => {
      window.location.hash = deskHref(date, key);
    },
  }));
  const strategy = strategyLinks.map(([view, label, hint]) => ({
    id: "strategy-" + view,
    label,
    hint,
    group: "策略",
    icon: Settings2,
    choose: () => {
      const hash = "#strategy?target_type=stock&view=" + view;
      if (window.location.hash === hash)
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      else window.location.hash = hash;
    },
  }));
  const views = [
    ["main", "主线追踪", "观察", "核心观察 · 今日主线与个股梯队"],
    [
      "hand",
      "观察名单",
      "观察",
      "核心观察 · 手动观察、当日名单、自动热点和分组",
    ],
    ["rotation", "热点轮动", "行情", "行业与概念排行 · 板块轮动和成交占比"],
    ["replay", "大盘回顾", "复盘台", "盘面总览 · 指数、市场情绪与题材回放"],
    ["crowd", "弱市抱团", "观察", "主线追踪 · 题材抱团、分歧核心与独立抱团"],
    ["cases", "历史推演", "观察", "主线追踪 · 案例推演和历史判断"],
  ] as const;
  const observation = views.map(([page, label, group, hint]) => ({
    id: "observation-" + page,
    label,
    group,
    hint,
    icon: ChartNoAxesCombined,
    choose: () => {
      window.location.hash = workspaceDestination(
        page,
        window.location.hash,
        date,
      );
    },
  }));
  return [...pages, ...panels, ...observation, ...strategy];
}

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
  const [scope, setScope] = useState<SearchType>("all");
  const [composing, setComposing] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [recent, setRecent] = useState(() => loadRecentStocks());
  const [historyError, setHistoryError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const compositionEndedAt = useRef(-Infinity);
  const id = useId();
  const { text, name, issue } = deskQuery(query);
  const inputError = pasteError || issue;
  const idle = !text && !inputError && !composing;
  const home = idle && scope !== "command";
  const lookup = !!text && !inputError && !composing && scope !== "command";
  const commands = useMemo(
    () => deskCommands({ entries, onNavigate, date }),
    [entries, onNavigate, date],
  );

  function changeInput(value: string) {
    const next = deskQuery(value);
    setQuery(value);
    setActive(null);
    setPasteError("");
    if (next.text !== text) setTerm("");
    if (!next.text && !next.issue && !composingRef.current) setScope("all");
  }
  function resetInput() {
    composingRef.current = false;
    setComposing(false);
    changeInput("");
    setTerm("");
    input.current?.focus();
  }
  function filter(next: SearchType) {
    setScope(next);
    setActive(null);
    input.current?.focus();
  }
  function clearHistory() {
    const removed = clearRecentStocks();
    setHistoryError(!removed);
    if (removed) {
      setRecent([]);
      setActive(null);
    }
    input.current?.focus();
  }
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
    if (!lookup || term === text) return;
    const token = setTimeout(
      () => setTerm(text),
      instrumentSearchDelay(text, hosted, 180),
    );
    return () => clearTimeout(token);
  }, [lookup, term, text]);

  // Keep an existing response while the user inspects the 功能 filter.
  // A query entered in 功能 alone never starts an identity lookup.
  const path =
    !composing && !inputError && term === text ? deskSearchRequest(text) : null;
  const response = useApi<Row>(path);
  const { waiting, error, data } = deskSearchRead(
    lookup ? text : "",
    term,
    response,
  );
  const rows = home ? recent : list(data);
  const identities = matchIdentities(rows, scope, name);
  const actions =
    composing || inputError || (scope !== "command" && scope !== "all")
      ? []
      : matchCommands(commands, text);
  const shortcuts = home
    ? frequentPages.flatMap((key) =>
        actions.filter((action) => action.id === key),
      )
    : [];
  const options: Option[] = home
    ? [...identities, ...shortcuts]
    : [...identities, ...actions].sort(orderDeskMatches);
  const firstSuggestion = options.findIndex(
    (option) => "suggested" in option && option.suggested,
  );
  const index =
    active !== null
      ? options.findIndex((o) => o.id === active)
      : idle || waiting || error
        ? -1
        : defaultDeskIndex(options);
  const available =
    scope === "all" ? data?.total : data?.matched_by_kind?.[scope];
  const limited = Number.isInteger(available) && available > identities.length;
  const mismatch =
    identities.length > 0 && identities.every((option) => option.nameMismatch);

  function choose(option: Option) {
    if (composingRef.current || inputError) return;
    onClose();
    if ("choose" in option) option.choose();
    else if (option.view.sector) onSector(option.row);
    else {
      if (option.view.kind === "stock") rememberRecentStock(option.row);
      onStock(option.code);
    }
  }
  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (
      composingRef.current ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    ) {
      if (event.key === "Escape" && !event.nativeEvent.isComposing)
        event.preventDefault();
      event.stopPropagation();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
      return;
    }
    if (event.key === "Escape" && (query || inputError || !home)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) resetInput();
      return;
    }
    if (
      event.target !== input.current ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = moveDeskIndex(
        index,
        options.length,
        event.key === "ArrowDown" ? 1 : -1,
      );
      if (options[next]) setActive(options[next].id);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      // Some IMEs emit the confirming Enter just after compositionend.
      if (
        event.repeat ||
        waiting ||
        performance.now() - compositionEndedAt.current < 150
      )
        return;
      if (options[index]) choose(options[index]);
      else if (!idle && !error && options.length) setActive(options[0].id);
    }
  }
  useLayoutEffect(() => {
    if (listbox.current) listbox.current.scrollTop = 0;
  }, [text, scope, home]);
  useLayoutEffect(() => {
    if (index >= 0 && active !== null)
      document
        .getElementById(id + "-" + index)
        ?.scrollIntoView({ block: "nearest" });
  }, [index, id, active]);

  function renderOption(option: Option, i: number, quick = false) {
    const item = "row" in option ? option : null;
    const Icon = "icon" in option ? option.icon : History;
    const title = [option.group, option.label, item?.code, option.hint]
      .filter(Boolean)
      .join(" · ");
    return (
      <div
        key={option.id}
        className="desk-option"
        data-active={i === index}
        role="presentation"
      >
        <button
          type="button"
          id={id + "-" + i}
          role="option"
          tabIndex={-1}
          aria-label={item ? title : option.label}
          aria-selected={i === index}
          title={title}
          onClick={() => choose(option)}
        >
          {item && !home ? (
            <span>{option.group}</span>
          ) : (
            <Icon size={16} aria-hidden="true" />
          )}
          <strong>{option.label}</strong>
          {item?.hint && (
            <span className="desk-command-match">{item.hint}</span>
          )}
          {!item && !quick && (
            <>
              <span className="desk-command-group">{option.group}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </>
          )}
        </button>
        {item && (
          <div
            className="desk-command-code"
            onMouseDownCapture={(event) => {
              if ((event.target as Element).closest("[data-copy-stock-code]"))
                event.preventDefault();
            }}
          >
            <code>{item.code}</code>
            <CopyStockCode
              instrumentId={item.code}
              code={item.code.split(".")[0]}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <Modal title="搜索标的、板块和功能" onClose={onClose}>
      <div
        className="modal-body desk-search desk-command"
        onKeyDown={handleKey}
      >
        <div className="desk-search-input">
          <Search size={19} aria-hidden="true" />
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            ref={input}
            role="combobox"
            aria-label="搜标的、板块、功能"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={id}
            aria-describedby={id + "-keys"}
            aria-activedescendant={index >= 0 ? id + "-" + index : undefined}
            value={query}
            placeholder={
              scope === "command"
                ? "功能名称、拼音或首字母"
                : "名称、代码、拼音或首字母"
            }
            onChange={(e) => changeInput(e.currentTarget.value)}
            onPaste={(e) => {
              const value = e.clipboardData.getData("text/plain");
              const field = e.currentTarget;
              const replaced =
                (field.selectionEnd ?? 0) - (field.selectionStart ?? 0);
              if (value.length + query.length - replaced > 100) {
                e.preventDefault();
                setPasteError("粘贴内容超过 100 字，请只粘贴一个名称或代码。");
                setActive(null);
                setTerm("");
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
              setComposing(true);
              setActive(null);
              setTerm("");
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              compositionEndedAt.current = performance.now();
              setComposing(false);
              changeInput(e.currentTarget.value);
            }}
          />
          {(query || pasteError) && (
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

        {text && !inputError && (
          <div
            className="desk-command-filters"
            role="group"
            aria-label="按类型筛选"
          >
            {(Object.keys(searchTypes) as SearchType[]).map((type) => (
              <button
                key={type}
                type="button"
                aria-pressed={scope === type}
                onClick={() => filter(type)}
              >
                {searchTypes[type]}
              </button>
            ))}
          </div>
        )}
        {composing ? (
          <p role="status">正在输入…</p>
        ) : inputError ? (
          <p role="alert">{inputError}</p>
        ) : waiting ? (
          <p role="status">正在检索标的…</p>
        ) : error ? (
          <p role="alert">
            标的检索失败，
            {error === "Failed to fetch" ? "请检查本机服务。" : error}{" "}
            <button
              type="button"
              onClick={() => {
                response.reload();
                input.current?.focus();
              }}
            >
              重试
            </button>
          </p>
        ) : limited ? (
          <p role="status">仅列出相关度最高的部分结果，请补充名称或代码。</p>
        ) : !idle && !options.length ? (
          <p role="status">
            没有匹配的{scope === "all" ? "标的或功能" : searchTypes[scope]}。
          </p>
        ) : mismatch ? (
          <p role="status">粘贴的名称和代码未完全对应，请核对后选择。</p>
        ) : null}
        <div
          role="listbox"
          aria-label="搜索结果"
          id={id}
          ref={listbox}
          aria-busy={waiting || composing}
        >
          {home && (
            <>
              <div className="desk-recent">
                <span>最近查看 · 近 7 天</span>
                {recent.length > 3 && <small>共 {recent.length} 只</small>}
                {recent.length > 0 && (
                  <button type="button" onClick={clearHistory}>
                    清除最近记录
                  </button>
                )}
              </div>
              {historyError && (
                <p role="alert">浏览器限制了本地存储，未能清除最近记录。</p>
              )}
              {identities.length ? (
                <div
                  className="desk-command-history"
                  role="group"
                  aria-label="最近查看"
                >
                  {identities.map((option, i) => renderOption(option, i))}
                </div>
              ) : (
                <p>暂无记录</p>
              )}
            </>
          )}
          {idle && (
            <div className="desk-recent">
              <span>{home ? "常用入口" : "全部功能"}</span>
              <button
                type="button"
                onClick={() => filter(home ? "command" : "all")}
              >
                {home ? "全部功能" : "返回常用入口"}
              </button>
            </div>
          )}
          {home ? (
            <div
              role="group"
              aria-label="常用入口"
              className="desk-command-shortcuts"
            >
              {shortcuts.map((option, i) =>
                renderOption(option, i + identities.length, true),
              )}
            </div>
          ) : (
            options.map((option, i) => (
              <Fragment key={option.id}>
                {i === firstSuggestion && (
                  <div className="desk-command-suggestions">
                    可能想找 · 请核对名称和代码
                  </div>
                )}
                {renderOption(option, i)}
              </Fragment>
            ))
          )}
        </div>
        <div className="desk-command-keys" id={id + "-keys"}>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd>{" "}
            {index < 0 && !idle && options.length ? "先选择" : "选择"}
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> {home ? "关闭" : idle ? "返回" : "清空"}
          </span>
        </div>
      </div>
    </Modal>
  );
}
