import RelatedTags from "./RelatedTags";
import { BriefText } from "../market/IntradayBriefCard";
/** Noon layout and evidence paths of 07-replay / 21-time. */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Gauge, History, RefreshCw } from "lucide-react";
import { Modal, Loading, ErrorBox } from "../../components/UI";
import { useApi, type Row } from "../../lib/api";
import { amount, integer, compactQuantity, num } from "../../lib/format";
import IntradayMainline from "../market/IntradayMainline";
import { noonLines, noonRows } from "../market/noonPresentation";
import AuctionCopyText from "../market/AuctionCopyText";
import DeskObservation, { type DetailItem } from "./DeskObservation";
import { noonComparison, noonTimeline, visibleNoonCodes } from "./noonData";
import { pulseAt, sampleIndex } from "./pulseData";
import { stageHref } from "./navigation";
import { indexNames, finite } from "./deskData";
import {
  Change,
  DataRows,
  DialogFoot,
  Head,
  Metrics,
  Note,
  Paths,
  Seg,
} from "./Prototype";

const extraPanels = {
  previous: "昨日原复盘",
  close: "收盘核对明细",
  notes: "午评笔记",
  samples: "午间样本",
  more: "方向与成员",
  sources: "来源与缺口",
};
type Extra = keyof typeof extraPanels;
const tabs = [
  ["score", "评分依据"],
  ["prior", "昨日接力"],
  ["heightList", "今日梯队"],
  ["next", "午后观察"],
] as const;
const items: DetailItem[] = [
  ["score", "温度权重", <Gauge size={15} />],
  ["brief", "摘要与热榜"],
  ["previous", "昨日原复盘"],
  ["prior", "昨日接力"],
  ["heightList", "今日梯队"],
  ["themes", "题材与分支"],
  ["next", "午后观察"],
  ["review", "收盘核对", <History size={15} />],
];
type Props = {
  date: string;
  today: string;
  snapshot: Row;
  payload: Row;
  events: Row;
  gaps: string[];
  onStock?: (id: string) => void;
  chartDate?: string;
  panels: Record<Extra, ReactNode>;
  reload: () => void;
  error: string;
};
import { stockTopicSortKey } from "./useStockTopics";
type StockCell = {
  topic: (r: Row) => string | null;
  name: (r: Row) => ReactNode;
  related: (r: Row) => ReactNode;
};
const briefTabs = [
  ["summary", "本档摘要"],
  ["events", "涨跌停与炸板"],
  ["amount", "成交额"],
  ["hot", "小时热榜"],
  ["risks", "风险和缺口"],
] as const;
const eventPools = [
  ["limit_up", "涨停"],
  ["limit_down", "跌停"],
  ["limit_break", "炸板"],
] as const;

