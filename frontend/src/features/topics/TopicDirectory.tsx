import { useState } from "react";
import { ChartCandlestick, Info, RefreshCw } from "lucide-react";
import type { Row } from "../../lib/api";
import DatePicker from "../../components/DatePicker";
import {
  Badge,
  ErrorBox,
  Loading,
  Modal,
  Panel,
  Table,
} from "../../components/UI";
import type { Column } from "../../components/UI";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { integer, percent, tone } from "../../lib/format";
import {
  parseTopicMarketRanges,
  topicIntervalDays,
  topicMarketFieldReady,
  topicMarketValue,
  topicPassesMarketRanges,
  topicSourceCode,
  visibleTopicMarketColumns,
  type TopicMarketColumn,
  type TopicMarketStage,
  type TopicRangeDraft,
} from "./topicMarketPresentation";

export function topicKindLabel(topic: Row) {
  return topic.origin === "manual" || topic.kind === "manual"
    ? "人工研究"
    : topic.kind === "industry"
      ? "行业分类"
      : "概念题材";
}

export function matchesTopic(
  topic: Row,
  matches: ReturnType<typeof makeFuzzyMatcher>,
  kind: string,
) {
  const typeMatches =
    kind === "all" ||
    (kind === "manual" ? topic.origin === "manual" : topic.kind === kind);
  return (
    typeMatches &&
    matches(
      topic.name,
      topic.provider_topic_key,
      topic.topic_id,
      topic.aliases,
      topic.description,
    )
  );
}

export function metricReason(column: TopicMarketColumn, row: Row | undefined) {
  if (column.key === "daily_limit_up_count")
    return row?.daily_limit_up_reason || row?.identity_reason || "";
  if (column.key === "range_limit_up_count")
    return row?.range_limit_up_reason || row?.identity_reason || "";
  return row?.price_reasons?.[column.key] || row?.identity_reason || "";
}

export function metricText(column: TopicMarketColumn, row: Row | undefined) {
  const value = topicMarketValue(row?.[column.key], column.unit);
  if (value !== null)
    return column.unit === "%" ? percent(value) : integer(value) + " 家";

  const observed =
    column.key === "daily_limit_up_count"
      ? row?.daily_limit_up_observed_count
      : column.key === "range_limit_up_count"
        ? row?.range_limit_up_observed_count
        : null;
  const lower = topicMarketValue(observed, "家");
  return lower ? `至少 ${lower} 家` : "待核验";
}

function MetricCell({
  column,
  row,
  pending,
}: {
  column: TopicMarketColumn;
  row?: Row;
  pending: boolean;
}) {
  const value = topicMarketValue(row?.[column.key], column.unit);
  return (
    <span
      className={
        column.unit === "%" ? tone(value) : value === null ? "muted" : ""
      }
      title={metricReason(column, row) || undefined}
    >
      {pending ? "读取中…" : metricText(column, row)}
    </span>
  );
}

