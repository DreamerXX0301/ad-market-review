import { useRef, useState } from "react";
import { isCalendarDate } from "../../components/marketDate";
import { DataRows } from "../desk/Prototype";
import {
  ChevronRight,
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
    item.predicted !== item.met && (item.met ? "原判断漏判" : "原判断误判"),
    item.candidate !== item.met && (item.met ? "候选漏判" : "候选误判"),
    item.dropped_met && "掉榜仍延续",
    item.risk && "原跟踪股负反馈",
    item.team_loss && "原队伍留下不到一半",
    item.early_switch && "可能过早换了榜首",
  ].filter(Boolean);
}

function EvidenceRow({ item }: { item: CaseRow }) {
  const next = item.replacement;
  const alerts = flags(item);
  return (
    <article className="review-panel-card review-learning-case">
      <div className="review-learning-title">
        <span className="review-panel-badge">第 {item.rank} 名</span>
        <strong>
          {item.date} · {item.name}
        </strong>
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
          ? `${item.risk_note ?? "原跟踪股风险待核"}。`
          : item.risk
            ? `原跟踪股出现负反馈${item.risk_note ? `（${item.risk_note}）` : ""}。`
            : "未见原跟踪股负反馈。"}
      </p>
      {next && (
        <p>
          新榜首 {next.name}（{next.key}）在 {next.next_date}
          {next.late_feedback && "（回放核验）"} {verdict(next.met)}
          {next.reason && `，${next.reason}`}。
        </p>
      )}
      <p>
        此前同组 {item.prior} 次，原判断错 {item.prior_errors} 次。这次候选
        {item.predicted === item.candidate
          ? "沿用原判断"
          : "改判为“" + verdict(item.candidate) + "”"}
        。
      </p>
      <details>
        <summary>查看方向代码与轮次</summary>
        <p>
          {item.key} · 轮次 {item.round_id}
        </p>
      </details>
    </article>
  );
}

type CaseRow = Trial & { date: string };
type CheckKey = keyof Summary["checks"];
type Filter = CheckKey | "all" | "miss" | "false" | "changed" | "original";
const checks: { key: CheckKey; label: string; basis: string }[] = [
  { key: "dropped_met", label: "掉榜仍延续", basis: "次日跌出前三的方向" },
  { key: "risk", label: "原跟踪股出现负反馈", basis: "跟踪股风险可核的方向" },
  {
    key: "team_loss",
    label: "原队伍留下不到一半",
    basis: "能核对两日名单的方向",
  },
  {
    key: "early_switch",
    label: "可能过早换了榜首",
    basis: "新旧榜首结果都已核实的交替",
  },
];
const groups: { key: Filter; label: string }[] = [
  { key: "all", label: "全部可评" },
  { key: "miss", label: "候选漏判" },
  { key: "false", label: "候选误判" },
  { key: "original", label: "原判断有误" },
  { key: "changed", label: "候选改判" },
  ...checks,
];

function matches(item: Trial, filter: Filter) {
  switch (filter) {
    case "all":
      return true;
    case "miss":
      return item.met && !item.candidate;
    case "false":
      return !item.met && item.candidate;
    case "original":
      return item.predicted !== item.met;
    case "changed":
      return item.predicted !== item.candidate;
    default:
      return item[filter] === true;
  }
}

function Ratio({ count, total }: { count: number; total: number }) {
  if (!total) return <span title="没有真实延续样本">—</span>;
  return (
    <span className="review-learning-ratio">
      <b>{((count / total) * 100).toFixed(1)}%</b>
      <small>
        {count} / {total}
      </small>
      <span aria-hidden className="review-learning-meter">
        <span style={{ width: (count / total) * 100 + "%" }} />
      </span>
    </span>
  );
}

