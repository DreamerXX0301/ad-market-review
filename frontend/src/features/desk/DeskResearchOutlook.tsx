import { useState } from "react";
import {
  CalendarCheck2,
  ChevronDown,
  CircleAlert,
  ShieldCheck,
} from "lucide-react";
import type { Row } from "../../lib/api";
import { num, percent } from "../../lib/format";
import { Seg } from "./Prototype";
import type { Observation } from "./DeskResearchObservation";

const unit = { D: "日", W: "周", M: "月" } as const;
const price = (n: number, digits = 6) =>
  n.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  });
const compare = (a: number, b: number) => (a > b ? ">" : a < b ? "<" : "=");

export function nextCheck(row: Row, risk: boolean) {
  const { levels, observations: o, state } = row;
  const support = levels?.support;
  if (state === "unknown")
    return risk
      ? "先核实报价、预热和除权除息记录，暂不判断结构是否保持。"
      : "等可比样本齐备后再核对三项条件。";
  const ma = "MA" + o.ma_fast_window;
  if (risk) {
    if (support)
      return (
        "收盘严格低于支撑 " +
        price(support.price) +
        " 元，守位观察失效。等于该价或仅盘中触及不算跌破。"
      );
    return state === "weak"
      ? "未确认支撑。若收盘仍低于当期 " +
          ma +
          " 且快线继续下行，复核弱势延续风险。"
      : "未确认支撑。若收盘低于当期 " + ma + " 且快线下行，复核回落风险。";
  }
  if (state === "strong")
    return (
      "看收盘能否保持在当期 " +
      ma +
      " 上方。快线走平、回落或不再高于慢线，偏强条件也会失效。"
    );
  if (state === "weak")
    return (
      "先看收盘能否回到当期 " +
      ma +
      " 或以上。若仍在下方，价格走弱这一项仍成立。"
    );
  const missing = [
    o.close <= o.ma_fast && "收盘高于快线",
    o.ma_fast <= o.ma_slow && ma + " > MA" + o.ma_slow_window,
    o.ma_fast <= o.ma_fast_previous && "快线转为上升",
  ].filter(Boolean);
  return "偏强还缺“" + missing.join("、") + "”。下期三项需同时成立。";
}

function PeriodRead({ row, risk }: { row: Row; risk: boolean }) {
  const { observations: o, state, levels, current_period: preview } = row;
  const period = unit[row.period as keyof typeof unit];
  const interval = period === "日" ? "个交易日" : "个完整" + period;
  const point = risk ? levels?.support : levels?.resistance;
  const known = state !== "unknown";
  const forming = preview?.forming === true;
  return (
    <article className="study-cycle" data-state={state}>
      <div className="spread">
        <h3>{row.label}</h3>
        <strong className="study-state">{row.state_label}</strong>
      </div>
      <div className="study-close">
        <b>{o.close != null ? price(o.close) + " 元" : "—"}</b>
        <span>
          {row.observed_date
            ? "已完成 " + row.observed_date
            : row.expected_date
              ? "应完成 " + row.expected_date
              : "应完成日未知"}
        </span>
      </div>
      <div className="study-cycle-body">
        {known ? (
          <>
            <p className="study-ma">
              收盘 {compare(o.close, o.ma_fast)} MA{o.ma_fast_window}{" "}
              <b>{price(o.ma_fast, 4)}</b> {compare(o.ma_fast, o.ma_slow)} MA
              {o.ma_slow_window} <b>{price(o.ma_slow, 4)}</b>
            </p>
            <p>
              MA{o.ma_fast_window} 较 {o.slope_periods} {interval}前
              {o.ma_fast === o.ma_fast_previous
                ? "持平"
                : o.ma_fast > o.ma_fast_previous
                  ? "上升"
                  : "下降"}{" "}
              · 前值 {price(o.ma_fast_previous, 4)}
            </p>
          </>
        ) : (
          <p className="study-caution">{row.reason}</p>
        )}
        <small>
          {row.warmup_bars == null
            ? "预热待核验"
            : "连续预热 " + row.warmup_bars + " 根"}{" "}
          · 需 {row.required_bars} 根
        </small>
        {forming && (
          <small>
            本{period}形成中 · {preview.date} 预览不计入判断
          </small>
        )}
        {!forming &&
          preview?.date &&
          preview.date !== row.observed_date &&
          preview.complete !== true && (
            <small>{preview.date} 覆盖不足 · 不计入判断</small>
          )}
      </div>
      <div className="study-next">
        <strong>
          {risk ? "若已有持仓" : "下一完整" + period + "线"} ·{" "}
          {known ? "收盘复核" : "待核验"}
        </strong>
        <p>{nextCheck(row, risk)}</p>
        {known && point && (
          <small>
            {!risk && (
              <>
                已确认压力 {price(point.price)} 元<br />
              </>
            )}
            {point.confirmed_at} 确认 · 距截止日收盘{" "}
            {percent(point.distance_pct)}
          </small>
        )}
      </div>
      {(levels || row.volume) && (
        <details>
          <summary>核对参考位{row.volume ? "与量能" : ""}</summary>
          {known && (
            <p>
              对照日 {o.slope_start_date} · MA{o.ma_fast_window}{" "}
              {price(o.ma_fast_previous)} 元
            </p>
          )}
          {["support", "resistance"].map((key) => {
            const point = levels?.[key];
            return (
              <p key={key}>
                {key === "support" ? "支撑" : "压力"}{" "}
                {point
                  ? price(point.price) +
                    " 元 · " +
                    point.formed_at +
                    " 形成，" +
                    point.confirmed_at +
                    " 确认"
                  : "待核验"}
              </p>
            );
          })}
          {levels?.reason && <p>{levels.reason}</p>}
          {row.volume && (
            <p>
              当日量 / 前 20 个交易日均量{" "}
              {row.volume.ratio_vs_previous20 == null
                ? row.volume.reason || "待核验"
                : num(row.volume.ratio_vs_previous20) + " 倍"}
            </p>
          )}
        </details>
      )}
    </article>
  );
}

