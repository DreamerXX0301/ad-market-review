import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type { Row } from "../../lib/api";
import {
  instrumentSearchRequest,
  searchResultView,
} from "../../components/searchPresentation";

export const searchTypes = {
  all: "全部",
  stock: "股票",
  index: "指数",
  industry: "行业",
  concept: "概念",
  command: "功能",
} as const;
export type SearchType = keyof typeof searchTypes;

// Only select shortcuts from the entries supplied by the shell.
export const frequentPages = [
  "intraday",
  "noon",
  "news-events",
  "sectors",
  "market",
  "auction",
  "indices",
  "watchlist",
];

const aliases: Record<string, string> = {
  intraday: "盘中",
  noon: "午评",
  "news-events": "消息",
  sectors: "板块",
  watchlist: "自选股",
};
const compact = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u200b-\u200d\ufeff]/g, "");

// Preserve explicit venue qualifiers. A bare six-digit code can refer to
// both an index and a stock, and a pasted label is never an identity.
export function deskQuery(raw: string) {
  const value = compact(raw);
  const invalid = (issue: string) => ({ text: "", name: "", issue });
  if (value.length > 100) return invalid("搜索内容请控制在 100 字以内。");
  // A maxlength boundary may split an emoji. Never pass a lone surrogate
  // to encodeURIComponent.
  if (/[\ud800-\udfff]/u.test(value)) return invalid("输入包含不完整的字符。");
  if ((value.match(/\d{6}/g)?.length ?? 0) > 1)
    return invalid("请一次只搜索一个代码。");
  const pasted = value
    .replace(/^(?:股票代码|证券代码|代码):?/, "")
    .replace(/[$()\[\]【】,]/g, "");
  const code = pasted.match(
    /(?:(sh|sz|bj|ti)[.:-]?)?(\d{6})(?:[.:-]?(sh|sz|bj|ti))?/,
  );
  if (code && !(code[1] && code[3])) {
    const name = pasted.replace(code[0], "");
    if (
      !name ||
      ((pasted.startsWith(code[0]) || pasted.endsWith(code[0])) &&
        /[\u3400-\u9fff]/.test(name) &&
        /^[*a-z\u3400-\u9fff·-]+$/.test(name))
    ) {
      const exchange = code[1] || code[3];
      return {
        text: code[2] + (exchange ? "." + exchange : ""),
        name,
        issue: "",
      };
    }
  }
  return { text: value, name: "", issue: "" };
}

export function deskSearchRequest(text: string) {
  const request = instrumentSearchRequest(text, true);
  if (!request) return null;
  // /search ranks all four kinds together. Filter a single bounded response
  // so that changing tabs cannot lose a kind beyond the picker's first 12.
  const [route, query] = request.split("?");
  const params = new URLSearchParams(query);
  params.set("limit", "100");
  return route + "?" + params;
}

/** Never expose an earlier query's rows or error while debouncing or composing. */
export function deskSearchRead(
  query: string,
  term: string,
  read: { loading: boolean; error: string; data: Row | null },
) {
  const waiting = !!query && (query !== term || read.loading);
  if (!query || waiting) return { waiting, data: null, error: "" };
  if (read.error) return { waiting, data: null, error: read.error };
  if (read.data?.query !== query || !Array.isArray(read.data.items))
    return { waiting, data: null, error: "检索结果与当前输入不符，请重试。" };
  return { waiting, data: read.data, error: "" };
}

export type Command = {
  id: string;
  label: string;
  hint: string;
};

// Retain server order within each relevance tier, including its rotation
// between stocks, indices, industries and concepts.
const rank = {
  exact: 0,
  prefix: 1,
  contains: 2,
  phonetic: 3,
  hint: 4,
  suggestion: 5,
};

export function matchCommands<T extends Command>(commands: T[], text: string) {
  const phonetic = /^[a-z]{2,}$/.test(text) && makeFuzzyMatcher(text);
  function score({ id, label, hint }: Command) {
    const title = compact(label);
    const alias = aliases[id];
    if (!text || title === text || alias === text || id === text)
      return rank.exact;
    if (title.startsWith(text)) return rank.prefix;
    if (title.includes(text) || alias?.includes(text)) return rank.contains;
    if (phonetic && phonetic(title, alias)) return rank.phonetic;
    if ((text.length > 1 && id.includes(text)) || compact(hint).includes(text))
      return rank.hint;
    return null;
  }
  return commands.flatMap((command) => {
    const priority = score(command);
    return priority === null ? [] : [{ ...command, rank: priority }];
  });
}

export function matchIdentities(rows: Row[], scope: SearchType, name: string) {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const view = searchResultView(row);
    if (
      !view.selectable ||
      !["stock", "index", "industry", "concept"].includes(view.kind) ||
      view.sector !== (view.kind === "industry" || view.kind === "concept") ||
      (row.target_type &&
        row.target_type !== (view.sector ? "sector" : view.kind)) ||
      (scope !== "all" && scope !== view.kind) ||
      seen.has(view.key)
    )
      return [];
    seen.add(view.key);
    const label = typeof row.name === "string" ? row.name.trim() : "";
    const match: unknown = row.match_type;
    const suggested =
      row.is_suggestion === true || match === "typo" || match === "homophone";
    const priority = suggested
      ? rank.suggestion
      : match === "exact" || match === "prefix" || match === "contains"
        ? rank[match]
        : rank.phonetic;
    return [
      {
        id: view.key,
        label: label && label !== view.code ? label : "名称未提供",
        group: view.label,
        code: view.code as string,
        hint: view.matchLabel || "",
        suggested,
        nameMismatch: !!name && name !== compact(label),
        row,
        view,
        rank: priority,
      },
    ];
  });
}

type Ranked = {
  id: string;
  rank: number;
  suggested?: boolean;
  nameMismatch?: boolean;
};

export function orderDeskMatches(left: Ranked, right: Ranked) {
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.rank === rank.exact)
    return Number(!!left.nameMismatch) - Number(!!right.nameMismatch);
  // A common shortcut such as 消息 (xx) can share its initials with many
  // stocks. Keep it visible without treating it as an unambiguous choice.
  return (
    Number(frequentPages.includes(right.id)) -
    Number(frequentPages.includes(left.id))
  );
}

export function defaultDeskIndex(options: Ranked[]) {
  const first = options[0];
  // Never use Enter alone to guess between equal matches, open a spelling
  // suggestion or silently accept a different name from the pasted one.
  if (
    !first ||
    first.suggested ||
    first.nameMismatch ||
    first.rank === options[1]?.rank
  )
    return -1;
  return 0;
}

export function moveDeskIndex(index: number, count: number, step: 1 | -1) {
  if (!count) return -1;
  if (index < 0) return step > 0 ? 0 : count - 1;
  return (index + step + count) % count;
}
