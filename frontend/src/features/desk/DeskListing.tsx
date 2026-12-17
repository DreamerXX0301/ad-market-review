import { useEffect, useRef } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import type { Row } from "../../lib/api";
import { dateTime, integer } from "../../lib/format";
import {
  identityLabels,
  useListingIdentity,
  type ListingModel,
} from "../data/ListingIdentityPanel";
import type { CoverageModel } from "../data/CoveragePanel";
import {
  listingEvidence,
  listingEvidenceLines,
  listingIdentityView,
} from "../data/dataPresentation";
import { DataRows, Fold, Metrics, Note } from "./Prototype";
import { Field } from "./DeskControls";
import { pair } from "./coverageData";

const exchanges = [
  ["上交所股票名录", "https://www.sse.com.cn/assortment/stock/list/share/"],
  [
    "深交所上市公告",
    "https://www.szse.cn/disclosure/notice/company/index.html",
  ],
  ["北交所官网", "https://www.bse.cn/"],
];

function IdentityRows({
  rows,
  label,
  model: f,
}: {
  rows: Row[];
  label: string;
  model: ListingModel;
}) {
  const current = f.result.data?.summary_is_current === true;
  return (
    <DataRows
      caption={label}
      classes="desk-listing-rows"
      sortBy={[
        (r) => r.name || r.instrument_id,
        (r) => listingEvidence(r, current).sourceDate,
        (r) => listingEvidence(r, current).title,
        null,
      ]}
      align={{ 1: "left", 2: "left", 3: "center" }}
      heads={["股票", "名录上市日", "核验依据与下一步", "操作"]}
      rows={rows}
      rowKey={(r) => r.instrument_id}
      size={10}
      cells={(r) => {
        const evidence = listingEvidence(r, current);
        const lines = listingEvidenceLines(r, current);
        return [
          <div className="ui-twoways">
            <b>{r.name || r.instrument_id}</b>
            <CopyStockCode instrumentId={r.instrument_id} variant="full" />
          </div>,
          <div className="ui-twoways">
            <b>
              {evidence.sourceDate ||
                (r.source_list_date ? "日期无效" : "未提供")}
            </b>
            <small>{identityLabels[r.listing_status] || "待核验"}</small>
          </div>,
          <div className="desk-listing-proof">
            <strong>{evidence.title}</strong>
            <span>
              {evidence.editable || r.evidence_kind === "source_list_date"
                ? evidence.next
                : r.reason}
            </span>
            {lines.length > 0 && (
              <details>
                <summary>
                  {evidence.quoted
                    ? "有效报价 " + integer(evidence.count) + " 条 · 查看依据"
                    : evidence.absent
                      ? "原始包和分析行情均无记录 · 查看依据"
                      : "查看核验记录"}
                </summary>
                <p>
                  {r.source || "来源待核验"} · {r.reason}
                </p>
                {lines.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
                {r.confirmed_at_ms && (
                  <p>记录时间 {dateTime(r.confirmed_at_ms)}</p>
                )}
              </details>
            )}
          </div>,
          evidence.editable ? (
            <button
              type="button"
              className="link"
              disabled={!f.ready || f.busy || !!f.editing}
              onClick={() => f.open(r)}
            >
              {r.listing_status === "pending"
                ? "更正状态"
                : evidence.mayMarkPending
                  ? "核对身份"
                  : "记录说明"}
            </button>
          ) : (
            <span className="meta">依名录更新</span>
          ),
        ];
      }}
      empty={<p className="sub">{label}暂无明细。</p>}
    />
  );
}

function IdentityForm({ model: f }: { model: ListingModel }) {
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (f.editing) form.current?.scrollIntoView({ block: "nearest" });
  }, [f.editing]);
  if (!f.editing) return null;
  const pending = f.status === "pending";
  return (
    <div className="report-chunk ui-plan desk-identity-form" ref={form}>
      <div className="spread">
        <h3>{f.editing.name || "人工核验上市身份"}</h3>
        <span className="tag">观察业务日 {f.editing.business_date}</span>
      </div>
      <div className="two">
        <label className="ui-field">
          完整证券代码
          <textarea
            rows={f.editing.instrument_id ? 1 : 2}
            placeholder="一行一项，最多 128 个完整代码"
            disabled={f.busy}
            readOnly={!!f.editing.instrument_id}
            maxLength={1800}
            value={f.codes}
            onChange={(e) => f.setCodes(e.target.value)}
          />
        </label>
        <Field
          label="处理方式"
          value={f.status}
          change={f.setStatus}
          items={[
            ["unknown", "保留待核验或撤销人工待上市"],
            ...(f.scope.mayMarkPending
              ? [["pending", "已核对明确依据，标记待上市"] as const]
              : []),
          ]}
          disabled={f.busy || !f.scope.mayMarkPending}
        />
      </div>
      {pending ? (
        <Note warm>
          请确认每只股票都有明确的待上市依据。保存后暂时移出上市日期核验分母，仍保留在证券名录中。
        </Note>
      ) : (
        <p className="sub">
          保存说明会撤销所选股票原有的人工待上市判断。仅当本版原始包和分析行情均已核实无记录，且名录未提供上市日期时，才可选择待上市。
        </p>
      )}
      <label className="ui-field">
        核验说明（必填）
        <textarea
          rows={2}
          required
          disabled={f.busy}
          maxLength={1000}
          value={f.reason}
          onChange={(e) => f.setReason(e.target.value)}
          placeholder="说明核对的公告、日期与依据，或更正原因"
        />
      </label>
      <label className="ui-field">
        补充依据（选填）
        <textarea
          rows={2}
          disabled={f.busy}
          maxLength={4000}
          value={f.evidence}
          onChange={(e) => f.setEvidence(e.target.value)}
          placeholder="公告出处或核验备注"
        />
      </label>
      <span role="status" className="sub">
        {f.issue ||
          "已选 " +
            f.draft.payload?.instrument_ids.length +
            " 只 · 不写入上市日，不改历史行情"}
      </span>
      {f.error && <ErrorBox message={f.error} />}
      <div className="elastic">
        <button
          className="btn"
          type="button"
          disabled={f.busy}
          onClick={() => f.setEditing(null)}
        >
          取消
        </button>
        <button
          type="button"
          className="btn gold"
          onClick={f.submit}
          disabled={!!f.issue || !f.ready || f.busy}
        >
          {f.busy ? "保存中…" : pending ? "确认标记待上市" : "保存为待核验"}
        </button>
      </div>
    </div>
  );
}

