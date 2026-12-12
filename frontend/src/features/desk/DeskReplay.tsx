/** 53-replay. Only an explicit switch in this dialog can move the
 * observation to another frame or to the formal close. */
import { useContext, useState } from "react";
import { ArrowRight, ChartCandlestick, History } from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { compactQuantity, integer, num, tone } from "../../lib/format";
import type { NoonChartPreview } from "../../components/noonChartPreview";
import { Modal, ErrorBox, Loading } from "../../components/UI";
import { DeskSessionContext } from "./DeskSession";
import {
  checkedFrame,
  replayBars,
  replayFrames,
  replaySelection,
  type ReplayAnchor,
} from "./replayData";
import { type Period, periods } from "./deskData";
import { stages, stageLabel } from "./navigation";
import { studyPlot, type StudyPlot } from "./researchData";
import { Change, DataRows, DialogFoot, Fold, Note } from "./Prototype";
import IndexChart from "./IndexChart";
import "./DeskOverview.css";

type Props = {
  point: ReplayAnchor;
  id: string;
  name: string;
  compact?: boolean;
};
export default function ReplayLink({ point, id, name, compact }: Props) {
  const session = useContext(DeskSessionContext);
  const [opened, show] = useState("");
  const key = JSON.stringify([id, point.date, point.slot, point.snapshot_id]);
  if (!session || !replaySelection(point, id, session.dates))
    return compact ? (
      <span>{name}</span>
    ) : (
      <small className="meta">
        所选时点的原档或此前已发布行情不足，保留本档证据。
      </small>
    );
  return (
    <>
      {compact ? (
        <button
          className="link ink"
          type="button"
          title={id + " · 查看本档回放"}
          onClick={() => show(key)}
        >
          {name}
        </button>
      ) : (
        <button type="button" className="btn solid" onClick={() => show(key)}>
          <ChartCandlestick size={16} />
          {point.slot === "close"
            ? "查看收盘 K 线"
            : "查看" + stageLabel(point.slot) + " 回放"}
          <ArrowRight size={15} />
        </button>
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
  const at = live
    ? frames.get(slot)
    : canClose
      ? { date, slot, snapshot_id: "published" }
      : undefined;
  const chart = at && replaySelection(at, id, session.dates);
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
  return (
    <Modal title={name + "　" + id} wide escapeUnderStock onClose={close}>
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
                  open={() => session.onReplay(id, chart)}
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
    </Modal>
  );
}
