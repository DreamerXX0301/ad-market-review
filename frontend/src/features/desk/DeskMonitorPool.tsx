import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Radar, Star, Target, RefreshCw } from "lucide-react";
import type { Row } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import { integer, num } from "../../lib/format";
import type { MonitorWorkspace as Model } from "../monitor/IntradayMonitor";
import {
  MONITOR_SETUPS,
  monitorType,
  monitorTypeOptions,
  monitorVolumePace,
} from "../monitor/monitorTypes";
import { monitorStockReadings } from "../monitor/monitorReadings";
import { orderRows, type SortDirection, type Accessor } from "./tableOrder";
import { Reading, Change, DataRows, Head, Note, Pager } from "./Prototype";
import { Destination, Field, Sheet, usePageIndex } from "./DeskControls";
import { MonitorTools } from "./DeskMonitorTools";
import {
  MonName,
  MonTopics,
  monitorTopicOrder,
  timeAt,
} from "./DeskMonitorRecords";
type Props = { model: Model };
function origins(m: Model, r: Row) {
  return (
    (r.origins || [])
      .map((key: string) => m.eventOriginLabels[key] || "来源待核验")
      .join("、") || "来源待核验"
  );
}
function ItemEvidence({
  model: m,
  row: r,
  rows,
  close,
}: Props & { row: Row; rows: readonly Row[]; close: () => void }) {
  const items = m.currentMonitorTopics(r, m.chartAsOf);
  const v = monitorStockReadings(r, m.stockDay);
  const pending = r.state === "pending";
  return (
    <Sheet title={(r.name || r.instrument_id) + " · 采样与依据"} close={close}>
      <div className="spread wrap">
        <b>
          {r.instrument_id} · {r.board_label || "板型待核验"}
        </b>
        <span className="sub">
          {origins(m, r)} · {integer(r.strategy_count)} 个策略
        </span>
      </div>
      <h3>
        {m.stockDay} · {monitorType("stock", r.state).label}
      </h3>
      <Reading
        items={[
          [
            "盘中采样",
            v.price == null
              ? pending
                ? "尚未留样"
                : "报价待核"
              : num(v.price),
            v.price != null && changeLabel(v.change),
          ],
          [
            "正式收盘",
            v.closePrice == null ? "暂无可核验收盘" : num(v.closePrice),
            v.closePrice != null && changeLabel(v.closeChange),
          ],
        ]}
      />
      <Note>
        {r.reason && <div>{r.reason}</div>}
        {!r.reason && !v.attempted && (
          <div>未核到本日有效的接收时刻，盘中报价待核。</div>
        )}
        {v.attempted != null && (
          <div>
            {v.received ? "接收" : "尝试采样"} {timeAt(v.attempted)} · 来源批次{" "}
            {v.source == null ? "时间待核" : timeAt(v.source)} ·
            单股成交时间未知
          </div>
        )}
        {v.closePrice != null && r.close?.published_at && (
          <div>
            正式收盘发布于 {m.monitorTime(Date.parse(r.close.published_at))}
          </div>
        )}
      </Note>
      <h3>历史指标 · {m.chartAsOf || "行情日期待核验"}</h3>
      <Reading
        items={[
          ["近 30 日", changeLabel(r.change_30d_pct)],
          ["年内涨幅", changeLabel(r.return_ytd_pct)],
          [
            "年内涨停",
            r.limit_up_ytd == null ? "待核验" : integer(r.limit_up_ytd),
          ],
        ]}
      />
      {!pending && (
        <>
          <h3>形态与量能</h3>
          <p>
            {r.setup_label || "形态待核"} · {r.setup_reason || "形态依据待核验"}{" "}
            · {monitorVolumePace(r.volume_pace) || "量能节奏待核验"}
          </p>
          {r.intraday_weakness && (
            <Note warm>
              {r.intraday_weakness.label} ·
              保留盘中走弱标记，盘后由跟踪价区单独核对。
            </Note>
          )}
          <DataRows
            sortBy={[
              (t) => t.label || t.key,
              (t) => t.kind,
              (t) => t.lower,
              (t) => t.upper,
              (t) => t.baseline_date,
              (t) => t.confirmation_reason,
            ]}
            align={{ 5: "left" }}
            caption="最近采样关键位"
            heads={["名称", "类型", "下沿", "上沿", "基准日", "判定"]}
            rows={(r.levels || []) as Row[]}
            rowKey={(t) => t.key}
            cells={(t) => [
              t.label || t.key,
              t.kind === "support"
                ? "支撑"
                : t.kind === "resistance"
                  ? "压力"
                  : t.kind,
              num(t.lower),
              num(t.upper),
              t.baseline_date,
              <span className="ui-wrap">
                {t.confirmation_reason || "待核验"}
              </span>,
            ]}
            empty={<Note>暂无可核验的关键位。</Note>}
          />
        </>
      )}
      <div className="wrap">
        <button
          type="button"
          className="btn small"
          onClick={() =>
            m.setDetail({ kind: "topics", row: r, stockDay: m.stockDay })
          }
        >
          行业与概念 · {items.length}
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() =>
            m.setDetail({ kind: "metrics", row: r, stockDay: m.stockDay })
          }
        >
          收益与涨停统计
        </button>
        <button
          type="button"
          className="btn small"
          disabled={!m.chartAsOf}
          onClick={() => m.openStock(r.instrument_id, [...rows])}
        >
          查看日 K
        </button>
      </div>
    </Sheet>
  );
}
function changeLabel(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? (
    <Change value={value} />
  ) : (
    "待核验"
  );
}

