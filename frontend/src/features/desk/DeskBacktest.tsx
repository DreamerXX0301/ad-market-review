/** Configuration, history and account tools from the operations prototype. */
import { useState, useEffect } from "react";
import {
  ChartSpline,
  FolderOpen,
  History,
  ListChecks,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Pencil,
} from "lucide-react";
import type { BacktestModel } from "../backtests/Backtests";
import { backtestPriceContext } from "../backtests/backtestPricePresentation";
import { TradeRuleSummary } from "../strategies/TradeRules";
import { num, dateTime, integer } from "../../lib/format";
import { usePageActive, type Row } from "../../lib/api";
import { Loading, ErrorBox, Status } from "../../components/UI";
import DatePicker from "../../components/DatePicker";
import { PendingPurgeJobs } from "../../components/PermanentDeleteDialog";
import { purgeBlocksRestore } from "../../components/permanentDeletePresentation";
import {
  restorationReason,
  deletionReason,
} from "../../components/recyclePresentation";
import {
  Change,
  Fold,
  Head,
  Note,
  Paths,
  Reading,
  Seg,
  Title,
} from "./Prototype";
import { Field, Sheet } from "./DeskControls";
import { backtestChecks, exitOptions, parameters } from "./backtestData";
import { describeRule, periods } from "./ruleData";
import { usePageDrafts } from "./pageDrafts";
import { BacktestAccount, BacktestSummary } from "./DeskBacktestReport";
import "./DeskBacktest.css";

type Props = { model: BacktestModel };
type Panel = "" | "params" | "history" | "check";
type View = BacktestModel["view"];
const preview = import.meta.env.VITE_DESK_PREVIEW === "1";
const labelOf = (r: Row) =>
  r.name +
  " · V" +
  r.version +
  " · " +
  (periods.find(([p]) => p === r.period)?.[1] ?? "周期待核");
const priceLane = (r: Row) =>
  backtestPriceContext(r)?.label || "未复权信号与撮合";
