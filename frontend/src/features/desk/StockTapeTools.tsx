import ChartAction from "./ChartAction";
import { Membership } from "../fuyao/Membership";
import { StockStories } from "../fuyao/Stories";
import { SharedSource } from "../fuyao/LocalSource";
import StockSignals from "../fuyao/StockSignals";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  BarChartHorizontal,
  CircleCheck,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  ArrowUpRight,
  RotateCw,
  ExternalLink,
  X,
} from "lucide-react";
import type { Row } from "../../lib/api";
import { num, compactQuantity } from "../../lib/format";
import type { StockTapeState } from "./useStockTape";
import {
  hasTurnoverGap,
  minuteArchive,
  type MinuteDisplay,
  type TapeScope,
} from "./stockTapeModel";
import type { StockActions } from "./StudioControls";
import type { StudioEvent } from "./studioEvents";
import { noticeFeed, type NoticeLabel } from "./noticeLabels";
import SectorChartDialog from "../market/SectorChartDialog";
import {
  membershipChartTarget,
  type SectorChartSelection,
} from "../market/sectorChartPresentation";
import "./StockTape.css";

function useNoticeFeed(state: StockTapeState) {
  const notices =
    state.recent.data ??
    state.recent.fallback ??
    state.recent.previous ??
    state.tape?.notices;
  const feed = useMemo(() => noticeFeed(notices?.items), [notices?.items]);
  return { notices, ...feed };
}

function NoticeTags({ tags }: { tags: NoticeLabel[] }) {
  return (
    <>
      {tags.map((tag) => (
        <span key={tag.label} className="notice-tag" data-tone={tag.tone}>
          {tag.label}
          {tag.disclosed && (
            <time dateTime={tag.disclosed} title={"披露日 " + tag.disclosed}>
              {" "}
              {tag.disclosed.slice(5)}
            </time>
          )}
        </span>
      ))}
    </>
  );
}

export function TapeToolbar({
  state,
  select,
  openChips,
  openRail,
  toggleSidebars,
  locked,
  chipOpen,
  railOpen,
}: {
  state: StockTapeState;
  select: (mode: MinuteDisplay) => void;
  openChips: () => void;
  openRail: () => void;
  toggleSidebars: () => void;
  locked: boolean;
  chipOpen: boolean;
  railOpen: boolean;
}) {
  const mode = state.minute;
  const folded = state.sidebarsFolded;
  const sidebars = [chipOpen && "筹码", railOpen && "资料"]
    .filter(Boolean)
    .join("、");
  const action = folded ? "恢复侧栏" : "收起侧栏";
  const { highlights } = useNoticeFeed(state);
  const alert = !state.masked && highlights.length > 0;
  return (
    <>
      <div className="tape-frames" role="group" aria-label="分时与分钟周期">
        {(["line", "five", 1, 5] as const).map((m) => (
          <button
            key={m}
            type="button"
            disabled={locked}
            aria-pressed={mode === m}
            onClick={() => select(m)}
          >
            {m === "line" ? "分时" : m === "five" ? "5 日分时" : m + "分"}
          </button>
        ))}
        <select
          aria-label="更多分钟周期"
          disabled={locked}
          className={typeof mode === "number" && mode >= 15 ? "active" : ""}
          value={typeof mode === "number" && mode >= 15 ? mode : ""}
          onChange={(e) => {
            if (e.target.value) select(Number(e.target.value) as MinuteDisplay);
          }}
        >
          <option value="" disabled>
            分钟
          </option>
          {[15, 30, 60].map((m) => (
            <option value={m} key={m}>
              {m}分
            </option>
          ))}
        </select>
      </div>
      <div className="tape-shortcuts">
        <button
          type="button"
          title={
            chipOpen && !folded
              ? "本页收起筹码，下次打开个股时恢复"
              : "查看日 K 筹码测算"
          }
          aria-pressed={!folded && chipOpen}
          disabled={locked}
          onClick={openChips}
        >
          <BarChartHorizontal size={14} />
          筹码
        </button>
        <button
          type="button"
          title={
            alert
              ? "公告关注 · " +
                highlights.map((t) => t.label + " " + t.disclosed).join("、")
              : railOpen && !folded
                ? "本页收起资料，下次打开个股时恢复"
                : "查看个股资料、题材与公告"
          }
          data-notice={alert && (!railOpen || folded) ? "true" : undefined}
          aria-pressed={!folded && railOpen}
          disabled={state.masked || locked}
          onClick={openRail}
        >
          <PanelRight size={14} />
          资料
        </button>
        <ChartAction
          type="button"
          data-control="sidebars"
          aria-label={action}
          aria-expanded={!!sidebars && !folded}
          disabled={locked || !sidebars}
          hint={
            locked
              ? "请先完成测量或划线"
              : sidebars
                ? (folded ? "恢复上次的" : "暂时收起") +
                  sidebars +
                  "，不改变偏好"
                : "当前没有可收展的侧栏"
          }
          onClick={toggleSidebars}
        >
          {folded ? (
            <PanelRightOpen size={16} />
          ) : (
            <PanelRightClose size={16} />
          )}
        </ChartAction>
      </div>
    </>
  );
}

