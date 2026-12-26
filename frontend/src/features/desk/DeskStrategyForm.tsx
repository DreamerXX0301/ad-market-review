import { SampleComparison } from "../strategies/StrategySample";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleCheck,
  ChevronRight,
  Copy,
  FlaskConical,
  Layers,
  ListChecks,
  ListFilter,
  LockKeyhole,
  RotateCcw,
  Save,
} from "lucide-react";
import type { Row } from "../../lib/api";
import type { StockForm } from "../strategies/Strategies";
import type { SectorForm } from "../sector/SectorStrategies";
import {
  sectorKindLabel,
  validateSectorRule,
} from "../sector/sectorPresentation";
import { boards, withUniverse } from "../strategies/Universe";
import {
  defaultHotUniverse,
  hotUniverseSummary,
  validateHotUniverse,
} from "../strategies/HotUniverse";
import TopicSelect from "../strategies/TopicSelect";
import PolicyScope from "../strategies/PolicyScope";
import StrategyWriter, {
  type PendingReview,
} from "../strategies/StrategyWriter";
import {
  DraftPolicyFields,
  PolicyReadback,
} from "../strategies/DraftPolicyFields";
import { draftBase, describeDraftRule } from "../strategies/strategyDraft";
import LevelPruneFields, {
  levelPrunePayload,
} from "../tracking/LevelPruneFields";
import { requestedPriceBasisLabel } from "../strategies/strategyPriceBasis";
import {
  hasHiddenConditionRule,
  ruleCount,
  validateVisualRule,
} from "../strategies/historicalRules";
import TradeRulesEditor, { TradeRuleSummary } from "../strategies/TradeRules";
import { Drawer, Field, Sheet } from "./DeskControls";
import { Note, Seg } from "./Prototype";
import { periods, ruleGroup, safeStructure } from "./ruleData";
import DeskRules from "./DeskRules";
import type { BuilderContext } from "./DeskStrategy";

type Form = StockForm | SectorForm;
type Props<T extends Form = Form> = { model: T; context: BuilderContext };
export function DeskStockForm(props: Props<StockForm>) {
  return <Composer {...props} />;
}
export function DeskSectorForm(props: Props<SectorForm>) {
  return <Composer {...props} />;
}

