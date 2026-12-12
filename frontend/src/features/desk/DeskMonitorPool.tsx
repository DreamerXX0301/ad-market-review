import { useEffect, useMemo, useRef, useState } from "react";
import { Radar, Star, Target, SlidersHorizontal } from "lucide-react";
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
import { orderRows, type SortField, type TableOrder } from "./tableOrder";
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
  return (
    <Sheet title={r.name + " · 采样与依据"} close={close}>
      <div className="spread wrap">
        <b>
          {r.instrument_id} · {r.board_label || "板型待核验"}
        </b>
        <span className="sub">
          {origins(m, r)} · {integer(r.strategy_count)} 个策略
        </span>
      </div>
      <Reading
        items={[
          ["最近采样", num(r.latest_price), <Change value={r.change_pct} />],
          [
            "正式收盘",
            num(r.close?.price),
            <Change value={r.close?.change_pct} />,
          ],
          ["近 30 日", <Change value={r.change_30d_pct} />],
          ["年内涨幅", <Change value={r.return_ytd_pct} />],
          ["年内涨停", integer(r.limit_up_ytd)],
        ]}
      />
      <Note>
        {r.reason || monitorType("stock", r.state).label} · 采样{" "}
        {m.monitorTime(r.last_observed_at_ms)} · 来源批次{" "}
        {m.monitorTime(r.source_time_ms)}。证券报价时刻独立核验。
      </Note>
      <h3>形态与量能</h3>
      <p>
        {r.setup_label || "形态待核"} · {r.setup_reason || "形态依据待核验"} ·{" "}
        {monitorVolumePace(r.volume_pace) || "量能节奏待核验"}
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
          <span className="ui-wrap">{t.confirmation_reason || "待核验"}</span>,
        ]}
        empty={<Note>暂无可核验的关键位。</Note>}
      />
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
const stockSort: SortField<Row>[] = [
  (r) => r.name,
  (r) => r.latest_price,
  (r) => r.change_pct,
  (r) => (r.latest_price != null ? r.last_observed_at_ms : null),
  (r) => r.close?.price,
  (r) => r.close?.change_pct,
  (r) => r.strategy_count,
  (r) => (r.state === "pending" ? null : r.level_count),
  (r) =>
    r.state === "pending" || r.state === "unknown"
      ? null
      : [
          r.setup_label,
          monitorVolumePace(r.volume_pace),
          r.intraday_weakness?.label,
        ]
          .filter(Boolean)
          .join(" "),
  (r) => monitorType("stock", r.state).label,
];
export function MonitorRoster({ model: m }: Props) {
  const [order, sort] = useState<TableOrder>({ column: -2, direction: "desc" });
  const rows = useMemo(
    () =>
      orderRows(
        m.visibleStocks,
        order.column === -1
          ? (r) => monitorTopicOrder(m, r)
          : stockSort[order.column],
        order.direction,
      ),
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
  const [selected, select] = useState("");
  const chosen = rows.find((r) => r.instrument_id === selected);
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
  return (
    <div className="stack mon-roster">
      <section className="card">
        <Head
          title="监控范围"
          side={
            <span className="tag">
              匹配 {m.stocksReady ? integer(rows.length) : "—"} 只
            </span>
          }
        >
          <button
            className="btn small"
            type="button"
            onClick={() => m.setView("settings")}
          >
            <SlidersHorizontal size={14} />
            采集设置
          </button>
        </Head>
        <div className="padx pb stack">
          <MonitorTools model={m} />
          <div className="elastic">
            <Field
              short
              label="采样状态"
              value={m.pickedStockState}
              change={m.setStockState}
              items={[
                ["all", "全部状态 · " + integer(m.matchingStocks.length)],
                ...monitorTypeOptions(
                  "stock",
                  m.matchingStocks.map((r) => r.state),
                ).map(
                  (t) => [t.key, t.label + " · " + integer(t.count)] as const,
                ),
              ]}
            />
            <Field
              short
              label="战术形态"
              disabled={!m.hasStockSetups}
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
            <button
              type="button"
              className="link"
              onClick={() => {
                m.setStockState("default");
                m.setStockSetup("all");
              }}
            >
              返回默认
            </button>
          </div>
          {m.pausedStockSetup && (
            <Note>
              该范围暂无可核对的形态，已暂停“{m.pausedStockSetup.label}”筛选。
            </Note>
          )}
          <Note warm={m.showingLastStockRead}>
            {m.showingLastStockRead
              ? "刷新失败，正在显示上次读取的同日名单。"
              : m.stockNotice.title}
            {m.stockNotice.reason && " · " + m.stockNotice.reason}{" "}
            {m.stockRefreshing && "更新中…"}
          </Note>
        </div>
        <div ref={ref}>
          {m.stocksReady && (
            <DataRows
              caption="监控股票"
              related={(r) => <MonTopics model={m} row={r} />}
              heads={[
                "股票",
                "采样价",
                "采样涨幅",
                "采样时间",
                "正式收盘",
                "收盘涨幅",
                "策略数",
                "盘中价位",
                "形态与量能",
                "状态",
              ]}
              size={size}
              sortBy={stockSort}
              sortRelated={(r) => monitorTopicOrder(m, r)}
              sortControl={{
                ...order,
                onChange: (column, direction) => sort({ column, direction }),
              }}
              rows={rows.slice(offset, offset + size)}
              rowKey={(r) => r.instrument_id}
              reset={m.resetFilters}
              cells={(r) => {
                const type = monitorType("stock", r.state);
                return [
                  <div className="ui-kv left">
                    <MonName model={m} row={r} rows={rows} />
                    <small>{origins(m, r)}</small>
                  </div>,
                  num(r.latest_price),
                  <Change value={r.change_pct} />,
                  r.latest_price != null && r.last_observed_at_ms
                    ? timeAt(r.last_observed_at_ms)
                    : "—",
                  num(r.close?.price),
                  <Change value={r.close?.change_pct} />,
                  integer(r.strategy_count),
                  r.state === "pending" ? "—" : integer(r.level_count),
                  <div className="ui-kv end">
                    {r.state === "pending"
                      ? "待采样"
                      : r.state === "unknown"
                        ? "待核对"
                        : r.setup_label || "—"}
                    {monitorVolumePace(r.volume_pace) && (
                      <small>{monitorVolumePace(r.volume_pace)}</small>
                    )}
                    {r.intraday_weakness && (
                      <span className="tag amber">
                        {r.intraday_weakness.label}
                      </span>
                    )}
                  </div>,
                  <button
                    type="button"
                    className={"btn small mon-state " + type.tone}
                    title={r.reason || "查看采样依据"}
                    onClick={() => select(r.instrument_id)}
                  >
                    {type.label}
                  </button>,
                ];
              }}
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
      <div className="mon-summary">
        <div className="card go-card">
          <Destination
            title="我的自选"
            sub="调整名单，检查自选加入基准与提醒。"
            href="#watchlist"
            icon={<Star size={18} />}
          />
        </div>
        <section className="card pad stack">
          <h2>{m.stockDay} · 合并去重</h2>
          <Reading
            items={[
              ["完整名单", integer(counts?.stocks)],
              ["入围", integer(counts?.eligible)],
              ["超限未入围", integer(counts?.excluded)],
              ["行情依据", m.chartAsOf],
            ]}
          />
          <p className="sub">
            {m.stockData?.status?.reason} {m.stockData?.notice}
          </p>
        </section>
      </div>
      {chosen && (
        <ItemEvidence
          model={m}
          row={chosen}
          rows={rows}
          close={() => select("")}
        />
      )}
    </div>
  );
}

export function MonitorBoardView({ model: m }: Props) {
  const board = m.boardSnapshot,
    rows = m.visibleBoardObservations;
  const types = monitorTypeOptions(
    "board",
    m.matchingBoardObservations.map((r) => r.board_observation_type),
  ).filter((t) => t.key !== "unknown");
  const available = !!(
    board &&
    (board.observed_at || board.snapshot_id || board.items?.length)
  );
  return (
    <section className="card pad stack">
      <div className="spread wrap">
        <h2>板况观察</h2>
        <Field
          label="展示优先级"
          short
          value={m.boardMode}
          change={(v) => {
            m.setBoardMode(v);
            m.setBoardObservation("all");
          }}
          items={[
            ["auto", "正式收盘优先"],
            ["intraday", "盘中采样优先"],
          ]}
        />
      </div>
      <MonitorTools model={m} />
      <div className="mon-boards">
        {[
          ...types,
          { key: "unknown", label: "待核", tone: "neutral", count: 0 },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            className={
              "report-chunk" + (t.key === m.boardObservation ? " active" : "")
            }
            disabled={t.key === "unknown" || !available}
            aria-pressed={m.boardObservation === t.key}
            onClick={() =>
              m.setBoardObservation(
                m.boardObservation === t.key ? "all" : t.key,
              )
            }
          >
            <small>{t.label}</small>
            <strong
              className={
                t.tone === "up"
                  ? "up"
                  : t.tone === "down"
                    ? "dn"
                    : t.tone === "warn"
                      ? "mon-warn"
                      : ""
              }
            >
              {available && t.key !== "unknown" ? integer(t.count) : "—"}
            </strong>
          </button>
        ))}
      </div>
      {m.boards.error ? (
        <ErrorBox message={m.boards.error} retry={m.boards.reload} />
      ) : m.boards.loading && !board ? (
        <Loading />
      ) : board ? (
        <>
          <div className="ui-links">
            {m.day} · {board.source_label} ·{" "}
            {board.published_at || board.observed_at || "时间待核验"}
          </div>
          <Note>
            {board.notice}{" "}
            仅计算当前监控名单中已有证据的条目，待核数量不从名单总数倒推。盘中走弱与收盘价区分别复核。
          </Note>
          {available && (
            <DataRows
              key={m.boardObservation}
              caption="监控名单板况"
              sortRelated={(r) => monitorTopicOrder(m, r)}
              related={(r) => <MonTopics model={m} row={r} />}
              heads={[
                "股票",
                "板况",
                "依据时间",
                "采样价",
                "采样涨幅",
                "收盘",
                "收盘涨幅",
                "盘中走弱",
              ]}
              rows={rows}
              rowKey={(r) => r.instrument_id + r.board_observation_type}
              sortBy={[
                (r) => r.name,
                (r) => monitorType("board", r.board_observation_type).label,
                (r) =>
                  m.closingBoards ? r.close?.date : r.board_observed_at_ms,
                (r) => r.latest_price,
                (r) => r.change_pct,
                (r) => r.close?.price,
                (r) => r.close?.change_pct,
                (r) => r.intraday_weakness?.label,
              ]}
              cells={(r, _i, ordered) => {
                const t = monitorType("board", r.board_observation_type);
                return [
                  <MonName model={m} row={r} rows={ordered} />,
                  <span
                    className={
                      "tag " +
                      (t.tone === "up"
                        ? "u"
                        : t.tone === "down"
                          ? "d"
                          : "amber")
                    }
                  >
                    {t.label}
                    {r.close?.board_count === 1 && t.key === "sealed"
                      ? " · 首板"
                      : ""}
                  </span>,
                  m.closingBoards
                    ? r.close?.date
                    : timeAt(r.board_observed_at_ms),
                  num(r.latest_price),
                  <Change value={r.change_pct} />,
                  num(r.close?.price),
                  <Change value={r.close?.change_pct} />,
                  r.intraday_weakness?.label,
                ];
              }}
            />
          )}
        </>
      ) : (
        <Note warm>当前服务日期或板况模式已变化，请刷新后重试。</Note>
      )}
      <div className="elastic">
        <button
          type="button"
          className="btn solid"
          onClick={() => m.setView("events")}
        >
          核对当日提醒
        </button>
        <a href="#intraday" className="btn">
          转看全市场板况
        </a>
      </div>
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
            title="独立核心观察"
            href="#core-observation"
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
