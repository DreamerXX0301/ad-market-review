import { useMemo, useState } from "react";
import { ChartCandlestick, Info, ListFilter, RefreshCw } from "lucide-react";
import DatePicker from "../../components/DatePicker";
import { ErrorBox, Loading } from "../../components/UI";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type { Row } from "../../lib/api";
import type { MarketSort } from "../market/marketPresentation";
import {
  matchesTopic,
  metricReason,
  metricText,
  topicKindLabel,
} from "../topics/TopicDirectory";
import {
  parseTopicMarketRanges,
  topicIntervalDays,
  topicMarketFieldReady,
  topicPassesMarketRanges,
  topicSourceCode,
  type TopicRangeDraft,
  type TopicMarketColumn,
} from "../topics/topicMarketPresentation";
import {
  Change,
  DataRows,
  FindInput,
  Head,
  Metrics,
  Note,
  Seg,
} from "./Prototype";
import { Drawer, Field, Sheet } from "./DeskControls";
import {
  countText,
  sortTopics,
  topicColumns,
  topicHeaders,
  topicKinds,
  topicLabels,
  withoutPeriod,
} from "./topicData";
import type { TopicActions } from "./DeskTopics";

const initial: MarketSort = { key: "daily_return_pct", order: "desc" };
function Ranges({
  model: m,
  draft,
  clear,
  close,
  apply,
}: {
  model: TopicActions["model"];
  draft: TopicRangeDraft;
  clear: () => void;
  close: () => void;
  apply: (values: TopicRangeDraft, start: string, end: string) => void;
}) {
  const dates = m.marketDates,
    index = dates.indexOf(m.observationDate);
  const [on, toggle] = useState(!!m.rangeStart),
    [first, start] = useState(
      m.rangeStart || dates[Math.max(0, index - 2)] || "",
    ),
    [last, end] = useState(m.observationDate);
  const [values, write] = useState(draft),
    [error, warn] = useState("");
  const days = topicIntervalDays(dates, first, last);
  const columns = topicColumns(on ? first : "");
  function save() {
    if (on && (!days || days > 30))
      return warn(
        days
          ? "区间最多 30 个市场交易日。"
          : "请选有效交易日，起始日不能晚于截至日。",
      );
    const parsed = parseTopicMarketRanges(values, columns);
    if (parsed.error) return warn(parsed.error);
    apply(
      on ? values : withoutPeriod(values),
      on ? first : "",
      on ? last : m.observationDate,
    );
  }
  return (
    <Drawer
      title="区间与数值筛选"
      close={close}
      actions={
        <>
          <button className="btn" type="button" onClick={clear}>
            清除筛选
          </button>
          <button className="btn gold" type="button" onClick={save}>
            应用
          </button>
        </>
      }
    >
      <label className="ui-check">
        <input
          type="checkbox"
          checked={on}
          disabled={!dates.length}
          onChange={(e) => toggle(e.target.checked)}
        />
        启用自选区间
      </label>
      {on && (
        <div className="two">
          <div className="ui-field">
            起始日
            <DatePicker
              ariaLabel="题材区间起始日"
              value={first}
              onChange={start}
              allowedDates={dates}
            />
          </div>
          <div className="ui-field">
            截至日
            <DatePicker
              ariaLabel="题材区间截至日"
              value={last}
              onChange={end}
              allowedDates={dates}
            />
          </div>
        </div>
      )}
      <Note>
        {on ? "已选 " + days + " 个交易日。" : ""}含首尾最多 30
        个交易日。结束日同步为目录观察日。上下界均包含所填值，百分数直接填写数字。
      </Note>
      {columns.map((c) => (
        <div key={c.key} className="two">
          {(["min", "max"] as const).map((which) => (
            <label key={which} className="ui-field">
              {topicLabels[c.key] + (which === "min" ? "下界" : "上界")}（
              {c.unit}）
              <input
                inputMode={c.unit === "%" ? "decimal" : "numeric"}
                placeholder="不限"
                value={values[c.key]?.[which] ?? ""}
                onChange={(e) => {
                  write({
                    ...values,
                    [c.key]: {
                      min: "",
                      max: "",
                      ...values[c.key],
                      [which]: e.target.value,
                    },
                  });
                  warn("");
                }}
              />
            </label>
          ))}
        </div>
      ))}
      {error && <ErrorBox message={error} />}
    </Drawer>
  );
}

