import { hosted } from "../../lib/deployment";
import { useState } from "react";
import { ListChecks, RefreshCw } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import type { Row } from "../../lib/api";
import { dateTime, integer } from "../../lib/format";
import {
  CorporateActionScope,
  type CoverageModel,
} from "../data/CoveragePanel";
import { GapDiagnosisOverview, GapStock } from "../data/GapDiagnosisPanel";
import GapSourceCheck from "../data/GapSourceCheck";
import { datasetCoverageView, gapEpisodeView } from "../data/dataPresentation";
import { DataRows, FindInput, Fold, Head, Metrics, Note } from "./Prototype";
import { Pills, Field, Destination } from "./DeskControls";
import {
  gapTypes,
  matchingGaps,
  previewData,
  previewHint,
  type DataPanel,
} from "./centerData";
import { datasetRange } from "./coverageData";
import { DeskListing } from "./DeskListing";

type Props = { model: CoverageModel; open: (v: DataPanel) => void };
const check = (m: CoverageModel) => (
  <button
    type="button"
    className="btn small"
    onClick={m.checkLocal}
    disabled={m.busy || m.disabled || m.loading || !m.audit?.available}
    title={previewData ? previewHint : "仅核验本地文件和字段"}
  >
    <ListChecks size={15} />
    {m.busy ? "提交中…" : "核验本地数据"}
  </button>
);
const auditLabel = (m: CoverageModel) =>
  m.audit?.stale
    ? "主行情、来源或身份已更新，请重新核验"
    : m.report
      ? "最近本地核验 " + dateTime(m.report.checked_at_ms)
      : "可核验本机文件与字段，核验不会发起采集。";

const scopes = [
  ["all", "全部"],
  ["complete", "范围已齐"],
  ["gap", "有缺项"],
  ["unbounded", "无确定总量"],
  ["on_demand", "按需计算"],
] as const;
export function DataSets({ model: m, open }: Props) {
  const [filter, choose] = useState("all");
  const identity = m.datasets.find((r) => r.module === "security_identity");
  const unverified =
    identity && datasetCoverageView(identity).unknownIdentityCount;
  const datasets = m.datasets.map((row) => {
    const v = datasetRange(row, unverified);
    const details =
      m.report &&
      !m.audit?.stale &&
      ["analysis_bars", "daily_raw", "corporate_actions"].includes(row.module)
        ? m.localState(row.module)
        : null;
    return { row, v, details };
  });
  const rows = datasets.filter((r) => filter === "all" || r.v.state === filter);
  const items = scopes.map(
    ([id, text]) =>
      [
        id,
        text +
          " " +
          datasets.filter((r) => id === "all" || r.v.state === id).length,
      ] as const,
  );
  const inspect = (row: Row) => {
    m.open(row);
    open("details");
  };
  return (
    <section className="card" data-desk-section="数据覆盖与本地核验">
      <Head title="数据覆盖与本地核验">
        <div className="elastic">
          {check(m)}
          <button
            type="button"
            className="icon small"
            aria-label="刷新数据覆盖"
            disabled={m.loading}
            onClick={m.onReload}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </Head>
      <div className="padx pb vlist">
        {m.error && !m.opened && <ErrorBox message={m.error} />}
        <div className="spread wrap">
          <p className="sub">{auditLabel(m)}</p>
          <button type="button" className="link" onClick={() => open("repair")}>
            缺口处理计划
          </button>
        </div>
        {m.report && !m.audit?.stale && <FileChecks report={m.report} />}
        {datasets.length > 0 && (
          <Pills
            items={items}
            value={filter}
            change={choose}
            label="按覆盖情况筛选"
          />
        )}
      </div>
      <DataRows
        caption="数据集覆盖"
        classes="table-pinned ui-datasets"
        rows={rows}
        heads={["模块", "留存量", "截至日期", "覆盖情况", "核验范围", "详情"]}
        rowKey={(r) => r.row.module}
        align={{ 3: "left", 4: "left", 5: "center" }}
        sortBy={[
          (x) => x.row.name,
          (x) => x.v.quantity,
          (x) => x.row.last_date,
          (x) => x.v.rate,
          (x) => x.v.scope,
          null,
        ]}
        cells={({ row: r, v, details }) => [
          <b>{r.name}</b>,
          <span className="ui-count">
            {v.quantity === null ? "—" : integer(v.quantity) + " " + v.unit}
          </span>,
          <span className="ui-twoways">
            {r.last_date || "—"}
            {r.first_date && r.first_date !== r.last_date && (
              <small>自 {r.first_date}</small>
            )}
          </span>,
          <span className="ui-twoways">
            <span
              className={
                "tag " +
                (v.state === "complete"
                  ? "good"
                  : v.state === "gap"
                    ? "amber"
                    : "")
              }
            >
              {v.label}
            </span>
            <small>{v.note}</small>
          </span>,
          <span className="ui-result">
            {v.scope}
            {details && <small>{details}</small>}
          </span>,
          <button
            type="button"
            className="link"
            onClick={() => inspect(r)}
            aria-label={"核验" + r.name}
          >
            查看
          </button>,
        ]}
        empty={
          <div className="padx pb">
            <Note>
              {datasets.length
                ? "当前筛选没有匹配项。"
                : "尚无已发布数据集。首次初始化完成后可核验实际覆盖范围。"}
            </Note>
          </div>
        }
      />
      <div className="footnote">
        百分比只核对本行范围。无确定总量时只列实际留存，技术指标按各自窗口计算。日
        K 与分析行情共用逐股报价诊断。
      </div>
    </section>
  );
}

