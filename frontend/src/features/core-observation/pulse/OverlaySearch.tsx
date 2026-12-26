import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { ChainRow, Desk } from "./model";
import { usePulse } from "./model";
import { Note, P } from "./Ui";

type Found = Pick<ChainRow, "id" | "name" | "venue" | "p">;
type Response = { query: string; total: number; rows: Found[] };

export default function OverlaySearch({
  ctx,
  focus,
  scope,
  select,
  exclude,
}: {
  ctx: Desk;
  focus: string;
  exclude?: string[];
  scope: ChainRow[];
  select: (code: string) => void;
}) {
  const [term, find] = useState(""),
    [q, fetchFor] = useState(""),
    [chosen, highlight] = useState(0);
  const [composing, compose] = useState(false);
  const menu = useId(),
    list = useRef<HTMLDivElement>(null);
  const key = term.trim();
  useEffect(() => {
    if (!key || composing) {
      fetchFor("");
      return;
    }
    const timer = window.setTimeout(() => fetchFor(key), 130);
    return () => clearTimeout(timer);
  }, [key, composing]);
  const search = usePulse<Response>(
    "symbols",
    ctx,
    { q },
    q !== "" && q === key && !composing,
  );
  const pending = key !== q || (!search.error && search.data?.query !== key);
  const members = useMemo(() => new Set(scope.map((s) => s.id)), [scope]);
  const hits = pending
    ? []
    : search.data?.rows.filter(
        (s) => s.id !== focus && !exclude?.includes(s.id),
      ) || [];
  const selected = hits[chosen];
  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView({ block: "nearest" });
  }, [chosen, selected?.id]);
  function change(v: string) {
    find(v);
    highlight(0);
  }
  function pick(v: string) {
    select(v);
    change("");
  }
  return (
    <div
      className="cp-lookup"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) change("");
      }}
    >
      <label className="cp-find">
        <Search size={15} />
        <input
          value={term}
          maxLength={32}
          role="combobox"
          aria-label="搜索对比股名称或代码"
          aria-autocomplete="list"
          aria-expanded={!!key}
          aria-controls={key ? menu : undefined}
          aria-activedescendant={selected ? menu + "-" + chosen : undefined}
          placeholder="全市场 · 名称或代码"
          autoComplete="off"
          onChange={(e) => change(e.target.value)}
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          onKeyDown={(e) => {
            if (composing || e.nativeEvent.isComposing || !key) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              change("");
            }
            if (!hits.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              highlight(
                (chosen + (e.key === "ArrowDown" ? 1 : -1) + hits.length) %
                  hits.length,
              );
            }
            if (e.key === "Enter" && selected) {
              e.preventDefault();
              pick(selected.id);
            }
          }}
        />
      </label>
      {key && (
        <div
          className="cp-menu"
          role="listbox"
          aria-label="叠加搜索结果"
          id={menu}
          ref={list}
        >
          {hits.map((t, i) => (
            <button
              type="button"
              key={t.id}
              role="option"
              id={menu + "-" + i}
              aria-selected={i === chosen}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(t.id)}
            >
              <span>
                {t.name} <small>{t.id}</small>
                <small>
                  {t.venue} · {members.has(t.id) ? "题材链内" : "仅叠加"}
                </small>
              </span>
              <P v={t.p} />
            </button>
          ))}
          {!hits.length && (
            <Note error={key === q ? search.error : ""} reload={search.reload}>
              {pending
                ? "正在搜索…"
                : search.data?.total === 1
                  ? "这只股票已是对照基准"
                  : "当日市场中未匹配到个股"}
            </Note>
          )}
          {(search.data?.total || 0) > 24 && !pending && (
            <small>仅列匹配度靠前的结果，可补全名称或代码。</small>
          )}
        </div>
      )}
    </div>
  );
}
