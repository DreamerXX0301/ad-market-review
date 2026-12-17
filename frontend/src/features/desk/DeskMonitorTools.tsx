/** 24-rest. Retained dates, source selection and guarded writes stay in the monitor controller. */
import { useState, type ReactNode } from "react";
import { ChevronRight, RefreshCw, SlidersHorizontal } from "lucide-react";

import DatePicker from "../../components/DatePicker";
import type { Row } from "../../lib/api";
import { integer } from "../../lib/format";
import type {
  MonitorWorkspace as Model,
  MonitorListFilters,
} from "../monitor/IntradayMonitor";
import {
  MONITOR_SETUPS,
  MONITOR_SIGNAL_FILTERS,
  monitorTypeOptions,
} from "../monitor/monitorTypes";
import MonitorTopicSearch from "../monitor/MonitorTopicSearch";
import MonitorEventTopicSummary from "../monitor/MonitorEventTopicSummary";
import { openDeskBell } from "./DeskSession";
import { Field, Sheet } from "./DeskControls";
import { FindInput, Note } from "./Prototype";
type Props = { model: Model };
function FilterSheet({ model: m, close }: Props & { close: () => void }) {
  const { filters: f, topicSuggestions, filterChoices } = m;
  const set = (patch: Partial<MonitorListFilters>) =>
    m.setFilters({ ...filterChoices, ...patch });
  const date = f.metric === "last_limit_up_date";
  const bound = (k: "min" | "max", label: string) => (
    <div className="ui-field">
      {label}
      {date ? (
        <DatePicker
          compact
          title={"最近涨停" + label}
          value={f[k]}
          onChange={(v) => set({ [k]: v })}
          disabled={f.unknown === "only"}
          ariaLabel={"最近涨停" + label}
        />
      ) : (
        <input
          type="number"
          className="input"
          aria-label={label}
          step="any"
          value={f[k]}
          disabled={f.unknown === "only"}
          onChange={(e) => set({ [k]: e.target.value })}
        />
      )}
    </div>
  );
  const events = m.view === "events";
  const stocks = m.view === "stocks";
  const origins = m.eventsReady ? m.events.data?.origin_counts : null;
  return (
    <Sheet
      title={stocks ? "指标与行业概念" : "板型、指标与来源"}
      close={close}
      back="查看匹配"
      actions={
        <button
          type="button"
          className="btn"
          onClick={() => {
            m.resetFilters();
            close();
          }}
        >
          重置并返回
        </button>
      }
    >
      <div className="clean-fields small">
        {!stocks && (
          <Field
            label="上市板别"
            value={f.board}
            change={(board) => set({ board })}
            items={[
              ["all", "全部板型"],
              ...Object.entries(m.boardLabels),
              ["unknown", "板型待核验"],
            ]}
          />
        )}
        <Field
          label="指标"
          value={f.metric}
          change={(metric) => set({ metric, min: "", max: "" })}
          items={Object.entries(m.metricLabels)}
        />
        {bound("min", date ? "起始日" : "最小值")}
        {bound("max", date ? "截止日" : "最大值")}
        <Field
          label="缺值处理"
          value={f.unknown}
          change={(unknown) => set({ unknown })}
          items={[
            ["range", "按区间（未设则不限）"],
            ["include", "区间内及未知"],
            ["only", "只看未知"],
          ]}
        />
      </div>
      {m.filterIssue && <Note warm>{m.filterIssue}</Note>}
      <div className="clean-fields">
        {events && (
          <>
            <Field
              label="监控来源"
              value={m.eventOrigin}
              change={m.setEventOrigin}
              items={[
                ["all", "全部来源"],
                ...Object.entries(m.eventOriginLabels).map(
                  ([k, v]) => [k, v + " · " + integer(origins?.[k])] as const,
                ),
              ]}
            />
            <Field
              label="采样阶段"
              value={m.phase}
              change={m.setPhase}
              items={[
                ["all", "全部阶段"],
                ["observed", "首次观察"],
                ["holding", "再次采样仍满足"],
              ]}
            />
            <Field
              label="战术形态"
              value={m.setupStage}
              change={m.setSetupStage}
              items={[
                ["all", "全部形态"],
                ...MONITOR_SETUPS.map((t) => [t.key, t.label] as const),
              ]}
            />
          </>
        )}
        <MonitorTopicSearch
          value={f.topicQuery}
          topics={topicSuggestions}
          countHint="按当前筛选结果去重统计，归属与行情日期分别核验。"
          onQueryChange={(topicQuery) =>
            set({
              topicQuery,
              topicId: "",
              topicName: "",
              topicScope: events ? f.topicScope : [],
            })
          }
          onChoose={(t) =>
            set({
              topicQuery: t.name,
              topicName: t.name,
              topicId: t.topic_id,
              topicScope: events ? f.topicScope : [],
            })
          }
        />
      </div>
      <Note>
        {events
          ? "监控来源按首次触发时冻结的名单统计，一条提醒可以属于多个来源。"
          : "行业与概念按名单当前归属核验。"}{" "}
        涨幅单位为百分比，正式收盘与盘中采样分别读取。
      </Note>
    </Sheet>
  );
}
function EventFields({ model: m }: Props) {
  const data = m.eventsReady ? m.events.data : null;
  const options = [
    ["all", "全天留档 · " + integer(data?.total)] as const,
    ...MONITOR_SIGNAL_FILTERS.map(
      (t) =>
        [
          t.key,
          t.label + " · " + integer(data?.signal_counts?.[t.key]),
        ] as const,
    ),
    ...monitorTypeOptions("event", []).map(
      (t) =>
        [
          t.key,
          t.label +
            " · " +
            integer((data?.origin_type_counts || data?.type_counts)?.[t.key]),
        ] as const,
    ),
  ];
  return (
    <div className="clean-fields">
      <div className="ui-field">
        <div className="spread">
          提醒日期
          <button
            type="button"
            className="link"
            onClick={() => m.selectEventDate("")}
          >
            {m.selectedEventDate
              ? "跟随默认"
              : "默认 · " + (m.defaultEventsDay || "—")}
          </button>
        </div>
        <DatePicker
          compact
          value={m.eventsDay}
          max={m.day}
          onChange={m.selectEventDate}
          ariaLabel="提醒日期"
          title="选择提醒日期"
          shortcut={m.day ? { label: "今天", date: m.day } : undefined}
          help={
            "保留最近 " +
            (m.data?.retention?.events_sessions ?? "—") +
            " 个交易日，历史触发只读。"
          }
        />
      </div>
      <div className="ui-field">
        名称、代码、拼音或依据
        <FindInput label="搜索提醒" value={m.query} change={m.editStockQuery} />
      </div>
      <Field
        label="提醒类型"
        value={m.eventType}
        change={m.setEventType}
        items={options}
      />
      <Field
        label="阅读状态"
        value={m.readFilter}
        change={m.setReadFilter}
        items={[
          ["all", "全部"],
          ["unread", "只看未读"],
          ["read", "只看已读"],
        ]}
      />
    </div>
  );
}
export function MonitorTools({
  model: m,
  children,
}: Props & { children?: ReactNode }) {
  const [panel, set] = useState("");
  const { filters: f, view } = m,
    events = view === "events",
    stocks = view === "stocks";
  const limited =
    f.min ||
    f.max ||
    f.unknown !== "range" ||
    f.topicQuery ||
    f.topicId ||
    (events &&
      (m.phase !== "all" || m.eventOrigin !== "all" || m.setupStage !== "all"));
  const count = events ? m.visibleEvents.length : m.visibleStocks.length;
  const release = () =>
    m.setFilters({
      ...m.filterChoices,
      topicId: "",
      topicQuery: "",
      topicName: "",
      topicScope: [],
    });
  const close = () => set("");
  const filterButton = (
    <button type="button" className="btn small" onClick={() => set("filters")}>
      <SlidersHorizontal size={14} />
      {stocks ? "指标与行业概念" : "板型与指标"}
      {limited && " · 已限定"}
    </button>
  );
  return (
    <>
      {events && <EventFields model={m} />}
      <div className="spread wrap">
        <div className={stocks ? "elastic mon-roster-tools" : "elastic"}>
          {!events && (
            <FindInput
              label="筛选监控股票"
              value={m.query}
              change={m.editStockQuery}
              placeholder="名称、代码或拼音"
            />
          )}
          {!stocks && filterButton}
          {!events && (
            <Field
              short
              label="监控板别"
              value={f.board}
              change={(board) => m.setFilters({ ...m.filterChoices, board })}
              items={[
                ["all", "全部板型"],
                ...Object.entries(m.boardLabels),
                ["unknown", "板型待核验"],
              ]}
            />
          )}
          {!events && (
            <Field
              short
              label="名单来源"
              value={m.poolOrigin}
              change={m.setPoolOrigin}
              items={[
                ["all", "全部来源"],
                ...Object.entries(m.eventOriginLabels).filter(
                  ([k]) => k !== "unknown",
                ),
              ]}
            />
          )}
          {children}
          {stocks && filterButton}
          {(events || stocks) && (
            <button
              type="button"
              className="btn small"
              onClick={() => set("topics")}
            >
              行业概念速览
              <ChevronRight size={14} />
            </button>
          )}
          <button type="button" className="link" onClick={m.resetFilters}>
            重置
          </button>
        </div>
        {!stocks && (
          <div className="elastic">
            {events && !m.historicalEvents && (
              <button
                className="btn small gold"
                type="button"
                disabled={
                  !!m.busy ||
                  !m.active ||
                  !m.eventsReady ||
                  !m.visibleUnreadCount
                }
                title="含其他分页的当前筛选全部未读"
                onClick={() => void m.markRead()}
              >
                当前结果标已读 · {m.visibleUnreadCount}
              </button>
            )}
            <button
              type="button"
              className="btn small"
              disabled={m.overview.loading || m.events.loading}
              onClick={m.refresh}
            >
              <RefreshCw size={14} />
              刷新记录
            </button>
          </div>
        )}
      </div>
      {(limited || (events && f.board !== "all")) && (
        <div className="ui-links">
          {!stocks &&
            f.board !== "all" &&
            (m.boardLabels[f.board] || "板型待核验")}
          {events &&
            m.eventOrigin !== "all" &&
            m.eventOriginLabels[m.eventOrigin]}
          {events &&
            m.phase !== "all" &&
            (m.phase === "observed" ? "首次观察" : "再次采样仍满足")}
          {events && MONITOR_SETUPS.find((t) => t.key === m.setupStage)?.label}
          {(f.min || f.max || f.unknown !== "range") && (
            <span>
              {m.metricLabels[f.metric]} ·{" "}
              {f.unknown === "only"
                ? "只看未知"
                : (f.min || "不限") +
                  " 至 " +
                  (f.max || "不限") +
                  (f.unknown === "include" ? "，含未知" : "")}
            </span>
          )}
          {(f.topicId || f.topicQuery) && (
            <>
              <span>
                限定分组 ·{" "}
                {[
                  ...(f.topicScope || []).map((t) => t.name),
                  f.topicName || f.topicQuery,
                ].join("、")}
              </span>
              <button type="button" className="link" onClick={release}>
                解除分组
              </button>
            </>
          )}
        </div>
      )}
      {m.filterIssue && <Note warm>{m.filterIssue}</Note>}
      {panel === "filters" && <FilterSheet model={m} close={close} />}
      {panel === "topics" && (
        <Sheet title="行业概念速览" close={close}>
          <Note>
            各分组按当前筛选去重后计算平均涨幅。展开分组可定位
            {events ? "提醒" : "监控股票"}，行情依据日 {m.chartAsOf || "待核验"}
            。
          </Note>
          {count ? (
            <MonitorEventTopicSummary
              opened
              rows={events ? m.visibleEvents : m.visibleStocks}
              topicDate={m.chartAsOf}
              selectedTopicId={f.topicId || undefined}
              stock={!events}
              onLocate={(instrumentId) => {
                m.setRowJump({ instrumentId });
                close();
              }}
            />
          ) : (
            <Note>没有可核验的匹配股票。</Note>
          )}
        </Sheet>
      )}
    </>
  );
}
