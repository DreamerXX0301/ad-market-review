/** 04-details & 20-close. Display order never changes a source rank or size. */
import { useState, type ComponentProps, type FocusEvent } from "react";
import { ArrowUpRight, History } from "lucide-react";
import type { Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { createStockNavigation } from "../../components/stockNavigation";
import { isCalendarDate } from "../../components/marketDate";
import {
  amountActivityView,
  amountActivityDirections,
} from "../market/amountActivityPresentation";
import { boardTags } from "../market/boardPresentation";
import { marketPageLink } from "../../components/marketViewDate";
import {
  brokenBoardContext,
  brokenBoardPeriod,
} from "../market/brokenBoardPresentation";
import { summarizeLadderFeedback } from "../market/ladderFeedbackSummary";
import { useWatchlistMembership } from "../watchlist/watchlistStore";
import { useStockTopics } from "./useStockTopics";
import RelatedTags from "./RelatedTags";
import WatchlistButton from "../watchlist/WatchlistButton";
import { Modal, ErrorBox, Loading } from "../../components/UI";
import { boundFeedback, shareText } from "./moodData";
import {
  Change,
  DataRows,
  DialogFoot,
  Fold,
  Head,
  Note,
  Seg,
} from "./Prototype";
import { StockName } from "./DeskList";
import {
  rankShape,
  rankTopic,
  RankTags,
  CloseFeedback,
  CloseFive,
  BrokenStructure,
} from "./DeskCloseFeedback";
import type { OpenStock } from "./DeskRanks";
import { finite, indexNames } from "./deskData";

type Context = { data: Row; date: string; onStock: OpenStock };
export type RankView = "amount" | "gainers";
export type Sheet =
  "feedback" | "broken" | "ranking" | "active" | "sealFive" | "brokenFive";
const labels = {
  feedback: "连板反馈",
  broken: "炸板结构",
  ranking: "个股榜单",
  active: "成交额榜 · 近 7 日活跃",
  sealFive: "封单资金前五",
  brokenFive: "炸板池前五",
};

type StockProps = ComponentProps<typeof StockName>;

function hasStockId({ instrument_id: id, kind }: Row) {
  return (
    kind !== "index" &&
    typeof id === "string" &&
    /^\d{6}\.(SH|SZ|BJ)$/.test(id) &&
    !Object.hasOwn(indexNames, id)
  );
}

export function RankChart({
  row,
  rows,
  date,
  label,
  scope,
  onStock,
}: StockProps) {
  if (
    !onStock ||
    !hasStockId(row) ||
    !isCalendarDate(date) ||
    row.date !== date ||
    !row.snapshot_id
  )
    return null;
  return (
    <button
      type="button"
      className="btn small rank-chart"
      aria-label={(row.name || row.instrument_id) + " 完整 K 线"}
      onClick={() =>
        onStock(
          row.instrument_id,
          createStockNavigation(
            boundFeedback(rows, date, row.snapshot_id).filter(hasStockId),
            {
              source: "market",
              entry: "chart",
              label,
              scopeKey: scope || date + "|" + label,
              asOf: date,
              maxChartDate: date,
            },
          ),
        )
      }
    >
      完整 K 线
    </button>
  );
}

function RankStock(props: StockProps) {
  if (!hasStockId(props.row))
    return <span>{props.row.name || props.row.code || "证券待核"}</span>;
  return (
    <div className="rank-stock">
      <StockName {...props} rows={props.rows.filter(hasStockId)} />
      <RankChart {...props} />
    </div>
  );
}

function typeTag(r: Row, snapshot: string, date: string) {
  return boardTags(r, date, snapshot, { boardText: true, feedback: true }).find(
    (t) => t.dimension === "height",
  );
}
function sample(d: Row, key: RankView, date: string) {
  return boundFeedback(
    key === "amount" ? d.top_amount : d.top_gainers,
    date,
    d.snapshot_id,
  ).slice(0, 10);
}
function activity(r: Row, date: string) {
  const x = r.active_top10_7d;
  return amountActivityView(x?.window_end === date ? x : null);
}
function Activity({ data: d, date, onStock }: Context) {
  const [group, set] = useState("");
  const items = sample(d, "amount", date);
  const full = d.top_amount_activity;
  const context =
    full?.window_end === date && full?.expected_days === 7 ? full : null;
  const directions = amountActivityDirections(context, date).filter(
    (v) =>
      v.topic_id &&
      v.membership_snapshot_day === date &&
      Array.isArray(v.instrument_ids),
  );
  const focus = directions.find((v) => v.topic_id === group);
  const scope = date + "|active|" + group;
  const shown = focus
    ? items.filter((r) => focus.instrument_ids.includes(r.instrument_id))
    : group === "other"
      ? items.filter((r) =>
          context?.directions?.unmapped_instrument_ids?.includes(
            r.instrument_id,
          ),
        )
      : items;
  const names = (entries: unknown) =>
    items
      .filter(
        (r) => Array.isArray(entries) && entries.includes(r.instrument_id),
      )
      .map((r) => r.name)
      .join("、");
  const rest = names(context?.directions?.unmapped_instrument_ids);
  if (!context)
    return (
      <Note warm>当前窗口与所选收盘日不匹配，无法核验最近 7 日名次。</Note>
    );
  return (
    <>
      <div className="spread">
        <div>
          <h3>重复入榜的方向</h3>
          <p className="sub">
            {context.window_start || "待核"} 至 {date} · 方向可重叠
          </p>
        </div>
        <select
          aria-label="按关联方向筛选"
          className="select"
          value={group}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">所有方向</option>
          {directions.map((v) => (
            <option value={v.topic_id} key={v.topic_id}>
              {v.name} · {v.stock_count} 只
            </option>
          ))}
          {rest && <option value="other">未匹配方向</option>}
        </select>
      </div>
      <div className="wrap">
        {directions.slice(0, 5).map((v) => (
          <button
            key={v.topic_id}
            type="button"
            aria-pressed={group === v.topic_id}
            className={"pill" + (group === v.topic_id ? " on" : "")}
            onClick={() => set(group === v.topic_id ? "" : v.topic_id)}
          >
            {v.name} · {v.stock_count} 只
          </button>
        ))}
      </div>
      {focus && (
        <Note>
          {focus.name} · 成员采集 {focus.observed_date} ·{" "}
          {names(focus.instrument_ids)}。
          {!focus.members_complete && "仅含已留存成员。"}
        </Note>
      )}
      {directions.length > 5 && (
        <Fold
          title={"其余 " + (directions.length - 5) + " 个方向"}
          meta="查看关联股票"
        >
          <div className="stack pad">
            {directions.slice(5).map((v) => (
              <div className="spread" key={v.topic_id}>
                <button
                  type="button"
                  className="link"
                  onClick={() => set(v.topic_id)}
                >
                  {v.name} · {v.stock_count} 只
                </button>
                <span className="meta">
                  {names(v.instrument_ids)} · {v.observed_date}
                </span>
              </div>
            ))}
          </div>
        </Fold>
      )}
      {rest && <p className="sub">未匹配方向　{rest}</p>}
      {context.reason && <Note warm>{context.reason}</Note>}
      {context.directions?.reason && (
        <Note warm>{context.directions.reason}</Note>
      )}
      {shown.map((r) => {
        const a = activity(r, date);
        return (
          <div key={r.instrument_id} className="rank-activity">
            <Fold
              title={
                <>
                  {r.name}　
                  <span className={"tag" + (a.repeated ? " amber" : "")}>
                    {a.count == null
                      ? "待核"
                      : (a.complete ? "" : "已观察 ") + a.count + " 次"}
                  </span>{" "}
                  {a.repeated && "持续活跃"}
                </>
              }
              meta={amount(r.amount) + "　查看名次"}
            >
              <DataRows
                sortBy={[(v) => v.date, (v) => v.rank, (v) => v.amount]}
                caption={r.name + "上榜记录"}
                heads={["交易日", "原榜名次", "成交额"]}
                rows={a.details}
                cells={(v) => [
                  v.date,
                  "第 " + v.rank + " 名",
                  amount(v.amount),
                ]}
                rowKey={(v) => v.date}
              />
              <div className="table-more">
                <span>{a.coverage}</span>
                <button
                  type="button"
                  className="link"
                  disabled={!hasStockId(r)}
                  onClick={() =>
                    onStock(
                      r.instrument_id,
                      createStockNavigation(shown.filter(hasStockId), {
                        source: "market",
                        entry: "profile",
                        scopeKey: scope,
                        label: labels.active,
                        asOf: date,
                      }),
                    )
                  }
                >
                  看个股
                </button>
              </div>
              <p className="sub">{a.reason}</p>
            </Fold>
            <RankChart
              row={r}
              rows={shown}
              date={date}
              label={labels.active}
              scope={scope}
              onStock={onStock}
            />
          </div>
        );
      })}
      <Note>
        {context.directions?.scope ||
          "只汇总所选日成交额前十中重复入榜的股票及观察日归属。方向间可以重复，成交额不能解释为净流入。"}
      </Note>
    </>
  );
}

function Ranking({
  data,
  date,
  onStock,
  mode,
  set,
  open,
}: Context & {
  mode: RankView;
  set: (v: RankView) => void;
  open: (v: Sheet) => void;
}) {
  const watch = useWatchlistMembership(true);
  const byAmount = mode === "amount";
  const source = sample(data, mode, date);
  const classified = useStockTopics(
    date,
    source.map((r) => r.instrument_id),
    data.snapshot_id,
  );
  const tags = (r: Row) => classified.data?.get(r.instrument_id) ?? r;
  return (
    <>
      <div className="detbar mb">
        <button
          type="button"
          className="btn small"
          onClick={() => open("active")}
        >
          <History size={15} />近 7 日活跃
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => open("brokenFive")}
        >
          炸板池前五
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => open("sealFive")}
        >
          封单资金前五
        </button>
      </div>
      <div className="spread">
        <Seg
          label="榜单"
          items={[
            ["amount", "成交额前 10"],
            ["gainers", "涨幅前 10"],
          ]}
          value={mode}
          onChange={set}
        />
        <span className="meta">沪深京已留存样本</span>
      </div>
      <DataRows
        key={mode}
        caption="个股前十"
        heads={[
          "股票",
          "收盘价",
          "涨跌幅",
          "成交额",
          "近 30 日",
          byAmount ? "近 7 日入榜" : "已确认高度",
          "板型",
          "行业 / 题材",
          "自选",
        ]}
        rows={source}
        initialOrder={{ column: byAmount ? 3 : 2, direction: "desc" }}
        align={{ 6: "left", 7: "left", 8: "center" }}
        sortBy={[
          (r) => r.name,
          (r) => r.close,
          (r) => r.change_pct,
          (r) => r.amount,
          (r) => r.change_30d_pct,
          (r) =>
            byAmount
              ? activity(r, date).count
              : typeTag(r, data.snapshot_id, date)
                ? r.board_presentation?.height?.value
                : null,
          (r) => rankShape(r, date, data.snapshot_id, byAmount),
          (r) => rankTopic(tags(r), date),
          (r) =>
            watch.loaded && !watch.error
              ? Number(watch.ids.has(r.instrument_id))
              : null,
        ]}
        rowKey={(r) => r.instrument_id}
        cells={(r, _, sorted) => {
          const a = activity(r, date);
          const tag = typeTag(r, data.snapshot_id, date);
          return [
            <RankStock
              row={r}
              date={date}
              rows={sorted}
              label={byAmount ? "成交额前十" : "涨幅前十"}
              showHeight={false}
              onStock={onStock}
            />,
            num(r.close),
            <Change value={r.change_pct} />,
            amount(r.amount),
            <Change value={r.change_30d_pct} />,
            byAmount ? (
              <button
                type="button"
                className="link"
                onClick={() => open("active")}
                title={a.coverage + " · " + a.reason}
              >
                {a.count == null
                  ? "待核"
                  : (a.complete ? "" : "已观察 ") + a.count + " 次"}
              </button>
            ) : (
              tag?.label || "—"
            ),
            <RankTags
              r={r}
              date={date}
              head={data.snapshot_id}
              showHeight={byAmount}
            />,
            <RelatedTags row={tags(r)} date={date} scope="dated" compact />,
            <WatchlistButton
              compact
              instrumentId={r.instrument_id}
              observedDate={date}
            />,
          ];
        }}
      />
      <Fold title="表头与统计口径" meta="仅对本榜重排">
        <div className="pad stack">
          <p>
            按所选日已留存的沪深京样本选出前十。收盘为当日未复权报价，成交额按元折算，涨跌幅为百分数。近
            30 日收益使用后端核验的交易日窗口。
          </p>
          <p>
            单击表头只重排已入选的股票。近 7
            日次数来自成交额榜，缺档只列已观察的次数。板型、确认高度和量能分别核验，悬停可查看依据。
          </p>
        </div>
      </Fold>
    </>
  );
}