const ma = (r: Row) => (r.exit_ma ? "MA" + r.exit_ma : "不使用");
export default function DeskBacktest({ model: m }: Props) {
  const { view, setView, availability: a, history, r } = m;
  const [versions] = usePageDrafts("stock");
  const draft = versions.find((v) => !v.removed)?.item;
  const [panel, show] = useState<Panel>("");
  const [fromParams, backTo] = useState(false);
  const [mode, curve] = useState("return");
  const active = usePageActive();
  useEffect(() => {
    if (!active) {
      show("");
      m.setLedger(false);
    }
  }, [active, m.setLedger]);
  const { problems, sessions } = backtestChecks(m);
  const ready = m.canRun && !problems.length;
  const close = () => {
    show("");
    m.setLedger(false);
  };
  function choose(next: View) {
    if ((next === "bin") !== m.deletedHistory)
      m.changeHistoryView(next === "bin");
    setView(next);
    close();
  }
  const open = (id: string) => {
    m.setSelectedId(id);
    m.setTab("trades");
    m.setTrade(null);
    choose("report");
  };
  const run = async () => {
    if (preview || !ready || m.busy) return;
    const id = await m.run();
    if (id) open(id);
  };
  const tools = (which: Panel | "ledger") => {
    if (which === "ledger") {
      if (m.deletedHistory) choose("report");
      m.setLedger(true);
    } else {
      backTo(false);
      show(which);
    }
  };
  const dates = (
    [
      ["开始日期", m.start, m.setStart],
      ["结束日期", m.end, m.setEnd],
    ] as const
  ).map(([label, v, change]) => (
    <div className="ui-field" key={label}>
      {label}
      <DatePicker
        ariaLabel={label}
        title={"回测" + label}
        min={a?.min_date}
        max={a?.max_date}
        allowedDates={m.marketDates}
        value={v}
        onChange={change}
        disabled={!a?.min_date || !m.marketDates.length || m.busy || m.checking}
        help="请选择可用范围内的完整交易日。"
      />
    </div>
  ));
  const checkButton = (
    <button
      type="button"
      className="btn gold"
      onClick={() => {
        backTo(panel === "params");
        show("check");
      }}
    >
      <ListChecks size={16} />
      检查表单
    </button>
  );
  const runButton = (
    <button
      type="button"
      className="btn solid"
      disabled={preview || !ready || m.busy}
      onClick={run}
    >
      <Play size={15} />
      {m.busy ? "正在提交" : "运行回测"}
    </button>
  );
  const refresh = (
    <button
      type="button"
      className="icon small"
      aria-label="刷新历史"
      disabled={history.loading || !!m.historyMutation}
      onClick={() => {
        history.reload();
        if (m.selectedId && m.view === "report") m.report.reload();
      }}
    >
      <RefreshCw size={16} />
    </button>
  );
  const listing = <BacktestList model={m} open={open} />;
  const report = m.report.error ? (
    <ErrorBox message={m.report.error} retry={m.report.reload} />
  ) : m.selectedId && m.report.loading && !r ? (
    <Loading />
  ) : r ? (
    <BacktestSummary
      key={r.backtest_id}
      model={m}
      onLedger={() => m.setLedger(true)}
    />
  ) : (
    <>
      <Head title="回测报告">
        <Seg
          label="曲线类型"
          value={mode}
          items={[
            ["return", "累计收益率"],
            ["equity", "账户权益"],
          ]}
          onChange={curve}
        />
      </Head>
      <div className="empty">
        <span className="symbol">
          <ChartSpline />
        </span>
        <h3>暂无回测报告</h3>
        <p>
          {mode === "return"
            ? "累计收益率按实际冻结本金核算，缺少本金时保留为空。"
            : "账户权益与回撤按交易日对齐，期末未平仓按收盘估值。"}
        </p>
        <button
          type="button"
          className="btn solid"
          onClick={() => choose("form")}
        >
          返回配置
        </button>
      </div>
    </>
  );
  return (
    <div className="ui-view ui-bt" data-ui-page="backtest">
      <Title
        title="策略回测"
        sub="独立模拟账户 · 收盘产生信号，下一交易日开盘尝试成交。"
      >
        <Seg
          label="回测视图"
          value={view}
          onChange={choose}
          items={[
            ["form", "配置"],
            ["report", "报告"],
            ["bin", "回收站"],
          ]}
        />
      </Title>
      <Paths
        label="回测工具"
        open={tools}
        items={[
          ["params", "交易与费用", <SlidersHorizontal size={16} />],
          ["history", "任务与历史", <History size={16} />],
          ["ledger", "账户明细", <ListChecks size={16} />],
        ]}
      />
      <div className="leadgrid scope-top">
        <div className="stack">
          {view === "form" ? (
            <section className="card">
              <Head
                title="回测区间"
                side={
                  <span className={"tag " + (ready ? "green" : "amber")}>
                    {m.checking ? "核验中" : ready ? "区间可用" : "待核对"}
                  </span>
                }
              />
              <div className="padx pb stack">
                {m.strategies.error && (
                  <ErrorBox
                    message={m.strategies.error}
                    retry={m.strategies.reload}
                  />
                )}
                <Field
                  label="个股策略"
                  value={m.strategyId}
                  change={m.setStrategyId}
                  disabled={
                    m.busy || !m.strategiesReady || !m.strategyOptions.length
                  }
                  items={
                    m.strategyOptions.length
                      ? m.strategyOptions.map((s) => [
                          s.strategy_id,
                          labelOf(s),
                        ])
                      : [
                          [
                            "",
                            m.strategies.loading
                              ? "正在读取策略"
                              : "请先保存一个个股策略",
                          ],
                        ]
                  }
                />
                <div className="two">{dates}</div>
                <Parameter model={m} spec={parameters[0]} />
                <Note warm={!m.checking && !!problems.length}>
                  {m.checking
                    ? "正在核验交易日历与所需预热…"
                    : problems[0] ||
                      "可用范围 " +
                        a?.min_date +
                        " 至 " +
                        a?.max_date +
                        "，已选 " +
                        sessions +
                        " 个交易日，至少 " +
                        a?.min_sessions +
                        " 个。"}
                  {preview && (
                    <div>本机联调副本支持核验和查阅，任务提交已关闭。</div>
                  )}
                </Note>
                {a && <Bounds model={m} />}
                <div className="wrap">
                  {checkButton}
                  {runButton}
                  <button
                    type="button"
                    className="link"
                    onClick={() => choose("report")}
                  >
                    查看报告
                  </button>
                </div>
                {m.error && <ErrorBox message={m.error} />}
              </div>
            </section>
          ) : view === "bin" ? (
            <section className="card">
              <Head
                title="回收站"
                side={
                  <span className="tag">{history.data?.total ?? "—"} 条</span>
                }
              >
                {refresh}
              </Head>
              <div className="padx pb stack">
                <Note>
                  恢复报告会保留原结果。若所属策略已删除，请先恢复策略。
                </Note>
                <PendingPurgeJobs
                  kind="backtest"
                  refresh={m.historyGeneration}
                  onOpen={m.setPurgeTarget}
                  onChanged={() => m.setHistoryGeneration((v) => v + 1)}
                />
                {listing}
              </div>
            </section>
          ) : (
            <section className="card">{report}</section>
          )}
          {view === "report" && r?.status === "completed" && (
            <section className="card">
              <Head
                title="账户明细"
                side={<span className="sub">未复权撮合</span>}
              />
              <BacktestAccount key={r.backtest_id} model={m} />
            </section>
          )}
        </div>
        <aside className="stack">
          {view === "report" && (
            <section className="card">
              <Head
                title="任务与历史"
                side={
                  <span className="sub">{history.data?.total ?? "—"} 条</span>
                }
              >
                {refresh}
              </Head>
              <div className="padx pb">{listing}</div>
            </section>
          )}
          <section className="card">
            <Head
              title="本次个股草稿"
              side={<span className="tag">{draft ? "仅本页" : "未建立"}</span>}
            />
            <div className="padx pb stack">
              {draft ? (
                <>
                  <b>{draft.name || "未命名"}</b>
                  <p className="sub">
                    {draft.definition &&
                      describeRule(draft.definition, [], draft.period, false)}
                  </p>
                  <Note>
                    运行回测使用已保存的策略版本。要使用草稿，请先在策略管理中保存为策略。
                  </Note>
                </>
              ) : (
                <p className="sub">
                  可在策略管理中保存本页草稿，再回来查看条件和范围。
                </p>
              )}
              <a className="btn" href="#strategy?target_type=stock">
                <Pencil size={15} />
                编辑个股策略
              </a>
            </div>
          </section>
        </aside>
      </div>
      {panel === "params" && (
        <Sheet
          title="交易条件与费用"
          close={close}
          actions={
            <>
              <button
                type="button"
                className="btn"
                disabled={m.busy}
                onClick={() => m.setConfig(m.defaults)}
              >
                恢复默认参数
              </button>
              {checkButton}
            </>
          }
        >
          <div className="clean-fields">
            {parameters.map((s) => (
              <Parameter key={s[0]} model={m} spec={s} />
            ))}
            <Field
              label="收盘跌破退出均线"
              value={String(m.config.exit_ma ?? 0)}
              disabled={m.busy}
              change={(v) =>
                m.setConfig((prev) => ({ ...prev, exit_ma: Number(v) }))
              }
              items={exitOptions.map((k) => [
                String(k),
                k ? "MA" + k : "不使用",
              ])}
            />
          </div>
          <Note>
            1 基点等于 0.01%。止损、止盈填 0
            表示关闭。退出均线按日计算，变更后重新核验可用区间。
          </Note>
        </Sheet>
      )}
      {panel === "check" && (
        <Sheet
          title={
            ready ? "输入范围符合要求" : m.checking ? "核验中" : "请检查输入"
          }
          close={() => (fromParams ? show("params") : close())}
          actions={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => tools("history")}
              >
                查看任务边界
              </button>
              {runButton}
            </>
          }
        >
          {!!problems.length && (
            <Note warm>
              {problems.map((problem) => (
                <div key={problem}>{problem}</div>
              ))}
            </Note>
          )}
          <Reading
            items={[
              ["个股策略", m.chosenStrategy ? labelOf(m.chosenStrategy) : "—"],
              [
                "回测区间",
                m.start && m.end ? m.start + " 至 " + m.end : "—",
                sessions + " 个交易日",
              ],
              ["初始本金", num(m.config.initial_capital) + " 元"],
              [
                "最多持仓 / 目标仓位",
                m.config.max_positions + " 只 / " + m.config.position_pct + "%",
              ],
              ["退出均线", ma(m.config)],
              ["个股草稿", draft?.name || "未建立", "不会自动套用"],
            ]}
          />
          {a && <Bounds model={m} />}
          <Note>
            {preview
              ? "独立副本未开放运行任务。"
              : "确认后提交才会冻结策略、行情和费用，产生独立模拟账户。"}
          </Note>
          {m.error && <ErrorBox message={m.error} />}
        </Sheet>
      )}
      {panel === "history" && (
        <Sheet
          title="回测任务与报告留存"
          close={close}
          actions={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => choose("bin")}
              >
                回收站
              </button>
              <button
                type="button"
                className="btn gold"
                onClick={() => choose("report")}
              >
                查看报告
              </button>
            </>
          }
        >
          <Reading
            items={[
              ["策略", m.chosenStrategy ? labelOf(m.chosenStrategy) : "—"],
              [
                "行情可用性",
                m.checking ? "核验中" : a?.available ? "范围已核验" : "待核对",
              ],
              ["留存记录", history.data?.total ?? "—"],
            ]}
          />
          <Fold title="运行与留存规则">
            <p>
              运行前核对完整交易日、历史身份覆盖与信号预热。任务在本机排队，冻结当时的策略版本、区间与费用。读取失败时先刷新已有任务。
            </p>
            <p>
              任务结束并释放后可移入回收站。永久删除还需再次确认，业务记录移除和文件清理分开查看。
            </p>
          </Fold>
          <div className="spread">
            <b>{m.deletedHistory ? "已移到回收站" : "回测历史"}</b>
            {refresh}
          </div>
          {listing}
        </Sheet>
      )}
      {m.ledger && (
        <Sheet
          title="账户明细"
          close={close}
          actions={
            <button
              type="button"
              className="btn gold"
              onClick={() => choose("report")}
            >
              查看报告
            </button>
          }
        >
          {m.report.error ? (
            <ErrorBox message={m.report.error} retry={m.report.reload} />
          ) : m.selectedId && !r && m.report.loading ? (
            <Loading />
          ) : (
            <BacktestAccount model={m} key={r?.backtest_id} />
          )}
        </Sheet>
      )}
    </div>
  );
}