function Scores({
  stats,
  minPrior,
  filter,
  apply,
}: {
  stats: Summary;
  minPrior?: number;
  filter: Filter;
  apply: (key: Filter) => void;
}) {
  const { candidate, baseline, always_negative, met, scored } = stats;
  const diff = candidate.correct - baseline.correct;
  const compare =
    diff > 0
      ? "候选比原判断多对 " +
        diff +
        " 条" +
        (candidate.correct <= always_negative.correct
          ? "，仍未超过「全部判不延续」"
          : "")
      : diff < 0
        ? "候选比原判断少对 " + -diff + " 条"
        : "候选和原判断的正确条数相同";
  const lines = (Object.keys(rules) as (keyof typeof rules)[]).map((key) => ({
    key,
    label: rules[key],
    ...stats[key],
  }));
  return (
    <>
      <div className="review-learning-takeaway">
        <div>
          <strong>
            候选判对 {candidate.correct} / {scored} 条
          </strong>
          <span>{compare}。</span>
        </div>
        <div>
          {met ? (
            <>
              <strong>
                实际延续 {met} 条，候选找回 {candidate.true_positive} 条
              </strong>
              <span>
                漏掉 {candidate.false_negative} 条。原判断找回{" "}
                {baseline.true_positive} 条。
              </span>
            </>
          ) : (
            <strong>没有真实延续样本，无法计算找回率。</strong>
          )}
        </div>
      </div>
      <div className="review-learning-comparison">
        <section className="review-panel-card review-learning-scores">
          <div className="review-learning-title">
            <ChartNoAxesCombined size={18} aria-hidden />
            <strong>同一批样本，三种判断</strong>
            <span className="review-panel-badge">
              候选改判 {stats.changed} 次
            </span>
          </div>
          <DataRows
            caption="同一批可评方向的次日延续判断"
            classes="table-pinned review-learning-table"
            rows={lines}
            heads={["规则", "总体正确率", "延续找回率", "误判", "漏判"]}
            rowKey={(r) => r.key}
            sortBy={[
              (r) => r.label,
              (r) => r.correct,
              (r) => (met ? r.true_positive : null),
              (r) => r.false_positive,
              (r) => r.false_negative,
            ]}
            align={{
              0: "left",
              1: "right",
              2: "right",
              3: "right",
              4: "right",
            }}
            cells={(r) => [
              <b data-rule={r.key}>{r.label}</b>,
              <Ratio count={r.correct} total={scored} />,
              <Ratio count={r.true_positive} total={met} />,
              r.false_positive,
              r.false_negative,
            ]}
          />
          <p>
            滚动候选用此前已核实的同类记录试算。只有
            {minPrior ? "至少 " + minPrior + " 条记录" : "样本足够"}
            且原判断出错的比例超过一半，才会反向判断。
          </p>
          <p>
            <b>总体正确率</b>看全部 {scored} 条里判对多少，包括正确判断未延续。
            <b>延续找回率</b>只看实际延续的 {met} 条里找回多少。
          </p>
          <p>判了延续却没延续，算误判。实际延续却判了不延续，算漏判。</p>
        </section>
        <section className="review-panel-card review-learning-checks">
          <div className="review-learning-title">
            <ScanSearch size={18} aria-hidden />
            <strong>按情况查看明细</strong>
          </div>
          <div className="review-learning-drills">
            {checks.map(({ key, label, basis }) => {
              const { known, count } = stats.checks[key];
              return (
                <button
                  type="button"
                  key={key}
                  disabled={!count}
                  aria-pressed={filter === key}
                  onClick={() => apply(filter === key ? "all" : key)}
                >
                  <span>
                    {label}
                    <small>{basis}</small>
                  </span>
                  <span>
                    {known ? (
                      <>
                        <b>{count}</b> / {known}
                      </>
                    ) : (
                      "无可评样本"
                    )}
                  </span>
                  <ChevronRight size={14} aria-hidden />
                </button>
              );
            })}
          </div>
          <p>
            每项只看能核实的记录，同一条可能出现多次。
            {stats.switch_unverified > 0 &&
              "另有 " + stats.switch_unverified + " 次榜首交替待核。"}
          </p>
        </section>
      </div>
    </>
  );
}

