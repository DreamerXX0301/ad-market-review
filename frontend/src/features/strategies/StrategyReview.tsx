import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowRight,
  Bell,
  CalendarDays,
  CircleHelp,
  CircleCheck,
  ListFilter,
  PencilLine,
  Shapes,
} from "lucide-react";
import type { Row } from "../../lib/api";
import { requestedPriceBasisLabel } from "./strategyPriceBasis";
import { PolicyReadback } from "./DraftPolicyFields";
import { SampleComparison } from "./StrategySample";
import {
  changeView,
  describeDraftRule,
  scopeText,
  suggestedName,
  type EditorState,
  type Proposal,
} from "./strategyDraft";

const wide = () => window.matchMedia("(min-width: 921px)");
function watchWidth(listener: () => void) {
  const query = wide();
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function useSidePanel(side?: HTMLElement | null) {
  const desktop = useSyncExternalStore(
    watchWidth,
    () => wide().matches,
    () => false,
  );
  return desktop ? side : null;
}

function Recognized({
  clauses,
}: {
  clauses: NonNullable<Proposal["recognized"]>;
}) {
  const labels: Record<string, string> = {
    scope: "范围",
    select: "入选",
    duration: "跟踪",
    alert: "提醒",
    exit: "提前结束",
  };
  return (
    <dl className="sw-recognized">
      {clauses.map(({ slot, source }, i) => (
        <div key={i}>
          <dt>{labels[slot] || "修改"}</dt>
          <dd>{source}</dd>
        </div>
      ))}
    </dl>
  );
}

export function WritingGuide({
  side,
  stock,
  pending,
  question,
  recognized,
}: {
  side?: HTMLElement | null;
  stock: boolean;
  pending: boolean;
  question: boolean;
  recognized?: Proposal["recognized"];
}) {
  const host = useSidePanel(side);
  if (!host) return null;
  return createPortal(
    <div className="sw-preview-content sw-guide">
      <div className="spread wrap">
        <h2>
          {recognized?.length
            ? "已识别 " + recognized.length + " 项要求"
            : question
              ? "确认规则口径"
              : "从一句话开始"}
        </h2>
        <span className="tag">{stock ? "个股策略" : "板块策略"}</span>
      </div>
      {recognized?.length ? (
        <Recognized clauses={recognized} />
      ) : (
        <ol>
          <li>
            <Shapes size={16} />
            <div>
              <b>先选范围</b>
              <small>
                {stock ? "例如只看主板，排除 ST" : "例如只看行业，或只看概念"}
              </small>
            </div>
          </li>
          <li>
            <ListFilter size={16} />
            <div>
              <b>写清入选条件</b>
              <small>
                {stock
                  ? "例如完整周收盘高于 MA20"
                  : "例如收盘突破前 60 个交易日最高点"}
              </small>
            </div>
          </li>
          <li>
            <Bell size={16} />
            <div>
              <b>
                补充跟踪规则 <em>可选</em>
              </b>
              <small>
                例如跟踪 60 个交易日，收盘高于入池日最高{stock ? "价" : "点"}
                时提醒
              </small>
            </div>
          </li>
        </ol>
      )}
      <p className="sw-guide-footer">
        {pending
          ? "正在解析，完成后可以逐条核对。"
          : question
            ? "请在左侧确认有歧义的部分。未确认前不会改动编辑器。"
            : "生成后可逐条修改。保存策略、运行筛选和加入跟踪分别确认。"}
      </p>
    </div>,
    host,
  );
}

export function Clarification({
  proposal,
  choose,
  local,
  side,
}: {
  side?: HTMLElement | null;
  proposal: Proposal;
  choose: (answer: string) => void;
  local: boolean;
}) {
  const host = useSidePanel(side);
  const [custom, customize] = useState(false);
  const [amount, setAmount] = useState("");
  const volume =
    proposal.options?.[0] === "成交量高于前一周期" &&
    proposal.origin === "local";
  const valid =
    /^[1-9]\d{0,5}(?:\.\d{1,8})?$/.test(amount) && Number(amount) > 1;
  const submit = () => {
    if (valid) choose("成交量至少是前一周期的" + amount + "倍");
  };
  return (
    <div className="sw-question">
      <b>
        <CircleHelp size={17} />
        {proposal.question}
      </b>
      {!!proposal.options?.length && (
        <div className={"sw-buttons" + (volume ? " sw-volume" : "")}>
          {proposal.options.map((v, i) => (
            <button
              type="button"
              className="btn small"
              onClick={() => choose(v)}
              key={i}
              title={v}
            >
              {volume ? ["高于前一周期", "至少 1.2 倍", "至少 1.5 倍"][i] : v}
            </button>
          ))}
          {volume && (
            <button
              type="button"
              className="btn small"
              aria-expanded={custom}
              onClick={() => customize(!custom)}
            >
              自定倍数
            </button>
          )}
        </div>
      )}
      {custom && (
        <div className="sw-custom">
          <label>
            至少为前一周期的
            <input
              aria-label="自定量能倍数"
              aria-invalid={amount.length > 0 && !valid}
              inputMode="decimal"
              value={amount}
              placeholder="大于 1"
              maxLength={15}
              onChange={(e) =>
                setAmount(
                  e.target.value.trim().normalize("NFKC").replace("。", "."),
                )
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            倍
          </label>
          <button
            type="button"
            className="btn small"
            onClick={submit}
            disabled={!valid}
          >
            确认倍数
          </button>
          {amount && !valid && (
            <small>放量倍数应大于 1，最多保留 8 位小数。</small>
          )}
        </div>
      )}
      <small>
        {!proposal.options?.length
          ? "请补充上方原话，再试一次。"
          : local
            ? "点选后在本地重新预览，也可以直接修改原话。"
            : proposal.origin === "model" && proposal.replace
              ? "选择后整句替换原话，可恢复。核对后再发送给模型。"
              : "选择后会更新原话，确认后再发送给模型。"}
      </small>
      {!host && !!proposal.recognized?.length && (
        <details
          className="sw-readback"
          onToggle={(event) => {
            if (event.currentTarget.open)
              event.currentTarget.scrollIntoView({ block: "nearest" });
          }}
        >
          <summary>
            已识别 {proposal.recognized.length} 项要求 · 查看原话
          </summary>
          <Recognized clauses={proposal.recognized} />
        </details>
      )}
    </div>
  );
}

function Selection({ base, fields }: { base: Row; fields: Row[] }) {
  const rules: Row[] = base.definition.all || base.definition.any || [];
  if (!rules.length) return null;
  return (
    <div className="sw-block">
      <b>
        <ListFilter size={15} />
        {base.definition.any ? "满足任一条件" : "满足全部条件"}
      </b>
      <ol className="sw-selection">
        {rules.map((rule, i) => (
          <li key={i}>
            <span>{i ? (base.definition.any ? "或" : "且") : "若"}</span>
            {rule.any || rule.all ? (
              <div className="sw-subrules">
                <small>{rule.any ? "以下任一满足" : "以下全部满足"}</small>
                {(rule.any || rule.all).map((r: Row, j: number) => (
                  <div key={j}>{describeDraftRule(r, fields, base)}</div>
                ))}
              </div>
            ) : (
              <div>{describeDraftRule(rule, fields, base)}</div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Review({
  proposal: p,
  fields,
  previous,
  next,
  confirm,
  reveal,
  side,
  sourcePosition,
  discard,
}: {
  proposal: Proposal;
  fields: Row[];
  previous: EditorState;
  next: EditorState;
  confirm: (state: EditorState) => void;
  reveal: (source: string) => void;
  side?: HTMLElement | null;
  sourcePosition: number;
  discard: () => void;
}) {
  const [highlight, select] = useState(-1);
  const [rename, changeName] = useState(false);
  const base = next.base;
  const proposedName = suggestedName(base);
  const canRename =
    !!previous.name &&
    !previous.editToken &&
    previous.name === suggestedName(previous.base) &&
    previous.name !== proposedName;
  const name = canRename && rename ? proposedName : next.name;
  const portal = useSidePanel(side);
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    select(sourcePosition);
  }, [sourcePosition]);
  const overview = (
    <>
      <div
        className="sw-overview"
        ref={summary}
        tabIndex={-1}
        role="group"
        aria-label="完整规则"
      >
        <div className="sw-title">
          <h3>{name}</h3>
          <small>
            {scopeText(base)} ·{" "}
            {base.sector_kind
              ? "来源指数点位"
              : requestedPriceBasisLabel(base.price_basis)}
          </small>
          {canRename && (
            <label className="sw-rename">
              <input
                type="checkbox"
                checked={rename}
                onChange={(e) => changeName(e.target.checked)}
              />
              同步名称为「{proposedName}」
            </label>
          )}
        </div>
        <Selection base={base} fields={fields} />
        <div className="sw-block">
          <b>
            <CalendarDays size={15} />
            手动入池后跟踪 {base.policy.duration_sessions} 个交易日
            {!p.duration_specified && <small>沿用设置</small>}
          </b>
          <PolicyReadback base={base} fields={fields} />
        </div>
      </div>
      <SampleComparison base={base} fields={fields} />
      <div className="sw-confirm">
        <small>仅更新编辑器，可撤销。保存后才生效。</small>
        <button
          type="button"
          className="btn gold primary"
          onClick={() => confirm({ ...next, name })}
        >
          应用到编辑器 <ArrowRight size={15} />
        </button>
      </div>
    </>
  );
  return (
    <div className="sw-review">
      <header className="sw-flex">
        <b>
          <CircleCheck size={16} />
          已通过规则校验 · {p.changes?.length} 项变化
        </b>
        <button type="button" className="sw-link" onClick={discard}>
          放弃建议
        </button>
      </header>
      {!portal && (
        <button
          type="button"
          className="sw-link sw-jump"
          onClick={() => {
            summary.current?.focus({ preventScroll: true });
            summary.current?.scrollIntoView({ block: "start" });
          }}
        >
          查看完整规则 <ArrowDown size={14} />
        </button>
      )}
      <div className="sw-changes">
        {p.changes?.map((c, i) => {
          const display = changeView(c, fields, base);
          return (
            <button
              key={i}
              type="button"
              title={"定位原话 · " + c.source}
              className={"sw-change" + (i === highlight ? " sw-active" : "")}
              aria-pressed={i === highlight}
              onClick={() => {
                select(i);
                reveal(c.source);
              }}
            >
              <span>{display.label}</span>
              <span>
                {display.before && (
                  <>
                    <del>{display.before}</del>
                    <ArrowRight size={14} />
                  </>
                )}
                <strong>{display.after}</strong>
                {c.group > 0 && (
                  <em>
                    组 {c.group} · {base.definition.any ? "且" : "或"}
                  </em>
                )}
              </span>
              <q>{c.source}</q>
            </button>
          );
        })}
      </div>
      <small className="sw-diff-tip">
        <PencilLine size={13} />
        点选一行可定位原话。修改原话后需重新预览。
      </small>
      {portal
        ? createPortal(
            <div className="sw-preview-content">
              <div className="spread wrap">
                <h2>建议预览</h2>
                <span className="tag amber">待确认</span>
              </div>
              {overview}
            </div>,
            portal,
          )
        : overview}
    </div>
  );
}
