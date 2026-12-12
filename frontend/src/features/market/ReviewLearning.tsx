import { useState } from "react";
import {
  ArrowRight,
  CalendarRange,
  ChartNoAxesCombined,
  ClipboardCheck,
  ListChecks,
  ScanSearch,
  TriangleAlert,
} from "lucide-react";
import "./ReviewLearning.css";

type Score = {
  correct: number;
  true_positive: number;
  false_positive: number;
  false_negative: number;
};
type Check = { count: number; known: number };
type Summary = {
  days: number;
  empty_days: number;
  unknown_days: number;
  total: number;
  scored: number;
  met: number;
  scored_days: number;
  pending: number;
  unknown: number;
  unpredicted: number;
  baseline: Score;
  candidate: Score;
  always_negative: Score;
  changed: number;
  insufficient: boolean;
  checks: Record<"dropped_met" | "risk" | "team_loss" | "early_switch", Check>;
  switch_unverified: number;
};
type WindowResult = {
  size: number;
  start: string;
  days: number;
  live: Summary;
  replay: Summary;
};
type Evidence = {
  key: string;
  round_id: string;
  name: string;
  next_date: string;
  met: boolean;
  reason: string | null;
  late_feedback: boolean;
};
type Trial = Evidence & {
  rank: number;
  predicted: boolean;
  candidate: boolean;
  prior: number;
  prior_errors: number;
  original_count: number | null;
  retained: number | null;
  next_count: number | null;
  risk_note: string | null;
  change_reason: string | null;
  dropped_met: boolean | null;
  team_loss: boolean | null;
  risk: boolean | null;
  early_switch: boolean | null;
  replacement: Evidence | null;
};
type Day = {
  date: string;
  replay: boolean;
  items: Trial[];
  total: number;
  pending: number;
  unknown: number;
  unpredicted: number;
  gap: string | null;
  issues: string[];
};
export type ReviewLearningData = {
  version?: string;
  state: "available" | "partial" | "empty" | "unknown" | "pending";
  reason: string | null;
  as_of?: string;
  windows?: WindowResult[];
  daily?: Day[];
  lookback?: number;
  min_prior?: number;
  min_days?: number;
};

const verdict = (met: boolean) => (met ? "延续" : "未延续");
const rules = {
  baseline: "原判断",
  candidate: "滚动候选",
  always_negative: "全部判不延续",
} as const;

function flags(item: Trial) {
  return [
    item.predicted !== item.met && (item.met ? "基线漏判" : "基线误判"),
    item.candidate !== item.met && (item.met ? "候选漏判" : "候选误判"),
    item.dropped_met && "掉榜仍延续",
    item.risk && "原核心负反馈",
    item.team_loss && "原队伍留存不足一半",
    item.early_switch && "疑似切换过早",
  ].filter(Boolean);
}

function EvidenceRow({ item }: { item: Trial }) {
  const next = item.replacement;
  const alerts = flags(item);
  return (
    <li className="review-panel-card review-learning-case">
      <div className="review-learning-title">
        <span className="review-panel-badge">第 {item.rank} 名</span>
        <strong>{item.name}</strong>
      </div>
      <dl className="review-learning-verdict">
        <div>
          <dt>原判断</dt>
          <dd>{verdict(item.predicted)}</dd>
        </div>
        <div>
          <dt>滚动候选</dt>
          <dd>{verdict(item.candidate)}</dd>
        </div>
        <div>
          <dt>次日结果</dt>
          <dd>{verdict(item.met)}</dd>
        </div>
      </dl>
      {alerts.length > 0 && (
        <div className="review-learning-tags">
          {alerts.map((label) => (
            <span className="review-panel-badge" key={String(label)}>
              {label}
            </span>
          ))}
        </div>
      )}
      <p>
        {item.next_date} {item.late_feedback && "回放核验 · "}
        {item.reason || (item.met ? "同轮延续" : "同轮未延续")}
      </p>
      <p>
        {item.dropped_met !== null && "次日掉出前三。"}
        {item.next_count != null && `次日独立响应 ${item.next_count} 只。`}
        {item.retained == null || item.original_count == null
          ? `${item.change_reason ?? "原队伍留存待核"}。`
          : `原 ${item.original_count} 只中仍有 ${item.retained} 只响应。`}
      </p>
      <p className={item.risk ? "review-learning-risk" : undefined}>
        {item.risk == null
          ? `${item.risk_note ?? "原核心风险待核"}。`
          : item.risk
            ? `原核心出现负反馈${item.risk_note ? `（${item.risk_note}）` : ""}。`
            : "未见原核心负反馈。"}
      </p>
      {next && (
        <p>
          新榜首 {next.name}（{next.key}）在 {next.next_date}
          {next.late_feedback && "（回放核验）"} {verdict(next.met)}
          {next.reason && `，${next.reason}`}。
        </p>
      )}
      <details>
        <summary>
          此前同组 {item.prior} 次，原判断错 {item.prior_errors} 次
        </summary>
        <p>
          {item.key} · 轮次 {item.round_id}
        </p>
      </details>
    </li>
  );
}