export default function TopicDirectory({
  topics,
  selectedIds,
  loading,
  error,
  marketDates,
  date,
  rangeStart,
  latestDate,
  marketRows,
  marketStage,
  marketLoading,
  marketError,
  onDates,
  onSelect,
  onToggle,
  onChart,
  onReload,
  onReloadMarket,
}: {
  topics: Row[];
  selectedIds: string[];
  loading: boolean;
  error: string;
  marketDates: string[];
  date: string;
  rangeStart: string;
  latestDate: string;
  marketRows: Map<string, Row>;
  marketStage: TopicMarketStage;
  marketLoading: boolean;
  marketError: string;
  onDates: (date: string, rangeStart: string) => void;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onChart: (topic: Row, topicCode: string) => void;
  onReload: () => void;
  onReloadMarket: () => void;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [draft, setDraft] = useState<TopicRangeDraft>({});
  const [applied, setApplied] = useState<TopicRangeDraft>({});
  const [filterError, setFilterError] = useState("");
  const [dateDraft, setDateDraft] = useState<{ start: string; end: string }>();
  const [dateError, setDateError] = useState("");
  const [evidenceId, setEvidenceId] = useState("");
  const evidenceTopic = topics.find((topic) => topic.topic_id === evidenceId);
  const evidence = marketRows.get(evidenceId);
  const start = dateDraft?.start ?? rangeStart;
  const end = dateDraft?.end ?? date;
  const days = topicIntervalDays(marketDates, rangeStart, date);
  const fields = visibleTopicMarketColumns(rangeStart);
  const readyFields = fields.filter(({ key }) =>
    topicMarketFieldReady(key, marketStage),
  );
  const { ranges } = parseTopicMarketRanges(applied, readyFields);
  const rangeFilters = Object.keys(
    parseTopicMarketRanges(applied, fields).ranges,
  ).length;
  const pausedFilters = rangeFilters - Object.keys(ranges).length;
  const matches = makeFuzzyMatcher(query);
  const visible = topics.filter(
    (topic) =>
      (includeArchived || !topic.archived) &&
      matchesTopic(topic, matches, kind) &&
      topicPassesMarketRanges(marketRows.get(topic.topic_id), ranges),
  );

  function applyDates(observation: string, beginning: string) {
    setDateError("");
    setDateDraft(undefined);
    setEvidenceId("");
    onDates(observation, beginning);
    if (!beginning) {
      const clearRange = ({
        range_return_pct,
        range_limit_up_count,
        ...rest
      }: TopicRangeDraft) => rest;
      setDraft(clearRange);
      setApplied(clearRange);
      setFilterError("");
    }
  }

  function metricPending(field: TopicMarketColumn, metric?: Row) {
    return (
      marketLoading &&
      (!topicMarketFieldReady(field.key, marketStage) ||
        !metric ||
        (field.key === "daily_return_pct" &&
          metric.daily_return_pending === true))
    );
  }

  const columns: Column[] = [
    {
      key: "name",
      title: "题材 / 行业",
      sortable: true,
      render: (_value, topic) => {
        const metric = marketRows.get(topic.topic_id);
        const code = topicSourceCode(metric);
        return (
          <div className="topic-directory-name">
            <div>
              <button
                type="button"
                className="link"
                aria-label={`查看${topic.name}当前成员`}
                onClick={() => onSelect(topic.topic_id)}
              >
                {topic.name}
              </button>
              <small>
                {topicKindLabel(topic)}
                {topic.archived ? " · 已归档" : ""}
                {code ? ` · ${code}` : ""}
              </small>
            </div>
            <div className="topic-directory-row-actions">
              {code && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`查看${topic.name}在${date}的板块K线`}
                  title="板块 K 线"
                  onClick={() => onChart(topic, code)}
                >
                  <ChartCandlestick size={14} />
                </button>
              )}
              {metric && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`查看${topic.name}指标依据`}
                  title="指标依据"
                  onClick={() => setEvidenceId(topic.topic_id)}
                >
                  <Info size={14} />
                </button>
              )}
            </div>
          </div>
        );
      },
    },
    ...fields.map((field): Column => ({
      key: field.key,
      title: field.label,
      align: "right",
      sortable: topicMarketFieldReady(field.key, marketStage),
      sortValue: (topic) =>
        topicMarketValue(
          marketRows.get(topic.topic_id)?.[field.key],
          field.unit,
        ),
      render: (_value, topic) => (
        <MetricCell
          column={field}
          row={
            topicMarketFieldReady(field.key, marketStage)
              ? marketRows.get(topic.topic_id)
              : undefined
          }
          pending={metricPending(field, marketRows.get(topic.topic_id))}
        />
      ),
    })),
    {
      key: "member_count",
      title: "当前成分数",
      align: "right",
      sortable: true,
      render: (value, topic) =>
        value == null ? (
          <Badge>{topic.observed_member_count > 0 ? "未完整" : "未同步"}</Badge>
        ) : (
          integer(value) + " 家"
        ),
    },
  ];

  return (
    <Panel
      title="题材与行业目录"
      subtitle={`${visible.length} 个匹配分类 · 已选 ${selectedIds.length} / 20`}
      className="topics-directory"
      actions={
        <button
          type="button"
          className="icon-btn"
          aria-label="刷新题材目录和行情指标"
          onClick={() => {
            onReload();
            onReloadMarket();
          }}
        >
          <RefreshCw size={15} />
        </button>
      }
    >
      <div className="panel-filter">
        <select
          aria-label="题材分类"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
        >
          <option value="all">全部分类</option>
          <option value="concept">概念题材</option>
          <option value="industry">行业分类</option>
          <option value="manual">人工研究</option>
        </select>
        <input
          type="search"
          aria-label="搜索题材或行业"
          placeholder="名称 / 代码 / 拼音"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => setIncludeArchived(event.target.checked)}
          />
          包括已归档
        </label>
      </div>
      <div className="topic-observation-controls">
        <span className="muted">观察日</span>
        <DatePicker
          compact
          value={date}
          allowedDates={marketDates}
          onChange={(day) => applyDates(day, "")}
          ariaLabel="题材库观察日"
          title="选择题材库观察日"
          help="选择已发布交易日。切换单日观察会清除自选区间。"
        />
        {!!latestDate && (
          <button
            type="button"
            className="btn small"
            onClick={() => applyDates("", "")}
          >
            最新已发布
          </button>
        )}
        {!!rangeStart && (
          <Badge>{`${rangeStart} 至 ${date} · ${days} 个交易日`}</Badge>
        )}
        <span className="muted" role="status">
          {marketLoading &&
            (marketStage === "day"
              ? "当日指标已显示，正在读取近 7 日、近 30 日及所选区间。"
              : "正在读取已留存行情和涨停证据…")}
          {pausedFilters > 0 &&
            ` 已暂缓 ${pausedFilters} 项筛选，指标就绪后自动应用。`}
        </span>
      </div>
      <details className="topic-range-controls">
        <summary>
          日期区间与数值筛选{rangeFilters ? `（${rangeFilters} 项）` : ""}
        </summary>
        <div className="topic-range-dates" aria-label="自选交易日区间">
          <span className="muted">起始日</span>
          <DatePicker
            compact
            value={start}
            allowedDates={marketDates}
            onChange={(day) => setDateDraft({ start: day, end })}
            ariaLabel="区间起始日"
            title="选择区间起始日"
          />
          <span className="muted">结束日</span>
          <DatePicker
            compact
            value={end}
            allowedDates={marketDates}
            onChange={(day) => setDateDraft({ start, end: day })}
            ariaLabel="区间结束日"
            title="选择区间结束日"
          />
          <button
            type="button"
            className="btn small"
            disabled={!start || !end}
            onClick={() => {
              const count = topicIntervalDays(marketDates, start, end);
              if (!count || count > 30)
                setDateError(
                  "按先后顺序选择 1–30 个已发布交易日，包含起止日。",
                );
              else applyDates(end, start);
            }}
          >
            应用日期区间
          </button>
          {!!rangeStart && (
            <button
              type="button"
              className="btn small"
              onClick={() => applyDates(date, "")}
            >
              清除日期区间
            </button>
          )}
        </div>
        {dateError && (
          <p className="topic-range-error" role="alert">
            {dateError}
          </p>
        )}
        <small className="muted">
          区间最多 30 个交易日，结束日同步为观察日。区间涨停按股票去重。
        </small>
        <form
          className="topic-range-form"
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = parseTopicMarketRanges(draft, readyFields);
            setFilterError(parsed.error || "");
            if (!parsed.error) {
              setApplied((previous) => {
                const next = { ...previous };
                for (const { key } of readyFields) next[key] = draft[key];
                return next;
              });
            }
          }}
        >
          <div className="topic-range-grid">
            {fields.map(({ key, label, unit }) => (
              <fieldset
                key={key}
                disabled={!topicMarketFieldReady(key, marketStage)}
              >
                <legend>
                  {label}（{unit}）
                </legend>
                {(["min", "max"] as const).map((bound) => (
                  <input
                    key={bound}
                    type="text"
                    inputMode={unit === "家" ? "numeric" : "decimal"}
                    aria-label={label + (bound === "min" ? "下限" : "上限")}
                    placeholder={bound === "min" ? "下限" : "上限"}
                    value={draft[key]?.[bound] || ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      setDraft((previous) => ({
                        ...previous,
                        [key]: {
                          min: "",
                          max: "",
                          ...previous[key],
                          [bound]: value,
                        },
                      }));
                    }}
                  />
                ))}
              </fieldset>
            ))}
          </div>
          {filterError && (
            <p className="topic-range-error" role="alert">
              {filterError}
            </p>
          )}
          <div className="button-group">
            <button
              type="submit"
              className="btn small primary"
              disabled={!readyFields.length}
            >
              应用数值筛选
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setDraft({});
                setApplied({});
                setFilterError("");
              }}
            >
              清除数值筛选
            </button>
            <small className="muted">
              上下限含边界。每个已设置的指标都须有精确值并命中范围。
            </small>
          </div>
        </form>
      </details>
      {marketError && <ErrorBox message={marketError} retry={onReloadMarket} />}
      {error ? (
        <ErrorBox message={error} retry={onReload} />
      ) : loading && !topics.length ? (
        <Loading />
      ) : (
        <Table
          rows={visible}
          columns={columns}
          rowKey="topic_id"
          pageSize={20}
          selection={new Set(selectedIds)}
          onSelect={onToggle}
          sorting="local"
          emptyTitle="没有匹配分类"
          emptyDescription={
            topics.length
              ? "调整搜索或筛选条件，已选分类仍保留。"
              : "登记本地来源目录或新增人工题材。"
          }
        />
      )}
      {evidenceTopic && evidence && (
        <Modal
          title={`${evidenceTopic.name} · 指标依据`}
          onClose={() => setEvidenceId("")}
        >
          <div className="modal-body topic-market-evidence">
            <p>
              观察日 {date}
              {evidence.source === "fuyao"
                ? ` · 同花顺 ${evidence.topic_code}`
                : ""}
            </p>
            {evidence.membership_observed_date && (
              <p>
                成员采集日 {evidence.membership_observed_date} · 档案日{" "}
                {evidence.membership_snapshot_day || "待核验"}
              </p>
            )}
            {!!rangeStart && marketStage === "full" && (
              <p>
                {rangeStart} 至 {date} · 涨停证据覆盖{" "}
                {evidence.range_complete_days ?? 0} /{" "}
                {evidence.range_expected_days ?? days} 个交易日
                {evidence.range_first_missing_date &&
                  ` · 首个缺证据日期 ${evidence.range_first_missing_date}`}
              </p>
            )}
            <dl>
              {fields.map((field) => (
                <div key={field.key}>
                  <dt>{field.label}</dt>
                  <dd>
                    {metricPending(field, evidence)
                      ? "读取中…"
                      : metricText(field, evidence)}
                    {topicMarketFieldReady(field.key, marketStage) &&
                      metricReason(field, evidence) && (
                        <small>{metricReason(field, evidence)}</small>
                      )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
