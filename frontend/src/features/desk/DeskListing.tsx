import { useEffect, useRef } from "react";
import { ArrowUpRight } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import type { Row } from "../../lib/api";
import { dateTime, integer } from "../../lib/format";
import {
  identityLabels,
  evidenceLabels,
  useListingIdentity,
} from "../data/ListingIdentityPanel";
import type { CoverageModel } from "../data/CoveragePanel";
import {
  listingConfirmationDraft,
  listingEvidenceLines,
  listingIdentityView,
} from "../data/dataPresentation";
import { DataRows, Fold, Metrics, Note } from "./Prototype";
import { Field } from "./DeskControls";

export function DeskListing({
  model: m,
  changed,
}: {
  model: CoverageModel;
  changed: () => void;
}) {
  const f = useListingIdentity({
    disabled: m.disabled,
    onSaved: changed,
    onVerify: m.checkLocal,
    verifying: m.busy,
  });
  const data = f.result.data,
    ids = f.identities,
    counts = listingIdentityView(ids);
  const form = useRef<HTMLDivElement>(null);
  const draft = listingConfirmationDraft(
    f.codes,
    f.status,
    f.reason,
    f.evidence,
    data?.business_date,
  );
  const quoted = f.editing?.listing_status === "quoted_unknown_date";
  useEffect(() => {
    if (f.editing) form.current?.scrollIntoView({ block: "nearest" });
  }, [f.editing]);
  const render = (rows: Row[], label: string) => (
    <DataRows
      caption={label}
      sortBy={[
        (r) => r.name || r.instrument_id,
        (r) => r.source_list_date || identityLabels[r.listing_status],
        (r) => evidenceLabels[r.evidence_kind],
        null,
      ]}
      align={{ 1: "left", 2: "left", 3: "center" }}
      heads={["股票", "身份与日期", "核验依据", "操作"]}
      rows={rows}
      rowKey={(r) => r.instrument_id}
      size={10}
      cells={(r) => [
        <div className="ui-twoways">
          <b>{r.name || r.instrument_id}</b>
          <CopyStockCode instrumentId={r.instrument_id} variant="full" />
        </div>,
        <div className="ui-twoways">
          <b>{identityLabels[r.listing_status] || "待核验"}</b>
          <span className="sub">{r.source_list_date || "来源日期未提供"}</span>
        </div>,
        <div className="ui-result">
          <strong>{evidenceLabels[r.evidence_kind] || "依据待核验"}</strong>
          <p>{r.reason || "尚无可确认的依据"}</p>
          <small>
            {r.source || "来源待核验"}{" "}
            {r.effective_business_date || r.confirmed_date || ""}{" "}
            {r.confirmed_at_ms ? dateTime(r.confirmed_at_ms) : ""}
          </small>
          {!!listingEvidenceLines(r).length && (
            <Fold title="查看补充依据">
              {listingEvidenceLines(r).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </Fold>
          )}
        </div>,
        r.can_edit && r.evidence_kind !== "source_list_date" ? (
          <button
            type="button"
            className="link"
            disabled={f.busy}
            onClick={() => f.open(r)}
          >
            {r.listing_status === "pending"
              ? "更正状态"
              : r.listing_status === "quoted_unknown_date"
                ? "补充人工说明"
                : "标记待上市"}
          </button>
        ) : (
          "依来源证据更新"
        ),
      ]}
      empty={<p className="sub">{label} · 暂无记录</p>}
    />
  );
  return (
    <>
      <div className="spread wrap">
        <h3>上市身份与核验依据</h3>
        <div className="elastic">
          <button
            className="btn small"
            type="button"
            disabled={f.result.loading || f.busy}
            onClick={f.result.reload}
          >
            刷新上市身份
          </button>
          <button
            className="btn small"
            type="button"
            disabled={f.result.loading || f.busy || !data}
            onClick={() => f.open()}
          >
            人工核验标记
          </button>
        </div>
      </div>
      {f.result.error && (
        <ErrorBox message={f.result.error} retry={f.result.reload} />
      )}
      {f.result.loading && !data && <Loading />}
      {ids && (
        <Metrics
          inset
          rows={[
            ["名录总量", integer(counts.catalog)],
            [
              "上市日期核验",
              integer(counts.listed) + " / " + integer(counts.expected),
            ],
            ["有依据的待上市", integer(counts.pending), "不计入分母"],
            ["仍需核验", integer(counts.unknown), "保留在分母"],
          ]}
        />
      )}
      <Note>
        先核验本地名录、上市日期和实际报价。首次留存 K
        线不能代替上市日。待上市需要来源未来上市日或人工依据及无报价证据；下次盘后增量会重新核对。
      </Note>
      <div className="elastic">
        <a
          className="btn small"
          href="https://www.sse.com.cn/assortment/stock/list/share/"
          target="_blank"
          rel="noreferrer"
        >
          上交所股票名录 <ArrowUpRight size={14} />
        </a>
        <a
          className="btn small"
          href="https://www.szse.cn/disclosure/notice/company/index.html"
          target="_blank"
          rel="noreferrer"
        >
          深交所上市公告 <ArrowUpRight size={14} />
        </a>
      </div>
      {data?.summary_is_current === false && (
        <Note warm>
          行情或人工确认发生变化，旧代无报价记录不能用于排除分母。请重新核验。
        </Note>
      )}
      {f.saved && (
        <p role="status">人工核验已保存，请重新核验当前代际逐股范围。</p>
      )}
      {f.editing && (
        <div className="report-chunk ui-plan" ref={form}>
          <div className="spread wrap">
            <h3>{f.editing.name || "人工核验上市身份"}</h3>
            <span className="tag">{data?.business_date}</span>
          </div>
          <label className="ui-field">
            完整证券代码
            <textarea
              rows={3}
              placeholder="一行一项，最多 128 个完整代码"
              disabled={f.busy}
              value={f.codes}
              onChange={(e) => f.setCodes(e.target.value)}
            />
          </label>
          <Field
            label="处理方式"
            value={f.status}
            change={f.setStatus}
            items={
              quoted
                ? [["unknown", "已有报价 · 保持待核验"]]
                : [
                    ["pending", "标记待上市"],
                    ["unknown", "恢复待核验／更正原确认"],
                  ]
            }
            disabled={f.busy}
          />
          <label className="ui-field">
            依据与说明
            <textarea
              rows={2}
              required
              disabled={f.busy}
              maxLength={1000}
              value={f.reason}
              onChange={(e) => f.setReason(e.target.value)}
              placeholder="必填，说明身份、事件日期和核对依据"
            />
          </label>
          <label className="ui-field">
            补充依据
            <textarea
              disabled={f.busy}
              maxLength={4000}
              value={f.evidence}
              onChange={(e) => f.setEvidence(e.target.value)}
              placeholder="公告原文或来源，可选"
            />
          </label>
          <span role="status" className="sub">
            {draft.error ||
              "完整代码 " +
                draft.payload?.instrument_ids.length +
                " 个 · 仅更新人工依据，不改写历史行情"}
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
              disabled={
                !!draft.error || m.disabled || f.busy || f.result.loading
              }
            >
              {f.busy ? "保存中…" : "保存人工核验"}
            </button>
          </div>
        </div>
      )}
      {ids && (
        <>
          <h3>待上市 · {integer(counts.pending)} 只</h3>
          {render(ids.pending_listing || [], "待上市")}
          <h3>仍需核验 · {integer(counts.unknown)} 只</h3>
          {render(ids.unknown || [], "仍需核验")}
        </>
      )}
      <Fold
        title="最近人工核验记录"
        meta={(data?.confirmations?.length ?? "—") + " 条"}
      >
        <DataRows<Row>
          caption="人工核验记录"
          align={{ 1: "left", 2: "left" }}
          sortBy={[
            (r) => r.instrument_id || r.instrument_ids?.join("、"),
            (r) => identityLabels[r.status] || r.status,
            (r) => r.reason,
            (r) =>
              r.confirmed_at_ms ??
              r.created_at_ms ??
              Date.parse(r.confirmed_date),
          ]}
          heads={["股票", "确认身份", "依据与说明", "记录时间"]}
          rows={data?.confirmations || []}
          rowKey={(r, i) => r.confirmation_id || String(i)}
          cells={(r) => [
            r.instrument_id || r.instrument_ids?.join("、"),
            identityLabels[r.status] || r.status,
            <div className="ui-result">
              {r.reason}
              <p>{r.evidence}</p>
            </div>,
            dateTime(r.confirmed_at_ms || r.created_at_ms || r.confirmed_date),
          ]}
          empty={<p className="sub">暂无人工核验记录。</p>}
        />
      </Fold>
    </>
  );
}
