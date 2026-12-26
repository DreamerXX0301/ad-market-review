import { isCalendarDate } from "../../components/marketDate.ts";
import type { NewsRow } from "./DeskNewsData";

export type Sector = {
  topic_code: string;
  name: string;
  kind: "industry" | "concept";
  change_pct: number | null;
};
export type Directory = {
  version: "news-sectors-v1";
  date: string;
  previous: boolean;
  as_of: string;
  snapshot_id: string;
  source: "fuyao";
  items: Sector[];
  reason?: string | null;
};
export type Match = Sector & { via: "来源标签" | "标题提及"; term: string };
export type Choice = { key: string; code: string };

const normal = (s: string) => s.normalize("NFKC").trim().toUpperCase();
const code = /^\d{6}\.(TI|SH|SZ)$/;
const ascii = /[A-Z0-9]/;
// Only named equivalents. Fuzzy search or cutting "概念" off every board
// would turn an ordinary company, product or location into a sector claim.
const synonyms: Record<string, string[]> = {
  "6G概念": ["6G"],
  PCB概念: ["PCB"],
  人工智能: ["AI"],
  "东数西算(算力)": ["东数西算", "算力"],
};
const shortTitle = new Set([
  "5G",
  "6G",
  "AI",
  "稀土",
  "钢铁",
  "水泥",
  "白酒",
  "猪肉",
  "中药",
  "疫苗",
  "流感",
  "电力",
  "火电",
  "水电",
  "风电",
  "核电",
  "电池",
  "储能",
  "煤炭",
  "燃气",
  "军工",
  "芯片",
  "算力",
  "光伏",
  "航运",
  "高铁",
  "信创",
]);

export function isNewsDirectory(
  data: Directory | null,
  date: string,
  previous: boolean,
): data is Directory {
  return (
    !!data &&
    data.version === "news-sectors-v1" &&
    data.source === "fuyao" &&
    data.date === date &&
    data.previous === previous &&
    isCalendarDate(data.as_of) &&
    (previous ? data.as_of < date : data.as_of <= date) &&
    !!data.snapshot_id &&
    Array.isArray(data.items)
  );
}

export function sectorMatcher(items: Sector[]) {
  const byTerm = new Map<string, Sector | null>();
  const codes = new Map<string, number>();
  for (const item of items)
    if (item?.topic_code)
      codes.set(item.topic_code, (codes.get(item.topic_code) || 0) + 1);
  for (const row of items) {
    if (
      !row ||
      !code.test(row.topic_code) ||
      codes.get(row.topic_code) !== 1 ||
      !["industry", "concept"].includes(row.kind) ||
      typeof row.name !== "string" ||
      !(row.change_pct === null || Number.isFinite(row.change_pct))
    )
      continue;
    const name = normal(row.name);
    if (!name) continue;
    for (const term of [name, ...(synonyms[name] || [])]) {
      const current = byTerm.get(term);
      byTerm.set(
        term,
        current === undefined || current?.topic_code === row.topic_code
          ? row
          : null,
      );
    }
  }
  const starts = new Map<string, string[]>();
  for (const [term, row] of byTerm) {
    if (!row || (term.length < 3 && !shortTitle.has(term))) continue;
    const bucket = starts.get(term[0]) || [];
    bucket.push(term);
    starts.set(term[0], bucket);
  }
  for (const bucket of starts.values())
    bucket.sort((a, b) => b.length - a.length);
  return ({ item, category, searchHit }: NewsRow) => {
    const matches = new Map<string, Match>();
    function add(term: string, via: Match["via"]) {
      const row = byTerm.get(normal(term));
      if (row && !matches.has(row.topic_code))
        matches.set(row.topic_code, { ...row, term, via });
    }
    if (!category.filters.includes("industry")) return [];
    for (const tag of item.topics || []) add(tag.name, "来源标签");
    const title = normal(item.title);
    for (let i = 0; i < title.length; i++) {
      const bucket = starts.get(title[i]);
      if (!bucket) continue;
      const term = bucket.find(
        (t) =>
          title.startsWith(t, i) &&
          !(ascii.test(t[0]) && ascii.test(title[i - 1] || "")) &&
          !(ascii.test(t.at(-1)!) && ascii.test(title[i + t.length] || "")),
      );
      if (!term) continue;
      add(term, "标题提及");
      i += term.length - 1;
    }
    const results = [...matches.values()];
    // Only promote a board already linked by the original story. A search
    // term on its own is never evidence of a company or sector association.
    if (searchHit && results.length > 1) {
      const target = byTerm.get(normal(searchHit.term).replace(/\s/gu, ""));
      const index = results.findIndex(
        (row) => row.topic_code === target?.topic_code,
      );
      if (index > 0) results.unshift(...results.splice(index, 1));
    }
    return results;
  };
}
