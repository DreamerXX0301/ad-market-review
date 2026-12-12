/** 10-watch and 28-track. Positive membership always retains its source day. */
import { useStockTopics } from "./useStockTopics";
import RelatedTags from "./RelatedTags";
import { useMemo, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import {
  instrumentSearchRequest,
  searchResultView,
} from "../../components/searchPresentation";
import { Loading, ErrorBox } from "../../components/UI";
import { useApi, list, type Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { Change, FindInput, Head, Note, Seg } from "./Prototype";
import { Field, Sheet, useSearchTerm } from "./DeskControls";
import { boundSummary } from "./deskData";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";

type PoolProps = {
  day: string;
  summary: Row | null;
  onStock: OpenStock;
  action: (row: Row) => ReactNode;
};
export function usePoolSuggestions(day?: string, snapshotId?: string) {
  const read = useApi<Row>(
    day ? "/market/desk/summary?date=" + encodeURIComponent(day) : null,
  );
  const bound = day ? boundSummary(read.data, day) : null;
  return {
    ...read,
    data:
      bound && (!snapshotId || snapshotId === bound.snapshot_id) ? bound : null,
  };
}
export function PoolPick({
  day,
  summary,
  onStock,
  action,
  loading,
  error,
  reload,
}: PoolProps & { loading: boolean; error: string; reload: () => void }) {
  const [sort, set] = useState("amount");
  const ordered = list(
    sort === "amount" ? summary?.top_amount : summary?.top_gainers,
  );
  const picks = ordered.slice(0, 5);
  const tags = useStockTopics(
    day,
    picks.map((r) => r.instrument_id),
    summary?.snapshot_id,
  );
  return (
    <section className="card pick-market">
      <Head title="从行情选入">
        <Seg
          label="候选来源"
          items={[
            ["amount", "成交额榜"],
            ["up", "涨幅榜"],
          ]}
          value={sort}
          onChange={set}
          micro
        />
      </Head>
      <div className="padx pb vlist">
        {picks.length ? (
          picks.map((r, i) => (
            <div key={r.instrument_id} className="pick-row">
              <span className={"row-rank" + (i < 3 ? " top" : "")}>
                {String(i + 1).padStart(2, "0")}
              </span>
              <StockName
                row={r}
                date={day}
                onStock={onStock}
                rows={ordered}
                label={sort === "amount" ? "成交额榜" : "涨幅榜"}
                showHeight={false}
              />
              <div className="pick-topics">
                <RelatedTags
                  row={tags.data?.get(r.instrument_id)}
                  date={day}
                  scope="dated"
                  compact
                  limit={2}
                />
              </div>
              <span className="push">
                <Change value={r.change_pct} />
              </span>
              {action(r)}
            </div>
          ))
        ) : loading ? (
          <Loading />
        ) : error ? (
          <ErrorBox message={error} retry={reload} />
        ) : (
          <Note>该日没有可核验的行情榜。</Note>
        )}
      </div>
      <div className="footnote">{day || "行情日待核验"} · 已发布收盘</div>
    </section>
  );
}
export function PoolChooser({
  day,
  summary,
  onStock,
  action,
  title,
  close,
  children,
}: PoolProps & { title: string; close: () => void; children?: ReactNode }) {
  const [q, set] = useState(""),
    term = useSearchTerm(q),
    query = q.trim();
  const read = useApi<Row>(instrumentSearchRequest(term, false, true));
  const rows = query
    ? list(
        read.data?.query === term && read.data.stocks_only ? read.data : null,
      ).filter(
        (row) => searchResultView(row).selectable && row.kind === "stock",
      )
    : list(summary?.top_amount);
  const tags = useStockTopics(
    day,
    rows.map((r) => r.instrument_id),
    summary?.snapshot_id,
  );
  return (
    <Sheet title={title} close={close} back="完成" wide={false}>
      <FindInput label="股票名称、代码或首字母" value={q} change={set} />
      {children}
      <div className="poolresults vlist">
        {rows.map((r) => (
          <div className="pick-row" key={r.instrument_id}>
            <StockName
              row={r}
              date={day}
              rows={rows}
              onStock={onStock}
              label="选择股票"
              showHeight={false}
            />
            <div className="pick-topics">
              <RelatedTags
                row={tags.data?.get(r.instrument_id)}
                date={day}
                scope="dated"
                compact
                limit={2}
              />
            </div>
            {r.is_suggestion && <span className="tag amber">近似建议</span>}
            <span className="push">
              {query ? (
                <small className="sub">{r.match_label}</small>
              ) : (
                <Change value={r.change_pct} />
              )}
            </span>
            {action(r)}
          </div>
        ))}
        {!rows.length &&
          (query && (!term || read.loading) ? (
            <Loading />
          ) : read.error ? (
            <ErrorBox message={read.error} retry={read.reload} />
          ) : (
            <Note>
              {query
                ? "无匹配股票。清空输入可从成交额榜选择。"
                : "输入名称或代码，在已留存股票中查找。"}
            </Note>
          ))}
      </div>
      <p className="sub">
        {day && "行情截至 " + day + " · "}最多列出 12
        个匹配结果，近似建议需要核对代码。
      </p>
    </Sheet>
  );
}

export type Tags = {
  ids: string[];
  relation: "any" | "all";
  known: "withUnknown" | "known";
};
export const defaultTags: Tags = {
  ids: [],
  relation: "any",
  known: "withUnknown",
};
export function currentTags(row: Row) {
  return [
    ...new Map(
      [...list(row.current_industries), ...list(row.current_topics)]
        .filter((t) => t.topic_id)
        .map((t) => [t.topic_id, t]),
    ).values(),
  ];
}
export function matchesTags(row: Row, filter: Tags) {
  if (!filter.ids.length && filter.known === "withUnknown") return true;
  const ids = new Set(currentTags(row).map((t) => t.topic_id));
  if (!ids.size) return filter.known === "withUnknown";
  if (!filter.ids.length) return true;
  return filter.relation === "any"
    ? filter.ids.some((id) => ids.has(id))
    : filter.ids.every((id) => ids.has(id));
}
export function TagChooser({
  rows,
  filter,
  set,
}: {
  rows: Row[];
  filter: Tags;
  set: (m: Tags) => void;
}) {
  const [q, search] = useState("");
  const tags = useMemo(
    () => new Map(rows.flatMap(currentTags).map((r) => [r.topic_id, r])),
    [rows],
  );
  const matches = makeFuzzyMatcher(q);
  const visible = Array.from(tags.values())
    .filter((r) => matches(r.name, r.source_code))
    .slice(0, 60);
  const toggle = (id: string) =>
    set({
      ...filter,
      ids: filter.ids.includes(id)
        ? filter.ids.filter((i) => i !== id)
        : [...filter.ids, id].slice(0, 20),
    });
  return (
    <div className="report-chunk ui-tag-filter">
      <div className="spread">
        <h3>题材与行业</h3>
        <span className="tag">{filter.ids.length} / 20</span>
      </div>
      <FindInput
        label="检索分类"
        value={q}
        change={search}
        placeholder="名称、代码、首字母"
      />
      <div className="ui-select-tags ui-tags-scroll">
        {visible.map((t) => {
          const chosen = filter.ids.includes(t.topic_id);
          return (
            <button
              type="button"
              key={t.topic_id}
              disabled={!chosen && filter.ids.length >= 20}
              className={chosen ? "pill on" : "pill"}
              aria-pressed={chosen}
              onClick={() => toggle(t.topic_id)}
              title={[
                t.source_code,
                "采集日 " + (t.source_observed_date || "待核验"),
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              {t.name}
            </button>
          );
        })}
        {!visible.length && (
          <small className="sub">当前名单没有已知的匹配归属。</small>
        )}
      </div>
      {!!filter.ids.length && (
        <div className="ui-select-tags">
          {filter.ids.map((id) => (
            <button
              type="button"
              className="btn small"
              onClick={() => toggle(id)}
              key={id}
            >
              {tags.get(id)?.name || "原归属已变更"} <X size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="clean-fields">
        <Field
          label="匹配关系"
          value={filter.relation}
          change={(v) => set({ ...filter, relation: v })}
          items={[
            ["any", "任一"],
            ["all", "全部"],
          ]}
        />
        <Field
          label="缺少归属"
          value={filter.known}
          change={(v) => set({ ...filter, known: v })}
          items={[
            ["withUnknown", "包含待核"],
            ["known", "仅可核验"],
          ]}
        />
      </div>
      <small className="sub">
        按当前本地正归属筛选。仅列前 60 个分类，缺少记录的股票归属待核验。
      </small>
    </div>
  );
}
