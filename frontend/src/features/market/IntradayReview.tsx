import { useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChartNoAxesCombined,
  History,
  Info,
  RefreshCw,
  ScanEye,
  GitBranch,
  TriangleAlert,
} from "lucide-react";
import type { DirectionIdentity, Overview, Point } from "./IntradayMainline";
import ReviewFocus, { type Position } from "./ReviewFocus";
import ReviewStock from "./ReviewStock";
import ReviewTabs from "./ReviewTabs";
import { useReviewChapter } from "./reviewNavigation";
import ReviewThemes, { boundThemes } from "./ReviewThemes";
import ThemeSummary from "./ThemeSummary";
import "./IntradayReview.css";

type Context = {
  data: Overview;
  point: Point;
  topicLink: (row: DirectionIdentity, at: Point) => React.ReactNode;
  onStock?: (code: string) => void;
};
type Risk = NonNullable<Overview["risks"]>[number];

const chapters = {
  focus: { name: "主观察与挑战者", icon: ScanEye },
  themes: { name: "题材与分支", icon: GitBranch },
  moves: { name: "本档变化", icon: ChartNoAxesCombined },
  risk: { name: "分歧与风险", icon: TriangleAlert },
};

function stamp(point: Point) {
  return point.slot === "noon"
    ? "午间"
    : point.slot.slice(0, 2) + ":" + point.slot.slice(2);
}

function signed(value: number) {
  return (value > 0 ? "+" : "") + value.toFixed(2);
}

function match(a: DirectionIdentity, b: DirectionIdentity | Position) {
  return a.topic.key === b.topic.key && a.round_id === b.round_id;
}

function seals(count?: number | null) {
  if (count == null) return "封板待核";
  return count > 0 ? "独立封板 " + count + " 只" : "未核到独立封板";
}

function comparison(data: Overview, row: Position) {
  const current = data.items.find((item) => match(item, row));
  const last = data.comparison;
  const change = last?.rows.find((item) => match(item, row))?.change;
  const count = change?.independent_count;
  return (
    <div className="review-slot-delta">
      <span>{seals(current?.observation?.sealed_count)}</span>
      {last?.state === "available" && last.point && count ? (
        <span>
          较 {stamp(last.point)} 响应{" "}
          <b>
            {count.current === count.previous
              ? "持平"
              : (count.current > count.previous ? "+" : "") +
                (count.current - count.previous) +
                " 只"}
          </b>
        </span>
      ) : (
        <span>{last?.state === "opening" ? "开盘首档" : "前档对比待核"}</span>
      )}
    </div>
  );
}

