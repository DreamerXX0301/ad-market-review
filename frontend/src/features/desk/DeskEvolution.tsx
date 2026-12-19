/** 36-history: a separate date cursor for each saved five-session window. */
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  CalendarDays,
  ArrowUpRight,
  ChevronRight,
  Layers,
  Scale,
  TriangleAlert,
} from "lucide-react";
import { Modal } from "../../components/UI";
import DeskArchive, { useArchiveMenu } from "./DeskArchive";
import { readThemeTarget, setLinkedTheme } from "../market/reviewNavigation";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import type { Review } from "../market/MainlineReview";
import type { CloseStocks } from "../market/ReviewStock";
import { boundThemes, type ThemeData } from "../market/ReviewThemes";
import {
  useThemeHistory,
  type History,
  type HistoryDay,
  type HistoryItem,
  type Member,
} from "../market/themeHistoryData";
import { stageLabel } from "./navigation";
import { DeskSessionContext } from "./DeskSession";
import {
  boundDesk,
  boundReview,
  closePath,
  deskPath,
  type Desk,
} from "./deskData";
import { DataRows, DialogFoot, Fold, Note } from "./Prototype";
import DeskHistoryStock, {
  Feedback,
  height,
  stamp,
  time,
  type Proof,
} from "./DeskHistoryStock";
import DeskLinkage, { type TrackControls } from "./DeskLinkage";
import { boundLinkage } from "../market/themeRoleData";
import DeskPayoff from "./DeskPayoff";
import DeskRenewal from "./DeskRenewal";
import { DayDirectory, type DayMenu } from "./DeskDayWindow";
import {
  dayPayoff,
  dayRenewal,
  frameFor,
  identifiedThemes,
  matchingClose,
  originalClose,
  verifiedPoint,
  verifiedSequence,
  type DayPanel,
  type DayRequest,
  type InspectWindow,
} from "./dayWindowData";
import { DeskComparison, DeskShift } from "./DeskShifts";
import ThemeStock from "./DeskThemeStock";
import "./DeskHistory.css";

const outcome = {
  held: "守住首位且有晋级",
  lost: "未守住领先条件",
  no_promotion: "仍居首，未见晋级",
  pending: "等收盘再核对",
  unknown: "证据不足，暂不判定",
};
const total = (d: HistoryDay) =>
  d.partial
    ? d.sealed
      ? "≥ " + integer(d.sealed)
      : "待核"
    : integer(d.sealed);
const highest = (d: HistoryDay) =>
  d.highest
    ? (d.partial ? "≥ " : "") + height(d.highest)
    : d.partial
      ? "待核"
      : "未封";
const leader = (d: HistoryDay) =>
  d.partial
    ? "仅样本"
    : !d.sealed
      ? "未封"
      : d.branches[0]?.sealed === d.branches[1]?.sealed
        ? "并列"
        : d.branches[0]?.name || "待核";
const share = (pct?: number) =>
  Number.isFinite(pct) ? num(pct, 1) + "%" : "—";