const keyOf = (r: CaseRow) => [r.date, r.key, r.round_id].join("/");
function DailyReview({
  rows,
  filter,
  change,
}: {
  rows: Day[];
  filter: Filter;
  change: (key: Filter) => void;
}) {
  const days = rows.slice().reverse();
  const [date, setDate] = useState("");
  const [selection, select] = useState("");
  const day = days.find((d) => d.date === date);
  const scope = day ? [day] : days;
  const all: CaseRow[] = scope.flatMap((d) =>
    d.items.map((item) => ({ ...item, date: d.date })),
  );
  const shown = all.filter((i) => matches(i, filter));
  const selected = shown.find((i) => keyOf(i) === selection);
  if (!days.length) return null;
  const note = (item: Trial) => flags(item).join(" · ");
  return (
    <div className="review-learning-days">
      <div className="review-learning-title">
        <ClipboardCheck size={18} aria-hidden />
        <strong>错例与逐日复算</strong>
        <div className="review-learning-controls">
          <select
            aria-label="复算日期"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              select("");
            }}
          >
            <option value="">全部日期 · {days.length} 日</option>
            {days.map((d) => (
              <option key={d.date} value={d.date}>
                {d.date} ·{" "}
                {d.gap
                  ? "缺档"
                  : !d.total
                    ? "空榜"
                    : d.items.length + " 条可评"}
              </option>
            ))}
          </select>
          <select
            aria-label="复算范围"
            value={filter}
            onChange={(e) => {
              change(e.target.value as Filter);
              select("");
            }}
          >
            {groups.map((g) => (
              <option value={g.key} key={g.key}>
                {g.label} · {all.filter((i) => matches(i, g.key)).length}
              </option>
            ))}
          </select>
        </div>
      </div>
      {day?.gap && <p>{day.gap}</p>}
      {!!day?.issues.length && <p>{day.issues.join("。")}</p>}
      {day && !day.total && !day.gap && <p>当日收盘空榜，没有待复算的判断。</p>}
      {day && day.total > day.items.length && (
        <p>
          未计分 · 未到期 {day.pending} 条，证据不足 {day.unknown}{" "}
          条，无明确判断 {day.unpredicted} 条。
        </p>
      )}
      {!!all.length && (
        <div className="review-learning-daily-score">
          <span>
            当前筛选 {shown.length} / {all.length} 条
          </span>
          <span>
            原判断正确{" "}
            <b>{shown.filter((i) => i.predicted === i.met).length}</b> 条
          </span>
          <span>
            候选正确 <b>{shown.filter((i) => i.candidate === i.met).length}</b>{" "}
            条
          </span>
          <span>
            全部判不延续正确 <b>{shown.filter((i) => !i.met).length}</b> 条
          </span>
          <span>点方向核对原始证据</span>
        </div>
      )}
      {selected && (
        <div className="review-learning-chosen">
          <button className="link" type="button" onClick={() => select("")}>
            收起证据
          </button>
          <EvidenceRow item={selected} />
        </div>
      )}
      {!!all.length && (
        <DataRows
          caption="逐日判断与次日结果"
          classes="table-pinned review-learning-trials"
          key={date + filter}
          rows={shown}
          rowKey={keyOf}
          size={8}
          initialOrder={{ column: 1, direction: "desc" }}
          heads={[
            "方向",
            "判断日",
            "排名",
            "原判断",
            "滚动候选",
            "次日结果",
            "重合只数",
            "复看原因",
          ]}
          sortBy={[
            (r) => r.name,
            (r) => r.date,
            (r) => r.rank,
            (r) => Number(r.predicted),
            (r) => Number(r.candidate),
            (r) => Number(r.met),
            (r) => r.retained,
            note,
          ]}
          align={{
            0: "left",
            1: "right",
            2: "right",
            3: "center",
            4: "center",
            5: "center",
            6: "right",
            7: "left",
          }}
          cells={(r) => [
            <button
              type="button"
              className="link ink"
              aria-expanded={keyOf(r) === selection}
              onClick={(e) => {
                select(keyOf(r) === selection ? "" : keyOf(r));
                e.currentTarget
                  .closest(".review-learning-days")
                  ?.scrollIntoView({ block: "start" });
              }}
            >
              {r.name}
              <ChevronRight size={12} />
            </button>,
            r.date,
            r.rank,
            verdict(r.predicted),
            <span
              className={r.candidate !== r.met ? "review-learning-risk" : ""}
            >
              {verdict(r.candidate)}
            </span>,
            <span title={r.next_date}>{verdict(r.met)}</span>,
            r.retained,
            note(r) || "—",
          ]}
          empty={<p>当前日期没有符合条件的判断，可以切换日期或筛选范围。</p>}
        />
      )}
    </div>
  );
}

