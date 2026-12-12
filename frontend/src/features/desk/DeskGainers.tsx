/** 23-ranking · all scope, original-rank and paging decisions are made before
 * projecting the visible 25 rows. The drawer keeps the original evidence. */
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChartPie,
  ChevronRight,
  CircleHelp,
  SlidersHorizontal,
} from "lucide-react";
import { createStockNavigation } from "../../components/stockNavigation";
import { ErrorBox, Loading, Modal, Warnings } from "../../components/UI";
import { list, type Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { distributionRows } from "../market/GainerDistribution";
import { classificationReferenceDates } from "../market/brokenBoardPresentation";
import {
  marketExplanations,
  topicMembersRequest,
  type MarketSort,
} from "../market/marketPresentation";
import TopicMembersDialog from "../market/TopicMembersDialog";
import MarketDataCoverage from "../market/MarketDataCoverage";
import {
  Change,
  DialogFoot,
  FindInput,
  Head,
  Metrics,
  Note,
  Pager,
  Seg,
  Title,
} from "./Prototype";
import { BoardSelect, StockName } from "./DeskList";
import { finite } from "./deskData";
import OrderHead from "./OrderHead";
import {
  byRankFields,
  gainScopeOpts,
  rankColumns,
  rankMetrics,
  rankTags,
  expandedRankKeys,
} from "./gainerData";
import type { OpenStock } from "./DeskRanks";
import "./DeskMarkets.css";

type Params = {
  date: string;
  latestDate?: string;
  data: Row | null;
  loading: boolean;
  error: string;
  reload: () => void;
  onStock: OpenStock;
  filter: string;
  search: (v: string) => void;
  scope: string;
  setScope: (v: string) => void;
  board: string;
  setBoard: (v: string) => void;
  sort: MarketSort;
  setSort: (v: MarketSort) => void;
  setPage: (v: number) => void;
  reset: () => void;
};
type OpenTopic = (row: Row) => void;
function boardHeight(r: Row) {
  return !r.return_30d_observation_suspended &&
    Number.isSafeInteger(r.board_count) &&
    r.board_count > 0
    ? integer(r.board_count) + " 板"
    : "—";
}
function volumeRatio(r: Row) {
  return !r.return_30d_observation_suspended &&
    finite(r.volume_ratio) &&
    r.volume_ratio >= 0
    ? num(r.volume_ratio) + " 倍"
    : "—";
}
function TagList({
  tags,
  date,
  pick,
  max,
  kind = "题材",
}: {
  tags: unknown;
  date: string;
  pick: OpenTopic;
  max?: number;
  kind?: string;
}) {
  const rows = list(tags).filter((r) => r?.name);
  const [expanded, expand] = useState(false);
  if (!rows.length) return <>—</>;
  const shown = rows.slice(0, expanded ? undefined : max);
  return (
    <div className={"wrap gain-tags" + (expanded ? " is-expanded" : "")}>
      {shown.map((t, i) => {
        const label =
          t.name +
          " · " +
          (t.source || "来源待核") +
          " · 成员采集 " +
          (t.source_observed_date || "日期待核");
        const key = t.source + "|" + (t.topic_id || i),
          style = t.kind === "industry" ? "tag amber" : "tag";
        const tag = topicMembersRequest(t, date) ? (
          <button
            key={key}
            type="button"
            className={style}
            title={label}
            onClick={() => pick(t)}
          >
            {t.name}
          </button>
        ) : (
          <span key={key} title={label} className={style}>
            {t.name}
          </span>
        );
        if (!max || rows.length <= max || i !== shown.length - 1) return tag;
        return (
          <span className="gain-tail" key={key}>
            {tag}
            <button
              type="button"
              className="gain-more"
              aria-label={
                expanded
                  ? "收起关联" + kind
                  : "展开其余 " + (rows.length - max) + " 个" + kind
              }
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? "收起" : "+" + (rows.length - max)}
            </button>
          </span>
        );
      })}
    </div>
  );
}
function Distribution({ data }: { data: Row }) {
  const [kind, setKind] = useState("topics");
  const x = data.ranking_distribution;
  if (
    !x ||
    x.date !== data.date ||
    x.sample_scope !== "top_1000_before_filters"
  )
    return <Note>当日分类分布未留存或与所选日期不符。</Note>;
  const m = x[kind] || {},
    items = distributionRows(m.top);
  const refs = classificationReferenceDates(data.classification_reference);
  return (
    <div className="stack">
      <div className="spread">
        <span className="tag">原榜前 {integer(x.sample_count)} 只</span>
        <Seg
          label="分类口径"
          items={[
            ["topics", "题材"],
            ["industries", "行业"],
          ]}
          value={kind}
          onChange={setKind}
        />
      </div>
      {refs.length > 0 && (
        <Note warm>
          最新行业概念参考 · 档案 {refs.join("、")}。涨幅使用所选交易日行情。
        </Note>
      )}
      {items.length ? (
        items.map((r, i) => (
          <div key={r.id}>
            <div className="spread">
              <b
                title={
                  (r.source || "来源待核") +
                  " · " +
                  (r.source_observed_date || "采集日待核")
                }
              >
                {i + 1}　{r.name}
                {items.some((o) => o.id !== r.id && o.name === r.name)
                  ? " · " + (r.source_code || r.source || r.id)
                  : ""}
              </b>
              <span className="num">
                {integer(r.count)} 只　{num(r.share_pct, 1)}%
              </span>
            </div>
            <div className="tinybar">
              <i style={{ width: r.share_pct + "%" }} />
            </div>
          </div>
        ))
      ) : (
        <Note>
          {m.reason || x.reason || "当前归属资料不足，暂无可核验的分布。"}
        </Note>
      )}
      <dl className="dl">
        <dt>已分类</dt>
        <dd>{integer(m.classified_count)} 只</dd>
        <dt>仅资格标签</dt>
        <dd>{integer(m.attribute_only_count)} 只</dd>
        <dt>归属未知</dt>
        <dd>{integer(m.unknown_count)} 只</dd>
      </dl>
      <Note>
        取原榜前 1000
        名的来源分类，列出前五类。资格标签单列，重叠分类占比合计可能超过 100%。
      </Note>
      <p className="sub">{x.classification_scope}</p>
    </div>
  );
}
function RankInfo({
  r,
  date,
  pick,
}: {
  r: Row;
  date: string;
  pick: OpenTopic;
}) {
  const m = rankMetrics(r, date),
    tags = rankTags(r);
  return (
    <div className="stack">
      <h3>
        {m.ranked ? "原榜第 " + integer(r.rank) + " 名" : "未排名"}　
        <Change value={m.change} />
      </h3>
      <dl className="dl">
        <dt>市场区间</dt>
        <dd>
          {m.start || "待核"} 至 {m.end || "待核"}
        </dd>
        <dt>价格核验</dt>
        <dd>{m.evidence}</dd>
        <dt>缺报价日数</dt>
        <dd>{integer(r.return_30d_missing_sessions)}</dd>
        {!!r.return_30d_missing_dates?.length && (
          <>
            <dt>报价缺口</dt>
            <dd>{r.return_30d_missing_dates.join("、")}</dd>
          </>
        )}
        <dt>今日涨幅</dt>
        <dd>
          {r.return_30d_observation_suspended ? (
            "停牌"
          ) : (
            <Change value={r.change_pct} />
          )}
        </dd>
        <dt>成交额</dt>
        <dd>{amount(r.amount)}</dd>
        <dt>年内涨停</dt>
        <dd>
          {m.annual.value}　{m.annual.note}
        </dd>
        <dt>年内覆盖</dt>
        <dd>
          {integer(m.annual.coverage?.covered_days)} /{" "}
          {integer(m.annual.coverage?.expected_days)} 日
        </dd>
        <dt>最近确认</dt>
        <dd>
          {m.recent.value}　{m.recent.qualifier}
        </dd>
        <dt>相隔交易日</dt>
        <dd>{m.recent.note}</dd>
        <dt>连板高度</dt>
        <dd title={marketExplanations.board_count}>{boardHeight(r)}</dd>
        <dt>量比读数</dt>
        <dd title={marketExplanations.volume_ratio}>{volumeRatio(r)}</dd>
        <dt>技术观察</dt>
        <dd>{r.technical_observation || "待核"}</dd>
        <dt>监管来源标签</dt>
        <dd>{r.risk_labels?.join("、") || "未附标签"}</dd>
      </dl>
      {(m.reason || m.carried.length > 0) && (
        <Note warm>{[m.reason, ...m.carried].filter(Boolean).join("。")}</Note>
      )}
      {(!m.annual.known ||
        !m.recent.known ||
        r.last_limit_up_complete === false) && (
        <p className="sub">
          {m.annual.reason}。{m.recent.reason}
        </p>
      )}
      <h3>来源归属 · {r.topics_observed_date || "日期待核"}</h3>
      <TagList tags={tags.topics} date={date} pick={pick} />
      {!!tags.industries.length && (
        <>
          <h3>所属行业</h3>
          <TagList tags={tags.industries} date={date} pick={pick} />
        </>
      )}
      <p className="sub">
        分类归属与报价分别核对。
        {Array.from(
          new Set(
            [...list(r.topics), ...list(r.industries)]
              .map((x) => x.source_observed_date)
              .filter(Boolean),
          ),
        ).map((t) => (
          <span key={t}> 成员采集日 {t}。</span>
        ))}
      </p>
    </div>
  );
}

