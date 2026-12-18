import OrderHead from "./OrderHead";
import { keyAt, orderLabel, type Key, type Priority } from "./trackData";
import { createSectorReadingRef } from "./sectorTableReadings";
import type { SortDirection } from "./tableOrder";
import RelatedTags from "./RelatedTags";
import { Fragment, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Settings2, Trash2 } from "lucide-react";
import { api, list, useApi, type Row } from "../../lib/api";
import {
  dateTime,
  integer,
  num,
  statusText,
  textValue,
} from "../../lib/format";
import { visibleIndicatorData } from "../../lib/indicatorVisibility";
import { ErrorBox, Loading } from "../../components/UI";
import { HotBrowseBadge } from "../../components/HotBrowseFilter";
import RuleEvidence from "../strategies/RuleEvidence";
import { summarizeChecks } from "../strategies/Conditions";
import { trackingPriceContext } from "../tracking/trackingPricePresentation";
import { sectorKindLabel } from "../sector/sectorPresentation";
import SectorEvidence from "../sector/SectorEvidence";
import WatchlistButton from "../watchlist/WatchlistButton";
import {
  Change,
  DataRows,
  Head,
  Metrics,
  Note,
  Pager,
  Reading,
} from "./Prototype";
import { Sheet, usePageIndex } from "./DeskControls";
import { stock, type TrackingModel } from "./DeskTrackingTools";
import type { View } from "./trackData";

