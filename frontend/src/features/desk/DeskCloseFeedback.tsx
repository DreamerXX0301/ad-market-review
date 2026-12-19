/** 20-close, shared between the closing overview and the emotion page. */
import { useStockTopics } from "./useStockTopics";
import RelatedTags from "./RelatedTags";
import { relatedTopics, relationshipSample } from "./relatedTopics";
import { useApi, type Row } from "../../lib/api";
import { integer, num, amount } from "../../lib/format";
import {
  brokenBoardContext,
  brokenBoardDrawdown,
  brokenBoardFeedback,
  brokenBoardPeriod,
} from "../market/brokenBoardPresentation";
import { previousBoardHeight } from "../market/boardPresentation";
import { summarizeLadderFeedback } from "../market/ladderFeedbackSummary";
import { finite } from "./deskData";
import { boundFeedback, shareText } from "./moodData";
import { BreadthBar, Change, DataRows, Metrics, Note, Seg } from "./Prototype";
import { boardTags } from "../market/boardPresentation";
import { ErrorBox, Loading } from "../../components/UI";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";

type Props = {
  data: Row;
  date: string;
  onStock: OpenStock;
  StockCell?: typeof StockName;
};
const level = (height: number | null) =>
  height == null ? "待核" : height === 1 ? "首板" : height + " 板";
export function CloseFeedback({
  date,
  data,
  onStock,
  StockCell = StockName,
}: Props) {
  const snapshot = data.snapshot_id;
  const multi = boundFeedback(data.feedback, date, snapshot),
    first = boundFeedback(data.first_board_feedback, date, snapshot);
  const all = [...multi, ...first],
    s = summarizeLadderFeedback(all, date, snapshot);
  const height = (r: Row) => previousBoardHeight(r, date, snapshot);
  const days = new Set(all.map((r) => r.previous_board_date).filter(Boolean));
  const coverage = data.first_board_feedback_coverage;
  if (!all.length)
    return (
      <Note warm>
        {coverage?.reason || "前一交易日的已核验样本暂不可用，不能按零只计算。"}
      </Note>
    );
  return (
    <>
      <div className="card">
        <Metrics
          rows={[
            ["昨日已核样本", s.total + " 只", "其中未知 " + s.unknown + " 只"],
            [
              "平均涨幅",
              <Change value={s.average} />,
              "可比 " + s.known + " 只",
            ],
            ["涨幅中位数", <Change value={s.median} />],
            ["回落至少 5%", <span className="dn">{s.sharpDecline} 只</span>],
          ]}
        />
        <div className="padx pb">
          <BreadthBar counts={s} />
        </div>
      </div>
      {coverage?.reason && <Note warm>{coverage.reason}</Note>}
      <div className="spread">
        <h3>按昨日板高分组</h3>
        <span className="tag">
          {days.size === 1 ? [...days][0] : "昨日高度待核"} → {date}
        </span>
      </div>
      <DataRows
        initialOrder={{ column: 0, direction: "desc" }}
        sortBy={[
          (r) => r.height,
          (r) => r.total,
          (r) => r.up,
          (r) => r.down,
          (r) => r.flat,
          (r) => r.unknown,
          (r) => r.average,
          (r) => r.median,
        ]}
        caption="昨日首板及连板反馈"
        heads={[
          "昨日高度",
          "样本数",
          "上涨",
          "下跌",
          "平盘",
          "未知",
          "平均涨幅",
          "中位数",
        ]}
        rows={s.heights}
        rowKey={(r) => String(r.height)}
        cells={(r) => [
          level(r.height),
          r.total,
          <span className="up">{r.up}</span>,
          <span className="dn">{r.down}</span>,
          r.flat,
          r.unknown,
          <Change value={r.average} />,
          <Change value={r.median} />,
        ]}
      />
      <div className="spread">
        <h3>昨日二板及以上 · {multi.length} 只</h3>
      </div>
      <DataRows
        initialOrder={{ column: 1, direction: "desc" }}
        sortBy={[(r) => r.name, height, (r) => r.change_pct, (r) => r.feedback]}
        caption="连板明细"
        heads={["股票", "昨日板高", "今日涨幅", "当前状态"]}
        rows={multi}
        size={20}
        rowKey={(r) => r.instrument_id}
        cells={(r, _, ordered) => [
          <StockCell
            row={r}
            rows={ordered}
            onStock={onStock}
            date={date}
            snapshotId={snapshot}
            label="昨日连板反馈"
          />,
          level(height(r)),
          <Change value={r.change_pct} />,
          r.feedback,
        ]}
      />
      <Note>
        概览包含已核验的昨日首板。明细从二板开始，切换顺序不影响概览。均值和中位数只计已知涨幅。
      </Note>
    </>
  );
}