function DailyReview({ rows }: { rows: Day[] }) {
  const days = rows.slice().reverse();
  const [date, setDate] = useState("");
  const current =
    days.find((r) => r.date === date) ??
    days.find((r) => r.items.some((i) => flags(i).length)) ??
    days.find((r) => r.items.length) ??
    days[0];
  if (!current) return null;
  return (
    <div className="review-learning-days">
      <label className="review-learning-title">
        <ClipboardCheck size={18} aria-hidden />
        <strong>错例与逐日复算</strong>
        <select value={current.date} onChange={(e) => setDate(e.target.value)}>
          {days.map((d) => {
            const warnings = d.items.filter((i) => flags(i).length).length;
            return (
              <option key={d.date} value={d.date}>
                {d.date} ·{" "}
                {d.gap
                  ? "缺档"
                  : !d.total
                    ? "空榜"
                    : `${d.items.length} 条可评${warnings ? `，${warnings} 条需复看` : ""}`}
              </option>
            );
          })}
        </select>
      </label>
      {current.gap && <p>{current.gap}</p>}
      {current.issues.length > 0 && <p>{current.issues.join("。")}</p>}
      {!current.total && !current.gap && (
        <p>当日收盘空榜，没有待复算的判断。</p>
      )}
      {current.items.length > 0 && (
        <div className="review-learning-daily-score">
          <span>当天 {current.items.length} 条可评</span>
          <span>
            原判断正确{" "}
            <b>{current.items.filter((i) => i.predicted === i.met).length}</b>{" "}
            条
          </span>
          <span>
            候选正确{" "}
            <b>{current.items.filter((i) => i.candidate === i.met).length}</b>{" "}
            条
          </span>
          <span>
            全部判不延续正确 <b>{current.items.filter((i) => !i.met).length}</b>{" "}
            条
          </span>
        </div>
      )}
      {current.total > current.items.length && (
        <p>
          未计分 · 未到期 {current.pending}，证据不足 {current.unknown}
          ，无明确判断 {current.unpredicted}
        </p>
      )}
      {!!current.items.length && (
        <ul>
          {current.items.map((i) => (
            <EvidenceRow key={i.rank} item={i} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Ratio({ count, total }: { count: number; total: number }) {
  if (!total) return <>—</>;
  return (
    <>
      {count} / {total}
      <span aria-hidden className="review-learning-meter">
        <span style={{ width: (count / total) * 100 + "%" }} />
      </span>
    </>
  );
}

function Scores({ stats }: { stats: Summary }) {
  const { checks, candidate, baseline, always_negative, met, scored } = stats;
  const apparentGain =
    candidate.correct > baseline.correct &&
    candidate.correct <= always_negative.correct;
  return (
    <div className="review-learning-comparison">
      <section className="review-panel-card">
        <div className="review-learning-title">
          <ChartNoAxesCombined size={19} aria-hidden />
          <strong>次日延续对照</strong>
          <span className="review-panel-badge">
            候选改判 {stats.changed} 次
          </span>
        </div>
        <div className="review-learning-table">
          <table aria-label="同一批可评方向的次日延续判断">
            <thead>
              <tr>
                <th scope="col">规则</th>
                <th scope="col">正确 / 可评</th>
                <th scope="col">延续召回</th>
                <th scope="col">误判</th>
                <th scope="col">漏判</th>
              </tr>
            </thead>
            <tbody>
              {(["baseline", "candidate", "always_negative"] as const).map(
                (key) => (
                  <tr key={key} data-rule={key}>
                    <th scope="row">{rules[key]}</th>
                    <td>
                      <Ratio count={stats[key].correct} total={scored} />
                    </td>
                    <td>
                      <Ratio count={stats[key].true_positive} total={met} />
                    </td>
                    <td>{stats[key].false_positive}</td>
                    <td>{stats[key].false_negative}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
        <div className="review-learning-recall">
          {met ? (
            <span>
              实际延续 <b>{met}</b> 条 <ArrowRight aria-hidden size={14} />{" "}
              候选找回 <b>{candidate.true_positive}</b> 条，漏掉{" "}
              <b>{candidate.false_negative}</b> 条
            </span>
          ) : (
            "没有真实延续样本，无法计算召回。"
          )}
          {apparentGain && (
            <p>
              候选比原判断多对 {candidate.correct - baseline.correct}{" "}
              条，仍未超过「全部判不延续」。
            </p>
          )}
        </div>
      </section>
      <section className="review-panel-card review-learning-checks">
        <div className="review-learning-title">
          <ScanSearch size={19} aria-hidden />
          <strong>哪些情况值得复看</strong>
        </div>
        <dl>
          {Object.entries({
            掉榜仍延续: checks.dropped_met,
            原核心负反馈: checks.risk,
            原队伍留存不足一半: checks.team_loss,
            疑似切换过早: checks.early_switch,
          }).map(([label, check]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {check.known ? (
                  <>
                    <b>{check.count}</b> / {check.known}
                  </>
                ) : (
                  "无可评样本"
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p>
          分母依次为掉榜、核心可核、留存可核及两次收盘都可核的新旧榜首交替次数。各项可重叠。
          {stats.switch_unverified > 0 &&
            `另有 ${stats.switch_unverified} 次交替待核。`}
        </p>
      </section>
    </div>
  );
}

export default function ReviewLearning({ data }: { data: ReviewLearningData }) {
  const [size, setSize] = useState(20);
  const [source, setSource] = useState<"live" | "replay" | null>(null);
  const window =
    data.windows?.find((w) => w.size === size) ?? data.windows?.[0];
  if (!window || !data.daily)
    return (
      <p className="review-panel-card review-learning-note" role="status">
        {data.reason ?? "收盘复核记录待核。"}
      </p>
    );
  const group = source ?? (window.live.days ? "live" : "replay");
  const stats = window[group];
  const rows = data.daily
    .slice(-window.size)
    .filter((r) => r.replay === (group === "replay"));
  return (
    <div className="review-learning">
      <div className="review-learning-controls">
        <select
          aria-label="评价窗口"
          value={window.size}
          onChange={(e) => setSize(Number(e.target.value))}
        >
          {data.windows?.map((w) => (
            <option key={w.size} value={w.size}>
              近 {w.size} 个交易日 · 留存 {w.days} 日
            </option>
          ))}
        </select>
        <select
          aria-label="原判断记录时间"
          value={group}
          onChange={(e) =>
            setSource(e.target.value === "live" ? "live" : "replay")
          }
        >
          <option value="live">当时记录 · {window.live.days} 日</option>
          <option value="replay">事后回放 · {window.replay.days} 日</option>
        </select>
        <span className="review-panel-caption">
          <CalendarRange size={15} aria-hidden />
          {window.start} 至 {data.as_of} · 按留存收盘计
        </span>
      </div>
      {stats.scored > 0 ? (
        <Scores stats={stats} />
      ) : (
        <div className="review-panel-card review-learning-note" role="status">
          <div className="review-learning-title">
            <ListChecks size={19} aria-hidden />
            <strong>本组暂无可计分的判断</strong>
          </div>
          <p>
            {stats.days
              ? data.reason || "可查看下方逐日记录。"
              : "可切换原判断记录时间，查看另一组留档。"}
          </p>
        </div>
      )}
      <div className="review-learning-sample">
        <p>
          本组 {stats.days} 日中 {stats.scored_days} 日可评，空榜{" "}
          {stats.empty_days} 日，缺档 {stats.unknown_days} 日。
          {stats.total
            ? `可评 ${stats.scored} / ${stats.total} 条，未到期 ${stats.pending} 条，证据不足 ${stats.unknown} 条，无明确判断 ${stats.unpredicted} 条。`
            : "本组没有可核对的判断。"}
        </p>
        <p className="review-learning-risk">
          <TriangleAlert size={14} aria-hidden />{" "}
          {stats.insufficient
            ? `可评不足 ${data.min_days} 日，样本不足，不能判断提升。`
            : "仅比较本组次数，不能据此推断未来效果。"}
          事后回放不能证明提升。规则试验不代表 AI 预测或投资收益，不改策略。
        </p>
        <details>
          <summary>查看规则与取样范围</summary>
          <p>
            召回为找回条数 /
            实际延续条数。误判指预期延续却未达标，漏判指预期不延续却达标。样本不均衡时，总正确数可能误导。
          </p>
          <p>
            基线采用收盘时冻结的假设。候选回看此前最多 {data.lookback}{" "}
            个留存收盘，只用判断日之前已核实、同记录类型、同排名、同原判断的样本。
            至少 {data.min_prior}{" "}
            条且原判断错误超过一半才反向，其余沿用基线。当时记录组不使用回放反馈学习。
            空榜和待核不计对错，未入榜不视为预测不延续。
          </p>
          <p>
            原榜首掉榜仍延续，原榜外的新榜首次日未延续，才提示疑似切换过早。掉榜本身不代表退潮。
          </p>
          {data.reason && <p>{data.reason}</p>}
        </details>
      </div>
      <DailyReview key={`${data.as_of}-${window.size}-${group}`} rows={rows} />
    </div>
  );
}
