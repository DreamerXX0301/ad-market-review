import {
  BookOpenCheck,
  CalendarRange,
  History,
  ListChecks,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import AIEntry from "../ai/AIEntry";
import { closeOrigin } from "../ai/aiNavigation";
import "./ReviewForecast.css";

type ForecastCase = {
  date: string;
  name: string;
  rank: number;
  probability: number | null;
  outcome: "met" | "not_met" | "unknown" | "pending";
  next_date: string | null;
  reason: string | null;
  risk: boolean | null;
  retained: number | null;
  original_count: number | null;
};
type ModelStats = {
  provider: string;
  model: string;
  scored: number;
  met: number;
  correct: number;
  found: number;
  missed: number;
  false_positive: number;
  abstained: number;
  abstained_known: number;
  abstained_met: number;
  pending: number;
  unknown: number;
  brier: number | null;
  base_brier: number | null;
  cases: ForecastCase[];
};
export type ReviewForecastData = {
  state: "available" | "unknown" | "empty" | "partial" | "pending";
  reason: string | null;
  as_of: string;
  start: string | null;
  days: number;
  models: ModelStats[];
};

const score = (n: number | null) => (n == null ? "—" : n.toFixed(4));

function Comparison({ stats }: { stats: ModelStats }) {
  const { scored, met, correct, found } = stats;
  const rows = [
    { title: "AI 判断", correct, found, brier: stats.brier },
    {
      title: "全部判不延续",
      correct: scored - met,
      found: 0,
      brier: met / scored,
    },
    {
      title: "全部判延续",
      correct: met,
      found: met,
      brier: (scored - met) / scored,
    },
  ];
  return (
    <div className="review-forecast-comparison">
      <div className="review-forecast-table">
        <table
          aria-label={`${stats.provider} ${stats.model} 同一批可评样本对照`}
        >
          <thead>
            <tr>
              <th scope="col">判断</th>
              <th scope="col">正确 / 可评</th>
              <th scope="col">找回 / 实际延续</th>
              <th scope="col">Brier ↓</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.title}>
                <th scope="row">{row.title}</th>
                <td>
                  {row.correct} / {scored}
                </td>
                <td>{met ? `${row.found} / ${met}` : "—"}</td>
                <td>{score(row.brier)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="review-forecast-scoring">
        <strong>Brier · 分数越低越好</strong>
        <dl>
          <div>
            <dt>AI 判断</dt>
            <dd>{score(stats.brier)}</dd>
          </div>
          <div>
            <dt>同模型历史延续率</dt>
            <dd>{score(stats.base_brier)}</dd>
          </div>
        </dl>
        <p>
          实际延续 {met} 条，AI 找回 {found} 条，漏判 {stats.missed} 条。另有{" "}
          {stats.false_positive} 条预期延续却未达标。
        </p>
      </div>
    </div>
  );
}

function Example({ item }: { item: ForecastCase }) {
  const p = item.probability;
  const met = item.outcome === "met";
  const known = met || item.outcome === "not_met";
  const prediction =
    p == null || p === 50 ? "弃权" : p > 50 ? "预期延续" : "预期不延续";
  const result = !known
    ? item.outcome === "pending"
      ? "待核"
      : "证据不足"
    : met
      ? "实际延续"
      : "实际未延续";
  return (
    <li>
      <div className="review-forecast-row">
        <strong>
          {item.date} · 第 {item.rank} 名 · {item.name}
        </strong>
        <span
          className="review-panel-badge"
          data-verdict={
            !known || p == null || p === 50
              ? "unknown"
              : p > 50 === met
                ? "correct"
                : "wrong"
          }
        >
          {p != null && `${p}% · `}
          {prediction} → {item.next_date} {result}
          {known &&
            p != null &&
            p !== 50 &&
            (p > 50 === met ? " · 正确" : met ? " · 漏判" : " · 误判")}
        </span>
      </div>
      {item.reason && <p>{item.reason}</p>}
      {known && (
        <p>
          {item.retained != null &&
          item.original_count != null &&
          item.original_count > 0
            ? `原队伍留存 ${item.retained} / ${item.original_count} 只`
            : "原队伍留存待核"}
          {" · "}
          {item.risk == null
            ? "原核心风险待核"
            : item.risk
              ? "原核心出现负反馈"
              : "未见原核心负反馈"}
        </p>
      )}
    </li>
  );
}

function ModelReview({ stats }: { stats: ModelStats }) {
  const recent = stats.cases
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || a.rank - b.rank)
    .slice(0, 6);
  return (
    <section className="review-panel-card review-forecast-model">
      <div className="review-forecast-row">
        <Sparkles size={18} aria-hidden />
        <h4>
          {stats.provider} · {stats.model}
        </h4>
        <span className="review-panel-badge">可评 {stats.scored} 条</span>
        <span>
          弃权 {stats.abstained} 条 · 待核 {stats.pending} 条 · 证据不足{" "}
          {stats.unknown} 条
        </span>
      </div>
      {stats.abstained > 0 && (
        <p>
          弃权中已有 {stats.abstained_known} 条揭晓，其中 {stats.abstained_met}{" "}
          条实际延续。
        </p>
      )}
      {stats.scored > 0 && <Comparison stats={stats} />}
      {recent.length > 0 && (
        <details>
          <summary>查看最近 {recent.length} 条判断</summary>
          <ul>
            {recent.map((item) => (
              <Example key={`${item.date}-${item.rank}`} item={item} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Guide() {
  return (
    <section className="review-panel-card review-forecast-guide">
      <h4>
        <BookOpenCheck size={19} aria-hidden />
        如何留下可复核的预测
      </h4>
      <ol>
        <li>当天正式收盘榜留档后，从盘面总览打开「AI 完整复盘」。</li>
        <li>
          在新对话写好首问，勾选正式收盘榜和匿名汇总两项授权，再手动发送。两项都勾选才会申请预测并记录下一交易日的主线延续概率。
        </li>
        <li>
          在回答回执确认「已登记」后，下一交易日收盘再切至核验日，查看同一轮主线是否延续。
        </li>
      </ol>
      <p>同一服务、同一模型以当日首次有效判断为准。历史回放不补录。</p>
    </section>
  );
}

function Scope({ report }: { report: ReviewForecastData | null }) {
  return (
    <div className="review-forecast-scope">
      {report?.start && (
        <span className="review-panel-caption">
          <CalendarRange size={15} aria-hidden />
          {report.start} 至 {report.as_of} · {report.days} 个收盘日
        </span>
      )}
      <p>
        仅复核主动勾选的 AI 预测，按服务和请求模型分别统计，与原规则分开计分。
      </p>
    </div>
  );
}

export default function ReviewForecast({
  data,
  date,
}: {
  data?: ReviewForecastData | { unverified: true; reason: string };
  date: string;
}) {
  const response = data && !("unverified" in data) ? data : null;
  const mismatch =
    response &&
    (response.as_of !== date ||
      response.models.some((model) =>
        model.cases.some(
          (item) =>
            item.date > date || (item.next_date && item.next_date > date),
        ),
      ));
  const verified = mismatch ? null : response;
  const models = verified?.models ?? [];
  const scored = models.some((model) => model.scored > 0);
  const pending = models.reduce((sum, model) => sum + model.pending, 0);
  const reason = mismatch
    ? "复核日期与所选收盘不一致，请重新读取。"
    : data?.reason;
  return (
    <div className="review-forecast">
      {!scored ? (
        <div
          className={
            models.length ? "review-forecast-wait" : "review-forecast-intro"
          }
        >
          <section className="review-panel-card review-forecast-empty">
            <div className="review-forecast-row">
              <ListChecks size={18} aria-hidden />
              <strong>预测留档</strong>
              {models.length > 0 && (
                <span className="review-panel-badge">已有记录</span>
              )}
            </div>
            <div role="status">
              <h4>
                {pending > 0
                  ? `${pending} 条 AI 判断待核`
                  : models.length
                    ? "已有预测，暂无可计分的判断"
                    : "暂无可评价的 AI 预测"}
              </h4>
              {pending > 0 && (
                <p>请在下一交易日正式收盘后，切换到核验日查看结果。</p>
              )}
              {verified?.state !== "empty" && reason && (
                <p className="review-forecast-alert">{reason}</p>
              )}
            </div>
            <Scope report={verified} />
            {verified && (
              <div className="review-forecast-action">
                <AIEntry
                  kind="market"
                  asOf={date}
                  marketScope="full_review"
                  origin={closeOrigin("forecast", date)}
                />
                <small>仅打开预填问题，历史日期只供回看。</small>
              </div>
            )}
          </section>
          {!models.length && <Guide />}
        </div>
      ) : (
        <>
          <Scope report={verified} />
          {reason && (
            <p className="review-forecast-alert" role="status">
              <TriangleAlert size={15} aria-hidden /> {reason}
            </p>
          )}
        </>
      )}
      {models.map((stats) => (
        <ModelReview
          key={JSON.stringify([stats.provider, stats.model])}
          stats={stats}
        />
      ))}
      {models.length > 0 && (
        <details>
          <summary>如何计分</summary>
          <p>
            预测同一轮主线下一交易日能否延续。概率高于 50% 判延续，低于 50%
            判不延续，50% 或模型回答「待核」算弃权。
            弃权、待核和证据不足都不计对错。各模型的样本可能不同，同名模型的实际版本也可能变化。
          </p>
          <p>
            Brier 是预测概率与实际结果（延续为 1，未延续为
            0）之差的平方均值。两种固定判断在相同样本上分别使用 0% 和 100%。
            历史对照只用每次预测前同模型已核验的延续率，延续和未延续各加一条做平滑，首次用
            50%。 这些分数不能证明模型已提升，也不代表投资收益。
          </p>
        </details>
      )}
      {models.length > 0 && (
        <details>
          <summary>查看预测留存步骤</summary>
          <Guide />
        </details>
      )}
      <div className="review-forecast-retention">
        <History size={15} aria-hidden />
        <p>
          历史对话默认保留 30
          天。选择「保留对话」可避免自动清理。对话删除或到期后，对应预测也会退出统计。
        </p>
      </div>
    </div>
  );
}
