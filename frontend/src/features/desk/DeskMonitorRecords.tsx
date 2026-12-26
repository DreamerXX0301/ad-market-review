import { relationshipKey } from "./relatedTopics";
import RelatedTags from "./RelatedTags";
import { monitorReadings } from "../monitor/monitorReadings";
import { alertCutoff } from "./stockTrendTarget";
import { StockTrendButton } from "./StockTrendButton";
import { orderRows, type TableOrder } from "./tableOrder";
import OrderHead from "./OrderHead";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { num, integer } from "../../lib/format";
import type { Row } from "../../lib/api";
import type { MonitorWorkspace as Model } from "../monitor/IntradayMonitor";
import { groupMonitorEvents } from "../monitor/monitorEventGrouping";
import { monitorType, monitorVolumePace } from "../monitor/monitorTypes";
import { Pills, usePageIndex } from "./DeskControls";
import { MonitorTools } from "./DeskMonitorTools";
import { Reading, Change, Head, Note, Pager } from "./Prototype";
export function timeAt(value: unknown) {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    Number.isFinite(new Date(value).valueOf())
    ? new Date(value).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "时刻待核验";
}
export function MonName({
  model: m,
  row: r,
  rows,
}: {
  model: Model;
  row: Row;
  rows: readonly Row[];
}) {
  const stocks = m.view === "stocks";
  const day = stocks ? m.stockDay : m.eventsDay;
  const event = stocks ? null : monitorReadings(r, day);
  const cutoff = event ? alertCutoff(day, event.first) : undefined;
  return (
    <div className="ui-kv left">
      <button
        type="button"
        className="s-name"
        disabled={!r.instrument_id || !m.chartAsOf}
        onClick={() => m.openStock(r.instrument_id, [...rows])}
      >
        <b>{r.name || r.instrument_id}</b>
        <small className="code">
          {r.code || r.instrument_id?.split(".")[0]}
        </small>
      </button>
      {day && cutoff !== null && (
        <StockTrendButton
          symbol={r.instrument_id}
          name={r.name}
          date={day}
          through={cutoff}
          alert={!stocks}
          trigger={
            event?.first && event.trigger != null
              ? {
                  at: event.first,
                  price: event.trigger,
                  title: r.title,
                  change: Number.isFinite(r.change_pct) ? r.change_pct : null,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
export function monitorTopicOrder(m: Model, r: Row) {
  const day = m.view === "stocks" ? m.stockDay : m.eventsDay;
  return relationshipKey(
    {
      instrument_id: r.instrument_id,
      current_topics: m.currentMonitorTopics(r, m.chartAsOf),
      current_topics_observed_date: r.topic_date,
      previous_limit_reason: r.previous_limit_reason,
    },
    m.chartAsOf || day,
    "current",
    day,
  );
}
export function MonTopics({ model: m, row: r }: { model: Model; row: Row }) {
  const topics = m.currentMonitorTopics(r, m.chartAsOf);
  const historyDay = m.view === "stocks" ? m.stockDay : m.eventsDay;
  return (
    <RelatedTags
      row={{
        instrument_id: r.instrument_id,
        current_topics: topics,
        current_topics_observed_date: r.topic_date,
      }}
      date={m.chartAsOf || historyDay}
      scope="current"
      compact
      limit={2}
      history={r.previous_limit_reason}
      historyDay={historyDay}
    />
  );
}
function EventEvidence({
  row: r,
  model: m,
  items,
  rows,
}: {
  row: Row;
  model: Model;
  items: Row[];
  rows: Row[];
}) {
  const topics = m.currentMonitorTopics(r, m.chartAsOf);
  const unread = items.filter((a) => a.unread === true);
  const read = (list: Row[]) => void m.markRead(list);
  const closed = r.close?.date === m.eventsDay ? r.close : null;
  const values = monitorReadings(r, m.eventsDay);
  const today =
    r.today_quote_source === "archived_final_sample" ? "末档采样" : "最近采样";
  return (
    <div className="report-chunk">
      {r.metrics_date && r.metrics_date !== m.eventsDay && (
        <small className="sub">
          触发与收盘按 {m.eventsDay} 留档。近 30 日、年内及涨停统计是{" "}
          {r.metrics_date} 的当前指标，只作对照。
        </small>
      )}
      <Reading
        items={[
          [
            "触发报价",
            num(values.trigger),
            <Change value={values.trigger != null ? r.change_pct : null} />,
          ],
          [today, num(values.price), <Change value={values.change} />],
          [
            "正式收盘",
            num(closed?.price),
            <Change value={closed?.change_pct} />,
          ],
          ["近 30 日", <Change value={r.change_30d_pct} />],
          ["年内涨幅", <Change value={r.return_ytd_pct} />],
          [
            "年内涨停",
            integer(r.limit_up_ytd),
            r.limit_up_ytd_complete === false ? "覆盖待核验" : null,
          ],
        ]}
      />
      <div className="ui-links">
        <span>
          {m.monitorTime(values.received)} ·{" "}
          {r.today_quote_reason ||
            (values.received ? "采样时刻，成交时间未知" : "采样时刻待核验")}
        </span>
        <span>
          {(r.monitor_origins || [])
            .map((k: string) => m.eventOriginLabels[k] || "来源待核验")
            .join("、") || "来源待核验"}
        </span>
        {topics.slice(0, 3).map((t) => (
          <span key={t.topic_id} className="tag">
            {t.name}
          </span>
        ))}
      </div>
      {items.map((e) => (
        <div key={e.event_id} className="read-key">
          <div className="ui-kv left">
            <b>
              {e.title || monitorType("event", e.type).label} ·{" "}
              {num(e.latest_price)} <Change value={e.change_pct} />
            </b>
            <small>
              首次 {timeAt(e.first_seen_at_ms)} · 最新{" "}
              {timeAt(e.last_seen_at_ms)} ·{" "}
              {e.phase === "holding" ? "再次采样仍满足" : "首次观察"}{" "}
              {e.setup_label} {monitorVolumePace(e.volume_pace)}
            </small>
            {e.signal_status_reason && <small>{e.signal_status_reason}</small>}
          </div>
          <div className="elastic">
            {m.historicalEvents ? (
              <span className="tag">留档</span>
            ) : e.unread ? (
              <button
                type="button"
                className="btn small"
                disabled={!!m.busy}
                onClick={() => read([e])}
              >
                标已读
              </button>
            ) : (
              <span className="tag">已读</span>
            )}
            <button
              type="button"
              className="btn small"
              onClick={() => m.setDetail({ kind: "evidence", row: e })}
            >
              查看依据
            </button>
          </div>
        </div>
      ))}
      <div className="elastic">
        <button
          type="button"
          className="btn small"
          onClick={() => m.setDetail({ kind: "topics", row: r })}
        >
          行业与概念
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => m.setDetail({ kind: "metrics", row: r })}
        >
          收益与涨停统计
        </button>
        <button
          type="button"
          className="btn small"
          disabled={!m.chartAsOf}
          onClick={() => m.openStock(r.instrument_id, rows)}
        >
          查看日 K
        </button>
        {!m.historicalEvents && unread.length > 0 && items.length > 1 && (
          <button
            type="button"
            className="btn small"
            disabled={!!m.busy}
            onClick={() => read(unread)}
          >
            本组标已读
          </button>
        )}
      </div>
    </div>
  );
}
const readings = [
  ["trigger", "触发价"],
  ["price", "最新价"],
  ["change", "本档涨幅"],
  ["move", "较触发"],
  ["first", "触发时间"],
  ["received", "采样时间"],
] as const;
function Records({ model: m, scope }: { model: Model; scope: string }) {
  const groups = useMemo(
    () => groupMonitorEvents(m.visibleEvents),
    [m.visibleEvents],
  );
  const one = m.eventDisplay === "events";
  const [order, sort] = useState<TableOrder>();
  const ordered = useMemo(() => {
    const source: Row[] = one ? m.visibleEvents : groups;
    const projected = source.map((row) => ({
      row,
      values: monitorReadings(row, m.eventsDay),
    }));
    if (!order) return projected;
    const field = readings[order.column]?.[0];
    return orderRows(
      projected,
      ({ row, values }) => {
        if (field) return values[field];
        if (order.column === readings.length)
          return row.name || row.instrument_id;
        if (order.column === readings.length + 1)
          return monitorTopicOrder(m, row);
        const alerts: Row[] = one ? [row] : row.events;
        return alerts
          .map((e) => e.title || monitorType("event", e.type).label)
          .join(" ");
      },
      order.direction,
    );
  }, [
    one,
    m.visibleEvents,
    groups,
    m.eventsDay,
    m.view,
    m.chartAsOf,
    m.stockDay,
    order,
  ]);
  const rows = useMemo(() => ordered.map((r) => r.row), [ordered]);
  const byGroup = useState<Set<string>>(() => new Set());
  const byEvent = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = one ? byEvent : byGroup;
  const keyFor = (row: Row): string => (one ? row.event_id : row.instrument_id);
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const ids = new Set(prev);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return ids;
    });
  const size = one ? 10 : 20;
  const { page, pages, offset, change } = usePageIndex(
    scope + order?.column + order?.direction,
    rows.length,
    size,
  );
  const target = m.rowJump?.instrumentId;
  const at = target ? rows.findIndex((r) => r.instrument_id === target) : -1;
  const targetKey = at >= 0 ? keyFor(rows[at]) : undefined;
  const table = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!target || at < 0) return;
    const selectedPage = Math.floor(at / size);
    if (selectedPage !== page) {
      change(selectedPage);
      return;
    }
    if (targetKey) setExpanded((prev) => new Set([...prev, targetKey]));
    const timer = requestAnimationFrame(() => {
      const row = table.current?.querySelector<HTMLElement>(
        "[data-mon-at='" + at + "']",
      );
      if (row) {
        row.scrollIntoView({ block: "center" });
        row
          .querySelector<HTMLElement>("button[aria-expanded], .s-name")
          ?.focus({ preventScroll: true });
        m.setRowJump(undefined);
      }
    });
    return () => cancelAnimationFrame(timer);
  }, [at, target, targetKey, page, one, size, m.setRowJump]);
  return (
    <div ref={table}>
      <div className="spread wrap padx pb">
        <b>
          匹配 {groups.length} 只 · {m.visibleEvents.length} 条
        </b>
        {!!rows.length && (
          <div className="elastic">
            <button
              type="button"
              className="link"
              onClick={() => setExpanded(new Set(rows.map(keyFor)))}
            >
              全部展开
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setExpanded(new Set())}
            >
              全部收起
            </button>
          </div>
        )}
      </div>
      {!rows.length ? (
        <div className="empty">
          <h3>{m.emptyEventTitle}</h3>
          <p>{m.emptyEventDescription}</p>
          {m.dayHasEvents && m.resetFilterAction}
        </div>
      ) : (
        <table
          className="mon-records-table"
          aria-label={one ? "逐条提醒记录" : "按股票汇总提醒"}
        >
          <thead>
            <tr className="read-grid mon-record-head">
              {["股票", "行业 / 题材 · " + (m.chartAsOf || "当前"), "提醒"].map(
                (label, i) => (
                  <OrderHead
                    key={i}
                    column={readings.length + i}
                    label={label}
                    order={order}
                    sort={sort}
                  />
                ),
              )}
              {readings.map(([key, label], i) => (
                <OrderHead
                  key={key}
                  column={i}
                  label={label}
                  order={order}
                  sort={sort}
                />
              ))}
              <th scope="col">依据</th>
            </tr>
          </thead>
          {rows.slice(offset, offset + size).map((r, i) => {
            const id = keyFor(r),
              show = expanded.has(id),
              items: Row[] = one ? [r] : r.events;
            const unread = items.some((e) => e.unread === true),
              faded = items.some((e) => e.signal_status === "faded"),
              weak = items.some((e) => e.signal_status === "weak");
            const label = one
              ? show
                ? "收起明细"
                : "展开明细"
              : (show ? "收起 " : "展开 ") + items.length + " 条";
            const v = ordered[offset + i].values;
            return (
              <tbody
                key={id}
                data-mon-at={offset + i}
                className={"read-card" + (show ? " active" : "")}
              >
                <tr
                  className="read-grid"
                  onClick={(e) => {
                    if (
                      !(e.target as Element).closest("button,a,summary") &&
                      !window.getSelection()?.toString()
                    )
                      toggle(id);
                  }}
                >
                  <td className="mon-name">
                    <MonName row={r} model={m} rows={rows} />
                  </td>
                  <td className="mon-related">
                    <MonTopics row={r} model={m} />
                  </td>
                  <td className="elastic mon-signals">
                    {items.map((e) => {
                      const t = monitorType("event", e.type);
                      return (
                        <span
                          className={
                            "tag " +
                            (t.tone === "up"
                              ? "u"
                              : t.tone === "down"
                                ? "d"
                                : t.tone === "warn"
                                  ? "amber"
                                  : "")
                          }
                          key={e.event_id}
                        >
                          {e.title || t.label}
                        </span>
                      );
                    })}
                    {faded && <span className="tag amber">已回落</span>}
                    {weak && <span className="tag d">走弱</span>}
                  </td>
                  <td className="mon-number mon-trigger">
                    <small>触发价</small>
                    <span>{num(v.trigger)}</span>
                  </td>
                  <td className="mon-number mon-price">
                    <small>最新价</small>
                    <b>{num(v.price)}</b>
                  </td>
                  <td className="mon-number mon-change">
                    <small>本档涨幅</small>
                    <Change value={v.change} />
                  </td>
                  <td className="mon-number mon-move">
                    <small>较触发</small>
                    <Change value={v.move} />
                  </td>
                  <td className="mon-number mon-first">
                    <small>触发时间</small>
                    <span>{v.first ? timeAt(v.first) : "—"}</span>
                    <span
                      className={
                        "tag" + (!m.historicalEvents && unread ? " amber" : "")
                      }
                    >
                      {m.historicalEvents ? "留档" : unread ? "未读" : "已读"}
                    </span>
                  </td>
                  <td
                    className="mon-number mon-received"
                    title={
                      r.today_quote_reason ||
                      "上海时间 · 采样接收时刻，逐股成交时刻未知"
                    }
                  >
                    <small>采样时间</small>
                    <span>{v.received ? timeAt(v.received) : "—"}</span>
                    <span className="meta">
                      {v.received
                        ? r.today_quote_source === "archived_final_sample"
                          ? "末档"
                          : "采样"
                        : "待核"}
                    </span>
                  </td>
                  <td className={"mon-expand" + (one ? " individual" : "")}>
                    {one && (
                      <button
                        type="button"
                        className="btn small"
                        aria-label="提醒依据"
                        title="提醒依据"
                        onClick={() =>
                          m.setDetail({ kind: "evidence", row: r })
                        }
                      >
                        依据
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      aria-expanded={show}
                      aria-label={label + " " + r.name}
                      title={label}
                      onClick={() => toggle(id)}
                    >
                      {one ? <span>{label}</span> : label}
                      {show ? (
                        <ChevronUp size={15} />
                      ) : (
                        <ChevronDown size={15} />
                      )}
                    </button>
                  </td>
                </tr>
                {show && (
                  <tr className="mon-expanded">
                    <td colSpan={10}>
                      <EventEvidence
                        model={m}
                        row={r}
                        items={items}
                        rows={rows}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            );
          })}
        </table>
      )}
      {pages > 1 && (
        <div className="table-more">
          <span>
            每页 {size} {one ? "条" : "只"}
          </span>
          <Pager
            page={page}
            total={pages}
            onChange={(v) => {
              change(v);
              table.current?.scrollIntoView({ block: "start" });
            }}
          />
        </div>
      )}
    </div>
  );
}
export default function MonitorRecords({ model: m }: { model: Model }) {
  const scope = JSON.stringify([
    m.eventsDay,
    m.eventType,
    m.eventOrigin,
    m.readFilter,
    m.phase,
    m.setupStage,
    m.eventDisplay,
    m.query,
    m.filters,
  ]);
  return (
    <section className="card ui-mon-records">
      <Head
        title="提醒记录"
        side={
          <span className="tag">
            {m.eventsReady ? integer(m.events.data?.total) + " 条" : "待核验"}
          </span>
        }
      >
        <Pills
          label="记录展示"
          items={[
            ["stocks", "按股票汇总"],
            ["events", "逐条记录"],
          ]}
          value={m.eventDisplay}
          change={m.setEventDisplay}
        />
      </Head>
      <div className="padx stack pb">
        <MonitorTools model={m} />
        <div className="local-help">
          <span>
            {m.eventsDay || "日期待核验"} ·{" "}
            {m.historicalEvents ? "历史留档只读" : "当日提醒"} · 盘中监控
            {m.settings?.enabled ? "已启用" : "未启用"}
            。查看或刷新不会发起采集。
            {m.historicalEvents && " 采样与正式收盘分列。"}
            {m.events.data?.chart_as_of &&
              m.events.data.chart_as_of !== m.eventsDay &&
              " 指标筛选采用已发布日 " +
                m.events.data.chart_as_of +
                "，与留档日分开。"}{" "}
          </span>
        </div>
      </div>
      <p className="mon-reading-note">
        最新价和本档涨幅取所选日最后可核验的监控采样，采样时间为接收时刻。
        {m.eventDisplay === "stocks" &&
          "同股按最近一条匹配提醒计算较触发变化。"}
      </p>
      {m.events.error ? (
        <ErrorBox message={m.events.error} retry={m.events.reload} />
      ) : m.eventsReady ? (
        <Records key={m.eventsDay} model={m} scope={scope} />
      ) : m.events.loading ? (
        <Loading />
      ) : (
        <Note warm>
          全天留档的日期、筛选范围或数量尚未核对完整，请刷新记录。
        </Note>
      )}
    </section>
  );
}