function RosterStatus({ model: m }: Props) {
  const data = m.stockData;
  if (!data)
    return (
      <Note warm={!!m.stockReadError}>
        {m.stockNotice.title} {m.stockNotice.reason}
      </Note>
    );
  const status = data.status;
  const batch =
    data.last_batch?.trade_date === m.stockDay ? data.last_batch : null;
  const offline = status?.worker_alive === false && status.state !== "disabled";
  const issue = ["failed", "skipped", "partial"].includes(batch?.status);
  const reason = [
    status?.state !== "ready" && status?.reason,
    issue && batch?.reason,
  ].filter(Boolean);
  return (
    <div className="mon-roster-status" role="status">
      {m.showingLastStockRead && (
        <strong className="mon-warn">
          本次未更新，显示同日上次读取的名单。{m.stockReadError}
        </strong>
      )}
      <div className="mon-roster-facts">
        <span>
          <b>
            {m.stockDay < m.day && "当前 · "}
            {offline
              ? "采集进程离线"
              : status?.state === "disabled"
                ? "采集未开启"
                : m.statusLabels[status?.state] || "采集状态待核验"}
          </b>
        </span>
        <span className={issue ? "mon-warn" : undefined}>
          {batch ? (
            <>
              最近档 <b>{batch.slot_key || "时点待核验"}</b>{" "}
              {batch.status === "failed"
                ? "采集失败"
                : m.batchLabels[batch.status] || "状态待核验"}
            </>
          ) : (
            "当日暂无批次"
          )}
        </span>
        <span>
          {data.close_date === m.stockDay
            ? "正式收盘 " + m.stockDay
            : "当日收盘待核验"}
        </span>
        <span>日 K 与历史指标 {m.chartAsOf || "日期待核验"}</span>
        {m.stockRefreshing && <span>正在重读…</span>}
      </div>
      {reason.length > 0 && <div>{[...new Set(reason)].join(" · ")}</div>}
    </div>
  );
}

function StockFields({ model: m }: Props) {
  const ready = m.stocksReady;
  return (
    <>
      <Field
        short
        label="采样状态"
        value={m.stockState}
        disabled={!ready}
        change={(value) => {
          m.setStockState(value);
          if (value === "default") m.setStockSetup("all");
        }}
        items={[
          [
            "default",
            !ready
              ? "采样状态待读取"
              : m.stockStateCounts.ready
                ? "默认 · 有报价及关键位"
                : "默认 · 全部状态",
          ],
          [
            "all",
            "全部状态" +
              (ready ? " · " + integer(m.matchingStocks.length) : ""),
          ],
          ...monitorTypeOptions("stock", []).map(
            (t) =>
              [
                t.key,
                t.label +
                  (ready
                    ? " · " + integer(m.stockStateCounts[t.key] ?? 0)
                    : ""),
              ] as const,
          ),
        ]}
      />
      {m.hasStockSetups && (
        <Field
          short
          label="战术形态"
          value={m.pickedStockSetup}
          change={m.setStockSetup}
          items={[
            ["all", "全部形态"],
            ...MONITOR_SETUPS.map(
              (t) =>
                [
                  t.key,
                  t.label +
                    " · " +
                    integer(
                      m.scopedStocks.filter((r) => r.setup_stage === t.key)
                        .length,
                    ),
                ] as const,
            ),
          ]}
        />
      )}
    </>
  );
}

