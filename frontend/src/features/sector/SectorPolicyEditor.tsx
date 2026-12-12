import { inDesk } from "../desk/navigation";
import { useRef, useState } from "react";
import type { Row } from "../../lib/api";
import { patch } from "../../lib/api";
import { ErrorBox, Modal, Spinner, Warning } from "../../components/UI";
import SectorRuleBuilder from "./SectorRuleBuilder";
import {
  sectorPolicyFromTrees,
  sectorPolicyTree,
  validateSectorRule,
} from "./sectorPresentation";

export default function SectorPolicyEditor({
  round,
  fields,
  period,
  strategyDefaults = false,
  onClose,
  onSaved,
}: {
  round: Row;
  fields: Row[];
  period: string;
  strategyDefaults?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const policy = round.policy || {};
  const [alerts, setAlerts] = useState<Row>(
      sectorPolicyTree(policy.alerts, policy.alert_logic),
    ),
    [exits, setExits] = useState<Row>(
      sectorPolicyTree(policy.exits, policy.exit_logic),
    ),
    [duration, setDuration] = useState(
      policy.duration_sessions ?? round.duration_sessions ?? 30,
    ),
    [entryAlerts, setEntryAlerts] = useState(
      policy.allow_entry_day_alerts === true,
    ),
    [entryExits, setEntryExits] = useState(
      policy.allow_entry_day_exits === true,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const saving = useRef(false);
  const alertFields = fields,
    exitFields = fields.filter((field) => !field.alerts_only);
  const validTree = (tree: Row, specs: Row[]) =>
    (tree.all || tree.any)?.length === 0
      ? null
      : validateSectorRule(tree, specs, period);
  async function save() {
    if (saving.current) return;
    const problem =
      validTree(alerts, alertFields) || validTree(exits, exitFields);
    if (
      problem ||
      !Number.isInteger(Number(duration)) ||
      Number(duration) < 1 ||
      Number(duration) > 750
    ) {
      setError(problem || "期限请输入1—750交易日");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const endpoint = strategyDefaults
        ? `/sector-strategies/${encodeURIComponent(round.strategy_id)}`
        : `/sector-tracking-rounds/${encodeURIComponent(round.round_id)}/policy`;
      await patch(endpoint, {
        policy: {
          ...policy,
          ...sectorPolicyFromTrees(alerts, exits),
          duration_sessions: Number(duration),
          allow_entry_day_alerts: entryAlerts,
          allow_entry_day_exits: entryExits,
        },
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e.message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`${round.name} · ${strategyDefaults ? "默认提醒与结束条件" : "板块提醒与结束条件"}`}
      onClose={() => !saving.current && onClose()}
      closeDisabled={busy}
      wide
    >
      <div
        className={
          inDesk()
            ? "modal-body ui-view ui-sheet ui-rule-params ui-track-options"
            : "modal-body"
        }
        inert={busy || undefined}
      >
        <div className="form-grid">
          <label>
            跟踪期限 · 交易日
            <input
              type="number"
              min={1}
              max={750}
              step={1}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            />
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={entryAlerts}
              onChange={(e) => setEntryAlerts(e.target.checked)}
            />
            允许入池当日提醒
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={entryExits}
              onChange={(e) => setEntryExits(e.target.checked)}
            />
            允许入池当日提前结束
          </label>
        </div>
        <section className="sector-policy-section">
          <h3>
            提醒条件 <small>触发后继续跟踪</small>
          </h3>
          <SectorRuleBuilder
            value={alerts}
            onChange={setAlerts}
            fields={alertFields.filter((field) => !field.selection_only)}
            period={period}
          />
        </section>
        <section className="sector-policy-section">
          <h3>
            提前结束条件 <small>触发后归入结束历史</small>
          </h3>
          <SectorRuleBuilder
            value={exits}
            onChange={setExits}
            fields={exitFields.filter((field) => !field.selection_only)}
            period={period}
          />
        </section>
        <Warning>
          入池当日为第0日，日/周/月指标按各自已核验周期计算。
          {strategyDefaults
            ? "保存后用于该策略之后新入池的板块。"
            : "保存后用于当前板块轮次。"}
        </Warning>
        {error && <ErrorBox message={error} />}
      </div>
      <div
        className={
          inDesk()
            ? "dfoot ui-actions ui-view ui-track-actions"
            : "modal-footer"
        }
      >
        <button className="btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className={inDesk() ? "btn gold" : "btn primary"}
          disabled={busy || !fields.length}
          onClick={save}
        >
          {busy && <Spinner />}保存板块条件
        </button>
      </div>
    </Modal>
  );
}