function TopicInfo({
  row: r,
  model: m,
  to,
  edit,
  archive,
  history,
  close,
}: TopicActions & { row: Row; close: () => void }) {
  const v = m.marketRows.get(r.topic_id),
    code = topicSourceCode(v);
  const fields = topicColumns(m.rangeStart);
  const choose = (fn: () => void) => () => {
    close();
    fn();
  };
  return (
    <Sheet title={r.name + " · 指标与成员"} close={close} back="返回目录">
      <Metrics
        rows={[
          ["目录观察日", m.observationDate || "待核验"],
          ["来源成员采集", v?.membership_observed_date || "待核验"],
          ["当日涨跌", <Change value={v?.daily_return_pct} />],
          ["盘后涨停", metricText(fields[2], v)],
        ]}
      />
      <Note>
        目录按观察日读取来源档案。查股使用{" "}
        {m.bootstrap.data?.data_date || "当前业务日"}{" "}
        的当前成员，含手工修改。当前来源采集日{" "}
        {r.source_observed_date || "无来源档案"}。
      </Note>
      <div className="elastic">
        <button
          className="btn solid"
          type="button"
          onClick={choose(() => to("members", r.topic_id))}
        >
          查看当前成员
        </button>
        <button
          className="btn"
          type="button"
          disabled={!code}
          onClick={choose(() => m.openBoardTopic("members", r, code))}
        >
          观察日来源成分
        </button>
        <button
          className="btn"
          type="button"
          disabled={!code}
          onClick={choose(() => m.openBoardTopic("chart", r, code))}
        >
          观察日 K 线
        </button>
      </div>
      <section className="card">
        <Head
          title="指标依据"
          side={
            <span className="tag">
              {topicKindLabel(r)} · {code || "无同源指数"}
            </span>
          }
        />
        <div className="padx pb stack">
          {fields.map((c) => (
            <div className="spread wrap" key={c.key}>
              <b>{c.label}</b>
              {c.key === "member_count" ? (
                countText(r)
              ) : (
                <>
                  <span>
                    {c.unit === "%" ? (
                      <Change value={v?.[c.key]} />
                    ) : (
                      metricText(c, v)
                    )}
                  </span>
                  {metricReason(c, v) && (
                    <small className="meta">{metricReason(c, v)}</small>
                  )}
                </>
              )}
            </div>
          ))}
          <p className="sub">
            日、7 日与 30
            日按同源指数对应交易日收盘计算。涨停按各交易日来源成分与已核验的收盘封板池交集统计。
            {m.rangeStart &&
              m.rangeStart +
                " 至 " +
                m.observationDate +
                " 按起始日前收盘比较，涨停按股票去重。"}
          </p>
        </div>
      </section>
      <section className="card">
        <Head
          title="分类定义"
          side={
            <span className="tag">
              第 {r.revision} 版 · {r.archived ? "已归档" : "使用中"}
            </span>
          }
        />
        <div className="padx pb stack">
          {!!r.aliases?.length && <p>别名　{r.aliases.join("、")}</p>}
          <div className="ui-topic-definition">
            {r.description || "尚未填写研究定义。"}
          </div>
          <div className="elastic">
            <button
              className="btn small"
              type="button"
              disabled={!!r.archived}
              onClick={choose(() => edit(r))}
            >
              编辑定义
            </button>
            <button
              className="btn small"
              type="button"
              onClick={choose(() => history(r))}
            >
              变更记录
            </button>
            <button
              className="btn small"
              type="button"
              onClick={choose(() => archive(r))}
            >
              {r.archived ? "恢复分类" : "归档分类"}
            </button>
          </div>
        </div>
      </section>
    </Sheet>
  );
}

