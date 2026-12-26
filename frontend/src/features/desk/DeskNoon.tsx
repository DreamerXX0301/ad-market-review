import RelatedTags from "./RelatedTags";
import { BriefText } from "../market/IntradayBriefCard";
/** Noon layout and evidence paths of 07-replay / 21-time. */
import { readCloseReturn } from "../market/reviewNavigation";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowRight, Gauge, History, RefreshCw } from "lucide-react";
import { Modal, Loading, ErrorBox } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import IntradayMainline from "../market/IntradayMainline";
import { noonChartDate, noonLines, noonRows } from "../market/noonPresentation";
import CopyStockCode from "../../components/CopyStockCode";
import { NoonBoardTag } from "../market/NoonBoardFilter";
import DeskObservation, { type DetailItem } from "./DeskObservation";
import { noonCapture, noonScore, noonTimeline } from "./noonData";
import { pulseAt, boardCount } from "./pulseData";
import { indexNames } from "./deskData";
import { DeskSessionContext } from "./DeskSession";
import { replaySelection } from "./replayData";
import { stockTopicSortKey } from "./useStockTopics";
import {
  NoonScore,
  NoonLadder,
  NoonPrior,
  type NoonStockCells,
} from "./DeskNoonEvidence";
import {
  CheckStatus,
  NoonCloseCheck,
  NoonMarketComparison,
  useNoonCheck,
} from "./DeskNoonClose";
import NoonWatch from "./DeskNoonWatch";
import NoonArchive, { type NoonMaterialActions } from "./DeskNoonArchive";
import "./DeskNoon.css";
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
  panels: Record<"notes" | "close" | "sources", ReactNode> &
    Record<
      "previous" | "samples" | "more",
      (actions?: NoonMaterialActions) => ReactNode
    >;
  reload: () => void;
  error: string;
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
  stock: NoonStockCells;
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
                  boardCount(events[key]),
                  events[key]?.state === "observed"
                    ? "已核验样本"
                    : events[key]?.state === "partial"
                      ? "部分覆盖"
                      : "来源待核",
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
            已核验 {boardCount(pool)} 只 · 来源声明{" "}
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
function HotList({
  payload,
  stock,
  short,
}: {
  payload: Row;
  stock: NoonStockCells;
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
  const [panel, setPanel] = useState("");
  const opener = useRef<Element | null>(null);
  const [nested, showNested] = useState<"previous" | "more" | null>(null);
  const session = useContext(DeskSessionContext);
  const pageHead = useRef<HTMLHeadingElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [mode, choose] = useState("capture");
  const [revision, refresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const samples = useMemo(
    () => noonTimeline(date, snapshot, timeline.data),
    [date, snapshot, timeline.data],
  );
  const sample = samples.get("noon");
  const noon = pulseAt(date, "noon", samples);
  const captured = useMemo(() => noonCapture(samples), [samples]);
  const canCompare = !!noon && !!samples.get("close")?.market_pulse;
  const reviewing = mode === "review";
  const active = usePageActive();
  useEffect(() => {
    if (!active || !readCloseReturn(date) || !canCompare) return;
    choose("review");
    setPanel("close");
  }, [date, active, canCompare]);
  const close =
    reviewing && canCompare ? pulseAt(date, "close", samples) : null;
  const check = useNoonCheck(date, snapshot, !!close, revision);
  const temp = snapshot.workbench?.temperature;
  const score = noonScore(temp);
  const extra = (
    <>
      <dt>午间温度</dt>
      <dd>
        <button
          type="button"
          className="link ink"
          onClick={() => open("score")}
        >
          {num(score, 1)} · {score == null ? "待核" : temp?.label || "待核"}
        </button>
      </dd>
    </>
  );
  const tagData = (r: Row) => {
    const id = r.instrument_id || r.thscode;
    const frozen = payload.stock_classifications?.[id];
    if (r.membership_state === "unknown" || frozen?.state === "unknown")
      return null;
    return r.industries?.length || r.topics?.length
      ? r
      : (frozen ?? snapshot.membership_context?.stock_classifications?.[id]);
  };
  // A normal onStock callback can open the published close. In the noon
  // evidence sheets always pin the original capture and the preceding day.
  const asOfDay = session
    ? noonChartDate(session.dates, date)
    : chartDate && chartDate < date
      ? chartDate
      : null;
  const replay =
    session && asOfDay && snapshot.snapshot_id
      ? (id: string) => {
          const selection = replaySelection(
            { date, slot: "noon", snapshot_id: snapshot.snapshot_id },
            id,
            session.dates,
          );
          if (selection) session.onReplay(id, selection);
        }
      : asOfDay
        ? onStock
        : undefined;
  const stock: NoonStockCells = {
    topic: (r) => stockTopicSortKey(tagData(r), date),
    name: (r) => {
      const id = r.instrument_id || r.thscode;
      const valid =
        typeof id === "string" &&
        /^\d{6}\.(SH|SZ|BJ)$/.test(id) &&
        !(id in indexNames);
      return (
        <span className="noon-stock">
          <button
            className="s-name"
            type="button"
            disabled={!replay || !valid}
            title={
              replay && valid
                ? id + " · 查看本次午评回放"
                : "缺少可核验的证券身份或此前已发布行情"
            }
            onClick={() => replay?.(id)}
          >
            <b>{r.name || id || "名称待核"}</b>
          </button>
          <small>
            {valid ? <CopyStockCode instrumentId={id} /> : id || "—"}
            {valid && <NoonBoardTag row={r} />}
          </small>
        </span>
      );
    },
    related: (r) => (
      <RelatedTags row={tagData(r)} date={date} scope="dated" compact />
    ),
  };
  const comparison =
    noon && close
      ? {
          header: (
            <NoonMarketComparison date={date} noon={noon} close={close} />
          ),
          right: (
            <NoonCloseCheck
              check={check}
              closeId={samples.get("close")?.id}
              onStock={chartDate === date ? onStock : undefined}
              open={() => open("close")}
            />
          ),
          lower: <HotList payload={payload} stock={stock} short />,
        }
      : undefined;
  function open(key: string) {
    if (!panel) opener.current = document.activeElement;
    setPanel(key);
  }
  function closePanel(compare = false) {
    setPanel("");
    if (compare) choose("review");
    // Switching between the two views can unmount the original trigger.
    // Otherwise let Modal restore focus to the exact row or button.
    if (!compare && opener.current?.isConnected) return;
    requestAnimationFrame(() => {
      pageHead.current?.focus({ preventScroll: true });
      pageHead.current?.scrollIntoView({ block: "start" });
    });
  }
  function detail(key: string) {
    if (key === "review") {
      if (reviewing && close) open("close");
      else closePanel(true);
      return;
    }
    open(key);
  }
  const isExtra = Object.hasOwn(panels, panel);
  function materialDate(key: string) {
    if (key !== "previous") return date;
    const prior = payload.previous_review?.date;
    return isCalendarDate(prior) && prior < date ? prior : "昨日日期待核";
  }
  function material(key: Extra) {
    const render = panels[key];
    if (typeof render !== "function") return render;
    if (reviewing) return render();
    return (
      <NoonArchive snapshot={snapshot} replay={replay} asOf={asOfDay}>
        {render}
      </NoonArchive>
    );
  }
  function switchTab(tab: string) {
    if (sheet.current) sheet.current.scrollTop = 0;
    open(tab);
  }
  function reloadAll() {
    reload();
    timeline.reload();
    refresh((v) => v + 1);
  }
  const highlights = (
    <section className="card desk-key-card" data-desk-section="午间板况">
      <Head title="午间板况">
        <button type="button" className="link" onClick={() => open("score")}>
          午间温度 {num(score, 1)} ·{" "}
          {score == null ? "待核" : temp?.label || "待核"}
        </button>
      </Head>
      <div className="desk-key-list">
        {eventPools.map(([key, label]) => {
          const group = events[key];
          return (
            <div key={key}>
              <span>{label}池</span>
              <b>{boardCount(group)}</b>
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
            <h2 tabIndex={-1} ref={pageHead} className="noon-page-title">
              午评快照
            </h2>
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
              <button type="button" className="link" onClick={timeline.reload}>
                重新读取分档
              </button>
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
          onStock={replay}
          slotOptions={[]}
          onSlot={() => {}}
          renderDesk={(frame) => (
            <DeskObservation
              date={date}
              slot="noon"
              samples={comparison ? samples : captured}
              snapshot={sample}
              items={items}
              frame={frame}
              highlights={highlights}
              onStock={replay}
              canClose={reviewing && chartDate === date}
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
          {(["samples", "more", "notes", "close"] as const)
            .filter((k) => k !== "close" || (reviewing && !!close))
            .map((k) => (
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
      {active && panel && (
        <Modal
          key={isExtra ? panel : "noon"}
          title={
            (isExtra
              ? extraPanels[panel as Extra]
              : panel === "brief"
                ? "摘要与热榜"
                : "午评") +
            " · " +
            materialDate(panel)
          }
          onClose={() => closePanel()}
          wide
          escapeUnderStock
        >
          {isExtra ? (
            <div className="modal-body noon-workbench">
              <div className="noon-tab-stack">
                {panel === "close" && !check.review ? (
                  <CheckStatus check={check} />
                ) : (
                  material(panel as Extra)
                )}
              </div>
            </div>
          ) : (
            <div className="modal-body ui-view desk-noon-sheet" ref={sheet}>
              <div className="stack">
                {panel === "brief" ? (
                  <NoonBrief
                    payload={payload}
                    events={events}
                    gaps={gaps}
                    asOf={asOf}
                    stock={stock}
                    onPrevious={() => showNested("previous")}
                  />
                ) : (
                  <>
                    <div className="noon-material-tabs">
                      <Seg
                        label="午评材料"
                        items={tabs}
                        value={panel}
                        onChange={switchTab}
                      />
                      <small className="meta">午间采集截至 {asOf}</small>
                    </div>
                    {panel === "score" && <NoonScore temp={temp} />}
                    {panel === "prior" && (
                      <NoonPrior
                        feedback={snapshot.workbench?.previous_feedback}
                        date={date}
                        previousDate={payload.previous_review?.date}
                        stock={stock}
                      />
                    )}
                    {panel === "heightList" && (
                      <NoonLadder
                        ladder={snapshot.workbench?.today_ladder}
                        stock={stock}
                      />
                    )}
                    {panel === "next" && (
                      <NoonWatch
                        date={date}
                        workbench={snapshot.workbench}
                        payload={payload}
                        samples={samples}
                        stock={stock}
                        reviewing={reviewing}
                        canCompare={canCompare}
                        check={check}
                        onReview={(active) =>
                          choose(active ? "review" : "capture")
                        }
                        onReplay={replay}
                      />
                    )}
                  </>
                )}
                {panel !== "score" && (
                  <p className="sub">
                    {asOfDay && replay
                      ? "点股票查看午间回放，正式行情截至 " + asOfDay + "。"
                      : "缺少此前已发布的行情，暂不能打开午间回放。"}
                  </p>
                )}
                <div className="noon-overline">
                  {canCompare ? (
                    <button
                      className="btn solid"
                      type="button"
                      onClick={() => closePanel(true)}
                    >
                      {reviewing ? "查看收盘对照" : "事后对照收盘"}{" "}
                      <ArrowRight size={15} />
                    </button>
                  ) : (
                    <span className="meta">暂无匹配的收盘档位</span>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => showNested("more")}
                  >
                    方向与成员
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() => closePanel()}
                  >
                    返回午评
                  </button>
                </div>
              </div>
            </div>
          )}
          {nested && (
            <Modal
              title={extraPanels[nested] + " · " + materialDate(nested)}
              onClose={() => showNested(null)}
              wide
              escapeUnderStock
            >
              <div className="modal-body noon-workbench">
                <div className="noon-tab-stack">{material(nested)}</div>
                <DialogFoot
                  close={() => showNested(null)}
                  label={panel === "brief" ? "返回摘要与热榜" : "返回午评材料"}
                />
              </div>
            </Modal>
          )}
        </Modal>
      )}
    </div>
  );
}