function NoonBrief({
  payload,
  events,
  gaps,
  asOf,
  stock,
  onPrevious,
}: {
  payload: Row;
  events: Row;
  gaps: string[];
  asOf: string;
  stock: StockCell;
  onPrevious: () => void;
}) {
  const [tab, setTab] = useState<(typeof briefTabs)[number][0]>("summary");
  const [poolKey, setPoolKey] =
    useState<(typeof eventPools)[number][0]>("limit_up");
  const pool = events[poolKey];
  const poolRows = noonRows(pool?.items);
  const limitDown = poolKey === "limit_down";
  const statsCount =
    events.statistics?.limit_up_stock_count ??
    events.statistics?.data?.limit_up_stock_count;
  const summary = payload.analysis;
  return (
    <>
      <Seg label="午评资料" items={briefTabs} value={tab} onChange={setTab} />
      <Note>午评采集截至 {asOf}。保留原档报价，正式收盘另行对照。</Note>
      {(tab === "summary" || tab === "events") && (
        <>
          <div className="card">
            <Metrics
              rows={[
                ...eventPools.map(([key, label]): [string, string, string] => [
                  label + "池",
                  integer(events[key]?.count),
                  events[key]?.state === "partial"
                    ? "已核验样本 · 部分覆盖"
                    : "已核验样本",
                ]),
                ["统计接口封板", integer(statsCount), "来源统计"],
              ]}
            />
          </div>
          <p className="sub">
            事件池和统计接口各自留存。来源范围或采样时点可能不同。
          </p>
        </>
      )}
      {tab === "summary" && (
        <>
          <BriefSection title="午评摘要" lines={noonLines(summary?.summary)} />
          <BriefSection
            title="观察事实"
            lines={noonLines(summary?.observations)}
          />
          <button type="button" className="btn" onClick={onPrevious}>
            查看昨日原复盘 <ArrowRight size={15} />
          </button>
        </>
      )}
      {tab === "events" && (
        <>
          <Seg
            label="午间事件"
            items={eventPools}
            value={poolKey}
            onChange={setPoolKey}
          />
          <p className="sub">
            已核验 {integer(pool?.count)} 只 · 来源声明{" "}
            {integer(pool?.declared_total)} 只。{pool?.scope}
          </p>
          <DataRows
            key={poolKey}
            sortBy={[
              (r) => r.name,
              (r) => r.latest_price,
              (r) => r.change_pct,
              (r) =>
                r.first_limit_time || (!limitDown ? r.limit_up_time : null),
              (r) => r.last_limit_time,
              (r) => r.open_times,
              (r) => r.seal_money,
              (r) => r.limit_up_reason,
            ]}
            sortRelated={stock.topic}
            align={{ 7: "left" }}
            caption="午间事件"
            rows={poolRows}
            rowKey={(r) => r.instrument_id}
            size={8}
            heads={[
              "证券",
              "午价",
              "午间涨跌",
              ...(limitDown ? ["首次跌停", "最近跌停"] : ["首封", "末封"]),
              "开板次数",
              "单次封单额",
              "来源原因",
            ]}
            related={stock.related}
            cells={(r) => [
              stock.name(r),
              num(r.latest_price),
              <Change value={r.change_pct} />,
              r.first_limit_time || (!limitDown ? r.limit_up_time : null),
              r.last_limit_time,
              integer(r.open_times),
              amount(r.seal_money),
              <div className="ui-wrap">{r.limit_up_reason || "—"}</div>,
            ]}
            empty={
              <Note warm={pool?.state !== "observed"}>
                {pool?.state === "observed" && pool.count === 0
                  ? "来源已确认本次为 0 只。"
                  : pool?.reason || "本次没有可核验的事件样本。"}
              </Note>
            }
          />
          {pool?.reason && poolRows.length > 0 && (
            <Note warm>{pool.reason}</Note>
          )}
        </>
      )}
      {tab === "amount" && (
        <>
          <DataRows
            sortBy={[
              (r) => r.name,
              (r) => r.latest_price,
              (r) => r.change_pct,
              (r) => r.amount,
            ]}
            sortRelated={stock.topic}
            caption="午间成交额"
            rows={noonRows(payload.summary?.top_amount)}
            rowKey={(r) => r.instrument_id}
            size={10}
            heads={["股票", "午价", "午间涨跌", "累计成交额"]}
            related={stock.related}
            cells={(r) => [
              stock.name(r),
              num(r.latest_price),
              <Change value={r.change_pct} />,
              amount(r.amount),
            ]}
          />
          <p className="sub">
            {payload.summary?.amount?.scope ||
              "按本次午间有价样本的累计成交额排序。"}
          </p>
        </>
      )}
      {tab === "hot" && <HotList payload={payload} stock={stock} />}
      {tab === "risks" && (
        <>
          <BriefSection title="采集提示" lines={noonLines(summary?.risks)} />
          <BriefSection title="本档缺口" lines={gaps} />
        </>
      )}
    </>
  );
}