export function Moves({ data, point, topicLink, onStock }: Context) {
  const last = data.comparison;
  const comparable = last?.state === "available" ? last.point : null;
  const lost =
    comparable && last
      ? last.rows.filter((row) => row.was_priority && !row.is_priority)
      : [];
  return (
    <>
      <p className="review-panel-caption">
        {comparable
          ? stamp(comparable) +
            " → " +
            stamp(point) +
            " · 比较相邻两档同轮响应，移出重点不代表退潮。"
          : last?.state === "opening"
            ? "开盘首档 · 记录本档起点，下一档再看队伍有没有扩大。"
            : "缺少可比前档，以下仅列当前已核数据。"}
      </p>
      <div className="review-slot-moves">
        {data.items.map((row, index) => {
          const earlier =
            comparable && last?.rows.find((item) => match(item, row));
          const change = earlier?.change;
          const obs = row.observation;
          const count =
            change?.independent_count.current ?? obs?.independent.length;
          const excess = change?.median_excess.current ?? obs?.median_excess;
          return (
            <article className="review-panel-card" key={row.round_id}>
              <div className="review-slot-heading">
                <span className="review-panel-badge">第 {index + 1} 位</span>
                {topicLink(row, point)}
                {earlier && (
                  <span>{earlier.was_priority ? "仍在重点" : "新进重点"}</span>
                )}
              </div>
              <dl>
                <div>
                  <dt>独立响应</dt>
                  <dd>
                    {change && (
                      <>
                        {change.independent_count.previous}
                        <ArrowRight size={14} aria-label="到" />
                      </>
                    )}
                    <strong>{count ?? "待核"}</strong>
                    {count != null && " 只"}
                  </dd>
                </div>
                <div>
                  <dt>中位超额（百分点）</dt>
                  <dd>
                    {change && (
                      <>
                        {signed(change.median_excess.previous)}
                        <ArrowRight size={14} aria-label="到" />
                      </>
                    )}
                    {excess != null ? (
                      <strong data-sign={Math.sign(excess)}>
                        {signed(excess)}
                      </strong>
                    ) : (
                      "待核"
                    )}
                  </dd>
                </div>
              </dl>
              <div className="review-slot-meta">
                {seals(obs?.sealed_count)}
                {comparable && !change && " · 同轮对照待核"}
              </div>
              {row.representatives.map((stock) => (
                <ReviewStock
                  key={stock.instrument_id}
                  code={stock.instrument_id}
                  name={stock.name}
                  intraday
                  quotes={data.slot_stocks}
                  onStock={onStock}
                />
              ))}
            </article>
          );
        })}
      </div>
      {!data.items.length && (
        <p className="review-panel-empty">本档没有符合条件的重点方向。</p>
      )}
      {comparable && lost.length > 0 && (
        <div className="review-slot-lost">
          <strong>
            <History size={15} aria-hidden />
            {stamp(comparable)} 关注 · 本档未入选
          </strong>
          {lost.map((item) => (
            <span key={item.round_id}>
              {topicLink(item, comparable)}
              {item.change && (
                <span>
                  响应 {item.change.independent_count.previous} →{" "}
                  {item.change.independent_count.current} 只
                </span>
              )}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

const filters = {
  all: "全部",
  core: "跟踪股负反馈",
  split: "分歧",
  withdrawn: "响应不足",
};
type Filter = keyof typeof filters;

export function riskTitle(risk: Risk) {
  const event = risk.event;
  switch (event?.type) {
    case "divergence":
      return "同轮分歧";
    case "leader_risk":
      switch (event.evidence?.reason) {
        case "open_and_weak":
          return "开板走弱";
        case "ma10_break":
          return "跌破十日线";
        case "price_weak":
          return "价格走弱";
        default:
          return "跟踪股负反馈";
      }
    case "retreat":
      return "退潮";
    case "expired":
      return "跟踪到期";
    default:
      return risk.withdrawn ? "响应不足" : "待核";
  }
}

const riskPreviewSize = 6;

export function Risks({ data, point, topicLink, onStock }: Context) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);
  const risks = data.risks ?? [];
  const { primary, challenger } = data.focus ?? {};
  function priority(row: Risk) {
    if (primary && match(row, primary)) return 0;
    if (challenger && match(row, challenger)) return 1;
    return 2;
  }
  const rows = risks
    .filter(
      (row) =>
        filter === "all" ||
        (filter === "core" && row.event?.type === "leader_risk") ||
        (filter === "split" && row.event?.type === "divergence") ||
        (filter === "withdrawn" && row.withdrawn),
    )
    .sort((a, b) => priority(a) - priority(b));
  return (
    <>
      <div
        className="review-slot-filters"
        role="group"
        aria-label="筛选风险摘要"
      >
        {(Object.keys(filters) as Filter[]).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(key);
              setExpanded(false);
            }}
          >
            {filters[key]}
          </button>
        ))}
      </div>
      <p className="review-panel-caption">
        {data.risk_count != null && <>共 {data.risk_count} 个方向 · </>}
        仅筛选本档摘要中的 {risks.length}{" "}
        个方向。风险按发生时点标注，股价涨跌幅取自 {stamp(point)}。
      </p>
      {rows.length === 0 ? (
        <div className="review-panel-empty" role="status">
          <Info size={17} aria-hidden />
          本档摘要中没有符合条件的记录。
        </div>
      ) : (
        <div className="review-slot-risks">
          {(expanded ? rows : rows.slice(0, riskPreviewSize)).map((row) => {
            const at = row.event?.at;
            const code = row.event?.instrument_id;
            return (
              <article
                key={row.round_id}
                className="review-panel-card"
                data-core={row.event?.type === "leader_risk"}
              >
                <div className="review-slot-heading">
                  {priority(row) < 2 && (
                    <small data-rank={priority(row)}>
                      {priority(row) === 0 ? "主观察" : "挑战者"}
                    </small>
                  )}
                  {topicLink(row, point)}
                  <span className="review-panel-badge">{riskTitle(row)}</span>
                </div>
                <div className="review-slot-meta">
                  {at && (
                    <span>
                      {at.date !== point.date && at.date.slice(5) + " "}
                      {stamp(at)} 记录
                    </span>
                  )}
                  <span>
                    {row.withdrawn ? "失去多股支撑" : "本档独立响应"} ·{" "}
                    {row.independent_count == null
                      ? "待核"
                      : row.independent_count + " 只"}
                  </span>
                </div>
                {code && (
                  <ReviewStock
                    code={code}
                    name={data.slot_stocks?.[code]?.name ?? code}
                    intraday
                    quotes={data.slot_stocks}
                    onStock={onStock}
                  />
                )}
              </article>
            );
          })}
        </div>
      )}
      {rows.length > riskPreviewSize && (
        <button
          className="review-risk-expand"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={15} aria-hidden />
          {expanded
            ? "收起风险摘要"
            : "展开其余 " + (rows.length - riskPreviewSize) + " 个方向"}
        </button>
      )}
    </>
  );
}

export default function IntradayReview({
  archive,
  reload,
  loading,
  ...scope
}: Context & {
  archive: React.ReactNode;
  reload: () => void;
  loading: boolean;
}) {
  const { data, point, topicLink, onStock } = scope;
  const [chapter, setChapter, theme] = useReviewChapter<keyof typeof chapters>(
    point.date,
    point.slot,
  );
  const { focus, coverage } = data;
  const covered = data.state === "available";
  const slotStocks = data.slot_stocks;
  const incomplete = Object.values(slotStocks ?? {}).some(
    (quote) => quote.state === "unknown",
  );
  return (
    <>
      <ReviewTabs
        tabs={chapters}
        value={chapter}
        change={setChapter}
        archive={archive}
        label="盘中主线章节"
      />
      <section aria-label={chapters[chapter].name}>
        {chapter === "focus" && (
          <ThemeSummary
            data={data.themes}
            point={point}
            open={() => setChapter("themes")}
          />
        )}
        {chapter === "themes" &&
          (boundThemes(data.themes, point) ? (
            <ReviewThemes
              data={data.themes}
              point={point}
              initialTheme={theme}
              onStock={onStock}
            />
          ) : (
            <p className="review-panel-empty" role="status">
              本档缺少匹配的题材证据。
            </p>
          ))}
        {chapter === "themes" ? null : !covered ||
          (chapter === "focus" && !focus) ? (
          <div className="review-panel-empty" role="status">
            <Info size={18} aria-hidden />
            {data.reason || "本档主观察证据待核，可在档案中查看已留存的线索。"}
          </div>
        ) : chapter === "focus" && focus ? (
          <ReviewFocus
            height={data.height}
            data={focus}
            point={point}
            quotes={slotStocks}
            onStock={onStock}
            observation={{
              topicLink: (row) => {
                const item = data.items.find((current) => match(current, row));
                return item ? topicLink(item, point) : row.topic.name;
              },
              comparison: (row) => comparison(data, row),
            }}
          />
        ) : chapter === "moves" ? (
          <Moves {...scope} />
        ) : (
          <Risks {...scope} />
        )}
      </section>
      <div className="cycle-review-source">
        <span className="cycle-review-replay">
          <History size={14} aria-hidden />
          {data.replay ? "留档回放" : "当日留档"} · {stamp(point)} 当档报价
        </span>
        {coverage && (
          <span>
            可比 {coverage.comparable_count}/{coverage.market_declared} 只 ·
            核验 {coverage.topics_comparable}/{coverage.topics_scanned} 个方向
          </span>
        )}
        {incomplete && <span>部分涨跌停状态待核</span>}
        <button type="button" onClick={reload} disabled={loading}>
          <RefreshCw size={13} aria-hidden />
          重新读取
        </button>
      </div>
    </>
  );
}
