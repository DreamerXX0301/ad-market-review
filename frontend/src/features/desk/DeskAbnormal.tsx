/** 08-markets · source list day and quote day are independent. */
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { ErrorBox, Loading, Warnings } from "../../components/UI";
import { list, useApi, type Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import {
  monitorQuoteDate,
  monitorRequest,
  type MonitorScope,
} from "../market/AbnormalMonitor";
import { useCompleteMarketRows } from "./DeskMarketsData";
import RelatedTags from "./RelatedTags";
import { useAllStockTopics, stockTopicSortKey } from "./useStockTopics";
import { orderRows, type Accessor, type TableOrder } from "./tableOrder";
import MarketDataCoverage from "../market/MarketDataCoverage";
import { useHistoricalPrefetch } from "../market/useHistoricalPrefetch";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";
import {
  Change,
  DataRows,
  FindInput,
  Fold,
  Head,
  Metrics,
  Note,
  Seg,
  Title,
} from "./Prototype";
import "./DeskMarkets.css";

const sourceOrder: TableOrder = { column: -2, direction: "desc" };
const monitorColumns = [
  ["name", "证券"],
  ["event_type", "类型"],
  ["start_date", "开始日期"],
  ["end_date", "截至日期"],
  ["close", "收盘价"],
  ["change_pct", "涨跌幅"],
  ["reason", "依据"],
];

export default function DeskAbnormal({
  date,
  latestDate,
  prefetchDates,
  onStock,
}: {
  date: string;
  latestDate?: string;
  prefetchDates?: string[];
  onStock: OpenStock;
}) {
  const [scope, select] = useState<MonitorScope>("historical"),
    [query, find] = useState("");
  const [sort, order] = useState(sourceOrder);
  const path = monitorRequest(date, scope);
  const first = useApi<Row>(path);
  const result = useCompleteMarketRows(path, first);
  const src = result.data;
  const latest = scope === "latest";
  const observed = monitorQuoteDate(src?.monitor_observed_date);
  const quote = monitorQuoteDate(src?.quote_as_of);
  const mismatch =
    !!src &&
    (src.monitor_scope !== scope ||
      src.requested_date !== date ||
      (!latest &&
        (src.date !== date ||
          (src.data_coverage?.selected_date_available === true &&
            observed !== date))) ||
      (!!quote && quote !== src.date));
  const data = mismatch ? null : src;
  const available =
    data?.data_coverage?.selected_date_available === true && !!observed;
  const settled = !result.loading && !result.error && data?.date === date;
  useHistoricalPrefetch(
    !!date && date === latestDate && settled && available,
    path,
    date,
    data?.snapshot_id,
    prefetchDates,
    settled,
  );
  const source = available
    ? list(data).filter((r) => r.observed_date === observed)
    : [];
  const matches = makeFuzzyMatcher(query);
  const hasPrice = (r: Row) =>
    !!quote && r.quote_as_of === quote && r.date === quote;
  const filtered = source.filter((r) =>
    matches(r.name, r.code, r.instrument_id, r.event_type, r.monitor_label),
  );
  const topicDay = observed && observed === quote ? observed : undefined;
  const topics = useAllStockTopics(
    topicDay,
    source.map((r) => r.instrument_id),
    data?.snapshot_id,
  );
  const byTopic = (r: Row) =>
    stockTopicSortKey(topics.data?.get(r.instrument_id), topicDay || "");
  const fields: Accessor<Row>[] = monitorColumns.map(
    ([key]) =>
      (r) =>
        r[key],
  );
  const candidates = filtered.map((r) =>
    hasPrice(r) ? r : { ...r, change_pct: null, close: null },
  );
  const rows = orderRows(
    candidates,
    sort.column === -1 ? byTopic : fields[sort.column],
    sort.direction,
  );
  const tradable = rows.filter(hasPrice);
  const tableScope = JSON.stringify([scope, date, observed, quote, query]);
  const stockScope = JSON.stringify([tableScope, sort.column, sort.direction]);
  return (
    <div className="ui-view ui-abnormal" data-ui-page="abnormal">
      <Title
        title="异动与监管"
        sub="区分当日留存和最近可见名单。最新名单不会覆盖手选的历史日期。"
      >
        <Seg
          label="监控名单"
          items={[
            ["historical", "指定日"],
            ["latest", "最新留存"],
          ]}
          value={scope}
          onChange={(v) => {
            select(v);
            find("");
          }}
        />
      </Title>
      <div className="stack">
        <section className="card" data-desk-section="名单来源日期">
          <Metrics
            rows={[
              ["盘面观察日", date || "—"],
              ["名单观察日", (data && observed) || "—"],
              ["股票行情日", (data && quote) || "—"],
            ]}
          />
        </section>
        {latest && data && observed && observed !== date && (
          <Note warm>
            正在查看 {observed}{" "}
            的最新留存名单。名单和报价按上方各自日期展示，不能用于历史回填。
          </Note>
        )}
        <section className="card" data-desk-section="来源监控标签">
          <Head
            title="来源监控标签"
            side={
              <span className="tag">
                {available
                  ? "已载 " + integer(source.length) + " 条"
                  : result.loading
                    ? "核验中"
                    : "名单未知"}
              </span>
            }
          >
            <div className="wrap monitor-search">
              <FindInput
                label="筛选监控名单"
                placeholder="股票、代码、首字母或标签"
                value={query}
                change={find}
              />
              <button
                type="button"
                className="icon small"
                aria-label="重读监控名单存档"
                disabled={result.loading}
                onClick={() => {
                  result.reload();
                  topics.reload();
                }}
              >
                <RefreshCw size={15} />
              </button>
            </div>
          </Head>
          {result.error || mismatch ? (
            <ErrorBox
              message={
                result.error || "留存名单与请求的日期或范围不符，请重新读取。"
              }
              retry={result.reload}
            />
          ) : result.loading && !data ? (
            <Loading />
          ) : (
            <DataRows
              key={tableScope}
              caption="监控标签"
              related={
                topicDay
                  ? (r) =>
                      topics.error ? (
                        <button
                          className="link"
                          type="button"
                          onClick={topics.reload}
                          title={topics.error}
                        >
                          重试归属
                        </button>
                      ) : topics.loading && !topics.data ? (
                        <small className="sub">核验中</small>
                      ) : (
                        <RelatedTags
                          row={topics.data?.get(r.instrument_id)}
                          date={topicDay}
                          scope="dated"
                          compact
                        />
                      )
                  : undefined
              }
              heads={monitorColumns.map(([, label]) => label)}
              sortRelated={byTopic}
              sortBy={fields}
              align={{ 1: "left", 6: "left" }}
              sortControl={{
                ...sort,
                onChange: (column, direction) => order({ column, direction }),
              }}
              rows={rows}
              rowKey={(r, i) => r.instrument_id + ":" + i}
              cells={(r) => [
                hasPrice(r) ? (
                  <StockName
                    row={r}
                    date={quote!}
                    asOf={quote}
                    label={latest ? "最新监控名单" : "指定日监控名单"}
                    scope={stockScope}
                    rows={tradable}
                    onStock={onStock}
                    showHeight={false}
                  />
                ) : (
                  <span
                    className="s-name"
                    title="该证券无对应日行情，不能打开个股资料"
                  >
                    {r.name}
                    <small>{r.instrument_id}</small>
                  </span>
                ),
                <span className="tag amber">{r.event_type || "标签待核"}</span>,
                r.start_date || "—",
                r.end_date || "—",
                <span className="num">{num(r.close)}</span>,
                <Change value={r.change_pct} />,
                <span title={r.source + " · " + r.observed_date}>
                  {r.reason || "待核"}
                </span>,
              ]}
              reset={query ? () => find("") : undefined}
              empty={
                !available ? (
                  <div className="pad">
                    <Note>
                      {data?.unavailable_reason ||
                        "名单观察日或来源尚未核验，当前监管状态未知。"}
                    </Note>
                  </div>
                ) : !query ? (
                  <div className="empty">
                    <h3>该观察日未见可核验的名单记录。</h3>
                  </div>
                ) : undefined
              }
            />
          )}
          <div className="footnote">
            供应商标签与正式监管公告需分开核实。
            {available &&
              data?.total > source.length &&
              "已载 " +
                source.length +
                " / " +
                integer(data.total) +
                " 条，仅展示名单日期相符的记录。"}
            无法核对的涨跌保留空值。
          </div>
        </section>
        <Fold title="来源与日期说明" meta={data?.source || "来源待核"}>
          <div className="pad stack">
            <p>
              {latest
                ? "仅列最新可见的来源留档，不能推断指定日的历史监管状态。"
                : "只查看名单观察日与盘面日期一致的留档，缺档时保留未知。"}
            </p>
            <dl className="dl">
              <dt>名单获取时间</dt>
              <dd>{data?.monitor_fetched_at || "待核"}</dd>
              <dt>来源</dt>
              <dd>{data?.source || "待核"}</dd>
            </dl>
            <p>
              供应商区间不代表官方监管期限，官方解除日期未知。刷新只重读本地留档。
            </p>
            <MarketDataCoverage
              coverage={data?.data_coverage}
              loading={result.loading}
            />
            <Warnings items={data?.warnings} />
          </div>
        </Fold>
      </div>
    </div>
  );
}