function Structure({
  tree,
  sector,
  close,
  apply,
}: {
  tree: Row;
  sector: boolean;
  close: () => void;
  apply: (value: Row) => void;
}) {
  const [raw, set] = useState(() => JSON.stringify(tree, null, 2)),
    parsed = safeStructure(raw, sector);
  return (
    <Sheet
      title="结构化规则"
      close={close}
      back="取消"
      actions={
        <button
          className="btn gold"
          type="button"
          disabled={!parsed.value}
          onClick={() => {
            if (parsed.value) {
              apply(parsed.value);
              close();
            }
          }}
        >
          应用到可视化编辑
        </button>
      }
    >
      <Note>
        只编辑筛选条件。另设的选股范围、跟踪期限和回测规则会保留。保存策略时按字段与周期再次校验。
      </Note>
      <label className="ui-field">
        安全规则树 JSON
        <textarea
          rows={14}
          className="code-input"
          spellCheck={false}
          value={raw}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {parsed.error && <Note warm>{parsed.error}</Note>}
    </Sheet>
  );
}
function Limits({ model: m }: { model: Form }) {
  return (
    <>
      <label className="ui-field">
        默认跟踪期限（交易日）
        <input
          type="number"
          min={1}
          max={"universe" in m ? 250 : 750}
          value={m.duration}
          onChange={(e) => m.setDuration(e.target.value)}
        />
      </label>
      <p className="sub">
        入池当日为第 0 日，按市场交易日计。停牌日仍计入期限。
      </p>
    </>
  );
}
function Scope({
  model: m,
  append,
  close,
}: {
  model: Form;
  append: (value: Row) => void;
  close: () => void;
}) {
  const [topic, select] = useState(""),
    [operator, op] = useState("contains");
  if ("kind" in m)
    return (
      <Drawer title="分类与期限" close={close}>
        <Field
          label="板块范围"
          value={m.kind}
          change={m.setKind}
          items={[
            ["all", "全部"],
            ["industry", "行业"],
            ["concept", "概念"],
          ]}
        />
        <Limits model={m} />
        <Note>
          板块使用来源指数自身的价格和指标。成员的行情及个股涨停不作为板块事件。
        </Note>
      </Drawer>
    );
  const {
    universe: u,
    setUniverse: save,
    hotUniverse: h,
    setHotUniverse: hot,
  } = m;
  return (
    <Drawer title="选股范围" close={close} classes="ui-rule-params">
      <div className="ui-fields">
        <Field
          label="上市板块"
          value={u.mode}
          change={(mode) => save({ ...u, mode })}
          items={[
            ["all", "不限制"],
            ["in", "仅包含所选板块"],
            ["not_in", "剔除所选板块"],
          ]}
        />
        <Field
          label="ST 状态"
          value={u.st}
          change={(st) => save({ ...u, st })}
          items={[
            ["all", "不限制"],
            ["exclude", "剔除 ST"],
            ["only", "仅 ST"],
          ]}
        />
      </div>
      {u.mode !== "all" && (
        <div className="elastic">
          {Object.entries(boards).map(([id, name]) => (
            <label key={id} className="ui-check">
              <input
                type="checkbox"
                checked={u.boards.includes(id)}
                onChange={(e) =>
                  save({
                    ...u,
                    boards: e.target.checked
                      ? [...u.boards, id]
                      : u.boards.filter((k) => k !== id),
                  })
                }
              />
              {name}
            </label>
          ))}
        </div>
      )}
      <p className="sub">
        上市板块和 ST 范围与筛选条件同时满足。筛选条件中已有的身份限制单独保留。
      </p>
      <h3>题材与行业条件</h3>
      <TopicSelect topics={m.topics} value={topic} onChange={select} />
      <div className="elastic">
        <Seg
          label="题材关系"
          value={operator}
          items={[
            ["contains", "包含"],
            ["not_contains", "排除"],
          ]}
          onChange={op}
        />
        <button
          type="button"
          className="btn"
          disabled={!topic}
          onClick={() => {
            append({ field: "topic_ids", op: operator, value: topic });
            close();
          }}
        >
          加入筛选条件
        </button>
      </div>
      <div className="spread wrap">
        <h3>近期热点</h3>
        <label className="ui-check">
          <input
            type="checkbox"
            checked={!!h}
            onChange={(e) =>
              hot(e.target.checked ? { ...defaultHotUniverse } : null)
            }
          />
          限制选股范围
        </label>
      </div>
      {h && (
        <div className="ui-fields">
          <label className="ui-field">
            最近交易日
            <input
              type="number"
              min={1}
              max={60}
              value={h.window_sessions || ""}
              onChange={(e) =>
                hot({ ...h, window_sessions: Number(e.target.value) })
              }
            />
          </label>
          <label className="ui-field">
            排名前 N 名
            <input
              type="number"
              min={1}
              max={50}
              value={h.top_n || ""}
              onChange={(e) => hot({ ...h, top_n: Number(e.target.value) })}
            />
          </label>
          <Field
            label="热点分类范围"
            value={h.kind}
            change={(kind) => hot({ ...h, kind })}
            items={[
              ["all", "题材与行业"],
              ["concept", "题材（含人工）"],
              ["industry", "行业"],
            ]}
          />
        </div>
      )}
      {h && (
        <Note warm={!!validateHotUniverse(h)}>
          {validateHotUniverse(h) ||
            hotUniverseSummary(h) +
              " · 每个分类按已确认涨停股票日去重，覆盖不足保留待核验。"}
        </Note>
      )}
      <Limits model={m} />
      <LevelPruneFields value={m.levelPrune} onChange={m.setLevelPrune} />
    </Drawer>
  );
}
function Composer({ model: m, context: c }: Props) {
  const stock = "definitionTree" in m,
    asset = stock ? "个股" : "板块",
    editing = !!m.strategy?.strategy_id;
  const tree = ruleGroup(stock ? m.definitionTree : m.definition),
    change = stock ? m.setDefinitionTree : m.setDefinition;
  const { fields, name, period, busy } = m;
  const logic = tree.any ? "any" : "all",
    rows: Row[] = tree[logic];
  const label = stock ? requestedPriceBasisLabel(m.priceBasis) : "来源指数点位";
  const problem = stock
    ? validateHotUniverse(m.hotUniverse) ||
      (ruleCount(tree) ? validateVisualRule(tree) : null) ||
      (m.universe.mode !== "all" && !m.universe.boards.length
        ? "请至少选择一个上市板块。"
        : "")
    : validateSectorRule(tree, fields, period);
  const limits = Number(m.duration);
  const invalid =
    problem ||
    (!Number.isInteger(limits) || limits < 1 || limits > (stock ? 250 : 750)
      ? "请核对跟踪期限。"
      : "");
  const metadata = stock
    ? {
        price_basis: m.priceBasis,
        trade_rules: m.tradeRules,
        hot_universe: m.hotUniverse,
        page_editor: {
          universe: m.universe,
          definition: tree,
          applyActive: m.applyActive,
        },
        level_prune: m.levelPrune,
      }
    : { sector_kind: m.kind };
  const [side, setSide] = useState<HTMLDivElement | null>(null);
  const [editRequest, editRule] = useState<{ path: string }>();
  const [writerDirty, setWriterDirty] = useState(false);
  const [review, setReview] = useState<PendingReview>();
  const signature = JSON.stringify([
    metadata,
    tree,
    period,
    name,
    limits,
    draftBase(m).policy,
  ]);
  const [initial] = useState(signature),
    [last, setLast] = useState(""),
    [raw, expand] = useState(false);
  // Apply the shortcut as an ordinary edit so the usual dirty-draft guard
  // still protects it, including when the user leaves without saving.
  const presetApplied = useRef(false);
  useEffect(() => {
    if (c.preferForward && stock && !presetApplied.current) {
      presetApplied.current = true;
      m.setPriceBasis("forward");
    }
  }, [c.preferForward, stock, m]);
  const dirty = initial !== signature && last !== signature;
  useEffect(() => {
    c.dirty(dirty || writerDirty);
  }, [dirty, writerDirty, c.dirty]);
  useEffect(() => {
    c.saving(busy);
  }, [busy, c.saving]);
  const savePage = (asCopy = false) => {
    try {
      const draft = {
        ...m.strategy,
        name,
        period,
        ...metadata,
        definition: stock ? withUniverse(tree, m.universe) : tree,
        writer_start: false,
        writer_example: undefined,
        page_policy_base: m.strategy?.page_policy_base || m.strategy?.policy,
        policy: {
          ...m.policy,
          duration_sessions: limits,
          ...(stock ? { level_prune: levelPrunePayload(m.levelPrune) } : {}),
        },
      };
      if (asCopy) c.copy?.(draft);
      else {
        c.keep(draft);
        setLast(signature);
      }
    } catch (e) {
      m.setError(e instanceof Error ? e.message : "请核对草稿");
    }
  };
  const close = () => c.open("");
  const checks: [string, ReactNode][] = [
    ["周期核验", "只用完整周、完整月确认信号。"],
    [
      stock ? "个股事件" : "跟踪对象",
      stock ? "涨停事件固定在市场交易日。" : "只跟踪板块指数，成员不会入池。",
    ],
    ["证据不足", "保留待核验，不自动判为不满足。"],
  ];
  const filter = stock
    ? [
        m.universe.mode === "all"
          ? ""
          : (m.universe.mode === "in" ? "仅包含" : "剔除") +
            m.universe.boards
              .map((k) => boards[k as keyof typeof boards])
              .join("、"),
        m.universe.st === "only"
          ? "仅 ST"
          : m.universe.st === "exclude"
            ? "剔除 ST"
            : "",
        m.hotUniverse ? hotUniverseSummary(m.hotUniverse) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : sectorKindLabel(m.kind);
  return (
    <div className="builder" inert={busy || undefined}>
      <div className="stack">
        <StrategyWriter
          model={m}
          stale={c.archived || c.stale}
          editRequest={editRequest}
          onDraft={setWriterDirty}
          onReview={setReview}
          side={side}
        />
        <section className="card">
          <div className="cardhead">
            <div className="row">
              <span className="stepnumber">1</span>
              <h2>定义范围</h2>
            </div>
            <div className="elastic">
              <span className="tag">
                {m.strategy?.page_version
                  ? "本页草稿 V" + m.strategy.page_version
                  : editing
                    ? "策略 V" + m.strategy?.version
                    : m.strategy?.writer_start
                      ? "新策略"
                      : m.strategy
                        ? "独立草稿"
                        : dirty || last
                          ? "新策略"
                          : "示例草稿"}
              </span>
              <button
                type="button"
                className="btn small"
                onClick={() => c.open("scope")}
              >
                {stock ? (
                  <>
                    <ListFilter size={15} />
                    选股范围
                  </>
                ) : (
                  <>
                    <Layers size={15} />
                    分类与期限
                  </>
                )}
                <ChevronRight size={13} />
              </button>
              {stock && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => c.open("trade")}
                >
                  <FlaskConical size={15} />
                  回测规则
                  <ChevronRight size={13} />
                </button>
              )}
            </div>
          </div>
          <div className="builder-fields padx pb">
            <label className="field">
              策略名称
              <input
                type="text"
                maxLength={100}
                placeholder="给这组条件起个名字"
                value={name}
                onChange={(e) => m.setName(e.target.value)}
              />
            </label>
            <label className="field">
              价格口径
              {stock ? (
                <select
                  aria-label="价格口径"
                  value={m.priceBasis}
                  onChange={(e) =>
                    m.setPriceBasis(
                      e.target.value === "none" ? "none" : "forward",
                    )
                  }
                >
                  <option value="forward">本地前复权</option>
                  <option value="none">未复权</option>
                </select>
              ) : (
                <span className="fixed-period">
                  <LockKeyhole size={15} />
                  来源指数点位
                </span>
              )}
            </label>
          </div>
          {stock && c.preferForward && m.priceBasis === "forward" && (
            <p className="sub padx pb">
              已将当前版本带入编辑器。保存新版本并运行后，才会按本地前复权重新选股。历史结果和在跟踪轮次保留原口径。
            </p>
          )}
          <div className="default-period">
            <div>
              <b>默认周期</b>
              <p className="sub">只影响标为「跟随」的条件</p>
            </div>
            <Seg
              label="默认周期"
              value={period}
              items={periods}
              onChange={m.setPeriod}
            />
          </div>
        </section>
        <DeskRules
          value={tree}
          root={tree}
          fields={fields}
          topics={stock ? m.topics : []}
          sector={!stock}
          period={period}
          depth={0}
          onWrite={
            !c.stale && !c.archived ? (path) => editRule({ path }) : undefined
          }
          change={change}
        />
        <DraftPolicyFields model={m} />
        <div className="spread wrap">
          <span className="sub">
            {last === signature
              ? "已保存本页草稿"
              : c.hasDraft
                ? "有已保存的本页草稿"
                : "本类暂未保存草稿"}
          </span>
          <div className="elastic">
            {c.hasDraft && (
              <button className="btn small" type="button" onClick={c.restore}>
                <RotateCcw size={14} />
                恢复最近草稿
              </button>
            )}
            <button
              className="link"
              type="button"
              disabled={hasHiddenConditionRule(tree)}
              title={
                hasHiddenConditionRule(tree)
                  ? "保留或显式移除已隐藏的条件后再核对"
                  : "编辑安全规则树"
              }
              onClick={() => expand(true)}
            >
              结构化规则
            </button>
            <button className="link" type="button" onClick={c.reset}>
              重置示例
            </button>
          </div>
        </div>
      </div>
      <aside className="card pad stack ui-rule-aside">
        <div ref={setSide} className="sw-preview-host" />
        <div className="spread wrap">
          <h2>规则预览</h2>
          <span className="tag amber">
            {last === signature || (m.strategy?.page_version && !dirty)
              ? "本页草稿"
              : editing && !dirty
                ? "已保存 V" + m.strategy?.version
                : "编辑中"}
          </span>
        </div>
        <div className="rule-sentence">
          <h3>{name.trim() || "未命名" + asset + "策略"}</h3>
          <p className="sub mt8">
            {label} · {logic === "any" ? "任意满足" : "全部满足"}
          </p>
          <p className="sub">
            {filter || (stock ? "全部上市板块" : "全部板块")} · 默认跟踪{" "}
            {m.duration || "—"} 个交易日
          </p>
          {rows.length ? (
            <ul className="rule-summary">
              {rows.map((r, i) => (
                <li key={i}>
                  <span className="relation">
                    {i ? (logic === "any" ? "或" : "且") : "若"}
                  </span>
                  <span className="type">
                    {r.field === "topic_ids"
                      ? "题材" +
                        (r.op === "contains" ? "包含" : "排除") +
                        " " +
                        ((stock &&
                          m.topics.find((t) => t.topic_id === r.value)?.name) ||
                          r.value ||
                          "待选")
                      : describeDraftRule(r, fields, {
                          period,
                          sector_kind: stock ? undefined : m.kind,
                        })}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sub">请添加一条条件或设置范围。</p>
          )}
        </div>
        <PolicyReadback base={draftBase(m)} fields={fields} />
        <SampleComparison base={draftBase(m)} fields={fields} />
        {stock && (m.tradeRules.entry || m.tradeRules.exit) && (
          <TradeRuleSummary value={m.tradeRules} compact />
        )}
        {!!(
          (invalid && !(m.strategy?.writer_start && !rows.length && !dirty)) ||
          m.error
        ) && (
          <div role="alert">
            <Note warm>{invalid || m.error}</Note>
          </div>
        )}
        <details className="strategy-hints">
          <summary>周期、事件与核验说明</summary>
          <div className="rule-checks">
            {checks.map(([k, v]) => (
              <div className="row" key={k}>
                <CircleCheck size={17} />
                <div>
                  <b>{k}</b>
                  <small>{v}</small>
                </div>
              </div>
            ))}
          </div>
        </details>
        {stock && editing && !c.archived && (
          <div className="strategy-policy">
            <PolicyScope
              checked={m.applyActive}
              strategy={m.strategy}
              onChange={m.setApplyActive}
            />
          </div>
        )}
        {review && (
          <p className="sub center">
            请先应用或放弃建议，再保存编辑器中的规则。
          </p>
        )}
        <div className="strategy-save">
          {review ? (
            <button
              className="btn gold wide"
              type="button"
              onClick={review.show}
            >
              返回确认建议
            </button>
          ) : (
            <button
              className="btn gold wide"
              type="button"
              disabled={!!invalid || busy || c.archived || c.stale}
              onClick={() => void m.save()}
            >
              <Save size={16} />
              {busy ? "保存中…" : editing ? "保存对原策略的修改" : "保存策略"}
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => savePage()}
            disabled={!!invalid || !!review}
          >
            保存本页草稿
          </button>
        </div>
        {c.copy && (
          <button
            type="button"
            className="btn wide"
            disabled={!!invalid || !!review}
            onClick={() => savePage(true)}
          >
            <Copy size={16} />
            复制为新策略
          </button>
        )}
        {c.viewResults && (
          <button type="button" className="btn wide" onClick={c.viewResults}>
            <ListChecks size={16} />
            查看已保存策略的运行结果
          </button>
        )}
        {editing && !c.archived && m.strategy?.page_version && (
          <p className="sub center">
            当前草稿基于「{m.strategy.name}」。保存后将更新原策略。
          </p>
        )}
        <p className="sub center">本页草稿刷新后清空 · 保存策略后可手动运行</p>
      </aside>
      {raw && (
        <Structure
          tree={tree}
          sector={!stock}
          close={() => expand(false)}
          apply={change}
        />
      )}
      {c.panel === "scope" && (
        <Scope
          model={m}
          close={close}
          append={(n) => change({ ...tree, [logic]: [...rows, n] })}
        />
      )}
      {c.panel === "trade" && stock && (
        <Sheet
          title="回测规则"
          classes="ui-rule-params"
          close={close}
          back="完成"
        >
          <Note>
            选股命中后可追加买入及卖出条件。止盈、止损和持有期在回测时指定，保存策略会冻结条件版本。
          </Note>
          <TradeRulesEditor
            value={m.tradeRules}
            onChange={m.setTradeRules}
            fields={fields}
            period={period}
          />
        </Sheet>
      )}
    </div>
  );
}
