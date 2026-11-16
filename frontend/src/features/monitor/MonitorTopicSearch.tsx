import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { instrumentSearchLayout } from "../../components/instrumentSearchLayout";
import "./MonitorTopicSearch.css";

export type MonitorTopicOption = {
  topic_id: string;
  name: string;
  kind: string;
  /** Distinct stocks in the caller's currently loaded scope, not market membership. */
  count: number;
};
export type MonitorTopicSearchProps = {
  countHint?: string;
  value: string;
  onQueryChange: (value: string) => void;
  onChoose: (topic: MonitorTopicOption) => void;
  topics: MonitorTopicOption[];
};
type TopicKind = "all" | "industry" | "concept";
const kindOptions: { key: TopicKind; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "industry", label: "行业" },
  { key: "concept", label: "概念" },
];
const topicKindName = (kind: string) =>
  kind === "industry" ? "行业" : kind === "concept" ? "概念" : "题材";
const validCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Search the complete supplied scope first; the eight-row cap is presentation only. */
export function matchingMonitorTopics(
  topics: MonitorTopicOption[],
  query: string,
  kind: TopicKind = "all",
) {
  const matches = makeFuzzyMatcher(query);
  const unique = new Map<string, MonitorTopicOption>();
  for (const topic of topics) {
    if (
      !topic ||
      typeof topic.topic_id !== "string" ||
      !topic.topic_id.trim() ||
      typeof topic.name !== "string" ||
      !topic.name.trim() ||
      unique.has(topic.topic_id)
    )
      continue;
    unique.set(topic.topic_id, topic);
  }
  const choices = [...unique.values()]
    .filter(
      (topic) =>
        (kind === "all" || topic.kind === kind) &&
        matches(topic.name, topic.topic_id, topicKindName(topic.kind)),
    )
    .sort(
      (left, right) =>
        (validCount(right.count) ? right.count : -1) -
          (validCount(left.count) ? left.count : -1) ||
        left.name.localeCompare(right.name, "zh-CN") ||
        left.topic_id.localeCompare(right.topic_id),
    );
  const names = new Map<string, number>();
  for (const topic of unique.values())
    names.set(topic.name, (names.get(topic.name) || 0) + 1);
  return {
    total: choices.length,
    items: choices.slice(0, 8),
    duplicateNames: new Set(
      [...names].filter(([, count]) => count > 1).map(([name]) => name),
    ),
  };
}