type Column = {
  head: string;
  sort: Accessor<Row>;
  cell: (r: Row) => ReactNode;
};
type StockOrder = { field: string; direction: SortDirection };
const related = "行业 / 题材";

export function MonitorRoster({ model: m }: Props) {
  const [order, sort] = useState<StockOrder>({ field: "", direction: "desc" });
  const readings = useMemo(
    () =>
      new Map(
        m.visibleStocks.map((r) => [r, monitorStockReadings(r, m.stockDay)]),
      ),
    [m.visibleStocks, m.stockDay],
  );
  const read = (r: Row) => readings.get(r)!;
  const sampled = m.visibleStocks.some((r) => read(r).price != null);
  const closed = m.visibleStocks.some((r) => read(r).closePrice != null);
  const allPending = m.visibleStocks.every((r) => r.state === "pending");
  const noQuote = (r: Row) => (
    <span className="desk-sr">
      {r.state === "pending" ? "尚未留样" : "缺报待核"}
    </span>
  );
  const columns: Column[] = [
    {
      head: "股票",
      sort: (r) => r.name,
      cell: (r) => (
        <div className="ui-kv left">
          <MonName model={m} row={r} rows={rows} />
          <small title={origins(m, r)}>
            {r.origins?.length > 1
              ? (m.eventOriginLabels[r.origins[0]] || "来源待核") +
                "等 " +
                r.origins.length +
                " 项"
              : origins(m, r)}
          </small>
        </div>
      ),
    },
  ];
  if (sampled)
    columns.push(
      {
        head: "采样价",
        sort: (r) => read(r).price,
        cell: (r) =>
          read(r).price == null
            ? r.state === "pending"
              ? "未留样"
              : "待核"
            : num(read(r).price),
      },
      {
        head: "采样涨幅",
        sort: (r) => read(r).change,
        cell: (r) =>
          read(r).price == null ? noQuote(r) : changeLabel(read(r).change),
      },
      {
        head: "接收时间",
        sort: (r) => read(r).received,
        cell: (r) =>
          read(r).received == null ? (
            noQuote(r)
          ) : (
            <span title={m.monitorTime(read(r).received)}>
              {timeAt(read(r).received)}
            </span>
          ),
      },
    );
  if (closed)
    columns.push(
      {
        head: "正式收盘",
        sort: (r) => read(r).closePrice,
        cell: (r) =>
          read(r).closePrice == null ? "缺收盘价" : num(read(r).closePrice),
      },
      {
        head: "收盘涨幅",
        sort: (r) => read(r).closeChange,
        cell: (r) =>
          read(r).closePrice == null ? (
            <span className="desk-sr">缺收盘价</span>
          ) : (
            changeLabel(read(r).closeChange)
          ),
      },
    );
  columns.push({
    head: "策略数",
    sort: (r) => r.strategy_count,
    cell: (r) =>
      r.strategy_count == null ? "待核验" : integer(r.strategy_count),
  });
  if (sampled)
    columns.push(
      {
        head: "关键位数",
        sort: (r) => (r.state === "pending" ? null : r.level_count),
        cell: (r) =>
          r.state === "pending"
            ? noQuote(r)
            : r.level_count == null
              ? "待核"
              : integer(r.level_count),
      },
      {
        head: "形态与量能",
        sort: (r) =>
          read(r).price == null
            ? null
            : [
                r.setup_label,
                monitorVolumePace(r.volume_pace),
                r.intraday_weakness?.label,
              ]
                .filter(Boolean)
                .join(" "),
        cell: (r) =>
          read(r).price == null ? (
            noQuote(r)
          ) : (
            <div className="ui-kv end">
              {r.setup_label || "形态待核"}
              {monitorVolumePace(r.volume_pace) && (
                <small>{monitorVolumePace(r.volume_pace)}</small>
              )}
              {r.intraday_weakness && (
                <span className="tag amber">{r.intraday_weakness.label}</span>
              )}
            </div>
          ),
      },
    );
  columns.push({
    head: allPending ? "采样依据" : "采样状态",
    sort: (r) => monitorType("stock", r.state).label,
    cell: (r) => {
      const type = monitorType("stock", r.state);
      return (
        <button
          type="button"
          className={"btn small mon-state " + type.tone}
          aria-label={
            (r.name || r.instrument_id) + " · " + type.label + " · 查看采样依据"
          }
          title={r.reason || "查看采样依据"}
          onClick={() => select({ day: m.stockDay, id: r.instrument_id })}
        >
          {allPending ? "查看依据" : type.label}
        </button>
      );
    },
  });
  // Column positions change as samples and closes arrive. Keep the sort field
  // attached to its heading, including across a temporarily unavailable column.
  const index =
    order.field === related
      ? -1
      : columns.findIndex((c) => c.head === order.field);
  const field =
    order.field === related
      ? (r: Row) => monitorTopicOrder(m, r)
      : columns[index]?.sort;
  const rows = useMemo(
    () => orderRows(m.visibleStocks, field, order.direction),
    [m.visibleStocks, order, m.chartAsOf, m.stockDay],
  );
  const scope = JSON.stringify([
      m.stockDay,
      m.query,
      m.filters,
      m.pickedStockState,
      m.pickedStockSetup,
      m.poolOrigin,
      order,
    ]),
    size = 15;
  const [selected, select] = useState<{ day: string; id: string }>();
  const chosen =
    selected?.day === m.stockDay &&
    rows.find((r) => r.instrument_id === selected.id);
  const { page, pages, offset, change } = usePageIndex(
    scope,
    rows.length,
    size,
  );
  const target = m.rowJump?.instrumentId,
    at = target ? rows.findIndex((r) => r.instrument_id === target) : -1;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (at < 0) return;
    const next = Math.floor(at / size);
    if (page !== next) {
      change(next);
      return;
    }
    const key = requestAnimationFrame(() => {
      const el =
        ref.current?.querySelectorAll<HTMLElement>("tbody .s-name")[
          at - offset
        ];
      if (el) {
        el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        m.setRowJump(undefined);
      }
    });
    return () => cancelAnimationFrame(key);
  }, [at, target, page, offset, m.setRowJump]);
  const counts = m.stockData?.counts;
  const coverage = m.stockStateCounts;
  return (
    <div className="stack mon-roster" data-compact={!sampled && !closed}>
      <section className="card">
        <Head
          title="监控范围"
          side={
            <>
              <span
                className={"mon-day" + (m.stockDay < m.day ? " archive" : "")}
              >
                {m.stockDay && m.stockDay < m.day && "回看 "}
                {m.stockDay || "观察日期待读取"}
              </span>
              {m.stocksReady && (
                <span className="sub">
                  全池去重 {integer(counts?.stocks)} 只
                  {counts?.excluded > 0 && (
                    <>
                      {" "}
                      · 限额内 {integer(counts.eligible)} 只 · 超限{" "}
                      {integer(counts.excluded)} 只
                    </>
                  )}
                </span>
              )}
            </>
          }
        >
          <div className="elastic">
            <a className="link" href="#watchlist">
              <Star size={14} /> 我的自选
            </a>
            <button
              className="btn small"
              type="button"
              disabled={m.overview.loading || m.events.loading}
              onClick={m.refresh}
              title="只重读本地记录，不会发起采集"
            >
              <RefreshCw size={14} />
              {m.stockReadError ? "重新读取" : "刷新记录"}
            </button>
          </div>
        </Head>
        <div className="padx pb mon-roster-top">
          <RosterStatus model={m} />
          <MonitorTools model={m}>
            <StockFields model={m} />
          </MonitorTools>
          {m.pausedStockSetup && (
            <div className="elastic sub">
              已暂停“{m.pausedStockSetup.label}”筛选，当前范围无可核对的形态。
              <button
                type="button"
                className="link"
                onClick={() => m.setStockSetup("all")}
              >
                清除形态筛选
              </button>
            </div>
          )}
          {m.stocksReady && (
            <div className="mon-roster-facts" aria-label="当前范围的采样覆盖">
              <b>匹配 {integer(m.matchingStocks.length)} 只</b>
              {coverage.ready > 0 && (
                <span className="mon-state good">
                  有报价及关键位 {integer(coverage.ready)}
                </span>
              )}
              {coverage.no_level > 0 && (
                <span>有报价缺关键位 {integer(coverage.no_level)}</span>
              )}
              {coverage.unknown > 0 && (
                <span>缺报待核 {integer(coverage.unknown)}</span>
              )}
              {coverage.pending > 0 && (
                <span className="mon-state info">
                  {coverage.pending === m.matchingStocks.length
                    ? "均待采样"
                    : "待采样 " + integer(coverage.pending)}
                </span>
              )}
              {m.matchingStocks.length !== rows.length && (
                <b>当前显示 {integer(rows.length)} 只</b>
              )}
              {sampled && <span>接收时间为北京时间，单股成交时间未知</span>}
            </div>
          )}
        </div>
        <div ref={ref}>
          {m.stocksReady && (
            <DataRows
              caption="监控股票"
              related={(r) => <MonTopics model={m} row={r} />}
              heads={columns.map((c) => c.head)}
              size={size}
              sortBy={columns.map((c) => c.sort)}
              sortRelated={(r) => monitorTopicOrder(m, r)}
              sortControl={{
                column: order.field === related || index >= 0 ? index : -2,
                direction: order.direction,
                onChange: (column, direction) =>
                  sort({
                    field: column === -1 ? related : columns[column].head,
                    direction,
                  }),
              }}
              rows={rows.slice(offset, offset + size)}
              rowKey={(r) => r.instrument_id}
              reset={m.resetFilters}
              empty={
                m.stocks.length ? undefined : (
                  <Note>监控池暂无股票，可在采集设置中检查监控范围。</Note>
                )
              }
              cells={(r) => columns.map((c) => c.cell(r))}
            />
          )}
        </div>
        {pages > 1 && (
          <div className="table-more">
            <span>共 {integer(rows.length)} 只</span>
            <Pager
              page={page}
              total={pages}
              onChange={(v) => {
                change(v);
                ref.current?.scrollIntoView({ block: "start" });
              }}
            />
          </div>
        )}
      </section>
      {chosen && (
        <ItemEvidence
          model={m}
          row={chosen}
          rows={rows}
          close={() => select(undefined)}
        />
      )}
    </div>
  );
}

