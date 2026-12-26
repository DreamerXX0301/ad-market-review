import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  PencilLine,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  LoaderCircle,
} from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import { canGenerate } from "../ai/aiState";
import type { AIProvider } from "../ai/aiTypes";
import {
  afterProposal,
  applyState,
  capture,
  canEditRule,
  describeDraftRule,
  examples,
  ruleOptions,
  stable,
  type EditorState,
  type StrategyForm,
} from "./strategyDraft";
import { useStrategyWriter } from "./useStrategyWriter";
import { Review, WritingGuide, Clarification } from "./StrategyReview";
import "./StrategyWriter.css";

export const StrategyModelSettings = createContext<(() => void) | undefined>(
  undefined,
);

export type PendingReview = { show: () => void };

export function engineKey(item: AIProvider) {
  return item.strategy_source
    ? item.provider_id + ":" + item.strategy_source
    : item.provider_id;
}

export function ModelShortcuts({
  items,
  choose,
  busy,
}: {
  items: AIProvider[];
  choose: (engine: string) => void;
  busy: boolean;
}) {
  const linked = items.every((item) => item.strategy_source);
  return (
    <div className="sw-daily-models">
      <small>{linked ? "可用日常版模型" : "已启用模型"}</small>
      {items.map((item) => (
        <button
          key={engineKey(item)}
          type="button"
          title={"切换到 " + item.model}
          aria-label={
            (linked ? "选择日常版 " : "选择 ") + item.name + " · " + item.model
          }
          onClick={() => choose(engineKey(item))}
          disabled={busy}
        >
          <Sparkles size={13} aria-hidden />
          {item.name}
        </button>
      ))}
      <small>选择后需手动发送，可能计费。</small>
    </div>
  );
}