export default function DeskGainers({
  date,
  latestDate,
  data,
  loading,
  error,
  reload,
  filter,
  search,
  scope,
  setScope,
  board,
  setBoard,
  sort,
  setSort,
  setPage,
  reset,
  onStock,
}: Params) {
  const [rules, showRules] = useState(false),
    [distribution, showDist] = useState(false);
  const [id, setId] = useState(""),
    [topic, pick] = useState<Row | null>(null);
  const [fullColumns, showFullColumns] = useState(false);
  const columns = rankColumns(fullColumns);
  const order = {
    column: columns.findIndex(([key]) => key === sort.key),
    direction: sort.order,
  };
  const current = data?.date === date ? data : null;
  const rows = list(current),
    s = current?.summary || {};
  const item = rows.find((r) => r.instrument_id === id);
  const query = filter.trim();
  const range =
    scope === "none"
      ? "未排名"
      : query
        ? "全市场含未排名"
        : scope === "all"
          ? "全市场"
          : "原始前 " + scope + " 名";
  const page = current?.page ?? 1,
    low = (page - 1) * 25;
  const scopeKey = [
    date,
    current?.snapshot_id,
    range,
    board,
    query,
    sort.key,
    sort.order,
    page,
  ].join("|");
  const label = "30 日涨幅榜 · " + range + " · 第 " + page + " 页";
  const peak = Math.max(
    1,
    ...rows.map((r) =>
      finite(r.change_30d_pct) ? Math.abs(r.change_30d_pct) : 0,
    ),
  );
  const Order = sort.order === "desc" ? ArrowDown : ArrowUp;
  const count = (n: unknown) => (finite(n) ? integer(n) + " 只" : "—");
  const fail =
    error || (!current && !loading ? "当前榜单无法绑定到所选交易日。" : "");
  return (
    <div className="ui-view ui-gainers" data-ui-page="gainers">
      <Title
        title="30 日涨幅榜"
        sub={
          (s.start && s.end ? s.start + " 至 " + s.end : date) +
          " · 取市场交易日端点，已核公司行动使用事件前复权。"
        }
      >
        <button
          type="button"
          className="btn"
          disabled={!current}
          onClick={() => showRules(true)}
        >
          <CircleHelp size={16} />
          排名规则
        </button>
      </Title>
      <div className="stack">
        <section className="card" data-desk-section="排名范围">
          <Metrics
            rows={[
              ["证券范围", count(s.universe_count)],
              ["可核收益", count(s.covered_stocks)],
              ["未排名", count(s.unknown_count)],
              ["当前匹配", loading ? "读取中" : count(current?.total)],
            ]}
          />
          <div className="detbar">
            <em>原始前 1000 名</em>
            <button
              type="button"
              className="btn small"
              disabled={!current}
              onClick={() => showDist(true)}
            >
              <ChartPie size={15} />
              强势股分类分布
              <ChevronRight size={14} />
            </button>
          </div>
        </section>
        <section className="card" data-desk-section="证券榜单">
          <Head title="证券榜单" side={<span className="tag">{range}</span>}>
            <FindInput
              label="搜索涨幅榜"
              placeholder="名称、代码、首字母或题材"
              value={filter}
              change={search}
            />
          </Head>
          <div className="padx">
            <div className="dialognav" role="group" aria-label="榜单范围">
              {gainScopeOpts.map(([v, name]) => (
                <button
                  type="button"
                  className={"pill " + (v === scope ? "on" : "")}
                  aria-pressed={scope === v}
                  key={v}
                  onClick={() => setScope(v)}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
          <div className="toolbar">
            <div className="wrap">
              <BoardSelect value={board} change={setBoard} />
              <select
                aria-label="重排依据"
                value={sort.key}
                onChange={(e) => {
                  const key = e.target.value;
                  if (expandedRankKeys.has(key)) showFullColumns(true);
                  setSort({ ...sort, key });
                }}
              >
                {byRankFields.map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn small"
                aria-label={sort.order === "desc" ? "降序" : "升序"}
                onClick={() =>
                  setSort({
                    ...sort,
                    order: sort.order === "desc" ? "asc" : "desc",
                  })
                }
              >
                <Order size={15} />
                {sort.order === "desc" ? "降序" : "升序"}
              </button>
            </div>
            <div className="wrap">
              <button
                className="btn small"
                type="button"
                aria-pressed={fullColumns}
                onClick={() => showFullColumns(!fullColumns)}
              >
                <SlidersHorizontal size={14} />
                {fullColumns ? "收起列" : "完整列"}
              </button>
              <button className="btn small clear" type="button" onClick={reset}>
                重置
              </button>
            </div>
          </div>
          {fail ? (
            <ErrorBox message={fail} retry={reload} />
          ) : !current || loading ? (
            <Loading />
          ) : rows.length ? (
            <>
              <div
                className="tablebox table-pinned"
                role="region"
                tabIndex={0}
                aria-label="证券排名明细"
              >
                <table
                  className={fullColumns ? "rank-full" : ""}
                  aria-label="证券排名"
                >
                  <thead>
                    <tr>
                      {columns.map(([key, title, style], i) => (
                        <OrderHead
                          key={key}
                          label={title}
                          column={i}
                          order={order}
                          className={style}
                          sort={(next) =>
                            setSort({ key, order: next.direction })
                          }
                        />
                      ))}
                      <th scope="col">依据</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const m = rankMetrics(r, date),
                        tags = rankTags(r);
                      return (
                        <tr key={r.instrument_id}>
                          <td>
                            <div className="row">
                              <span
                                className={
                                  "ui-rank" +
                                  (m.ranked && r.rank <= 3 ? " rank-top" : "")
                                }
                              >
                                {m.ranked
                                  ? String(r.rank).padStart(2, "0")
                                  : "—"}
                              </span>
                              <StockName
                                row={r}
                                date={date}
                                rows={rows}
                                onStock={onStock}
                                scope={scopeKey}
                                label={label}
                                showHeight={false}
                              />
                            </div>
                          </td>
                          <td>
                            <span className="mini-move">
                              {m.ranked ? (
                                <>
                                  <i
                                    style={{
                                      width:
                                        (Math.abs(m.change) / peak) * 100 + "%",
                                      background:
                                        m.change > 0
                                          ? "var(--upBg)"
                                          : m.change < 0
                                            ? "var(--dnBg)"
                                            : "var(--sub)",
                                    }}
                                  />
                                  <Change value={m.change} />
                                </>
                              ) : (
                                <span className="tag">未排名</span>
                              )}
                            </span>
                            {m.carried.map((text) => (
                              <small className="gain-gap" key={text}>
                                {text}
                              </small>
                            ))}
                            {r.return_30d_missing_sessions > 0 && (
                              <small className="gain-gap">
                                缺 {integer(r.return_30d_missing_sessions)}{" "}
                                日报价
                              </small>
                            )}
                            {m.reason && (
                              <small className="gain-gap">{m.reason}</small>
                            )}
                          </td>
                          <td>
                            {r.return_30d_observation_suspended ? (
                              "停牌"
                            ) : (
                              <Change value={r.change_pct} />
                            )}
                          </td>
                          <td className="num">{num(r.close)}</td>
                          <td title={m.annual.reason}>{m.annual.value}</td>
                          <td title={m.recent.reason}>
                            {m.recent.value}
                            {m.recent.known &&
                              r.last_limit_up_complete !== true && (
                                <small className="gain-gap">最近已确认</small>
                              )}
                          </td>
                          <td className="industry-col">
                            <TagList
                              key={date + r.instrument_id}
                              date={date}
                              tags={tags.industries}
                              pick={pick}
                              max={1}
                              kind="行业"
                            />
                          </td>
                          <td className="topic-col">
                            <TagList
                              key={date + r.instrument_id}
                              date={date}
                              tags={tags.topics}
                              pick={pick}
                              max={2}
                            />
                          </td>
                          {fullColumns && (
                            <>
                              <td
                                className="num"
                                title={marketExplanations.amount}
                              >
                                {r.return_30d_observation_suspended
                                  ? "—"
                                  : amount(r.amount)}
                              </td>
                              <td
                                className="num"
                                title={marketExplanations.board_count}
                              >
                                {boardHeight(r)}
                              </td>
                              <td
                                className="num"
                                title={marketExplanations.volume_ratio}
                              >
                                {volumeRatio(r)}
                              </td>
                            </>
                          )}
                          <td className="technical-col">
                            <div className="rowstat">
                              {r.technical_observation || "—"}
                            </div>
                          </td>
                          <td className="risk-col">
                            {r.risk_labels?.length ? (
                              <div className="wrap gain-tags">
                                {r.risk_labels.map((tag: string) => (
                                  <span key={tag} className="tag amber">
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="link"
                              onClick={() => setId(r.instrument_id)}
                            >
                              详情
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="table-more">
                <span>
                  {low + 1}–{low + rows.length} / {integer(current.total)}
                </span>
                <Pager
                  page={page - 1}
                  total={current.pages}
                  onChange={(v) => setPage(v + 1)}
                />
              </div>
            </>
          ) : (
            <div className="empty">
              <h3>无匹配证券</h3>
              <p>调整板块或范围后再试。</p>
              <button type="button" className="btn small" onClick={reset}>
                清除筛选
              </button>
            </div>
          )}
          <div className="footnote">
            点击表头按全部匹配结果排序，原始名次固定。查询时扩至全部证券，未排名页只查本组。清空搜索后回到所选范围。标签以已返回的指定日归属为限。
          </div>
        </section>
      </div>
      {current && rules && (
        <Modal title="排名是怎么来的" onClose={() => showRules(false)}>
          <div className="modal-body ui-view">
            <div className="stack">
              <dl className="dl">
                <dt>起点</dt>
                <dd>{s.start}</dd>
                <dt>终点</dt>
                <dd>{s.end}</dd>
                <dt>窗口</dt>
                <dd>T 与 T−30 · 市场交易日</dd>
                <dt>缺口</dt>
                <dd>端点、停牌及行动证据独立核验</dd>
                <dt>区间内缺报价</dt>
                <dd>{count(s.with_intermediate_gaps)}</dd>
              </dl>
              <Note>
                连续停牌端点可用已确认的停牌前实际收盘。核验通过的公司行动采用事件前复权，无法核对的证券单列未排名。中间缺报价也要保留缺口。
              </Note>
              <p className="sub">
                先取原始涨幅前 N，再在这 N 只内按列重排。强势股分类固定取原榜前
                1000 名，筛选不改变分布。
              </p>
              <MarketDataCoverage
                coverage={current.data_coverage}
                loading={loading}
              />
              <Warnings items={current.warnings} />
            </div>
            <DialogFoot close={() => showRules(false)}>
              <button
                className="btn gold"
                type="button"
                onClick={() => showDist(true)}
              >
                看分类分布
              </button>
            </DialogFoot>
          </div>
        </Modal>
      )}
      {current && distribution && (
        <Modal title="强势股分类分布" onClose={() => showDist(false)}>
          <div className="modal-body ui-view">
            <Distribution data={current} />
            <DialogFoot close={() => showDist(false)} />
          </div>
        </Modal>
      )}
      {item && (
        <Modal
          title={item.name + " · " + item.instrument_id}
          onClose={() => setId("")}
          escapeUnderStock
        >
          <div className="modal-body ui-view">
            <RankInfo r={item} date={date} pick={pick} />
            <DialogFoot
              label="个股详情"
              close={() =>
                onStock(
                  item.instrument_id,
                  createStockNavigation(rows, {
                    source: "market",
                    entry: "profile",
                    label,
                    scopeKey,
                    asOf: date,
                  }),
                )
              }
            >
              <button type="button" className="btn" onClick={() => setId("")}>
                返回榜单
              </button>
            </DialogFoot>
          </div>
        </Modal>
      )}
      {topic && (
        <TopicMembersDialog
          topic={topic}
          date={date}
          latestDate={latestDate}
          onStock={onStock}
          onClose={() => pick(null)}
        />
      )}
    </div>
  );
}
