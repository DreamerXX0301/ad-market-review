/** 51-repair. Only render the independently reconciled drawdown extension.
 * The original board transition and the later re-seal audit stay separate. */
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { num } from "../../lib/format";
import type { CloseStocks } from "../market/ReviewStock";
import type { History, HistoryDay } from "../market/themeHistoryData";
import type { Divergence, Drawdown } from "../market/themeTransitionData";
import { Change, DataRows } from "./Prototype";
import { height, stamp, type Proof } from "./DeskHistoryStock";
import ThemeStock from "./DeskThemeStock";
import { stageLabel } from "./navigation";
import { boardVerdict, priceState, type PriceMember } from "./dayWindowData";

type Props = {
  e: Divergence;
  group: Drawdown;
  points: History["points"];
  inspect: (proof: Proof) => void;
  quotes?: CloseStocks;
};
const short = (date: string) => date.slice(5);

export function repairLead(
  events: Divergence[],
  groups: Array<Drawdown | null>,
  live: boolean,
) {
  for (const [i, e] of events.entries()) {
    const c = e.checks.at(-1),
      r = c?.repair,
      d = groups[i];
    if (!d?.down || !r) continue;
    const summary = r.valid
      ? (c?.state === "pending" ? "暂时收复 " : "收复 ") +
        r.back +
        " / " +
        r.valid +
        " 只" +
        (r.valid < d.down ? " · 部分待核" : "")
      : "价格待核";
    return short(e.date) + " 下跌组 · " + summary;
  }
  const d = groups[0];
  return d?.valid
    ? "原封板股 " + d.down + " / " + d.valid + " 只" + (live ? "暂跌" : "下跌")
    : "";
}

function Meter({
  n,
  total,
  below = 0,
  initial = false,
}: {
  n: number;
  total: number;
  below?: number;
  initial?: boolean;
}) {
  if (!total) return null;
  return (
    <div className="dd-meter" aria-hidden>
      <span
        style={{
          width: (100 * n) / total + "%",
          background: initial ? "var(--dnMark)" : "var(--upMark)",
        }}
      />
      {below > 0 && <i style={{ width: (100 * below) / total + "%" }} />}
    </div>
  );
}

function Delta({ price, base }: { price: number; base: number }) {
  const pct = (price / base - 1) * 100;
  if (pct !== 0 && Math.abs(pct) < 0.005)
    return <span>{pct > 0 ? "略高" : "略低"}</span>;
  return <Change value={pct} />;
}

function State({ m, e, j }: { m: PriceMember; e: Divergence; j: number }) {
  const { label, tone } = priceState(m, e, j);
  return <span className={"tag " + tone}>{label}</span>;
}

function MemberButton({
  m,
  date,
  e,
  group: d,
  points,
  inspect,
  quotes,
}: Props & { m: PriceMember; date: string }) {
  function read() {
    const end = points.at(-1)!,
      i = points.findIndex((p) => p.date === e.date);
    const prices = [
      m.base_price,
      m.price,
      ...e.checks.map((_, j) => priceState(m, e, j).price),
    ];
    const prior = prices.at(-2),
      last = prices.at(-1);
    const cards = (
      <div className="dd-cards">
        {prices.map((v, j) => {
          const p = points[i - 1 + j];
          return (
            <div key={p.date}>
              <small className="meta">
                {p.date} {stageLabel(p.slot)}
                {j === 0
                  ? " · 基准"
                  : j === 1
                    ? p.slot === "close"
                      ? " · 分歧"
                      : " · 暂跌"
                    : ""}
              </small>
              <div className="wrap">
                {v != null ? (
                  <>
                    <b>{num(v)} 元</b>
                    {j > 0 && (
                      <span>
                        较基准 <Delta price={v} base={m.base_price} />
                      </span>
                    )}
                  </>
                ) : null}
                {j >= 2 && <State m={m} e={e} j={j - 2} />}
              </div>
            </div>
          );
        })}
      </div>
    );
    inspect({
      at: end,
      stock: m,
      asReplay: true,
      closeDetail: !!quotes?.[m.instrument_id],
      returnLabel: "返回分歧跟踪",
      facts: [
        ["原分支", m.branch],
        ["原高度", height(m.height)],
        ["逐日价格", cards],
        [
          "本档涨跌",
          prior != null && last != null ? (
            <span>
              较 {points.at(-2)!.date} 前收 <Delta price={last} base={prior} />
            </span>
          ) : (
            "前收或本档报价待核"
          ),
        ],
      ],
      explanation:
        "收复按未复权价格和 " +
        d.base_date +
        " 收盘价比较，恰好回到基准也算。个股回放的本档涨跌幅相对上一收盘。价格缺档后不跨日接回。",
    });
  }
  return (
    <ThemeStock stock={m} at={points.find((p) => p.date === date)}>
      <button
        type="button"
        className="link ink"
        onClick={read}
        title={m.instrument_id + " · 原股价格"}
        aria-label={"核对 " + m.name + " · " + e.date + " 下跌组"}
      >
        {m.name}
        <ArrowUpRight size={12} />
      </button>
    </ThemeStock>
  );
}

