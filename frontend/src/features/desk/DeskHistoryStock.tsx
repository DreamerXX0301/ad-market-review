/** Individual evidence belongs to the selected cell. A chart is a separate, explicit action. */
import ReplayLink, { ReplayChartButton } from "./DeskReplay";
import { replaySelection } from "./replayData";
import { samePoint } from "./dayWindowData";
import { useContext, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Modal } from "../../components/UI";
import type { StockNavigation } from "../../components/stockNavigation";
import type { CloseStocks } from "../market/ReviewStock";
import type { History, Member } from "../market/themeHistoryData";
import type { TrackCell } from "../market/themeRoleData";
import { DeskSessionContext } from "./DeskSession";
import { stageLabel } from "./navigation";
import { Change, Note, DialogFoot } from "./Prototype";

export type Point = History["points"][number];
export type Quote = Pick<
  CloseStocks[string],
  "state" | "change_pct" | "reason"
> & {
  board_count?: number | null;
};
export type Proof = {
  at: Point;
  stock: Pick<Member, "name" | "instrument_id">;
  cell?: TrackCell;
  prior?: Member;
  quote?: Quote;
  quoteAt?: Point;
  asReplay?: boolean;
  closeDetail?: boolean;
  facts?: [string, ReactNode][];
  explanation?: string;
  returnLabel?: string;
};
export const stamp = (at: Point) =>
  at.date.slice(5) + " " + stageLabel(at.slot);
export const time = (at: Point) =>
  at.available_at && Number.isFinite(Date.parse(at.available_at))
    ? new Date(at.available_at).toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hourCycle: "h23",
      })
    : "待核";
export const sealed = (c: TrackCell): c is Pick<Member, "height" | "branch"> =>
  c !== null && typeof c === "object";
export const height = (n: number) => (n === 1 ? "首板" : n + " 板");
export function cellLabel(c: TrackCell, live: boolean, short = false) {
  if (c === null) return "待核";
  if (c === 0) return short ? "未封" : "已核未封";
  if (c === "outside")
    return short ? "题外" : (live ? "暂封" : "封板") + "，未归入本题材";
  return (
    (live ? "暂" : "") + height(c.height) + (short ? "" : " · " + c.branch)
  );
}
export function Feedback({ at, q }: { at: Point; q?: Quote }) {
  if (!q) return <small className="meta">未附本档报价</small>;
  const up = q.state === "limit_up",
    down = q.state === "limit_down";
  const label = up
    ? (at.slot === "close" ? "涨停" : "暂封") +
      (q.board_count ? " · " + height(q.board_count) : "")
    : down
      ? "跌停"
      : q.change_pct != null && q.change_pct <= -5
        ? "大跌"
        : "";
  return (
    <span className="wrap">
      {label && (
        <span
          className={"tag " + (up ? "ec-up" : down ? "ec-down" : "ec-fall")}
        >
          {label}
        </span>
      )}
      {q.state === "unknown" && (
        <small title={q.reason || undefined}>状态待核</small>
      )}
      <Change value={q.change_pct} />
    </span>
  );
}
export default function DeskHistoryStock({
  proof,
  title,
  back,
}: {
  proof: Proof;
  title: string;
  back: () => void;
}) {
  const session = useContext(DeskSessionContext);
  const { at, stock, prior, cell, quote, quoteAt = at } = proof;
  const live = at.slot !== "close",
    date = quoteAt.date;
  const separate = !!proof.quoteAt && !samePoint(at, quoteAt);
  const navigation: StockNavigation = {
    source: "market",
    entry: "profile",
    scopeKey: "history/" + quoteAt.snapshot_id + "/" + stock.instrument_id,
    label: title + " · " + stamp(quoteAt),
    asOf: date,
    maxChartDate: date,
    items: [{ id: stock.instrument_id, name: stock.name }],
  };
  return (
    <Modal
      title={stock.name + " · " + stamp(at)}
      onClose={back}
      escapeUnderStock
    >
      <div className="modal-body ui-view" data-ui-page="history-proof">
        <div className="stack">
          <div className="spread">
            <b>{title}</b>
            <span className="mono muted">{stock.instrument_id}</span>
          </div>
          <dl className="dl">
            <dt>交易日</dt>
            <dd>{at.date}</dd>
            <dt>观察档位</dt>
            <dd>{stageLabel(at.slot)}</dd>
            <dt>可知时间</dt>
            <dd>{time(at)}</dd>
            {prior && (
              <>
                <dt>昨收分支</dt>
                <dd>{prior.branch}</dd>
                <dt>昨收高度</dt>
                <dd>{height(prior.height)}</dd>
              </>
            )}
            {cell !== undefined &&
              (sealed(cell) ? (
                <>
                  <dt>封板情况</dt>
                  <dd>{live ? "本档暂封" : "收盘封板"}</dd>
                  <dt>当档分支</dt>
                  <dd>{cell.branch}</dd>
                  <dt>当档高度</dt>
                  <dd>{height(cell.height)}</dd>
                </>
              ) : (
                <>
                  <dt>封板情况</dt>
                  <dd>{cellLabel(cell, live)}</dd>
                </>
              ))}
            {proof.facts?.flatMap(([k, v]) => [
              <dt key={k}>{k}</dt>,
              <dd key={k + "-value"}>{v}</dd>,
            ])}
          </dl>
          {(quote || proof.quoteAt) && (
            <div className="spread">
              <b>{stamp(quoteAt)} · 本档反馈</b>
              <Feedback at={quoteAt} q={quote} />
            </div>
          )}
          {quote?.state === "unknown" && quote.reason && (
            <p className="sub">{quote.reason}</p>
          )}
          <Note>
            {proof.explanation ||
              "这里只显示所选格的证据。名单按末档选取，不能用后来的入选身份解释当天的表现。"}
          </Note>
          {separate && (
            <div className="spread">
              <b>证据日 · {stamp(at)}</b>
              <ReplayChartButton
                id={stock.instrument_id}
                name={stock.name}
                point={at}
              />
            </div>
          )}
          {separate && <b>反馈日 · {stamp(quoteAt)}</b>}
          {quoteAt.slot !== "close" || proof.asReplay ? (
            <ReplayLink
              id={stock.instrument_id}
              name={stock.name}
              point={quoteAt}
            />
          ) : (
            <ReplayChartButton
              id={stock.instrument_id}
              name={stock.name}
              point={quoteAt}
            />
          )}
          {quoteAt.slot === "close" &&
            (!proof.asReplay || proof.closeDetail) &&
            (proof.closeDetail !== false &&
            session &&
            replaySelection(quoteAt, stock.instrument_id, session.dates) ? (
              <button
                className="btn solid"
                type="button"
                onClick={() =>
                  session.onChart(stock.instrument_id, date, navigation)
                }
              >
                另看 {date} 收盘资料 <ArrowRight size={15} />
              </button>
            ) : (
              <small className="meta">
                本档未附可核的当日收盘资料，保留原档证据。
              </small>
            ))}
        </div>
        <DialogFoot close={back} label={proof.returnLabel || "返回"} />
      </div>
    </Modal>
  );
}