export function LoadTape({
  state,
  scope,
  label,
  sharedStatus = false,
}: {
  state: StockTapeState;
  scope: Exclude<TapeScope, "all">;
  label: string;
  sharedStatus?: boolean;
}) {
  const { busy, paused, status, progress, hosted, loading } = state;
  const related =
    state.requestScope === scope ||
    state.requestScope === "all" ||
    (scope !== "notices" &&
      (!state.requestScope || state.requestScope === "chart"));
  if (hosted) return <small>公开站仅展示本地已留存的资料</small>;
  return (
    <div className="tape-load" data-scope={scope}>
      <button
        type="button"
        disabled={
          busy ||
          paused ||
          loading ||
          !state.ready ||
          (scope === "notices" && state.recent.checking)
        }
        title="仅补齐此项，已核验的资料会保存在本机"
        onClick={() => state.load(scope)}
      >
        <RotateCw size={13} />
        {(related && progress) ||
          (paused ? "已暂停" : loading ? "读取中…" : label)}
      </button>
      {!sharedStatus && status && related && (
        <small role="status">
          {status}{" "}
          <button type="button" onClick={state.refresh}>
            刷新
          </button>
        </small>
      )}
    </div>
  );
}

type MinuteArchive = ReturnType<typeof minuteArchive>;