export function turnoverCheck(d: HistoryDay, live: boolean) {
  const [lead, next] = d.branches;
  if (
    live ||
    d.partial ||
    !lead ||
    lead.prior == null ||
    !lead.sealed ||
    lead.sealed === next?.sealed
  )
    return null;
  const shift = d.status === "分支换位";
  if (!d.sample || lead.pct == null || lead.prior_pct == null)
    return shift
      ? { label: "两次收盘成交占比不可比，只按封板家数核对换位。" }
      : null;
  const start = Number(lead.prior_pct.toFixed(1)),
    end = Number(lead.pct.toFixed(1)),
    counter = (lead.sealed - lead.prior) * (end - start) < 0;
  if (!counter && !shift) return null;
  const old = shift
    ? d.branches.reduce((best, v) =>
        (v.prior || 0) > (best.prior || 0) ? v : best,
      )
    : null;
  const both =
    old?.pct != null &&
    old.prior_pct != null &&
    Number(old.pct.toFixed(1)) < Number(old.prior_pct.toFixed(1)) &&
    end > start;
  const label = counter
    ? lead.sealed > lead.prior
      ? "封板增，成交占比降"
      : "封板减，成交占比升"
    : both
      ? "成交占比与换位同向"
      : "成交占比未同步换位";
  return {
    label,
    counter,
    name: lead.name,
    text:
      lead.prior +
      " → " +
      lead.sealed +
      " 只　·　" +
      share(start) +
      " → " +
      share(end),
    basis:
      d.sample.basis + " " + integer(d.sample.members) + " 只 · 两次收盘同口径",
  };
}
function Levels({ d }: { d?: HistoryDay }) {
  return (
    <div className="branch-key">
      {["首板", "二板", "三板及以上"].map((label, j) => (
        <span key={j}>
          {label}
          {d ? " " + [d.first, d.second, d.high][j] : ""}
        </span>
      ))}
    </div>
  );
}
type WindowProps = {
  initialPanel?: DayPanel;
  batch?: string;
  prior?: InspectWindow["prior"];
  item: HistoryItem;
  history: History;
  quotes?: CloseStocks;
  change: (key: string) => void;
  branches?: (key: string) => void;
  previousOnly?: boolean;
};
export function EvidenceWindow({
  item,
  history: h,
  change,
  quotes,
  branches,
  initialPanel,
  batch,
  prior,
  previousOnly,
}: WindowProps) {
  const last = item.days.length - 1;
  const [i, select] = useState(last);
  const [proof, inspect] = useState<Proof>();
  const fold = useRef<HTMLDetailsElement>(null);
  const tracks = useRef<TrackControls>(null);
  const at = h.points[i],
    live = at.slot !== "close",
    old = i !== last;
  const d = item.days[i],
    prev = item.days[i - 1],
    r = d.recheck,
    rest = d.without_high;
  const payoff = old ? null : dayPayoff(item, h.points);
  const renewal = old ? null : dayRenewal(item, h.points);
  const linkage = old ? null : boundLinkage(item, h.points);
  const matches = !prior || originalClose(payoff, h.points, prior);
  const peak = Math.max(1, ...item.days.map((a) => a.sealed));
  const metric = turnoverCheck(d, live);
  const promotion = live ? "暂晋级" : "晋级";
  const hint =
    d.promoted != null
      ? "同支" + promotion + " " + d.promoted + " 只"
      : d.promotion_min != null
        ? "同支" + promotion + "至少 " + d.promotion_min + " 只"
        : i
          ? "晋级待核"
          : "窗口起点";
  function showFold() {
    const node = fold.current;
    if (node) {
      node.open = true;
      node.scrollIntoView({ block: "start" });
      node.querySelector("summary")?.focus({ preventScroll: true });
    }
  }
  function read(s: Member) {
    // An anonymous example can still explain its own row, never a different
    // anonymous stock's reason or quotation.
    const matchesStock = (m?: Member | null) =>
      m === s ||
      (!!s.instrument_id.trim() && m?.instrument_id === s.instrument_id);
    const anchor = !old ? item.anchors.find(matchesStock) : null;
    const cell = [...d.leaders, ...d.promotions, d.example].find(matchesStock);
    const facts: NonNullable<Proof["facts"]> = [];
    if (anchor) facts.push(["本档记录", anchor.note]);
    if (d.example && matchesStock(d.example))
      facts.push(["原档原因", d.example.reason]);
    inspect({
      at,
      stock: s,
      cell,
      prior: anchor || undefined,
      quote: anchor?.quote,
      facts,
      explanation: anchor
        ? "昨收分支和高度按前一交易日核对。本档反馈只取该档留存。"
        : "仅附所选档位的封板与分支证据，没有独立涨幅原件。",
      returnLabel: "返回跨日演变",
    });
  }
  const name = (s: Member) => (
    <ThemeStock key={s.instrument_id} stock={s} at={at}>
      <button
        type="button"
        className="link ink"
        title={s.instrument_id + " · 查看" + stamp(at) + "证据"}
        onClick={() => read(s)}
      >
        {s.name}
        <ArrowUpRight size={13} />
      </button>
    </ThemeStock>
  );
  const examples = (
    label: string,
    items: Member[],
    count?: number | null,
    minimum?: number | null,
  ) =>
    items.length ? (
      <div className="ev-examples">
        <div className="spread">
          <b>{label}</b>
          <small className="meta">
            {count != null
              ? items.length + " / " + integer(count) + " 只样例"
              : (minimum != null ? "至少 " + integer(minimum) + " 只 · " : "") +
                "列出 " +
                items.length +
                " 只"}
          </small>
        </div>
        <div className="elastic">
          {items.map((m) => (
            <div className="ev-example" key={m.instrument_id}>
              {name(m)}
              <span className="sub">
                {m.branch} · {height(m.height)}
              </span>
            </div>
          ))}
        </div>
      </div>
    ) : null;
  return (
    <>
      <div className="spread">
        <div className="wrap">
          <h2>{item.name}</h2>
          {h.followups?.includes(item) ? (
            <span className="tag amber">落榜复核</span>
          ) : previousOnly ? (
            <span className="tag amber">昨收追踪</span>
          ) : null}
        </div>
        <Levels />
      </div>
      <div className="ev-pair">
        <div>
          <section
            className="ev-bars"
            style={{ "--days": item.days.length } as CSSProperties}
            aria-label="选择核对日期"
          >
            <div className="ev-bar-keys meta">
              <span>交易日</span>
              <span>封板数</span>
              <span />
              <span>最高板</span>
              <span>领先分支</span>
            </div>
            {item.days.map((v, j) => {
              const p = h.points[j];
              return (
                <button
                  type="button"
                  className={"ev-day" + (j === i ? " ev-here" : "")}
                  key={p.date}
                  aria-pressed={j === i}
                  title={p.date + " · " + stageLabel(p.slot) + "　" + v.status}
                  onClick={() => select(j)}
                >
                  <span>
                    {p.date.slice(5)}
                    <small>{stageLabel(p.slot)}</small>
                  </span>
                  <strong>{total(v)}</strong>
                  <span className="ev-column" aria-hidden="true">
                    <span
                      className="ev-height"
                      style={{ height: (100 * v.sealed) / peak + "%" }}
                    >
                      {[v.first, v.second, v.high].map((n, k) => (
                        <i key={k} style={{ flex: n }} />
                      ))}
                    </span>
                  </span>
                  <b>{highest(v)}</b>
                  <span>{leader(v)}</span>
                </button>
              );
            })}
          </section>
          <p className="meta mt8">点击日期核对该日证据，页面观察日保持不变。</p>
        </div>
        <div className="ev-summary" aria-live="polite">
          <div className="spread">
            <span className="meta">
              {stamp(at)} · {time(at)} 可知
            </span>
            {old ? (
              <button className="link" onClick={() => select(last)}>
                回到 {stamp(h.points[last])}
              </button>
            ) : (
              <span className="tag">{live ? "盘中暂封" : "正式收盘"}</span>
            )}
          </div>
          <div className="spread">
            <h3>{d.status}</h3>
            <b>{hint}</b>
          </div>
          <p>{d.detail}</p>
          {metric &&
            (metric.name ? (
              <div className={"ev-mix" + (metric.counter ? " counter" : "")}>
                <b>
                  {metric.counter ? (
                    <TriangleAlert size={15} />
                  ) : (
                    <Scale size={15} />
                  )}{" "}
                  {metric.name}　{metric.label}
                </b>
                <span>{metric.text}</span>
                <small>{metric.basis}</small>
              </div>
            ) : (
              <Note>{metric.label}</Note>
            ))}
          {r && (
            <div className="ev-prior">
              <small>{r.date.slice(5)} 换位复核</small>
              <b>
                {r.branch}　{outcome[r.state]}
              </b>
              {r.promoted != null && " · " + r.promoted + " 只同支晋级"}
            </div>
          )}
          {d.promotion_min != null && (
            <span className="sub">
              归因或板高不完整。这里仅计已核正例，不能据此认定整个分支延续。
            </span>
          )}
          {d.sensitivity && (
            <Note warm>{d.sensitivity} 仅按当日简称复核，不改变原榜。</Note>
          )}
          {d.partial && (
            <span className="sub">只列已知归因，数量保留下限。</span>
          )}
          <div className="ev-inline">
            <Levels d={d} />
            {d.leaders.length > 0 && (
              <div className="wrap sub">
                <span>{live ? "暂封" : "已核"}最高</span>
                {d.leaders.map(name)}
                {d.top_count > d.leaders.length && "等 " + d.top_count + " 只"}
              </div>
            )}
            <button type="button" className="link" onClick={showFold}>
              核对分支、晋级和原因
            </button>
          </div>
        </div>
      </div>
      {!old && (
        <>
          {!matches ? (
            <Note warm>
              {item.name} · 这档没有可复核的 {prior?.date}{" "}
              收盘原名单。需同时核对相邻收盘、快照和原股分母。
            </Note>
          ) : payoff ? (
            <DeskPayoff
              data={payoff}
              item={item}
              points={h.points}
              quotes={quotes}
              inspect={inspect}
              reveal={initialPanel === "payoff"}
            />
          ) : (
            initialPanel === "payoff" && (
              <Note warm>
                {item.name} · 该档未留存可核的盈亏反馈，其他证据仍可查。
              </Note>
            )
          )}
          {renewal ? (
            <DeskRenewal
              data={renewal}
              item={item}
              points={h.points}
              quotes={quotes}
              inspect={inspect}
              reveal={initialPanel === "renewal"}
              batch={batch}
              onTracks={
                linkage?.tracks?.length
                  ? (button) => tracks.current?.compare(button)
                  : undefined
              }
            />
          ) : (
            initialPanel === "renewal" && (
              <Note warm>
                {item.name} · 该档没有可核的
                {batch ? " " + batch + " 首板批次" : "新老接力记录"}
                ，其他证据仍可查。
              </Note>
            )
          )}
          <DeskLinkage
            ref={tracks}
            data={linkage}
            item={item}
            points={h.points}
            quotes={quotes}
            inspect={inspect}
          />
          <DeskShift
            item={item}
            history={h}
            inspect={inspect}
            reveal={initialPanel === "transition"}
            quotes={quotes}
          />
          {(item.anchor_count > 0 || rest) && (
            <section className="ev-past">
              <div className="spread">
                <h3>昨收最高板 · 本档反馈</h3>
                <span className="meta">
                  昨收至少二板 · 展示 {item.anchors.length} /{" "}
                  {item.anchor_count} 只
                </span>
              </div>
              {item.anchors.map((a) => (
                <div className="ev-anchor" key={a.instrument_id}>
                  <div className="wrap">
                    {name(a)}
                    <span className="meta">
                      {a.branch} · 昨 {height(a.height)}
                    </span>
                  </div>
                  <div className="wrap">
                    <span className="tag">{a.note}</span>
                    <Feedback q={a.quote} at={at} />
                  </div>
                </div>
              ))}
              {rest ? (
                <div className="ev-without">
                  <b>排除昨日全部 {rest.excluded} 只最高板</b>
                  <div className="wrap">
                    <span>
                      余下{live ? "暂封" : "封板"} <b>{rest.sealed}</b> 只
                    </span>
                    <span>
                      {promotion} <b>{rest.promoted}</b> 只
                    </span>
                    <span>
                      最高{" "}
                      <b>{rest.highest ? height(rest.highest) : "无封板"}</b>
                    </span>
                  </div>
                </div>
              ) : (
                <Note>
                  剔除昨日最高板后的同口径比较待核。不能直接从今日封板数量扣减昨日人数。
                </Note>
              )}
            </section>
          )}
        </>
      )}
      <details key={at.snapshot_id} ref={fold} className="sheetfold ev-fold">
        <summary>
          <span>分支证据 · {stamp(at)}</span>
          <span className="row meta">
            结构、成交、晋级和原因
            <ChevronRight size={15} aria-hidden />
          </span>
        </summary>
        <div className="inside">
          <div className="theme-evidence">
            <div className="spread">
              <Levels d={d} />
              {prev && d.first_promoted != null && prev.first > 0 && (
                <span className="meta">
                  昨首板{promotion} {d.first_promoted} / {prev.first} 只
                </span>
              )}
            </div>
            <div className="ev-branch-table">
              {d.branches.length ? (
                <DataRows
                  sortBy={[
                    (b) => b.name,
                    (b) => b.prior,
                    (b) => b.sealed,
                    (b) => b.promoted,
                    (b) => b.prior_pct,
                    (b) => b.pct,
                  ]}
                  caption="本题材各分支已核封板"
                  heads={[
                    "分支",
                    "前收封板",
                    live ? "本档暂封" : "当日封板",
                    live ? "暂晋级" : "同支晋级",
                    ...(d.sample ? ["前收成交占比", "本收成交占比"] : []),
                  ]}
                  rows={d.branches}
                  rowKey={(b) => b.name}
                  cells={(b) => [
                    b.name,
                    integer(b.prior),
                    integer(b.sealed),
                    integer(b.promoted),
                    ...(d.sample ? [share(b.prior_pct), share(b.pct)] : []),
                  ]}
                />
              ) : (
                <Note>该日未附可展示的分支封板证据。</Note>
              )}
            </div>
            <p className="sub">
              {d.sample
                ? d.sample.basis +
                  " " +
                  integer(d.sample.members) +
                  " 只为分母。金额占比只在这两个可比收盘之间比较。"
                : live
                  ? "盘中累计成交额与昨日全日金额不作对比。"
                  : "未获得可比成交额分母。"}{" "}
              不同题材不能相加。
              {d.branches.some((b) => b.prior == null || b.promoted == null) &&
                "表中“—”表示没有可比值，不代表 0 只。"}
              {d.promotion_min != null && "仅列已核晋级正例，完整晋级数待核。"}
            </p>
            {examples("最高板样例", d.leaders, d.top_count)}
            {examples(
              (d.promotion_min != null ? "已核正例 · " : "") +
                "同支" +
                promotion,
              d.promotions,
              d.promoted,
              d.promotion_min,
            )}
            {d.example && (
              <div className="ev-sample">
                <span className="sub">领先分支 · 原因样例</span>
                <div className="wrap">
                  {name(d.example)}
                  <span className="tag">{height(d.example.height)}</span>
                  {d.example.branch}
                </div>
                <div className="sub">{d.example.reason}</div>
              </div>
            )}
            <Note>
              只有同一证券、明确同一分支、相邻交易日多一板计为晋级。归因变化或高度不连贯时只保留证据。最多列三只样例。
            </Note>
          </div>
        </div>
      </details>
      {!old && (
        <>
          <DeskComparison history={h} change={change} />
          {branches && (
            <div className="spread">
              <button className="link" onClick={() => branches(item.key)}>
                查看本档分支与名单变化
              </button>
              <small className="meta">
                {at.date} · {stageLabel(at.slot)}　锁定原档
              </small>
            </div>
          )}
        </>
      )}
      {proof && (
        <DeskHistoryStock
          proof={proof}
          title={item.name}
          back={() => inspect(undefined)}
        />
      )}
    </>
  );
}
function Rules() {
  return (
    <Fold title="换位与延续怎样判定" meta="门槛与反例">
      <div className="theme-evidence">
        {[
          [
            "分支换位",
            "相邻两档各自有唯一且至少两只封板的领先分支。原领先支减少、新领先支增加，且归因与板数可比。双增、双减、并列和归因变化另列。",
          ],
          [
            "复核昨天的换位",
            "次日收盘仍单独领先、至少两只封板且同支有人晋级才算守住。新换位与昨日未守住可以同时出现。盘中等收盘。",
          ],
          [
            "分支与题材分别核验",
            "题材接力还需整组至少三只封板、最高至少三板，大消费另查其他分支的支持。简称敏感时不升级。只核对本题材，不据此判断带动关系。",
          ],
          [
            "排除昨日最高板",
            "先排除昨日全部并列最高板的代码，再按当日封板、同支晋级与最高板核验。不能用今日家数直接减昨日人数。",
          ],
          [
            "个股联动",
            "只按已核留档顺序区分早晚，同档不排先后。后见、晋级和板高都不能证明资金走向或因果关系。",
          ],
        ].map(([title, body]) => (
          <div key={title} className="ev-rule">
            <b>
              <Layers size={15} aria-hidden /> {title}
            </b>
            <p className="sub">{body}</p>
          </div>
        ))}
      </div>
    </Fold>
  );
}
type Props = {
  linked?: boolean;
  initialPanel?: "renewal" | "transition";
  data?: ThemeData | null;
  initialTheme?: string;
  quotes?: CloseStocks;
  branches?: (key: string) => void;
  alternatives?: ReactNode;
};
type Visit = (target: DayRequest) => void;
type HistoryProps = Omit<Props, "initialPanel"> &
  Pick<InspectWindow, "batch" | "prior"> & {
    data: ThemeData;
    independent?: boolean;
    initialPanel?: DayPanel;
    replace?: Visit;
    menu?: DayMenu;
  };
