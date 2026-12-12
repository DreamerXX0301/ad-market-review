import { useContext, useMemo, useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { Status } from "../../components/UI";
import { lazyView } from "../../components/LazyView";
import { frozenInitialCapital } from "../../components/equityCurve";
import { createStockNavigation } from "../../components/stockNavigation";
import { integer, num } from "../../lib/format";
import type { Row } from "../../lib/api";
import type { BacktestModel } from "../backtests/Backtests";
import { backtestPriceContext } from "../backtests/backtestPricePresentation";
import { TradeRuleSummary } from "../strategies/TradeRules";
import { summarizeChecks } from "../strategies/Conditions";
import { Change, DataRows, Fold, Head, Note, Reading } from "./Prototype";
import { Field, Pills, Sheet } from "./DeskControls";
import { DeskSessionContext } from "./DeskSession";
import { describeRule } from "./ruleData";
import type { SortField } from "./tableOrder";
import { ledgerNames, ledgerOf, orderLabels, parameters } from "./backtestData";

const Curve = lazyView(() => import("../backtests/EquityChart"));
type Props = { model: BacktestModel };
const rate = (v: unknown) => (Number.isFinite(v) ? num(v) + "%" : "—");
const signed = (v: number) => (
  <span className={v > 0 ? "up" : v < 0 ? "dn" : "flat"}>{num(v)}</span>
);
const feeNote = "成交价格已计入滑点。费用为实际模拟扣款，卖出含税。";
const explanations = {
  trades: "胜率和盈亏比只用闭合交易，平手单独计数。",
  orders: "信号日与执行日分开记录，拒绝与未成交不计入成交。",
  fills: feeNote,
  positions: "期末不强制平仓。持仓按收盘价估值，现金计入权益。",
};
export function BacktestSummary({
  model: m,
  onLedger,
}: Props & { onLedger: () => void }) {
  const r = m.r!,
    s = r.stats ?? {},
    capital = frozenInitialCapital(r);
  const [expanded, show] = useState(false);
  const quality = r.data_quality,
    scope = r.strategy_snapshot,
    ctx = backtestPriceContext(r);
  const current = ["pending", "queued", "running"].includes(r.status);
  return (
    <>
      <Head title="回测报告" side={<Status value={r.status} />}>
        <button
          type="button"
          className="icon small"
          aria-label="刷新报告"
          disabled={m.report.loading}
          onClick={m.report.reload}
        >
          <RefreshCw size={15} />
        </button>
      </Head>
      <div className="padx pb stack">
        <div className="spread wrap">
          <b>
            {r.strategy_name} · V{r.strategy_version}
          </b>
          <span className="sub">
            {r.start_date} 至 {r.end_date}
          </span>
        </div>
        {r.status !== "completed" ? (
          <>
            {current && (
              <progress
                aria-label="回测任务进度"
                max={100}
                value={r.task_percent ?? undefined}
              />
            )}
            <Note warm={!current}>
              {r.error ||
                r.message ||
                (current
                  ? (r.task_phase || "等待执行") +
                    (Number.isFinite(r.task_percent)
                      ? " · " + r.task_percent + "%"
                      : "") +
                    "，可稍后从历史重新打开。"
                  : "任务已停止，暂无完整报告。")}
            </Note>
          </>
        ) : (
          <>
            <Reading
              items={[
                ["总收益", <Change value={s.total_return} />],
                ["年化收益", <Change value={s.annual_return} />],
                [
                  "最大回撤",
                  <span className="dn">{rate(s.max_drawdown)}</span>,
                ],
                ["胜率", rate(s.win_rate)],
                [
                  "盈亏比",
                  num(s.payoff_ratio),
                  s.payoff_ratio == null ? "盈亏样本不足" : null,
                ],
                [
                  "交易数",
                  integer(s.trade_count),
                  "平手 " + integer(s.breakeven) + " 笔",
                ],
                ["最终权益", num(s.final_equity) + " 元"],
                ["累计费用", num(s.total_fees) + " 元"],
              ]}
            />
            <div className="spread wrap">
              <b>收益率、账户权益与回撤</b>
              <span className="sub">初始权益 {num(capital.value)} 元</span>
            </div>
            {capital.configMismatch && (
              <Note warm>初始资金与配置不一致，采用报告中实际冻结的本金。</Note>
            )}
            <Curve
              rows={r.equity || r.curve || []}
              initialCapital={capital.value}
            />
            <div className="spread wrap">
              <small className="sub">
                受限研究样本 · {integer(quality?.eligible_symbols)} /{" "}
                {integer(quality?.total_symbols)} 只 ·{" "}
                {ctx?.label || "未复权信号与撮合"}
              </small>
              <button type="button" className="link" onClick={onLedger}>
                逐笔核对
              </button>
            </div>
          </>
        )}
        <Fold
          title="本次数据范围与研究限制"
          meta={
            r.range_acceptance?.calendar_sessions != null
              ? r.range_acceptance.calendar_sessions + " 个交易日"
              : null
          }
        >
          <div className="stack">
            {ctx && <p className="sub">{ctx.reason}</p>}
            {scope?.definition && (
              <p>
                冻结条件 ·{" "}
                {describeRule(scope.definition, [], scope.period, false)}
              </p>
            )}
            <TradeRuleSummary value={r.trade_rules} config={r.config} />
            <Reading
              items={[
                ...parameters.map(
                  ([k, label]) => [label, r.config?.[k]] as [string, number],
                ),
                [
                  "每日退出均线",
                  r.config?.exit_ma ? "MA" + r.config.exit_ma : "不使用",
                ],
              ]}
            />
            {r.warnings?.map((w: string, i: number) => (
              <p key={i} className="sub">
                {w}
              </p>
            ))}
            <details
              className="sheetfold"
              onToggle={(e) => show(e.currentTarget.open)}
            >
              <summary>完整样本与验收字段</summary>
              {expanded && (
                <pre className="ui-bt-json">
                  {JSON.stringify(
                    {
                      backtest_id: r.backtest_id,
                      engine_version: r.engine_version,
                      range_acceptance: r.range_acceptance,
                      warmup_contract: r.warmup_contract,
                      strategy_snapshot: scope,
                      input_snapshots: r.input_snapshots,
                      execution_model: r.execution_model,
                      data_quality: quality,
                    },
                    null,
                    2,
                  )}
                </pre>
              )}
            </details>
          </div>
        </Fold>
      </div>
    </>
  );
}

const stockKey = (r: Row) => r.name || r.instrument_id;
const orderSide = (r: Row) =>
  r.side === "buy" ? "买入" : r.side === "sell" ? "卖出" : null;
const ledgerColumns: Record<
  keyof ReturnType<typeof ledgerOf>,
  SortField<Row>[]
> = {
  trades: [
    stockKey,
    (r) => r.entry_date,
    (r) => r.exit_date,
    (r) => r.entry_price,
    (r) => r.exit_price,
    (r) => r.quantity,
    (r) => r.net_pnl,
    (r) => r.return_pct,
    (r) => r.exit_reason,
    null,
  ],
  orders: [
    stockKey,
    (r) => r.signal_date,
    (r) => r.date,
    orderSide,
    (r) => r.quantity,
    (r) => orderLabels[r.status] || r.status,
    (r) => r.price,
    (r) => r.reason,
    null,
  ],
  fills: [
    stockKey,
    (r) => r.signal_date,
    (r) => r.date,
    orderSide,
    (r) => r.price,
    (r) => r.quantity,
    (r) => r.gross,
    (r) => r.fee,
    (r) => r.order_id,
    null,
  ],
  positions: [
    stockKey,
    (r) => r.entry_date,
    (r) => r.trading_age,
    (r) => r.quantity,
    (r) => r.close,
    (r) => r.market_value,
    (r) => r.unrealized_pnl,
    null,
  ],
};
export function BacktestAccount({ model: m }: Props) {
  const r = m.r;
  const session = useContext(DeskSessionContext);
  const [state, filter] = useState("all");
  const [detail, show] = useState<Row | null>(null);
  const groups = useMemo(() => ledgerOf(r ?? {}), [r]);
  const tab = m.tab as keyof typeof groups;
  const rows = groups[tab];
  const filtered = useMemo(
    () =>
      tab === "orders" && state !== "all"
        ? rows.filter((o) => o.status === state)
        : rows,
    [state, tab, rows],
  );
  const labels = ledgerNames.map(
    ([id, name]) =>
      [
        id,
        name +
          (r?.status === "completed" ? " " + integer(groups[id].length) : ""),
      ] as const,
  );
  const headers = {
    trades: [
      "股票",
      "买入日",
      "卖出日",
      "买入价",
      "卖出价",
      "股数",
      "净盈亏",
      "收益率",
      "退出原因",
      "详情",
    ],
    orders: [
      "股票",
      "信号日",
      "记录日",
      "方向",
      "委托股数",
      "状态",
      "价格",
      "原因",
      "详情",
    ],
    fills: [
      "股票",
      "信号日",
      "成交日",
      "方向",
      "成交价",
      "股数",
      "金额",
      "费用",
      "委托",
      "详情",
    ],
    positions: [
      "股票",
      "买入日",
      "持有交易日",
      "股数",
      "收盘价",
      "市值",
      "浮动盈亏",
      "详情",
    ],
  };
  function cells(o: Row, _: number, ordered: readonly Row[]) {
    const day = o.date || o.exit_date;
    const side = orderSide(o) ?? "—";
    const stock = (
      <button
        type="button"
        className="s-name"
        disabled={!session || !day || !o.instrument_id}
        onClick={() =>
          session?.onChart(
            o.instrument_id,
            day,
            createStockNavigation(
              ordered.filter((s) => (s.date || s.exit_date) === day),
              {
                source: "strategy",
                label: "模拟账户 · " + day,
                asOf: day,
                maxChartDate: day,
                initialPriceBasis: "none",
                scopeKey: [r?.backtest_id, tab, state, day].join("|"),
              },
            ),
          )
        }
      >
        <b>{o.name || o.instrument_id}</b>
        <small>{o.code}</small>
      </button>
    );
    const more = (
      <button type="button" className="link" onClick={() => show(o)}>
        逐笔依据
      </button>
    );
    switch (tab) {
      case "trades":
        return [
          stock,
          o.entry_date,
          o.exit_date,
          num(o.entry_price),
          num(o.exit_price),
          integer(o.quantity),
          signed(o.net_pnl),
          <Change value={o.return_pct} />,
          o.exit_reason,
          more,
        ];
      case "orders":
        return [
          stock,
          o.signal_date,
          o.date,
          side,
          integer(o.quantity),
          <span className={"tag " + (o.status === "rejected" ? "amber" : "")}>
            {orderLabels[o.status] || o.status}
          </span>,
          num(o.price),
          o.reason,
          more,
        ];
      case "fills":
        return [
          stock,
          o.signal_date,
          o.date,
          side,
          num(o.price),
          integer(o.quantity),
          num(o.gross),
          num(o.fee),
          o.order_id,
          more,
        ];
      case "positions":
        return [
          stock,
          o.entry_date,
          integer(o.trading_age),
          integer(o.quantity),
          num(o.close),
          num(o.market_value),
          signed(o.unrealized_pnl),
          more,
        ];
    }
  }
  return (
    <div className="stack ui-bt-account">
      <div className="padx stack">
        <div className="spread wrap">
          <Pills
            label="账户分类"
            value={tab}
            items={labels}
            change={m.setTab}
          />
          {tab === "orders" && (
            <Field
              label="委托状态"
              short
              value={state}
              change={filter}
              items={[
                ["all", "全部状态"],
                ...Object.entries(orderLabels).map(([k, v]) => [k, v] as const),
              ]}
            />
          )}
        </div>
        <Note>{explanations[tab]}</Note>
      </div>
      {r?.status === "completed" ? (
        <>
          <DataRows
            key={r.backtest_id + tab + state}
            sortBy={ledgerColumns[tab]}
            caption={ledgerNames.find(([k]) => k === tab)![1]}
            heads={headers[tab]}
            rows={filtered}
            rowKey={(o, i) => o.fill_id || o.order_id || String(i)}
            cells={cells}
            empty={<p className="padx pb sub">该范围内暂无记录。</p>}
          />
          {tab === "positions" && (
            <div className="padx pb sub">
              期末现金 {num(r.equity?.at(-1)?.cash)} 元 · 未实现盈亏{" "}
              {signed(r.stats?.unrealized_pnl)} 元
            </div>
          )}
        </>
      ) : (
        <div className="empty">
          <History />
          <h3>{r ? "当前任务尚无完整报告" : "暂无账户记录"}</h3>
          <p>{headers[tab].join(" · ")}</p>
        </div>
      )}
      {detail && r && (
        <Entry row={detail} report={r} close={() => show(null)} />
      )}
    </div>
  );
}

function Entry({
  row: o,
  report: r,
  close,
}: {
  row: Row;
  report: Row;
  close: () => void;
}) {
  const fills = (r.fills || []).filter(
    (f: Row) => f.instrument_id === o.instrument_id,
  );
  const entry = fills.find(
    (f: Row) => f.date === o.entry_date && f.side === "buy",
  );
  const exit = fills.find(
    (f: Row) => f.date === o.exit_date && f.side === "sell",
  );
  const events: Row[] = o.entry_date ? [entry, exit].filter(Boolean) : [o];
  return (
    <Sheet title={"逐笔交易 · " + (o.name || o.instrument_id)} close={close}>
      <Reading
        items={[
          ["数量", integer(o.quantity) + " 股"],
          ...(o.entry_date
            ? ([
                ["买入价", num(o.entry_price ?? entry?.price)],
                ["买入费用", num(o.entry_fee ?? entry?.fee)],
              ] as [string, string][])
            : []),
          ...(o.exit_date
            ? ([
                ["卖出价", num(o.exit_price)],
                ["卖出费用", num(o.exit_fee)],
                ["净盈亏", signed(o.net_pnl)],
                ["收益率", <Change value={o.return_pct} />],
              ] as [string, React.ReactNode][])
            : []),
        ]}
      />
      {events.map((e, i) => (
        <section className="card" key={i}>
          <Head
            title={
              (e.side === "buy" ? "买入" : "卖出") +
              " · " +
              (orderLabels[e.status] || e.status)
            }
            side={<span className="sub">{e.order_id}</span>}
          />
          <div className="padx pb stack">
            <p>
              信号日 {e.signal_date ?? "—"} · 记录日 {e.date ?? "—"} ·{" "}
              {e.reason}
            </p>
            <p className="sub">
              成交价 {num(e.price)} 元 · 费用 {num(e.fee)} 元
            </p>
            {e.checks &&
              !(
                o.entry_date &&
                (e.side === "buy" ? o.entry_checks : o.exit_checks)
              ) && <p>{summarizeChecks(e.checks, false, 100)}</p>}
          </div>
        </section>
      ))}
      {o.entry_checks && (
        <p>买入触发依据 · {summarizeChecks(o.entry_checks, false, 100)}</p>
      )}
      {o.exit_checks && (
        <p>卖出触发依据 · {summarizeChecks(o.exit_checks, false, 100)}</p>
      )}
      {o.exit_reason && <p>退出原因 · {o.exit_reason}</p>}
      {o.trading_age != null && (
        <p>
          持有 {o.trading_age} 个交易日 · 期末市值 {num(o.market_value)} 元 ·
          浮动盈亏 {signed(o.unrealized_pnl)} 元
        </p>
      )}
      <Note>
        买卖佣金 {r.config?.commission_bps} 基点，最低{" "}
        {num(r.config?.min_commission)} 元。卖出税费 {r.config?.sell_tax_bps}{" "}
        基点，滑点 {r.config?.slippage_bps} 基点。{feeNote}
      </Note>
      <Fold title="冻结账本字段">
        <pre className="ui-bt-json">{JSON.stringify(o, null, 2)}</pre>
      </Fold>
    </Sheet>
  );
}
