/** 53-replay. Only an explicit switch in this dialog can move the
 * observation to another frame or to the formal close. */
import { useContext, useState, type MouseEvent } from "react";
import { ArrowRight, ChartCandlestick, History } from "lucide-react";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { compactQuantity, integer, num, tone } from "../../lib/format";
import type { NoonChartPreview } from "../../components/noonChartPreview";
import { Modal, ErrorBox, Loading } from "../../components/UI";
import { DeskSessionContext } from "./DeskSession";
import {
  checkedFrame,
  replayBars,
  replayFrames,
  replaySelection,
  reviewCloseSelection,
  type ReplayAnchor,
  type ReplaySelection,
} from "./replayData";
import { type Period, periods } from "./deskData";
import { stages, stageLabel } from "./navigation";
import { studyPlot, type StudyPlot } from "./researchData";
import { Change, DataRows, DialogFoot, Fold, Note } from "./Prototype";
import IndexChart from "./IndexChart";
import "./DeskOverview.css";
import "./DeskReplay.css";

type Props = {
  point: ReplayAnchor;
  selected?: ReplayAnchor;
  id: string;
  name: string;
  compact?: boolean;
};
function rememberTrigger(event: MouseEvent<HTMLButtonElement>) {
  event.stopPropagation();
  // Pointer activation doesn't focus buttons in every browser. Both Modal and
  // StockDrawer capture the active element when they take over the keyboard.
  event.currentTarget.focus({ preventScroll: true });
}

function FullChartButton({
  id,
  name,
  compact,
  chart,
  caption,
  secondary,
}: Pick<Props, "id" | "name" | "compact"> & {
  chart: ReplaySelection;
  caption?: string;
  secondary?: boolean;
}) {
  const session = useContext(DeskSessionContext)!;
  const label = caption ?? (compact ? "K 线" : "完整 K 线");
  const { date, time } = chart.replayPoint;
  return (
    <button
      type="button"
      className={
        "rp-open" +
        (compact ? " rp-open-compact" : "") +
        (secondary ? " rp-proof" : "")
      }
      aria-label={label + " · " + name + " · " + date + " " + time}
      title={
        name +
        " · " +
        date +
        " " +
        time +
        (time === "收盘"
          ? " · 正式 K 线与指标"
          : " · 回看当时快照，末根临时柱不计入正式指标")
      }
      onClick={(event) => {
        rememberTrigger(event);
        session.onReplay(id, chart);
      }}
    >
      {label}
    </button>
  );
}

/** Use beside a stock name that already has its own action. No reads on mount. */
export function ReplayChartButton(props: Props) {
  return <ReplayEntry {...props} />;
}

export default function ReplayLink(props: Props) {
  return <ReplayEntry {...props} withReplay />;
}

function ReplayEntry({
  point,
  selected,
  id,
  name,
  compact,
  withReplay,
}: Props & { withReplay?: boolean }) {
  const session = useContext(DeskSessionContext);
  const [opened, show] = useState("");
  if (!session)
    return !withReplay ? null : compact ? (
      <span>{name}</span>
    ) : (
      <small className="meta">当前页面无法打开回放，保留本档证据。</small>
    );
  const chart = replaySelection(point, id, session.dates);
  if (!chart) {
    const missing =
      point.slot === "close" && !session.dates.includes(point.date)
        ? "收盘未发布"
        : "缺原档或前收";
    return (
      <span className="rp-links">
        {withReplay && compact && <span>{name}</span>}
        <small
          className="rp-unavailable"
          title="所选证券、原档或此前已发布行情无法核验"
        >
          {compact ? missing : "完整 K 线不可用 · " + missing}
        </small>
      </span>
    );
  }
  const closing = reviewCloseSelection(point, selected, id, session.dates);
  const inReview = selected?.slot === "close";
  const full = (
    <>
      {closing && (
        <FullChartButton
          id={id}
          name={name}
          compact={compact}
          chart={closing}
          caption="收盘 K 线"
        />
      )}
      <FullChartButton
        id={id}
        name={name}
        compact={compact}
        chart={chart}
        caption={
          inReview
            ? point.slot === "close"
              ? "收盘 K 线"
              : stageLabel(point.slot) + " 回放"
            : undefined
        }
        secondary={!!closing}
      />
    </>
  );
  if (!withReplay) return full;
  const key = JSON.stringify([id, point.date, point.slot, point.snapshot_id]);
  const trigger = (
    <button
      className={compact ? "link ink" : "btn solid"}
      type="button"
      title={id + " · 查看本档回放"}
      aria-haspopup="dialog"
      onClick={(event) => {
        rememberTrigger(event);
        show(key);
      }}
    >
      {compact ? (
        name
      ) : (
        <>
          <ChartCandlestick size={16} />
          {point.slot === "close"
            ? "查看收盘 K 线"
            : "查看" + stageLabel(point.slot) + " 回放"}
          <ArrowRight size={15} />
        </>
      )}
    </button>
  );
  return (
    <>
      {compact ? (
        <span className="rp-links">
          {trigger}
          {full}
        </span>
      ) : (
        <>
          {trigger}
          {full}
        </>
      )}
      {opened === key && (
        <ReplayChart
          key={key}
          point={point}
          id={id}
          name={name}
          close={() => show("")}
        />
      )}
    </>
  );
}

