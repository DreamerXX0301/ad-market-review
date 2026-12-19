/** 34-themes. Counts, stock moves and shares always belong to the same saved point. */
import ReplayLink from "./DeskReplay";
import { useContext, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpRight, CalendarRange } from "lucide-react";
import { Modal } from "../../components/UI";
import { amount, integer, num } from "../../lib/format";
import {
  frontRowTitle,
  pendingFrontStock,
  type ThemeData,
} from "../market/ReviewThemes";
import {
  placementLabel,
  placementTime,
} from "../market/dailyMainlinePresentation";
import { Change, Fold, Metrics, Note, DialogFoot } from "./Prototype";
import { stageLabel } from "./navigation";
import { createStockNavigation } from "../../components/stockNavigation";
import type { OpenStock } from "./DeskRanks";
import { DeskSessionContext } from "./DeskSession";
import ThemeStock from "./DeskThemeStock";
import { verifiedPoint } from "./dayWindowData";
import { replaySelection } from "./replayData";

type Row = ThemeData["items"][number];
type Branch = Row["branches"][number];
type Stock = Row["dropped"][number];
const branchStocks = (branch: Branch) => [
  ...branch.stocks,
  ...(branch.more_stocks ?? []),
];
const tall = (n: number | null) => (n ? integer(n) + " 板" : "—");
const share = (v: number) => (Number.isFinite(v) ? num(v, 1) + "%" : "—");
// Pointer activation doesn't focus buttons in every browser. Give each
// nested dialog a stable return target before its open handler runs.
function rememberTrigger(event: MouseEvent<HTMLButtonElement>) {
  event.currentTarget.focus({ preventScroll: true });
}
function FrontFeedback({ stock: s }: { stock: Stock }) {
  return (
    <span className="wrap">
      {s.state === "limit_down" ? (
        <b className="dn">跌停</b>
      ) : s.change_pct != null && s.change_pct <= -5 ? (
        <b className="tag amber">大跌</b>
      ) : null}
      <Change value={s.change_pct} />
      {s.state === "normal" && <small>未封</small>}
      {pendingFrontStock(s) && <small>状态待核</small>}
    </span>
  );
}

