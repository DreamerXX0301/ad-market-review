import { useState } from "react";
import { Plus } from "lucide-react";
import type { Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import {
  availableTechnicalPresets,
  createTechnicalPreset,
  technicalPresetInsertionError,
  type TechnicalPresetId,
} from "../strategies/technicalConditionPresets";
import { HistoryEventNode } from "../strategies/RuleTreeEditor";
import {
  BOLL_DEFAULTS,
  bollConfigError,
  bollSummary,
  newHistoryRule,
  validateVisualRule,
} from "../strategies/historicalRules";
import BollConditionEditor from "../strategies/BollConditionEditor";
import TopicSelect from "../strategies/TopicSelect";
import { boards } from "../strategies/Universe";
import {
  describeRule,
  defaultRule,
  periods,
  selectable,
  titleOf,
} from "./ruleData";
import { Field, Drawer } from "./DeskControls";
import { FindInput, Note, Seg } from "./Prototype";

export type RuleProps = {
  value: Row;
  root: Row;
  fields: Row[];
  topics: Row[];
  sector: boolean;
  period: string;
  change: (r: Row) => void;
  depth: number;
};
export type Editing = { key: string; index?: number };
type Props = RuleProps & {
  editing: Editing;
  close: () => void;
  done: (n: Row) => void;
  node?: Row;
};
export function RuleParams(props: Props) {
  const {
    fields,
    sector,
    period,
    editing: { key, index },
    node,
    close,
    done,
    topics,
    root,
    depth,
    value: group,
  } = props;
  const [draft, set] = useState<Row>(() =>
    structuredClone(
      node ||
        (key === "history"
          ? newHistoryRule()
          : {
              field: "boll_signal",
              op: "matches",
              value: { ...BOLL_DEFAULTS },
            }),
    ),
  );
  const [search, find] = useState("");
  const [cycle, changePeriod] = useState(period),
    [preset, choose] = useState<TechnicalPresetId>("volume-expand"),
    [bounds, adjust] = useState({
      upper: "20",
      lower: "80",
      min: "0",
      max: "100",
    });
  const [issue, report] = useState("");
  const list = selectable(fields, sector),
    spec = fields.find((f) => f.field === draft.field);
  function finish(n: Row) {
    if (index == null && !sector) {
      const error = technicalPresetInsertionError(root, group, n, depth);
      if (error) {
        report(error);
        return;
      }
    }
    done(n);
  }
  const footer = (n: Row, invalid?: string | null) => (
    <>
      <button type="button" className="btn" onClick={close}>
        取消
      </button>
      <button
        type="button"
        className="btn gold"
        disabled={!!invalid}
        onClick={() => finish(n)}
      >
        {index == null ? "添加到条件组" : "确认修改"}
      </button>
    </>
  );
  const error = issue && <Note warm>{issue}</Note>;
  if (key === "choose") {
    const query = makeFuzzyMatcher(search);
    const matches = list.filter((f) =>
      query(titleOf(f, sector), f.field, f.category),
    );
    return (
      <Drawer
        title={"添加" + (sector ? "板块" : "个股") + "条件"}
        close={close}
      >
        <FindInput
          value={search}
          change={find}
          label="搜索条件"
          placeholder="指标、名称或拼音"
        />
        {error}
        <div className="vlist">
          {matches.map((f) => (
            <button
              className="destination"
              key={f.field}
              type="button"
              onClick={() => finish(defaultRule(f, undefined, sector))}
            >
              <span className="grow">
                <b>{titleOf(f, sector)}</b>
                <small>
                  {f.category} ·{" "}
                  {["topic_ids", "is_st", "board"].includes(f.field)
                    ? "身份条件"
                    : f.fixed_period
                      ? "固定日线"
                      : "可选日、完整周、完整月"}
                </small>
              </span>
              <Plus size={16} />
            </button>
          ))}
        </div>
        {!matches.length && <Note>没有匹配的条件。</Note>}
      </Drawer>
    );
  }
  if (key === "history") {
    const problem = validateVisualRule(draft);
    return (
      <Drawer
        title="历史出现过，今日满足"
        classes="ui-rule-params ui-history-rule"
        close={close}
        actions={footer(draft, problem)}
      >
        <HistoryEventNode
          value={draft}
          rootValue={root}
          fields={fields}
          topics={topics}
          context="current"
          scope="selection"
          depth={depth + 1}
          period={period}
          onChange={set}
        />
        {(problem || issue) && <Note warm>{problem || issue}</Note>}
      </Drawer>
    );
  }
  if (key === "boll") {
    const problem = bollConfigError(draft.value);
    return (
      <Drawer
        title="BOLL 收口与方向"
        classes="ui-rule-params"
        close={close}
        actions={footer(draft, problem)}
      >
        <Field
          label="判断周期"
          value={draft.period || ""}
          items={[["", "跟随默认"], ...periods]}
          change={(v) => {
            const next = { ...draft };
            if (v) next.period = v;
            else delete next.period;
            set(next);
          }}
        />
        <BollConditionEditor
          label=""
          value={draft.value}
          period={draft.period || period}
          onChange={(v) => set({ ...draft, value: v })}
        />
        <Note warm={!!problem}>{problem || bollSummary(draft, period)}</Note>
        {error}
      </Drawer>
    );
  }
  if (key === "presets") {
    const all = availableTechnicalPresets(fields, cycle),
      current = all.find((t) => t.id === preset) || all[0];
    const id = current?.id;
    const validated =
      id === "kd-high-dead"
        ? (["lower"] as const)
        : id === "kd-low-cross"
          ? (["upper"] as const)
          : id === "kd-cross-range" || id === "kd-range"
            ? (["min", "max"] as const)
            : [];
    const captions = {
      upper: "低位金叉 K 上限",
      lower: "高位死叉 K 下限",
      min: "K 值下限",
      max: "K 值上限",
    };
    let next: Row = {},
      problem = "";
    try {
      if (!current || !id) throw new Error("未提供该周期的可用模板。");
      if (validated.some((k) => !bounds[k].trim()))
        throw new Error("请填写有效的 K 值范围。");
      next = createTechnicalPreset(
        id,
        cycle,
        Number(id === "kd-high-dead" ? bounds.lower : bounds.upper),
        { min: Number(bounds.min), max: Number(bounds.max) },
      );
    } catch (e) {
      problem = e instanceof Error ? e.message : "请核对模板参数。";
    }
    return (
      <Drawer title="技术模板" close={close} actions={footer(next, problem)}>
        <Seg
          label="模板周期"
          items={periods}
          value={cycle}
          onChange={changePeriod}
        />
        <Field
          label="指标模板"
          items={all.map((p) => [p.id, p.label] as const)}
          value={id || preset}
          change={choose}
        />
        {current && <p className="sub">{current.description}</p>}
        <div className="ui-fields">
          {validated.map((k) => (
            <label className="ui-field" key={k}>
              {captions[k]}
              <input
                type="number"
                min={0}
                max={100}
                step="any"
                value={bounds[k]}
                onChange={(e) => adjust({ ...bounds, [k]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <Note warm={!!problem}>
          {problem || describeRule(next, fields, period, sector)}
        </Note>
        {error}
      </Drawer>
    );
  }
  if (key === "topic_ids" || key === "board") {
    return (
      <Drawer
        title={key === "board" ? "选择上市板块" : "选择题材与行业"}
        close={close}
        classes="ui-rule-params"
        actions={footer(draft, draft.value?.length ? null : "请选择")}
      >
        {key === "topic_ids" ? (
          <TopicSelect
            value={draft.value}
            topics={topics}
            onChange={(v) => set({ ...draft, value: v })}
          />
        ) : (
          <div className="elastic">
            {Object.entries(boards).map(([id, name]) => (
              <label className="ui-check" key={id}>
                <input
                  type="checkbox"
                  checked={draft.value?.includes(id)}
                  onChange={(e) =>
                    set({
                      ...draft,
                      value: e.target.checked
                        ? [...(draft.value || []), id]
                        : draft.value.filter((k: string) => k !== id),
                    })
                  }
                />
                {name}
              </label>
            ))}
          </div>
        )}
      </Drawer>
    );
  }
  return (
    <Drawer title={spec ? titleOf(spec, sector) : "条件说明"} close={close}>
      <Note>{describeRule(draft, fields, period, sector)}</Note>
      {spec && (
        <>
          <p>
            {spec.description || spec.description_zh || spec.label} ·{" "}
            {spec.category}
          </p>
          <p>
            {spec.fixed_period
              ? "只按日线交易日判断，不跟随周月周期。"
              : "跟随默认周期，或为该条件指定完整周、完整月。比较字段与当前条件须使用同一周期。"}
          </p>
          {(spec.min != null || spec.max != null) && (
            <p>
              支持范围 {spec.min ?? "—"} 至 {spec.max ?? "—"}
              {spec.integer ? "，仅整数" : ""}。
            </p>
          )}
        </>
      )}
      <p className="sub">
        停牌、缺报或历史不足时保留待核验，缺失条件不作零值处理。
      </p>
    </Drawer>
  );
}
