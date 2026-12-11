import { monitorRouteParams } from "./monitorRoute";
import { useMemo, useState } from "react";
import type { Row } from "../../lib/api";
import { Badge, Table, Warning } from "../../components/UI";
import { num, percent, tone } from "../../lib/format";
import {
  buildMonitorHeat,
  monitorHeatBreadth,
  monitorHeatStrength,
  selectMonitorHeatGroups,
} from "./monitorHeat";
import type {
  HeatGroup,
  HeatLimit,
  HeatPeriod,
  HeatStrength,
  HeatStrengthFilter,
} from "./monitorHeat";
import { monitorCloseColumn } from "./MonitorCloseFacts";
import "./IntradayMonitorHeat.css";

const periods: Record<HeatPeriod, string> = {
  intraday: "盘中采样",
  close: "正式收盘",
  "30d": "近30交易日",
  ytd: "年内",
};
const strengthLabels: Record<HeatStrength, string> = {
  strong: "样本整体偏强",
  weak: "样本整体偏弱",
  mixed: "样本涨跌分化",
  unknown: "强弱待核验",
};

const memberReturnColumns = [
  { key: "change_pct", title: "今日涨幅（盘中）" },
  { key: "change_30d_pct", title: "近30交易日涨幅" },
  { key: "return_ytd_pct", title: "年内涨幅" },
].map((column) => ({
  ...column,
  align: "right" as const,
  render: (value: number | null) => (
    <span className={tone(value)}>{percent(value)}</span>
  ),
}));

const memberLimitColumns = [
  { key: "limit_up_30d", title: "近30日涨停" },
  { key: "limit_up_1y", title: "近一年涨停" },
  { key: "limit_up_ytd", title: "年内涨停" },
].map((column) => ({
  ...column,
  align: "right" as const,
  render: (value: number | null, row: Row) => {
    const observed = row[column.key + "_observed"];
    return (
      <span title={row.metrics_reasons?.[column.key]}>
        {value != null
          ? `${num(value, 0)} 次`
          : observed > 0
            ? `已确认 ≥${num(observed, 0)} 次`
            : "—"}
      </span>
    );
  },
}));

