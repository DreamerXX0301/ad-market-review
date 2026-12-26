import { stockTopicSortKey, useAllStockTopics } from "./useStockTopics";
import { useState, type ReactNode } from "react";
import { RefreshCw, ScanLine } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { createStockNavigation } from "../../components/stockNavigation";
import { list, type Row } from "../../lib/api";
import { integer, num, textValue } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { CandidatePriceBasis } from "../strategies/StrategyPriceBasisControls";
import {
  requestedPriceBasisLabel,
  strategyRunPriceBasis,
} from "../strategies/strategyPriceBasis";
import { HotUniverseReceipt } from "../strategies/HotUniverse";
import { strategyDecisionCounts } from "../strategies/strategyResultPresentation";
import RuleEvidence from "../strategies/RuleEvidence";
import StrategyWhy, { ResultBreakdown } from "../strategies/StrategyWhy";
import { SelectSample } from "../strategies/StrategySample";
import { runSample } from "../strategies/sampleReference";
import { emptyDecisionReason } from "../strategies/strategyEvidence";
import StrategyZoneWatch, {
  ZoneWatchAnnualLimitEvidence,
  ZoneWatchEvidence,
} from "../strategies/StrategyZoneWatch";
import { sectorKindLabel } from "../sector/sectorPresentation";
import SectorEvidence from "../sector/SectorEvidence";
import type { StrategyModel } from "./DeskStrategy";
import {
  priceBand,
  resultPrice,
  resultDate,
  resultChange,
  resultColumns,
  strategyOrdering,
  type StrategyPage,
} from "./DeskStrategyWorkflow";
import { Change, DataRows, FindInput, Note } from "./Prototype";
import { Pills, Field, Sheet } from "./DeskControls";