function Asset({
  row: r,
  open,
  chartDay,
}: {
  row: Row;
  open: () => void;
  chartDay?: string;
}) {
  return (
    <button
      className="s-name"
      type="button"
      title={
        chartDay === undefined
          ? undefined
          : chartDay
            ? "查看板块K线 · " + chartDay
            : "板块来源代码或观察日待核验"
      }
      disabled={chartDay === ""}
      onClick={open}
    >
      <b>{r.name || r.topic_code || r.instrument_id}</b>
      <small className="code">
        {r.code || r.topic_code || r.instrument_id}
      </small>
    </button>
  );
}
function Strip({ children }: { children: ReactNode }) {
  return <div className="ui-kv left">{children}</div>;
}
function Tags({ row: r }: { row: Row }) {
  const tags: Row[] = r.current_topics || [];
  return (
    <>
      <div className="elastic">
        {tags.map((t) => (
          <span key={t.topic_id} className="tag">
            {t.name || t.topic_id}
          </span>
        ))}
        {!tags.length && (
          <span className="sub">
            {r.current_topics === undefined ? "归属待核" : "当前无已确认归属"}
          </span>
        )}
        {r._topic_filter_state === "unknown" && (
          <span className="tag amber">分类待核</span>
        )}
        <HotBrowseBadge row={r} />
      </div>
      <p className="sub">
        有效归属日 {r.current_topics_observed_date || "待核验"}
        ，只用于当前浏览筛选。
      </p>
    </>
  );
}
function marker(row: Row) {
  const kind = row.tracking_substate || row.ended_in_tracking_substate;
  return kind === "level_watch"
    ? "破位观察"
    : kind === "resistance_watch"
      ? "压力震荡"
      : "";
}
function PriceBand({ row: r }: { row: Row }) {
  const watch = r.silent_watch;
  return (
    <>
      {marker(r) && (
        <Note warm>
          {r.ended_in_tracking_substate ? "结束时仍处" : "当前"}
          {marker(r)}
          {watch && (
            <>
              {" "}
              · {watch.trigger_date} 触发，收盘 {num(watch.trigger_close)} ·
              冻结区间 {num(watch.zone?.lower)} 至 {num(watch.zone?.upper)} ·
              锚点 {watch.zone?.anchor_date || "—"} · 剩余{" "}
              {watch.remaining_sessions ?? "—"} 个交易日
            </>
          )}
        </Note>
      )}
      {r.level_unknown_reason && (
        <Note warm>
          {r.level_unknown_date} 价区待核 · {r.level_unknown_reason}
        </Note>
      )}
    </>
  );
}
function EventText({
  e,
  sector,
  model: m,
  highlight = false,
}: {
  e: Row;
  sector: boolean;
  model: TrackingModel;
  highlight?: boolean;
}) {
  const v = e.evidence || {},
    metrics = sector ? v.metrics_by_period?.D : v.metrics;
  return (
    <>
      {(v.reason || v.comparison_reason || v.ended_in_tracking_substate) && (
        <Note warm>
          {v.reason || v.comparison_reason || "结束时仍处" + marker(v)}
        </Note>
      )}
      {metrics && !highlight && (
        <Reading
          items={[
            [sector ? "当日点位" : "当日原始收盘", num(metrics.close)],
            ["当日涨幅", <Change value={metrics.change_pct} />],
            ["量能倍数", num(metrics.volume_ratio)],
            ["已过交易日", integer(e.trading_age)],
          ]}
        />
      )}
      {(["alerts", "exits"] as const).map((k) =>
        v[k]?.checks?.length ? (
          <div key={k} className="report-chunk">
            <h3>
              {k === "alerts" ? "提醒" : "提前结束"} ·{" "}
              {v[k].result === true
                ? "满足"
                : v[k].result === false
                  ? "未满足"
                  : "待核验"}
            </h3>
            {stock(m) ? (
              <RuleEvidence value={v[k]} expanded />
            ) : (
              <SectorEvidence
                checks={v[k]}
                fields={list(m.fields.data)}
                expanded
              />
            )}
          </div>
        ) : null,
      )}
      {!e.evidence ? (
        <Note>该事件未留存可读取的判断依据。</Note>
      ) : (
        <details className="sheetfold">
          <summary>
            <span>原始判断依据</span>
            <span className="meta">{e.business_date}</span>
          </summary>
          <div className="inside">
            <pre className="material-json">
              {JSON.stringify(visibleIndicatorData(e.evidence), null, 2)}
            </pre>
          </div>
        </details>
      )}
    </>
  );
}
function EventRow({
  model: m,
  event: e,
}: {
  model: TrackingModel;
  event: Row;
}) {
  const [expanded, set] = useState(false);
  return (
    <details
      className="sheetfold"
      onToggle={(ev) => set(ev.currentTarget.open)}
    >
      <summary>
        <span>
          {e.business_date} ·{" "}
          {statusText[e.event_code || e.event_type] ||
            e.event_code ||
            e.event_type}
        </span>
        <span className="meta">
          {statusText[e.outcome] || e.outcome || "查看依据"}{" "}
          <ChevronDown size={14} />
        </span>
      </summary>
      <div className="inside">
        {expanded && <EventText e={e} sector={!stock(m)} model={m} />}
      </div>
    </details>
  );
}
function FactSheet({
  model: m,
  row: r,
  close,
}: {
  model: TrackingModel;
  row: Row;
  close: () => void;
}) {
  const sector = !stock(m);
  const query = useApi<Row>(
    (sector ? "/sector-tracking-rounds/" : "/tracking-rounds/") +
      encodeURIComponent(r.round_id),
  );
  const d = query.data?.round_id === r.round_id ? query.data : null;
  const price = trackingPriceContext(d || r);
  const events: Row[] = d?.events || [];
  const matched = r.event_id
    ? events.find((e) => e.event_id === r.event_id)
    : null;
  const [count, more] = useState(12);
  return (
    <Sheet
      title={
        (r.name || "跟踪") + " · " + (r.event_id ? "触发依据" : "轮次与事件")
      }
      close={close}
      classes="ui-track"
    >
      <div className="spread wrap">
        <b>
          {r.strategy_name}{" "}
          {d?.entry_strategy_version
            ? "· 入池 V" + d.entry_strategy_version
            : ""}
        </b>
        <span className="tag">{r.topic_code || r.instrument_id}</span>
      </div>
      {r.event_id && (
        <section className="card">
          <Head
            title={r.business_date + " 触发提醒"}
            side={
              <span className="tag amber">{dateTime(r.recorded_at_ms)}</span>
            }
          />
          <div className="stack padx pb">
            <Metrics
              rows={[
                ["触发日", r.business_date],
                [
                  sector ? "触发日点位" : "当日收盘",
                  num(sector ? r.latest_price : r.observed_close),
                ],
                [
                  "触发日涨幅",
                  <Change value={r.today_change_pct} />,
                  "较前一市场交易日",
                ],
                ["跟踪交易日数", integer(r.trading_age)],
              ]}
            />
            <EventText e={matched || r} sector={sector} model={m} highlight />
          </div>
        </section>
      )}
      {query.error ? (
        <ErrorBox message={query.error} retry={query.reload} />
      ) : !d ? (
        <Loading />
      ) : (
        <>
          <section className="card">
            <Head
              title={sector ? "冻结入池点位" : "冻结事件日"}
              side={<span className="sub">{d.entry_business_date}</span>}
            />
            <div className="padx pb stack">
              <Metrics
                rows={[
                  [sector ? "入池点位" : "事件日收盘", num(d.entry_price)],
                  [
                    sector ? "当日最高点" : "事件日最高价",
                    num(d.entry_high),
                    d.entry_high_reason,
                  ],
                  [
                    sector ? "当日最低点" : "事件日最低价",
                    num(d.entry_low),
                    d.entry_low_reason,
                  ],
                  [
                    sector ? "入池周期" : "事件口径",
                    sector
                      ? (
                          { D: "日线", W: "完整周", M: "完整月" } as Record<
                            string,
                            string
                          >
                        )[d.entry_period] || "—"
                      : "未复权日线",
                    "入池当日为第 0 日",
                  ],
                ]}
              />
              <Reading
                items={[
                  [
                    d.end_business_date ? "结束日" : "轮次观察日",
                    d.valuation_date || "待核验",
                  ],
                  [sector ? "指数点位" : "原始收盘", num(d.latest_price)],
                  [price.label, <Change value={price.change} />],
                  ["剩余交易日", integer(d.remaining_sessions)],
                ]}
              />
              {price.forward && (
                <Note warm={price.reference == null}>
                  前复权参照价 {num(price.reference)} · 锚点{" "}
                  {price.anchor || "待核验"}。{price.reason}
                </Note>
              )}
              {!price.forward && d.comparison_reason && (
                <Note warm>{d.comparison_reason}</Note>
              )}
              {d.end_business_date && (
                <Note>
                  {statusText[d.status] || d.status} ·{" "}
                  {d.end_reason || "结束原因待核验"}
                </Note>
              )}
              <PriceBand row={d} />
              {!sector && (
                <>
                  <small className="sub">
                    入池归属快照 ·{" "}
                    {d.topics_snapshot_date || d.entry_business_date}
                  </small>
                  <p>
                    {textValue(
                      d.topics_snapshot ?? d.entry_basis?.entry_topics,
                    ) || "待核验"}
                  </p>
                  <Tags row={r} />
                </>
              )}
              {d.entry_zone_observations?.map((note: Row) => (
                <div className="report-chunk" key={note.key}>
                  <h3>{note.label}</h3>
                  <p>{note.observe}</p>
                  <small>确认 · {note.confirm}</small>
                  <small>失效 · {note.invalidate}</small>
                </div>
              ))}
              {d.entry_basis?.entry_checks && !sector && (
                <RuleEvidence value={d.entry_basis.entry_checks} />
              )}
              {sector && (
                <details className="sheetfold">
                  <summary>入池指数、行情来源与覆盖</summary>
                  <div className="inside">
                    <pre className="material-json">
                      {JSON.stringify(
                        visibleIndicatorData({
                          entry: d.entry_basis,
                          coverage: d.coverage,
                          source: d.entry_cache_refs,
                        }),
                        null,
                        2,
                      )}
                    </pre>
                  </div>
                </details>
              )}
            </div>
          </section>
          <div className="spread">
            <h3>轮次事件</h3>
            <small className="sub">{events.length} 条 · 从近到远</small>
          </div>
          {events
            .slice(-count)
            .reverse()
            .map((e) => (
              <EventRow key={e.event_id} event={e} model={m} />
            ))}
          {events.length > count && (
            <button
              className="btn"
              type="button"
              onClick={() => more((x) => x + 12)}
            >
              更早事件
            </button>
          )}
          <small className="sub">轮次编号 {d.round_id}</small>
        </>
      )}
    </Sheet>
  );
}