function ArchiveDetails({
  state,
  archive,
}: {
  state: StockTapeState;
  archive: MinuteArchive;
}) {
  const { line, five, minute, one, trend, candles, canExtend } = archive;
  const count = (item: MinuteArchive["trend"]) =>
    item.count + (item.total == null ? "" : "/" + item.total) + " 天";
  const groups = [
    ["分时", trend],
    ["5 分钟 K", candles],
  ] as const;
  return (
    <details className="tape-history">
      <summary title="查看收盘留档日期和来源，不含临时查询或指标预热">
        收盘留档 · 分时 {count(trend)} · 5 分钟 K {count(candles)}
      </summary>
      <div>
        <strong>{state.day} · 本机留存</strong>
        <small>
          这里只统计收盘原件。临时查询和指标预热另计，分钟图可能显示更多日期。
        </small>
        {line && (
          <small>
            {line.line_only
              ? "分时 " + line.bars.length + " 点"
              : "分时采用 1 分钟收盘价"}
          </small>
        )}
        {minute?.missing_times?.length ? (
          <>
            <small>
              {minute.source} · 1 分钟 K {minute.bars.length}/240
              根，按原时刻留空
            </small>
            <small className="tape-gap-dates">
              缺 {minute.missing_times.join("、")}
            </small>
          </>
        ) : (
          one &&
          five && (
            <small>
              1 分钟 K {five.bars.length} 根 · 5 分钟 K 由此合成{" "}
              {five.bars.length / 5} 根
            </small>
          )
        )}
        {five?.step === 5 && <small>5 分钟 K {five.bars.length} 根</small>}
        {line &&
          five &&
          !one &&
          !state.hosted &&
          !state.awaitingOpen &&
          !state.busy && (
            <>
              <small>
                1 分钟 K 暂缺。
                {state.tape?.m1.reason || "暂无可核验的原始分钟柱。"}
              </small>
              <LoadTape
                state={state}
                scope="minutes"
                sharedStatus
                label="重新核对 1 分钟 K"
              />
            </>
          )}
        {groups.map(([label, entry]) => (
          <div key={label}>
            {entry.gaps.map(({ reason, dates }) => (
              <div className="tape-history-gap" key={reason}>
                <strong>
                  {label} · {dates.length} 天未入收盘留档
                </strong>
                <small>{reason}</small>
                <small className="tape-gap-dates">
                  {dates.map((date) => (
                    <time key={date} dateTime={date}>
                      {date}
                    </time>
                  ))}
                </small>
              </div>
            ))}
            {entry.unknown && (
              <small>
                {label} · {entry.unknown}
              </small>
            )}
          </div>
        ))}
        {one &&
          (canExtend || !!minute?.missing_times?.length) &&
          !state.hosted && (
            <>
              <small>
                复核保留已存资料。公开来源可能无法提供更早日期或缺失时点。
              </small>
              <LoadTape
                state={state}
                scope="minutes"
                sharedStatus
                label="重新核对历史分钟资料"
              />
            </>
          )}
      </div>
    </details>
  );
}

function Card({
  title,
  extra,
  children,
}: {
  title?: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="tape-card">
      {title && (
        <header>
          <strong>{title}</strong>
          {extra}
        </header>
      )}
      {children}
    </section>
  );
}

function RelatedTopics({
  detail,
  symbol,
}: {
  detail: Row | null;
  symbol: string;
}) {
  const [more, setMore] = useState(false);
  const [selected, select] = useState<SectorChartSelection | null>(null);
  const topics: Row[] = detail?.current_topics || [];
  const localDay = detail?.current_topics_observed_date;
  const days = [
    ...new Set(topics.map((item) => item.source_observed_date).filter(Boolean)),
  ];
  return (
    <Card
      title="当前题材与行业"
      extra={
        topics.length > 0 && (
          <button type="button" onClick={() => setMore((s) => !s)}>
            {more ? "收起" : topics.length + " 项"}
          </button>
        )
      }
    >
      {topics.length > 0 ? (
        <>
          <div className="tape-tags">
            {topics.slice(0, more ? undefined : 8).map((item) => {
              const target = membershipChartTarget(item);
              const title =
                (item.kind === "industry" ? "行业" : "题材") +
                " · 采集日 " +
                (item.source_observed_date || "未知");
              return target && detail?.data_date ? (
                <button
                  type="button"
                  key={item.topic_id}
                  title={title + " · " + target.topicCode + " · 打开板块 K 线"}
                  aria-label={item.name + "板块 K 线"}
                  data-kind={item.kind}
                  onClick={() => select(target)}
                >
                  {item.name}
                </button>
              ) : (
                <span key={item.topic_id} title={title} data-kind={item.kind}>
                  {item.name}
                </span>
              );
            })}
            {!more && topics.length > 8 && (
              <button type="button" onClick={() => setMore(true)}>
                +{topics.length - 8}
              </button>
            )}
          </div>
          <small>
            业务日 {localDay || "未知"} · 采集{" "}
            {days.length === 1
              ? days[0]
              : days.length
                ? "分项见标签"
                : "日期未知"}
            <br />
            当前归属，不回填历史。
          </small>
          {selected && detail?.data_date && (
            <SectorChartDialog
              topic={selected}
              date={detail.data_date}
              onClose={() => select(null)}
            />
          )}
        </>
      ) : (
        <small>{detail ? "当前未留存已核验归属" : "正在读取本地归属…"}</small>
      )}
      <Membership symbol={symbol} known={topics} />
    </Card>
  );
}

