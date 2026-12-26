import { useMemo, useState } from "react";
import type { MonitorWorkspace as Model } from "../monitor/IntradayMonitor";
import { monitorRouteParams } from "../monitor/monitorRoute";
import {
  buildMonitorHeat,
  selectMonitorHeatGroups,
  monitorHeatStrength,
  monitorHeatBreadth,
  type HeatPeriod,
  type HeatLimit,
  type HeatStrengthFilter,
} from "../monitor/monitorHeat";
import { num, integer } from "../../lib/format";
import { Change, DataRows, FindInput, Note } from "./Prototype";
import { Field, Sheet } from "./DeskControls";
import { MonitorTools } from "./DeskMonitorTools";
import { MonName, MonTopics, monitorTopicOrder } from "./DeskMonitorRecords";

const periods = [
  ["intraday", "盘中采样"],
  ["close", "正式收盘"],
  ["30d", "近 30 日"],
  ["ytd", "年内"],
] as const;
const strengthText = {
  strong: "样本偏强",
  weak: "样本偏弱",
  mixed: "涨跌分化",
  unknown: "待核验",
};
export default function MonitorHeatView({ model: m }: { model: Model }) {
  const closing =
    m.data?.close_date === m.stockDay && m.stockDay ? m.stockDay : undefined;
  const [period, setPeriod] = useState<HeatPeriod>(() => {
    const k = monitorRouteParams(location.hash).get("period");
    return (
      periods.find(([v]) => k === v)?.[0] || (closing ? "close" : "intraday")
    );
  });
  const [kind, setKind] = useState("combined"),
    [strength, setStrength] = useState<HeatStrengthFilter>("strong"),
    [q, query] = useState(""),
    [min, setMin] = useState<1 | 3 | 5>(3),
    [limit, setLimit] = useState<HeatLimit>(10),
    [expanded, show] = useState("");
  const source = useMemo(
    () =>
      kind === "manual" || kind === "concept"
        ? m.visibleStocks.map((r) => ({
            ...r,
            current_topics: m
              .currentMonitorTopics(r, m.chartAsOf)
              .filter((t) => t.kind === kind),
          }))
        : m.visibleStocks,
    [m.visibleStocks, m.chartAsOf, kind],
  );
  const result = useMemo(
    () =>
      buildMonitorHeat(source, m.allEvents, {
        topicDate: m.chartAsOf,
        tradeDate: m.stockDay,
        closeDate: closing,
        period,
        kind: kind === "industry" ? "industry" : "concept",
        minSamples: min,
      }),
    [source, m.allEvents, m.chartAsOf, m.stockDay, closing, period, kind, min],
  );
  const list = selectMonitorHeatGroups(result.groups, {
    query: q,
    strength,
    limit,
  });
  const group = list.items.find((g) => g.topic_id === expanded);
  const reset = () => {
    setStrength("all");
    setLimit("all");
    setMin(1);
    query("");
  };
  const label = periods.find(([k]) => k === period)?.[1] || "";
  const rows = list.items;
  return (
    <section className="card pad stack">
      <div className="spread wrap">
        <div className="elastic">
          <h2>池内方向与成员</h2>
          {m.stockDay && (
            <span
              className={"mon-day" + (m.stockDay < m.day ? " archive" : "")}
            >
              {m.stockDay < m.day && "回看 "}
              {m.stockDay}
            </span>
          )}
        </div>
        <span className="tag">
          跟随监控范围 · {integer(result.stock_count)} 只
        </span>
      </div>
      <div className="clean-fields">
        <Field
          label="强度依据"
          value={period}
          items={periods}
          change={setPeriod}
        />
        <Field
          label="分类"
          value={kind}
          change={setKind}
          items={[
            ["combined", "概念 / 人工题材"],
            ["concept", "概念"],
            ["manual", "人工题材"],
            ["industry", "行业"],
          ]}
        />
        <Field
          label="样本强弱"
          value={strength}
          change={setStrength}
          items={[
            ["strong", "强势"],
            ["weak", "弱势"],
            ["mixed", "分化"],
            ["all", "全部"],
          ]}
        />
        <Field
          label="最少有效样本"
          value={String(min)}
          change={(v) => setMin(Number(v) as 1 | 3 | 5)}
          items={[
            ["1", "1 只"],
            ["3", "3 只"],
            ["5", "5 只"],
          ]}
        />
        <Field
          label="显示前几名"
          value={String(limit)}
          change={(v) =>
            setLimit(v === "all" ? "all" : (Number(v) as HeatLimit))
          }
          items={[
            ["10", "前 10"],
            ["20", "前 20"],
            ["all", "全部"],
          ]}
        />
      </div>
      <MonitorTools model={m} />
      <div className="spread wrap">
        <FindInput
          label="搜索行业概念"
          value={q}
          change={query}
          placeholder="行业概念、拼音或首字母"
        />
        <small className="sub">
          匹配 {list.matching_count} 组 · 未分类{" "}
          {integer(result.unclassified_count)} 只 · 涨幅可比{" "}
          {integer(result.valid_stock_count)} 只
        </small>
      </div>
      {period === "close" && !closing ? (
        <Note warm>{m.stockDay} 尚无可核验的正式收盘，盘中采样单独保留。</Note>
      ) : !result.valid_stock_count ? (
        <Note>{label}暂无可比涨幅。可查看已发布的近 30 日或年内表现。</Note>
      ) : (
        <DataRows
          sortBy={[
            (r) => r.name,
            (r) =>
              monitorHeatStrength(r) === "strong"
                ? 2
                : monitorHeatStrength(r) === "weak"
                  ? 0
                  : 1,
            (r) => r.valid_count,
            (r) => r.up_count,
            (r) => r.mean_pct,
            (r) => r.median_pct,
            (r) => r.up_ratio_pct,
            (r) => r.alert_stock_count,
            null,
            null,
          ]}
          caption="池内方向"
          key={JSON.stringify([
            period,
            kind,
            strength,
            min,
            limit,
            m.query,
            q,
            m.filters,
            m.poolOrigin,
          ])}
          reset={reset}
          heads={[
            "方向",
            "强弱",
            "有效 / 池内",
            "上涨 / 平盘 / 下跌",
            "均幅",
            "中位数",
            "上涨占比",
            "提醒股",
            "成员",
            "板块图",
          ]}
          rows={rows}
          size={20}
          rowKey={(r) => r.topic_id}
          cells={(r) => {
            const t = monitorHeatStrength(r);
            return [
              <button
                type="button"
                className="link"
                onClick={() => m.openHeatTopic(r)}
                title="定位到监控股票"
              >
                {r.name}
              </button>,
              <span
                className={
                  "tag " + (t === "strong" ? "u" : t === "weak" ? "d" : "")
                }
              >
                {strengthText[t]}
              </span>,
              r.valid_count + " / " + r.stock_count,
              <span title={monitorHeatBreadth(r)}>
                <b className="up">{integer(r.up_count)}</b> /{" "}
                {integer(r.flat_count)} /{" "}
                <b className="dn">{integer(r.down_count)}</b>
              </span>,
              <Change value={r.mean_pct} />,
              <Change value={r.median_pct} />,
              r.up_ratio_pct == null ? "—" : num(r.up_ratio_pct) + "%",
              integer(r.alert_stock_count),
              <button
                type="button"
                className="btn small"
                onClick={() => show(r.topic_id)}
              >
                查看成员
              </button>,
              r.topic_code && m.chartAsOf ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => m.onSector(r, m.chartAsOf!)}
                >
                  板块 K 线
                </button>
              ) : (
                <span className="sub">代码待核</span>
              ),
            ];
          }}
        />
      )}
      <p className="sub">
        按监控池已知成员计算{label}，未用板块指数替代。归属截至{" "}
        {m.chartAsOf || "待核验"}，盘中和收盘观察日 {m.stockDay}。
        {result.alert_scope === "loaded_events" && "提醒股只统计已加载记录。"}
      </p>
      <div className="elastic">
        <button type="button" className="btn" onClick={reset}>
          清除分组筛选
        </button>
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            m.resetFilters();
            m.selectEventDate(m.stockDay < m.day ? m.stockDay : "");
          }}
        >
          回到监控提醒
        </button>
      </div>
      {group && (
        <Sheet
          title={group.name + " · 池内成员"}
          close={() => show("")}
          actions={
            <button
              type="button"
              className="btn"
              onClick={() => m.openHeatTopic(group)}
            >
              定位监控股票
            </button>
          }
        >
          <Note>
            {label} · {monitorHeatBreadth(group)} · 有效 {group.valid_count} /{" "}
            {group.stock_count} 只。当前归属日 {m.chartAsOf || "待核验"}。
          </Note>
          <DataRows
            caption="池内成员"
            sortRelated={(r) => monitorTopicOrder(m, r)}
            related={(r) => <MonTopics model={m} row={r} />}
            rows={group.stocks}
            rowKey={(r) => r.instrument_id}
            heads={[
              "股票",
              "采样涨幅",
              "正式收盘",
              "近 30 日",
              "年内",
              "年内涨停",
              "近 30 日涨停",
              "近一年涨停",
              "最近涨停",
              "提醒",
            ]}
            sortBy={[
              (r) => r.name,
              (r) => r.change_pct,
              (r) => r.close_change_pct,
              (r) => r.change_30d_pct,
              (r) => r.return_ytd_pct,
              (r) => r.limit_up_ytd,
              (r) => r.limit_up_30d,
              (r) => r.limit_up_1y,
              (r) => r.last_limit_up_date,
              (r) => r.today_alert_count,
            ]}
            cells={(r, _i, ordered) => [
              <MonName model={m} row={r} rows={ordered} />,
              <Change value={r.change_pct} />,
              <Change value={r.close_change_pct} />,
              <Change value={r.change_30d_pct} />,
              <Change value={r.return_ytd_pct} />,
              integer(r.limit_up_ytd),
              integer(r.limit_up_30d),
              integer(r.limit_up_1y),
              r.last_limit_up_date,
              integer(r.today_alert_count),
            ]}
          />
        </Sheet>
      )}
    </section>
  );
}