function BriefSection({ title, lines }: { title: string; lines: string[] }) {
  return (
    <section className="card pad">
      <h3>{title}</h3>
      {lines.length ? (
        lines.map((line, index) => (
          <p key={index}>
            <BriefText text={line} />
          </p>
        ))
      ) : (
        <p className="sub">本档没有留存条目。</p>
      )}
    </section>
  );
}
function Ladder({ rows, stock }: { rows: Row[]; stock: StockCell }) {
  const [height, setHeight] = useState("all");
  const [codes, showCodes] = useState(false);
  const groups = [
    ...new Set(
      rows
        .map((r) => r.continue_day_cnt ?? r.board_count)
        .filter((n) => finite(n) && n > 0),
    ),
  ].sort((a, b) => b - a);
  const list =
    height === "all"
      ? rows
      : rows.filter(
          (r) => String(r.continue_day_cnt ?? r.board_count) === height,
        );
  const text = visibleNoonCodes(list);
  return (
    <>
      <div className="spread">
        <h3>今日梯队</h3>
        <button
          type="button"
          disabled={!text}
          className="btn small"
          onClick={() => showCodes(!codes)}
          aria-expanded={codes}
        >
          查看与复制代码
        </button>
      </div>
      <div className="wrap">
        <small className="meta">分组核对</small>
        {["all", ...groups.map(String)].map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={height === k}
            onClick={() => setHeight(k)}
            className={"pill" + (height === k ? " on" : "")}
          >
            {k === "all" ? "全部" : k === "1" ? "首板" : k + " 板"} ·{" "}
            {k === "all"
              ? rows.length
              : rows.filter(
                  (r) => String(r.continue_day_cnt ?? r.board_count) === k,
                ).length}{" "}
            只
          </button>
        ))}
      </div>
      {codes && (
        <div className="stack">
          <textarea
            readOnly
            rows={6}
            className="noon-ids"
            aria-label="待复制的六位股票代码"
            value={text}
          />
          {!!text && (
            <AuctionCopyText
              text={text}
              label="复制本组代码"
              visibleLabel="复制本组代码"
            />
          )}
        </div>
      )}
      <DataRows
        key={height}
        sortBy={[
          (r) => r.name,
          (r) => r.continue_day_cnt ?? r.board_count,
          (r) => r.latest_price,
          (r) => r.change_pct,
          (r) => r.limit_up_time,
          (r) => r.limit_up_reason,
        ]}
        sortRelated={stock.topic}
        align={{ 5: "left" }}
        caption="午间梯队"
        rows={list}
        rowKey={(r) => r.instrument_id}
        heads={["股票", "午间板高", "午间价", "涨跌幅", "封板时间", "留存原因"]}
        related={stock.related}
        cells={(r) => [
          stock.name(r),
          r.continue_day_text || integer(r.continue_day_cnt ?? r.board_count),
          num(r.latest_price),
          <Change value={r.change_pct} />,
          r.limit_up_time,
          <div className="ui-wrap">{r.limit_up_reason || "—"}</div>,
        ]}
      />
      <Note>按午间留档列示。午间暂封可能打开，收盘状态需另行核对。</Note>
    </>
  );
}
function NoonProof({
  kind,
  payload,
  workbench: w,
  stock,
}: {
  kind: string;
  payload: Row;
  workbench: Row;
  stock: StockCell;
}) {
  const temp = w?.temperature;
  if (kind === "score")
    return (
      <>
        <h3>
          午间温度 {num(temp?.score, 1)} / 100　
          <span className="tag amber">{temp?.label || "待核"}</span>
        </h3>
        <DataRows
          sortBy={[
            (r) => r.label,
            (r) => r.value,
            (r) => r.weight,
            (r) => r.contribution,
            (r) => r.evidence || r.reason,
          ]}
          align={{ 4: "left" }}
          caption="午间权重"
          heads={["分项", "分值", "权重", "贡献", "依据"]}
          rows={noonRows(temp?.components)}
          cells={(r) => [
            r.label,
            num(r.value, 1),
            finite(r.weight) ? r.weight + "%" : "—",
            num(r.contribution),
            <div className="ui-wrap">
              <BriefText text={r.evidence || r.reason || "—"} />
            </div>,
          ]}
          rowKey={(r) => r.key}
        />
        <Note>
          {temp?.reason || temp?.scope || "本档未留存可核验的温度分项。"}
        </Note>
      </>
    );
  if (kind === "prior") {
    const groups = noonRows(w?.previous_feedback?.groups);
    return groups.length ? (
      <>
        {groups.map((r, i) => (
          <details key={r.key} className="compact-details" open={i === 0}>
            <summary>
              {r.label}　{integer(r.count)} 只　平均{" "}
              <Change value={r.mean_pct} />
            </summary>
            <DataRows
              sortBy={[
                (r) => r.name,
                (r) => r.previous_board_count,
                (r) => r.previous_close,
                (r) => r.latest_price,
                (r) => r.change_pct,
                (r) => r.theme_text,
              ]}
              sortRelated={stock.topic}
              align={{ 5: "left" }}
              caption={r.label}
              rows={noonRows(r.items)}
              rowKey={(v) => v.instrument_id}
              heads={[
                "股票",
                "昨日板高",
                "昨收",
                "午间价",
                "涨跌幅",
                "昨日题材",
              ]}
              related={stock.related}
              cells={(v) => [
                stock.name(v),
                integer(v.previous_board_count),
                num(v.previous_close),
                num(v.latest_price),
                <Change value={v.change_pct} />,
                <div className="ui-wrap">{v.theme_text || "—"}</div>,
              ]}
            />
          </details>
        ))}
      </>
    ) : (
      <Note>
        {w?.previous_feedback?.reason || "本档没有可供核验的昨日接力名单。"}
      </Note>
    );
  }
  if (kind === "heightList")
    return <Ladder rows={noonRows(w?.today_ladder?.items)} stock={stock} />;
  const afternoon = noonRows(w?.afternoon);
  return afternoon.length ? (
    <>
      {afternoon.map((r, i) => (
        <details key={i} className="compact-details" open>
          <summary>{r.label}　核对条件</summary>
          <div>
            <BriefText text={r.evidence} />
          </div>
          <p className="sub">{r.condition}</p>
        </details>
      ))}
    </>
  ) : (
    <Note>
      {noonLines(payload.analysis?.afternoon).join(" ") ||
        "没有可用的午后观察条件。"}
    </Note>
  );
}

