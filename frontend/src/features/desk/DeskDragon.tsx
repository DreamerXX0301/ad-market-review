/** 23-ranking. Preserve the source-day hash for seat/name searches. */
import { useAllStockTopics, stockTopicSortKey } from "./useStockTopics";
import RelatedTags from "./RelatedTags";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, CircleHelp, RefreshCw, Search } from "lucide-react";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { integer } from "../../lib/format";
import {
  createStockNavigation,
  type StockChartTool,
  type StockNavigation,
} from "../../components/stockNavigation";
import { ErrorBox, Loading } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import {
  dragonTigerSummary,
  type DragonTigerBoard,
  type DragonTigerPeriod,
} from "../market/dragonTigerPresentation";
import { useHistoricalPrefetch } from "../market/useHistoricalPrefetch";
import { Change, Head, Metrics, Note, Pager, Seg, Title } from "./Prototype";
import OrderHead from "./OrderHead";
import {
  disclosureRows,
  disclosureSort,
  dragonArchive,
  type DisclosureRow,
  type DisclosureSort,
  type SearchResult,
} from "./dragonData";
import {
  DisclosureInfo,
  FlowAmount,
  FlowRange,
  FlowSeats,
  names,
} from "./DeskDragonDetail";
import "./DeskMarkets.css";