export default function StrategyWriter({
  model: m,
  stale = false,
  editRequest,
  onDraft,
  onReview,
  side,
}: {
  model: StrategyForm;
  stale?: boolean;
  editRequest?: { path: string };
  side?: HTMLElement | null;
  onDraft?: (dirty: boolean) => void;
  onReview?: (review?: PendingReview) => void;
}) {
  const [open, show] = useState(!!m.strategy?.writer_start);
  const [text, write] = useState<string>(m.strategy?.writer_example || "");
  const [automatic, previewAnswer] = useState<string>();
  const [replaced, setReplaced] = useState<string>();
  const [showOriginal, toggleOriginal] = useState(false);
  const composerId = useId();
  const feedback = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const returnToHeader = useRef(false);
  const [selection, setSelection] = useState<{ path: string; tree: string }>();
  const [engine, setEngine] = useState("");
  const [undo, remember] = useState<{
    before: EditorState;
    after: string;
    text: string;
    focus: string;
  }>();
  const [sourcePosition, setPosition] = useState(-1);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const area = useRef<HTMLElement>(null);
  const configure = useContext(StrategyModelSettings);
  const providers = useApi<{
    items: AIProvider[];
    strategy_source_available?: boolean;
  }>(open || engine ? "/ai/providers?purpose=strategy" : null);
  const available = (providers.data?.items || []).filter(canGenerate);
  const daily = available.filter((item) => item.strategy_source);
  const model = available.find((r) => engineKey(r) === engine);
  const stock = "universe" in m;
  const target = stock ? "stock" : "sector";
  const snapshot = capture(m);
  const signature = stable(snapshot);
  const options = ruleOptions(snapshot.base.definition);
  const tree = stable(snapshot.base.definition);
  const invalidFocus =
    !!selection &&
    (selection.tree !== tree ||
      !options.some(
        ([key, rule]) => key === selection.path && canEditRule(rule, m.fields),
      ));
  const focus = !invalidFocus && selection ? selection.path : "";
  const setFocus = (path: string, current = tree) =>
    setSelection(path ? { path, tree: current } : undefined);
  const blank =
    !options.length &&
    !m.strategy?.strategy_id &&
    (!stock || (m.universe.st === "all" && m.universe.mode === "all"));
  const tooLong = text.length > 1200;
  const blocked = !!(
    m.busy ||
    tooLong ||
    invalidFocus ||
    stale ||
    (stock && m.advanced) ||
    (engine && !model)
  );
  const input = {
    target,
    text: text.trim(),
    base: snapshot.base,
    ...(focus ? { focus } : {}),
  };
  const task = useStrategyWriter(input, signature, model, blocked);
  const proposal = task.proposal;
  const ready =
    proposal?.status === "ready" &&
    proposal.target === target &&
    proposal.candidate;
  const next = ready ? afterProposal(snapshot, proposal!) : undefined;
  useEffect(() => setPosition(-1), [text, focus]);
  const canUndo = undo && undo.after === signature;
  useEffect(() => {
    if (undo && !canUndo) remember(undefined);
  }, [signature, undo, canUndo]);
  useEffect(() => {
    onDraft?.(!!text.trim() || task.busy);
  }, [text, task.busy, onDraft]);
  useEffect(() => {
    onReview?.(
      ready
        ? {
            show: () => {
              show(true);
              requestAnimationFrame(() => {
                feedback.current?.scrollIntoView({ block: "start" });
                feedback.current
                  ?.querySelector<HTMLButtonElement>(".sw-jump, .sw-change")
                  ?.focus({ preventScroll: true });
              });
            },
          }
        : undefined,
    );
  }, [ready, onReview]);
  useEffect(() => {
    if (automatic === undefined) return;
    previewAnswer(undefined);
    if (!engine && open && automatic === text && !task.busy && !blocked)
      void task.submit();
  }, [automatic, engine, open, text, task.busy, blocked]);
  useEffect(() => {
    if (!open || !(proposal || task.error)) return;
    const frame = requestAnimationFrame(() => {
      const el = feedback.current;
      if (!el) return;
      const bounds = el.getBoundingClientRect();
      const narrow = window.innerWidth <= 920;
      if (
        bounds.bottom > window.innerHeight - (narrow ? 86 : 22) ||
        bounds.top < 80
      ) {
        el.scrollIntoView({
          block: bounds.height > window.innerHeight - 180 ? "start" : "nearest",
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [proposal, task.error, open]);
  useEffect(() => {
    if (!returnToHeader.current) return;
    returnToHeader.current = false;
    const control = open ? inputRef.current : heading.current;
    control?.focus({ preventScroll: true });
    area.current?.scrollIntoView({ block: "start" });
  }, [open, signature]);
  useEffect(() => {
    if (!editRequest) return;
    setFocus(editRequest.path);
    show(true);
    const frame = requestAnimationFrame(() => {
      area.current?.scrollIntoView({ block: "start" });
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [editRequest]);
  const prompt = (value: string) => {
    if (text.trim() && text !== value) setReplaced(text);
    write(value);
    if (!window.matchMedia("(pointer: coarse)").matches)
      inputRef.current?.focus({ preventScroll: true });
  };
  const choose = (value: string) => {
    const updated = proposal?.replace
      ? text.replace(proposal.replace, () => value)
      : text.trim() + "。" + value;
    write(updated);
    setReplaced(proposal?.origin === "model" ? text : undefined);
    if (!engine) previewAnswer(updated);
    else inputRef.current?.focus({ preventScroll: true });
  };
  const apply = (state: EditorState) => {
    if (!next || blocked || task.busy) return;
    returnToHeader.current = true;
    remember({ before: snapshot, after: stable(state), text, focus });
    applyState(m, state);
    setReplaced(undefined);
    toggleOriginal(false);
    write("");
    setFocus("");
    show(false);
  };
  const showSettings = !hosted && configure;
  const hint = blank
    ? "描述要筛选的条件和跟踪规则"
    : "只改指定条件，其他设置保留";
  return (
    <section
      className={"sw-writer" + (open ? " sw-open" : "")}
      ref={area}
      aria-label="自然语言写策略"
    >
      <div className="sw-flex sw-head">
        <button
          className="sw-toggle"
          type="button"
          aria-expanded={open}
          aria-controls={composerId}
          ref={heading}
          onClick={() => {
            show(!open);
            if (!open) returnToHeader.current = true;
          }}
        >
          <span className="sw-mark">
            <Sparkles size={17} />
          </span>
          <strong>{blank ? "AI 写策略" : "用一句话改"}</strong>
          <small>
            {task.busy
              ? "生成中…"
              : ready && !open
                ? "建议待确认"
                : canUndo && !open
                  ? "已应用到编辑器"
                  : hint}
          </small>
          {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {canUndo && !open && (
          <button
            type="button"
            className="sw-link sw-original"
            aria-expanded={showOriginal}
            onClick={() => toggleOriginal(!showOriginal)}
          >
            {showOriginal ? "收起原话" : "查看原话"}
          </button>
        )}
        {canUndo && (
          <button
            type="button"
            className="btn small"
            disabled={task.busy}
            onClick={() => {
              returnToHeader.current = true;
              applyState(m, undo.before);
              remember(undefined);
              setFocus(undo.focus, stable(undo.before.base.definition));
              write(undo.text);
              show(true);
            }}
          >
            <RotateCcw size={14} />
            撤销这次应用
          </button>
        )}
      </div>
      {!open && canUndo && showOriginal && (
        <blockquote className="sw-original-text">{undo.text}</blockquote>
      )}
      {open && (
        <div className="sw-content" id={composerId}>
          {invalidFocus && (
            <div className="sw-alert" role="status">
              修改位置已经变化。请重新选择条件，或
              <button
                type="button"
                className="sw-link"
                onClick={() => setFocus("")}
              >
                取消指定位置
              </button>
            </div>
          )}
          {options.length > 0 && (
            <div className="sw-target">
              <PencilLine size={15} />
              <select
                aria-label="修改位置"
                value={invalidFocus ? "outdated" : focus}
                onChange={(e) => setFocus(e.target.value)}
              >
                {invalidFocus && (
                  <option value="outdated" disabled>
                    请重新选择修改位置
                  </option>
                )}
                <option value="">当前草稿 · 按描述修改或添加条件</option>
                {options.map(([path, rule]) => (
                  <option
                    value={path}
                    key={path}
                    disabled={!canEditRule(rule, m.fields)}
                  >
                    只改第 {path.slice(5)} 条 ·{" "}
                    {describeDraftRule(rule, m.fields, snapshot.base)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="sw-composer">
            <textarea
              ref={inputRef}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing &&
                  !engine
                ) {
                  e.preventDefault();
                  if (!task.busy && !blocked && !proposal) void task.submit();
                }
              }}
              onSelect={(e) => {
                const i = e.currentTarget.selectionStart;
                setPosition(
                  proposal?.changes?.findIndex((c) => {
                    const start = text.indexOf(c.source);
                    return (
                      start >= 0 && start <= i && i < start + c.source.length
                    );
                  }) ?? -1,
                );
              }}
              aria-label="用自然语言描述策略"
              rows={3}
              aria-keyshortcuts={
                !engine ? "Control+Enter Meta+Enter" : undefined
              }
              placeholder={
                blank
                  ? examples[target][0][1]
                  : focus
                    ? "例如，改成 120 日"
                    : "例如，把新高窗口改成 120 日，其他条件不变"
              }
              value={text}
              maxLength={1200}
              onChange={(e) => {
                write(e.target.value);
                setReplaced(undefined);
              }}
            />
            <div className="sw-flex sw-prompts">
              {blank ? (
                examples[target].map(([label, value]) => (
                  <button
                    type="button"
                    key={label}
                    onClick={() => prompt(value)}
                  >
                    {label}
                  </button>
                ))
              ) : (
                <small>
                  {focus
                    ? "只会改动选中条件，原分组保持不变。"
                    : "可指定窗口、阈值、期限或添加提醒。复杂条件请继续手动编辑。"}
                </small>
              )}
              {replaced !== undefined && (
                <button
                  type="button"
                  className="sw-link"
                  onClick={() => {
                    write(replaced);
                    setReplaced(undefined);
                  }}
                >
                  恢复原话
                </button>
              )}
              <small>{text.length} / 1200</small>
            </div>
            <div className="sw-flex sw-send">
              <div className="sw-provider">
                <select
                  aria-label="解析方式与模型"
                  value={engine}
                  disabled={task.busy}
                  onChange={(e) => setEngine(e.target.value)}
                >
                  <option value="">本地解析 · 不联网</option>
                  {engine && !model && (
                    <option disabled value={engine}>
                      所选模型不可用
                    </option>
                  )}
                  {available.map((item) => (
                    <option key={engineKey(item)} value={engineKey(item)}>
                      {item.name} · {item.model}
                      {item.strategy_source ? "（日常版）" : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label="刷新可用模型"
                  title="刷新可用模型"
                  onClick={providers.reload}
                  disabled={task.busy || providers.loading}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
              {task.pending ? (
                <div className="sw-buttons">
                  <small>
                    {task.stopping
                      ? "等待取消确认"
                      : task.running
                        ? "模型生成中…"
                        : "等待处理…"}
                  </small>
                  {task.paused && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={task.resume}
                    >
                      继续查询
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn small"
                    disabled={task.stopping}
                    onClick={task.cancel}
                  >
                    <Square size={12} />
                    停止
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!text.trim() || blocked || task.busy}
                  title={
                    !proposal && !engine
                      ? "本地预览 · Ctrl / ⌘ + Enter"
                      : undefined
                  }
                  className={proposal ? "btn sw-revise" : "btn gold primary"}
                  onClick={
                    proposal
                      ? () => {
                          task.discard();
                          inputRef.current?.focus();
                        }
                      : task.submit
                  }
                >
                  {task.busy ? (
                    <LoaderCircle className="sw-spinning" size={15} />
                  ) : proposal ? (
                    <PencilLine size={15} />
                  ) : model ? (
                    <Sparkles size={15} />
                  ) : (
                    <CornerDownRight size={15} />
                  )}
                  {proposal
                    ? "修改原话"
                    : task.busy
                      ? "正在提交…"
                      : task.uncertain
                        ? "重试原请求"
                        : model
                          ? "发送给 " + model.name + " 生成"
                          : "预览规则"}
                </button>
              )}
            </div>
          </div>
          {model ? (
            <small>
              {model.strategy_source && "使用日常版模型。测试版单独统计用量。"}
              点击发送即同意向 {model.model}{" "}
              提交原话、可编辑条件、范围和期限。每次最多 1
              个模型请求，可能计费。不会附带行情或名单，请勿在原话中填写密钥。
              {model.limits &&
                " 每日限额 $" +
                  model.limits.daily_budget_usd +
                  " / " +
                  model.limits.daily_request_limit +
                  " 次。"}
            </small>
          ) : !engine && available.length ? (
            <ModelShortcuts
              items={daily.length ? daily : available}
              choose={setEngine}
              busy={task.busy}
            />
          ) : (
            <small>
              {engine
                ? "所选模型已变化或不可用，请刷新后重新选择。"
                : "本地仅解析常用句式。"}
              {providers.loading
                ? "正在读取可用模型…"
                : providers.error ||
                  (!available.length &&
                    (providers.data?.strategy_source_available === false
                      ? "日常版暂无可用模型，请检查启用状态后刷新。"
                      : "尚无已验证并启用的模型。"))}
              {!available.length && showSettings && (
                <button className="sw-link" type="button" onClick={configure}>
                  模型设置
                </button>
              )}
            </small>
          )}
          {tooLong && (
            <p className="sw-alert">补充后超过 1200 字，请精简原话再生成。</p>
          )}
          {stale && (
            <p className="sw-alert">原策略已变化，请重新打开或复制当前修改。</p>
          )}
          {stock && m.advanced && (
            <p className="sw-alert">请先切回可视化编辑，再生成建议。</p>
          )}
          {blank && !next && m.strategy?.writer_start && !stale && (
            <WritingGuide
              side={side}
              stock={stock}
              pending={task.busy}
              question={proposal?.status === "needs_clarification"}
              recognized={proposal?.recognized}
            />
          )}
          <div
            ref={feedback}
            aria-live="polite"
            aria-busy={task.busy}
            className="sw-feedback"
          >
            {task.error && <p className="sw-alert">{task.error}</p>}
            {task.receipt && (
              <small>
                {task.receipt.model} ·{" "}
                {task.receipt.cost?.state === "estimated"
                  ? "估算费用 $" + task.receipt.cost.amount
                  : task.receipt.cost?.state === "not_sent"
                    ? "未发送"
                    : "费用待核对"}
              </small>
            )}
            {proposal?.status === "needs_clarification" && (
              <Clarification
                proposal={proposal}
                choose={choose}
                local={!engine}
                side={blank && m.strategy?.writer_start ? side : null}
              />
            )}
            {proposal?.status === "unsupported" && (
              <div className="sw-alert">
                <b>还有要求无法应用</b>
                {proposal.issues?.map((item, i) => (
                  <p key={i}>{item}</p>
                ))}
              </div>
            )}
            {proposal && next && (
              <Review
                key={signature + text}
                proposal={proposal}
                previous={snapshot}
                discard={() => {
                  task.discard();
                  inputRef.current?.focus({ preventScroll: true });
                  area.current?.scrollIntoView({ block: "nearest" });
                }}
                fields={m.fields}
                next={next}
                confirm={apply}
                side={side}
                sourcePosition={sourcePosition}
                reveal={(source) => {
                  const start = text.indexOf(source);
                  if (start < 0) return;
                  inputRef.current?.focus({ preventScroll: true });
                  inputRef.current?.scrollIntoView({ block: "nearest" });
                  inputRef.current?.setSelectionRange(
                    start,
                    start + source.length,
                  );
                }}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