export function DrawdownStart(
  props: Props & { prev: HistoryDay; live: boolean },
) {
  const { e, group: d, prev, live } = props;
  const m = d.members?.[0],
    verb = live ? "暂跌" : "下跌";
  const other = d.valid - d.high_valid;
  return (
    <div className="dd-first" data-dd={e.date}>
      <div className="wrap">
        <b>{short(d.base_date)} 原封板股</b>
        <span>{prev.sealed} 只</span>
        {d.valid ? (
          <span className="tag ec-down">
            {d.down} / {d.valid} 只{verb}
          </span>
        ) : (
          "未取得可比价"
        )}
        {d.valid < prev.sealed && (
          <span className="tag amber">{prev.sealed - d.valid} 只报价待核</span>
        )}
      </div>
      <div className="wrap">
        <span>
          原高标{" "}
          {d.high_valid
            ? d.high_down + " / " + d.high_valid + " 只" + verb
            : "报价待核"}
        </span>
        {d.high_valid < prev.top_count && (
          <span className="warn">
            其中 {prev.top_count - d.high_valid} 只待核
          </span>
        )}
        {prev.sealed > prev.top_count && (
          <span>
            其余原股{" "}
            {other
              ? d.down - d.high_down + " / " + other + " 只" + verb
              : "报价待核"}
          </span>
        )}
      </div>
      <Meter total={d.valid} n={d.down} initial />
      {m && (
        <div className="wrap">
          <small className="meta">固定样例</small>
          <MemberButton m={m} {...props} date={e.date} />
          <span>
            {m.branch} · {height(m.height)}
          </span>
          <span>
            {num(m.base_price)} → {num(m.price)} 元
          </span>
          <Delta price={m.price} base={m.base_price} />
        </div>
      )}
      {live && <p className="meta">只看当档暂跌股，收盘重新核定名单。</p>}
    </div>
  );
}