function IntradayLink({
  state,
  date,
}: {
  state: StockTapeState;
  date: string;
}) {
  const { tape } = state;
  if (!tape || state.minute || date > tape.as_of) return null;
  const available = (feed: typeof tape.m1) =>
    feed.available && feed.sessions?.some((s) => s.date === date);
  const line = available(tape.intraday) || available(tape.m1);
  if (!line && !available(tape.m5)) return null;
  const label = line ? "分时" : "5分";
  return (
    <button
      type="button"
      className="event-minute"
      aria-label={date + " " + label + "回放"}
      title={"打开 " + date + " 的" + label}
      onClick={() => state.selectMinute(line ? "line" : 5, date)}
    >
      {label}
    </button>
  );
}

export function StockFacts(props: Parameters<typeof FactsContents>[0]) {
  return (
    <SharedSource scope="current" symbol={props.state.id}>
      <FactsContents {...props} />
    </SharedSource>
  );
}

function FactsContents({
  state,
  chart,
  detail,
  locate,
  actions,
  close,
  marks,
}: {
  state: StockTapeState;
  marks: StudioEvent[];
  chart: Row | null;
  detail?: Row | null;
  locate: (d: string) => void;
  actions?: StockActions;
  close: () => void;
}) {
  const { tape, day, id } = state;
  const [allNotices, setAll] = useState(false);
  const [taggedOnly, filter] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const [allEvents, expand] = useState(false);
  const valid =
    detail &&
    detail.instrument?.instrument_id === id &&
    detail.data_date === day &&
    detail.snapshot_id === chart?.snapshot_id
      ? detail
      : null;
  const quote = valid?.date === day ? valid : null;
  const rate = tape?.chips.days?.find((d) => d.date === day);
  const { notices, rows, tagged, highlights } = useNoticeFeed(state);
  const filtered = taggedOnly && tagged.length > 0;
  const items = filtered ? tagged : rows;
  const fallback = state.recent.fallback;
  const brief = state.recent.data ?? fallback;
  const previous = !brief ? state.recent.previous : undefined;
  function openTagged() {
    setAll(true);
    filter(true);
    requestAnimationFrame(() => {
      list.current?.querySelector("a")?.focus({ preventScroll: true });
      list.current?.scrollIntoView({ block: "start" });
    });
  }
  const events = marks.filter((e) => day && e.sourceDay <= day).reverse();
  const originals = new Map<string, number>(
    (chart?.limit_events || []).map((event: Row) => [
      event.date,
      event.raw_close,
    ]),
  );
  const rawClose = (e: StudioEvent) =>
    originals.get(e.sourceDay) ??
    chart?.bars?.find(
      (r: Row) => chart.period === "D" && r.date === e.sourceDay,
    )?.raw_close;
  const levels = [
    ["今开", num(quote?.open)],
    ["收盘", num(quote?.close)],
    ["最高", num(quote?.high)],
    ["最低", num(quote?.low)],
    ["换手率", rate?.turnover_pct != null ? num(rate.turnover_pct) + "%" : "—"],
    [
      "较昨量",
      quote?.volume_multiple_prev != null
        ? num(quote.volume_multiple_prev) + " 倍"
        : "—",
    ],
    ["成交额", compactQuantity(quote?.amount, "元")],
    ["成交量", compactQuantity(quote?.volume, "股")],
  ];
  const archive = useMemo(() => (tape ? minuteArchive(tape) : null), [tape]);
  const needsTurnover =
    tape &&
    !tape.chips.complete &&
    (!tape.chips.days?.length || hasTurnoverGap(tape.chips.days, day));
  const waiting =
    (state.busy && state.requestScope !== "notices") || state.awaitingOpen;
  const dayStatus = archive?.minute?.missing_times?.length
    ? "当日已存 1 分钟 K " + archive.minute.bars.length + "/240 根"
    : archive?.one
      ? tape?.chips.complete
        ? "当日图表已存本机"
        : "当日分钟图已存本机"
      : archive?.line && archive.five
        ? "当日已存分时和 5 分钟 K"
        : archive?.line
          ? "当日分时已存本机"
          : archive?.five
            ? "当日 5 分钟 K 已存本机"
            : "当日分钟资料尚未留存";
  const canLocate = (d: string) =>
    !state.minute &&
    chart?.period === "D" &&
    chart?.bars?.some((q: Row) => q.date === d);
  return (
    <aside className="stock-facts" aria-label="个股资料">
      <div className="facts-heading">
        <b>收盘行情</b>
        <time>{day}</time>
        {actions?.profile && (
          <button
            type="button"
            className="tape-profile"
            onClick={actions.profile}
          >
            基本面 <ArrowUpRight size={12} />
          </button>
        )}
        <button type="button" aria-label="收起个股资料" onClick={close}>
          <X size={15} />
        </button>
      </div>
      <Card>
        <dl className="tape-fields">
          {levels.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd data-key={label}>{value}</dd>
            </div>
          ))}
        </dl>
        <small>
          {quote
            ? (quote.source === "fuyao" ? "扶摇" : quote.source || "本地日线") +
              " · 未复权" +
              (rate?.turnover_pct != null
                ? " · 换手来自" +
                  (rate.source || tape?.chips.source || "公开来源") +
                  (rate.confirmed_by
                    ? " · " + rate.confirmed_by + "已核对"
                    : "")
                : "")
            : valid
              ? "观察日没有可核验的原价日线"
              : "核验观察日行情中…"}
        </small>
        {tape && !state.hosted && (
          <div className="tape-local-status" role="status">
            <span>
              {!waiting &&
                archive?.one &&
                !archive.minute?.missing_times?.length && (
                  <CircleCheck size={13} aria-hidden />
                )}
              {waiting ? state.progress || "准备补齐图表…" : dayStatus}
            </span>
            <a
              href="#data?section=stock-tape"
              onClick={(event) => {
                if (
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey &&
                  !event.altKey
                )
                  actions?.closeForSettings?.();
              }}
            >
              资料设置
            </a>
          </div>
        )}
        {archive && (archive.trend.count > 0 || archive.candles.count > 0) && (
          <ArchiveDetails state={state} archive={archive} />
        )}
        {!waiting && state.minuteResult && (
          <small className="tape-check-result" role="status">
            {state.minuteResult}
          </small>
        )}
        {!waiting &&
          (archive || state.status) &&
          !archive?.one &&
          !(archive?.line && archive.five) && (
            <LoadTape
              state={state}
              scope="minutes"
              sharedStatus
              label={
                tape?.opening?.enabled
                  ? "重新核对分时和分钟 K"
                  : "补齐分时和分钟 K"
              }
            />
          )}
        {!waiting && needsTurnover && (
          <LoadTape
            state={state}
            scope="chips"
            sharedStatus
            label={tape.opening?.enabled ? "重新核对日换手" : "补齐日换手"}
          />
        )}
        {!waiting && state.status && state.requestScope !== "notices" && (
          <small className="tape-read-status" role="status">
            {state.status}{" "}
            <button type="button" onClick={state.refresh}>
              刷新
            </button>
          </small>
        )}
        {highlights.length > 0 && (
          <button
            type="button"
            className="notice-cue"
            onClick={openTagged}
            title={"查看有标签的 " + tagged.length + " 条公告"}
          >
            <span>公告关注</span>
            <NoticeTags tags={highlights.slice(0, 2)} />
            <span>{tagged.length} 条</span>
          </button>
        )}
      </Card>
      {day && <StockSignals date={day} symbol={id} />}
      <RelatedTopics detail={valid} symbol={id} />
      <Card
        title="个股事件"
        extra={
          events.length > 2 ? (
            <button type="button" onClick={() => expand(!allEvents)}>
              {allEvents ? "收起" : "更多事件"}
            </button>
          ) : (
            <span>收盘池</span>
          )
        }
      >
        {events.length ? (
          <ol className="stock-events">
            {events.slice(0, allEvents ? 24 : 2).map((e) => (
              <li key={e.sourceDay + e.side}>
                <button
                  type="button"
                  title={e.detail}
                  disabled={!!state.minute || !e.date}
                  onClick={() => locate(e.date)}
                >
                  <time>{e.sourceDay}</time>
                  <b data-event={e.side}>{e.name}</b>
                  <span>{num(rawClose(e))}</span>
                  {e.sourceReason && (
                    <small className="stock-event-reason">
                      扶摇归因 · {e.sourceReason}
                    </small>
                  )}
                </button>
                <IntradayLink state={state} date={e.sourceDay} />
              </li>
            ))}
          </ol>
        ) : (
          <small>当前窗口暂无已核验的涨跌停或炸板事件</small>
        )}
      </Card>
      <Card
        title="公司公告"
        extra={
          <span className={fallback ? "notice-secondary" : undefined}>
            {fallback ? "同花顺备用" : "巨潮资讯"}
            {notices?.available && " · " + rows.length + " 条"}
          </span>
        }
      >
        {fallback && (
          <div className="notice-fallback" role="status">
            <strong>
              {state.recent.checking ? "正在核对巨潮原文" : "巨潮原文待核验"}
            </strong>
            <span>
              {fallback.reused ? "复用本机" : "采集于"}{" "}
              {fallback.fetched_at.slice(5, 16).replace("T", " ")}
            </span>
            <small>仅展示同花顺首批中近 30 日的标题，可能有遗漏。</small>
          </div>
        )}
        {previous && (
          <div className="notice-saved" role="status">
            <span>
              本机留存 · 上次核至 {previous.as_of.slice(5).replace("-", "/")}
            </span>
            <small>{state.recent.note || "本次收盘尚未核对"}</small>
          </div>
        )}
        {tagged.length > 0 && (
          <div className="notice-filter">
            <button
              type="button"
              aria-pressed={filtered}
              onClick={() => {
                filter(!filtered);
                setAll(false);
              }}
            >
              {filtered
                ? "显示全部公告"
                : "只看有标签的 " + tagged.length + " 条"}
            </button>
            <small>仅按标题标注，不判断涨跌</small>
          </div>
        )}
        {items.length > 0 && (
          <ol className="notice-feed" ref={list}>
            {items.slice(0, allNotices ? undefined : 4).map((row) => (
              <li key={row.announcement_id}>
                {canLocate(row.published_date) ? (
                  <button
                    type="button"
                    onClick={() => locate(row.published_date)}
                    title="定位公告日 K 线"
                  >
                    {row.published_date}
                  </button>
                ) : (
                  <time>{row.published_date}</time>
                )}
                <IntradayLink state={state} date={row.published_date} />
                <NoticeTags tags={row.tags} />
                {row.url ? (
                  <a
                    href={row.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={fallback ? "在同花顺查看公告" : undefined}
                  >
                    {row.title}
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  <span className="notice-title">{row.title}</span>
                )}
              </li>
            ))}
          </ol>
        )}
        {items.length > 4 && (
          <button
            type="button"
            className="tape-more"
            onClick={() => setAll(!allNotices)}
          >
            {allNotices ? "收起公告" : "展开 " + items.length + " 条"}
          </button>
        )}
        {notices?.available && !previous && !fallback && (
          <small>
            {notices.start} 至 {notices.end} ·{" "}
            {brief
              ? brief.complete
                ? "近 30 日已核对 · 本机暂存"
                : "已自动核对首批公告"
              : "已留存原件"}
            {!items.length && notices.complete ? " · 查询期内未返回公告" : ""}
            {brief &&
              !brief.complete &&
              " · 近 30 日仅取一页，已核验 " +
                rows.length +
                "/" +
                state.recent.data?.declared +
                " 条"}
          </small>
        )}
        {(!notices?.complete || brief || previous) && (
          <>
            {!brief && !previous && (
              <small role="status">
                {state.recent.note ||
                  (notices?.reason === "尚未留存巨潮公告" && !state.hosted
                    ? "本机暂无公告，可手动加载并保留原件。"
                    : notices?.reason || "正在读取本机公告…")}
              </small>
            )}
            {brief && (
              <small>
                {fallback && fallback.start + " 至 " + fallback.end + " · "}
                公告按披露日期定位，不能据此认定盘中已知。
              </small>
            )}
            {fallback && state.recent.previous && (
              <details className="notice-history">
                <summary>
                  上次巨潮原文 · 核至 {state.recent.previous.as_of}
                </summary>
                <ol className="notice-feed">
                  {state.recent.previous.items?.map((item) => (
                    <li key={item.announcement_id}>
                      <time>{item.published_date}</time>
                      <a
                        href={item.url ?? undefined}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {item.title}
                        <ExternalLink size={11} />
                      </a>
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {brief && tape && !state.hosted && (
              <details className="notice-history">
                <summary>{fallback ? "查巨潮原文" : "更早的公告"}</summary>
                <small>
                  {fallback
                    ? "巨潮恢复后可手动核对近 90 日公告，成功后优先显示原件。"
                    : "以上为近 30 日结果，暂存 7 天。需要更早的公告时，可另查近 90 日并保存原件。"}
                </small>
                <LoadTape
                  state={state}
                  scope="notices"
                  label="查询近 90 日并留存"
                />
              </details>
            )}
            {!brief && tape && !state.recent.checking && (
              <LoadTape
                state={state}
                scope="notices"
                label={
                  tape.notices.available
                    ? "重新核对近 90 日公告"
                    : "手动查近 90 日并留存"
                }
              />
            )}
          </>
        )}
      </Card>
      <StockStories symbol={id} />
      {tape && (
        <details className="tape-sources">
          <summary>来源与覆盖</summary>
          {(
            [
              ["五日分时", tape.intraday],
              ["1 分钟", tape.m1],
              ["原始 5 分钟 K", tape.m5],
              ["日换手", tape.chips],
              [
                fallback ? "公告备用标题" : brief ? "近期公告暂存" : "公告",
                brief ?? tape.notices,
              ],
            ] as const
          ).map(([label, field]) => (
            <div key={label}>
              <b>
                {label} · {field.source}
              </b>
              <small>
                {field.fetched_at?.replace("T", " ").slice(0, 19)}{" "}
                {field.reason || "已核验"}
              </small>
              {field.format === "eastmoney-minute-detail-v1" && (
                <small>
                  采用含完整开高低收和量额的逐分钟明细，09:30 竞价并入 09:31。
                  {field.primary_reason && "独立分钟 K 接口返回的资料不可用。"}
                </small>
              )}
              {field.sources?.map((s) => (
                <small key={s.source}>
                  {s.source} ·{" "}
                  {s.start === s.end ? s.end : s.start + " 至 " + s.end} ·{" "}
                  {s.objects} 份原件
                </small>
              ))}
              {field.sha256 && (
                <code>
                  {(field.objects || 0) > 1 ? "合并摘要" : "SHA-256"}{" "}
                  {field.sha256}
                </code>
              )}
            </div>
          ))}
        </details>
      )}
      {actions?.research && (
        <button
          type="button"
          className="tape-research"
          onClick={actions.research}
        >
          进入个股研究 <ArrowUpRight size={14} />
        </button>
      )}
    </aside>
  );
}