export function BrokenStructure({ date, data }: Pick<Props, "data" | "date">) {
  const s = brokenBoardContext(
    data.broken_board_analysis,
    date,
    data.snapshot_id,
  );
  if (!s) return <Note warm>所选日没有可核对的炸板档案。</Note>;
  const current = brokenBoardPeriod(s.current),
    dd = brokenBoardDrawdown(s.current);
  const prev = brokenBoardFeedback(s.previous_feedback, date, data.snapshot_id);
  const delta =
    s.comparison?.previous_date === prev.previousDate &&
    current.rate != null &&
    prev.valid
      ? s.comparison.broken_rate_delta_pp
      : null;
  return (
    <>
      <div className="card pad">
        <div className="spread">
          <h3>收盘炸板比例</h3>
          <span className="tag">{current.label}</span>
        </div>
        <b className="bigfigure">{shareText(current.rate, 1)}</b>
        <div className="sub">
          {prev.previousDate || "前日待核"} 至本日　
          {finite(delta)
            ? (delta > 0 ? "+" : "") + num(delta, 1) + " 个百分点"
            : "变动未核"}
        </div>
        {current.rate != null && (
          <div className="breadth-bar" aria-hidden="true">
            <i style={{ flex: current.up ?? 0 }} />
            <i style={{ flex: 0 }} />
            <i style={{ flex: current.broken ?? 0 }} />
          </div>
        )}
        {current.reason && <Note warm>{current.reason}</Note>}
        <dl className="dl">
          <dt>收盘涨停</dt>
          <dd className="up">{integer(current.up)} 只</dd>
          <dt>触板后收盘未封</dt>
          <dd>{integer(current.broken)} 只</dd>
          <dt>去重触板样本</dt>
          <dd>{integer(current.touch)} 只</dd>
          <dt>未核</dt>
          <dd>{integer(s.current?.unverified_count)} 只</dd>
          <dt>从最高点平均回落</dt>
          <dd>
            <Change value={dd.average} />
          </dd>
        </dl>
      </div>
      <h3>昨日炸板样本的今日反馈</h3>
      {prev.reason && <Note warm>{prev.reason}</Note>}
      <dl className="dl">
        <dt>今日可比 / 来源样本</dt>
        <dd>
          {integer(prev.validCount)} / {integer(prev.source)} 只
        </dd>
        <dt>上涨 / 平盘 / 下跌</dt>
        <dd>
          <span className="up">{integer(prev.up)}</span> / {integer(prev.flat)}{" "}
          / <span className="dn">{integer(prev.down)}</span>
        </dd>
        <dt>平均涨幅</dt>
        <dd>
          <Change value={prev.average} />
        </dd>
        <dt>中位数</dt>
        <dd>
          <Change value={prev.median} />
        </dd>
        <dt>今日涨停 / 跌停</dt>
        <dd>
          {integer(prev.limitUp)} / {integer(prev.limitDown)} 只
        </dd>
        <dt>跌幅至少 5% / 涨停反包比例</dt>
        <dd>
          {integer(prev.largeDrop)} 只 / {shareText(prev.returnLimitRate)}
        </dd>
      </dl>
      <Note>
        同日涨停池与炸板池按证券去重，以原始收盘核验。收盘未封数除以触板数得出比例。回封与最终炸板分开，每只股票只计一次。
      </Note>
    </>
  );
}
export function CloseFive({
  date,
  data,
  onStock,
  StockCell = StockName,
  which,
  set,
}: { which: "broken" | "seal"; set: (v: "broken" | "seal") => void } & Props) {
  const {
    data: extra,
    loading,
    error,
    reload,
  } = useApi<Row>(
    Array.isArray(data.divergence)
      ? null
      : "/market/overview?date=" + encodeURIComponent(date),
  );
  const full = Array.isArray(data.divergence) ? data : extra;
  const seal = which === "seal",
    label = seal ? "封单资金前五" : "炸板池前五";
  const sample = boundFeedback(
    seal ? full?.seal_funds_top5 : full?.divergence,
    date,
    data.snapshot_id,
  ).slice(0, 5);
  const classified = useStockTopics(
    date,
    sample.map((r) => r.instrument_id),
    data.snapshot_id,
  );
  const tags = (r: Row) => classified.data?.get(r.instrument_id) ?? r;
  if (loading && !full) return <Loading />;
  if (
    error ||
    !full ||
    full.date !== date ||
    full.snapshot_id !== data.snapshot_id
  )
    return (
      <ErrorBox
        message={error || "两份收盘档案不一致，未展示前五样本。"}
        retry={reload}
      />
    );
  const basis = seal ? "seal_money" : "open_times",
    metric = seal ? "封单金额" : "开板次数";

  return (
    <>
      <div className="spread">
        <Seg
          label="切换样本"
          items={[
            ["broken", "炸板池"],
            ["seal", "封单资金"],
          ]}
          value={which}
          onChange={set}
        />
      </div>
      <DataRows
        key={which}
        caption={label}
        heads={["股票", "今日涨幅", metric, "成交额", "板型", "行业 / 题材"]}
        initialOrder={{ column: 2, direction: "desc" }}
        align={{ 4: "left", 5: "left" }}
        sortBy={[
          (r) => r.name,
          (r) => r.change_pct,
          (r) => r[basis],
          (r) => r.amount,
          (r) => rankShape(r, date, data.snapshot_id),
          (r) => rankTopic(tags(r), date),
        ]}
        rows={sample}
        rowKey={(r) => r.instrument_id}
        cells={(r, _, ordered) => [
          <StockCell
            row={r}
            rows={ordered}
            label={label}
            date={date}
            onStock={onStock}
            showHeight={false}
          />,
          <Change value={r.change_pct} />,
          seal
            ? amount(r.seal_money)
            : finite(r.open_times)
              ? integer(r.open_times) + " 次"
              : "—",
          amount(r.amount),
          <RankTags r={r} date={date} head={data.snapshot_id} />,
          <RelatedTags row={tags(r)} date={date} scope="dated" compact />,
        ]}
      />
      <Note>
        {seal
          ? "单次收盘快照，金额无法反映盘中封单变化。"
          : "按开板次数、成交额选出的前五只。回封记录与收盘未封区分。"}
        排序只影响这五只，缺少的字段留空。
        {seal && full.seal_stability?.unavailable_reason}
      </Note>
    </>
  );
}

export function RankTags({
  r,
  date,
  head,
  showHeight = true,
}: {
  r: Row;
  date: string;
  head: string;
  showHeight?: boolean;
}) {
  const tags = boardTags(r, date, head, {
    boardText: true,
    feedback: true,
  }).filter((t) => showHeight || t.dimension !== "height");
  return tags.length ? (
    <div className="wrap rank-evidence">
      {tags.map((t) => (
        <span
          className={"tag" + (t.dimension === "height" ? " u" : "")}
          key={t.key}
          title={t.detail}
        >
          {t.label}
        </span>
      ))}
    </div>
  ) : (
    "—"
  );
}
export function rankShape(
  r: Row,
  date: string,
  head: string,
  showHeight = true,
) {
  return boardTags(r, date, head, { boardText: true, feedback: true })
    .filter((t) => showHeight || t.dimension !== "height")
    .map((t) => t.label)
    .join(" · ");
}
export function rankTopic(r: Row, date: string) {
  return relationshipSample(relatedTopics(r, date, "dated"), 3)
    .map((t) => t.name)
    .join(" · ");
}
