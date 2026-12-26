import { useRef, useState } from "react";
import { splitUniverse } from "../strategies/Universe";
import {
  describeDraftRule,
  examples,
  newWriterDraft,
  scopeText,
} from "../strategies/strategyDraft";
import {
  Copy,
  FilePenLine,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Row } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import { deletionReason } from "../../components/recyclePresentation";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { integer } from "../../lib/format";
import {
  sectorKindLabel,
  sectorPeriodLabel,
  sectorRuleText,
} from "../sector/sectorPresentation";
import { requestedPriceBasisLabel } from "../strategies/strategyPriceBasis";
import { ruleCount, historyRuleSummary } from "../strategies/historicalRules";
import { fieldLabel } from "../strategies/Conditions";
import StrategyAutomation from "../strategies/StrategyAutomation";
import StrategyBatchToolbar from "../strategies/StrategyBatchToolbar";
import { DataRows, FindInput, Head, Note } from "./Prototype";
import { Field, Sheet } from "./DeskControls";
import type { StrategyModel } from "./DeskStrategy";
import StrategyResults from "./DeskStrategyResults";
import type { DraftVersion } from "./pageDrafts";
import {
  directoryColumns,
  strategyOrdering,
  usesZoneWatch,
  type StrategyPage,
} from "./DeskStrategyWorkflow";

type Props = {
  model: StrategyModel;
  versions: DraftVersion[];
  toggleDraft: (id: number) => void;
  page: Exclude<StrategyPage, "editor">;
  navigate: (page: StrategyPage, id?: string) => void;
  replace: (label: string, item?: Row, forward?: boolean) => void;
  copy: (r: Row) => void;
};

function DraftList({
  page,
  model: m,
  versions,
  navigate,
  toggleDraft,
  replace,
  copy,
}: Props) {
  const stock = "runGate" in m;
  const [pending, ask] = useState<DraftVersion>();
  const removed = page === "bin";
  const shown = versions.filter((v) => v.removed === removed);
  const summary = (r: Row) =>
    stock
      ? historyRuleSummary(r.definition, fieldLabel)
      : sectorRuleText(r.definition, m.fields, r.period);
  return (
    <>
      {removed && stock && (
        <div className="card pad spread wrap">
          <div>
            <h2>已删除的个股策略</h2>
            <p className="sub">可恢复策略并核对关联回测。</p>
          </div>
          <button
            type="button"
            className="btn solid"
            onClick={() => {
              m.setTrashOffset(0);
              m.setTrashOpen(true);
              m.setRecycleError("");
            }}
          >
            打开已删除策略与关联回测
          </button>
        </div>
      )}
      <section className="card">
        <Head
          title={(removed ? "已移除草稿" : "本页草稿") + " · " + shown.length}
          side={<span className="tag amber">刷新后清空</span>}
        >
          {!removed && (
            <button
              type="button"
              className="btn small"
              onClick={() => navigate("editor")}
            >
              <FilePenLine size={15} />
              返回编辑
            </button>
          )}
        </Head>
        <div className="padx pb vlist">
          {shown.map(({ item: r, index }) => (
            <div className="report-chunk" key={index}>
              <div className="spread wrap">
                <b>
                  {r.name || "未命名"} · 本页 V{index}
                </b>
                <div className="elastic">
                  {removed ? (
                    <button
                      type="button"
                      className="link"
                      onClick={() => toggleDraft(index)}
                    >
                      恢复至草稿
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          replace("恢复草稿", { ...r, page_version: index })
                        }
                      >
                        恢复草稿
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => copy(r)}
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        className="icon small"
                        aria-label={"移除草稿 " + (r.name || "未命名")}
                        onClick={() => ask({ index, item: r, removed })}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <details className="sheetfold">
                <summary>
                  <span>预览规则</span>
                  <span className="meta">
                    {sectorPeriodLabel(r.period)} · {ruleCount(r.definition)} 条
                  </span>
                </summary>
                <div className="inside">
                  <p>{summary(r)}</p>
                </div>
              </details>
            </div>
          ))}
          {!shown.length && (
            <p className="sub">
              {removed
                ? "本页没有已移除的草稿。"
                : "还没有草稿。在「策略编辑」里点「保存本页草稿」，就能在这里恢复或复制。"}
              {removed && !stock && " 板块回收站只保留本页移除的草稿。"}
            </p>
          )}
        </div>
      </section>
      {pending && (
        <Sheet
          title="移除本页草稿"
          wide={false}
          close={() => ask(undefined)}
          back="取消"
          actions={
            <button
              type="button"
              className="btn solid"
              onClick={() => {
                toggleDraft(pending.index);
                ask(undefined);
              }}
            >
              移入回收站
            </button>
          }
        >
          <p>
            可从本页回收站恢复「{pending.item.name || "未命名"} · 本页 V
            {pending.index}」。当前编辑、已保存策略和历史结果都会保留。
          </p>
        </Sheet>
      )}
    </>
  );
}

