import { useState } from "react";
import type { FormEvent } from "react";
import { Clock3, Plus, Save, X } from "lucide-react";
import InstrumentSearch from "../../components/InstrumentSearch";
import DatePicker from "../../components/DatePicker";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { useApi } from "../../lib/api";
import {
  appendResearchEvent,
  saveResearchCandidate,
} from "./coreObservationApi";
import type {
  DiscoveryItem,
  DiscoverySeed,
  Evidence,
  Lifecycle,
  PoolHistory,
  PoolItem,
  PoolResponse,
  ResearchInput,
  ResearchPath,
} from "./coreObservationApi";
import {
  attentionAssessment,
  discoverySeed,
  lifecycleLabels,
  pathLabels,
  record,
  researchInput,
  scopeOf,
  text,
  validateResearch,
} from "./coreObservationPresentation";

function emptyResearch(date: string): ResearchInput {
  return {
    name: "",
    observed_date: date,
    direction: "",
    batch: "",
    paths: [],
    lifecycle: "trial",
    reason: "",
    evidence: [{ date, title: "", detail: "" }],
    falsification: [],
  };
}

export function CoreResearchForm({
  item,
  seed,
  date,
  onSaved,
  onReload,
}: {
  item?: PoolItem;
  seed?: DiscoverySeed;
  date: string;
  onSaved: (id?: string) => void;
  onReload: () => void;
}) {
  const [value, setValue] = useState<ResearchInput>(() =>
    item
      ? {
          ...researchInput(item),
          observed_date:
            date > item.effective_date ? date : item.effective_date,
        }
      : seed
        ? {
            ...seed.research,
            paths: [...seed.research.paths],
            evidence: seed.research.evidence.map((entry) => ({ ...entry })),
            falsification: [...seed.research.falsification],
          }
        : emptyResearch(date),
  );
  const [instrumentId, setInstrumentId] = useState(
    item?.instrument_id || seed?.instrument_id || "",
  );
  const [falsification, setFalsification] = useState(
    item?.falsification.join("\n") ||
      seed?.research.falsification.join("\n") ||
      "",
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState(false);
  const update = <K extends keyof ResearchInput>(
    key: K,
    next: ResearchInput[K],
  ) => setValue((old) => ({ ...old, [key]: next }));
  const evidenceChange = (index: number, key: keyof Evidence, next: string) =>
    update(
      "evidence",
      value.evidence.map((row, i) =>
        i === index ? { ...row, [key]: next } : row,
      ),
    );
  async function submit(event: FormEvent) {
    event.preventDefault();
    const input = {
      ...value,
      falsification: falsification
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    };
    const invalid = validateResearch(input, instrumentId);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      const result = item
        ? await appendResearchEvent(item, input)
        : await saveResearchCandidate(instrumentId, input);
      onSaved(text(record(result).candidate_id));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "研究资料未保存，请重试。",
      );
      setConflict(record(cause).status === 409);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="core-research-form" onSubmit={submit}>
      <p className="core-note">
        人工研究记录不会自动认证龙头或生成交易。保存为新增修订，旧记录继续留存；今天补录的历史资料不会变成过去已知的计划。
      </p>
      {seed && !item && (
        <div className="core-discovery-prefill">
          <strong>
            由复盘发现预填：{seed.research.name} · {seed.instrument_id}
          </strong>
          <p>
            原始依据日 {seed.source_date}；本次观察日期为服务端今日{" "}
            {seed.research.observed_date}
            。请复核理由、队列与证伪后保存，不会回填历史计划。
          </p>
          <small className="core-source-fingerprint">
            来源指纹 {seed.source_fingerprint}
          </small>
        </div>
      )}
      {item ? (
        <div className="core-edit-identity">
          <strong>{item.name}</strong> {item.instrument_id}
          <span>
            当前修订 {item.revision} · 已知日 {item.knowledge_date}
          </span>
        </div>
      ) : !seed ? (
        <div>
          <label>选择本地股票</label>
          <InstrumentSearch
            stocksOnly
            disabled={busy}
            placeholder="搜索主板核心 / 创业板套利观察股票"
            onSelect={(id, row) => {
              if (!scopeOf(id)) {
                setError("当前仅接受沪深主板与独立创业板套利观察。");
                return;
              }
              setInstrumentId(id);
              update("name", typeof row.name === "string" ? row.name : id);
              setError("");
            }}
          />
          <p className="core-note">
            {instrumentId
              ? `${value.name} · ${instrumentId} · ${scopeOf(instrumentId) === "growth_arbitrage" ? "创业板套利观察" : "主板核心研究"}`
              : "尚未选择股票"}
          </p>
        </div>
      ) : null}
      <fieldset disabled={busy}>
        <div className="core-form-grid">
          <label>
            观察日期
            <DatePicker
              value={value.observed_date}
              onChange={(d) => update("observed_date", d)}
              ariaLabel="研究观察日期"
            />
          </label>
          <label>
            研究方向
            <input
              required
              maxLength={120}
              value={value.direction}
              placeholder="填写有来源的业务 / 催化方向"
              onChange={(e) => update("direction", e.target.value)}
            />
          </label>
          <label>
            队列 / 批次
            <input
              required
              maxLength={120}
              value={value.batch}
              placeholder="区分新方向、新批次或同股再修复"
              onChange={(e) => update("batch", e.target.value)}
            />
          </label>
          <label>
            观察优先级
            <select
              value={value.lifecycle}
              onChange={(e) => update("lifecycle", e.target.value as Lifecycle)}
            >
              {Object.entries(lifecycleLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="core-path-choice">
          <span>研究路径</span>
          {Object.entries(pathLabels).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={value.paths.includes(key as ResearchPath)}
                onChange={(e) =>
                  update(
                    "paths",
                    e.target.checked
                      ? [...value.paths, key as ResearchPath]
                      : value.paths.filter((p) => p !== key),
                  )
                }
              />
              {label}
            </label>
          ))}
        </div>
        <label>
          截至观察日的研究理由
          <textarea
            required
            rows={3}
            maxLength={1600}
            value={value.reason}
            placeholder="为什么此时值得观察？具体价格结构、业务证据或同方向对照是什么？"
            onChange={(e) => update("reason", e.target.value)}
          />
        </label>
        <div className="core-section-title">
          <h3>有日期的观察证据</h3>
          <button
            className="btn"
            type="button"
            disabled={value.evidence.length >= 16}
            onClick={() =>
              update("evidence", [
                ...value.evidence,
                { date: value.observed_date, title: "", detail: "" },
              ])
            }
          >
            <Plus size={14} />
            添加证据
          </button>
        </div>
        {value.evidence.map((entry, index) => (
          <div className="core-evidence-form" key={index}>
            <div className="core-form-grid">
              <label>
                资料日期
                <DatePicker
                  value={entry.date}
                  max={value.observed_date}
                  onChange={(d) => evidenceChange(index, "date", d)}
                  ariaLabel={`证据${index + 1}日期`}
                />
              </label>
              <label>
                证据标题
                <input
                  required
                  maxLength={160}
                  value={entry.title}
                  onChange={(e) =>
                    evidenceChange(index, "title", e.target.value)
                  }
                />
              </label>
            </div>
            <label>
              已知事实
              <textarea
                required
                rows={2}
                maxLength={1600}
                value={entry.detail}
                onChange={(e) =>
                  evidenceChange(index, "detail", e.target.value)
                }
              />
            </label>
            <label>
              来源链接（可选）
              <input
                type="url"
                maxLength={2000}
                value={entry.url || ""}
                placeholder="https://…"
                onChange={(e) => evidenceChange(index, "url", e.target.value)}
              />
            </label>
            {value.evidence.length > 1 && (
              <button
                type="button"
                className="core-text-button"
                onClick={() =>
                  update(
                    "evidence",
                    value.evidence.filter((_, i) => i !== index),
                  )
                }
              >
                <X size={13} />
                移除此条未保存证据
              </button>
            )}
          </div>
        ))}
        <label>
          具体证伪条件（每行一条）
          <textarea
            required
            rows={4}
            maxLength={4800}
            value={falsification}
            placeholder="写清参照日期、价位 / 可观察事实，以及出现后取消哪一假设；不能仅写继续观察。"
            onChange={(e) => setFalsification(e.target.value)}
          />
        </label>
        {value.lifecycle === "archived" && (
          <p className="core-warning">
            退出重点只撤销原参与假设并保留档案。后续反弹不自动恢复资格，新的修复需要追加有证据的复核。
          </p>
        )}
      </fieldset>
      {error && (
        <div role="alert">
          <ErrorBox message={error} />
          {conflict && (
            <button className="btn" type="button" onClick={onReload}>
              重读当前档案后再维护
            </button>
          )}
        </div>
      )}
      <div className="core-form-actions">
        <small>
          本次{item ? `追加修订，检查版本 ${item.revision}` : "新增研究候选"}
          ；不创建订单或采集任务。
        </small>
        <button
          className="btn primary"
          disabled={busy || conflict}
          type="submit"
        >
          <Save size={15} />
          {busy ? "保存中…" : item ? "追加研究记录" : "纳入研究候选"}
        </button>
      </div>
    </form>
  );
}

