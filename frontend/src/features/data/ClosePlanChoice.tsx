import { splitPlan, type AutomaticPlan } from "./automaticReviewPresentation";
import "./ClosePlanChoice.css";

export default function ClosePlanChoice({
  value,
  saved,
  disabled,
  change,
}: {
  value: AutomaticPlan;
  saved?: AutomaticPlan;
  disabled: boolean;
  change: (patch: Partial<AutomaticPlan>) => void;
}) {
  const split = value.plan === splitPlan;
  return (
    <div className="close-plan-choice">
      <label>
        <span>更新方式</span>
        <select
          value={split ? splitPlan : "once"}
          disabled={disabled}
          onChange={(e) =>
            change(
              e.target.value === splitPlan
                ? { plan: splitPlan, time: "15:30" }
                : {
                    plan: undefined,
                    time: saved && !saved.plan ? saved.time : "17:00",
                  },
            )
          }
        >
          <option value={splitPlan}>分批更新 · 后台运行</option>
          <option value="once">原定时更新 · 一次执行</option>
        </select>
      </label>
      {split ? (
        <>
          <dl>
            <div>
              <dt>15:30</dt>
              <dd>试查收盘行情，成交终值待核时继续显示上次收盘</dd>
            </div>
            <div>
              <dt>17:00</dt>
              <dd>正式核验行情，发布后查龙虎榜，晚到的分项单独补</dd>
            </div>
            <div>
              <dt>20:00</dt>
              <dd>
                核对异动名单、公司公告和严重异动触发规则，测算收盘参考价。20:30
                补查，21:00 最后一查
              </dd>
            </div>
          </dl>
          <p className="sub">
            开启后每轮查巨潮公告最多 30
            只，自选优先，再按核心观察和跟踪去重。本机启用同花顺备用后，仅补查缺少巨潮结果的股票，与打开个股共用每天每股一次的额度。交易所监管原文未接入。以上为检查时间，数据通过核验后可用。
          </p>
        </>
      ) : (
        <p className="sub">
          17:00
          后一次执行，当日行情发布后自动核对严重异动并测算收盘参考价。沿用原有结果确认方式。
        </p>
      )}
      <p className="sub">
        异动提醒随盘后计划更新，核对近 30
        个交易日的公开信息，复用已核验资料。缺项可在「异动与监管」手动补核。
      </p>
    </div>
  );
}