export function LimitStrip({
  data,
  date,
  open,
}: {
  data: Row | null;
  date: string;
  open: (sheet: Sheet) => void;
}) {
  const s = data
    ? summarizeLadderFeedback(
        [
          ...boundFeedback(data.feedback, date, data.snapshot_id),
          ...boundFeedback(data.first_board_feedback, date, data.snapshot_id),
        ],
        date,
        data.snapshot_id,
      )
    : null;
  const broken = brokenBoardPeriod(
    brokenBoardContext(data?.broken_board_analysis, date, data?.snapshot_id)
      ?.current,
  );
  const first = boundFeedback(
    data?.seal_funds_top5,
    date,
    data?.snapshot_id,
  )[0];
  const most = boundFeedback(data?.divergence, date, data?.snapshot_id)[0];
  const entries = [
    [
      "feedback",
      <Change value={s?.average} />,
      s && s.total
        ? "昨首板与连板 " + s.total + " 只 · 已知 " + s.known + " 只"
        : "样本待核",
      "昨日涨停样本今日平均",
    ],
    [
      "broken",
      shareText(broken.rate, 1),
      "收盘未封 " +
        integer(broken.broken) +
        " 只 / 触板 " +
        integer(broken.touch) +
        " 只",
      "收盘炸板比例",
    ],
    [
      "brokenFive",
      finite(most?.open_times) ? integer(most.open_times) + " 次" : "—",
      (most?.name || "未核") + " · 已留存样本",
      "炸板池前五 · 开板最多",
    ],
    [
      "sealFive",
      amount(first?.seal_money),
      (first?.name || "未核") + " · 单次快照",
      "封单前五 · 金额最高",
    ],
  ] as const;
  return (
    <section className="card" data-desk-section="封板与次日反馈">
      <Head title="封板与次日反馈">
        <button type="button" className="link" onClick={() => open("active")}>
          成交额榜近 7 日活跃 <ArrowUpRight size={15} />
        </button>
      </Head>
      <div className="ebeams" aria-label="封板与反馈">
        {entries.map(([k, value, meta, title]) => (
          <button
            type="button"
            key={k}
            className="ebeam"
            onClick={() => open(k)}
          >
            <span className="row m-label">
              {title}
              <ArrowUpRight size={14} />
            </span>
            <b className="num">{value}</b>
            <span className="meta">{data ? meta : "读取留存摘要…"}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
// Native tab scrolling doesn't account for the pinned name or the sticky footer.
function revealRankControl({
  currentTarget: body,
  target,
}: FocusEvent<HTMLDivElement>) {
  if (!target.matches(":focus-visible") || target.closest(".ui-actions"))
    return;
  const rect = target.getBoundingClientRect();
  const gap = 6; // 3px outline and 2px offset, plus rounding.
  const cell = target.closest<HTMLTableCellElement>("th, td");
  const grid = cell?.closest<HTMLElement>(".table-pinned");
  const first = cell?.parentElement?.firstElementChild;
  if (grid && first && cell !== first && grid.scrollWidth > grid.clientWidth) {
    const left = first.getBoundingClientRect().right + gap;
    const right = grid.getBoundingClientRect().left + grid.clientWidth - gap;
    if (rect.left < left) grid.scrollLeft += rect.left - left;
    else if (rect.right > right) grid.scrollLeft += rect.right - right;
  }
  const footer = body.querySelector(":scope > .ui-actions");
  if (!footer) return;
  const top = body.getBoundingClientRect().top + gap;
  const bottom = footer.getBoundingClientRect().top - gap;
  if (rect.height > bottom - top) return;
  if (rect.top < top) body.scrollTop += rect.top - top;
  else if (rect.bottom > bottom) body.scrollTop += rect.bottom - bottom;
}

export function RankSheet({
  data,
  date,
  onStock,
  sheet,
  mode,
  set,
  open,
  close,
  error,
  retry,
}: {
  data: Row | null;
  date: string;
  onStock: OpenStock;
  sheet: Sheet;
  mode: RankView;
  set: (v: RankView) => void;
  open: (s: Sheet) => void;
  close: () => void;
  error: string;
  retry: () => void;
}) {
  const args = { date, onStock };
  const five = sheet === "brokenFive" || sheet === "sealFive";
  return (
    <Modal
      title={labels[sheet] + (sheet === "active" ? "" : " · " + date)}
      escapeUnderStock
      onClose={close}
      wide={sheet !== "broken" && sheet !== "active"}
    >
      <div className="modal-body ui-view ui-ranks" onFocus={revealRankControl}>
        <div className="stack" key={five ? "five" : sheet}>
          {error ? (
            <ErrorBox message={error} retry={retry} />
          ) : !data ? (
            <Loading />
          ) : sheet === "feedback" ? (
            <CloseFeedback {...args} data={data} StockCell={RankStock} />
          ) : sheet === "ranking" ? (
            <Ranking data={data} {...args} mode={mode} set={set} open={open} />
          ) : sheet === "active" ? (
            <Activity {...args} data={data} />
          ) : sheet === "broken" ? (
            <BrokenStructure date={date} data={data} />
          ) : (
            <CloseFive
              {...args}
              data={data}
              StockCell={RankStock}
              which={sheet === "sealFive" ? "seal" : "broken"}
              set={(k) => open(k === "seal" ? "sealFive" : "brokenFive")}
            />
          )}
        </div>
        <DialogFoot close={close}>
          {sheet === "feedback" && (
            <a
              className="btn"
              href={marketPageLink("emotion", date)}
              onClick={close}
            >
              看同日市场情绪
            </a>
          )}
          {five && (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => open("broken")}
              >
                查看炸板结构
              </button>
              <a
                className="btn"
                href={marketPageLink("ladder", date)}
                onClick={close}
              >
                看涨停梯队
              </a>
            </>
          )}
          {sheet === "broken" && (
            <>
              <button
                type="button"
                className="btn gold"
                onClick={() => open("brokenFive")}
              >
                炸板池前五
              </button>
              <a
                className="btn"
                href={marketPageLink("emotion", date)}
                onClick={close}
              >
                市场情绪
              </a>
            </>
          )}
          {(sheet === "active" || five) && (
            <button
              type="button"
              className="btn"
              onClick={() => open("ranking")}
            >
              返回个股榜单
            </button>
          )}
        </DialogFoot>
      </div>
    </Modal>
  );
}