function EventHistory({ item }: { item: PoolItem }) {
  const history = useApi<PoolHistory>(
    `/core-observation/pool/${encodeURIComponent(item.candidate_id)}/history`,
  );
  return (
    <details className="core-history">
      <summary>
        历次维护档案{history.data ? ` · ${history.data.total}条` : ""}
      </summary>
      {history.loading && <Loading />}
      {history.error && (
        <ErrorBox message={history.error} retry={history.reload} />
      )}
      {history.data?.items.map((event, index) => {
        const research = record(event.research);
        return (
          <article key={index}>
            <strong>
              修订 {String(event.revision ?? "—")} ·{" "}
              {text(event.effective_date)}
            </strong>
            <small>
              应用已知日 {text(event.knowledge_date)} ·{" "}
              {lifecycleLabels[text(research.lifecycle) as Lifecycle] ||
                "状态待核验"}
            </small>
            <p>{text(research.reason)}</p>
          </article>
        );
      })}
    </details>
  );
}

export function CoreEvaluationProgress({ item }: { item: PoolItem }) {
  const assessment = attentionAssessment(item);
  return (
    <div
      className="core-evaluation-progress"
      role="status"
      data-state={assessment.state}
    >
      <Clock3 size={16} aria-hidden="true" />
      <div>
        <strong>{assessment.label}</strong>
        <p>
          {assessment.reasons[0] ||
            "资料已保存，等待唯一worker准备真实行情背景与结构评估；完成后自动更新重点、候补或风险状态。"}
        </p>
        <small>
          {text(assessment.basis_date)
            ? `评估依据 ${text(assessment.basis_date)}`
            : "下一步：准备来源 → 核验结构 → 更新观察层级"}
        </small>
      </div>
    </div>
  );
}