function ReplayChart({
  point,
  id,
  name,
  close,
}: Props & { close: () => void }) {
  const session = useContext(DeskSessionContext)!;
  const active = usePageActive();
  const [slot, choose] = useState(point.slot),
    [period, change] = useState<Period>("D");
  const date = point.date;
  const timeline = useApi<Row>(
    point.slot === "close"
      ? null
      : "/market/intraday?date=" + date + "&view=frames",
  );
  const frames = replayFrames(point, timeline.data);
  const canClose = session.dates.includes(date);
  const live = slot !== "close",
    which = slot === "noon" ? "午间" : "盘中";
  const at = live ? frames.get(slot) : point;
  const chart =
    at && replaySelection(at, id, session.dates, live ? undefined : "close");
  const end = chart?.asOf;
  const source = at && live && chart ? encodeURIComponent(at.snapshot_id) : "";
  const preview = useApi<NoonChartPreview>(
    source
      ? slot === "noon"
        ? "/market/noon/" +
          source +
          "/stocks/" +
          encodeURIComponent(id) +
          "/quote"
        : "/market/intraday/quotes/" + source + "/" + encodeURIComponent(id)
      : null,
  );
  const read = useApi<StudyPlot>(
    end
      ? "/market/desk/instrument-chart?" +
          new URLSearchParams({ date: end, instrument_id: id, period })
      : null,
  );
  const base = end ? studyPlot(read.data, id, end, period) : null;
  const snapshot = live && at ? checkedFrame(preview.data, at, id) : null;
  const data =
    base && base.kind === "stock"
      ? replayBars(base, id, period, snapshot)
      : null;
  const temp = data?.bars.at(-1)?.noon_provisional === true;
  const last = base?.quote,
    quote = live ? snapshot?.quote : last;
  const display = live ? snapshot?.quote?.latest_price : last?.close;
  const waiting =
    (!data && read.loading) || (live && !snapshot && preview.loading);
  const retry = () => {
    read.reload();
    if (live) preview.reload();
  };
  const label = stageLabel(slot);
  const options = stages.filter((stage) =>
    stage === "close" ? canClose : frames.has(stage),
  );
  const desc = !live
    ? "正式行情按观察日截止。"
    : period !== "D"
      ? "周 K 和月 K 只看正式行情，末柱不含当日快照。"
      : temp
        ? "虚线框内为" + which + "临时柱，均线只计算至前收。"
        : !last
          ? "前一交易日没有可核日 K，未叠加临时柱。"
          : "报价或前收不匹配，未叠加临时柱。";
  // A sticky table cell owns its own stacking context. Leave its DOM, but
  // retain the React parent layer, page activity and drawer handoff.
  if (!active) return null;
  return session.createPortal(
    <Modal
      title={name + "　" + id}
      wide
      escapeUnderStock
      onClose={close}
      actions={chart && <FullChartButton id={id} name={name} chart={chart} />}
    >
      <div className="modal-body ui-view" data-ui-page="replay">
        <article className="rp-page" data-replay={date + "-" + slot}>
          {point.slot !== "close" && (
            <div className="rp-tools">
              <div className="spread">
                <span className="rp-kicker">
                  <History size={15} />
                  观察日　{date}
                </span>
                {slot === point.slot ? (
                  canClose && (
                    <button
                      className="btn small"
                      type="button"
                      onClick={() => choose("close")}
                    >
                      对照正式收盘 <ArrowRight size={14} />
                    </button>
                  )
                ) : (
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => choose(point.slot)}
                  >
                    回到原档 {stageLabel(point.slot)}
                  </button>
                )}
              </div>
              <div
                className="rp-slots"
                role="group"
                aria-label="单独核对个股档位"
              >
                {options.map((s) => (
                  <button
                    key={s}
                    className={"pill" + (s === slot ? " on" : "")}
                    type="button"
                    aria-pressed={s === slot}
                    onClick={() => choose(s)}
                  >
                    {stageLabel(s)}
                  </button>
                ))}
              </div>
              {timeline.error && (
                <ErrorBox message={timeline.error} retry={timeline.reload} />
              )}
            </div>
          )}
          {!chart ? (
            <Note warm>快照、日期或前一行情日不匹配，未切到其他行情。</Note>
          ) : read.error || preview.error ? (
            <ErrorBox message={read.error || preview.error} retry={retry} />
          ) : waiting ? (
            <Loading />
          ) : !data ? (
            <Note warm>未找到属于所选证券和日期的正式行情。</Note>
          ) : (
            <>
              <div className="rp-strip" aria-live="polite">
                <div>
                  <small>
                    {live ? label + " · " + which + "价" : "收盘价"}
                  </small>
                  <div>
                    <b className={"num " + tone(quote?.change_pct)}>
                      {num(display)}
                    </b>
                    <Change value={quote?.change_pct} />
                  </div>
                  <small>
                    {live
                      ? snapshot
                        ? "采集至 " + snapshot.collected_end_at?.slice(11, 19)
                        : "当档报价待核"
                      : "按 " + date + " 核对"}
                  </small>
                </div>
                <div>
                  <small>正式行情截至</small>
                  <b>{end}</b>
                  <small>
                    {last
                      ? "收盘 " + num(last.close) + " 元"
                      : "该日无可核报价"}
                  </small>
                </div>
                <div>
                  <small>{live ? "当档成交额" : "成交额"}</small>
                  <b>{compactQuantity(quote?.amount)}</b>
                  <small>{live ? "开盘至本档累计" : "当日累计"}</small>
                </div>
              </div>
              {live && !snapshot && (
                <Note warm>
                  {(preview.data?.snapshot_id === at?.snapshot_id &&
                    preview.data?.reason) ||
                    "该证券、档位或价格未核验，未叠加当日快照。"}
                </Note>
              )}
              <div className="desk-home rp-plot">
                <IndexChart
                  key={[slot, period].join("-")}
                  replay={{ live, temporary: temp ? which : undefined }}
                  name={name}
                  id={id}
                  stock
                  date={chart.asOf}
                  data={data}
                  period={period}
                  change={change}
                  error=""
                  retry={retry}
                />
              </div>
              <p
                className={
                  "meta" + (live && period === "D" && !temp ? " rp-risk" : "")
                }
              >
                {desc}
                {live && " 切换只影响这张图。"}
              </p>
              <Fold
                key={slot + period}
                title="报价来源与数据表"
                meta={data.bars.length + " 根"}
              >
                <p className="sub">
                  {date}　{label}　·　未复权 · {periods[period]}。日 K
                  按实有报价，周月按周期。盘中与午间报价不参加正式指标。未留存的成交量保留未知。
                </p>
                <DataRows
                  sortBy={[
                    (r) => r.date,
                    (r) => r.open,
                    (r) => r.high,
                    (r) => r.low,
                    (r) => r.close,
                    (r) => r.change_pct,
                    (r) => r.amount,
                    (r) => r.volume,
                  ]}
                  initialOrder={{ column: 0, direction: "desc" }}
                  caption="回放图表行情"
                  heads={[
                    "交易日",
                    "开盘",
                    "最高",
                    "最低",
                    "收盘或当档",
                    "涨跌",
                    "成交额",
                    "成交量（股）",
                  ]}
                  rows={[...data.bars].reverse()}
                  rowKey={(r) => r.date}
                  cells={(r) => [
                    r.date + (r.noon_provisional ? " " + label + " 临时" : ""),
                    num(r.open),
                    num(r.high),
                    num(r.low),
                    num(r.close),
                    <Change value={r.change_pct} />,
                    compactQuantity(r.amount),
                    integer(r.volume),
                  ]}
                />
              </Fold>
            </>
          )}
        </article>
        <DialogFoot label="返回原处" close={close} />
      </div>
    </Modal>,
    document.body,
  );
}
