import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import {
  instrumentSearchRequest,
  searchResultView,
} from "../../components/searchPresentation";
import { useApi, list, type Row } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import type { ZodiacForm as Model } from "../zodiac/ZodiacEditor";
import { relations, yearLabel } from "../zodiac/zodiacPresentation";
import { toggleStockSelection } from "../zodiac/zodiacInteractions";
import { Field, Pills, Drawer, useSearchTerm } from "./DeskControls";
import { FindInput, Fold, Note } from "./Prototype";

function Meta({ value: r, change }: { value: Row; change: (r: Row) => void }) {
  const links = String(r.linksText || "").split("\n");
  return (
    <div className="stack">
      <div className="ui-fields">
        <Field
          label="关联类型"
          value={r.relation_type}
          items={Object.entries(relations).map(([k, v]) => [k, v] as const)}
          change={(v) => change({ ...r, relation_type: v })}
        />
        {r.relation_type === "custom" && (
          <label className="ui-field">
            自定义名称
            <input
              value={r.custom_label}
              maxLength={30}
              placeholder="选填，最多 30 字"
              onChange={(e) => change({ ...r, custom_label: e.target.value })}
            />
          </label>
        )}
        <label className="ui-field full">
          观察理由
          <textarea
            maxLength={1000}
            rows={3}
            value={r.reason}
            onChange={(e) => change({ ...r, reason: e.target.value })}
            placeholder="选填，记录关联理由与后续关注点"
          />
          <small>{r.reason.length} / 1000</small>
        </label>
        <label className="ui-check full">
          <input
            type="checkbox"
            checked={r.focused}
            onChange={(e) => change({ ...r, focused: e.target.checked })}
          />
          重点关注
        </label>
      </div>
      <Fold
        title="依据链接"
        meta={links.filter(Boolean).length + " / 3"}
        expanded={links.some(Boolean)}
      >
        <div className="stack">
          {[0, 1, 2].map((i) => (
            <label key={i} className="ui-field">
              依据链接 {i + 1}
              <input
                type="url"
                maxLength={2000}
                value={links[i] || ""}
                onChange={(e) => {
                  const next = [...links];
                  next[i] = e.target.value;
                  change({ ...r, linksText: next.join("\n") });
                }}
                placeholder="https://"
              />
            </label>
          ))}
        </div>
      </Fold>
    </div>
  );
}