function Parameter({
  model: m,
  spec: [key, label, min, max, whole],
}: Props & { spec: (typeof parameters)[number] }) {
  return (
    <label className="field">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={whole ? 1 : "any"}
        disabled={m.busy}
        value={m.config[key]}
        onChange={(event) => {
          const value =
            event.currentTarget.value === ""
              ? ""
              : event.currentTarget.valueAsNumber;
          m.setConfig((old) => ({ ...old, [key]: value }));
        }}
      />
    </label>
  );
}
function Bounds({ model: m }: Props) {
  const a = m.availability!;
  const coverage = a.listing_date_coverage;
  return (
    <Fold title="区间与研究边界" meta={a.warmup_bars + " 个周期预热"}>
      <div className="stack">
        <Reading
          items={[
            [
              "完整交易日",
              (a.min_date ?? "—") + " 至 " + (a.max_date ?? "—"),
              "至少 " + a.min_sessions + " 日",
            ],
            [
              "上市日已知 / 股票",
              coverage
                ? integer(coverage.known_listing_date_count) +
                  " / " +
                  integer(coverage.observed_stock_count)
                : "待核验",
              "历史身份仍需逐股核对",
            ],
            ["信号与撮合", priceLane(a), "每日退出均线 · " + ma(a)],
          ]}
        />
        {m.chosenStrategy?.definition && (
          <p>
            {describeRule(
              m.chosenStrategy.definition,
              [],
              m.chosenStrategy.period,
              false,
            )}
          </p>
        )}
        <TradeRuleSummary config={m.config} value={a.trade_rules} />
        {a.warnings?.map((w: string, i: number) => (
          <p key={i} className="sub">
            {w}
          </p>
        ))}
        <Fold title="完整样本与验收字段">
          <pre className="ui-bt-json">{JSON.stringify(a, null, 2)}</pre>
        </Fold>
      </div>
    </Fold>
  );
}
function BacktestList({
  model: m,
  open,
}: Props & { open: (id: string) => void }) {
  const {
    history: h,
    historyRows: rows,
    historyOffset: offset,
    setHistoryOffset: move,
    deletedHistory: deleted,
    historyMutation: mutating,
  } = m;
  return (
    <div className="stack ui-bt-history">
      {m.historyActionError && !m.deleteTarget && (
        <ErrorBox message={m.historyActionError} />
      )}
      {h.error ? (
        <ErrorBox message={h.error} retry={h.reload} />
      ) : h.loading && !h.data ? (
        <Loading />
      ) : !rows.length ? (
        <div className="empty">
          <FolderOpen />
          <h3>{deleted ? "回收站为空" : "暂无历史"}</h3>
          <p>
            {deleted
              ? "移入回收站的回测会在这里显示。"
              : "提交后的任务和报告将在这里留存。"}
          </p>
        </div>
      ) : (
        rows.map((r) => {
          const id = r.backtest_id,
            blocked = purgeBlocksRestore(r.active_purge)
              ? "请先查看永久删除清理状态"
              : deleted
                ? restorationReason(r)
                : deletionReason(r);
          return (
            <div
              key={id}
              className={
                "ui-bt-entry" + (!deleted && id === m.selectedId ? " on" : "")
              }
            >
              <div className="spread wrap">
                <b>
                  {r.strategy_name || "策略回测"} · V{r.strategy_version}
                </b>
                <Status value={r.status} />
              </div>
              <div className="spread wrap">
                <small>
                  {r.start_date} 至 {r.end_date}
                </small>
                <Change value={r.stats?.total_return} />
              </div>
              <small className="sub">
                {deleted ? "删除于 " : "创建于 "}
                {dateTime(deleted ? r.deleted_at_ms : r.created_at_ms)} ·{" "}
                {priceLane(r)}
              </small>
              <div className="wrap">
                {!deleted && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => open(id)}
                  >
                    {r.status === "completed" ? "打开报告" : "查看任务"}
                  </button>
                )}
                <button
                  type="button"
                  className="link"
                  title={blocked || undefined}
                  disabled={!!mutating || !!blocked}
                  onClick={() => {
                    m.setHistoryActionError("");
                    if (deleted) m.recycleBacktest(r, true);
                    else m.setDeleteTarget(r);
                  }}
                >
                  {deleted ? "恢复回测" : "删除回测"}
                </button>
                {deleted && (
                  <button
                    type="button"
                    className="link"
                    disabled={!!mutating}
                    onClick={() =>
                      m.setPurgeTarget({
                        kind: "backtest",
                        name: "回测 " + id,
                        id,
                        purgeId: r.active_purge?.purge_id,
                      })
                    }
                  >
                    {r.active_purge ? "查看清理" : "永久删除"}
                  </button>
                )}
              </div>
              {blocked && <small className="sub">{blocked}</small>}
            </div>
          );
        })
      )}
      {(offset > 0 || h.data?.has_more) && (
        <div className="wrap">
          <button
            type="button"
            className="btn small"
            disabled={h.loading || !!mutating || !offset}
            onClick={() => move(offset - 25)}
          >
            上一页
          </button>
          <span>第 {offset / 25 + 1} 页</span>
          <button
            type="button"
            className="btn small"
            disabled={h.loading || !!mutating || !h.data?.has_more}
            onClick={() => move(offset + 25)}
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}