export default function DeskTopicDirectory(props: TopicActions) {
  const { model: m, to } = props;
  const [q, search] = useState(""),
    [kind, filter] = useState("all"),
    [archived, include] = useState(false),
    [sort, order] = useState(initial);
  const [draft, write] = useState<TopicRangeDraft>({}),
    [ranges, open] = useState(false),
    [id, info] = useState("");
  const columns = topicColumns(m.rangeStart);
  const applied = parseTopicMarketRanges(draft, columns).ranges;
  const count = Object.keys(applied).length;
  const stage = m.fullRows ? "full" : m.visibleDay ? "day" : "empty";
  const pending = (c: TopicMarketColumn, v?: Row) =>
    c.key !== "member_count" &&
    (!topicMarketFieldReady(c.key, stage) ||
      (stage === "day" &&
        c.key === "daily_return_pct" &&
        !!v?.daily_return_pending));
  const waiting = columns.some(
    (c) =>
      applied[c.key] &&
      (pending(c) ||
        (stage === "day" &&
          c.key === "daily_return_pct" &&
          m.visibleDay?.rows.some((r) => r.daily_return_pending))),
  );
  const matches = useMemo(() => makeFuzzyMatcher(q), [q]);
  const rows = waiting
    ? []
    : sortTopics(
        m.catalog.filter(
          (r) =>
            (archived || !r.archived) &&
            matchesTopic(r, matches, kind) &&
            (!count ||
              topicPassesMarketRanges(
                {
                  ...m.marketRows.get(r.topic_id),
                  member_count: r.member_count,
                },
                applied,
              )),
        ),
        sort,
        m.marketRows,
      );
  const detail = m.catalog.find((v) => v.topic_id === id);
  const latest = m.marketDates.slice(-3).reverse();
  const update = (
    values: TopicRangeDraft,
    rangeStart: string,
    date: string,
  ) => {
    m.setDateChoice({ date, rangeStart });
    m.setBoardView(null);
    write(values);
    open(false);
    if (!rangeStart && sort.key.startsWith("range_")) order(initial);
  };
  const clear = () => {
    update({}, "", m.observationDate);
    filter("all");
    search("");
    include(false);
    order(initial);
  };
  const quick = (date: string) => update(withoutPeriod(draft), "", date);
  const headers = topicHeaders(
    [
      [null, "选择"],
      ["name", "名称"],
      ...columns.map((c) => [c.key, topicLabels[c.key]] as const),
      [null, "依据与图表"],
    ],
    sort,
    order,
  );
  const value = (c: TopicMarketColumn, r: Row, v?: Row) => {
    if (c.key === "member_count") return countText(r);
    if (pending(c, v))
      return <span className="meta">{m.marketError ? "待核验" : "…"}</span>;
    return (
      <span title={metricReason(c, v)}>
        {c.unit === "%" ? <Change value={v?.[c.key]} /> : metricText(c, v)}
      </span>
    );
  };
  return (
    <section className="card">
      <Head
        title="题材与行业"
        side={
          <span className="tag">
            {waiting ? "核验筛选中" : rows.length + " 个匹配"}
          </span>
        }
      >
        <div className="elastic">
          {!!latest.length && (
            <Seg
              label="题材观察日"
              items={latest.map((d) => [d, d] as const)}
              value={m.observationDate}
              onChange={quick}
            />
          )}
          <DatePicker
            ariaLabel="目录观察日"
            value={m.observationDate}
            allowedDates={m.marketDates}
            onChange={quick}
            displayValue={
              latest.includes(m.observationDate)
                ? "其他日期"
                : m.observationDate
            }
          />
          {m.observationDate !== m.latestDate && (
            <button
              type="button"
              className="link"
              onClick={() => quick(m.latestDate)}
            >
              回最新
            </button>
          )}
          <button
            type="button"
            className="icon small"
            aria-label="刷新题材目录与指标"
            onClick={() => {
              m.result.reload();
              m.reloadMarket();
            }}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </Head>
      <div className="toolbar">
        <FindInput
          label="筛选目录"
          value={q}
          change={search}
          placeholder="名称、代码或拼音"
        />
        <div className="elastic">
          <Field
            short
            label="分类"
            value={kind}
            items={topicKinds}
            change={filter}
          />
          <label className="ui-check">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => include(e.target.checked)}
            />
            含已归档
          </label>
          <button
            type="button"
            className="btn small"
            onClick={() => open(true)}
          >
            <ListFilter size={15} />
            区间与筛选{count ? " · " + count : ""}
          </button>
          {(m.rangeStart || count > 0 || q || kind !== "all" || archived) && (
            <button className="link" type="button" onClick={clear}>
              清除
            </button>
          )}
        </div>
      </div>
      {m.rangeStart && (
        <div className="padx pb">
          <Note>
            {m.rangeStart} 至 {m.observationDate} ·{" "}
            {topicIntervalDays(m.marketDates, m.rangeStart, m.observationDate)}{" "}
            个交易日。按区间首日前收盘计算，涨停家数同一股票去重。
          </Note>
        </div>
      )}
      {m.marketError && (
        <ErrorBox message={m.marketError} retry={m.reloadMarket} />
      )}
      {waiting ? (
        m.marketError ? (
          <Note>筛选所需指标缺失，请刷新或清除筛选。</Note>
        ) : (
          <Loading />
        )
      ) : (
        <DataRows
          key={JSON.stringify([
            q,
            kind,
            archived,
            draft,
            m.observationDate,
            m.rangeStart,
          ])}
          caption="题材与行业目录"
          classes="table-pinned topic-picker"
          align={{ 0: "center", 1: "left", [columns.length + 2]: "center" }}
          {...headers}
          rows={rows}
          rowKey={(r) => r.topic_id}
          reset={clear}
          cells={(r) => {
            const v = m.marketRows.get(r.topic_id),
              code = topicSourceCode(v),
              checked = m.selectedIds.includes(r.topic_id);
            return [
              <input
                type="checkbox"
                checked={checked}
                aria-label={(checked ? "取消选择" : "选择") + r.name}
                disabled={
                  !checked && (!!r.archived || m.selectedIds.length >= 20)
                }
                onChange={() => m.toggle(r.topic_id)}
              />,
              <span className="s-name">
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    r.archived ? info(r.topic_id) : to("members", r.topic_id)
                  }
                >
                  {r.name}
                </button>
                <small>
                  {topicKindLabel(r)}
                  {code ? " · " + code : ""}
                  {r.archived ? " · 已归档" : ""}
                </small>
              </span>,
              ...columns.map((c) => value(c, r, v)),
              <div className="elastic">
                <button
                  type="button"
                  aria-label={"查看" + r.name + "指标依据"}
                  className="icon small"
                  onClick={() => info(r.topic_id)}
                >
                  <Info size={16} />
                </button>
                {code && (
                  <button
                    type="button"
                    className="icon small"
                    aria-label={r.name + "板块 K 线"}
                    onClick={() => m.openBoardTopic("chart", r, code)}
                  >
                    <ChartCandlestick size={16} />
                  </button>
                )}
                {r.origin === "manual" && !r.archived && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => props.edit(r)}
                  >
                    编辑
                  </button>
                )}
              </div>,
            ];
          }}
        />
      )}
      {ranges && (
        <Ranges
          model={m}
          draft={draft}
          clear={clear}
          apply={update}
          close={() => open(false)}
        />
      )}
      {detail && <TopicInfo {...props} row={detail} close={() => info("")} />}
    </section>
  );
}