export default function MonitorTopicSearch({
  countHint,
  value,
  onQueryChange,
  onChoose,
  topics,
}: MonitorTopicSearchProps) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<TopicKind>("all");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [layout, setLayout] =
    useState<ReturnType<typeof instrumentSearchLayout>>(null);
  const [portalHost, setPortalHost] = useState<Element | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const compositionEndedAt = useRef(-Infinity);
  const listId = useId();
  const result = useMemo(
    () => matchingMonitorTopics(open ? topics : [], value, kind),
    [open, topics, value, kind],
  );
  const selectedIndex = Math.min(activeIndex, result.items.length - 1);
  const close = () => setOpen(false);
  const clear = () => {
    onQueryChange("");
    setKind("all");
    setActiveIndex(-1);
    setOpen(true);
    input.current?.focus();
  };
  const choose = (topic: MonitorTopicOption) => {
    // Names need not be unique across providers or kinds: preserve the exact ID.
    onChoose(topic);
    setActiveIndex(-1);
    input.current?.focus();
    close();
  };
  useEffect(() => setActiveIndex(-1), [value, kind]);
  useLayoutEffect(() => {
    if (!open) return;
    setPortalHost(
      container.current?.closest('[role="dialog"]') || document.body,
    );
    const place = (event?: Event) => {
      if (
        event?.type === "scroll" &&
        popup.current?.contains(event.target as Node)
      )
        return;
      const rect = container.current?.getBoundingClientRect();
      if (!rect) return;
      const next = instrumentSearchLayout(rect, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      setLayout(next ? { ...next, width: Math.min(420, next.width) } : null);
      if (!next) close();
    };
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (
        target &&
        !container.current?.contains(target) &&
        !popup.current?.contains(target)
      )
        close();
    };
    const key = (event: KeyboardEvent) => {
      if (composing.current || event.isComposing || event.keyCode === 229)
        return;
      if (
        !container.current?.contains(event.target as Node) &&
        !popup.current?.contains(event.target as Node)
      )
        return;
      if (event.key === "Tab") close();
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        input.current?.focus();
      }
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  useEffect(() => {
    if (open && selectedIndex >= 0)
      popup.current
        ?.querySelectorAll('[role="option"]')
        [selectedIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  return (
    <div className="monitor-topic-search" ref={container}>
      <Search size={15} aria-hidden="true" />
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label="搜索行业或概念"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined
        }
        autoComplete="off"
        placeholder="行业 / 概念 / 拼音 / 首字母"
        value={value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(event) => {
          onQueryChange(event.target.value);
          setActiveIndex(-1);
          setOpen(true);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          compositionEndedAt.current = performance.now();
        }}
        onKeyDown={(event) => {
          if (
            composing.current ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229
          )
            return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === "Tab") close();
          if (
            event.altKey &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight")
          ) {
            event.preventDefault();
            const index = kindOptions.findIndex((item) => item.key === kind);
            setKind(
              kindOptions[(index + (event.key === "ArrowRight" ? 1 : 2)) % 3]
                .key,
            );
            setOpen(true);
            setActiveIndex(-1);
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            const last = result.items.length - 1;
            setActiveIndex(
              !open || selectedIndex < 0
                ? event.key === "ArrowDown"
                  ? 0
                  : open
                    ? last
                    : 7
                : Math.max(
                    0,
                    Math.min(
                      last,
                      selectedIndex + (event.key === "ArrowDown" ? 1 : -1),
                    ),
                  ),
            );
          }
          if (
            event.key === "Enter" &&
            open &&
            performance.now() - compositionEndedAt.current >= 150 &&
            result.items[selectedIndex]
          ) {
            event.preventDefault();
            choose(result.items[selectedIndex]);
          }
        }}
      />
      {value && (
        <button
          type="button"
          className="monitor-topic-clear"
          aria-label="清空行业概念搜索"
          onClick={clear}
        >
          <X size={14} />
        </button>
      )}
      {open &&
        layout &&
        portalHost &&
        createPortal(
          <div
            className="monitor-topic-popup"
            ref={popup}
            style={{ position: "fixed", ...layout }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <div
              className="monitor-topic-kinds"
              role="group"
              aria-label="选择行业概念分类"
            >
              {kindOptions.map((item) => (
                <button
                  type="button"
                  key={item.key}
                  aria-pressed={kind === item.key}
                  onClick={() => {
                    setKind(item.key);
                    setActiveIndex(-1);
                    input.current?.focus();
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="monitor-topic-caption" aria-live="polite">
              <strong>
                {value.trim() ? `匹配 ${result.total} 个` : "常用行业与概念"}
              </strong>
              <span>
                {result.total > 8
                  ? `展示前 8 / ${result.total} 个，可继续输入缩小范围`
                  : "按当前已加载匹配股票数排序"}
              </span>
            </div>
            <div
              className="monitor-topic-options"
              role="listbox"
              id={listId}
              aria-label="行业概念搜索结果"
            >
              {result.items.map((topic, index) => (
                <button
                  type="button"
                  role="option"
                  id={`${listId}-${index}`}
                  key={topic.topic_id}
                  tabIndex={-1}
                  aria-selected={selectedIndex === index}
                  className={selectedIndex === index ? "is-active" : ""}
                  title={`${topic.name} · ${topicKindName(topic.kind)} · ${topic.topic_id}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(topic)}
                >
                  <span className="monitor-topic-name">
                    <strong>{topic.name}</strong>
                    {result.duplicateNames.has(topic.name) && (
                      <small>{topic.topic_id}</small>
                    )}
                  </span>
                  <span className="monitor-topic-meta">
                    <span className="monitor-topic-kind">
                      {topicKindName(topic.kind)}
                    </span>
                    <small>
                      {validCount(topic.count)
                        ? `${topic.count} 只`
                        : "数量待核验"}
                    </small>
                  </span>
                </button>
              ))}
            </div>
            {!result.items.length && (
              <div className="monitor-topic-empty">
                <p>没有匹配的行业或概念</p>
                <button type="button" onClick={clear}>
                  清空搜索与分类
                </button>
              </div>
            )}
            <div className="monitor-topic-foot">
              <span>
                {countHint ?? "数量仅为当前已加载的去重股票，非全市场成分。"}
              </span>
              <small>↑ ↓ 选择 · Enter 确认 · Esc 收起 · Alt+← → 切分类</small>
            </div>
          </div>,
          portalHost,
        )}
    </div>
  );
}