export function RepairFollow(
  props: Props & { j: number; prev: HistoryDay; now: HistoryDay },
) {
  const { e, group: d, j, prev, now, points } = props;
  const c = e.checks[j],
    r = c.repair!,
    prior = e.checks[j - 1]?.repair,
    live = c.state === "pending";
  const m = d.members?.[0],
    price = m && priceState(m, e, j).price;
  const gap = prior ? prior.back - r.held! - r.lost! : 0;
  return (
    <div className="dd-follow" data-dd-check={c.date}>
      <div className="meta">
        {boardVerdict(e, j, prev, now)}
        {r.other !== null && (
          <>
            {" "}
            · {now.sealed} 只{live ? "暂封" : "封板"}
            {now.highest > 0 && " · 最高 " + height(now.highest)} · 最高层外
            {live ? "暂封" : "晋级"} {r.other} 只
          </>
        )}
      </div>
      {d.down > 0 && (
        <>
          <div className="wrap">
            <b>{short(e.date)} 下跌组</b>
            {r.valid ? (
              <span className={"tag " + (r.back ? "ec-up" : "")}>
                {live ? "暂时收复" : "收复"} {r.back} / {r.valid} 只
              </span>
            ) : (
              "价格待核"
            )}
            {r.valid > 0 && <span>上涨未收复 {r.up_below} 只</span>}
            {r.valid < d.down && (
              <span className="tag amber">
                另 {d.down - r.valid} 只价格待核
              </span>
            )}
          </div>
          <Meter total={r.valid} n={r.back} below={r.up_below} />
          {prior && (
            <div className="wrap">
              <small className="meta">
                {live ? stamp(points.at(-1)!) + " 暂看" : "两次收盘"}
              </small>
              <span>上次收复 {prior.back} 只</span>
              {prior.back > 0 && (
                <>
                  <span>守住 {r.held}</span>
                  <span>再失 {r.lost}</span>
                </>
              )}
              {gap > 0 && (
                <span className="tag amber">上次收复中 {gap} 只待核</span>
              )}
              {r.valid > 0 && <span>本次才收复 {r.back - r.held!}</span>}
            </div>
          )}
          {m && (
            <div className="wrap">
              <small className="meta">固定样例</small>
              <MemberButton m={m} {...props} date={c.date} />
              <State m={m} e={e} j={j} />
              {price != null && (
                <>
                  <span>{num(price)} 元</span>
                  <span>
                    较 {short(d.base_date)}{" "}
                    <Delta price={price} base={m.base_price} />
                  </span>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function PriceRoster(props: Props & { live: boolean }) {
  const { e, group: d, live, points } = props;
  if (!d.down) return null;
  if (!d.members)
    return <p className="meta">该档仅附汇总，未提供完整下跌名单。</p>;
  const last = e.checks.at(-1),
    r = last?.repair;
  const sole =
    r?.back === 1 &&
    d.members.find((m) => (r.prices?.[m.instrument_id] ?? 0) >= m.base_price);
  const start = points.findIndex((p) => p.date === e.date);
  const headers = [
    short(d.base_date) + " 基准",
    short(e.date) + (live ? " " + stageLabel(points[start].slot) : " 分歧"),
    ...e.checks.map((_, j) => stamp(points[start + j + 1])),
  ];
  const field = (label: string, content: ReactNode) => (
    <>
      <small className="dd-mobile meta" aria-hidden>
        {label}
      </small>
      {content}
    </>
  );
  return (
    <details className="dd-roster">
      <summary>
        <b>
          核对 {d.down} 只{live ? "暂跌" : "下跌"}股
        </b>
        {sole &&
          "　" +
            (last?.state === "pending" ? "暂时收复" : "收复") +
            " · " +
            sole.name}
      </summary>
      <p className="meta">
        未复权价格（元）。默认按原板高、分歧日跌幅、代码排列。点击股票核对逐日价格和同档回放。
      </p>
      <DataRows
        caption={e.date + " 下跌股逐日价格，单位元"}
        classes="dd-table table-pinned"
        size={64}
        rows={d.members}
        rowKey={(m) => m.instrument_id}
        heads={["股票", "原分支", "原高度", ...headers]}
        sortBy={[
          (m) => m.name,
          (m) => m.branch,
          (m) => m.height,
          (m) => m.base_price,
          (m) => m.price,
          ...e.checks.map(
            (_, j) => (m: PriceMember) => priceState(m, e, j).price,
          ),
        ]}
        cells={(m) => [
          <div className="dd-ticker">
            <MemberButton m={m} {...props} date={last?.date ?? e.date} />
            <small className="mono">{m.instrument_id}</small>
          </div>,
          field("原分支", m.branch),
          field("原高度", height(m.height)),
          field(headers[0], num(m.base_price)),
          field(
            headers[1],
            <div className="dd-price">
              {num(m.price)}
              <Delta price={m.price} base={m.base_price} />
            </div>,
          ),
          ...e.checks.map((c, j) =>
            field(
              headers[j + 2],
              <div key={c.date} className="dd-price">
                {num(priceState(m, e, j).price)}
                <State m={m} e={e} j={j} />
              </div>,
            ),
          ),
        ]}
      />
    </details>
  );
}
