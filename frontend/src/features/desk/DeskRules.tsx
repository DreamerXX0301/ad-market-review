import { useState } from "react";
import { canEditRule } from "../strategies/strategyDraft";
import { Sparkles, CircleHelp, LockKeyhole, Plus, Trash2 } from "lucide-react";
import type { Row } from "../../lib/api";
import {
  hasHiddenConditionRule,
  isHiddenConditionRule,
  HIDDEN_CONDITION_TEXT,
} from "../strategies/historicalRules";
import { withConditionPeriod } from "../strategies/conditionPeriod";
import { boards } from "../strategies/Universe";
import { sectorDefaultLeaf } from "../sector/sectorPresentation";
import {
  defaultRule,
  describeRule,
  eligibleRights,
  logicChoices,
  periods,
  periodView,
  selectable,
  titleOf,
  unitOf,
} from "./ruleData";
import { RuleParams, type Editing, type RuleProps } from "./DeskRuleParams";
import { Seg } from "./Prototype";

const operators: Record<string, string> = {
  ">=": "≥",
  "<=": "≤",
  "==": "=",
  "!=": "≠",
  contains: "包含",
  not_contains: "排除",
  in: "包含",
  not_in: "排除",
};
export default function DeskRules(
  props: RuleProps & {
    remove?: () => void;
    path?: string;
    onWrite?: (path: string) => void;
  },
) {
  const { value: group, change, fields, depth, period, sector, topics } = props;
  const [editing, edit] = useState<Editing | null>(null);
  const logic = Array.isArray(group.any) ? "any" : "all",
    rows: Row[] = group[logic] || [];
  const set = (records: Row[]) => change({ [logic]: records });
  const replace = (i: number, next: Row) =>
    set(rows.map((r, at) => (at === i ? next : r)));
  const remove = (i: number) => set(rows.filter((_, at) => at !== i));
  const options = selectable(fields, sector);
  const join = (
    <Seg
      micro
      label={depth ? "子组组合关系" : "组合关系"}
      value={logic}
      items={logicChoices}
      onChange={(k) => change({ [k]: rows })}
    />
  );
  const controls = (
    <div className="conditions">
      {rows.map((r, i) => {
        const path = (props.path || "rule") + "." + (i + 1);
        const index = String(i + 1).padStart(2, "0"),
          prefix = "条件 " + (i + 1) + " ";
        if (Array.isArray(r.any) || Array.isArray(r.all))
          return (
            <DeskRules
              key={"group-" + i}
              {...props}
              path={path}
              value={r}
              change={(v) => replace(i, v)}
              depth={depth + 1}
              remove={() => remove(i)}
            />
          );
        const invalid =
          isHiddenConditionRule(r) ||
          (!!r.history_event && hasHiddenConditionRule(r));
        const f = fields.find((s) => s.field === r.field),
          name = f ? titleOf(f, sector) : String(r.field || "未识别条件");
        const drop = (
          <button
            className="icon small"
            type="button"
            aria-label={"删除条件 " + (i + 1)}
            onClick={() => remove(i)}
          >
            <Trash2 size={16} />
          </button>
        );
        if (invalid || !r.field || !f)
          return (
            <div className="rule-line ui-special" key={i}>
              <span className="rule-num">{index}</span>
              {invalid ? (
                <span className="sub">{HIDDEN_CONDITION_TEXT}</span>
              ) : r.history_event && !sector ? (
                <button
                  className="link ui-rule-text"
                  type="button"
                  onClick={() => edit({ key: "history", index: i })}
                >
                  <b>历史事件 · 编辑参数</b>
                  <small>{describeRule(r, fields, period, sector)}</small>
                </button>
              ) : (
                <span className="sub">
                  保留原条件 {name}，可通过结构化规则核对。
                </span>
              )}
              {drop}
            </div>
          );
        const cycle = periodView(r, f, period, sector),
          rights = eligibleRights(fields, cycle.effective, sector);
        const patch = (v: Row) => replace(i, { ...r, ...v });
        const bool = f.type === "boolean",
          topic = f.type === "topic",
          board = r.field === "board",
          boll = r.field === "boll_signal";
        const numeric = !bool && !topic && !board && !boll;
        const rhs =
          numeric &&
          !f.constant_only &&
          r.field !== "limit_up_count_1y" &&
          !f.selection_only;
        const op = f.operators || [r.op];
        const hasOption = options.some((o) => o.field === r.field);
        return (
          <div key={i} className="rule-line">
            <span className="rule-num">{index}</span>
            <div className="rule-options">
              <label>
                <span className="sr">{prefix}指标</span>
                <select
                  aria-label={prefix + "指标"}
                  title={f.label || name}
                  value={r.field}
                  onChange={(e) => {
                    const next = options.find(
                      (q) => q.field === e.target.value,
                    );
                    if (next) replace(i, defaultRule(next, r, sector));
                  }}
                >
                  {!hasOption && <option value={r.field}>{name}</option>}
                  {options.map((q) => (
                    <option key={q.field} value={q.field}>
                      {titleOf(q, sector)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="period-pick">
                {cycle.identity || cycle.fixed ? (
                  <span className="fixed-period">
                    <LockKeyhole size={14} />
                    {cycle.identity ? "身份条件" : "固定日线"}
                  </span>
                ) : (
                  <select
                    aria-label={prefix + "周期"}
                    value={r.period || "inherit"}
                    onChange={(e) =>
                      replace(i, withConditionPeriod(r, e.target.value))
                    }
                  >
                    <option value="inherit">
                      跟随 · {periods.find((p) => p[0] === period)?.[1]}
                    </option>
                    {periods
                      .filter(([k]) =>
                        (
                          f.periods ||
                          f.supported_periods || ["D", "W", "M"]
                        ).includes(k),
                      )
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                )}
              </div>
              <div className="rule-test">
                {op.length > 1 && !bool && (
                  <select
                    aria-label={prefix + "比较符号"}
                    value={r.op}
                    onChange={(e) => patch({ op: e.target.value })}
                  >
                    {op.map((o: string) => (
                      <option key={o} value={o}>
                        {operators[o] || o}
                      </option>
                    ))}
                  </select>
                )}
                {bool ? (
                  <select
                    aria-label={prefix + "状态"}
                    value={r.value === (r.op === "==") ? "yes" : "no"}
                    onChange={(e) =>
                      patch({ op: "==", value: e.target.value === "yes" })
                    }
                  >
                    <option value="yes">成立</option>
                    <option value="no">不成立</option>
                  </select>
                ) : boll ? (
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => edit({ key: "boll", index: i })}
                  >
                    BOLL 参数
                  </button>
                ) : topic || board ? (
                  <button
                    type="button"
                    className="btn small ui-ellipsis"
                    onClick={() => edit({ key: r.field, index: i })}
                  >
                    {board
                      ? (Array.isArray(r.value)
                          ? r.value
                              .map((id: keyof typeof boards) => boards[id])
                              .join("、")
                          : "") || "选择板块"
                      : topics.find((t) => t.topic_id === r.value)?.name ||
                        "选择题材"}
                  </button>
                ) : r.right_field ? (
                  <select
                    aria-label={prefix + "右值字段"}
                    value={r.right_field}
                    onChange={(e) => patch({ right_field: e.target.value })}
                  >
                    {!rights.some((f) => f.field === r.right_field) && (
                      <option value={r.right_field}>请核对周期</option>
                    )}
                    {rights.map((s) => (
                      <option key={s.field} value={s.field}>
                        {titleOf(s, sector)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <label className="embedded">
                    <input
                      type="number"
                      aria-label={prefix + "数值"}
                      value={typeof r.value === "number" ? r.value : ""}
                      min={
                        f.min ?? (r.field === "volume_ratio" ? 0 : undefined)
                      }
                      max={f.max}
                      step={f.integer ? 1 : "any"}
                      onChange={(e) =>
                        patch({
                          value:
                            e.target.value === "" ? "" : Number(e.target.value),
                        })
                      }
                    />
                    <span>{unitOf(f)}</span>
                  </label>
                )}
              </div>
            </div>
            <div className="pair">
              {props.onWrite && canEditRule(r, fields) && (
                <button
                  type="button"
                  className="icon small sw-edit-rule"
                  title={"用一句话改这条 · " + name}
                  aria-label={"用一句话改第 " + path.slice(5) + " 条 · " + name}
                  onClick={() => props.onWrite?.(path)}
                >
                  <Sparkles size={15} />
                </button>
              )}
              <button
                type="button"
                className="icon small"
                aria-label={"了解" + name}
                onClick={() => edit({ key: "help", index: i })}
              >
                <CircleHelp size={16} />
              </button>
              {drop}
            </div>
            {rhs && (
              <button
                type="button"
                title="切换数值或同周期指标"
                aria-label={prefix + "比较对象"}
                className="ui-rhs"
                disabled={!rights.length}
                onClick={() => {
                  const next = { ...r };
                  if (r.right_field) {
                    delete next.right_field;
                    next.value = defaultRule(f).value;
                  } else {
                    delete next.value;
                    next.right_field =
                      rights.find(
                        (s) => s.field === "ma5" && s.field !== r.field,
                      )?.field || rights[0].field;
                  }
                  replace(i, next);
                }}
              >
                {r.right_field ? "数值" : "字段"}
              </button>
            )}
          </div>
        );
      })}
      {!rows.length && (
        <p className="sub">添加第一条条件，可按指标名称或拼音查找。</p>
      )}
      <button
        type="button"
        className="add-condition"
        onClick={() => edit({ key: "choose" })}
        disabled={rows.length >= 50}
      >
        <Plus size={17} /> 添加条件
      </button>
      <div className="elastic">
        <button
          type="button"
          className="btn small"
          disabled={depth >= (sector ? 7 : 5)}
          onClick={() =>
            set([
              ...rows,
              {
                any: [
                  sector
                    ? sectorDefaultLeaf(fields, period)
                    : { field: "change_pct", op: ">=", value: 2 },
                ],
              },
            ])
          }
        >
          <Plus size={14} />
          加子组
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => edit({ key: "presets" })}
        >
          技术模板
        </button>
        {fields.some((f) => f.field === "boll_signal") && (
          <button
            type="button"
            className="btn small"
            onClick={() => edit({ key: "boll" })}
          >
            BOLL
          </button>
        )}
        {!sector && (
          <button
            type="button"
            className="btn small"
            onClick={() => edit({ key: "history" })}
          >
            历史事件
          </button>
        )}
      </div>
      {editing && (
        <RuleParams
          {...props}
          editing={editing}
          close={() => edit(null)}
          node={editing.index != null ? rows[editing.index] : undefined}
          done={(r) => {
            if (editing.index != null) replace(editing.index, r);
            else set([...rows, r]);
            edit(null);
          }}
        />
      )}
    </div>
  );
  return (
    <section className={"card" + (depth ? " ui-nested-rule" : "")}>
      <div className="cardhead">
        <div className="row">
          <span className="stepnumber">{depth ? "组" : "2"}</span>
          <h2>{depth ? "子条件组" : "筛选条件"}</h2>
          <span className="tag">{rows.length} 条</span>
        </div>
        <div className="elastic">
          {join}
          {props.remove && (
            <button
              type="button"
              className="icon small"
              aria-label="删除条件组"
              onClick={props.remove}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>
      {controls}
      {!depth && (
        <div className="footnote">
          {sector
            ? "板块条件仅使用来源指数。"
            : "交易日事件固定日线，身份条件独立判断。"}{" "}
          点击「字段」可切换为同周期指标比较。
          {props.onWrite && "带星光图标的条件可以用一句话修改。"}
        </div>
      )}
    </section>
  );
}