function Directory({ model: m, navigate, replace, copy, page }: Props) {
  const stock = "runGate" in m;
  const batchMode = page === "batch";
  const rulePreview = (strategy: Row) => {
    const { universe, definition } = stock
      ? splitUniverse(strategy.definition)
      : { universe: null, definition: strategy.definition };
    const scope =
      universe && (universe.mode !== "all" || universe.st !== "all")
        ? scopeText({ universe })
        : "";
    const rules: Row[] =
      definition.all ||
      definition.any ||
      (Object.keys(definition).length ? [definition] : []);
    const description = rules
      .map((rule) => describeDraftRule(rule, m.fields ?? [], strategy))
      .join(definition.any ? " 或 " : " 且 ");
    return [scope, description].filter(Boolean).join(" · ");
  };
  const { strategies, batchSelection: batch } = m;
  const toolbar = useRef<HTMLDivElement>(null);
  const [query, search] = useState(""),
    [sort, order] = useState("default");
  const matches = makeFuzzyMatcher(query);
  const filtered = strategies.filter((r) => matches(r.name, r.strategy_id));
  const { options, table } = strategyOrdering(
    directoryColumns(stock, batchMode),
    filtered,
    sort,
    order,
  );
  const summary = (r: Row) =>
    stock
      ? historyRuleSummary(r.definition, fieldLabel)
      : sectorRuleText(r.definition, m.fields, r.period);
  const refresh = () => {
    m.result.reload();
    m.history.reload();
    if (stock) m.topicsResult.reload();
  };
  const pick = (r: Row) => navigate("results", r.strategy_id);
  return (
    <>
      <section
        className="card"
        data-desk-section={batchMode ? "批量选择" : "已保存策略"}
      >
        <Head
          title={batchMode ? "选择策略" : "已保存策略"}
          side={
            <small className="meta">
              {query ? filtered.length + " / " : ""}
              {strategies.length} 个
            </small>
          }
        >
          <div className={"elastic" + (batchMode ? "" : " sw-library-tools")}>
            <FindInput
              value={query}
              change={search}
              label="检索策略"
              placeholder="名称或拼音"
            />
            <div className="strategy-mobile-sort">
              <Field
                short
                label="策略列表排序"
                value={sort}
                change={order}
                items={options}
              />
            </div>
            <button
              className="btn small sw-refresh"
              type="button"
              aria-label="刷新策略列表"
              title="刷新策略列表"
              onClick={refresh}
              disabled={m.result.loading}
            >
              <RefreshCw size={14} />
              <span>刷新</span>
            </button>
            {batchMode ? (
              <button
                type="button"
                className="btn solid"
                onClick={() => {
                  toolbar.current?.focus({ preventScroll: true });
                  toolbar.current?.scrollIntoView({ block: "start" });
                }}
              >
                批量操作 · 已选 {batch.selected.size} 个
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn sw-manual"
                  title="用可视化编辑器新建"
                  onClick={() => replace("新建策略")}
                >
                  <Plus size={15} />
                  新建策略
                </button>
                <button
                  type="button"
                  className="btn gold sw-launch"
                  title="用自然语言新建策略"
                  onClick={() => replace("AI 写策略", newWriterDraft())}
                >
                  <Sparkles size={16} /> AI 写策略
                </button>
              </>
            )}
          </div>
        </Head>
        {batchMode && query && (
          <div className="padx pb">
            <Note>
              搜索只缩小列表。下方「全选当前分类」和「一键执行」包含搜索外的策略，单独执行请勾选后使用「执行所选」。
            </Note>
          </div>
        )}
        {m.result.loading && !m.result.data ? (
          <Loading />
        ) : !batchMode && !m.result.error && !strategies.length && !query ? (
          <section className="sw-empty">
            <div className="sw-empty-copy">
              <span>
                <Sparkles size={20} />
              </span>
              <div>
                <h3>写下你的第一条{stock ? "选股" : "板块"}策略</h3>
                <p>选个例子带入编辑器，也可以从「新建策略」手动设置。</p>
              </div>
            </div>
            <div className="sw-starters">
              {examples[stock ? "stock" : "sector"].map(([label, text]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => replace("用示例写策略", newWriterDraft(text))}
                >
                  <b>{label}</b>
                  <span>{text}</span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <DataRows
            key={JSON.stringify([query, sort])}
            caption={batchMode ? "批量选择" : "已保存策略"}
            {...table}
            rowKey={(r) => r.strategy_id}
            size={12}
            reset={() => search("")}
            cells={(r) => {
              const allowed = batch.ids.includes(r.strategy_id);
              const available = r.run_availability;
              const current = stock && available?.state === "completed";
              return [
                ...(batchMode
                  ? [
                      <input
                        type="checkbox"
                        aria-label={"选择策略 " + r.name}
                        disabled={!allowed || m.batchBusy || m.runningElsewhere}
                        checked={batch.selected.has(r.strategy_id)}
                        onChange={() => batch.toggle(r.strategy_id)}
                      />,
                    ]
                  : []),
                <button
                  className="s-name"
                  type="button"
                  onClick={() => pick(r)}
                  title={"查看运行结果 · " + summary(r)}
                >
                  <span className="sw-name-line">
                    <b>{r.name}</b>
                    <small className="sw-scope">
                      {stock
                        ? requestedPriceBasisLabel(r.price_basis)
                        : sectorKindLabel(r.sector_kind)}
                    </small>
                  </span>
                  {!batchMode && (
                    <small className="sw-directory">{rulePreview(r)}</small>
                  )}
                  <small className="strategy-mobile-meta">
                    V{r.version} · {sectorPeriodLabel(r.period)} ·{" "}
                    {r.definition?.any ? "任一" : "全部"}{" "}
                    {ruleCount(r.definition)} 条
                    {stock ? " · 跟踪 " + integer(r.tracking_count) : ""}
                    <br />
                    最近运行 {r.latest_run?.business_date || "—"}
                  </small>
                </button>,
                "V" + r.version,
                sectorPeriodLabel(r.period),
                (r.definition?.any ? "任一" : "全部") +
                  " · " +
                  ruleCount(r.definition),
                ...(stock ? [integer(r.tracking_count)] : []),
                <span className="strategy-last-run">
                  {r.latest_run?.business_date || "—"}
                </span>,
                batchMode ? (
                  <span
                    className={"tag" + (current ? " amber" : "")}
                    title={available?.reason || undefined}
                  >
                    {current
                      ? "可读已存结果"
                      : !allowed
                        ? "暂不可选"
                        : "可执行"}
                  </span>
                ) : (
                  <div className="elastic ui-rule-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => pick(r)}
                    >
                      运行与结果
                    </button>
                    {stock && usesZoneWatch(r.definition) && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => navigate("zone", r.strategy_id)}
                      >
                        查看价区
                      </button>
                    )}
                    <button
                      type="button"
                      className="link"
                      onClick={() => replace("编辑策略", r)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => copy(r)}
                    >
                      <Copy size={13} />
                      复制
                    </button>
                    {stock && (
                      <>
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            m.onNavigate("backtest", {
                              strategy_id: r.strategy_id,
                            })
                          }
                        >
                          回测
                        </button>
                        <button
                          type="button"
                          className="icon small"
                          aria-label={"删除策略 " + r.name}
                          disabled={!!m.recycleBusy || !!deletionReason(r)}
                          title={deletionReason(r) || "移到回收站"}
                          onClick={() => {
                            m.setDeleteTarget(r);
                            m.setRecycleError("");
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                ),
              ];
            }}
            empty={
              <div className="padx pb">
                <Note>
                  {query
                    ? "没有匹配的策略。"
                    : "当前分类还没有已保存策略。可先在「策略编辑」中设置条件并保存。"}
                </Note>
              </div>
            }
          />
        )}
        {stock &&
          !strategies.length &&
          !m.result.loading &&
          !m.result.error && (
            <div className="padx pb">
              <button
                type="button"
                className="btn"
                onClick={m.bootstrap}
                disabled={!!m.busy}
              >
                创建默认策略
              </button>
            </div>
          )}
      </section>
      {batchMode && (
        <div tabIndex={-1} ref={toolbar} className="strategy-batch-actions">
          <StrategyBatchToolbar
            target={stock ? "stock" : "sector"}
            strategies={strategies}
            selection={batch.selected}
            onSelectAll={batch.setAll}
            disabled={!!m.busy || m.runningElsewhere}
            dataDate={m.dataDate}
            onBusyChange={m.setBatchBusy}
            onUpdated={refresh}
            onOpenRun={(r) => {
              if (!strategies.some((s) => s.strategy_id === r.strategy_id)) {
                m.setError("该策略已不在当前列表，请从历史策略记录查看。");
                return;
              }
              m.setBatchRunRequest(r);
              navigate("results", r.strategy_id);
            }}
          />
        </div>
      )}
    </>
  );
}

export default function StrategyLibrary(props: Props) {
  const { model: m, page, navigate, replace } = props;
  const stock = "runGate" in m;
  const { chosen, strategies } = m;
  const zone = page === "zone";
  const summary = (r: Row) =>
    stock
      ? historyRuleSummary(r.definition, fieldLabel)
      : sectorRuleText(r.definition, m.fields, r.period);
  const pick = (id: string) => navigate(page, id);
  const choices =
    zone && stock ? strategies.filter((r) => usesZoneWatch(r.definition)) : [];
  const selector = chosen && (
    <div className="strategy-selected">
      <Field
        label="已保存策略"
        disabled={!!m.busy}
        value={chosen.strategy_id}
        change={pick}
        items={strategies.map(
          (r) => [r.strategy_id, "V" + r.version + " · " + r.name] as const,
        )}
      />
      <div className="elastic">
        <button
          type="button"
          className="btn small"
          disabled={!!m.busy}
          onClick={() => replace("编辑策略", chosen)}
        >
          编辑当前 V{chosen.version}
        </button>
        {stock && chosen.price_basis === "none" && (
          <button
            type="button"
            className="btn small"
            disabled={!!m.busy}
            title="仅将当前版本带入编辑器，保存新版本并运行后才产生前复权结果"
            onClick={() => replace("按本地前复权编辑", chosen, true)}
          >
            按本地前复权编辑
          </button>
        )}
        {stock && (
          <button
            className="btn small"
            type="button"
            onClick={() =>
              m.onNavigate("backtest", { strategy_id: chosen.strategy_id })
            }
          >
            去回测
          </button>
        )}
        <details className="strategy-summary">
          <summary>
            当前规则 · {sectorPeriodLabel(chosen.period)} ·{" "}
            {ruleCount(chosen.definition)} 条
          </summary>
          <p>{summary(chosen)}</p>
        </details>
      </div>
    </div>
  );
  return (
    <div className="stack ui-rule-lib" data-strategy-page={page}>
      {page === "drafts" || page === "bin" ? (
        <DraftList {...props} key={page} />
      ) : page === "saved" || page === "batch" ? (
        <Directory {...props} key={page} />
      ) : chosen ? (
        <section
          className="card ui-strategy-results"
          data-desk-section={
            zone ? "价区观察" : page === "auto" ? "同步后执行" : "运行结果"
          }
        >
          {zone && stock && !m.zoneWatch && (
            <div className="strategy-zones">
              <div className="spread wrap">
                <h2>批量查看价位</h2>
                <span className="meta">从满足结果核对形态、价区和失效条件</span>
              </div>
              {choices.length > 0 && (
                <div
                  className="elastic"
                  role="group"
                  aria-label="含价区条件的策略"
                >
                  {choices.map((r) => (
                    <button
                      className={
                        "pill" +
                        (r.strategy_id === chosen.strategy_id ? " on" : "")
                      }
                      type="button"
                      key={r.strategy_id}
                      disabled={!!m.busy}
                      aria-pressed={r.strategy_id === chosen.strategy_id}
                      onClick={() => pick(r.strategy_id)}
                    >
                      {r.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {page === "auto" ? (
            <>
              {selector}
              <div className="pad">
                <StrategyAutomation
                  key={chosen.strategy_id}
                  strategyId={chosen.strategy_id}
                  targetType={stock ? "stock" : "sector"}
                />
              </div>
            </>
          ) : (
            <StrategyResults
              selector={selector}
              model={m}
              key={page + chosen.strategy_id}
              zone={zone}
              navigate={navigate}
            />
          )}
        </section>
      ) : m.result.loading ? (
        <Loading />
      ) : (
        <Note>还没有保存策略。完成编辑并保存后再查看。</Note>
      )}
      {m.error && <ErrorBox message={m.error} />}
    </div>
  );
}