export default function StrategyResults({
  model: m,
  zone,
  navigate,
  selector,
}: {
  selector: ReactNode;
  model: StrategyModel;
  zone: boolean;
  navigate: (page: StrategyPage) => void;
}) {
  const [query, search] = useState(""),
    [sort, order] = useState("default"),
    [proof, show] = useState<{ id: string; run: string }>();
  const stock = "runGate" in m;
  const { chosen, run, selected, decision, saved, busy, history } = m;
  const gate = stock ? m.runGate : null;
  const wait = !!busy || m.runningChosen || m.runningElsewhere || m.batchBusy;
  const active = run && run.strategy_id === chosen?.strategy_id ? run : null;
  const counts = active ? strategyDecisionCounts(active) : null;
  const symbol = (row: Row): string =>
    stock ? row.instrument_id : row.target_id;
  const zoneWatch = stock ? m.zoneWatch : null;
  const zoneRanks = new Map<string, number>();
  if (zone && zoneWatch)
    for (const b of zoneWatch.branches)
      for (const entry of b.entries)
        zoneRanks.set(b.key + ":" + symbol(entry.row), entry.rank);
  const activeBands = (id: string) =>
    zoneWatch?.notes
      .get(id)
      ?.filter(
        (note) =>
          !stock || !m.zoneFilter.branch || note.key === m.zoneFilter.branch,
      );
  const resultAlign: Record<number, "left" | "center"> = { 0: "left" };
  if (decision === "matched") {
    resultAlign[0] = "center";
    resultAlign[1] = "left";
  }
  const columns = resultColumns(stock, zone, decision === "matched", active, {
    rank: (r) => {
      const id = symbol(r),
        note = activeBands(id)?.[0];
      return note ? zoneRanks.get(note.key + ":" + id) : null;
    },
    lower: (r) => {
      const zone = activeBands(symbol(r))?.[0]?.zone;
      return priceBand(zone, active?.business_date) === "待核验"
        ? null
        : zone?.lower_price;
    },
  });
  const key = JSON.stringify([
    run?.run_id,
    decision,
    query,
    sort,
    zone && stock ? m.zoneScope : "",
  ]);
  const matches = makeFuzzyMatcher(query);
  const base: Row[] = stock
    ? zone
      ? m.tableCandidates
      : m.candidates
    : m.rows;
  const filtered = base.filter(
    (r) => !query.trim() || matches(r.name, symbol(r), textValue(r.topics)),
  );
  const topicDay = stock ? active?.business_date : undefined;
  const topicSort = !!topicDay && sort.startsWith("topics-");
  const topicRead = useAllStockTopics(
    topicSort ? topicDay : undefined,
    topicSort ? filtered.map(symbol) : [],
  );
  const { options, table } = strategyOrdering(
    columns,
    filtered,
    sort,
    order,
    topicDay
      ? (r) => stockTopicSortKey(topicRead.data?.get(symbol(r)), topicDay)
      : undefined,
  );

  const { rows } = table;
  const item =
    proof && proof.run === active?.run_id
      ? rows.find((r) => symbol(r) === proof.id)
      : null;
  const notes = item ? zoneWatch?.notes.get(symbol(item)) : null;
  const reset = () => {
    show(undefined);
    m.setSelected(new Set());
  };
  const load = (id: string) => {
    if (id) {
      reset();
      search("");
      if (stock) m.loadRun(id);
      else void m.execute(id);
    }
  };
  const tracking = stock ? m.trackingGate.canAdd : true;
  const historyItems = list(history.data);
  const current =
    !!active && !saved.restoring && saved.candidatesReady && !saved.error;
  const canSelect = current && !busy && decision === "matched";
  const readSaved = !!(gate?.completed && gate.runId);
  const versions = (
    <div className="strategy-history">
      <Field
        label={stock ? "历史选股运行" : "板块历史运行"}
        disabled={!!busy || !historyItems.length}
        value={active?.run_id || ""}
        change={load}
        items={[
          ["", "选择历史运行"],
          ...historyItems.map(
            (r) =>
              [
                r.run_id,
                r.business_date +
                  " · V" +
                  r.strategy_version +
                  (stock ? " · " + strategyRunPriceBasis(r) : "") +
                  " · 命中 " +
                  integer(r.matched_count ?? r.counts?.matched) +
                  " · " +
                  r.run_id.slice(-6),
              ] as const,
          ),
        ]}
      />
      <div className="elastic">
        {!zone && (
          <button
            type="button"
            className="btn gold"
            disabled={!!busy || gate?.blocked || (!readSaved && wait)}
            onClick={() =>
              readSaved
                ? load(gate!.runId!)
                : stock
                  ? void m.runStrategy()
                  : void m.execute()
            }
          >
            {busy === "run" || m.runningChosen
              ? "筛选中"
              : readSaved
                ? "读取今日结果"
                : stock
                  ? "运行当前版本"
                  : "运行板块筛选"}
          </button>
        )}
        {zone && (
          <button
            type="button"
            className="btn small"
            onClick={() => navigate("results")}
          >
            查看运行结果
          </button>
        )}
        <button
          type="button"
          className="btn small"
          disabled={!!busy || saved.restoring}
          onClick={() => {
            m.result.reload();
            history.reload();
            m.saved.retry();
          }}
        >
          <RefreshCw size={14} />
          刷新
        </button>
      </div>
    </div>
  );
  const bandCols = (id: string) => {
    const items = activeBands(id);
    if (!items?.length) return [<span className="sub">未留存形态</span>, "—"];
    return [
      <div className="strategy-bands">
        {items.map((note) => (
          <span key={note.key}>
            {note.label} · 第 {zoneRanks.get(note.key + ":" + id)} 名
          </span>
        ))}
      </div>,
      <div className="strategy-bands">
        {items.map((note) => (
          <span key={note.key}>
            {priceBand(note.zone, active?.business_date)}
          </span>
        ))}
      </div>,
    ];
  };
  return (
    <>
      <div className="strategy-run-config">
        {selector}
        {versions}
      </div>
      <div className="strategy-run-notes">
        {history.error && (
          <ErrorBox message={history.error} retry={history.reload} />
        )}
        {saved.error && <ErrorBox message={saved.error} retry={saved.retry} />}
        {!zone && gate?.reason && <p className="sub">{gate.reason}</p>}
        {m.runNotice?.attention && (
          <Note warm={!!m.runNotice.stale}>{m.runNotice.message}</Note>
        )}
      </div>
      {!active || !counts ? (
        !m.showResults || saved.restoring || busy === "run" ? (
          <Loading />
        ) : (
          !saved.error && (
            <div className="pad">
              <Note>
                当前策略还没有可读取的已保存运行。
                {zone
                  ? "可切到「运行结果」手动运行。"
                  : "查看记录不会发起选股。"}
              </Note>
            </div>
          )
        )
      ) : (
        <>
          <div className="strategy-result-head">
            <div className="spread wrap">
              <h3>
                {zone && zoneWatch ? "批量查看价位 · " : ""}
                {active.business_date} · 运行 V{active.strategy_version}
                {stock && " · " + strategyRunPriceBasis(active)}
              </h3>
              <span className="sub">
                当前策略 V{chosen?.version} ·{" "}
                {stock
                  ? requestedPriceBasisLabel(chosen?.price_basis)
                  : "来源指数点位"}
              </span>
            </div>
            {stock &&
              (active.requested_price_basis !== chosen?.price_basis ||
                active.requested_price_basis === "none") && (
                <p className="sub">
                  本表保留这次选股使用的价格口径。切换 K
                  线复权只改变看图，按新口径选股需保存相应版本并运行。
                </p>
              )}
            {stock && (
              <HotUniverseReceipt
                value={active.universe_definition?.hot_universe}
              />
            )}
            {!zone && (
              <div className="spread wrap">
                <Pills
                  label="策略结果分类"
                  items={[
                    ["matched", "满足 " + integer(counts.matched)],
                    ["unknown", "待核验 " + integer(counts.unknown)],
                    ["unmatched", "未满足 " + integer(counts.unmatched)],
                  ]}
                  value={decision}
                  change={(v) => {
                    m.setDecision(v);
                    reset();
                    search("");
                  }}
                />
                {zoneWatch && current && (
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => navigate("zone")}
                  >
                    <ScanLine size={15} />
                    查看价区
                  </button>
                )}
              </div>
            )}
            {current && !zone && decision !== "matched" && (
              <ResultBreakdown
                key={active.run_id + decision}
                rows={base}
                fields={m.fields}
                sector={!stock}
              />
            )}
          </div>
          {current ? (
            zone && (!stock || !zoneWatch) ? (
              <div className="padx pb">
                <Note>
                  这次运行未留存可核对的水平价区。可切换含「触压回落」或「支撑回踩」的个股策略，也可改选历史运行。
                </Note>
              </div>
            ) : (
              <>
                {stock && zone && zoneWatch && (
                  <div className="padx strategy-zone">
                    <StrategyZoneWatch
                      watch={zoneWatch}
                      filter={m.zoneFilter}
                      onFilter={(v) => {
                        show(undefined);
                        m.changeZoneFilter(v);
                      }}
                    />
                    <p className="sub">
                      满足 {integer(counts.matched)} 只 · 留有形态依据{" "}
                      {integer(zoneWatch.notes.size)}{" "}
                      只。名次保留形态内原排名。多条形态时，点击表头按首条名次或该价区下沿排序。
                    </p>
                  </div>
                )}
                <div className="strategy-result-tools">
                  <FindInput
                    label="检索运行结果"
                    value={query}
                    change={(v) => {
                      reset();
                      search(v);
                    }}
                    placeholder={stock ? "股票、代码或题材" : "板块名称或代码"}
                  />
                  <Field
                    label="结果排序"
                    short
                    value={sort}
                    change={order}
                    items={options}
                  />
                  {decision === "matched" && (
                    <>
                      <div className="elastic">
                        <button
                          type="button"
                          className="btn small"
                          disabled={!canSelect || !rows.length}
                          onClick={() =>
                            m.setSelected(new Set(rows.map(symbol)))
                          }
                        >
                          全选筛选命中 {rows.length}
                        </button>
                        <button
                          type="button"
                          className="btn small"
                          disabled={!selected.size || !!busy}
                          onClick={reset}
                        >
                          清空选择
                        </button>
                        <button
                          type="button"
                          className="btn solid"
                          disabled={!canSelect || !selected.size || !tracking}
                          onClick={() => void m.join()}
                        >
                          {stock ? "加入跟踪" : "加入板块跟踪"} {selected.size}
                        </button>
                      </div>
                      {stock && !tracking && (
                        <small className="sub">{m.trackingGate.reason}</small>
                      )}
                    </>
                  )}
                </div>
                {topicSort && topicRead.loading && (
                  <p role="status" className="sub">
                    正在核对所有匹配股票的行业与题材…
                  </p>
                )}
                {topicSort && topicRead.error && (
                  <button
                    type="button"
                    className="link"
                    onClick={topicRead.reload}
                  >
                    {topicRead.error} · 重新读取归属
                  </button>
                )}
                <DataRows
                  key={key}
                  align={resultAlign}
                  caption={zone ? "价区观察" : "运行结果"}
                  topics={
                    stock && active.business_date
                      ? {
                          day: active.business_date,
                          loaded: topicSort ? topicRead.data : null,
                          after: columns.length - 3,
                          symbol,
                        }
                      : undefined
                  }
                  {...table}
                  rowKey={symbol}
                  size={20}
                  cells={(r) => {
                    const id = symbol(r);
                    return [
                      ...(decision === "matched"
                        ? [
                            <input
                              type="checkbox"
                              disabled={!canSelect}
                              checked={selected.has(id)}
                              aria-label={"选择 " + r.name}
                              onChange={() =>
                                m.setSelected((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(id)) next.delete(id);
                                  else next.add(id);
                                  return next;
                                })
                              }
                            />,
                          ]
                        : []),
                      <button
                        className="s-name"
                        type="button"
                        onClick={() => {
                          if (stock)
                            m.onStock(
                              id,
                              createStockNavigation([...rows], {
                                label:
                                  chosen?.name +
                                  (zone ? " · 价区观察" : " · 运行结果"),
                                scopeKey: key,
                                asOf: active.business_date,
                                maxChartDate: active.business_date,
                              }),
                            );
                          else m.setChart({ ...r, date: active.business_date });
                        }}
                      >
                        <b>{r.name}</b>
                        <small className="code">{id}</small>
                      </button>,
                      ...(zone ? bandCols(id) : []),
                      num(resultPrice(r)),
                      ...(stock && !zone ? [resultDate(r) ?? "—"] : []),
                      <Change value={resultChange(r, stock)} />,
                      ...(stock ? [num(r.metrics?.volume_ratio)] : []),
                      stock ? (
                        <CandidatePriceBasis row={r} run={active} />
                      ) : (
                        sectorKindLabel(r.sector_kind)
                      ),
                      <button
                        type="button"
                        className="link"
                        onClick={() => show({ id, run: active.run_id })}
                      >
                        {decision === "matched"
                          ? "为何入选"
                          : decision === "unknown"
                            ? "为何待核"
                            : "为何未入选"}
                      </button>,
                    ];
                  }}
                  empty={
                    <div className="padx pb">
                      <Note>
                        {zone
                          ? "当前价区筛选没有匹配的结果。"
                          : emptyDecisionReason(
                              decision,
                              counts,
                              query,
                              base.length,
                            )}
                      </Note>
                    </div>
                  }
                />
                {item && (
                  <Sheet
                    title={item.name + " · 运行依据"}
                    close={() => show(undefined)}
                    classes="ui-strategy"
                  >
                    <p className="sub">
                      {active.business_date} · 规则 V{active.strategy_version} ·{" "}
                      {symbol(item)}
                    </p>
                    <StrategyWhy
                      title={
                        decision === "matched"
                          ? "为什么入选"
                          : decision === "unknown"
                            ? "哪些依据待核验"
                            : "为什么未入选"
                      }
                      value={item.checks}
                      fields={m.fields}
                      sector={!stock}
                    />
                    <SelectSample sample={runSample(active, item, !stock)} />
                    {stock ? (
                      <>
                        <div className="ui-links">
                          <CandidatePriceBasis row={item} run={active} />
                          题材 · {textValue(item.topics) || "—"}
                        </div>
                        {notes && <ZoneWatchEvidence notes={notes} />}
                        {zoneWatch?.annualLimit && (
                          <ZoneWatchAnnualLimitEvidence
                            watch={zoneWatch}
                            instrumentId={symbol(item)}
                          />
                        )}
                        <RuleEvidence value={item.checks} />
                      </>
                    ) : (
                      <SectorEvidence checks={item.checks} fields={m.fields} />
                    )}
                  </Sheet>
                )}
              </>
            )
          ) : saved.restoring ? (
            <Loading />
          ) : (
            !saved.error && (
              <div className="pad">
                <Note>当前分类尚未读取成功，已有运行保持不变。</Note>
              </div>
            )
          )}
        </>
      )}
    </>
  );
}