const status: Record<string, string> = {
  ready: "已核验",
  active: "已在池内，保留原信息",
  duplicate: "本批重复",
  ambiguous: "需确认准确证券",
  unrecognized: "未识别",
};
function Preview({ model: m }: { model: Model }) {
  const rows = m.preview || [];
  const edit = (index: number, fields: Row) =>
    m.setPreview(rows.map((r, i) => (i === index ? { ...r, ...fields } : r)));
  return (
    <>
      <div className="spread wrap">
        <h3>
          核对已选 · {m.chosen.length} / {rows.length} 项
        </h3>
        <button
          type="button"
          className="link"
          onClick={() => m.setPreview(null)}
        >
          返回编辑
        </button>
      </div>
      <Note>
        逐项核对证券和备注。近似建议与重名结果需手动指定，重复项保留一份。
      </Note>
      <div className="stack">
        {rows.map((r, i) => {
          const id = r.instrument_id;
          const name = r.candidates?.find(
            (c: Row) => c.instrument_id === id,
          )?.name;
          const disabled = !id || r.state === "duplicate";
          return (
            <div key={i} className="report-chunk stack">
              <div className="spread wrap">
                <label className="ui-check">
                  <input
                    type="checkbox"
                    disabled={disabled || m.busy}
                    checked={!!r.selected}
                    onChange={(e) => edit(i, { selected: e.target.checked })}
                  />
                  <b>{r.input}</b>
                </label>
                <span className={"tag" + (disabled ? " amber" : "")}>
                  {r.state === "ambiguous" && id
                    ? "已指定"
                    : status[r.state] || "待核验"}
                </span>
              </div>
              {r.state === "ambiguous" ? (
                <Field
                  label={"为" + r.input + "选择证券"}
                  value={id || ""}
                  items={[
                    ["", "请选择准确证券"],
                    ...list(r.candidates).map(
                      (c) =>
                        [
                          c.instrument_id,
                          c.name +
                            " " +
                            c.instrument_id +
                            (c.is_suggestion ? " · 近似建议" : ""),
                        ] as const,
                    ),
                  ]}
                  change={(v) => edit(i, { instrument_id: v, selected: !!v })}
                />
              ) : (
                <span className="sub">
                  {name !== r.input && name} {id}
                </span>
              )}
              {r.candidate_count > 20 && (
                <small className="sub">
                  匹配 {r.candidate_count} 项，仅列前 20 项。可输入完整代码。
                </small>
              )}
              {!disabled && r.state !== "active" && (
                <Fold
                  title="本项关联与备注"
                  meta={r.meta.focused ? "已设重点" : ""}
                >
                  <Meta value={r.meta} change={(v) => edit(i, { meta: v })} />
                </Fold>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
function Pick({ model: m }: { model: Model }) {
  const [query, search] = useState("");
  const term = useSearchTerm(query);
  const read = useApi<Row>(instrumentSearchRequest(term, false, true));
  const exact = read.data?.query === term && read.data?.stocks_only;
  const matches = list(exact ? read.data : null).filter(
    (r) => r.kind === "stock" && searchResultView(r).selectable,
  );
  const single = m.mode === "add";
  return (
    <>
      <FindInput
        label="搜索股票"
        placeholder="名称、代码、拼音或首字母"
        value={query}
        change={search}
      />
      {!!query.trim() && (
        <div className="vlist poolresults">
          {read.error ? (
            <ErrorBox message={read.error} retry={read.reload} />
          ) : read.loading || !term ? (
            <Loading />
          ) : matches.length ? (
            matches.map((r) => {
              const selected = m.selections.some(
                (a) => a.instrument_id === r.instrument_id,
              );
              return (
                <button
                  key={r.instrument_id}
                  type="button"
                  className="destination"
                  aria-pressed={selected}
                  aria-label={"选择" + r.name}
                  disabled={m.busy || (!selected && m.selections.length >= 100)}
                  onClick={() => {
                    m.setSelections((current) =>
                      single
                        ? selected
                          ? []
                          : [r]
                        : toggleStockSelection(current, r),
                    );
                    if (single) search("");
                    m.setError("");
                  }}
                >
                  <span className="grow">
                    <b>{r.name}</b>
                    <small>
                      {r.instrument_id} · {r.match_label || "本地股票"}
                    </small>
                  </span>
                  {r.is_suggestion && (
                    <span className="tag amber">近似建议</span>
                  )}
                  {selected ? <Check size={16} /> : <Plus size={16} />}
                </button>
              );
            })
          ) : (
            <Note>未找到匹配股票，请核对名称或代码。</Note>
          )}
        </div>
      )}
      <div className="stack">
        <div className="spread wrap">
          <b>
            {single ? "所选证券" : "已选 " + m.selections.length + " / 100 只"}
          </b>
          {!m.selections.length && (
            <small className="sub">从检索结果中选择</small>
          )}
        </div>
        {!!m.selections.length && (
          <div className="vlist poolresults">
            {m.selections.map((r) => {
              const check = m.currentChecks.find(
                (c) => c.instrument_id === r.instrument_id,
              );
              return (
                <div key={r.instrument_id} className="spread wrap ui-choice">
                  <span>
                    {r.name}{" "}
                    <small className="sub">
                      {r.instrument_id} ·{" "}
                      {check
                        ? status[check.state] || "未匹配"
                        : m.checkError
                          ? "核验失败"
                          : "正在核验"}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="icon small"
                    aria-label={"取消选择 " + r.name}
                    onClick={() =>
                      m.setSelections((current) =>
                        current.filter(
                          (a) => a.instrument_id !== r.instrument_id,
                        ),
                      )
                    }
                  >
                    <X size={15} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {m.checkError && (
        <ErrorBox
          message={m.checkError}
          retry={() => m.setCheckAttempt((n) => n + 1)}
        />
      )}
    </>
  );
}
export default function DeskZodiacEditor({ model: m }: { model: Model }) {
  const [review, setReview] = useState<Record<string, Row> | null>(null);
  const batch = m.mode === "batch",
    end = m.mode === "end";
  const paste = batch && m.pasteMode;
  const preview = paste ? !!m.preview : !!review;
  const duplicates =
    paste &&
    new Set(m.chosen.map((r) => r.instrument_id)).size !== m.chosen.length;
  const disabled =
    m.busy ||
    !m.head.business_date ||
    duplicates ||
    (paste
      ? preview
        ? !m.chosen.length
        : !m.text.trim()
      : m.searchMode && !m.searchReady);
  const submit = () => {
    if (disabled) return;
    if (paste && !preview) void m.inspect();
    else if (batch && !preview)
      setReview(
        Object.fromEntries(
          m.selections.map((r) => [r.instrument_id, { ...m.meta }]),
        ),
      );
    else void m.save(review || {});
  };
  const action = end
    ? "移入历史"
    : m.mode === "edit"
      ? "更新记录"
      : !batch
        ? "加入观察"
        : preview
          ? "加入观察 · " + (paste ? m.chosen.length : m.selections.length)
          : paste
            ? "解析并预览"
            : "核对已选 · " + m.selections.length;
  return (
    <Drawer
      title={end ? "移出 " + m.item?.name : m.title}
      side={!end}
      busy={m.busy}
      close={m.onClose}
      classes="ui-z-form"
      actions={
        <>
          <button
            type="button"
            className="btn"
            disabled={m.busy}
            onClick={m.onClose}
          >
            取消
          </button>
          <button
            type="button"
            className={end ? "btn solid" : "btn gold"}
            onClick={submit}
            disabled={disabled}
          >
            {m.busy ? "处理中…" : action}
          </button>
        </>
      }
    >
      <div className="spread wrap">
        <b>{yearLabel(m.year)}</b>
        <small className="sub">
          {m.adding ? "基准行情日 " : "操作日 "}
          {m.head.business_date || "待发布"}
        </small>
      </div>
      {end ? (
        <>
          <label className="ui-field">
            移出原因
            <textarea
              value={m.endReason}
              maxLength={1000}
              rows={4}
              onChange={(e) => m.setEndReason(e.target.value)}
            />
          </label>
          <Note>
            本轮记录和加入基准将保留在移出历史中。重新加入将创建新一轮。
          </Note>
        </>
      ) : (
        <>
          {batch && !preview && (
            <Pills
              label="添加方式"
              value={m.inputMethod}
              items={[
                ["paste", "粘贴名单"],
                ["search", "搜索多选"],
              ]}
              change={(v) => {
                m.setInputMethod(v);
                m.setError("");
              }}
            />
          )}
          {paste ? (
            preview ? (
              <Preview model={m} />
            ) : (
              <label className="ui-field">
                粘贴名单 · 最多 100 项
                <textarea
                  rows={5}
                  placeholder="名称、代码、拼音或首字母，按行或逗号分隔"
                  value={m.text}
                  onChange={(e) => {
                    m.setText(e.target.value);
                    m.setPreview(null);
                  }}
                />
              </label>
            )
          ) : review ? (
            <>
              <div className="spread wrap">
                <h3>逐项核对 · {m.selections.length} 只</h3>
                <button
                  className="link"
                  type="button"
                  onClick={() => setReview(null)}
                >
                  返回选择
                </button>
              </div>
              {m.selections.map((r) => (
                <div className="stack" key={r.instrument_id}>
                  <div className="spread wrap">
                    <b>
                      {r.name} · {r.instrument_id}
                    </b>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        m.setSelections(m.selections.filter((a) => a !== r));
                        if (m.selections.length <= 1) setReview(null);
                      }}
                    >
                      取消选择
                    </button>
                  </div>
                  {m.currentChecks.find(
                    (c) => c.instrument_id === r.instrument_id,
                  )?.state === "active" ? (
                    <Note>已在池内，保留原信息。</Note>
                  ) : (
                    <Fold title="本项关联与备注">
                      <Meta
                        value={review[r.instrument_id]}
                        change={(v) =>
                          setReview({ ...review, [r.instrument_id]: v })
                        }
                      />
                    </Fold>
                  )}
                </div>
              ))}
            </>
          ) : m.searchMode ? (
            <Pick model={m} />
          ) : (
            <h3>
              {m.item?.name} · {m.item?.instrument_id}
            </h3>
          )}
          {!preview && (
            <>
              {batch && <h3>本批共用信息 · 核对时可逐条修改</h3>}
              <Meta value={m.meta} change={m.setMeta} />
            </>
          )}
          {duplicates && <Note warm>有多项指向同一证券，请仅保留一项。</Note>}
        </>
      )}
      {m.error && (
        <div role="alert">
          <Note warm>{m.error}</Note>
        </div>
      )}
    </Drawer>
  );
}