function FileChecks({ report: r }: { report: Row }) {
  const ok = (v?: boolean) =>
    v === true ? "已通过" : v === false ? "未通过" : "未单列";
  return (
    <Fold
      title="文件与字段核验"
      meta={
        r.failures?.length
          ? r.failures.length + " 项待核对"
          : (r.file_checks?.length ?? "—") + " 项"
      }
    >
      <DataRows<Row>
        caption="核验明细"
        sortBy={[
          (r) => r.role,
          (r) => (r.sha256_verified == null ? null : Number(r.sha256_verified)),
          (r) => (r.schema_verified == null ? null : Number(r.schema_verified)),
        ]}
        align={{ 1: "center", 2: "center" }}
        rows={r.file_checks || []}
        heads={["核验文件", "文件 SHA", "字段结构"]}
        rowKey={(item, i) => item.role + i}
        cells={(x) => [x.role, ok(x.sha256_verified), ok(x.schema_verified)]}
      />
      {!!r.failures?.length && <ErrorBox message={r.failures.join("；")} />}
      {r.notices?.map((msg: string, i: number) => (
        <p className="sub" key={i}>
          {msg}
        </p>
      ))}
    </Fold>
  );
}

function GapList({ daily }: { daily?: Row }) {
  const [q, search] = useState(""),
    [sort, order] = useState("missing_sessions"),
    [scope, setScope] = useState("all"),
    [limit, increase] = useState(25);
  const d = daily?.gap_diagnosis;
  if (!daily?.ready || !d)
    return (
      <Note warm>
        {daily?.reason ||
          "先核验当前代际的本地数据，生成逐股报价与连续缺口诊断。不会联网或补造 K 线。"}
      </Note>
    );
  const rows = matchingGaps(d, q, sort, scope);
  const breakdown = new Map<string, { sessions: number; episodes: number }>();
  for (const stock of d.stocks || [])
    for (const e of stock.episodes || []) {
      const name = gapEpisodeView(e).label,
        counts = breakdown.get(name) ?? { sessions: 0, episodes: 0 };
      counts.episodes++;
      if (Number.isSafeInteger(e.missing_sessions) && e.missing_sessions > 0)
        counts.sessions += e.missing_sessions;
      breakdown.set(name, counts);
    }
  const change = (set: (v: string) => void) => (value: string) => {
    increase(25);
    set(value);
  };
  return (
    <>
      <Metrics
        inset
        rows={[
          ["无报价股票", integer(d.stock_count)],
          ["连续区间", integer(d.episode_count)],
          ["单日缺口", integer(d.isolated_episode_count)],
          ["较长连续区间", integer(d.long_episode_count), "至少 5 个交易日"],
        ]}
      />
      <Fold
        title="缺口分布与核验依据"
        meta={integer(d.total_missing_sessions) + " 个证券交易日"}
      >
        <GapDiagnosisOverview diagnosis={d} />
        <div className="elastic">
          {[...breakdown].map(([name, r]) => (
            <span className="tag" key={name}>
              {name} · {integer(r.episodes)} 段 · {integer(r.sessions)} 日
            </span>
          ))}
        </div>
        <p>{d.notice || "本地包无报价不代表停牌。没有明确证据时保留未知。"}</p>
      </Fold>
      {d.source_verification_stale && (
        <Note warm>已有来源核验属于旧行情或旧诊断，未用于本次结论。</Note>
      )}
      {d.details_complete === false && (
        <Note warm>
          详情仅列 {integer(d.reported_missing_sessions)}{" "}
          个无报价日期。未列部分不视为已补齐。
        </Note>
      )}
      <div className="ui-fields">
        <div className="ui-field">
          股票、日期或原因
          <FindInput
            label="搜索缺口股票日期或原因"
            placeholder="名称、代码、日期或原因"
            value={q}
            change={change(search)}
          />
        </div>
        <Field
          label="排序依据"
          value={sort}
          change={change(order)}
          items={[
            ["missing_sessions", "缺报价天数"],
            ["longest_episode_sessions", "最长连续缺报"],
            ["episode_count", "缺失区间数"],
          ]}
        />
        <Field
          label="排查范围"
          value={scope}
          change={change(setScope)}
          items={gapTypes}
        />
      </div>
      <div className="spread wrap">
        <span className="sub">
          共 {integer(rows.length)} 只。按命中区间筛选股票，保留该股完整诊断。
        </span>
        <button
          type="button"
          className="link"
          onClick={() => {
            increase(25);
            search("");
            order("missing_sessions");
            setScope("all");
          }}
        >
          清空筛选
        </button>
      </div>
      {scope === "boundary" && (
        <Note>只表示来源或本地来源包也未提供报价，不能确认具体停牌原因。</Note>
      )}
      <div className="coverage-gap-diagnosis">
        <div className="coverage-gap-stock-list">
          {rows.slice(0, limit).map((r) => (
            <GapStock key={r.instrument_id} stock={r} />
          ))}
        </div>
      </div>
      {!rows.length && (
        <Note>没有匹配的缺口股票。可调整名称、代码、日期或原因后搜索。</Note>
      )}
      {rows.length > limit && (
        <button
          type="button"
          className="btn"
          onClick={() => increase((v) => v + 25)}
        >
          继续显示 25 只 · 当前 {limit} / {integer(rows.length)}
        </button>
      )}
    </>
  );
}