function HotList({
  payload,
  stock,
  short,
}: {
  payload: Row;
  stock: StockCell;
  short?: boolean;
}) {
  const rows = noonRows(payload.hot_stocks);
  return (
    <section className="card">
      <Head title="小时热榜">
        <span className="tag">午间快照</span>
      </Head>
      <DataRows
        rows={short ? rows.slice(0, 5) : rows}
        rowKey={(r, i) => r.instrument_id || r.thscode || String(i)}
        sortBy={[
          (r) => r.name,
          (r) => r.rank,
          (r) => r.rank_change,
          (r) => r.heat,
        ]}
        sortRelated={stock.topic}
        caption="小时热榜"
        size={10}
        heads={["股票", "排名", "名次变化", "热度"]}
        related={stock.related}
        cells={(r) => [
          stock.name(r),
          integer(r.rank),
          integer(r.rank_change),
          r.heat ?? "—",
        ]}
      />
      <p className="footnote">来源关注度样本，仅反映本档留存的排名。</p>
    </section>
  );
}

function CloseCheck({
  date,
  snapshot,
  open,
}: {
  date: string;
  snapshot: Row;
  open: () => void;
}) {
  const result = useApi<Row>(
    "/market/noon/close-review?date=" + encodeURIComponent(date),
  );
  const review = noonComparison(date, snapshot, result.data);
  const metrics = review?.summary?.metrics;
  return (
    <section className="card" data-desk-section="午间名单核对">
      <Head title="午间名单核对">
        <button type="button" className="link" onClick={open}>
          核对明细
          <ArrowRight size={15} />
        </button>
      </Head>
      {result.error ? (
        <ErrorBox message={result.error} retry={result.reload} />
      ) : result.loading ? (
        <Loading />
      ) : metrics ? (
        <div className="padx">
          <dl className="dl">
            {[
              ["kept", "暂封后收盘仍封"],
              ["opened", "暂封后收盘打开"],
              ["down_opened", "午间跌停后打开"],
              ["new_limit_up", "新增涨停"],
              ["new_limit_down", "新增跌停"],
            ].map(([key, label]) => (
              <div style={{ display: "contents" }} key={key}>
                <dt>{label}</dt>
                <dd>
                  {integer(metrics[key]?.count)} /{" "}
                  {integer(metrics[key]?.denominator)} 只
                </dd>
              </div>
            ))}
          </dl>
          <p className="footnote">
            {metrics.kept?.scope || "仅列可核验的同股范围。"}
          </p>
        </div>
      ) : (
        <Note warm>
          {result.data?.reason || "没有匹配本次午评原件的收盘核对结果。"}
        </Note>
      )}
    </section>
  );
}