function Evaluation({
  data,
  stats,
  rows,
  replay,
}: {
  data: ReviewLearningData;
  stats: Summary;
  rows: Day[];
  replay: boolean;
}) {
  const [filter, change] = useState<Filter>("all");
  const [revision, restart] = useState(0);
  const target = useRef<HTMLDivElement>(null);
  function apply(key: Filter) {
    change(key);
    restart((n) => n + 1);
    target.current?.scrollIntoView({ block: "start" });
  }
  return (
    <>
      {stats.scored > 0 ? (
        <Scores
          stats={stats}
          minPrior={data.min_prior}
          filter={filter}
          apply={apply}
        />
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
            ? "可评 " +
              stats.scored +
              " / " +
              stats.total +
              " 条，未到期 " +
              stats.pending +
              " 条，证据不足 " +
              stats.unknown +
              " 条，无明确判断 " +
              stats.unpredicted +
              " 条。"
            : "本组没有可核对的判断。"}
        </p>
        <p className="review-learning-risk">
          <TriangleAlert size={14} aria-hidden />{" "}
          {stats.insufficient &&
            "可评不足 " + data.min_days + " 日，样本有限。"}
          {replay
            ? "事后回放只能复核历史，不能证明规则有提升。"
            : "仅反映本组样本，不能据此推断未来效果。"}
          规则对照不评价 AI 预测或投资收益，不改策略。
        </p>
        <details>
          <summary>查看规则与取样范围</summary>
          <p>
            原判断采用收盘时冻结的假设。滚动候选回看此前最多 {data.lookback}{" "}
            个留存收盘，只用判断日前已核实、同记录类型、同排名、同原判断的样本。
            至少 {data.min_prior}{" "}
            条且原判断错误超过一半才反向，其余沿用原判断。当时记录组不使用回放反馈学习。空榜和待核不计对错，未入榜不推断为不延续。
          </p>
          <p>
            只有原榜首掉榜仍延续，原榜外的新榜首次日未延续，才提示可能过早换了榜首。这只描述两次收盘记录，不代表实际交易。
          </p>
          {data.reason && <p>{data.reason}</p>}
        </details>
      </div>
      <div ref={target}>
        <DailyReview
          key={revision}
          rows={rows}
          filter={filter}
          change={change}
        />
      </div>
    </>
  );
}

export function validLearningDates(data: ReviewLearningData) {
  const end = data.as_of,
    days = data.daily;
  if (!end || !isCalendarDate(end)) return false;
  return (
    !days?.length ||
    (days.at(-1)?.date === end &&
      days.every(
        (day, i) =>
          isCalendarDate(day.date) &&
          (!i || days[i - 1].date < day.date) &&
          day.date <= end &&
          day.items.every(
            (item) =>
              item.next_date === days[i + 1]?.date &&
              item.next_date <= end &&
              (!item.replacement ||
                (item.replacement.next_date === days[i + 2]?.date &&
                  item.replacement.next_date <= end)),
          ),
      ))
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
  if (!validLearningDates(data))
    return (
      <p className="review-panel-card review-learning-note" role="status">
        复算日期与所选收盘不一致，暂不计分。
      </p>
    );
  const group = source ?? (window.live.days ? "live" : "replay");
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
      <Evaluation
        key={[data.as_of, window.size, group].join("/")}
        data={data}
        rows={rows}
        stats={window[group]}
        replay={group === "replay"}
      />
    </div>
  );
}
