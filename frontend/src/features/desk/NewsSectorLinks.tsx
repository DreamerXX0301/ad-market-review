import { lazy, Suspense, useMemo, useState } from "react";
import { useApi } from "../../lib/api";
import { percent } from "../../lib/format";
import { Change } from "./Prototype";
import type { NewsReading } from "./DeskNewsDetails";
import type { NewsRow } from "./DeskNewsData";
import {
  isNewsDirectory,
  sectorMatcher,
  type Choice,
  type Directory,
  type Match,
} from "./newsSectors";
import "./NewsSectorLinks.css";

const NewsSectorPanel = lazy(() => import("./NewsSectorPanel"));

export type LinkProps = {
  sectorLinks?: Match[];
  quoteDate: string;
  chooseSector: (choice: Choice) => void;
};

const monthDay = (value: string) => value.slice(5).replace("-", "/");

export function NewsSectorLinks({
  rowKey,
  active,
  sectorLinks,
  quoteDate,
  chooseSector,
}: LinkProps & { rowKey: string; active: boolean }) {
  if (!sectorLinks?.length) return null;
  const first = sectorLinks[0];
  const rest = sectorLinks.length - 1;
  const explanation = sectorLinks
    .map(
      (s) =>
        s.via + "「" + s.term + "」 · " + s.name + " " + percent(s.change_pct),
    )
    .join("，");
  return (
    <div className="news-board-links">
      <button
        type="button"
        data-news-sector={first.topic_code}
        tabIndex={active ? 0 : -1}
        title={
          quoteDate +
          " 收盘 · " +
          explanation +
          "。查看板块 K 线、成分股和近期异动"
        }
        aria-label={
          "查看" +
          first.name +
          "板块，" +
          quoteDate +
          "收盘 " +
          (first.change_pct === null
            ? "涨跌幅待核验"
            : percent(first.change_pct)) +
          (rest ? "，另有" + rest + "个相关板块" : "")
        }
        onClick={() => chooseSector({ key: rowKey, code: first.topic_code })}
      >
        <time dateTime={quoteDate}>{monthDay(quoteDate)}</time>
        <strong>{first.name}</strong>
        <Change value={first.change_pct} />
        {rest > 0 && <span className="news-board-more">+{rest}</span>}
      </button>
    </div>
  );
}

export function useNewsSectors(
  reading: NewsReading,
  entries: NewsRow[],
  previous: boolean,
) {
  const [choice, choose] = useState<Choice | null>(null);
  const { date, businessDate, onSectorStock } = reading;
  const needed =
    !!onSectorStock &&
    entries.some((r) => r.category.filters.includes("industry"));
  const path = needed
    ? "/market/news-events/sectors?" +
      new URLSearchParams({ date, previous: String(previous) })
    : null;
  const result = useApi<Directory>(path, [businessDate]);
  const data =
    path && !result.error && isNewsDirectory(result.data, date, previous)
      ? result.data
      : null;
  const links = useMemo(() => {
    const map = new Map<string, Match[]>();
    if (!data) return map;
    const find = sectorMatcher(data.items);
    for (const row of entries) {
      const matches = find(row);
      if (matches.length) map.set(row.key, matches);
    }
    return map;
  }, [data, entries]);
  const choices = choice ? links.get(choice.key) : undefined;
  return {
    links,
    choose,
    date: data?.as_of || "",
    status:
      data && links.size ? (
        <span
          className="news-board-date"
          title={
            data.as_of +
            " 同花顺板块指数收盘。按来源标签或标题明确提及的名称匹配，方向键 → 可查看详情。"
          }
        >
          板块 · {monthDay(data.as_of)} 收盘
        </span>
      ) : needed && result.error ? (
        <button
          type="button"
          className="link"
          title={result.error}
          onClick={result.reload}
        >
          重读板块行情
        </button>
      ) : null,
    panel:
      choice &&
      data &&
      choices &&
      onSectorStock &&
      choices.some((s) => s.topic_code === choice.code) ? (
        <Suspense
          fallback={
            <div className="meta" role="status">
              正在打开板块…
            </div>
          }
        >
          <NewsSectorPanel
            key={choice.key + data.as_of + data.snapshot_id}
            items={choices}
            initial={choice.code}
            directory={data}
            reloadDirectory={result.reload}
            onStock={onSectorStock}
            businessDate={businessDate}
            publishedDates={reading.publishedDates}
            close={() => choose(null)}
          />
        </Suspense>
      ) : null,
  };
}