export default function DeskBranches({
  data,
  selected,
  change,
  history,
  onStock,
  onBrowseClose,
  replay,
  alternatives,
}: {
  data?: ThemeData | null;
  selected?: string;
  change: (k: string) => void;
  history: (k: string) => void;
  onStock?: (code: string) => void;
  onBrowseClose?: OpenStock;
  replay?: boolean;
  alternatives?: ReactNode;
}) {
  const session = useContext(DeskSessionContext);
  const [detail, inspect] = useState<{
    stock: Stock;
    branch?: Branch;
    scope: string;
  }>();
  const [source, showSource] = useState<string>();
  const identity = JSON.stringify([
    data?.point.date,
    data?.point.slot,
    data?.point.snapshot_id,
  ]);
  const adjusted = source !== identity && !!data?.display_items;
  const items = adjusted ? data?.display_items : data?.items;
  const r = items?.find((t) => t.key === selected) || items?.[0];
  const mode = data?.display_items && (
    <div className="spread">
      <strong>{adjusted ? "归类后名单" : "来源归类"}</strong>
      <button
        type="button"
        className="btn small"
        onClick={() => showSource(adjusted ? identity : undefined)}
      >
        {adjusted ? "查看来源归类" : "查看归类后名单"}
      </button>
    </div>
  );
  if (!data || data.state !== "available" || !r)
    return (
      <div className="ui-view">
        <div className="stack">
          {mode}
          <Note warm>
            {data?.reason || "本档缺少匹配的题材证据，不改用其他时点。"}
          </Note>
          {alternatives}
          {data && data.state === "empty" && (
            <button className="btn" onClick={() => history("")}>
              跨日演变
            </button>
          )}
        </div>
      </div>
    );
  const { point } = data,
    intraday = point.slot !== "close",
    prev = r.prior != null ? data.previous : null;
  const frontTitle = frontRowTitle(intraday, r.dropped);
  const pending = r.dropped.filter(pendingFrontStock).length;
  const peak = Math.max(1, ...r.branches.map((x) => x.sealed)),
    t = r.turnover;
  const scope = JSON.stringify([identity, r.key, adjusted]);
  // Only the close review supplies a list-aware drawer. Exclude unidentified
  // rows from stepping as well as from direct opens, without changing counts.
  const closeCalendar =
    !intraday &&
    verifiedPoint(point) &&
    (!session || session.dates.includes(point.date))
      ? [point.date]
      : null;
  const canOpenClose = (s: Stock) =>
    !!closeCalendar && !!replaySelection(point, s.instrument_id, closeCalendar);
  const openClose = (
    stock: Stock,
    branch?: Branch,
    entry: "profile" | "chart" = "profile",
  ) => {
    if (!canOpenClose(stock)) return;
    if (!onBrowseClose) return onStock?.(stock.instrument_id);
    onBrowseClose(
      stock.instrument_id,
      createStockNavigation(
        (branch ? branchStocks(branch) : r.dropped).filter(canOpenClose),
        {
          source: "market",
          entry,
          scopeKey: [
            "close",
            point.snapshot_id,
            r.key,
            branch?.key ?? "dropped",
          ].join(":"),
          label: r.name + " · " + (branch?.name ?? frontTitle),
          asOf: point.date,
          maxChartDate: point.date,
        },
      ),
    );
  };
  function stockActions(s: Stock, b?: Branch) {
    const close = canOpenClose(s);
    const name =
      intraday || (close && (onStock || onBrowseClose)) ? (
        <button
          type="button"
          className="link ink"
          title={
            s.instrument_id + " · " + point.date + " " + stageLabel(point.slot)
          }
          aria-label={s.name + (intraday ? " 查看本档" : " 查看收盘资料")}
          onClickCapture={rememberTrigger}
          onClick={() => {
            if (intraday) inspect({ stock: s, branch: b, scope });
            else openClose(s, b);
          }}
        >
          {s.name}
          <ArrowUpRight size={13} />
        </button>
      ) : (
        s.name
      );
    return close && onBrowseClose ? (
      <span className="ev-stock">
        {name}
        <button
          type="button"
          className="rp-open rp-open-compact"
          aria-label={"K 线 · " + s.name + " · " + point.date + " 收盘"}
          title={s.name + " · " + point.date + " 收盘 · 同组翻股"}
          onClickCapture={rememberTrigger}
          onClick={() => openClose(s, b, "chart")}
        >
          K 线
        </button>
      </span>
    ) : (
      <ThemeStock at={point} stock={s}>
        {name}
      </ThemeStock>
    );
  }
  function stockRow(s: Stock, b?: Branch) {
    const promo =
      b &&
      prev?.slot === "close" &&
      prev.date < point.date &&
      b.prior != null &&
      s.prior_height != null &&
      s.prior_height > 0 &&
      s.height === s.prior_height + 1;
    return (
      <div className="spread ev-quote-row" key={s.instrument_id}>
        <div className="wrap">
          {stockActions(s, b)}
          {promo && (
            <span className="tag amber">{intraday ? "暂晋级" : "晋级"}</span>
          )}
          {s.manual_override && (
            <span
              className="tag amber"
              title={placementTime(s.manual_override)}
            >
              {s.manual_override.inherited ? "连板沿用" : "手工归类"}
            </span>
          )}
        </div>
        <span className="wrap">
          <span>{b ? tall(s.height) : "原 " + tall(s.prior_height)}</span>
          {b ? <Change value={s.change_pct} /> : <FrontFeedback stock={s} />}
        </span>
      </div>
    );
  }
  return (
    <div className="ui-view" data-ui-page="branches">
      <div className="stack">
        <div className="spread">
          <strong>
            {point.date}　{stageLabel(point.slot)}
          </strong>
          <span className="meta">
            原档可知于 {point.available_at?.slice(11, 19) || "待核"}　·　
            {replay ? "事后回放" : "原档留存"}
          </span>
        </div>
        {mode}
        {adjusted && (
          <Note>
            含事后录入或连板沿用的手工标签。只调整收盘展示，不改原档、成分或已冻结的判断。
          </Note>
        )}
        <div className="dialognav" role="group" aria-label="题材">
          {items!.map((v) => (
            <button
              className={"pill" + (v.key === r.key ? " on" : "")}
              type="button"
              key={v.key}
              aria-pressed={v.key === r.key}
              onClick={() => change(v.key)}
            >
              {v.name}
              {items!.some(
                (other) => other.name === v.name && other.key !== v.key,
              ) && " · " + v.basis}
            </button>
          ))}
        </div>
        <div className="spread">
          <div className="wrap">
            <h3>{r.name}</h3>
            <span className="tag amber">{r.status}</span>
            <span className="meta">
              {r.basis}　·　
              {prev
                ? "对比 " + prev.date.slice(5) + " " + stageLabel(prev.slot)
                : "暂无可比档"}
            </span>
          </div>
          {!r.adjusted && (
            <button
              type="button"
              className="btn small gold"
              onClick={() => history(r.key)}
            >
              <CalendarRange size={16} />
              跨日演变
            </button>
          )}
        </div>
        <p>{r.headline}</p>
        <Metrics
          rows={[
            [
              intraday ? "本档暂封" : "收盘涨停",
              (prev ? integer(r.prior) + " → " : "") +
                integer(r.sealed) +
                " 只",
            ],
            ["最高板", tall(r.highest)],
            [
              intraday ? "日内累计成交额" : "全日成交额",
              t ? amount(t.amount) : "待核",
              t
                ? t.basis +
                  " " +
                  integer(t.members) +
                  " 只 · 前档 " +
                  amount(t.prior_amount)
                : "无可比金额",
            ],
          ]}
        />
        <div className="spread">
          <b>分支封板梯队</b>
          <span className="meta">横条与本题材最大分支等比例</span>
        </div>
        <div className="branch-tiles" key={r.key}>
          {r.branches.map((b) => (
            <div key={b.key} className="branch-box">
              <div className="spread">
                <h3>{b.name}</h3>
                <b>
                  {prev && b.prior != null ? integer(b.prior) + " → " : ""}
                  {integer(b.sealed)} 只
                </b>
              </div>
              <div className="branch-bar" aria-hidden="true">
                {[b.first, b.second, b.high].map((n, i) => (
                  <i key={i} style={{ width: (n / peak) * 100 + "%" }} />
                ))}
              </div>
              <div className="branch-key">
                <span>首板 {integer(b.first)}</span>
                <span>二板 {integer(b.second)}</span>
                <span>三板及以上 {integer(b.high)}</span>
              </div>
              <p className="sub">
                {prev && b.prior != null
                  ? "新进 " +
                    integer(b.added) +
                    "　保留 " +
                    integer(b.kept) +
                    "　移出 " +
                    integer(b.lost)
                  : "名单变化待核"}
              </p>
              {t && b.turnover && (
                <div className="sub">
                  成交占比　{share(b.turnover.prior_pct)} →{" "}
                  {share(b.turnover.pct)}
                  <br />
                  成交额　{amount(b.turnover.prior_amount)} →{" "}
                  {amount(b.turnover.amount)}
                </div>
              )}
              <hr className="divider" />
              {b.stocks.length || b.more_stocks?.length ? (
                branchStocks(b).map((s) => stockRow(s, b))
              ) : (
                <span className="meta">
                  {b.sealed ? "代表股待核" : "暂无封板"}
                </span>
              )}
            </div>
          ))}
        </div>
        {prev && r.dropped.length > 0 && (
          <Fold
            key={r.key + "-drop"}
            title={frontTitle}
            meta={
              r.dropped.length +
              " 只" +
              (pending ? " · " + pending + " 只待核" : "")
            }
          >
            <div className="theme-evidence">
              {r.dropped.map((s) => (
                <div className="ev-feedback" key={s.instrument_id}>
                  {stockRow(s)}
                  {pendingFrontStock(s) && s.reason && (
                    <p className="sub">{s.reason}</p>
                  )}
                </div>
              ))}
            </div>
          </Fold>
        )}
        <Fold
          key={r.key + "-why"}
          title="统计范围与涨停原因"
          meta={r.adjusted ? "归类日期与原档" : "原档证据"}
        >
          <div className="theme-evidence">
            {r.evidence.length > 0 && (
              <div className="ev-scope">
                {r.evidence.map((e, i) => (
                  <p className="sub" key={i}>
                    {e}
                  </p>
                ))}
              </div>
            )}
            {r.branches.flatMap((b) =>
              branchStocks(b).map((s) => (
                <div className="ev-cause" key={b.key + s.instrument_id}>
                  <div className="ev-subject">
                    {stockActions(s, b)}
                    <span className="meta">{b.name}</span>
                  </div>
                  <div className="ev-reason">
                    {s.manual_override && (
                      <p className="sub">
                        {placementLabel(s.manual_override)} ·{" "}
                        {placementTime(s.manual_override)}
                      </p>
                    )}
                    <p className="sub">{s.reason || "本档原因待核"}</p>
                  </div>
                </div>
              )),
            )}
          </div>
        </Fold>
        {data.baseline_note && <Note>{data.baseline_note}</Note>}
        <Note>
          {r.caution} 新进指封板名单变化，可包含连板股。不同题材成员可能重叠。
          {intraday && "暂封仍可能打开。点股名看本档，点 K 线按本档看图。"}
        </Note>
      </div>
      {detail?.scope === scope && (
        <Modal
          title={detail.stock.name + " · " + stageLabel(point.slot)}
          onClose={() => inspect(undefined)}
          escapeUnderStock
        >
          <div className="modal-body ui-view" data-ui-page="branch-proof">
            <div className="stack">
              <div className="spread">
                <span className="mono">{detail.stock.instrument_id}</span>
                {detail.branch ? (
                  <Change value={detail.stock.change_pct} />
                ) : (
                  <FrontFeedback stock={detail.stock} />
                )}
              </div>
              <dl className="dl">
                <dt>本档题材</dt>
                <dd>
                  {r.name} · {detail.branch?.name || frontTitle}
                </dd>
                <dt>采集日期</dt>
                <dd>{point.date}</dd>
                <dt>可知于</dt>
                <dd>{point.available_at?.slice(11, 19) || "待核"}</dd>
                <dt>前档高度</dt>
                <dd>{tall(detail.stock.prior_height)}</dd>
                <dt>本档状态</dt>
                <dd>
                  {detail.branch
                    ? "暂封 · " + tall(detail.stock.height)
                    : pendingFrontStock(detail.stock)
                      ? "待核"
                      : detail.stock.state === "limit_down"
                        ? "跌停"
                        : "未封板"}
                </dd>
              </dl>
              <Note>
                {detail.stock.reason || "本档原因待核，不使用后续留档补齐。"}
              </Note>
              <ReplayLink
                point={point}
                id={detail.stock.instrument_id}
                name={detail.stock.name}
              />
            </div>
            <DialogFoot close={() => inspect(undefined)} label="返回分支" />
          </div>
        </Modal>
      )}
    </div>
  );
}