function Repair({ model: m }: Props) {
  const r = m.repair;
  if (!m.currentPlan || !r)
    return <Note warm>请先完成当前数据的本地核验，再查看明确补拉范围。</Note>;
  return (
    <>
      <Metrics
        inset
        rows={[
          ["未核验上市日期", integer(m.full?.identities?.unknown?.length)],
          [
            "日 K 无报价",
            integer(m.full?.daily?.unquoted_sessions),
            "证券交易日",
          ],
          ["计划日期", r.target_date],
        ]}
      />
      <p>
        不以首根报价猜测上市日期。公司行动可检查文件与字段，来源未声明事件总量时不能判为完整。
      </p>
      <DataRows<Row>
        caption="盘面来源缺失批次"
        sortBy={[
          (r) => r.date,
          (r) => (r.pool_kind === "limitdown" ? "跌停池" : "涨停池"),
        ]}
        align={{ 1: "left" }}
        rows={r.missing_batches || []}
        heads={["交易日", "来源池"]}
        rowKey={(x) => x.date + x.pool_kind}
        cells={(x) => [
          x.date,
          x.pool_kind === "limitdown" ? "跌停池" : "涨停池",
        ]}
        empty={
          <Note>没有完全缺失的来源批次。分页不完整和隔离项仍单独核对。</Note>
        }
      />
      {r.scope?.map((t: string) => (
        <p key={t}>{t}</p>
      ))}
      {r.reason && <Note warm>{r.reason}</Note>}
      {!hosted && !m.remoteConfigured && (
        <Destination
          title="配置并启用行情来源"
          sub="联网修补需要可用的来源。"
          href="#sources"
        />
      )}
      <button
        className="btn gold"
        type="button"
        disabled={
          m.disabled ||
          m.busy ||
          !m.remoteConfigured ||
          !m.currentPlan ||
          m.details.loading
        }
        onClick={m.startRepair}
      >
        按此范围修补盘面来源
      </button>
    </>
  );
}

