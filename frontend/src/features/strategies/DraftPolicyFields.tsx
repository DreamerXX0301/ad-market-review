import type { Row } from "../../lib/api";
import {
  describeDraftRule,
  policyProjection,
  ruleOptions,
  type StrategyForm,
} from "./strategyDraft";
import "./StrategyWriter.css";

const slots = { alert: "提醒", exit: "提前结束" };
export function PolicyReadback({ base, fields }: { base: Row; fields: Row[] }) {
  const p = base.policy;
  return (
    <div className="sw-policy-summary">
      {(["alert", "exit"] as const).map((key) => {
        const rules: Row[] = p[key + "s"] || [];
        const all = ["AND", "ALL"].includes(p[key + "_logic"]);
        const start = p["allow_entry_day_" + key + "s"]
          ? "含入池日"
          : "从第 1 日起";
        return (
          <div key={key}>
            <b>{slots[key]}</b>
            <span>
              {rules.length ? (
                <>
                  {start} ·{" "}
                  {rules
                    .map((r) => describeDraftRule(r, fields, base))
                    .join(all ? " 且 " : " 或 ")}
                </>
              ) : key === "alert" ? (
                "未设置条件提醒"
              ) : (
                "未设置提前结束条件"
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// This control edits the same local policy sent by the form. It does not call the
// round/default policy endpoints. Complex or nonstandard clauses stay intact.
export function DraftPolicyFields({ model: m }: { model: StrategyForm }) {
  const stock = "universe" in m;
  const policy = policyProjection(m.policy, Number(m.duration), stock);
  const hasRules = policy.alerts.length || policy.exits.length;
  const anchors = {
    alert: [
      "close_above_entry_high",
      "收盘高于入池日最高" + (stock ? "价" : "点") + "时提醒",
    ],
    exit: [
      "close_below_entry_low",
      "收盘低于入池日最低" + (stock ? "价" : "点") + "时提前结束",
    ],
  };
  return (
    <details className="sw-policy">
      <summary>
        <span>跟踪提醒与提前结束</span>
        <small>
          {hasRules
            ? policy.alerts.length +
              " 条提醒 · " +
              policy.exits.length +
              " 条结束"
            : "按需设置"}
        </small>
      </summary>
      <div className="sw-policy-body">
        {(["alert", "exit"] as const).map((key) => {
          const collection = key === "alert" ? "alerts" : "exits";
          const [field, label] = anchors[key];
          const rules: Row[] = policy[collection];
          const index = rules.findIndex(
            (n) => n.field === field && n.op === "==" && n.value === true,
          );
          const locked = rules.some(
            (node, i) =>
              i !== index &&
              ruleOptions(node).some(([, n]) => n.field === field),
          );
          const entry =
            key === "alert"
              ? "allow_entry_day_alerts"
              : "allow_entry_day_exits";
          return (
            <div key={key}>
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={index >= 0}
                  disabled={locked}
                  onChange={(e) =>
                    m.setPolicy({
                      ...m.policy,
                      [collection]: e.target.checked
                        ? [
                            ...rules,
                            { field, op: "==", value: true, period: "D" },
                          ]
                        : rules.filter((_, i) => i !== index),
                    })
                  }
                />
                {label}
              </label>
              {locked && (
                <p>已有同类组合条件，请在策略跟踪的默认规则中调整。</p>
              )}
              {!!rules.length && (
                <label className="sw-check sw-minor">
                  <input
                    type="checkbox"
                    checked={policy[entry]}
                    onChange={(e) =>
                      m.setPolicy({ ...m.policy, [entry]: e.target.checked })
                    }
                  />
                  入池当日也核对{slots[key]}条件
                </label>
              )}
            </div>
          );
        })}
        <p>
          入池日为第 0
          日。触发提醒后继续跟踪，提前结束会归入结束历史。原有其他条件和组合关系保留。
        </p>
        <PolicyReadback
          base={{
            policy,
            period: m.period,
            sector_kind: stock ? undefined : m.kind,
          }}
          fields={m.fields}
        />
      </div>
    </details>
  );
}
