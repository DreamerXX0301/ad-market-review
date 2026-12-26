import { Institutions } from "../fuyao/StockSignals";
import { hosted } from "../../lib/deployment";
import { useEffect, useRef, useState } from "react";
import { ChartCandlestick, ChevronRight } from "lucide-react";
import { marketPageLink } from "../../components/marketViewDate";
import {
  ErrorBox,
  Loading,
  Modal,
  Status,
  Warnings,
  useToast,
} from "../../components/UI";
import {
  post,
  requestKey,
  useApi,
  usePageActive,
  type Row,
} from "../../lib/api";
import { amount, num, integer } from "../../lib/format";
import {
  dragonTigerHotStatistics,
  dragonTigerJobId,
  type DragonTigerBoard,
} from "../market/dragonTigerPresentation";
import { type DisclosureRow, type dragonArchive } from "./dragonData";
import { DataRows, DialogFoot, Fold, Metrics, Note } from "./Prototype";
import { finite } from "./deskData";

export const names: Record<DragonTigerBoard, string> = {
  all: "全部榜",
  org: "机构榜",
  hot_money: "游资榜",
};
export function FlowAmount({
  v,
  mark = false,
}: {
  v: unknown;
  mark?: boolean;
}) {
  if (!finite(v)) return <>—</>;
  return (
    <span
      className={mark ? (v > 0 ? "up" : v < 0 ? "dn" : "flat") : ""}
      title={num(v) + " 元"}
    >
      {amount(v)}
    </span>
  );
}

type Archive = ReturnType<typeof dragonArchive>;
type DetailProps = {
  date: string;
  data: Row;
  source: Archive;
  close: () => void;
};
export function DisclosureInfo({ date, data, source, close }: DetailProps) {
  const stats = dragonTigerHotStatistics(data);
  return (
    <Modal title={"来源记录 · " + date} onClose={close}>
      <div className="modal-body ui-view">
        <div className="stack">
          <Note>
            单日和三日榜分开，不跨榜相加。买卖额来自披露名单。缺少席位对手方向金额时，未知值保持为空。榜单金额按元存储，悬停可查看原值。
          </Note>
          <h3>身份或窗口尚未核实</h3>
          {source.unverified.length ? (
            source.unverified.map((r) => (
              <div className="ink-card" key={r.board + r.key}>
                <b>
                  {r.name || r.code}　
                  {r.source_range_days
                    ? r.source_range_days + " 日"
                    : "期间待核"}{" "}
                  · {names[r.board]}
                </b>
                <p className="sub mt8">
                  {r.range_reason ||
                    r.identity_reason ||
                    "身份或披露窗口尚未核实。"}
                </p>
              </div>
            ))
          ) : (
            <p className="sub">
              {data.availability?.available
                ? "本地榜单没有另列的未核记录。"
                : "本地没有当日可用榜单。"}
            </p>
          )}
          <h3>原始来源与覆盖</h3>
          {(["all", "org", "hot_money"] as const).map((k) => {
            const board = data.boards?.[k];
            return (
              <Fold
                key={k}
                title={names[k]}
                meta={
                  source.available(k)
                    ? integer(source.byBoard[k].length) + " 条来源记录"
                    : "暂不可用"
                }
              >
                <div className="pad stack">
                  <p>
                    {board?.source_concepts_basis ||
                      board?.reason ||
                      "来源概念不能作为当日历史成员关系。"}
                  </p>
                  <dl className="dl">
                    <dt>源标的统计</dt>
                    <dd>{integer(board?.source_stock_count)}</dd>
                    <dt>来源公布记录数</dt>
                    <dd>{integer(board?.source_count)}</dd>
                    <dt>金额冲突</dt>
                    <dd>{integer(board?.amount_conflict_row_count)}</dd>
                    {k === "hot_money" && (
                      <>
                        <dt>实际标签 / 标签记录</dt>
                        <dd>
                          {integer(stats.labelCount)} /{" "}
                          {integer(stats.rowCount)}
                        </dd>
                        <dt>实际标的 / 标的区间</dt>
                        <dd>
                          {integer(stats.stockCount)} /{" "}
                          {integer(stats.stockRangeCount)}
                        </dd>
                      </>
                    )}
                  </dl>
                  <Warnings items={board?.warnings} />
                </div>
              </Fold>
            );
          })}
          <Warnings items={data.warnings} />
        </div>
        <DialogFoot close={close} />
      </div>
    </Modal>
  );
}
function SeatBook({ rows, side }: { rows: unknown; side: string }) {
  const list: Row[] = Array.isArray(rows) ? rows : [];
  return (
    <>
      <h3 className="padx mt mb">{side}席位</h3>
      <DataRows
        caption={side}
        heads={["排名", "营业部 / 机构", "买入", "卖出", "净额"]}
        sortBy={[
          (r) => r.rank,
          (r) => r.name,
          (r) => r.buy,
          (r) => r.sell,
          (r) => r.net,
        ]}
        align={{ 1: "left" }}
        rows={list}
        classes="seat-book"
        rowKey={(r, index) => r.rank + "-" + index}
        cells={(r) => [
          integer(r.rank),
          <div className="rowstat">{r.name || "名称未披露"}</div>,
          <FlowAmount v={r.buy} />,
          <FlowAmount v={r.sell} />,
          <FlowAmount v={r.net} mark />,
        ]}
        empty={<Note>本方向未附加席位。</Note>}
      />
    </>
  );
}