export default function IntradayMonitorHeat({
  stocks,
  events,
  topicDate,
  tradeDate,
  closeDate,
  chartAsOf,
  eventsLoaded,
  eventsTotal,
  onTopic,
  onStock,
  onSector,
}: {
  stocks: Row[];
  events: Row[];
  topicDate?: string;
  tradeDate?: string;
  closeDate?: string | null;
  chartAsOf?: string;
  eventsLoaded?: number;
  eventsTotal?: number;
  onTopic: (group: HeatGroup) => void;
  onStock: (id: string, orderedRows: Row[]) => void;
  onSector: (group: HeatGroup, asOf: string) => void;
}) {
  const [requestedPeriod, setPeriod] = useState<HeatPeriod | null>(() => {
    const requested =
      typeof window === "undefined"
        ? null
        : monitorRouteParams(window.location?.hash || "").get("period");
    return requested === "intraday" ||
      requested === "close" ||
      requested === "30d" ||
      requested === "ytd"
      ? requested
      : null;
  });
  const hasClose = !!closeDate && closeDate === tradeDate;
  const period =
    requestedPeriod === "close" && !hasClose
      ? "intraday"
      : (requestedPeriod ?? (hasClose ? "close" : "intraday"));
  const [kind, setKind] = useState<"industry" | "concept">("concept");
  const [minSamples, setMinSamples] = useState<1 | 3 | 5>(3);
  const [query, setQuery] = useState("");
  const [strength, setStrength] = useState<HeatStrengthFilter>("strong");
  const [limit, setLimit] = useState<HeatLimit>(10);
  const [expanded, setExpanded] = useState<string | null>(null);
  const toggle = (id: string) =>
    setExpanded((previous) => (previous === id ? null : id));
  const result = useMemo(
    () =>
      buildMonitorHeat(stocks, events, {
        topicDate,
        tradeDate,
        closeDate: closeDate ?? undefined,
        period,
        kind,
        minSamples,
      }),
    [stocks, events, topicDate, tradeDate, closeDate, period, kind, minSamples],
  );
  const selected = useMemo(
    () => selectMonitorHeatGroups(result.groups, { query, strength, limit }),
    [result.groups, query, strength, limit],
  );
  const clearFilters = () => {
    setQuery("");
    setStrength("all");
    setLimit("all");
    setMinSamples(3);
  };
  const partialAlerts = result.alert_scope === "loaded_events";
  const noQuotes = result.valid_stock_count === 0;
  return (
    <section className="intraday-monitor-heat" aria-label="监控池行业概念">
      <div className="intraday-monitor-heat-controls">
        <label className="intraday-monitor-heat-search">
          找行业概念
          <input
            aria-label="搜索行业概念名称、拼音或首字母"
            placeholder="名称 / 拼音 / 首字母"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label>
          观察周期
          <select
            aria-label="池内热点周期"
            value={period}
            onChange={(event) => setPeriod(event.target.value as HeatPeriod)}
          >
            <option value="intraday">盘中采样</option>
            {hasClose && <option value="close">正式收盘</option>}
            <option value="30d">近30交易日（已发布）</option>
            <option value="ytd">年内（已发布）</option>
          </select>
        </label>
        <label>
          分组
          <select
            aria-label="池内热点分类"
            value={kind}
            onChange={(event) =>
              setKind(event.target.value as "industry" | "concept")
            }
          >
            <option value="concept">概念 / 人工题材</option>
            <option value="industry">行业</option>
          </select>
        </label>
        <label>
          样本强弱
          <select
            aria-label="行业概念样本强弱"
            value={strength}
            onChange={(event) =>
              setStrength(event.target.value as HeatStrengthFilter)
            }
          >
            <option value="strong">整体偏强</option>
            <option value="all">全部强弱</option>
            <option value="weak">整体偏弱</option>
            <option value="mixed">涨跌分化</option>
          </select>
        </label>
        <label>
          最少有效样本
          <select
            aria-label="池内热点最少有效样本"
            value={minSamples}
            onChange={(event) =>
              setMinSamples(Number(event.target.value) as 1 | 3 | 5)
            }
          >
            <option value={1}>1只</option>
            <option value={3}>3只</option>
            <option value={5}>5只</option>
          </select>
        </label>
        <label>
          展示范围
          <select
            aria-label="行业概念展示数量"
            value={limit}
            onChange={(event) =>
              setLimit(
                event.target.value === "all"
                  ? "all"
                  : (Number(event.target.value) as 10 | 20),
              )
            }
          >
            <option value={10}>前10组</option>
            <option value={20}>前20组</option>
            <option value="all">全部匹配分组</option>
          </select>
        </label>
        <button
          type="button"
          className="btn small"
          onClick={clearFilters}
          title="清除名称与强弱筛选，显示全部达到3只有效样本的分组；保留观察周期与行业/概念选择。"
        >
          清除分组筛选
        </button>
      </div>
      <div className="intraday-monitor-heat-context">
        <strong
          className="intraday-monitor-heat-result-count"
          role="status"
          aria-live="polite"
        >
          当前显示 {selected.items.length} / 匹配 {selected.matching_count} 组
          {selected.hidden_count > 0 && (
            <button
              type="button"
              className="stock-link"
              onClick={() => setLimit("all")}
            >
              查看全部 {selected.matching_count} 组
            </button>
          )}
        </strong>
        <strong data-period={period}>
          {period === "close" && (
            <>
              <Badge>已发布收盘</Badge>{" "}
            </>
          )}
          当前筛选 {num(result.stock_count, 0)} 只 · {periods[period]}有效涨幅{" "}
          {num(result.valid_stock_count, 0)} 只
        </strong>
        <span>
          分类归属日 {topicDate || "待核验"} ·{" "}
          {num(result.unclassified_count, 0)} 只没有可用的当前分类
        </span>
        <span>
          达到最少有效样本的分组 {result.groups.length} /{" "}
          {result.allGroups.length}；
          {strength === "weak"
            ? "偏弱按涨幅中位数从低到高、下跌比例排序。"
            : "按涨幅中位数、上涨比例及有效样本从高到低排序。"}
        </span>
        <span>
          整体偏强：有效样本涨幅中位数 &gt; 0，且上涨比例 &gt;
          50%；整体偏弱：中位数 &lt; 0，且下跌比例 &gt;
          50%。其余有效分组为涨跌分化。
        </span>
        {minSamples === 1 && (
          <span className="intraday-monitor-heat-small-sample">
            已放宽至1只有效样本，小样本不能代表整个行业或概念。
          </span>
        )}
      </div>
      {noQuotes && (
        <Warning>
          {period === "intraday"
            ? "当前筛选股票尚无可用的盘中涨幅，池内强弱保持未知。可切换“近30交易日”或“年内”查看已发布行情。"
            : period === "close"
              ? "当前筛选股票暂无可核验的同日正式收盘涨幅。可切回“盘中采样”回看留存样本。"
              : "当前筛选股票的已发布周期指标尚未准备或覆盖不足，池内强弱保持未知。"}
        </Warning>
      )}
      <div className="intraday-monitor-compact-table intraday-monitor-heat-table">
        <Table
          rows={selected.items}
          rowKey="topic_id"
          pageSize={20}
          sorting="none"
          rowProps={(row) => ({
            className: "intraday-monitor-heat-expandable",
            "data-expanded": expanded === row.topic_id,
            onClick: (event) => {
              if (
                event.defaultPrevented ||
                !(event.target instanceof Element) ||
                event.target.closest(
                  "button, a, input, select, textarea, label, [role='button']",
                )
              )
                return;
              const selection =
                event.currentTarget.ownerDocument.getSelection();
              if (
                selection &&
                !selection.isCollapsed &&
                event.currentTarget.contains(selection.anchorNode)
              )
                return;
              toggle(row.topic_id);
            },
          })}
          renderExpandedRow={(row) =>
            expanded === row.topic_id ? (
              <section
                className="intraday-monitor-heat-members"
                aria-label={`${row.name}池内成员`}
              >
                <p>
                  {row.name} · 当前匹配 {num(row.stock_count, 0)} 只 ·
                  已发布指标截至 {topicDate || "待核验"}
                </p>
                <Table
                  key={row.topic_id}
                  rows={row.stocks}
                  rowKey="instrument_id"
                  pageSize={15}
                  showStockCode
                  onStockNavigate={chartAsOf ? onStock : undefined}
                  columns={[
                    { key: "name", title: "股票" },
                    memberReturnColumns[0],
                    ...(hasClose ? [monitorCloseColumn] : []),
                    ...memberReturnColumns.slice(1),
                    ...memberLimitColumns,
                    {
                      key: "last_limit_up_date",
                      title: "最近确认涨停",
                      render: (value, stock) => (
                        <span title={stock.metrics_reasons?.last_limit_up}>
                          {value || "—"}
                        </span>
                      ),
                    },
                  ]}
                />
              </section>
            ) : null
          }
          columns={[
            {
              key: "name",
              title: kind === "industry" ? "池内行业" : "池内概念 / 题材",
              render: (_, row) => (
                <div className="intraday-monitor-heat-group">
                  {row.topic_code && chartAsOf ? (
                    <button
                      type="button"
                      className="stock-link intraday-monitor-heat-topic"
                      aria-label={`查看${row.name}板块K线`}
                      title={`${row.topic_code} · 板块K线`}
                      onClick={() => onSector(row as HeatGroup, chartAsOf)}
                    >
                      <strong>{row.name}</strong>
                    </button>
                  ) : (
                    <strong
                      className="intraday-monitor-heat-topic"
                      title={
                        row.topic_code
                          ? "尚无已发布行情日"
                          : "没有已核验的板块指数代码"
                      }
                    >
                      {row.name}
                    </strong>
                  )}
                  <span
                    className={`intraday-monitor-heat-strength intraday-monitor-heat-strength-${monitorHeatStrength(row as HeatGroup)}`}
                  >
                    {strengthLabels[monitorHeatStrength(row as HeatGroup)]}
                  </span>
                  <div className="intraday-monitor-heat-group-actions">
                    <button
                      type="button"
                      className="btn small"
                      aria-expanded={expanded === row.topic_id}
                      onClick={() => toggle(row.topic_id)}
                    >
                      {expanded === row.topic_id
                        ? "收起成员"
                        : `展开 ${row.stock_count} 只`}
                    </button>
                    <button
                      type="button"
                      className="stock-link"
                      aria-label={`查看${row.name}监控股票`}
                      onClick={() => onTopic(row as HeatGroup)}
                    >
                      筛选到监控股票
                    </button>
                  </div>
                </div>
              ),
            },
            {
              key: "valid_count",
              title: "有效覆盖",
              align: "right",
              render: (_, row) => (
                <div className="intraday-monitor-heat-coverage">
                  <strong>
                    {num(row.valid_count, 0)} / {num(row.stock_count, 0)}
                  </strong>
                  <small>{num(row.unknown_count, 0)} 只涨幅未知</small>
                </div>
              ),
            },
            {
              key: "up_count",
              title: "池内涨跌分布",
              align: "right",
              render: (_, row) => (
                <div className="intraday-monitor-heat-breadth">
                  <strong>
                    <span className="up">{num(row.up_count, 0)} 只上涨</span> ·{" "}
                    {row.up_ratio_pct == null
                      ? "—"
                      : `${num(row.up_ratio_pct, 1)}%`}
                  </strong>
                  <small>{monitorHeatBreadth(row as HeatGroup)}</small>
                  <small>
                    平盘 {num(row.flat_count, 0)} ·{" "}
                    <span className="down">下跌 {num(row.down_count, 0)}</span>{" "}
                    · ≥3% {num(row.strong_count, 0)}
                  </small>
                </div>
              ),
            },
            {
              key: "median_pct",
              title: "涨幅中位数",
              align: "right",
              render: (_, row) => (
                <div className="intraday-monitor-heat-median">
                  <strong className={tone(row.median_pct)}>
                    {percent(row.median_pct)}
                  </strong>
                  <small>均值 {percent(row.mean_pct)}</small>
                </div>
              ),
            },
            {
              key: "alert_stock_count",
              title: "今日提醒股票数",
              align: "right",
              render: (value) => (
                <span>
                  {partialAlerts ? "≥ " : ""}
                  {num(value, 0)}
                </span>
              ),
            },
            {
              key: "leaders",
              title: "池内领涨股",
              sortable: false,
              render: (_, row) => (
                <div className="intraday-monitor-heat-leaders">
                  {row.leaders.length ? (
                    row.leaders.map((stock: Row) => (
                      <button
                        type="button"
                        className="stock-link"
                        key={stock.instrument_id}
                        aria-label={`查看${stock.name || stock.code}K线`}
                        disabled={!chartAsOf}
                        onClick={() => onStock(stock.instrument_id, row.stocks)}
                      >
                        <span>{stock.name || stock.code}</span>
                        <b className={tone(stock.heat_change_pct)}>
                          {percent(stock.heat_change_pct)}
                        </b>
                      </button>
                    ))
                  ) : (
                    <span className="muted">涨幅待核验</span>
                  )}
                </div>
              ),
            },
          ]}
          emptyTitle={
            noQuotes
              ? "暂无可排名的有效样本"
              : result.allGroups.length === 0
                ? "当前筛选没有可用的分类分组"
                : result.groups.length === 0
                  ? `暂无达到${minSamples}只有效样本的分组`
                  : "没有匹配当前名称或强弱条件的分组"
          }
          emptyDescription={
            noQuotes
              ? period === "intraday"
                ? "缺少盘中采样时不填零，也不使用昨日涨幅代替。"
                : period === "close"
                  ? "缺少正式收盘涨幅的股票单列为未知。"
                  : "已发布周期缺少有效指标时保持未知，不用零代替。"
              : "可清除分组筛选，或调整行业/概念与最少有效样本；没有偏强分组不代表缺少数据。"
          }
        />
      </div>
      <div className="intraday-monitor-heat-notes">
        <p>
          上涨比例仅以本组有效涨幅样本为分母；未知样本单列覆盖。“≥3%家数”表示所选周期涨幅达到3%，不是涨停家数。
          “池内成员全涨”仅在本组池内股票全部有有效涨幅且全部上涨时显示；有未知时仅称“已知样本全涨”。
        </p>
        <p>
          {partialAlerts
            ? `今日提醒股票数仅覆盖已加载提醒范围（${num(eventsLoaded ?? events.length, 0)} / ${num(eventsTotal, 0)}条），可能低于全部持久提醒数量。`
            : "今日提醒股票数按各股票的全部已保存当日提醒计数，同股多条提醒只计一只。"}
        </p>
        <p>
          这里只比较当前监控池和当前筛选的样本强弱，不是全市场板块指数涨幅或资金流。股票可属于多个概念，各组数量不可相加为全市场总量。点击分组行或“展开”查看池内成员，点击股票名或有核验代码的板块名查看已发布K线。
        </p>
      </div>
    </section>
  );
}
