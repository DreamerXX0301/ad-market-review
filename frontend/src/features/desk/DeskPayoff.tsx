/** 45-pay. All rows come from boundPayoff. A watch list and yesterday's
 * confirmed seals have different origins even if a symbol occurs in both. */
import { ArrowUpRight } from "lucide-react";
import type { CloseStocks } from "../market/ReviewStock";
import type { History, HistoryItem } from "../market/themeHistoryData";
import type {
  Example,
  Path,
  Payoff,
  Score,
  Tier,
} from "../market/themePayoffData";
import { Change } from "./Prototype";
import { DayFold, DaySwitch } from "./DeskDayWindow";
import {
  Feedback,
  height,
  stamp,
  type Point,
  type Proof,
} from "./DeskHistoryStock";
import { payoffSummary } from "./dayWindowData";
import ThemeStock from "./DeskThemeStock";

type Props = {
  data: Payoff;
  item: HistoryItem;
  points: History["points"];
  quotes?: CloseStocks;
  reveal?: boolean;
  inspect: (proof: Proof) => void;
};
type Sample = Example & { previous_pct?: number; start_pct?: number };
type Source = NonNullable<Path["source"]>;

function Spread({ row: r }: { row: Score }) {
  const flat = r.valid - r.up - r.down,
    gap = r.total - r.valid;
  return (
    <div className="pay-spread">
      <div className="wrap">
        {!!r.valid && (
          <>
            <span className="up">{r.up} 涨</span>
            <span className="flat">{flat} 平</span>
            <span className="dn">{r.down} 跌</span>
          </>
        )}
        {!!gap && <span className="warn">{gap} 报价待核</span>}
      </div>
      <div className="pay-bar" aria-hidden>
        {[r.up, flat, r.down, gap].map((n, i) =>
          n > 0 ? (
            <i
              key={i}
              className={["c-up", "c-flat", "c-dn", "c-gap"][i]}
              style={{ flex: n }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

function Numbers({ row: r, live }: { row: Score; live: boolean }) {
  const partial = r.valid < r.total;
  return (
    <dl className="pay-numbers">
      <div>
        <dt>{live ? "本档暂封" : "再次封板"}</dt>
        <dd>{r.resealed}</dd>
      </div>
      <div>
        <dt>未封且跌</dt>
        <dd>{!r.valid ? "待核" : (partial ? "已核 " : "") + r.failed}</dd>
      </div>
      <div>
        <dt>跌幅 ≥ 5%</dt>
        <dd>{!r.valid ? "待核" : (partial ? "已核 " : "") + r.deep}</dd>
      </div>
      <div>
        <dt>{live ? "本档跌停" : "收盘跌停"}</dt>
        <dd>
          {r.board_unknown < r.total &&
            (r.board_unknown ? "已核 " : "") + r.limit_down}
          {!!r.board_unknown && <em>{r.board_unknown} 只板态待核</em>}
        </dd>
      </div>
    </dl>
  );
}

function Median({
  row: r,
  external = false,
}: {
  row: Pick<Score, "valid" | "total" | "median_pct">;
  external?: boolean;
}) {
  return (
    <div>
      <small>{external ? "题材外同层" : "涨跌幅中位数"}</small>
      <strong>
        {r.median_pct !== null ? (
          <Change value={r.median_pct} />
        ) : external && r.total < 5 ? (
          "不足 5 只"
        ) : (
          "报价待核"
        )}
      </strong>
      <small>
        {r.total ? "可比 " + r.valid + " / " + r.total : "无同层样本"}
      </small>
    </div>
  );
}

function Total({
  row,
  live,
  label,
}: {
  row: Score;
  live: boolean;
  label: string;
}) {
  return (
    <div className="pay-total">
      <div>
        <strong>{label}</strong>
        <Spread row={row} />
      </div>
      <Median row={row} />
      <Numbers row={row} live={live} />
    </div>
  );
}

function WatchTag({ title, row: r }: { title: string; row: Score }) {
  const flat = r.valid - r.down - r.up;
  return (
    <span className="div-title">
      {title} ·{" "}
      {r.valid
        ? r.down +
          " 续跌 / " +
          r.up +
          " 回升" +
          (flat ? " / " + flat + " 平" : "")
        : "报价待核"}
      {r.valid < r.total && " · " + (r.total - r.valid) + " 只待核"}
    </span>
  );
}

export default function DeskPayoff({
  data: p,
  item,
  points,
  quotes,
  inspect,
  reveal,
}: Props) {
  const { current: c, lag, carry, point: at, prior_date: prior } = p;
  const live = at.slot !== "close",
    prev = item.days.at(-2)!;
  const a = c?.all,
    summary = payoffSummary(p);
  function sample(m: Sample, origin: string) {
    const start = origin === carry?.date ? m.start_pct : undefined;
    const previous = origin !== prior ? m.previous_pct : undefined;
    const facts: NonNullable<Proof["facts"]> = [
      ["冻结日", origin + " 收盘"],
      ["原分支", m.branch],
      ["原高度", height(m.height)],
    ];
    if (start != null)
      facts.push([points.at(-3)!.date + " 涨跌", <Change value={start} />]);
    if (previous != null)
      facts.push([prior + " 涨跌", <Change value={previous} />]);
    const state = {
      unknown: "涨跌停池待核",
      normal: "未入涨跌停池",
      limit_up: live ? "本档暂封" : "收盘涨停",
      limit_down: live ? "本档跌停" : "收盘跌停",
    };
    facts.push(["涨跌停记录", state[m.quote.state]]);
    return (
      <ThemeStock key={m.instrument_id} stock={m} at={at}>
        <button
          type="button"
          className="pay-example"
          title={m.instrument_id + " · " + m.branch + " · 核对原股"}
          onClick={() =>
            inspect({
              stock: m,
              at,
              quote: m.quote,
              facts,
              closeDetail: !!quotes?.[m.instrument_id],
              explanation:
                "分支和板高取自冻结日。涨跌幅分别相对各自前收，板态按本档涨跌停池单独核验。",
              returnLabel: "返回盈亏反馈",
            })
          }
        >
          <span>
            {m.name}
            <ArrowUpRight size={12} />
          </span>
          {start != null && (
            <span>
              <Change value={start} /> →
            </span>
          )}
          {previous != null && (
            <span>
              <Change value={previous} /> →
            </span>
          )}
          <Feedback q={m.quote} at={at} />
        </button>
      </ThemeStock>
    );
  }
  function examples(
    row: { examples: Sample[]; total: number },
    origin: string,
    caption?: string,
  ) {
    if (!row.examples.length) return null;
    return (
      <div className="pay-examples">
        <small>
          {caption && caption + " · "}
          {row.examples.length === row.total
            ? "原名单"
            : "可核样例 " + row.examples.length + " / " + row.total}
        </small>
        {row.examples.map((m) => sample(m, origin))}
      </div>
    );
  }
  function source(m: Source, origin: string, when: Point) {
    return (
      <span className="wrap">
        <span>{when.date.slice(5)} 先跌样例</span>
        <ThemeStock stock={m} at={when}>
          <button
            type="button"
            className="link ink"
            title={m.instrument_id + " · 核对先跌日"}
            onClick={() =>
              inspect({
                stock: m,
                at: when,
                closeDetail: false,
                returnLabel: "返回盈亏反馈",
                facts: [
                  ["冻结日", origin + " 收盘"],
                  ["原分支", m.branch],
                  ["原高度", height(m.height)],
                  ["先跌日涨跌", <Change value={m.previous_pct} />],
                ],
                explanation:
                  "只列先跌日已核涨跌幅。资料来自当时的原名单，不能凭先后顺序推断带动关系。",
              })
            }
          >
            {m.name}
            <ArrowUpRight size={12} />
          </button>
        </ThemeStock>
        <Change value={m.previous_pct} />
      </span>
    );
  }
  function tier(label: string, t: Tier | null) {
    return (
      t && (
        <section className="pay-tier">
          <div className="spread">
            <h3>{label}</h3>
            <small>{t.total} 只</small>
          </div>
          <Spread row={t} />
          <div className="pay-price">
            <Median row={t} />
            <Median row={t.outside} external />
          </div>
          <Numbers row={t} live={live} />
          {examples(t, prior)}
        </section>
      )
    );
  }
  function path(row: Path | null, later = false) {
    if (!row || !lag) return null;
    const group = later ? "原最高板" : "原二板及以上";
    return (
      <div className="pay-path">
        <div className="spread">
          <strong>
            {later ? "高标后见股" : "原首板"}　{row.total} 只
          </strong>
          <small>
            两日可比 {row.valid} / {row.total}
          </small>
        </div>
        <p>
          昨日{group}
          {row.leader_valid ? "中 " + row.weak + " 只跌幅达到 5%" : "报价待核"}
          ，可比 {row.leader_valid} / {row.leaders}。
        </p>
        {row.source && source(row.source, lag.date, points.at(-2)!)}
        {row.valid > 0 && (
          <>
            <p>
              本组昨日未跌 <b>{row.held}</b> 只，{live ? "本档" : "今天"}转跌{" "}
              <b>{row.turned}</b> 只，其中大跌 <b>{row.deep}</b> 只。
            </p>
            <p>
              {live ? "昨日跌、本档仍跌" : "连续两日下跌"} <b>{row.repeated}</b>{" "}
              只。
            </p>
          </>
        )}
        {row.valid < row.total && (
          <p className="warn">{row.total - row.valid} 只缺连续报价。</p>
        )}
        {examples(row, lag.date, prior.slice(5) + " → " + stamp(at))}
      </div>
    );
  }
  const m = lag?.middle;
  const start = points.at(-3);
  const peak = prev.highest;
  return (
    <DayFold
      panel="payoff"
      reveal={reveal}
      action={c ? "看梯队" : "看明细"}
      summary={
        <>
          {summary && <span className="div-title">{summary}</span>}
          {a && (
            <>
              <span className="div-when">昨封 {a.total} 只</span>
              <span className="wrap">
                {a.valid > 0 && (
                  <>
                    <span className="up">{a.up} 涨</span>
                    <span className="flat">{a.valid - a.up - a.down} 平</span>
                    <span className="dn">{a.down} 跌</span>
                  </>
                )}
                {a.valid < a.total && a.total - a.valid + " 待核"}　中位{" "}
                {a.valid ? <Change value={a.median_pct} /> : "待核"}
                {a.limit_down > 0 && "　已核 " + a.limit_down + " 跌停"}
              </span>
            </>
          )}
          {m && <WatchTag title="中位掉队后" row={m} />}
          {carry && <WatchTag title="滞后大跌后" row={carry} />}
          {live && <span className="div-when">本档暂看</span>}
        </>
      }
    >
      <p className="meta">
        {item.name}　{c && "固定 " + prior + " 收盘名单，含已退出题材的股票。"}
        {stamp(at)} {live ? "暂看，待收盘复核。" : "核对。"}
        涨跌幅相对前收，不代表交易收益。
      </p>
      <DaySwitch panel="payoff" item={item} />
      {c && (
        <>
          <Total
            row={c.all}
            live={live}
            label={"昨日封板　" + c.all.total + " 只"}
          />
          <div className="pay-grid">
            {tier("最高 · " + height(peak), c.high)}
            {tier(
              "中位 · " + (peak === 3 ? "二板" : "2–" + (peak - 1) + " 板"),
              c.middle,
            )}
            {tier("首板", c.first)}
          </div>
          {peak >= 3 && prev.sealed >= 3 && (
            <div className="pay-timing">
              <p>
                昨日最高板同支{live ? "暂封" : "晋级"}　
                <strong>
                  {c.advanced == null
                    ? "待核"
                    : c.advanced + " / " + prev.top_count}
                </strong>
              </p>
              {c.later?.total ? (
                <>
                  <div className="spread">
                    <span>
                      昨日高标之后才见封板 <b>{c.later.total} 只</b>
                    </span>
                    <Spread row={c.later} />
                    <Median row={c.later} />
                  </div>
                  <Numbers row={c.later} live={live} />
                </>
              ) : (
                <p className="meta">
                  {c.later
                    ? "昨日没有晚于高标出现的封板股。"
                    : prev.top_count > 1
                      ? "昨日最高板并列，不划分后排。"
                      : "昨日分档不全或先后待核，不划分后排。"}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {lag && m && (
        <article className="pay-carry pay-middle">
          <div className="spread">
            <h3>中位掉队后</h3>
            <small>{lag.date}　原中位名单</small>
          </div>
          <p>
            原中位股 <b>{m.original} 只</b>，其中 <b>{m.total} 只</b>在 {prior}{" "}
            未封且下跌。单独复核这批股票。
          </p>
          <Total row={m} live={live} label={stamp(at)} />
          {examples(m, lag.date, prior.slice(5) + " → " + stamp(at))}
        </article>
      )}
      {lag && (lag.first || lag.later) && (
        <article className="pay-lag">
          <div className="spread">
            <h3>滞后与连跌</h3>
            <small>
              固定 {lag.date} 名单 · {live ? "盘中暂看" : "核对后两个收盘"}
            </small>
          </div>
          <div className="pay-grid">
            {path(lag.first)}
            {path(lag.later, true)}
          </div>
          {!lag.later && (
            <small>
              {lag.later_total === 0
                ? "该日没有晚于高标出现的封板股。"
                : "该日唯一高标或分档顺序待核，无法单列后见股。"}
            </small>
          )}
        </article>
      )}
      {carry && start && (
        <article className="pay-carry">
          <div className="spread">
            <h3>滞后大跌后</h3>
            <small>
              {carry.date}　原首板名单 · {live ? "盘中暂看" : "收盘核对"}
            </small>
          </div>
          <div className="wrap">
            原二板及以上　{source(carry.source, carry.date, start)}
          </div>
          <p>
            原首板共 {item.days.at(-4)!.first} 只。{start.date} 未跌的{" "}
            <b>{carry.held} 只</b>中，
            <b>{carry.total} 只</b>在 {prior} 跌幅达到
            5%。当日冻结名单，后续缺价仍保留。
          </p>
          <Total row={carry} live={live} label={stamp(at)} />
          {examples(
            carry,
            carry.date,
            start.date.slice(5) + " → " + prior.slice(5) + " → " + stamp(at),
          )}
        </article>
      )}
      <details className="pay-help">
        <summary>怎样看未封、大跌和滞后</summary>
        <p>
          再封按原股核对，可以换支。同支晋级还要同一分支且板高逐日加一。未封且跌同时满足未封板和下跌。跌幅达到
          5% 与跌停可重叠，不能相加。
        </p>
        <p>
          中位是昨日二板至最高板以下。报价齐全、至少 2
          只未封且跌且占本层至少一半，才算集中掉队。首板多数下跌要求至少 3
          只、报价完整且过半下跌。
        </p>
        <p>
          题材外同层取前收全市场同样板高范围的封板股，剔除本题材。至少 5
          只且全部可比才列中位数。
        </p>
        <p>
          后见股须有唯一三板以上高标、至少三只封板和完整十档记录，严格晚于高标才计入。可与首板重叠，分档顺序不能证明首封时间或带动关系。
        </p>
        <p>
          前组昨日有人大跌、后组昨日未跌而本档大跌，两组所需报价都齐才提示滞后大跌。昨日已跌的股票另计。
        </p>
      </details>
    </DayFold>
  );
}