export function FlowSeats({
  row: r,
  date,
  data,
  close,
  chart,
  profile,
}: { row: DisclosureRow; chart: () => void; profile: () => void } & Omit<
  DetailProps,
  "source"
>) {
  const {
    data: s,
    loading,
    error,
    reload,
  } = useApi<Row>(
    "/market/dragon-tiger/" +
      encodeURIComponent(r.instrument_id!) +
      "?date=" +
      date +
      "&range_days=" +
      r.range_days,
  );
  const [record, set] = useState<string | null>(
    r.search_match?.seat_matches[0]?.record_id || "",
  );
  const valid =
    s &&
    s.instrument_id === r.instrument_id &&
    s.date === date &&
    s.snapshot_id === data.snapshot_id &&
    s.range_days === r.range_days
      ? s
      : null;
  const records: Row[] = Array.isArray(valid?.records)
    ? valid.records.filter((x: Row) => x.range_days === r.range_days)
    : [];
  const selected =
    record === null
      ? null
      : records.find((v) => v.record_id === record) || records[0];
  return (
    <Modal
      title={(r.name || r.code) + " · " + r.range_days + " 日披露"}
      onClose={close}
      wide
      escapeUnderStock
    >
      <div className="modal-body ui-view ui-dragon">
        <div className="stack">
          <div className="spread">
            <b>
              {date}　{r.instrument_id}
            </b>
            {valid && (
              <span className="tag">共 {records.length} 个披露原因</span>
            )}
          </div>
          <div className="card">
            <Metrics
              rows={[
                ["榜单买入", <FlowAmount v={r.buy_value} />],
                ["榜单卖出", <FlowAmount v={r.sell_value} />],
                ["榜单净额", <FlowAmount v={r.net_value} mark />],
                ["机构净额", <FlowAmount v={r.org_net_value} mark />],
              ]}
            />
          </div>
          {r.instrument_id && (r.range_days === 1 || r.range_days === 3) && (
            <Institutions
              date={date}
              symbol={r.instrument_id}
              days={r.range_days}
              reportedNet={r.org_net_value}
              book={records.length === 1 ? records[0] : undefined}
            />
          )}
          {!!(r.source_concepts.length || r.tags.length) && (
            <div className="wrap">
              来源概念与游资标签
              {r.source_concepts.map((t) => (
                <span
                  key={t.name}
                  className="tag"
                  title={r.source_concepts_basis}
                >
                  {t.name}
                </span>
              ))}
              {r.tags.map((t) => (
                <span key={"label-" + t} className="tag amber">
                  {t}
                </span>
              ))}
            </div>
          )}
          {!!r.associations.length && (
            <Fold title="各游资标签净额" meta="不与机构榜相加">
              <div className="pad stack">
                {r.associations.map((a) => (
                  <div key={a.key} className="spread">
                    <span>{a.label_name}</span>
                    <FlowAmount v={a.label_net_value} mark />
                  </div>
                ))}
              </div>
            </Fold>
          )}
          {r.source_limit_reason && (
            <p className="sub">来源原因　{r.source_limit_reason}</p>
          )}
          {loading && !s ? (
            <Loading />
          ) : error || !valid ? (
            <ErrorBox
              message={error || "所选股票、日期或披露窗口与席位记录不匹配。"}
              retry={reload}
            />
          ) : (
            <>
              {records.length > 1 && (
                <label className="spread">
                  披露原因
                  <select
                    className="select"
                    aria-label="切换披露原因"
                    value={selected?.record_id || ""}
                    onChange={(e) => set(e.target.value)}
                  >
                    {!selected && (
                      <option value="" disabled>
                        选择披露原因
                      </option>
                    )}
                    {records.map((item, i) => (
                      <option key={item.record_id} value={item.record_id}>
                        {i + 1} · {item.reason || "披露原因未提供"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!records.length && (
                <Note warm>
                  {valid.availability?.reason ||
                    "当前窗口未留存已核验的席位材料。"}
                </Note>
              )}
              {records.map((rec, j) => (
                <details
                  key={rec.record_id}
                  className="sheetfold"
                  open={selected === rec}
                >
                  <summary
                    onClick={(event) => {
                      event.preventDefault();
                      set(selected === rec ? null : rec.record_id);
                    }}
                  >
                    <span>{rec.reason || "披露原因未提供"}</span>
                    <span className="row meta">
                      记录 {j + 1}
                      <ChevronRight size={15} />
                    </span>
                  </summary>
                  <div className="inside">
                    {rec.summary && (
                      <Metrics
                        rows={[
                          [
                            "披露买入",
                            <FlowAmount v={rec.summary.buy_value} />,
                          ],
                          [
                            "披露卖出",
                            <FlowAmount v={rec.summary.sell_value} />,
                          ],
                          [
                            "披露净额",
                            <FlowAmount v={rec.summary.net_value} mark />,
                          ],
                        ]}
                      />
                    )}
                    <SeatBook side="买方" rows={rec.buy} />
                    <SeatBook side="卖方" rows={rec.sell} />
                    <div className="pad sub">
                      记录 {rec.record_id}　{rec.reconciliation?.reason}
                    </div>
                  </div>
                </details>
              ))}
              {valid.unclassified_record_count > 0 && (
                <Note warm>
                  另有 {valid.unclassified_record_count}{" "}
                  条未核验区间的披露，未并入当前窗口。
                </Note>
              )}
              <Warnings items={valid.warnings} />
            </>
          )}
          <Note>
            买卖方向分别披露。未提供对手方向金额的席位不按零补齐。多次披露不重复汇总。
          </Note>
        </div>
        <DialogFoot label="收起席位" close={close}>
          <button type="button" className="btn" onClick={profile}>
            个股详情
          </button>
          <button type="button" className="btn gold" onClick={chart}>
            <ChartCandlestick size={16} />
            完整看图
          </button>
        </DialogFoot>
      </div>
    </Modal>
  );
}

const ended = new Set([
  "completed",
  "succeeded",
  "no_change",
  "partial",
  "failed",
  "cancelled",
  "paused",
]);
type RangeProps = Omit<DetailProps, "source"> & {
  latestDate?: string;
  reload: () => void;
  navigate: (route: string, context?: Row) => void;
};
export function FlowRange({
  date,
  data,
  latestDate,
  close,
  reload,
  navigate,
}: RangeProps) {
  const toast = useToast(),
    active = usePageActive();
  const preview = hosted || import.meta.env.VITE_DESK_PREVIEW === "1";
  const coverage = data.coverage || {};
  const expected: string[] = Array.isArray(coverage.expected_dates)
    ? coverage.expected_dates
    : [];
  const retained = new Set<string>(coverage.retained_dates || []);
  const failures: Row[] = Array.isArray(coverage.failures)
    ? coverage.failures
    : [];
  const latest = coverage.latest_market_date || latestDate;
  const history = useApi<Row>("/tasks?limit=200&summary=true");
  const tasks: Row[] = (history.data?.items || []).filter(
    (r: Row) =>
      r.kind === "source_check" &&
      (r.operation === "dragon_tiger" ||
        r.parameters?.operation === "dragon_tiger"),
  );
  const [job, track] = useState<string | null>(null),
    [busy, submit] = useState(false),
    [error, fail] = useState("");
  const ongoing = tasks.find((t) => !ended.has(t.status)),
    id = job || dragonTigerJobId(ongoing);
  const task = useApi<Row>(id ? "/tasks/" + encodeURIComponent(id) : null);
  const current = task.data?.task || task.data;
  const done = current && ended.has(current.status);
  const finished = useRef("");
  useEffect(() => {
    if (!id || !active || done) return;
    const timer = setInterval(task.reload, 1800);
    return () => clearInterval(timer);
  }, [active, id, done, task.reload]);
  useEffect(() => {
    if (!done || !id || finished.current === id) return;
    finished.current = id;
    history.reload();
    reload();
    track(null);
  }, [done, id, history.reload, reload]);
  const disabled =
    preview ||
    busy ||
    coverage.can_backfill !== true ||
    !latest ||
    date !== latest ||
    !!id ||
    history.loading ||
    !!history.error;
  async function backfill() {
    if (disabled) return;
    submit(true);
    fail("");
    try {
      const response = await post("/market/dragon-tiger/jobs", {
        date,
        backfill: true,
        request_key: requestKey(),
      });
      const jobId = dragonTigerJobId(response);
      if (!jobId) throw new Error("未返回任务编号，请在数据中心核对。");
      track(jobId);
      toast("已创建龙虎榜补齐任务");
      history.reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      submit(false);
    }
  }
  const detail = (key: string) => navigate("data", { task_id: key });
  return (
    <Modal title="龙虎榜 · 补齐与留存" onClose={close} wide>
      <div className="modal-body ui-view">
        <div className="stack">
          <Metrics
            rows={[
              ["正在查看", date],
              ["最新样本日", coverage.anchor_date || "尚未留存"],
              ["目标窗口", "30 个市场交易日"],
            ]}
          />
          <Note warm={preview || latest !== date}>
            {latest !== date
              ? "历史日期不发起补齐，请先回到最新已发布日。"
              : coverage.reason || "仅手动补齐所选窗口内的未覆盖响应。"}
            {preview ? " 当前仅可查阅留存记录。" : ""}
          </Note>
          {history.error && (
            <ErrorBox message={history.error} retry={history.reload} />
          )}
          {task.error && <ErrorBox message={task.error} retry={task.reload} />}
          {error && <ErrorBox message={error} />}
          {id && (
            <div className="spread">
              <Status value={current?.status || "queued"} />
              <span>{current?.message || current?.stage}</span>
              <button
                type="button"
                className="btn small"
                onClick={() => detail(id)}
              >
                查看任务进度
              </button>
            </div>
          )}
          <Fold
            title="补齐任务"
            meta={history.loading ? "读取中" : "近期 " + tasks.length + " 条"}
            expanded={!!tasks.length}
          >
            <div className="pad stack">
              {tasks.length ? (
                tasks.slice(0, 10).map((t) => (
                  <div key={t.job_id} className="spread">
                    <span>
                      {t.target_date}　<Status value={t.status} />{" "}
                      {t.message || t.stage}
                    </span>
                    <button
                      type="button"
                      className="link"
                      onClick={() => detail(t.job_id)}
                    >
                      查看任务进度
                    </button>
                  </div>
                ))
              ) : (
                <p className="sub">最近的任务记录中未找到龙虎榜补齐任务。</p>
              )}
            </div>
          </Fold>
          <div className="spread">
            <h3>逐日留存与未覆盖日期</h3>
            <span className="tag">
              已留存 {expected.filter((d) => retained.has(d)).length} /{" "}
              {expected.length} 日
            </span>
          </div>
          <DataRows
            caption="逐日留存"
            heads={["日期", "留存状态", "未覆盖原因", "查看"]}
            sortBy={[
              (day) => day,
              (day) => Number(retained.has(day)),
              (day) =>
                retained.has(day)
                  ? null
                  : failures.find((r) => r.date === day)?.reason,
              null,
            ]}
            align={{ 2: "left" }}
            rows={[...expected].sort().reverse()}
            rowKey={(d) => d}
            size={10}
            cells={(day) => [
              day,
              retained.has(day) ? "已留存" : "缺口",
              retained.has(day)
                ? "—"
                : failures.find((r) => r.date === day)?.reason || "资料待核",
              date === day ? (
                "当前日"
              ) : (
                <a
                  className="link"
                  href={marketPageLink("dragon-tiger", day)}
                  onClick={close}
                >
                  查看当日
                </a>
              ),
            ]}
          />
          <Note>
            当天留存只表示指定的来源响应已通过核验。仍可能有未披露金额、身份未核或其他区间。单日与三日分别统计。
          </Note>
        </div>
        <DialogFoot close={close}>
          {latest && latest !== date ? (
            <a
              className="btn solid"
              href={marketPageLink("dragon-tiger", latest)}
              onClick={close}
            >
              回到最新样本日
            </a>
          ) : (
            <button
              type="button"
              className="btn gold"
              onClick={backfill}
              disabled={disabled}
            >
              {busy
                ? "正在创建任务…"
                : coverage.complete
                  ? "近 30 日响应已留存"
                  : "补齐最近 30 个交易日"}
            </button>
          )}
        </DialogFoot>
      </div>
    </Modal>
  );
}