type Props = {
  date: string;
  latestDate?: string;
  prefetchDates?: string[];
  onStock: (
    id: string,
    navigation?: StockNavigation,
    tool?: StockChartTool,
  ) => void;
  onNavigate: (route: string, context?: Row) => void;
};
const boards = (["all", "org", "hot_money"] as const).map(
  (k) => [k, names[k]] as const,
);
const sorts = [
  ["net", "净额"],
  ["buy", "买入"],
  ["sell", "卖出"],
  ["org", "机构净额"],
] as const;
const perPage = 12;
export default function DeskDragon({
  date,
  latestDate,
  prefetchDates,
  onStock,
  onNavigate,
}: Props) {
  const active = usePageActive();
  const path = "/market/dragon-tiger?date=" + encodeURIComponent(date);
  const result = useApi<Row>(date ? path : null);
  const data = !result.error && result.data?.date === date ? result.data : null;
  const settled = !result.loading && !!data;
  useHistoricalPrefetch(
    settled &&
      date === latestDate &&
      data?.availability?.available === true &&
      !!data.collection_snapshot_id,
    path,
    date,
    data?.snapshot_id,
    prefetchDates,
    settled,
  );
  const [board, changeBoard] = useState<DragonTigerBoard>("all");
  const [period, changePeriod] = useState<DragonTigerPeriod>(1);
  const [sort, order] = useState<DisclosureSort>({ key: "net", order: "desc" });
  const [label, filter] = useState(""),
    [showTags, expand] = useState(false);
  const [query, find] = useState(""),
    [term, search] = useState(""),
    [composing, compose] = useState(false);
  const [page, select] = useState(0),
    [panel, open] = useState<"range" | "source" | "seat" | null>(null);
  const [selected, choose] = useState("");
  const refs = useRef(new Map<string, HTMLTableRowElement>());
  const phrase = query.trim(),
    proof = data?.day_record_sha256;
  const handled = useRef("");
  const scope = JSON.stringify([date, proof, board, label, phrase]);
  useEffect(() => {
    if (!active || composing) return;
    const timer = setTimeout(() => search(phrase), 200);
    return () => clearTimeout(timer);
  }, [active, phrase, composing]);
  useEffect(() => {
    select(0);
    filter("");
    choose("");
    open(null);
    expand(false);
  }, [date]);
  const key =
    phrase && !composing && term === phrase && proof
      ? "/market/dragon-tiger/search?" +
        new URLSearchParams({ date, query: phrase, archive_sha256: proof })
      : null;
  const lookup = useApi<SearchResult>(key);
  const s =
    key && lookup.data?.date === date && lookup.data.query === phrase
      ? lookup.data
      : null;
  const ready =
    s?.available === true &&
    s.day_record_sha256 === proof &&
    s.snapshot_id === data?.snapshot_id;
  const source = useMemo(() => dragonArchive(data, date), [data, date]);
  const searching = !!phrase && source.available(board);
  const searchError = searching
    ? !proof
      ? "当前档案无法核验搜索版本。"
      : key
        ? lookup.error ||
          (s && !ready
            ? s.reason || "检索版本与榜单不同，请重新读取本地档案。"
            : "")
        : ""
    : "";
  const matches = ready ? s.matches : undefined;
  const pending = searching && !searchError && !matches;
  const both = useMemo(
    () => ({
      1: disclosureRows(source, board, 1, phrase, matches),
      3: disclosureRows(source, board, 3, phrase, matches),
    }),
    [source, board, phrase, matches],
  );
  const { rows, groups } = both[period];
  const related = useAllStockTopics(
    date,
    rows.map((r) => r.instrument_id),
    data?.snapshot_id,
  );
  const visible = useMemo(
    () =>
      disclosureSort(rows, label, sort, (r) =>
        stockTopicSortKey(related.data?.get(r.instrument_id || ""), date),
      ),
    [rows, label, sort, date, related.data],
  );
  const other = period === 1 ? 3 : 1;
  useEffect(() => {
    if (!phrase) {
      handled.current = "";
      return;
    }
    if (!matches || handled.current === scope || !active) return;
    handled.current = scope;
    if (!label && !rows.length && both[other].rows.length) {
      changePeriod(other);
      select(0);
    }
  }, [active, scope, phrase, matches, rows.length, label, other, both]);
  const current = visible.find((r) => r.key === selected);
  const count = Math.max(1, Math.ceil(visible.length / perPage)),
    index = Math.min(count - 1, page);
  const shown = visible.slice(index * perPage, (index + 1) * perPage);
  const summary = dragonTigerSummary(
    visible,
    label ? "hot_money" : "all",
    label || null,
    source.available(board) && !pending && !searchError,
  );
  function reset() {
    select(0);
    changeBoard("all");
    filter("");
    expand(false);
    find("");
    search("");
    choose("");
    handled.current = "";
  }
  function chart(row: DisclosureRow, tool?: StockChartTool) {
    if (row.instrument_id)
      onStock(
        row.instrument_id,
        createStockNavigation(visible, {
          source: "market",
          label: "龙虎榜当前筛选",
          scopeKey: [scope, period, sort.key, sort.order].join("|"),
          asOf: date,
        }),
        tool,
      );
  }
  function seat(row: DisclosureRow) {
    choose(row.key);
    open("seat");
  }
  function back() {
    open(null);
    requestAnimationFrame(() => {
      const row = refs.current.get(selected);
      row?.scrollIntoView({ block: "nearest" });
      row?.focus({ preventScroll: true });
    });
  }
  function change(key: DisclosureSort["key"]) {
    order({
      key,
      order: sort.key === key && sort.order === "desc" ? "asc" : "desc",
    });
    select(0);
  }
  function setPeriod(n: DragonTigerPeriod) {
    handled.current = scope;
    changePeriod(n);
    filter("");
    select(0);
    choose("");
    expand(false);
  }
  function setBoard(b: DragonTigerBoard) {
    changeBoard(b);
    select(0);
    filter("");
    choose("");
    expand(false);
  }
  function byLabel(t: string) {
    filter(label === t ? "" : t);
    select(0);
    choose("");
  }
  function refresh() {
    result.reload();
    if (key) lookup.reload();
    related.reload();
  }
  const columns = [
    ["name", "证券"],
    ["industry", "行业 / 题材", "industry-col"],
    ["change", "当日涨幅"],
    ["buy", "榜单买入"],
    ["sell", "榜单卖出"],
    ["net", label ? "标签净额" : "榜单净额"],
    ["org", "机构净额"],
    ["tags", "来源标签", "cell-left"],
  ] as const;
  const activeSort = {
    column: columns.findIndex(([key]) => key === sort.key),
    direction: sort.order,
  };
  const controls = (n: DragonTigerPeriod) => (
    <>
      {n === 1 ? "单日" : "三日累计"}
      {ready ? " · " + both[n].rows.length : ""}
    </>
  );
  const show = showTags
    ? groups
    : groups.filter(([t], i) => i < 6 || t === label);
  return (
    <div className="ui-view ui-dragon" data-ui-page="dragon-tiger">
      <Title
        title="龙虎榜"
        sub="同一证券按披露窗口去重。名称看个股，点行内空白或“席位”核对买卖明细。"
      >
        <div className="elastic">
          <button
            type="button"
            className="icon small"
            onClick={refresh}
            aria-label="刷新本地龙虎榜"
          >
            <RefreshCw size={15} />
          </button>
          <button
            type="button"
            className="btn"
            disabled={!data}
            onClick={() => open("range")}
          >
            补齐与留存
          </button>
          <button
            type="button"
            className="btn"
            disabled={!data}
            onClick={() => open("source")}
          >
            披露口径 <CircleHelp size={16} />
          </button>
        </div>
      </Title>
      {result.error ? (
        <ErrorBox message={result.error} retry={refresh} />
      ) : !data ? (
        result.loading ? (
          <Loading />
        ) : (
          <Note warm>所选日未找到可核验的本地档案。</Note>
        )
      ) : (
        <div className="stack">
          <section className="card" data-desk-section="榜单范围">
            <div className="padx pt pb spread">
              <Seg
                label="榜单范围"
                items={boards}
                value={board}
                onChange={setBoard}
              />
              <Seg
                label="披露窗口"
                items={[
                  ["1", controls(1)],
                  ["3", controls(3)],
                ]}
                value={String(period)}
                onChange={(v) => setPeriod(v === "1" ? 1 : 3)}
              />
            </div>
            <Metrics
              rows={[
                [
                  "已核 A 股",
                  summary.count == null ? "—" : integer(summary.count) + " 只",
                ],
                [
                  label ? "该标签净买额" : "榜单净买额",
                  <FlowAmount v={summary.net} mark />,
                ],
                ["榜单买入额", <FlowAmount v={summary.buy} />],
                ["榜单卖出额", <FlowAmount v={summary.sell} />],
              ]}
            />
          </section>
          <section className="card" data-desk-section="已披露席位">
            <Head
              title="已披露席位"
              side={<span className="tag">{period} 日窗口</span>}
            >
              <label className="searchline">
                <Search size={16} />
                <input
                  type="search"
                  aria-label="名称、拼音、营业部或标签"
                  autoComplete="off"
                  placeholder="名称、拼音、营业部或标签"
                  maxLength={100}
                  value={query}
                  onCompositionStart={() => compose(true)}
                  onCompositionEnd={() => compose(false)}
                  onChange={(e) => {
                    find(e.target.value);
                    select(0);
                    choose("");
                    handled.current = "";
                  }}
                />
              </label>
            </Head>
            <div className="toolbar">
              <Seg
                label="金额排序"
                items={sorts}
                value={sort.key}
                onChange={change}
              />
              <button type="button" className="btn small clear" onClick={reset}>
                清空筛选
              </button>
            </div>
            {!!(groups.length || label) && (
              <div className="padx pb wrap flow-tags">
                <button
                  type="button"
                  className={"pill" + (!label ? " on" : "")}
                  aria-pressed={!label}
                  onClick={() => byLabel("")}
                >
                  全部标签
                </button>
                {show.map(([t, n]) => (
                  <button
                    type="button"
                    className={"pill" + (t === label ? " on" : "")}
                    key={t}
                    aria-pressed={t === label}
                    onClick={() => byLabel(t)}
                  >
                    {t} {n} 股
                  </button>
                ))}
                {label && !groups.some(([t]) => t === label) && (
                  <button
                    type="button"
                    className="pill on"
                    onClick={() => byLabel(label)}
                  >
                    {label} ×
                  </button>
                )}
                {groups.length > 6 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => expand(!showTags)}
                  >
                    {showTags ? "收起" : "展开全部 " + groups.length}
                  </button>
                )}
              </div>
            )}

            {!source.available(board) ? (
              <div className="pad">
                <Note warm>
                  {data.boards?.[board]?.reason ||
                    data.availability?.reason ||
                    "当前榜单暂不可用。"}
                </Note>
              </div>
            ) : searchError ? (
              <div className="pad">
                <ErrorBox message={searchError} retry={refresh} />
              </div>
            ) : pending ? (
              <Loading />
            ) : !visible.length ? (
              <div className="empty">
                <h3>当前榜单没有匹配记录</h3>
                {ready && both[other].rows.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setPeriod(other)}
                  >
                    查看{other === 1 ? "单日" : "三日累计"}{" "}
                    {both[other].rows.length} 只
                  </button>
                )}
                <button type="button" className="link" onClick={reset}>
                  重置查找
                </button>
              </div>
            ) : (
              <>
                <div
                  className="tablebox table-pinned disclose"
                  role="region"
                  tabIndex={0}
                  aria-label="龙虎榜披露明细"
                >
                  <table aria-label="龙虎榜披露">
                    <thead>
                      <tr>
                        {columns.map(([key, title, style], i) => (
                          <OrderHead
                            key={key}
                            column={i}
                            label={title}
                            order={activeSort}
                            className={style}
                            sort={(next) => {
                              order({ key, order: next.direction });
                              select(0);
                            }}
                          />
                        ))}
                        <th scope="col">明细</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((r) => (
                        <tr
                          key={r.key}
                          tabIndex={0}
                          ref={(el) => {
                            if (el) refs.current.set(r.key, el);
                            else refs.current.delete(r.key);
                          }}
                          aria-current={selected === r.key ? "true" : undefined}
                          onKeyDown={(e) => {
                            if (
                              e.target === e.currentTarget &&
                              (e.key === "Enter" || e.key === " ")
                            ) {
                              e.preventDefault();
                              seat(r);
                            }
                          }}
                          onClick={(e) => {
                            if (
                              !(e.target as HTMLElement).closest(
                                "button,a,details,input,textarea,select",
                              ) &&
                              !window.getSelection()?.toString()
                            )
                              seat(r);
                          }}
                        >
                          <td>
                            <div className="flow-symbol">
                              <button
                                type="button"
                                className="s-name"
                                title="查看个股 K 线"
                                onClick={() => chart(r)}
                              >
                                <b>{r.name || r.instrument_id}</b>
                              </button>
                              <CopyStockCode
                                instrumentId={r.instrument_id}
                                code={r.code}
                              />
                            </div>
                            {r.search_match?.stock_match?.is_suggestion && (
                              <small className="sub">近似匹配</small>
                            )}
                            {r.search_match?.seat_matches.map((v, i) => (
                              <small
                                className="seat-match"
                                key={v.record_id + "-" + i}
                              >
                                {v.side === "buy" ? "买方" : "卖方"} · {v.name}
                              </small>
                            ))}
                          </td>
                          <td className="industry-col">
                            {related.error ? (
                              <button
                                type="button"
                                className="link"
                                onClick={related.reload}
                                title={related.error}
                              >
                                重试归属
                              </button>
                            ) : related.loading && !related.data ? (
                              <small className="sub">核验中</small>
                            ) : (
                              <RelatedTags
                                scope="dated"
                                date={date}
                                row={
                                  r.instrument_id
                                    ? related.data?.get(r.instrument_id)
                                    : null
                                }
                                compact
                              />
                            )}
                          </td>
                          <td>
                            <Change value={r.change_pct} />
                          </td>
                          <td>
                            <FlowAmount v={r.buy_value} />
                          </td>
                          <td>
                            <FlowAmount v={r.sell_value} />
                          </td>
                          <td>
                            <FlowAmount
                              v={label ? r.label_net_value : r.net_value}
                              mark
                            />
                          </td>
                          <td>
                            <FlowAmount v={r.org_net_value} mark />
                          </td>
                          <td className="cell-left">
                            <div className="wrap gain-tags">
                              {r.tags.length
                                ? r.tags.map((t) => (
                                    <button
                                      type="button"
                                      className={
                                        "tag" + (t === label ? " amber" : "")
                                      }
                                      key={t}
                                      onClick={() => byLabel(t)}
                                    >
                                      {t}
                                    </button>
                                  ))
                                : "—"}
                            </div>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn small"
                              onClick={() => seat(r)}
                            >
                              席位 <ChevronRight size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table-more">
                  <span>
                    {integer(visible.length)} 只{ready ? "匹配" : "已核 A 股"}
                  </span>
                  <Pager page={index} total={count} onChange={select} />
                </div>
              </>
            )}
            <div className="foot">
              合计只含当前筛选的已核 A 股。
              {label ? "净额按所选标签展示，买入和卖出按证券统计。" : ""}
              标签代表来源分类，不能推断实际账户。
              {source.unverified.length > 0
                ? source.unverified.length +
                  " 条身份或窗口未核的来源记录已单列在披露口径。"
                : ""}
            </div>
          </section>
        </div>
      )}
      {data && panel === "source" && (
        <DisclosureInfo
          date={date}
          data={data}
          close={() => open(null)}
          source={source}
        />
      )}
      {data && panel === "range" && (
        <FlowRange
          date={date}
          latestDate={latestDate}
          data={data}
          close={() => open(null)}
          reload={result.reload}
          navigate={onNavigate}
        />
      )}
      {data && panel === "seat" && current && (
        <FlowSeats
          date={date}
          data={data}
          row={current}
          close={back}
          chart={() => chart(current)}
          profile={() => chart(current, "profile")}
        />
      )}
    </div>
  );
}