export function MonitorBoardView({ model: m }: Props) {
  const [expanded, setExpanded] = useState(false);
  const board = !m.boards.error ? m.boardSnapshot : null;
  const { filters: f } = m;
  const filtered = !!(
    m.query ||
    m.poolOrigin !== "all" ||
    f.topicId ||
    f.topicQuery ||
    f.min ||
    f.max ||
    f.unknown !== "range"
  );
  const rows = m.visibleBoardObservations;
  const all = m.matchingBoardObservations.length;
  const closing = m.closingBoards;
  const available = !!(
    board &&
    (board.observed_at || board.snapshot_id || board.items?.length)
  );
  const types = monitorTypeOptions(
    "board",
    m.matchingBoardObservations.map((r) => r.board_observation_type),
  ).filter((t) => t.key !== "unknown" && !(closing && t.key === "resealed"));
  const stamp = closing ? board?.published_at : board?.observed_at;
  const time =
    stamp && Number.isFinite(Date.parse(stamp))
      ? timeAt(Date.parse(stamp))
      : "";
  const sampled = rows.some(
    (row) => row.latest_price != null || row.change_pct != null,
  );
  const closed = rows.some(
    (row) =>
      row.close?.date === m.stockDay &&
      (row.close?.price != null || row.close?.change_pct != null),
  );
  const showWeakness = rows.some((row) => row.intraday_weakness?.label);
  const complete = board?.pools_complete === true;
  const basis = m.stockDay;
  const archived = !!basis && basis < m.day;
  const selectMode = (mode: string) => {
    m.setBoardMode(mode);
    m.setBoardObservation("all");
  };
  const reading = (label: string, value: ReactNode) => (
    <>
      <small className="mon-board-key">{label}</small>
      {value ?? "—"}
    </>
  );
  const openEvents = () => {
    m.resetFilters();
    m.selectEventDate(archived ? basis : "");
  };
  return (
    <section className="card mon-board-panel" data-filters-open={expanded}>
      <div className="mon-board-top">
        <div className="mon-board-header">
          <div className="elastic">
            <h2>板况观察</h2>
            {basis && (
              <span className={"mon-day" + (archived ? " archive" : "")}>
                {archived ? "回看 " : ""}
                {basis}
              </span>
            )}
            {available && (
              <span className="sub">
                {board.source_label}
                {time && " · " + time}
              </span>
            )}
          </div>
          <div className="mon-board-mode" role="group" aria-label="展示优先级">
            <button
              type="button"
              aria-pressed={m.boardMode === "auto"}
              onClick={() => selectMode("auto")}
            >
              正式收盘优先
            </button>
            <button
              type="button"
              aria-pressed={m.boardMode === "intraday"}
              onClick={() => selectMode("intraday")}
            >
              盘中观察
            </button>
          </div>
        </div>
        {m.boards.error ? (
          <ErrorBox message={m.boards.error} retry={m.boards.reload} />
        ) : m.boards.loading && !board ? (
          <Loading />
        ) : !available ? (
          <div className="mon-board-empty" role="status">
            <b>
              {board
                ? m.boardMode === "intraday"
                  ? "这一天没有可核验的盘中档案"
                  : "暂未取得这一天的板况"
                : "正在核对观察日期"}
            </b>
            <span>
              {board?.notice || "名单和板况需要使用相同的观察日期。"}
              {m.boardMode === "intraday" && " 可切换到正式收盘优先。"}
            </span>
            <button type="button" className="btn small" onClick={m.refresh}>
              刷新记录
            </button>
          </div>
        ) : (
          <>
            <div
              className="mon-board-summary"
              role="group"
              aria-label="按已核验板况筛选"
            >
              {[
                { key: "all", label: "全部板况", tone: "", count: all },
                ...types,
              ].map((t) => {
                const exact =
                  t.key === "resealed"
                    ? board.reseal_comparable === true
                    : complete;
                const select = m.boardObservation === t.key;
                const missing = !exact && !t.count;
                return (
                  <button
                    type="button"
                    key={t.key}
                    disabled={missing && !select && t.key !== "all"}
                    aria-pressed={select}
                    onClick={() =>
                      m.setBoardObservation(select ? "all" : t.key)
                    }
                  >
                    <span className="mon-board-long">{t.label}</span>
                    <span className="mon-board-short">
                      {t.key === "all"
                        ? "全部"
                        : t.key === "sealed"
                          ? "封板"
                          : t.key === "resealed"
                            ? "回封"
                            : t.label}
                    </span>
                    <strong
                      className={
                        missing
                          ? "sub"
                          : t.tone === "up"
                            ? "up"
                            : t.tone === "down"
                              ? "dn"
                              : t.tone === "warn"
                                ? "mon-warn"
                                : ""
                      }
                    >
                      {missing ? "待核" : (exact ? "" : "≥") + integer(t.count)}
                    </strong>
                  </button>
                );
              })}
            </div>
            <div className="mon-board-fold">
              <button
                type="button"
                className="btn small"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "收起筛选" : "筛选与排序"} ·{" "}
                {f.board === "all"
                  ? "全部板型"
                  : m.boardLabels[f.board] || "待核验"}
                {filtered ? " · 已限定" : ""}
              </button>
              {filtered && (
                <button type="button" className="link" onClick={m.resetFilters}>
                  重置
                </button>
              )}
              <button
                type="button"
                className="btn small"
                aria-label="刷新板况记录"
                disabled={m.overview.loading || m.boards.loading}
                onClick={m.refresh}
              >
                <RefreshCw size={14} />
              </button>
            </div>
            <div className="mon-board-tools" data-open={expanded}>
              <MonitorTools model={m} />
            </div>
          </>
        )}
        <div className="mon-board-info">
          <div className="elastic">
            {available && (
              <b role="status">当前匹配 {integer(rows.length)} 只</b>
            )}
            {archived && (
              <span className="mon-board-long">按当前监控名单回看</span>
            )}
            {available && !complete && (
              <span className="mon-warn">来源不完整，仅列已核验样本</span>
            )}
            {available && (
              <details>
                <summary>统计口径</summary>
                <p>
                  {board.notice}{" "}
                  仅统计当前名单内符合筛选的监控股。未覆盖的股票不推算板况。
                  {closing
                    ? "收盘不判定相邻两档回封。"
                    : "回封单列，不再计入封板。"}{" "}
                  同日最新采样和收盘价独立展示，可能晚于板况时点。
                </p>
              </details>
            )}
          </div>
          <div className="elastic">
            <button
              type="button"
              className="link"
              disabled={!basis}
              onClick={openEvents}
            >
              核对当日提醒
            </button>
            {basis && (
              <a
                href={
                  "#intraday?date=" +
                  basis +
                  (closing
                    ? "&slot=close"
                    : board?.slot
                      ? "&slot=" + board.slot
                      : "")
                }
                className="link"
              >
                全市场板况 ↗
              </a>
            )}
          </div>
        </div>
      </div>
      {available && !m.boards.error && (
        <DataRows
          key={[
            basis,
            board.phase,
            m.boardObservation,
            m.query,
            m.filters.board,
            m.poolOrigin,
            sampled,
            closed,
            showWeakness,
          ].join("/")}
          caption="监控名单板况"
          reset={m.resetFilters}
          sortRelated={(r: Row) => monitorTopicOrder(m, r)}
          related={(r: Row) => <MonTopics model={m} row={r} />}
          heads={[
            "股票",
            "板况",
            ...(closed ? ["收盘价", "收盘涨幅"] : []),
            ...(sampled ? ["最新采样价", "采样涨幅", "采样时间"] : []),
            ...(showWeakness ? ["盘中走弱"] : []),
          ]}
          rows={rows}
          rowKey={(r) => r.instrument_id + r.board_observation_type}
          sortBy={[
            (r: Row) => r.name,
            (r: Row) => monitorType("board", r.board_observation_type).label,
            ...(closed
              ? [(r: Row) => r.close?.price, (r: Row) => r.close?.change_pct]
              : []),
            ...(sampled
              ? [
                  (r: Row) => r.latest_price,
                  (r: Row) => r.change_pct,
                  (r: Row) => r.last_observed_at_ms,
                ]
              : []),
            ...(showWeakness ? [(r: Row) => r.intraday_weakness?.label] : []),
          ]}
          cells={(r, _i, ordered) => {
            const t = monitorType("board", r.board_observation_type);
            return [
              <MonName model={m} row={r} rows={ordered} />,
              <span
                className={
                  "tag " +
                  (t.tone === "up" ? "u" : t.tone === "down" ? "d" : "amber")
                }
              >
                {t.label}
                {closing && r.close?.board_count === 1 && t.key === "sealed"
                  ? " · 首板"
                  : ""}
              </span>,
              ...(closed
                ? [
                    reading("收盘价", num(r.close?.price)),
                    reading("收盘涨幅", <Change value={r.close?.change_pct} />),
                  ]
                : []),
              ...(sampled
                ? [
                    reading("最新采样价", num(r.latest_price)),
                    reading("采样涨幅", <Change value={r.change_pct} />),
                    reading(
                      "采样时间",
                      r.last_observed_at_ms
                        ? timeAt(r.last_observed_at_ms)
                        : "—",
                    ),
                  ]
                : []),
              ...(showWeakness
                ? [reading("盘中走弱", r.intraday_weakness?.label)]
                : []),
            ];
          }}
        />
      )}
    </section>
  );
}