function HistoryView({
  data,
  initialTheme,
  initialPanel,
  linked,
  branches,
  quotes,
  alternatives,
  independent = false,
  batch,
  prior,
  replace,
  menu,
}: HistoryProps) {
  const session = useContext(DeskSessionContext);
  const [theme, setTheme] = useState(initialTheme);
  const [jump, show] = useState<DayRequest>();
  const [panel, locate] = useState(initialTheme ? initialPanel : undefined);
  const box = useRef<HTMLDivElement>(null);
  const { history: h, loading, reason, reload } = useThemeHistory(data);
  const point = data.point;
  function dismiss(value: DayPanel) {
    if (panel !== value) return;
    locate(undefined);
    if (!linked) return;
    const target = readThemeTarget(
      point.date,
      point.slot,
      window.location.hash,
    );
    if (target?.panel === value && target.key === theme)
      setLinkedTheme(point.date, point.slot, true, theme);
  }
  function visit(request: DayRequest) {
    // Switching frames replaces the independent view. The original batch remains
    // mounted underneath; a next-close audit always returns to its own caller.
    if (replace && !request.prior) replace(request);
    else show(request);
  }
  if (!h)
    return (
      <Note warm={!loading}>
        {point.date} {stageLabel(point.slot)} ·{" "}
        {loading ? "正在核对连续留档…" : reason || "跨日证据待核。"}
        {!loading && (
          <button className="link" type="button" onClick={reload}>
            重新读取
          </button>
        )}
        {alternatives}
      </Note>
    );
  if (!verifiedSequence(h.points, session?.dates ?? []))
    return (
      <Note warm>
        {point.date} {stageLabel(point.slot)}{" "}
        的相邻交易日、快照或可知时间未通过核对。
        <button type="button" className="link" onClick={reload}>
          重新读取
        </button>
      </Note>
    );
  const current = data.items
    .map((r) => h.items.find((t) => t.key === r.key))
    .filter((x): x is HistoryItem => !!x);
  const previous = h.items.filter(
    (t) => t.yesterday && !data.items.some((r) => r.key === t.key),
  );
  const followups = h.followups || [];
  const all = [...current, ...previous, ...followups];
  const selected = theme ? all.find((t) => t.key === theme) : all[0];
  const aside = selected && followups.includes(selected);
  function change(key: string) {
    if (linked) setLinkedTheme(point.date, point.slot, true, key);
    locate(undefined);
    setTheme(key);
    requestAnimationFrame(() => {
      const active = box.current?.querySelector<HTMLButtonElement>(
        '[aria-pressed="true"]',
      );
      active?.focus({ preventScroll: true });
      box.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function option(t: HistoryItem, tag?: string) {
    return (
      <button
        type="button"
        key={t.key}
        className={"pill" + (t === selected ? " on" : "")}
        aria-pressed={t === selected}
        onClick={() => change(t.key)}
      >
        {t.name}
        {tag && <span> {tag}</span>}
      </button>
    );
  }
  return (
    <>
      <div className="ev-topline spread">
        <div className="wrap">
          <span className={"tag " + (independent ? "amber" : "blue")}>
            {independent ? "独立回看 · 不改盘面日" : "当前原档"}
          </span>
          <strong>
            {point.date}　{stageLabel(point.slot)}
          </strong>
        </div>
        <span className="meta">
          连续 {h.points.length} 个交易日　·　
          {point.slot === "close" ? "均按收盘" : "末档暂封，等收盘核对"}
        </span>
      </div>
      <div ref={box} className="ev-options">
        <div className="elastic">
          <b>本档入选</b>
          {current.length ? current.map((t) => option(t)) : "空缺"}
        </div>
        {previous.length > 0 && (
          <div className="elastic">
            <b>昨收入选 · 本档未列</b>
            {previous.map((t) =>
              option(t, total(t.days.at(-2)!) + " → " + total(t.days.at(-1)!)),
            )}
          </div>
        )}
        {followups.length > 0 && (
          <div className="elastic">
            <b>落榜复核</b>
            {followups.map((t) =>
              option(t, t.transition?.events[0].date.slice(5) + " 分歧"),
            )}
          </div>
        )}
      </div>
      {data.state === "unknown" && (
        <Note warm>
          {data.reason || "本档依据待核。"}{" "}
          仅回看已核验的历史入选与落榜记录，不计为本档入选。
        </Note>
      )}
      {aside && (
        <Note>
          仅复核此前可见的分歧，保留后两个收盘。该题材不计入今天的入选名单。
        </Note>
      )}
      {reason && <Note warm>{reason} 保留已核连续片段。</Note>}
      {!selected && theme ? (
        <Note warm>
          本档没有这项题材。未匹配本档、昨收或落榜复核的已核名单，未改选其他题材。
          {prior && "无法复核 " + prior.date + " 收盘原名单。"}
          可从上方另行选择。
        </Note>
      ) : selected ? (
        <DayDirectory
          points={h.points}
          visit={visit}
          dismiss={dismiss}
          menu={menu}
        >
          <EvidenceWindow
            initialPanel={theme === initialTheme ? panel : undefined}
            key={selected.key + point.snapshot_id}
            item={selected}
            history={h}
            batch={theme === initialTheme ? batch : undefined}
            prior={theme === initialTheme ? prior : undefined}
            previousOnly={previous.includes(selected)}
            quotes={quotes}
            change={change}
            branches={current.includes(selected) ? branches : undefined}
          />
        </DayDirectory>
      ) : (
        <Note>这份原档没有可核对的题材。{alternatives}</Note>
      )}
      {jump && (
        <InspectDay
          request={jump}
          replace={show}
          back={() => show(undefined)}
        />
      )}
      <Rules />
    </>
  );
}
function Historical({ date }: { date: string }) {
  const meta = useApi<Desk>(deskPath(date, "000001.SH", "D"));
  const id = boundDesk(meta.data, date, "000001.SH", "D")?.review_snapshot_id;
  const review = useApi<Review>(closePath(date, id));
  const record = boundReview(review.data, date, id ?? null);
  const themes = record?.point
    ? boundThemes(record.themes, record.point)
    : null;
  if (!identifiedThemes(themes) || meta.error || review.error)
    return (
      <Note>
        {meta.error ||
          review.error ||
          (meta.loading || review.loading
            ? "正在核验 " + date + " 的收盘档…"
            : record?.reason || date + " 未留存匹配的收盘题材。")}
        {!!(meta.error || review.error) && (
          <button
            className="link"
            onClick={meta.error ? meta.reload : review.reload}
          >
            重新读取
          </button>
        )}
      </Note>
    );
  return (
    <HistoryView data={themes} quotes={record?.close_stocks} independent />
  );
}

function Archived({
  window: w,
  replace,
  menu,
}: {
  window: InspectWindow;
  replace?: Visit;
  menu?: DayMenu;
}) {
  const { date, slot, snapshot_id } = w.point;
  const close = slot === "close";
  const endpoint = !verifiedPoint(w.point)
    ? null
    : close
      ? closePath(date, snapshot_id)
      : "/market/intraday/mainline?" +
        new URLSearchParams({ date, slot, snapshot_id, view: "tracking" });
  const { data: r, error, reload, loading } = useApi<Row>(endpoint);
  if (!endpoint)
    return (
      <Note warm>
        {date} {stageLabel(slot)} · {w.point.reason || "快照或可知时间待核。"}{" "}
        未跳到其他时点。
      </Note>
    );
  const frame = frameFor(r, w.point);
  const themes = frame ? boundThemes(frame.themes, frame.point) : undefined;
  if (!identifiedThemes(themes) || error)
    return (
      <Note warm={!loading}>
        {date} {stageLabel(slot)} ·{" "}
        {error ||
          (loading || !r
            ? "正在核对原档…"
            : frame?.reason ||
              w.point.reason ||
              "本档题材原件或时点未核验，未跳到其他时点。")}{" "}
        {!loading && (
          <button className="link" onClick={reload}>
            重新读取
          </button>
        )}
      </Note>
    );
  return (
    <HistoryView
      data={themes}
      initialTheme={w.key}
      initialPanel={w.panel}
      batch={w.batch}
      prior={w.prior}
      replace={replace}
      menu={menu}
      quotes={close ? frame?.close_stocks : frame?.slot_stocks}
      independent
    />
  );
}

function InspectDay({
  request: r,
  replace,
  back,
}: {
  request: DayRequest;
  replace: Visit;
  back: () => void;
}) {
  const date = "point" in r ? r.point.date : r.date,
    slot = "point" in r ? r.point.slot : "close";
  const { menu, loading, error, reload } = useArchiveMenu(
    "point" in r ? null : date,
  );
  const w =
    "point" in r ? r : menu && !error ? matchingClose(menu.items, r) : null;
  return (
    <Modal
      title={"独立回看 · " + date + " " + stageLabel(slot)}
      onClose={back}
      wide
      escapeUnderStock
    >
      <div className="modal-body ui-view" data-ui-page="evolution">
        <div
          className="stack"
          key={JSON.stringify([
            date,
            slot,
            w?.point.snapshot_id,
            r.key,
            r.panel,
            r.batch,
          ])}
        >
          {w ? (
            <Archived window={w} replace={replace} menu={menu} />
          ) : (
            <Note warm={!loading}>
              {loading
                ? "正在核对 " + date + " 收盘留档…"
                : error ||
                  date + " 未找到身份相符的收盘留档。未跳到更晚的日期。"}
              {!loading && (
                <button type="button" className="link" onClick={reload}>
                  重新读取
                </button>
              )}
            </Note>
          )}
        </div>
        <DialogFoot
          close={back}
          label={r.prior ? "返回原首板批次" : "返回原档"}
        />
      </div>
    </Modal>
  );
}

export default function DeskEvolution(props: Props) {
  const data = identifiedThemes(props.data) ? props.data : null;
  const session = useContext(DeskSessionContext);
  const active = usePageActive();
  const [asOf, select] = useState("");
  const [menu, browse] = useState(false),
    [other, inspect] = useState<InspectWindow>();
  const [revision, reopen] = useState(0);
  const date = data?.point.date,
    slot = data?.point.slot;
  useEffect(() => {
    if (!active || !props.linked || !date || !slot) return;
    // The parent provides the validated target. Re-opening that same hash must
    // also reset an old column, stock dialog or independently inspected date.
    const follow = () => {
      if (!readThemeTarget(date, slot, window.location.hash)) return;
      select("");
      inspect(undefined);
      browse(false);
      reopen((n) => n + 1);
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [active, props.linked, date, slot]);
  const dates = data
    ? session?.dates
        .filter((d) => d < data.point.date)
        .sort()
        .reverse() || []
    : [];
  const independent = !!asOf || !!other;
  const day = other?.point.date || asOf || data?.point.date || "";
  const target = useRef<HTMLDivElement>(null);
  function restore() {
    select("");
    inspect(undefined);
  }
  return (
    <div className="ui-view" data-ui-page="evolution" ref={target}>
      <div className="stack">
        <div className="spread wrap">
          <button
            type="button"
            className="btn small"
            onClick={() => browse(true)}
          >
            <CalendarDays size={15} />
            按日期与档位查
          </button>
          {independent ? (
            <>
              <button type="button" className="btn small" onClick={restore}>
                回本档
              </button>
              <span className="meta">盘面日仍为 {data?.point.date}</span>
            </>
          ) : (
            <span className="meta">仅看原档，不改盘面日期</span>
          )}
        </div>
        <div hidden={independent}>
          <div className="stack">
            {data ? (
              <HistoryView
                key={JSON.stringify([
                  data.point.date,
                  data.point.slot,
                  data.point.snapshot_id,
                  props.initialTheme,
                  props.initialPanel,
                  revision,
                ])}
                {...props}
                data={data}
              />
            ) : (
              <Note>没有匹配的本档题材证据。{props.alternatives}</Note>
            )}
          </div>
        </div>
        {asOf && dates.includes(asOf) && <Historical date={asOf} key={asOf} />}
        {other && <Archived key={other.point.snapshot_id} window={other} />}
        {dates.length > 0 && !other && (
          <div className="wrap">
            <label className="row">
              <span className="meta">留档回看</span>
              <select
                aria-label="独立回看收盘留档"
                value={asOf}
                onChange={(e) => {
                  select(e.target.value);
                  target.current?.scrollIntoView({ block: "start" });
                }}
              >
                <option value="">当前原档</option>
                {dates.map((d) => (
                  <option value={d} key={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <small className="meta">
              只读已发布的历史收盘，保留当前盘面日期和时点。
            </small>
          </div>
        )}
        {menu && (
          <DeskArchive
            date={day}
            close={() => browse(false)}
            choose={(point) => {
              select("");
              inspect({ point });
              browse(false);
              target.current?.scrollIntoView({ block: "start" });
            }}
          />
        )}
      </div>
    </div>
  );
}