export default function DeskResearchOutlook({
  data,
  frozen = false,
  onChart,
}: {
  data: Observation;
  frozen?: boolean;
  onChart?: () => void;
}) {
  const [mode, setMode] = useState<"watch" | "risk">("watch");
  const [showIndicators, setShowIndicators] = useState(false);
  const risk = mode === "risk";
  const unknown = data.periods
    .filter((p) => p.state === "unknown")
    .map((p) => p.label);
  const conflict = data.periods
    .filter((p) => p.state === "strong" || p.state === "weak")
    .map((p) => p.label + (p.state === "strong" ? "偏强" : "偏弱"));
  return (
    <section
      className="study-outlook card"
      aria-label={frozen ? "报告分周期复核" : "研究日分周期复核"}
    >
      <div className="study-outlook-head spread">
        <div>
          <div className="wrap">
            <h2>{frozen ? "冻结行情复核" : "日周月观察"}</h2>
            {onChart && (
              <button type="button" className="link" onClick={onChart}>
                查看冻结图 ↓
              </button>
            )}
          </div>
          <p>
            {frozen ? "报告目标日" : "已发布行情截至"} {data.day} · 未复权 ·
            严格交易日与完整周月
          </p>
        </div>
        <Seg
          label="复核情景"
          value={mode}
          onChange={setMode}
          items={[
            [
              "watch",
              <>
                <CalendarCheck2 size={15} /> 下一期观察
              </>,
            ],
            [
              "risk",
              <>
                <ShieldCheck size={15} /> 持仓风险复核
              </>,
            ],
          ]}
        />
      </div>
      {(data.conflict || unknown.length > 0) && (
        <div className="study-alert" role="note">
          <CircleAlert size={16} />
          <span>
            {data.conflict &&
              "周期冲突 · " + conflict.join("、") + "，分别复核，不合并判断。"}
            {unknown.length > 0 && unknown.join("、") + "待核验。"}
          </span>
        </div>
      )}
      <div className="study-cycles">
        {data.periods.map((p) => (
          <PeriodRead row={p} risk={risk} key={p.period} />
        ))}
      </div>
      <div className="study-explain">
        <p>
          {risk
            ? "仅模拟已有持仓情景，不读取持仓、成本或盈亏。下一完整同周期收盘后核对。"
            : "各周期独立判断。均线取下一完整周期当时的值，盘中触及不算确认。"}{" "}
          遇缺报或除权除息先核对可比性，距离不代表预期收益。
        </p>
        <details>
          <summary>
            判断口径与缺口
            {data.warnings.length ? " · " + data.warnings.length + " 条" : ""}
          </summary>
          <p>
            短均线称快线，长均线称慢线。收盘高于快线、快线高于慢线且快线较前值上升，三项同时满足为偏强。三项严格反向为偏弱，其余为分歧。按未舍入值比较。
          </p>
          <p>
            同周期收盘严格高于压力才算越过。日、周、月分别与 5 个交易日、3
            个完整周、2 个完整月前的快线比较。参考位按转折后的两根完整可比 K
            线确认。距离 =（参考价 ÷ 截止日实际收盘 − 1）× 100%。
          </p>
          {!frozen && (
            <p>
              研究按严格市场交易日计算，日 K
              浏览图按实际报价连续显示，缺报后的均线可能不同。
            </p>
          )}
          {data.warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
        </details>
        {frozen && (
          <button
            type="button"
            className="link study-technical-toggle"
            aria-expanded={showIndicators}
            onClick={() => setShowIndicators(!showIndicators)}
          >
            {showIndicators ? "收起" : "展开"}逐项条件与 MACD、KDJ 明细
            <ChevronDown size={15} />
          </button>
        )}
      </div>
    </section>
  );
}