export default function CorePoolEditor({
  date,
  initialId,
  initialDiscovery,
  onClose,
  onSaved,
}: {
  date: string;
  initialId?: string;
  initialDiscovery?: DiscoveryItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const pool = useApi<PoolResponse>("/core-observation/pool");
  const [selected, setSelected] = useState(initialId || "");
  const [useDiscovery, setUseDiscovery] = useState(!!initialDiscovery);
  const [saved, setSaved] = useState("");
  const item =
    pool.data?.items.find((candidate) => candidate.candidate_id === selected) ||
    (useDiscovery && initialDiscovery
      ? pool.data?.items.find(
          (candidate) =>
            candidate.instrument_id === initialDiscovery.instrument_id,
        )
      : undefined);
  const seed =
    useDiscovery && initialDiscovery && pool.data
      ? discoverySeed(initialDiscovery, pool.data.date)
      : null;
  const missing = !!selected && !!pool.data && !pool.loading && !item;
  return (
    <Modal title="维护持续观察池" wide onClose={onClose}>
      <div className="core-pool-editor">
        <label>
          当前维护档案
          <select
            value={item?.candidate_id || selected}
            onChange={(e) => {
              setUseDiscovery(false);
              setSelected(e.target.value);
              setSaved("");
            }}
          >
            <option value="">＋ 新增研究候选</option>
            {pool.data?.items.map((candidate) => (
              <option
                key={candidate.candidate_id}
                value={candidate.candidate_id}
              >
                {candidate.name} · {candidate.instrument_id} ·{" "}
                {lifecycleLabels[candidate.lifecycle]}
              </option>
            ))}
          </select>
        </label>
        {useDiscovery && (
          <button
            type="button"
            className="core-text-button"
            onClick={() => {
              setUseDiscovery(false);
              setSelected("");
            }}
          >
            改为手工新增研究候选
          </button>
        )}
        {useDiscovery && item && (
          <p className="core-warning">
            该股已有持续档案，下面显示当前真实维护版本。发现建议没有覆盖已有路径、理由或生命周期；需要修改时请明确追加。
          </p>
        )}
        <p className="core-note">
          这里读取当前维护版本，不改写已冻结的历史快照。观察优先级与核心历史、价格条件、参与资格分别记录。
        </p>
        {item && <CoreEvaluationProgress item={item} />}
        {pool.loading && <Loading />}
        {pool.error && <ErrorBox message={pool.error} retry={pool.reload} />}
        {saved && (
          <p role="status" className="core-saved">
            {saved}
          </p>
        )}
        {missing && (
          <ErrorBox
            message="当前档案未找到，请重新读取后选择。"
            retry={pool.reload}
          />
        )}
        {pool.data && !pool.loading && !missing && (
          <CoreResearchForm
            key={`${selected}:${item?.revision || 0}:${useDiscovery ? initialDiscovery?.source_fingerprint : "manual"}`}
            item={item}
            seed={!item && seed ? seed : undefined}
            date={date}
            onReload={pool.reload}
            onSaved={(id) => {
              setUseDiscovery(false);
              if (id) setSelected(id);
              setSaved(
                "已保存 · 待系统评估。唯一worker将准备真实行情背景并核验结构，完成后自动更新重点 / 候补 / 风险；无需逐只开启。",
              );
              pool.reload();
              onSaved();
            }}
          />
        )}
        {item && (
          <EventHistory
            key={`${item.candidate_id}:${item.revision}`}
            item={item}
          />
        )}
      </div>
    </Modal>
  );
}