export function MonitorSettings({ model: m }: Props) {
  const [confirm, verify] = useState(false);
  const d = m.draft,
    c = m.data?.counts;
  if (!d || !m.settings)
    return <Note warm>完整采集设置待读取。数据齐备后才能保存。</Note>;
  const busy = !!m.busy || !m.active;
  const read = () => {
    m.setDirty(false);
    m.setDraft(m.settings);
    m.setError("");
    m.setNotice("");
    m.overview.reload();
  };
  const toggle = (key: string, name: string, disabled = false) => (
    <label className="inline-check">
      <input
        type="checkbox"
        disabled={disabled || busy}
        checked={d[key]}
        onChange={(e) => m.change(key, e.target.checked)}
      />
      {name}
    </label>
  );
  const selected = Object.keys(m.originLabels).filter((k) => d.scopes[k]);
  const saveBlocked = !m.dirty || busy || m.settingsChanged;
  return (
    <div className="leadgrid scope-top">
      <section className="card pad stack">
        <div className="spread wrap">
          <h2>每 10 分钟采样</h2>
          <span className={m.dirty ? "tag amber" : "tag"}>
            {m.dirty ? "尚未保存" : m.settings.enabled ? "已开启" : "已关闭"}
          </span>
        </div>
        {toggle("enabled", "开启盘中监控", m.workerOffline && !d.enabled)}
        <p className="sub">
          {m.workerOffline
            ? "采集进程未在线，可维护名单范围和提醒依据。"
            : "由唯一采集进程在有效交易时段采样，关闭页面后仍按已保存设置运行。"}{" "}
          {m.data?.status?.reason}
        </p>
        <div className="report-chunk">
          <h3>合并去重的名单</h3>
          <div className="clean-fields">
            {Object.entries(m.originLabels).map(([k, title]) => (
              <label className="inline-check" key={k}>
                <input
                  type="checkbox"
                  checked={d.scopes[k]}
                  disabled={busy}
                  onChange={(e) => {
                    m.setDraft({
                      ...d,
                      scopes: { ...d.scopes, [k]: e.target.checked },
                    });
                    m.setDirty(true);
                    m.setNotice("");
                  }}
                />
                {title}
                <small className="meta">
                  {c?.[k] == null ? "待准备" : integer(c[k])}
                </small>
              </label>
            ))}
          </div>
          <p className="sub">
            已保存范围共 {integer(c?.stocks)} 只。近 30
            日涨幅榜取最新已发布行情的前 1,000 只，各来源去重上限 2,000 只。
            {d.scopes.gainers_30d && c?.gainers_30d == null
              ? "涨幅榜尚待本地准备。"
              : ""}
          </p>
        </div>
        <div className="report-chunk">
          <h3>提醒依据</h3>
          <div className="clean-fields">
            {toggle("manual_enabled", "手动画线")}
            {toggle("automatic_enabled", "默认支撑与压力")}
          </div>
          <h3>默认重点监控形态</h3>
          <div className="clean-fields">
            {MONITOR_SETUPS.map((t) => (
              <label className="inline-check" key={t.key}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={d.setup_modes.includes(t.key)}
                  onChange={(e) =>
                    m.change(
                      "setup_modes",
                      e.target.checked
                        ? [...d.setup_modes, t.key]
                        : d.setup_modes.filter((key: string) => key !== t.key),
                    )
                  }
                />
                {t.label}
              </label>
            ))}
          </div>
          <small className="sub">
            有手动画线的股票仍会核验，其余股票按已选形态判断提醒。
          </small>
        </div>
        {toggle("legacy_core_plan", "沿用旧版两只当日计划")}
        <p className="sub">
          关闭后保留旧计划与历史记录。核心观察的 1 或 5
          分钟采样与竞价需另行授权。
        </p>
        {m.settingsChanged && (
          <Note warm>设置在其他位置已改变，请放弃修改并重新读取。</Note>
        )}
        <div className="elastic">
          <button
            type="button"
            className="btn gold"
            onClick={() => verify(true)}
          >
            检查设置
          </button>
          <button type="button" className="btn" disabled={busy} onClick={read}>
            放弃修改并重新读取
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => m.setView("events")}
          >
            回到提醒
          </button>
        </div>
      </section>
      <div className="stack">
        <div className="card go-card">
          <Destination
            icon={<Target size={18} />}
            title="核心观察 · 观察名单"
            href="#core-observation?pulse=hand"
            sub="加入后可单独授权 1 或 5 分钟采样，核心竞价另行设置。"
          />
        </div>
        <div className="card go-card">
          <Destination
            icon={<Radar size={18} />}
            title="全市场快照"
            href="#intraday"
            sub="这里的设置不会替你开通全市场时点采集。"
          />
        </div>
        <section className="card pad stack">
          <h3>最近采样</h3>
          <Reading
            items={[
              ["最近批次", m.batch?.slot_key],
              ["有效报价", integer(m.batch?.valid_count)],
              [
                "采样留存",
                integer(m.data?.retention?.samples_sessions) + " 个交易日",
              ],
              [
                "提醒留存",
                integer(m.data?.retention?.events_sessions) + " 个交易日",
              ],
            ]}
          />
        </section>
      </div>
      {confirm && (
        <Sheet
          title="监控范围检查"
          close={() => verify(false)}
          actions={
            <button
              type="button"
              className="btn gold"
              disabled={saveBlocked}
              onClick={() => {
                verify(false);
                void m.saveSettings();
              }}
            >
              保存采集设置
            </button>
          }
        >
          <Reading
            items={[
              ["总开关", d.enabled ? "开启" : "关闭"],
              ["合并来源", selected.length + " 项"],
              [
                "提醒依据",
                Number(d.automatic_enabled) + Number(d.manual_enabled) + " 项",
              ],
              ["形态", d.setup_modes.length + " 项"],
              ["旧版兼容", d.legacy_core_plan ? "沿用" : "关闭"],
            ]}
          />
          <p>
            {selected.map((k) => m.originLabels[k]).join("、") ||
              "未选名单来源"}
          </p>
          <Note warm={!!d.enabled}>
            {m.settingsChanged
              ? "设置已变化，请返回重新读取。"
              : !m.dirty
                ? "当前没有待保存的修改。"
                : d.enabled && !selected.length
                  ? "请选择至少一种名单来源。"
                  : d.enabled
                    ? "保存后按授权在有效时段采样，合并规模和日历由服务端核验。"
                    : "总开关已关闭。保存范围及提醒依据不会单独启动采样。"}
          </Note>
        </Sheet>
      )}
    </div>
  );
}