export function DeskListing({
  model: m,
  changed,
  onSaving,
}: {
  model: CoverageModel;
  changed: () => void;
  onSaving?: (value: boolean) => void;
}) {
  const f = useListingIdentity({
    disabled: m.disabled || m.loading,
    onSaved: changed,
    onVerify: m.checkLocal,
    verifying: m.busy,
    expectedSnapshot: m.audit?.snapshot_id,
    expectedDay: m.audit?.target_date,
    onSaving,
  });
  const data = f.result.data,
    ids = f.identities,
    counts = listingIdentityView(ids);
  const refresh = () => {
    f.result.reload();
    changed();
  };
  return (
    <>
      <div className="spread">
        <span className="sub">
          {data?.summary_is_current
            ? "本版报价核验 · " + dateTime(ids?.checked_at_ms)
            : "上市日期以来源证券名录为准"}
        </span>
        <div className="elastic">
          <button
            className="btn small"
            type="button"
            disabled={f.result.loading || f.busy}
            onClick={refresh}
          >
            <RefreshCw size={14} /> 刷新上市身份
          </button>
          <button
            className="btn small"
            type="button"
            disabled={!f.ready || f.busy || !!f.editing}
            onClick={() => f.open()}
          >
            批量人工核验
          </button>
        </div>
      </div>
      {f.result.error && <ErrorBox message={f.result.error} retry={refresh} />}
      {f.result.loading && !data && <Loading />}
      {f.mismatch ? (
        <Note warm>
          名录与当前行情的业务日或版本不同，请刷新上市身份后重试。
        </Note>
      ) : ids ? (
        <>
          <Metrics
            inset
            rows={[
              ["名录总量", integer(counts.catalog), "不含指数"],
              [
                "上市日期已核",
                pair(counts.listed, counts.expected),
                "已核 / 应核股票",
              ],
              ["仍需核验", integer(counts.unknown), "保留在分母"],
              ["有依据的待上市", integer(counts.pending), "暂不计入分母"],
            ]}
          />
          {counts.expected == null && (
            <Note warm>名录分项数量未能核对，暂不计算覆盖比例。</Note>
          )}
          {data?.summary_is_current !== true && (
            <Note warm>
              尚无匹配本版行情和人工记录的报价核验。请先核验本地数据，旧版无报价记录不能排除分母。
            </Note>
          )}
          {f.saved && (
            <p role="status">
              人工核验已保存，请重新核验本地数据，更新逐股范围。
            </p>
          )}
          <div className="desk-listing-guide">
            <p>
              缺上市日或缺报价都不能单独证明待上市。核对证券名称、代码和上市公告，首条报价日不能代替上市日。
            </p>
            <div className="elastic">
              {exchanges.map(([name, href]) => (
                <a
                  key={name}
                  className="link"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                >
                  {name} <ArrowUpRight size={13} />
                </a>
              ))}
            </div>
          </div>
          <IdentityForm model={f} />
          {counts.unknown !== 0 && (
            <section className="vlist">
              <h3>仍需核验 · {integer(counts.unknown)} 只</h3>
              <IdentityRows
                rows={ids.unknown || []}
                label="仍需核验"
                model={f}
              />
            </section>
          )}
          {counts.pending !== 0 && (
            <section className="vlist">
              <h3>待上市 · {integer(counts.pending)} 只</h3>
              <IdentityRows
                rows={ids.pending_listing || []}
                label="待上市"
                model={f}
              />
            </section>
          )}
          <Fold
            title="每只股票最近一次人工核验"
            meta={(data?.confirmations?.length ?? "—") + " 条"}
          >
            <DataRows<Row>
              caption="人工核验记录"
              align={{ 1: "left", 2: "left" }}
              sortBy={[
                (r) => r.instrument_id,
                (r) => identityLabels[r.status] || r.status,
                (r) => r.reason,
                (r) => r.created_at_ms,
              ]}
              initialOrder={{ column: 3, direction: "desc" }}
              heads={["股票", "人工状态", "依据与说明", "记录时间"]}
              rows={data?.confirmations || []}
              rowKey={(r, i) => r.confirmation_id || String(i)}
              cells={(r) => [
                r.instrument_id,
                <span className="ui-twoways">
                  {identityLabels[r.status] || "待核验"}
                  <small>观察日 {r.observed_business_date || "未知"}</small>
                </span>,
                <div className="ui-result">
                  {r.reason}
                  <p>{r.evidence}</p>
                </div>,
                dateTime(r.created_at_ms),
              ]}
              empty={<p className="sub">暂无人工核验记录。</p>}
            />
          </Fold>
        </>
      ) : !f.result.loading && !f.result.error ? (
        <Note>尚无可核验的股票名录，请先完成主行情初始化。</Note>
      ) : null}
    </>
  );
}