type ListProps = {
  model: TrackingModel;
  ordered: Row[];
  grid: View;
  tags: Map<string, Row>;
  priorities: Priority[];
  promote: (field: Key, dir: SortDirection) => void;
};
type RoundProps = ListProps & {
  reveal: (r: Row) => void;
  release: (r: Row) => void;
};
function Rounds({
  model: m,
  ordered,
  grid,
  reveal,
  release,
  scope,
  priorities,
  promote,
  tags,
}: RoundProps & { scope?: Row[] }) {
  const alerts = grid === "alerts",
    ended = grid === "history",
    isStock = stock(m);
  const [readingRef] = useState(createSectorReadingRef);
  const reading = (value: ReactNode) =>
    isStock ? (
      value
    ) : (
      <span className="sector-reading" ref={readingRef}>
        <span>{value}</span>
      </span>
    );
  const day =
    isStock && !alerts && !ended ? m.browseData?.business_date : undefined;
  const fields: (Key | null)[] = alerts
    ? ["name", "trigger", "pct", "price", "entryPrice", "strategy", null]
    : [
        "name",
        "entry",
        "pct",
        "price",
        "entryPrice",
        "gain",
        "age",
        "state",
        null,
      ];
  const sortControl = scope
    ? undefined
    : {
        column:
          priorities[0].field === "topics" && day
            ? -1
            : fields.indexOf(priorities[0].field) === -1
              ? -2
              : fields.indexOf(priorities[0].field),
        direction: priorities[0].dir,
        onChange: (index: number, dir: SortDirection) => {
          const field = index === -1 ? "topics" : fields[index];
          if (field) promote(field, dir);
        },
      };
  function chart(r: Row, sorted: readonly Row[]) {
    if (isStock) {
      const all = scope
        ? scope.filter((x) => x.strategy_id === r.strategy_id)
        : alerts
          ? sorted.filter((x) => x.business_date === r.business_date)
          : [...sorted];
      m.openStockFromList(
        r.instrument_id,
        all,
        r,
        scope ? r.strategy_id : undefined,
      );
    } else m.openChart(r);
  }
  const tools = (r: Row) => (
    <div className="elastic ui-track-actions">
      <button
        className="link"
        type="button"
        disabled={!isStock && !r.round_id}
        onClick={() => reveal(r)}
      >
        {alerts ? "触发依据" : "轮次详情"}
      </button>
      {!isStock ? (
        <button
          className="link"
          type="button"
          disabled={!m.canViewMembers(r)}
          onClick={() => m.setMembers(r)}
        >
          成员
        </button>
      ) : (
        <WatchlistButton
          instrumentId={r.instrument_id}
          trackingRoundId={r.round_id}
          sourceKind="tracking"
          sourceName={r.strategy_name}
          compact
        />
      )}
      {!alerts && !ended && (
        <>
          <button
            type="button"
            className="icon small"
            title="本轮规则"
            aria-label={"本轮规则 " + r.name}
            disabled={!isStock && (!r.round_id || !list(m.fields.data).length)}
            onClick={() => m.setPolicy(r)}
          >
            <Settings2 size={15} />
          </button>
          <button
            type="button"
            className="icon small"
            title="手动移出"
            aria-label={"手动移出 " + r.name}
            disabled={!isStock && (!r.round_id || !!m.busy)}
            onClick={() => {
              m.setRemove(r);
              m.setRemoveError("");
              if (isStock) m.setRemoveReason("");
              else m.setReason("");
            }}
          >
            <Trash2 size={15} />
          </button>
        </>
      )}
      {ended && isStock && r.reentry_ignored === true && (
        <button className="link" type="button" onClick={() => release(r)}>
          解除忽略
        </button>
      )}
    </div>
  );
  return (
    <DataRows<Row>
      classes={isStock ? undefined : "table-pinned sector-rounds"}
      caption={alerts ? "触发提醒" : ended ? "结束轮次" : "跟踪轮次"}
      related={
        day
          ? (r) => (
              <RelatedTags
                row={tags.get(r.instrument_id)}
                date={day}
                scope="current"
                compact
              />
            )
          : undefined
      }
      sortRelated={day ? (r) => keyAt(r, "topics", tags) : undefined}
      sortBy={fields.map((field) =>
        field ? (row: Row) => keyAt(row, field, tags) : null,
      )}
      sortControl={sortControl}
      align={
        alerts
          ? { 1: "left", 5: "left", 6: "center" }
          : { 1: "left", 7: "left", 8: "center" }
      }
      rows={ordered}
      size={scope ? 100 : 15}
      rowKey={(r) => r.event_id || r.round_id}
      heads={[
        isStock ? "股票" : "板块",
        alerts ? "触发日" : "入池日期 / 策略",
        alerts ? "触发日涨幅" : ended ? "结束日涨幅" : "当日涨幅",
        orderLabel("price", grid, !isStock),
        isStock ? "事件日收盘" : "入池点位",
        ...(alerts ? ["策略与条件"] : ["跟踪涨幅", "进度", "当前状态"]),
        "操作",
      ]}
      cells={(r, _index, sorted) => {
        const price = trackingPriceContext(r);
        const source = r.strategy_name || "策略名称待核验";
        const label = alerts
          ? isStock
            ? m.eventCondition(r)
            : summarizeChecks(r.evidence?.alerts, true)
          : "";
        return [
          <Strip>
            <Asset
              row={r}
              chartDay={isStock ? undefined : m.chartDay(r)}
              open={() => chart(r, sorted)}
            />
            {isStock ? (
              <HotBrowseBadge row={r} />
            ) : (
              <small>{sectorKindLabel(r.sector_kind)}</small>
            )}
          </Strip>,
          alerts ? (
            <Strip>
              {reading(r.business_date)}
              <small>{reading(dateTime(r.recorded_at_ms))}</small>
            </Strip>
          ) : (
            <Strip>
              {reading(r.entry_business_date)}
              <small className="ui-strategy-tag" title={source}>
                {source} · V{r.entry_strategy_version ?? "—"}
              </small>
              {!isStock && (
                <span className="sector-compact-entry" aria-hidden="true">
                  {reading("入池 " + num(r.entry_price))}
                </span>
              )}
            </Strip>
          ),
          <div
            className="ui-kv end"
            title={alerts ? "按触发日与前一市场交易日计算" : r.valuation_date}
          >
            {reading(<Change value={r.today_change_pct} />)}
          </div>,
          reading(num(alerts && isStock ? r.observed_close : r.latest_price)),
          <div className="ui-kv end">
            {reading(num(r.entry_price))}
            {alerts ? (
              <small>{reading(r.entry_business_date)}</small>
            ) : isStock ? (
              <small>
                {price.forward
                  ? "同口径 " + num(price.reference)
                  : "高 " + num(r.entry_high) + " · 低 " + num(r.entry_low)}
              </small>
            ) : (
              <small className="sector-extremes">
                {reading("高 " + num(r.entry_high))}
                {reading("低 " + num(r.entry_low))}
              </small>
            )}
          </div>,
          ...(alerts
            ? [
                <Strip>
                  <span className="ui-strategy-tag" title={source}>
                    {source}
                  </span>
                  <button
                    type="button"
                    className="link ui-track-excerpt"
                    title={label}
                    onClick={() => reveal(r)}
                  >
                    {label || "查看冻结条件"}
                  </button>
                </Strip>,
              ]
            : [
                <div className="ui-kv end" title={price.reason}>
                  {reading(<Change value={price.change} />)}
                  {price.forward && <small>前复权对齐</small>}
                </div>,
                <div className="ui-kv end">
                  {reading(
                    integer(r.trading_age) +
                      " / " +
                      integer(r.policy?.duration_sessions),
                  )}
                  <small>
                    {reading(
                      ended
                        ? r.end_business_date
                        : "余 " + integer(r.remaining_sessions) + " 日",
                    )}
                  </small>
                </div>,
                <Strip>
                  {ended ? (
                    <>
                      <span className="tag">
                        {statusText[r.status] || "已结束"}
                      </span>
                      <small className="ui-strategy-tag" title={r.end_reason}>
                        {r.end_reason || "—"}
                      </small>
                      {r.reentry_ignored && (
                        <span className="tag amber">已忽略</span>
                      )}
                    </>
                  ) : (
                    <>
                      {marker(r) ? (
                        <small className="tag amber">{marker(r)}</small>
                      ) : r.alerts?.length ? (
                        <small className="tag amber">
                          触发 {r.alerts.length}
                        </small>
                      ) : (
                        <span>
                          {r.policy_review_pending ? "待复核" : "跟踪中"}
                        </span>
                      )}
                      {r.silent_watch && (
                        <small>
                          {num(r.silent_watch.zone?.lower)} 至{" "}
                          {num(r.silent_watch.zone?.upper)}
                        </small>
                      )}
                      {r.level_unknown_reason && (
                        <small title={r.level_unknown_reason}>价区待核</small>
                      )}
                      {r.duration_reached && <small>已到期限 · 待核对</small>}
                    </>
                  )}
                </Strip>,
              ]),
          tools(r),
        ];
      }}
    />
  );
}
function Groups(p: RoundProps) {
  const { ordered, model: m, promote, priorities, tags } = p;
  const fields: Key[] = [
    "name",
    "topics",
    "count",
    "pct",
    "price",
    "entry",
    "alarms",
  ];
  const order = {
    column: fields.indexOf(priorities[0].field),
    direction: priorities[0].dir,
  };
  const [toggled, toggle] = useState(new Set<string>()),
    [expand, set] = useState(false);
  const { page, change, pages, offset } = usePageIndex(
    JSON.stringify(priorities),
    ordered.length,
    12,
  );
  const day = stock(m) ? m.browseData?.business_date : undefined;
  if (!stock(m)) return null;
  const scope = ordered.flatMap((r) => r.rounds);
  const flip = (id: string) =>
    toggle((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const all = expand ? toggled.size === 0 : toggled.size === ordered.length;
  return (
    <>
      <div className="spread wrap padx mb">
        <small className="sub">
          只汇总匹配轮次。跟踪涨幅与操作按具体轮次查看。
        </small>
        <button
          type="button"
          className="link"
          onClick={() => {
            set(!all);
            toggle(new Set());
          }}
        >
          {all ? "全部收起" : "全部展开"}
        </button>
      </div>
      <div
        className="tablebox ui-group-box"
        tabIndex={0}
        role="region"
        aria-label="按股票汇总"
      >
        <table aria-label="跟踪股票">
          <thead>
            <tr>
              {[
                "股票",
                "行业 / 题材",
                "策略 / 轮次",
                "当日涨幅",
                "最新收盘",
                "入池日期",
                "今日提醒",
              ].map((label, i) => (
                <OrderHead
                  key={label}
                  column={i}
                  label={label}
                  className={i === 1 ? "industry-col" : undefined}
                  order={order}
                  sort={(next) => promote(fields[i], next.direction)}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {ordered.slice(offset, offset + 12).map((group) => {
              const id = group.instrument_id,
                open = expand !== toggled.has(id);
              return (
                <Fragment key={id}>
                  <tr
                    className={open ? "expanded" : ""}
                    onClick={(e) => {
                      if (!(e.target as Element).closest("button,a,details"))
                        flip(id);
                    }}
                  >
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="icon small"
                          aria-expanded={open}
                          aria-label={(open ? "收起 " : "展开 ") + group.name}
                          onClick={() => flip(id)}
                        >
                          {open ? (
                            <ChevronDown size={16} />
                          ) : (
                            <ChevronRight size={16} />
                          )}
                        </button>
                        <Asset
                          row={group}
                          open={() => m.openStockFromGroup(id, ordered)}
                        />
                      </div>
                    </td>
                    <td className="industry-col">
                      {day && (
                        <RelatedTags
                          row={tags.get(id)}
                          date={day}
                          scope="current"
                          compact
                        />
                      )}
                    </td>
                    <td>
                      <button
                        className="ui-link-count"
                        type="button"
                        title={group.strategy_names.join("、")}
                        onClick={() => flip(id)}
                      >
                        {group.strategy_count} / {group.round_count}
                      </button>
                    </td>
                    <td title={group.quote_reason}>
                      <Change value={group.today_change_pct} />
                    </td>
                    <td title={group.quote_reason}>
                      {num(group.latest_price)}
                    </td>
                    <td>
                      <div className="ui-kv end">
                        {group.last_entry_date || "—"}
                        {group.earliest_entry_date !==
                          group.last_entry_date && (
                          <small>最早 {group.earliest_entry_date}</small>
                        )}
                      </div>
                    </td>
                    <td>
                      <span
                        className={
                          group.triggered_round_count ? "tag amber" : "sub"
                        }
                      >
                        {group.triggered_round_count} 轮
                      </span>
                    </td>
                  </tr>
                  {open && (
                    <tr className="ui-track-nested">
                      <td colSpan={7}>
                        <div className="stack">
                          <div className="spread wrap">
                            <b>
                              {group.name} · 匹配 {group.round_count} 轮
                            </b>
                            <span className="sub">
                              {group.other_substates
                                .map(
                                  (s: Row) => s.label + " " + s.count + " 轮",
                                )
                                .join(" · ")}
                            </span>
                          </div>
                          <Tags row={group.rounds[0]} />
                          <Rounds
                            {...p}
                            grid="rounds"
                            ordered={group.rounds}
                            scope={scope}
                          />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="table-more">
          共 {integer(ordered.length)} 只{" "}
          <Pager page={page} total={pages} onChange={change} />
        </div>
      )}
    </>
  );
}
export default function TrackingRecords(list: ListProps) {
  const { model: m, grid } = list;
  const [chosen, reveal] = useState<Row>(),
    [pending, release] = useState<Row>(),
    [busy, setBusy] = useState(false),
    [error, report] = useState("");
  async function confirm() {
    if (!pending || !stock(m) || busy) return;
    setBusy(true);
    report("");
    try {
      await api(
        "/strategies/" +
          encodeURIComponent(pending.strategy_id) +
          "/ignores/" +
          encodeURIComponent(pending.instrument_id),
        { method: "DELETE" },
      );
      m.toast("已解除忽略，下次真实命中后可重新入池");
      m.result.reload();
      release(undefined);
    } catch (e) {
      report(e instanceof Error ? e.message : "解除忽略失败");
    } finally {
      setBusy(false);
    }
  }
  const props = {
    ...list,
    reveal,
    release: (r: Row) => {
      report("");
      release(r);
    },
  };
  return (
    <>
      {grid === "stocks" ? <Groups {...props} /> : <Rounds {...props} />}
      {chosen && (
        <FactSheet row={chosen} model={m} close={() => reveal(undefined)} />
      )}
      {pending && (
        <Sheet
          title="解除忽略"
          wide={false}
          close={() => {
            if (!busy) release(undefined);
          }}
          back="取消"
          actions={
            <button
              className="btn gold"
              type="button"
              onClick={confirm}
              disabled={busy}
            >
              确认解除忽略
            </button>
          }
        >
          <Note warm>
            {pending.name} · {pending.strategy_name}
            。只恢复下次真实命中后的入池资格，已结束的轮次保持不变。
          </Note>
          {error && <ErrorBox message={error} />}
        </Sheet>
      )}
    </>
  );
}