export default function DeskNoon({
  date,
  today,
  snapshot,
  payload,
  events,
  gaps,
  onStock,
  chartDate,
  panels,
  reload,
  error,
}: Props) {
  const timeline = useApi<Row>(
    "/market/intraday?date=" + encodeURIComponent(date) + "&view=timeline",
  );
  const [panel, open] = useState("");
  const [briefPrevious, showBriefPrevious] = useState(false);
  const [mode, choose] = useState("capture");
  const [revision, refresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const samples = useMemo(
    () => noonTimeline(date, snapshot, timeline.data),
    [date, snapshot, timeline.data],
  );
  const sample = samples.get("noon");
  const noon = pulseAt(date, "noon", samples);
  const close = mode === "review" ? pulseAt(date, "close", samples) : null;
  const temp = snapshot.workbench?.temperature;
  const extra = (
    <>
      <dt>午间温度</dt>
      <dd>
        <button
          type="button"
          className="link ink"
          onClick={() => open("score")}
        >
          {num(temp?.score, 1)} · {temp?.label || "待核"}
        </button>
      </dd>
    </>
  );
  const tagData = (r: Row) => {
    const id = r.instrument_id || r.thscode;
    return r.industries?.length || r.topics?.length
      ? r
      : (snapshot.membership_context?.stock_classifications?.[id] ??
          payload.stock_classifications?.[id]);
  };
  const stock: StockCell = {
    topic: (r) => stockTopicSortKey(tagData(r), date),
    name: (r) => {
      const id = r.instrument_id || r.thscode;
      return (
        <button
          className="s-name"
          type="button"
          disabled={
            !onStock || !/^\d{6}\.(SH|SZ|BJ)$/.test(id || "") || !chartDate
          }
          onClick={() => onStock?.(id)}
        >
          <b>{r.name || id || "名称待核"}</b>
          <small>{id}</small>
        </button>
      );
    },
    related: (r) => {
      const tags = tagData(r);
      return <RelatedTags row={tags} date={date} scope="dated" compact />;
    },
  };
  const comparison =
    noon && close
      ? {
          header: (
            <div className="ui-view">
              <section className="card" data-desk-section="午间与收盘">
                <Head title="午间与收盘">
                  <a className="link" href={stageHref(date, "close")}>
                    收盘全貌
                    <ArrowRight size={14} />
                  </a>
                </Head>
                <DataRows
                  sortBy={[
                    (p) => (p === noon.market ? 0 : 1),
                    (p) => p.breadth?.valid,
                    (p) => p.breadth?.up,
                    (p) => p.breadth?.flat,
                    (p) => p.breadth?.down,
                    (p) =>
                      finite(p.breadth?.up) && p.breadth?.valid > 0
                        ? p.breadth.up / p.breadth.valid
                        : null,
                    (p) => p.turnover?.amount,
                    ...Object.keys(indexNames).map(
                      (id) => (p: Row) => sampleIndex(p, id)?.change_pct,
                    ),
                  ]}
                  caption="午间收盘核对"
                  heads={[
                    "档位",
                    "可比样本",
                    "上涨",
                    "平盘",
                    "下跌",
                    "上涨占比",
                    "成交额",
                    ...Object.values(indexNames),
                  ]}
                  rows={[noon.market, close.market]}
                  rowKey={(p) => (p === noon.market ? "noon" : "close")}
                  cells={(p) => {
                    const b = p.breadth || {};
                    return [
                      p === noon.market ? "午评" : "收盘",
                      integer(b.valid),
                      integer(b.up),
                      integer(b.flat),
                      integer(b.down),
                      finite(b.up) && b.valid > 0
                        ? num((b.up / b.valid) * 100) + "%"
                        : "—",
                      compactQuantity(p.turnover?.amount),
                      ...Object.keys(indexNames).map((id) => (
                        <Change value={sampleIndex(p, id)?.change_pct} />
                      )),
                    ];
                  }}
                />
                <div className="footnote">
                  两档可比样本可能不同。无法仅凭上涨家数差值推断多少只股票由跌转涨。下方名单核对按午间固定名单计算。
                </div>
              </section>
            </div>
          ),
          right: (
            <CloseCheck
              date={date}
              snapshot={snapshot}
              open={() => open("close")}
            />
          ),
          lower: <HotList payload={payload} stock={stock} short />,
        }
      : undefined;
  function compare() {
    open("");
    choose("review");
    heading.current
      ?.closest(".workspace-page")
      ?.scrollIntoView({ block: "start" });
  }
  function detail(key: string) {
    if (key === "review") {
      if (mode === "review") open("close");
      else compare();
      return;
    }
    open(key);
  }
  const isExtra = Object.hasOwn(panels, panel);
  function reloadAll() {
    reload();
    timeline.reload();
    refresh((v) => v + 1);
  }
  const highlights = (
    <section className="card desk-key-card" data-desk-section="午间板况">
      <Head title="午间板况">
        <button type="button" className="link" onClick={() => open("score")}>
          午间温度 {num(temp?.score, 1)} · {temp?.label || "待核"}
        </button>
      </Head>
      <div className="desk-key-list">
        {eventPools.map(([key, label]) => {
          const group = events[key],
            count = group?.count;
          const valid =
            Number.isSafeInteger(count) &&
            count >= 0 &&
            group.state !== "unknown" &&
            !(group.state === "partial" && count === 0);
          return (
            <div key={key}>
              <span>{label}池</span>
              <b>
                {valid
                  ? (group.state === "partial" ? "≥" : "") + integer(count)
                  : "—"}
              </b>
              <div>
                <small>
                  {noonRows(group?.items)
                    .slice(0, 3)
                    .map((r) => r.name || r.instrument_id)
                    .join("　") || "仅列本档可核验的留样"}
                </small>
              </div>
            </div>
          );
        })}
      </div>
      <div className="footnote spread">
        午间采样 · 与收盘分开核对
        <button type="button" className="link" onClick={() => open("prior")}>
          昨日接力
        </button>
      </div>
    </section>
  );
  const asOf = snapshot.collected_end_at?.slice(11, 19) || "时间待核";
  return (
    <div className="desk-pulse" data-ui-page="noon">
      <div className="ui-view">
        <div className="spread">
          <div className="row">
            <h2>午评快照</h2>
            <span className={"tag" + (mode === "review" ? " amber" : "")}>
              {mode === "review" ? "事后对照" : "截至 " + asOf}
            </span>
          </div>
          <Seg
            label="午评状态"
            items={[
              ["capture", "只看当时"],
              ["review", "对照收盘"],
            ]}
            value={mode}
            onChange={choose}
          />
        </div>
      </div>
      {error && <ErrorBox message={error} retry={reloadAll} />}
      {timeline.loading && !sample ? (
        <Loading />
      ) : !sample || (mode === "review" && !comparison) ? (
        <div className="ui-view">
          <div className="stack">
            <Note warm>
              {timeline.error ||
                (!sample
                  ? "分档回放缺少与午评原件匹配的时点，保留本次午间原始材料。"
                  : "未留存当日收盘快照，暂不能对照。")}
            </Note>
            <Paths
              label="午间证据"
              items={items.filter(([k]) => k !== "themes")}
              open={detail}
            />
            <HotList payload={payload} stock={stock} />
          </div>
        </div>
      ) : (
        <IntradayMainline
          date={date}
          today={today}
          slot="noon"
          snapshotId={snapshot.snapshot_id}
          refresh={revision}
          followLive={false}
          restDay={false}
          headingRef={heading}
          onStock={onStock}
          slotOptions={[]}
          onSlot={() => {}}
          renderDesk={(frame) => (
            <DeskObservation
              date={date}
              slot="noon"
              samples={samples}
              snapshot={sample}
              items={items}
              frame={frame}
              highlights={highlights}
              onStock={onStock}
              canClose={chartDate === date}
              extra={extra}
              comparison={comparison}
              detail={detail}
            />
          )}
        />
      )}
      <div className="ui-view">
        <div className="desk-admin-foot">
          <button
            className="link"
            type="button"
            onClick={() => open("sources")}
          >
            {snapshot.quality === "complete" ? "采集完成" : "部分数据可用"} ·
            来源与缺口
          </button>
          {(["samples", "more", "notes", "close"] as const).map((k) => (
            <button
              key={k}
              className="link"
              type="button"
              onClick={() => open(k)}
            >
              {extraPanels[k]}
            </button>
          ))}
          <button
            type="button"
            className="link"
            disabled={timeline.loading}
            onClick={reloadAll}
          >
            <RefreshCw size={14} />
            重新读取
          </button>
        </div>
      </div>
      {panel && (
        <Modal
          key={isExtra ? panel : "noon"}
          title={
            (isExtra
              ? extraPanels[panel as Extra]
              : panel === "brief"
                ? "摘要与热榜"
                : "午评") +
            " · " +
            date
          }
          onClose={() => open("")}
          wide
          escapeUnderStock
        >
          {isExtra ? (
            <div className="modal-body noon-workbench">
              <div className="noon-tab-stack">{panels[panel as Extra]}</div>
            </div>
          ) : (
            <div className="modal-body ui-view">
              <div className="stack">
                {panel === "brief" ? (
                  <>
                    <NoonBrief
                      payload={payload}
                      events={events}
                      gaps={gaps}
                      asOf={asOf}
                      stock={stock}
                      onPrevious={() => showBriefPrevious(true)}
                    />
                    {briefPrevious && (
                      <Modal
                        title={
                          "昨日原复盘 · " +
                          (payload.previous_review?.date || date)
                        }
                        onClose={() => showBriefPrevious(false)}
                        wide
                        escapeUnderStock
                      >
                        <div className="modal-body noon-workbench">
                          <div className="noon-tab-stack">
                            {panels.previous}
                          </div>
                          <DialogFoot
                            close={() => showBriefPrevious(false)}
                            label="返回摘要与热榜"
                          />
                        </div>
                      </Modal>
                    )}
                  </>
                ) : (
                  <>
                    <Seg
                      label="午评材料"
                      items={tabs}
                      value={panel}
                      onChange={open}
                    />
                    <NoonProof
                      kind={panel}
                      payload={payload}
                      workbench={snapshot.workbench}
                      stock={stock}
                    />
                  </>
                )}
                {chartDate && (
                  <p className="sub">
                    {chartDate === date
                      ? "股票详情单独显示该日已发布收盘资料。"
                      : "股票详情使用午间临时报价，正式行情截至 " +
                        chartDate +
                        "。"}
                  </p>
                )}
                <div className="wrap">
                  <button className="btn solid" type="button" onClick={compare}>
                    事后对照收盘
                    <ArrowRight size={15} />
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => open("more")}
                  >
                    方向与成员
                  </button>
                </div>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