function actionList(items: Row[]) {
  const scope = (r: Row) =>
    r.scope === "outside_window"
      ? "本窗口之外"
      : r.scope === "window"
        ? "当前窗口"
        : "日期范围待核验";
  return (
    <DataRows
      caption="特殊公司行动"
      heads={["股票", "日期", "范围", "核验说明"]}
      rows={items}
      align={{ 1: "left", 2: "left", 3: "left" }}
      rowKey={(r, i) => [r.instrument_id, r.date, i].join(":")}
      sortBy={[
        (r) => r.code || r.instrument_id,
        (r) => r.date,
        scope,
        (r) => r.reason,
      ]}
      cells={(r) => [
        <b>{r.code || r.instrument_id}</b>,
        r.date || "日期待核验",
        scope(r),
        <span className="ui-result">{r.reason}</span>,
      ]}
    />
  );
}

export function DataAudit({
  model: m,
  open,
  panel,
}: Props & { panel: DataPanel }) {
  const module = m.opened?.module;
  const changed = () => {
    m.details.reload();
    m.onReload();
  };
  const stale =
    m.details.data?.stale ||
    m.audit?.stale ||
    m.details.data?.plan_id !== m.audit?.plan_id;
  const problems = ["quote_gaps", "analysis_bars", "daily_raw"].includes(
    module,
  );
  return (
    <>
      <div className="spread wrap">
        <p className="sub">{auditLabel(m)}</p>
        <div className="elastic">
          {check(m)}
          <button
            className="btn small"
            type="button"
            disabled={m.details.loading || m.busy}
            onClick={changed}
          >
            <RefreshCw size={14} />
            刷新核验
          </button>
        </div>
      </div>
      {m.error && <ErrorBox message={m.error} />}
      {previewData && panel === "details" && <Note>{previewHint}</Note>}
      {m.opened?.coverage_progress && (
        <Note>
          {m.opened.coverage_progress.basis} {m.opened.coverage_progress.reason}
        </Note>
      )}
      {m.details.loading && !m.details.data ? (
        <Loading />
      ) : m.details.error ? (
        <ErrorBox message={m.details.error} retry={m.details.reload} />
      ) : (
        <>
          {stale && (
            <Note warm>
              原核验报告不适用于当前发布和身份版本，请重新核验后处理。
            </Note>
          )}
          {panel === "repair" ? (
            <Repair model={m} open={open} />
          ) : problems ? (
            <>
              <GapSourceCheck
                planKey={m.auditKey}
                disabled={
                  m.disabled || !!stale || !m.currentPlan || m.details.loading
                }
                remoteConfigured={m.remoteConfigured}
                onTask={m.onTask}
                onChanged={changed}
              />
              <GapList daily={m.full?.daily} />
              <Destination
                title="缺口处理计划"
                sub="单列可补报价、冲突与盘面来源缺失批次。"
                action={() => open("repair")}
              />
            </>
          ) : module === "security_identity" ? (
            <DeskListing model={m} changed={changed} />
          ) : module === "corporate_actions" ? (
            <CorporateActionScope
              actions={m.full?.corporate_actions}
              renderItems={actionList}
            />
          ) : (
            <div className="report-chunk">
              <p>{m.opened?.description}</p>
              <p>{m.localState(module)}</p>
            </div>
          )}
          {!!m.full?.failures?.length && (
            <ErrorBox message={m.full.failures.join("；")} />
          )}
          {m.opened?.snapshot_quality_note && (
            <Note>{m.opened.snapshot_quality_note}</Note>
          )}
        </>
      )}
    </>
  );
}
